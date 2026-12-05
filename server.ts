import crypto from 'crypto';
import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import type {
  AdminCustomerRecord,
  Category,
  Coupon,
  CustomerAccountStatus,
  CustomerActivityItem,
  CustomerProfile,
  CustomerSavedAddress,
  DashboardAnalytics,
  Expense,
  FulfillmentStatus,
  HeroMobileLayoutConfig,
  HeroPlaybackSettings,
  HeroVideoSlideConfig,
  Order,
  OrderCourierInfo,
  OrderItem,
  PaymentMethod,
  Product,
  ProductReview,
  ProductVariant,
  ProductVariantOption,
  StoreSettings,
  Subscriber,
} from './src/types.ts';
import { isSqlConfigured, markSqlUnavailable } from './src/db/index.ts';
import {
  deleteCategoryFromSql,
  deleteExpenseFromSql,
  deleteHeroMediaFromSql,
  deleteProductFromSql,
  deleteReviewFromSql,
  getHeroMediaFromSql,
  insertCouponToSql,
  insertExpenseToSql,
  insertOrderToSql,
  insertReviewToSql,
  insertSubscriberToSql,
  listHeroMediaFromSql,
  loadOrSeedStoreFromSql,
  reorderCategoriesInSql,
  replaceCategoriesInSql,
  replaceProductsInSql,
  saveHeroMediaToSql,
  saveStoreConfigToSql,
  updateOrderInSql,
  updateReviewVerifiedInSql,
  upsertCategoryToSql,
  upsertProductToSql,
  type StoreSnapshot,
} from './src/db/storeRepo.ts';
import {
  createPasswordUserInSql,
  findUserByEmailSql,
  getOrCreateUser,
  getUserByUid,
  listAllCustomerUsersFromSql,
  updateCustomerStatusInSql,
  upsertCustomerProfileToSql,
} from './src/db/users.ts';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import { adminAuth } from './src/lib/firebase-admin.ts';
import {
  CUSTOMER_COOKIE_MAX_AGE_SECONDS,
  CUSTOMER_COOKIE_NAME,
  createCustomerAccountSessionToken,
  extractCustomerCookieToken,
  optionalAuth,
  registerCustomerSessionSecretResolver,
  requireAuth,
  verifyCustomerAccountSessionToken,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  createDefaultFooterConfig,
  DEFAULT_HEADER_CONFIG,
  mergeFooterConfig,
  mergeHeaderConfig,
} from './src/utils/headerFooterDefaults.ts';
import { mergeHomeCustomization } from './src/utils/homeCustomizationDefaults.ts';

dotenv.config();

interface AdminAuthRecord {
  salt: string;
  passwordHash: string;
  claimedAt: string;
}

interface PendingPaymentSession {
  id: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  deliveryAddress: string;
  deliveryArea: 'inside_dhaka' | 'outside_dhaka';
  items: OrderItem[];
  subtotal: number;
  shippingFee: number;
  discountAmount: number;
  couponCode?: string;
  total: number;
  paymentMethod: Exclude<PaymentMethod, 'cod'>;
  source: 'Web' | 'POS';
  channel: string;
  firebaseUid?: string;
  dbUserId?: number;
  createdAt: number;
}

interface StoreDatabase extends StoreSnapshot {
  settings: StoreSettings;
  categories: Category[];
  products: Product[];
  orders: Order[];
  subscribers: Subscriber[];
  coupons: Coupon[];
  expenses: Expense[];
  reviews: ProductReview[];
  adminAuth: AdminAuthRecord | null;
  adminOwnerUid?: string | null;
  sessionSecret?: string;
  catalogModified?: boolean;
  categoriesModified?: boolean;
}

const PRIMARY_DATA_DIR = path.resolve(process.cwd(), 'data');
const PRIMARY_DB_FILE = path.resolve(PRIMARY_DATA_DIR, 'store.json');
const FALLBACK_DATA_DIR = '/tmp/classy-cases-data';
const FALLBACK_DB_FILE = path.resolve(FALLBACK_DATA_DIR, 'store.json');
let activeDataDir = PRIMARY_DATA_DIR;
let activeDbFile = PRIMARY_DB_FILE;
const pendingPayments = new Map<string, PendingPaymentSession>();

function getCustomerProfilesFile(): string {
  return path.resolve(activeDataDir, 'customer-profiles.json');
}

function loadCustomerProfiles(): Record<string, CustomerProfile> {
  const primaryFile = getCustomerProfilesFile();
  const fallbackFile = path.resolve(FALLBACK_DATA_DIR, 'customer-profiles.json');
  for (const filePath of [primaryFile, fallbackFile]) {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, CustomerProfile>;
        }
      }
    } catch {
      // Ignore unreadable profile cache file and continue fallback
    }
  }
  return {};
}

function saveCustomerProfiles(profiles: Record<string, CustomerProfile>): void {
  const payload = JSON.stringify(profiles, null, 2);
  try {
    fs.mkdirSync(activeDataDir, { recursive: true });
    fs.writeFileSync(getCustomerProfilesFile(), payload, 'utf-8');
    return;
  } catch {
    // Fall back to /tmp writable data directory
  }
  try {
    fs.mkdirSync(FALLBACK_DATA_DIR, { recursive: true });
    fs.writeFileSync(path.resolve(FALLBACK_DATA_DIR, 'customer-profiles.json'), payload, 'utf-8');
  } catch (err) {
    console.error('Failed to persist customer profiles:', err);
  }
}

function sanitizeSavedAddresses(rawAddresses: unknown): CustomerSavedAddress[] {
  if (!Array.isArray(rawAddresses)) return [];
  const cleaned: CustomerSavedAddress[] = [];
  const seenIds = new Set<string>();
  for (const item of rawAddresses) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Record<string, unknown>;
    const addrLine = typeof raw.address === 'string' ? raw.address.trim().slice(0, 300) : '';
    if (!addrLine) continue;
    const rawId =
      typeof raw.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(raw.id.trim())
        ? raw.id.trim()
        : `addr-${crypto.randomUUID().slice(0, 8)}`;
    if (seenIds.has(rawId)) continue;
    seenIds.add(rawId);
    cleaned.push({
      id: rawId,
      label: (typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : 'Home').slice(0, 40),
      recipientName: typeof raw.recipientName === 'string' ? raw.recipientName.trim().slice(0, 80) : '',
      phone: typeof raw.phone === 'string' ? raw.phone.trim().slice(0, 32) : '',
      district: typeof raw.district === 'string' ? raw.district.trim().slice(0, 60) : '',
      address: addrLine,
      deliveryArea: raw.deliveryArea === 'outside_dhaka' ? 'outside_dhaka' : 'inside_dhaka',
      isDefault: Boolean(raw.isDefault),
    });
    if (cleaned.length >= 10) break;
  }
  if (cleaned.length > 0 && !cleaned.some((a) => a.isDefault)) {
    cleaned[0].isDefault = true;
  }
  let foundDefault = false;
  for (const a of cleaned) {
    if (a.isDefault) {
      if (foundDefault) a.isDefault = false;
      foundDefault = true;
    }
  }
  return cleaned;
}

function normalizeCustomerProfileRecord(raw: CustomerProfile): CustomerProfile {
  const status: CustomerAccountStatus = raw.status === 'deactivated' ? 'deactivated' : 'active';
  const addresses = sanitizeSavedAddresses(raw.addresses || []);
  return {
    uid: raw.uid,
    email: (raw.email || '').trim(),
    displayName: (raw.displayName || '').trim(),
    phone: (raw.phone || '').trim(),
    district: (raw.district || '').trim(),
    address: (raw.address || '').trim(),
    deliveryArea: raw.deliveryArea === 'outside_dhaka' ? 'outside_dhaka' : 'inside_dhaka',
    photoUrl: (raw.photoUrl || '').trim(),
    status,
    addresses,
    lastLoginAt: raw.lastLoginAt || raw.updatedAt || raw.createdAt,
    deactivatedAt: status === 'deactivated' ? raw.deactivatedAt || raw.updatedAt : undefined,
    adminNote: raw.adminNote || undefined,
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || raw.createdAt || new Date().toISOString(),
  };
}

async function getMergedCustomerProfilesMap(): Promise<Record<string, CustomerProfile>> {
  const profiles = loadCustomerProfiles();
  const normalized: Record<string, CustomerProfile> = {};
  for (const [uid, prof] of Object.entries(profiles)) {
    if (prof && typeof prof === 'object') {
      normalized[uid] = normalizeCustomerProfileRecord({ ...prof, uid });
    }
  }

  if (isSqlConfigured()) {
    try {
      const sqlUsers = await listAllCustomerUsersFromSql();
      for (const sqlProf of sqlUsers) {
        const existing = normalized[sqlProf.uid];
        if (!existing) {
          normalized[sqlProf.uid] = normalizeCustomerProfileRecord(sqlProf);
        } else {
          normalized[sqlProf.uid] = normalizeCustomerProfileRecord({
            ...sqlProf,
            ...existing,
            status: existing.status || sqlProf.status,
            addresses:
              existing.addresses && existing.addresses.length > 0
                ? existing.addresses
                : sqlProf.addresses || [],
            createdAt: existing.createdAt || sqlProf.createdAt,
          });
        }
      }
    } catch {
      // Fallback safely to JSON profile cache
    }
  }
  return normalized;
}

async function ensureCustomerProfileRecord(
  uid: string,
  tokenUser?: { email?: unknown; name?: unknown; picture?: unknown },
  seedDefaults?: Partial<Pick<CustomerProfile, 'displayName' | 'phone' | 'district' | 'address' | 'deliveryArea' | 'email'>>,
  touchLogin = false
): Promise<CustomerProfile> {
  const profiles = await getMergedCustomerProfilesMap();
  const existing = profiles[uid];
  const now = new Date().toISOString();
  const emailFromToken = typeof tokenUser?.email === 'string' ? tokenUser.email.trim() : '';
  const nameFromToken = typeof tokenUser?.name === 'string' ? tokenUser.name.trim() : '';
  const pictureFromToken = typeof tokenUser?.picture === 'string' ? tokenUser.picture.trim() : '';

  if (existing) {
    let changed = false;
    const next: CustomerProfile = { ...existing };
    if (!next.email && (emailFromToken || seedDefaults?.email)) {
      next.email = emailFromToken || seedDefaults?.email || '';
      changed = true;
    }
    if (!next.displayName && (nameFromToken || seedDefaults?.displayName)) {
      next.displayName = nameFromToken || seedDefaults?.displayName || '';
      changed = true;
    }
    if (!next.photoUrl && pictureFromToken && existing.createdAt === existing.updatedAt) {
      next.photoUrl = pictureFromToken;
      changed = true;
    }
    if (!next.phone && seedDefaults?.phone) {
      next.phone = seedDefaults.phone;
      changed = true;
    }
    if (!next.address && seedDefaults?.address) {
      next.address = seedDefaults.address;
      changed = true;
    }
    if (!next.district && seedDefaults?.district) {
      next.district = seedDefaults.district;
      changed = true;
    }
    if (touchLogin) {
      next.lastLoginAt = now;
      changed = true;
    }
    if (changed) {
      const normalized = normalizeCustomerProfileRecord(next);
      profiles[uid] = normalized;
      saveCustomerProfiles(profiles);
      if (isSqlConfigured()) {
        void upsertCustomerProfileToSql(normalized).catch(() => {});
      }
      return normalized;
    }
    return existing;
  }

  const created = normalizeCustomerProfileRecord({
    uid,
    email: emailFromToken || seedDefaults?.email || '',
    displayName: nameFromToken || seedDefaults?.displayName || '',
    phone: seedDefaults?.phone || '',
    district: seedDefaults?.district || '',
    address: seedDefaults?.address || '',
    deliveryArea: seedDefaults?.deliveryArea === 'outside_dhaka' ? 'outside_dhaka' : 'inside_dhaka',
    photoUrl: pictureFromToken,
    status: 'active',
    addresses: seedDefaults?.address
      ? [
          {
            id: `addr-${crypto.randomUUID().slice(0, 8)}`,
            label: 'Home',
            recipientName: nameFromToken || seedDefaults?.displayName || '',
            phone: seedDefaults?.phone || '',
            district: seedDefaults?.district || '',
            address: seedDefaults.address,
            deliveryArea: seedDefaults.deliveryArea === 'outside_dhaka' ? 'outside_dhaka' : 'inside_dhaka',
            isDefault: true,
          },
        ]
      : [],
    lastLoginAt: now,
    createdAt: now,
    updatedAt: now,
  });

  profiles[uid] = created;
  saveCustomerProfiles(profiles);
  if (isSqlConfigured()) {
    void upsertCustomerProfileToSql(created).catch(() => {});
  }
  return created;
}

async function isCustomerDeactivated(uid?: string): Promise<boolean> {
  if (!uid) return false;
  const profiles = await getMergedCustomerProfilesMap();
  return profiles[uid]?.status === 'deactivated';
}

function buildAdminCustomerDirectory(
  profilesMap: Record<string, CustomerProfile>,
  allOrders: Order[]
): {
  records: AdminCustomerRecord[];
  ordersByCustomerId: Map<string, Order[]>;
} {
  const emailToUid = new Map<string, string>();
  for (const prof of Object.values(profilesMap)) {
    const email = prof.email.trim().toLowerCase();
    if (email && !emailToUid.has(email)) {
      emailToUid.set(email, prof.uid);
    }
  }

  const ordersByCustomerId = new Map<string, Order[]>();
  const guestInfoMap = new Map<string, { displayName: string; phone: string; email: string; address: string; deliveryArea: 'inside_dhaka' | 'outside_dhaka'; firstOrderAt: string; lastOrderAt: string }>();

  for (const ord of allOrders) {
    let targetCustomerId: string | null = null;
    if (ord.firebaseUid && profilesMap[ord.firebaseUid]) {
      targetCustomerId = ord.firebaseUid;
    } else if (ord.firebaseUid) {
      // Order has firebaseUid even if profile not yet cached
      targetCustomerId = ord.firebaseUid;
    } else {
      const ordEmail = (ord.customerEmail || '').trim().toLowerCase();
      if (ordEmail && emailToUid.has(ordEmail)) {
        targetCustomerId = emailToUid.get(ordEmail)!;
      }
    }

    if (!targetCustomerId) {
      const phoneDigits = ord.customerPhone.replace(/\D/g, '') || ord.customerPhone.trim();
      const guestKey = `guest-${phoneDigits || ord.id}`;
      targetCustomerId = guestKey;
      const existingGuest = guestInfoMap.get(guestKey);
      if (!existingGuest) {
        guestInfoMap.set(guestKey, {
          displayName: ord.customerName || 'Guest Customer',
          phone: ord.customerPhone || '',
          email: ord.customerEmail || '',
          address: ord.deliveryAddress || '',
          deliveryArea: ord.deliveryArea === 'outside_dhaka' ? 'outside_dhaka' : 'inside_dhaka',
          firstOrderAt: ord.createdAt,
          lastOrderAt: ord.createdAt,
        });
      } else {
        if (new Date(ord.createdAt).getTime() < new Date(existingGuest.firstOrderAt).getTime()) {
          existingGuest.firstOrderAt = ord.createdAt;
        }
        if (new Date(ord.createdAt).getTime() >= new Date(existingGuest.lastOrderAt).getTime()) {
          existingGuest.lastOrderAt = ord.createdAt;
          if (ord.customerName) existingGuest.displayName = ord.customerName;
          if (ord.deliveryAddress) existingGuest.address = ord.deliveryAddress;
          if (!existingGuest.email && ord.customerEmail) existingGuest.email = ord.customerEmail;
        }
      }
    }

    const list = ordersByCustomerId.get(targetCustomerId) || [];
    list.push(ord);
    ordersByCustomerId.set(targetCustomerId, list);
  }

  const records: AdminCustomerRecord[] = [];
  const handledIds = new Set<string>();

  for (const prof of Object.values(profilesMap)) {
    handledIds.add(prof.uid);
    const custOrders = (ordersByCustomerId.get(prof.uid) || []).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    ordersByCustomerId.set(prof.uid, custOrders);

    const validOrders = custOrders.filter((o) => o.fulfillmentStatus !== 'cancelled');
    const totalSpent = validOrders.reduce((sum, o) => sum + (Number(o.total) || 0), 0);
    const completedOrdersCount = custOrders.filter((o) => o.fulfillmentStatus === 'delivered').length;
    const cancelledOrdersCount = custOrders.filter((o) => o.fulfillmentStatus === 'cancelled').length;
    const lastOrderAt = custOrders[0]?.createdAt;
    const lastActiveCandidates = [prof.lastLoginAt, prof.updatedAt, prof.createdAt, lastOrderAt].filter(
      (d): d is string => Boolean(d)
    );
    const lastActiveAt =
      lastActiveCandidates.sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0] ||
      prof.createdAt;

    const fallbackOrder = custOrders[0];
    records.push({
      id: prof.uid,
      uid: prof.uid,
      isRegistered: true,
      displayName: prof.displayName || fallbackOrder?.customerName || prof.email.split('@')[0] || 'Customer',
      email: prof.email || fallbackOrder?.customerEmail || '',
      phone: prof.phone || fallbackOrder?.customerPhone || '',
      district: prof.district || '',
      address: prof.address || fallbackOrder?.deliveryAddress || '',
      deliveryArea: prof.deliveryArea || fallbackOrder?.deliveryArea || 'inside_dhaka',
      addresses: prof.addresses || [],
      photoUrl: prof.photoUrl || '',
      status: prof.status === 'deactivated' ? 'deactivated' : 'active',
      adminNote: prof.adminNote,
      deactivatedAt: prof.deactivatedAt,
      createdAt: prof.createdAt,
      updatedAt: prof.updatedAt,
      lastActiveAt,
      lastOrderAt,
      orderCount: custOrders.length,
      completedOrdersCount,
      cancelledOrdersCount,
      totalSpent,
    });
  }

  // Handle orders with a firebaseUid not in profilesMap yet, or guest orders
  for (const [custId, custOrders] of ordersByCustomerId.entries()) {
    if (handledIds.has(custId)) continue;
    const sortedOrders = [...custOrders].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    ordersByCustomerId.set(custId, sortedOrders);
    const latest = sortedOrders[0];
    const earliest = sortedOrders[sortedOrders.length - 1];
    const isGuest = custId.startsWith('guest-');
    const guestMeta = guestInfoMap.get(custId);
    const validOrders = sortedOrders.filter((o) => o.fulfillmentStatus !== 'cancelled');
    const totalSpent = validOrders.reduce((sum, o) => sum + (Number(o.total) || 0), 0);

    const uniqueAddresses: CustomerSavedAddress[] = [];
    const seenAddr = new Set<string>();
    for (const o of sortedOrders) {
      const addrKey = o.deliveryAddress.trim().toLowerCase();
      if (!addrKey || seenAddr.has(addrKey)) continue;
      seenAddr.add(addrKey);
      uniqueAddresses.push({
        id: `ord-addr-${o.id}`,
        label: uniqueAddresses.length === 0 ? 'Latest Order Address' : `Order #${o.orderNumber}`,
        recipientName: o.customerName,
        phone: o.customerPhone,
        district: '',
        address: o.deliveryAddress,
        deliveryArea: o.deliveryArea,
        isDefault: uniqueAddresses.length === 0,
      });
    }

    records.push({
      id: custId,
      uid: isGuest ? undefined : custId,
      isRegistered: !isGuest,
      displayName: guestMeta?.displayName || latest?.customerName || 'Guest Customer',
      email: guestMeta?.email || latest?.customerEmail || '',
      phone: guestMeta?.phone || latest?.customerPhone || '',
      district: '',
      address: guestMeta?.address || latest?.deliveryAddress || '',
      deliveryArea: guestMeta?.deliveryArea || latest?.deliveryArea || 'inside_dhaka',
      addresses: uniqueAddresses,
      photoUrl: '',
      status: 'active',
      createdAt: guestMeta?.firstOrderAt || earliest?.createdAt || new Date().toISOString(),
      updatedAt: latest?.updatedAt || new Date().toISOString(),
      lastActiveAt: latest?.createdAt || new Date().toISOString(),
      lastOrderAt: latest?.createdAt,
      orderCount: sortedOrders.length,
      completedOrdersCount: sortedOrders.filter((o) => o.fulfillmentStatus === 'delivered').length,
      cancelledOrdersCount: sortedOrders.filter((o) => o.fulfillmentStatus === 'cancelled').length,
      totalSpent,
    });
  }

  return { records, ordersByCustomerId };
}

function buildCustomerActivityTimeline(
  customer: AdminCustomerRecord,
  orders: Order[]
): CustomerActivityItem[] {
  const items: CustomerActivityItem[] = [];

  if (customer.isRegistered) {
    items.push({
      id: `act-created-${customer.id}`,
      type: 'account_created',
      title: 'Customer account registered',
      detail: customer.email ? `Registered with ${customer.email}` : 'Created Classy Cases customer account',
      timestamp: customer.createdAt,
    });
    if (customer.updatedAt && customer.updatedAt !== customer.createdAt) {
      items.push({
        id: `act-updated-${customer.id}`,
        type: 'profile_updated',
        title: 'Profile & delivery details updated',
        detail: customer.address
          ? `Default address: ${customer.address}`
          : 'Updated customer account information',
        timestamp: customer.updatedAt,
      });
    }
    if (customer.status === 'deactivated' && customer.deactivatedAt) {
      items.push({
        id: `act-deactivated-${customer.id}`,
        type: 'status_changed',
        title: 'Account deactivated by admin',
        detail: customer.adminNote || 'Customer sign-in & checkout actions restricted.',
        timestamp: customer.deactivatedAt,
      });
    }
  }

  for (const ord of orders.slice(0, 30)) {
    items.push({
      id: `act-ord-${ord.id}`,
      type: 'order_placed',
      title: `Placed Order #${ord.orderNumber}`,
      detail: `${ord.items.reduce((s, i) => s + i.quantity, 0)} item(s) · ৳${ord.total} · ${ord.paymentMethod.toUpperCase()} (${ord.paymentStatus})`,
      timestamp: ord.createdAt,
    });
    if (ord.deliveredAt) {
      items.push({
        id: `act-deliv-${ord.id}`,
        type: 'order_status',
        title: `Order #${ord.orderNumber} delivered`,
        detail: `Completed delivery to ${ord.deliveryAddress}`,
        timestamp: ord.deliveredAt,
      });
    } else if (ord.shippedAt) {
      items.push({
        id: `act-ship-${ord.id}`,
        type: 'order_status',
        title: `Order #${ord.orderNumber} shipped`,
        detail: ord.courier
          ? `Dispatched via ${ord.courier.provider} (${ord.courier.trackingCode})`
          : 'Handed over to delivery courier',
        timestamp: ord.shippedAt,
      });
    } else if (ord.fulfillmentStatus === 'cancelled') {
      items.push({
        id: `act-cancel-${ord.id}`,
        type: 'order_status',
        title: `Order #${ord.orderNumber} cancelled`,
        detail: ord.adminNote || 'Order marked cancelled',
        timestamp: ord.updatedAt,
      });
    }
  }

  return items
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .slice(0, 40);
}

function createInitialData(): StoreDatabase {
  const now = new Date().toISOString();
  return {
    settings: {
      storeName: 'Classy Cases',
      tagline: 'Premium phone cases, made to fit "Your Perfect Case". Everyday protection. Effortless style.',
      logoUrl: '',
      faviconUrl: '',
      orderPrefix: '',
      nextOrderNumber: 1001,
      takePreOrders: true,
      autoMovePending: true,
      costingMethod: 'FIFO',
      phone: '01799576210',
      email: 'mdebrahim.contact@gmail.com',
      address: 'Tilapara, Ekuria, Dhaka Jute Mills,',
      openingHours: '10:00 AM - 10:00 PM',
      shippingInsideDhaka: 60,
      shippingOutsideDhaka: 120,
      freeShippingThreshold: 1500,
      seoTitle: 'Classy Cases — Premium Phone Cases & Accessories',
      seoDescription: 'Premium phone cases, made to fit Your Perfect Case. Everyday protection. Effortless style.',
      paymentGateways: {
        bkash: { enabled: true, merchantNumber: '01799576210', mode: 'sandbox' },
        nagad: { enabled: true, merchantNumber: '01799576210', mode: 'sandbox' },
        card: { enabled: true, provider: 'SSLCommerz', storeId: 'classycases_live', mode: 'sandbox' },
        cod: { enabled: true },
      },
      storefrontConfig: {
        shopPageColumns: 5,
        showOutOfStock: true,
        showStockBadgeOnProduct: true,
        showRelatedProducts: true,
        checkoutRequireEmail: false,
        checkoutNoteEnabled: true,
        thankYouHeadline: 'Thank you for your order!',
        thankYouMessage: 'We have received your order and will confirm dispatch shortly.',
        reviewsEnabled: true,
        reviewsAutoApprove: true,
        homeReviewsOnlyFiveStar: true,
        homeCustomization: mergeHomeCustomization(),
        sizeGuideTitle: 'Phone Model & Case Fit Guide',
        sizeGuideNotes: 'Verify your exact device model under Settings -> About Phone before selecting your case.',
        offerPageTitle: 'Flash Deals & Combo Offers',
        offerPageBannerText: 'Up to 30% OFF on MagSafe & Carbon Armor Cases.',
        popupOfferEnabled: false,
        popupOfferHeadline: 'Get 10% OFF Your First Case',
        popupOfferCode: 'CLASSY10',
      },
      headerConfig: { ...DEFAULT_HEADER_CONFIG },
      footerConfig: createDefaultFooterConfig({
        storeName: 'Classy Cases',
        tagline: 'Premium phone cases, made to fit "Your Perfect Case". Everyday protection. Effortless style.',
        phone: '01799576210',
        email: 'mdebrahim.contact@gmail.com',
        address: 'Tilapara, Ekuria, Dhaka Jute Mills,',
        shippingInsideDhaka: 60,
        shippingOutsideDhaka: 120,
        freeShippingThreshold: 1500,
      }),
      orderSettings: {
        sources: ['Web', 'POS', 'Facebook Page', 'Instagram DM', 'WhatsApp'],
        quickNotes: ['Call customer before dispatch', 'Check exact camera cutout', 'Urgent same-day Dhaka delivery'],
      },
      deliverySettings: {
        shippingClasses: [
          { name: 'Standard Case', fee: 60, defaultWeightKg: 0.25 },
          { name: 'Fragile Armor', fee: 80, defaultWeightKg: 0.45 },
          { name: 'Express Courier', fee: 120, defaultWeightKg: 0.5 },
        ],
        courierProvider: 'Steadfast',
        courierApiKey: '',
        courierSecretKey: '',
        fraudCheckEnabled: true,
        fraudThresholdPercent: 30,
      },
      marketingSettings: {
        metaPixelId: '',
        gtmId: '',
        tiktokPixelId: '',
      },
      systemSettings: {
        smtpFromName: 'Classy Cases',
        smtpReplyTo: 'mdebrahim.contact@gmail.com',
        orderEmailNotifications: true,
        lowStockAlertEnabled: true,
        requireTwoFactorAdmin: false,
        invoiceHeaderNote: 'Classy Cases — Premium Everyday Protection',
        invoiceFooterNote: '7-day fit guarantee. Contact 01799576210 for support.',
        supportAccessEnabled: false,
      },
    },
    categories: [
      { id: 'cat-moto', name: 'Motorola', slug: 'motorola', brandKey: 'motorola', featured: true },
      { id: 'cat-vivo', name: 'VIVO', slug: 'vivo', brandKey: 'vivo', featured: true },
      { id: 'cat-xiaomi', name: 'Xiaomi', slug: 'xiaomi', brandKey: 'xiaomi', featured: true },
    ],
    products: [
      {
        id: 'prod-1',
        title: 'Magsafe Frosted Syndee Case for Motorola Edge 50',
        slug: 'magsafe-frosted-syndee-case-motorola-edge-50',
        category: 'Motorola',
        brandModels: ['Motorola Edge 50 Pro', 'Motorola Edge 50 Fusion', 'Motorola G85 5G'],
        price: 250,
        originalPrice: 350,
        discountPercent: 29,
        stock: 34,
        sku: 'CC-MOT-001',
        image: '/src/assets/images/case_magsafe_frosted_gold_1795455910914.jpg',
        description:
          'Anti-fingerprint frosted translucent matte back with strong N52 magnetic ring and raised metallic rose-gold camera bezel for everyday drop protection.',
        featured: true,
        createdAt: now,
      },
      {
        id: 'prod-2',
        title: 'Magsafe Frosted Syndee Case for Redmi Note 13',
        slug: 'magsafe-frosted-syndee-case-redmi-note-13',
        category: 'Xiaomi',
        brandModels: ['Redmi Note 13 Pro', 'Redmi Note 13 5G', 'Xiaomi 14 Civi'],
        price: 250,
        originalPrice: 350,
        discountPercent: 29,
        stock: 42,
        sku: 'CC-XIA-002',
        image: '/src/assets/images/case_magsafe_frosted_copper_1795455911268.jpg',
        description:
          'Translucent smoky frosted shield engineered with shock-absorbing TPU edges, tactile metallic buttons, and MagSafe wireless charging alignment.',
        featured: true,
        createdAt: now,
      },
      {
        id: 'prod-3',
        title: 'Solid Color Chubby with Electroplated Camera Frame',
        slug: 'solid-color-chubby-electroplated-camera-frame',
        category: 'VIVO',
        brandModels: ['Vivo V30 Pro', 'Vivo V40 5G', 'Vivo Y200e'],
        price: 250,
        originalPrice: 350,
        discountPercent: 29,
        stock: 28,
        sku: 'CC-VIV-003',
        image: '/src/assets/images/case_pastel_electroplated_1795455911610.jpg',
        description:
          'Soft-touch liquid silicone chubby bumper with plush microfiber lining and a precision electroplated silver lens guard.',
        featured: true,
        createdAt: now,
      },
      {
        id: 'prod-4',
        title: 'Camera Lens Holder Carbon fiber Pattern Matte Case',
        slug: 'camera-lens-holder-carbon-fiber-pattern-matte-case',
        category: 'Xiaomi',
        brandModels: ['Redmi Note 13 Pro+', 'Poco X6 Pro', 'Xiaomi 13T'],
        price: 850,
        originalPrice: 1050,
        discountPercent: 19,
        stock: 19,
        sku: 'CC-XIA-004',
        image: '/src/assets/images/case_carbon_lens_holder_1795455912129.jpg',
        description:
          'Woven carbon-fiber texture shell featuring an integrated 360-degree aluminum kickstand ring and recessed lens armor.',
        featured: true,
        createdAt: now,
      },
      {
        id: 'prod-5',
        title: 'Luxury Carbon Fiber Texture Matte PU Leather Case',
        slug: 'luxury-carbon-fiber-texture-matte-pu-leather-case',
        category: 'Motorola',
        brandModels: ['Motorola Edge 50 Ultra', 'Motorola Razr 50', 'Motorola Edge 40 Neo'],
        price: 600,
        originalPrice: 850,
        discountPercent: 29,
        stock: 24,
        sku: 'CC-MOT-005',
        image: '/src/assets/images/case_luxury_carbon_red_1795455912097.jpg',
        description:
          'Executive matte PU leather and aramid-inspired carbon weave finish accented with crimson racing trim and slim pocket-friendly profile.',
        featured: true,
        createdAt: now,
      },
      {
        id: 'prod-6',
        title: 'Crystal Clear Anti-Yellowing MagSafe Armor for VIVO',
        slug: 'crystal-clear-anti-yellowing-magsafe-armor-vivo',
        category: 'VIVO',
        brandModels: ['Vivo X100 Pro', 'Vivo V30', 'Vivo T3 5G'],
        price: 390,
        originalPrice: 550,
        discountPercent: 29,
        stock: 31,
        sku: 'CC-VIV-006',
        image: '/src/assets/images/case_crystal_clear_vivo_1795455912579.jpg',
        description:
          'Optical-grade Bayer TPU hybrid crystal case with air-pocket reinforced corners and embedded silver MagSafe array.',
        featured: true,
        createdAt: now,
      },
    ],
    orders: [],
    subscribers: [],
    coupons: [
      { id: 'coup-1', code: 'CLASSY10', discountPercent: 10, active: true },
      { id: 'coup-2', code: 'WELCOME15', discountPercent: 15, active: true },
    ],
    expenses: [],
    reviews: [],
    adminAuth: null,
    catalogModified: false,
  };
}

function loadDatabase(): StoreDatabase {
  const ensureWritableDir = (dir: string): boolean => {
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.accessSync(dir, fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  };

  if (ensureWritableDir(PRIMARY_DATA_DIR)) {
    activeDataDir = PRIMARY_DATA_DIR;
    activeDbFile = PRIMARY_DB_FILE;
  } else if (ensureWritableDir(FALLBACK_DATA_DIR)) {
    activeDataDir = FALLBACK_DATA_DIR;
    activeDbFile = FALLBACK_DB_FILE;
  }

  // Read existing bundled seed file even if primary dir is read-only
  const readCandidate = fs.existsSync(activeDbFile)
    ? activeDbFile
    : fs.existsSync(PRIMARY_DB_FILE)
      ? PRIMARY_DB_FILE
      : null;

  if (!readCandidate) {
    const initial = createInitialData();
    try {
      fs.writeFileSync(activeDbFile, JSON.stringify(initial, null, 2), 'utf8');
    } catch (err) {
      console.warn('Could not persist initial database file:', err);
    }
    return initial;
  }

  try {
    const raw = fs.readFileSync(readCandidate, 'utf8');
    const parsed = JSON.parse(raw) as StoreDatabase;
    if (!parsed.settings || typeof parsed.settings !== 'object') {
      parsed.settings = createInitialData().settings;
    }
    if (!Array.isArray(parsed.expenses)) {
      parsed.expenses = [];
    }
    if (!Array.isArray(parsed.reviews)) {
      parsed.reviews = [];
    }
    if (readCandidate !== activeDbFile && !fs.existsSync(activeDbFile)) {
      try {
        fs.writeFileSync(activeDbFile, JSON.stringify(parsed, null, 2), 'utf8');
      } catch {
        // ignore copy error on read-only environments
      }
    }
    return parsed;
  } catch {
    const fallback = createInitialData();
    try {
      fs.writeFileSync(activeDbFile, JSON.stringify(fallback, null, 2), 'utf8');
    } catch {
      // ignore write error
    }
    return fallback;
  }
}

let db: StoreDatabase = createInitialData();
let storeLoaded = false;
let storeInitPromise: Promise<void> | null = null;

function getSessionSecret(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret) return envSecret;
  if (!db.sessionSecret) {
    db.sessionSecret = crypto.randomBytes(32).toString('hex');
    saveDatabase();
  }
  return db.sessionSecret;
}

registerCustomerSessionSecretResolver(getSessionSecret);

async function ensureStoreLoaded(): Promise<void> {
  if (storeLoaded) return;
  if (storeInitPromise) {
    await storeInitPromise;
    return;
  }

  storeInitPromise = (async () => {
    const diskSnapshot = loadDatabase();
    if (!isSqlConfigured()) {
      db = diskSnapshot;
      if (!process.env.SESSION_SECRET?.trim() && !db.sessionSecret) {
        db.sessionSecret = crypto.randomBytes(32).toString('hex');
        saveDatabase();
      }
    } else {
      try {
        const sqlSnapshot = await loadOrSeedStoreFromSql(() => {
          if (!process.env.SESSION_SECRET?.trim() && !diskSnapshot.sessionSecret) {
            diskSnapshot.sessionSecret = crypto.randomBytes(32).toString('hex');
          }
          return diskSnapshot;
        });

        db = {
          ...sqlSnapshot,
          settings:
            sqlSnapshot.settings && typeof sqlSnapshot.settings === 'object'
              ? sqlSnapshot.settings
              : diskSnapshot.settings,
          expenses: Array.isArray(sqlSnapshot.expenses) ? sqlSnapshot.expenses : [],
          reviews: Array.isArray(sqlSnapshot.reviews) ? sqlSnapshot.reviews : [],
          adminOwnerUid: sqlSnapshot.adminOwnerUid ?? null,
        };

        if (!process.env.SESSION_SECRET?.trim() && !db.sessionSecret) {
          db.sessionSecret = crypto.randomBytes(32).toString('hex');
          try {
            await saveStoreConfigToSql({ sessionSecret: db.sessionSecret });
          } catch (sqlErr) {
            console.warn('[Store] Failed to persist sessionSecret to SQL:', sqlErr);
          }
        }
      } catch (sqlErr) {
        console.warn('[Store] Cloud SQL unreachable; falling back to local store:', sqlErr);
        markSqlUnavailable();
        db = diskSnapshot;
        if (!process.env.SESSION_SECRET?.trim() && !db.sessionSecret) {
          db.sessionSecret = crypto.randomBytes(32).toString('hex');
          saveDatabase();
        }
      }
    }

    await hydrateStoreFromFirestoreRest(6500).catch((err) => {
      console.warn('[Store] Initial Firestore hydration skipped:', err);
    });

    storeLoaded = true;
  })();

  try {
    await storeInitPromise;
  } finally {
    storeInitPromise = null;
  }
}

function saveDatabase(): void {
  try {
    if (!fs.existsSync(activeDataDir)) {
      fs.mkdirSync(activeDataDir, { recursive: true });
    }
    fs.writeFileSync(activeDbFile, JSON.stringify(db, null, 2), 'utf8');
  } catch {
    try {
      if (!fs.existsSync(FALLBACK_DATA_DIR)) {
        fs.mkdirSync(FALLBACK_DATA_DIR, { recursive: true });
      }
      activeDataDir = FALLBACK_DATA_DIR;
      activeDbFile = FALLBACK_DB_FILE;
      fs.writeFileSync(activeDbFile, JSON.stringify(db, null, 2), 'utf8');
    } catch (err) {
      console.error('Failed to persist store database:', err);
    }
  }
}

async function trySqlWrite(label: string, fn: () => Promise<void>): Promise<void> {
  if (!isSqlConfigured()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  try {
    const writePromise = fn().catch((err) => {
      if (timedOut) {
        console.warn(`[SQL] ${label} background write failed:`, err);
      }
      throw err;
    });
    const timeoutPromise = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve('timeout');
      }, 4000);
    });
    const result = await Promise.race([
      writePromise.then(() => 'done' as const),
      timeoutPromise,
    ]);
    if (result === 'timeout') {
      console.warn(
        `[SQL] ${label} exceeded 4s response window; returning response while SQL completes.`
      );
      void writePromise.catch(() => {});
    }
  } catch (err) {
    const code =
      typeof err === 'object' && err && 'code' in err ? String((err as { code?: unknown }).code) : '';
    const msg = err instanceof Error ? err.message : String(err || '');
    console.warn(`[SQL] ${label} failed; falling back to local disk:`, err);
    if (
      code === 'ECONNREFUSED' ||
      code === 'ENOTFOUND' ||
      code === '28P01' ||
      code === '3D000' ||
      msg.includes('password authentication')
    ) {
      markSqlUnavailable();
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function areCategoriesAtFactoryDefault(cats: Category[]): boolean {
  if (!Array.isArray(cats) || cats.length !== 3) return false;
  const expectedIds = new Set(['cat-moto', 'cat-vivo', 'cat-xiaomi']);
  return cats.every(
    (c) =>
      expectedIds.has(c.id) &&
      (!c.image || !c.image.trim()) &&
      (!c.description || !c.description.trim()) &&
      !c.parentId
  );
}

function hashPassword(password: string, salt?: string): { salt: string; passwordHash: string } {
  const actualSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, actualSalt, 64).toString('hex');
  return { salt: actualSalt, passwordHash: derived };
}

function verifyScryptPassword(password: string, record: AdminAuthRecord): boolean {
  const derived = crypto.scryptSync(password, record.salt, 64);
  const stored = Buffer.from(record.passwordHash, 'hex');
  if (derived.length !== stored.length) return false;
  return crypto.timingSafeEqual(derived, stored);
}

function verifyEnvPasscode(candidate: string, expected: string): boolean {
  const h1 = crypto.createHash('sha256').update(candidate).digest();
  const h2 = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(h1, h2);
}

function createSessionToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      role: 'admin',
      iat: Date.now(),
      exp: Date.now() + 90 * 24 * 60 * 60 * 1000,
      nonce: crypto.randomBytes(8).toString('hex'),
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  const b1 = Buffer.from(sig);
  const b2 = Buffer.from(expectedSig);
  if (b1.length !== b2.length || !crypto.timingSafeEqual(b1, b2)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: number; role?: string };
    return parsed.role === 'admin' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

function normalizePhoneTail(phone: string): string {
  return phone.replace(/\D/g, '').slice(-8);
}

function createCustomerOrderToken(phone: string): string {
  const tail = normalizePhoneTail(phone);
  const payload = Buffer.from(
    JSON.stringify({
      role: 'customer_orders',
      tail,
      iat: Date.now(),
      exp: Date.now() + 30 * 24 * 60 * 60 * 1000,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyCustomerOrderToken(token: string): string | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  const b1 = Buffer.from(sig);
  const b2 = Buffer.from(expectedSig);
  if (b1.length !== b2.length || !crypto.timingSafeEqual(b1, b2)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      exp?: number;
      role?: string;
      tail?: string;
    };
    if (
      parsed.role === 'customer_orders' &&
      typeof parsed.tail === 'string' &&
      parsed.tail.length >= 8 &&
      typeof parsed.exp === 'number' &&
      parsed.exp > Date.now()
    ) {
      return parsed.tail;
    }
    return null;
  } catch {
    return null;
  }
}

const ADMIN_COOKIE_NAME = 'cc_admin_session';
const ADMIN_COOKIE_MAX_AGE_SECONDS = 90 * 24 * 60 * 60;

function parseCookies(req: Request): Record<string, string> {
  const header = req.headers.cookie;
  if (!header || typeof header !== 'string') return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return proto === 'https';
}

function setAdminSessionCookie(req: Request, res: Response, token: string): void {
  const https = isHttpsRequest(req);
  const parts = [
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${ADMIN_COOKIE_MAX_AGE_SECONDS}`,
    'HttpOnly',
    https ? 'Secure' : '',
    https ? 'SameSite=None' : 'SameSite=Lax',
    https ? 'Partitioned' : '',
  ].filter(Boolean);
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearAdminSessionCookie(req: Request, res: Response): void {
  const https = isHttpsRequest(req);
  const parts = [
    `${ADMIN_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    https ? 'Secure' : '',
    https ? 'SameSite=None' : 'SameSite=Lax',
    https ? 'Partitioned' : '',
  ].filter(Boolean);
  res.setHeader('Set-Cookie', parts.join('; '));
}

function setCustomerSessionCookie(req: Request, res: Response, token: string): void {
  const https = isHttpsRequest(req);
  const parts = [
    `${CUSTOMER_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${CUSTOMER_COOKIE_MAX_AGE_SECONDS}`,
    'HttpOnly',
    https ? 'Secure' : '',
    https ? 'SameSite=None' : 'SameSite=Lax',
    https ? 'Partitioned' : '',
  ].filter(Boolean);
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearCustomerSessionCookie(req: Request, res: Response): void {
  const https = isHttpsRequest(req);
  const parts = [
    `${CUSTOMER_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
    https ? 'Secure' : '',
    https ? 'SameSite=None' : 'SameSite=Lax',
    https ? 'Partitioned' : '',
  ].filter(Boolean);
  res.setHeader('Set-Cookie', parts.join('; '));
}

function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim();
}

function extractAdminCookieToken(req: Request): string | null {
  const cookies = parseCookies(req);
  return cookies[ADMIN_COOKIE_NAME] || null;
}

function isSameOriginMutation(req: Request): boolean {
  if (req.headers['x-requested-with'] === 'XMLHttpRequest') return true;
  const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!expectedHost) return false;
  const sourceHeader = req.headers.origin || req.headers.referer;
  if (!sourceHeader || typeof sourceHeader !== 'string') return false;
  try {
    return new URL(sourceHeader).host.toLowerCase() === expectedHost;
  } catch {
    return false;
  }
}

const BOOTSTRAPPED_ADMIN_EMAILS = new Set([
  'classycases.bd@gmail.com',
  'ibrahimzadran.info@gmail.com',
  'mdebrahim.contact@gmail.com',
  'official.fashionlife@gmail.com',
]);

async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  const bearerToken = extractBearerToken(req);
  if (bearerToken) {
    if (verifySessionToken(bearerToken)) {
      next();
      return;
    }
    if (bearerToken.split('.').length === 3) {
      try {
        const decoded = await adminAuth.verifyIdToken(bearerToken);
        const email = (decoded.email || '').trim().toLowerCase();
        const isVerifiedBootstrappedAdmin = Boolean(
          decoded.email_verified && email && BOOTSTRAPPED_ADMIN_EMAILS.has(email)
        );
        const existingUser = isSqlConfigured() ? await getUserByUid(decoded.uid) : null;
        if (
          isVerifiedBootstrappedAdmin ||
          existingUser?.role === 'admin' ||
          (db.adminOwnerUid && db.adminOwnerUid === decoded.uid)
        ) {
          next();
          return;
        }
      } catch {
        // Fall through to cookie / 401
      }
    }
  }

  const cookieToken = extractAdminCookieToken(req);
  if (cookieToken && verifySessionToken(cookieToken)) {
    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase());
    if (isMutation && !isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin request blocked' });
      return;
    }
    next();
    return;
  }

  res.status(401).json({ error: 'Admin authentication required' });
}

function sanitizeSettingsForPublic(settings: StoreSettings) {
  const sc = settings.storefrontConfig;
  const shopPageColumns = ([2, 3, 4, 5].includes(Number(sc?.shopPageColumns))
    ? Number(sc?.shopPageColumns)
    : 5) as 2 | 3 | 4 | 5;
  const homeCustomization = mergeHomeCustomization(sc?.homeCustomization);
  const reviewsEnabled = sc?.reviewsEnabled !== false;
  const homeReviewsOnlyFiveStar = sc?.homeReviewsOnlyFiveStar !== false;

  return {
    storeName: settings.storeName,
    tagline: settings.tagline,
    logoUrl: settings.logoUrl || '',
    faviconUrl: settings.faviconUrl || '',
    orderPrefix: settings.orderPrefix,
    takePreOrders: settings.takePreOrders,
    phone: settings.phone,
    email: settings.email,
    address: settings.address,
    openingHours: settings.openingHours,
    shippingInsideDhaka: settings.shippingInsideDhaka,
    shippingOutsideDhaka: settings.shippingOutsideDhaka,
    freeShippingThreshold: settings.freeShippingThreshold,
    seoTitle: settings.seoTitle || '',
    seoDescription: settings.seoDescription || '',
    updatedAtMs: typeof settings.updatedAtMs === 'number' ? settings.updatedAtMs : undefined,
    reviewsEnabled,
    homeReviewsOnlyFiveStar,
    homeCustomization,
    shopPageColumns,
    storefrontConfig: {
      shopPageColumns,
      showOutOfStock: sc?.showOutOfStock !== false,
      showStockBadgeOnProduct: sc?.showStockBadgeOnProduct !== false,
      showRelatedProducts: sc?.showRelatedProducts !== false,
      checkoutRequireEmail: Boolean(sc?.checkoutRequireEmail),
      checkoutNoteEnabled: sc?.checkoutNoteEnabled !== false,
      thankYouHeadline: sc?.thankYouHeadline || 'Thank you for your order!',
      thankYouMessage: sc?.thankYouMessage || '',
      reviewsEnabled,
      reviewsAutoApprove: sc?.reviewsAutoApprove !== false,
      homeReviewsOnlyFiveStar,
      homeCustomization,
      sizeGuideTitle: sc?.sizeGuideTitle || 'Phone Model & Case Fit Guide',
      sizeGuideNotes: sc?.sizeGuideNotes || '',
      offerPageTitle: sc?.offerPageTitle || 'Flash Deals & Combo Offers',
      offerPageBannerText: sc?.offerPageBannerText || '',
      popupOfferEnabled: Boolean(sc?.popupOfferEnabled),
      popupOfferHeadline: sc?.popupOfferHeadline || '',
      popupOfferCode: sc?.popupOfferCode || '',
    },
    marketingSettings: {
      metaPixelId: settings.marketingSettings?.metaPixelId || '',
      gtmId: settings.marketingSettings?.gtmId || '',
      tiktokPixelId: settings.marketingSettings?.tiktokPixelId || '',
    },
    headerConfig: mergeHeaderConfig(settings.headerConfig),
    footerConfig: mergeFooterConfig(settings.footerConfig, {
      storeName: settings.storeName,
      tagline: settings.tagline,
      phone: settings.phone,
      email: settings.email,
      address: settings.address,
      openingHours: settings.openingHours,
      shippingInsideDhaka: settings.shippingInsideDhaka,
      shippingOutsideDhaka: settings.shippingOutsideDhaka,
      freeShippingThreshold: settings.freeShippingThreshold,
    }),
    paymentGateways: {
      bkash: {
        enabled: settings.paymentGateways.bkash.enabled,
        mode: settings.paymentGateways.bkash.mode,
        logoUrl: settings.paymentGateways.bkash.logoUrl || '',
      },
      nagad: {
        enabled: settings.paymentGateways.nagad.enabled,
        mode: settings.paymentGateways.nagad.mode,
        logoUrl: settings.paymentGateways.nagad.logoUrl || '',
      },
      card: {
        enabled: settings.paymentGateways.card.enabled,
        provider: settings.paymentGateways.card.provider,
        mode: settings.paymentGateways.card.mode,
        logoUrl: settings.paymentGateways.card.logoUrl || '',
      },
      cod: {
        enabled: settings.paymentGateways.cod.enabled,
        logoUrl: settings.paymentGateways.cod.logoUrl || '',
      },
    },
  };
}

type FirestoreFieldVal = {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  timestampValue?: string;
  nullValue?: null;
  arrayValue?: { values?: FirestoreFieldVal[] };
  mapValue?: { fields?: Record<string, FirestoreFieldVal> };
};

function parseFirestoreTimestampMs(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val;
  if (typeof val === 'string' && val.trim()) {
    const ms = Date.parse(val);
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  }
  if (val && typeof val === 'object') {
    const fv = val as FirestoreFieldVal;
    if (fv.timestampValue) {
      const ms = Date.parse(fv.timestampValue);
      return Number.isFinite(ms) && ms > 0 ? ms : 0;
    }
    if (fv.integerValue !== undefined) {
      const n = Number(fv.integerValue);
      return Number.isFinite(n) && n > 0 ? n : 0;
    }
    if (typeof fv.doubleValue === 'number' && Number.isFinite(fv.doubleValue) && fv.doubleValue > 0) {
      return fv.doubleValue;
    }
  }
  return 0;
}

function decodeFirestoreValue(val: FirestoreFieldVal | undefined): unknown {
  if (!val || typeof val !== 'object') return undefined;
  if (val.nullValue !== undefined) return null;
  if (val.stringValue !== undefined) return val.stringValue;
  if (val.booleanValue !== undefined) return val.booleanValue;
  if (val.integerValue !== undefined) {
    const n = Number(val.integerValue);
    return Number.isFinite(n) ? n : 0;
  }
  if (val.doubleValue !== undefined) return val.doubleValue;
  if (val.timestampValue !== undefined) return val.timestampValue;
  if (val.arrayValue) {
    return (val.arrayValue.values || []).map((item) => decodeFirestoreValue(item));
  }
  if (val.mapValue) {
    return decodeFirestoreFields(val.mapValue.fields);
  }
  return undefined;
}

function decodeFirestoreFields(fields?: Record<string, FirestoreFieldVal>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!fields || typeof fields !== 'object') return out;
  for (const [key, val] of Object.entries(fields)) {
    out[key] = decodeFirestoreValue(val);
  }
  return out;
}

interface FirestoreRestDoc {
  id: string;
  fields: Record<string, unknown>;
  updateTimeMs: number;
}

async function fetchFirestorePublicDocRest(
  docPath: string,
  timeoutMs: number
): Promise<FirestoreRestDoc | null> {
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  if (!projectId) return null;
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/${docPath}`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!resp.ok) return null;
  const raw = (await resp.json().catch(() => null)) as {
    name?: string;
    fields?: Record<string, FirestoreFieldVal>;
    updateTime?: string;
  } | null;
  if (!raw?.fields) return null;
  const id = raw.name?.split('/').pop() || docPath.split('/').pop() || '';
  return {
    id,
    fields: decodeFirestoreFields(raw.fields),
    updateTimeMs: Math.max(
      parseFirestoreTimestampMs(raw.updateTime),
      parseFirestoreTimestampMs(raw.fields.updatedAt),
      parseFirestoreTimestampMs(raw.fields.updatedAtMs)
    ),
  };
}

async function runFirestoreActiveQueryRest(
  collectionId: string,
  timeoutMs: number
): Promise<FirestoreRestDoc[]> {
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  if (!projectId) return [];
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents:runQuery`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'active' },
            op: 'EQUAL',
            value: { booleanValue: true },
          },
        },
      },
    }),
  });
  if (!resp.ok) return [];
  const rows = (await resp.json().catch(() => [])) as Array<{
    document?: {
      name?: string;
      fields?: Record<string, FirestoreFieldVal>;
      updateTime?: string;
    };
  }>;
  const docs: FirestoreRestDoc[] = [];
  for (const row of rows) {
    const doc = row.document;
    if (!doc?.fields) continue;
    const id = doc.name?.split('/').pop() || '';
    if (!id) continue;
    docs.push({
      id,
      fields: decodeFirestoreFields(doc.fields),
      updateTimeMs: Math.max(
        parseFirestoreTimestampMs(doc.updateTime),
        parseFirestoreTimestampMs(doc.fields.updatedAt),
        parseFirestoreTimestampMs(doc.fields.updatedAtMs)
      ),
    });
  }
  return docs;
}

function areSettingsAtFactoryDefaultServer(s: StoreSettings | undefined): boolean {
  if (!s) return true;
  if (typeof s.updatedAtMs === 'number' && s.updatedAtMs > 0) return false;
  return (
    s.storeName === 'Classy Cases' &&
    !s.logoUrl &&
    !s.faviconUrl &&
    s.phone === '01799576210' &&
    s.email === 'mdebrahim.contact@gmail.com'
  );
}

let lastFirestoreRefreshAt = 0;
let firestoreRefreshInFlight: Promise<void> | null = null;

async function hydrateStoreFromFirestoreRest(timeoutMs = 2500): Promise<void> {
  lastFirestoreRefreshAt = Date.now();
  const [heroConfigRes, heroSlidesRes, settingsRes, categoriesRes, productsRes] =
    await Promise.allSettled([
      fetchFirestorePublicDocRest('heroConfig/default', timeoutMs),
      runFirestoreActiveQueryRest('heroVideos', timeoutMs),
      fetchFirestorePublicDocRest('storeSettings/public', timeoutMs),
      runFirestoreActiveQueryRest('categories', timeoutMs),
      runFirestoreActiveQueryRest('products', timeoutMs),
    ]);

  let configChanged = false;
  const initialSettingsTs =
    typeof db.settings.updatedAtMs === 'number' && Number.isFinite(db.settings.updatedAtMs)
      ? db.settings.updatedAtMs
      : 0;
  const initialSettingsAtFactoryDefault = areSettingsAtFactoryDefaultServer(db.settings);

  // 1. Hero Videos + Hero Playback Config
  const heroConfigDoc = heroConfigRes.status === 'fulfilled' ? heroConfigRes.value : null;
  const heroSlideDocs = heroSlidesRes.status === 'fulfilled' ? heroSlidesRes.value : [];
  if (heroSlideDocs.length > 0) {
    const parsedSlides: HeroVideoSlideConfig[] = heroSlideDocs
      .map((d, idx) => {
        const f = d.fields;
        const videoSrc = typeof f.videoSrc === 'string' ? f.videoSrc.trim() : '';
        if (!videoSrc) return null;
        return {
          id: d.id,
          label: typeof f.label === 'string' && f.label.trim() ? f.label.trim() : 'Hero Slide',
          kicker: typeof f.kicker === 'string' ? f.kicker : '',
          headline:
            typeof f.headline === 'string' && f.headline.trim()
              ? f.headline.trim()
              : 'New Arrival Showcase',
          description: typeof f.description === 'string' ? f.description : '',
          videoSrc,
          posterSrc: typeof f.posterSrc === 'string' ? f.posterSrc : '',
          posterAlt: typeof f.posterAlt === 'string' ? f.posterAlt : 'Featured phone case showcase',
          categoryTarget:
            typeof f.categoryTarget === 'string' && f.categoryTarget.trim()
              ? f.categoryTarget
              : 'All',
          featuredProductId: typeof f.featuredProductId === 'string' ? f.featuredProductId : '',
          startingPrice:
            typeof f.startingPrice === 'number' && Number.isFinite(f.startingPrice)
              ? f.startingPrice
              : 0,
          sortOrder:
            typeof f.sortOrder === 'number' && Number.isFinite(f.sortOrder)
              ? f.sortOrder
              : idx,
          active: f.active !== false,
          ...(d.updateTimeMs > 0 ? { updatedAtMs: d.updateTimeMs } : {}),
        };
      })
      .filter((item): item is HeroVideoSlideConfig => Boolean(item))
      .sort((a, b) => a.sortOrder - b.sortOrder);

    if (parsedSlides.length > 0) {
      const maxSlideTs = heroSlideDocs.reduce((acc, d) => Math.max(acc, d.updateTimeMs), 0);
      const remoteConfigTs = heroConfigDoc?.updateTimeMs || 0;
      const firestoreHeroTs = Math.max(remoteConfigTs, maxSlideTs);
      const sqlHeroTs =
        typeof db.settings.heroVideos?.config?.updatedAtMs === 'number' &&
        Number.isFinite(db.settings.heroVideos.config.updatedAtMs)
          ? db.settings.heroVideos.config.updatedAtMs
          : 0;
      const hasExistingHero =
        Boolean(db.settings.heroVideos?.slides && db.settings.heroVideos.slides.length > 0);

      if (!hasExistingHero || firestoreHeroTs > sqlHeroTs) {
        const cf = heroConfigDoc?.fields || {};
        const rawMobile =
          cf.mobileLayout && typeof cf.mobileLayout === 'object'
            ? (cf.mobileLayout as Partial<HeroMobileLayoutConfig>)
            : {};
        const prevMobile = db.settings.heroVideos?.config?.mobileLayout || {
          position: 'bottom-left',
          textSize: 'xs',
          showKicker: false,
          showDescription: false,
          showExploreButton: true,
          showProductButton: false,
          showArrows: false,
        };
        const mergedMobile: HeroMobileLayoutConfig = {
          position:
            rawMobile.position === 'center' || rawMobile.position === 'top-left' || rawMobile.position === 'bottom-left'
              ? rawMobile.position
              : prevMobile.position,
          textSize:
            rawMobile.textSize === 'xs' || rawMobile.textSize === 'sm' || rawMobile.textSize === 'md'
              ? rawMobile.textSize
              : prevMobile.textSize,
          showKicker:
            typeof rawMobile.showKicker === 'boolean' ? rawMobile.showKicker : prevMobile.showKicker,
          showDescription:
            typeof rawMobile.showDescription === 'boolean'
              ? rawMobile.showDescription
              : prevMobile.showDescription,
          showExploreButton:
            typeof rawMobile.showExploreButton === 'boolean'
              ? rawMobile.showExploreButton
              : prevMobile.showExploreButton,
          showProductButton:
            typeof rawMobile.showProductButton === 'boolean'
              ? rawMobile.showProductButton
              : prevMobile.showProductButton,
          showArrows:
            typeof rawMobile.showArrows === 'boolean' ? rawMobile.showArrows : prevMobile.showArrows,
        };
        const reqActiveId = typeof cf.activeSlideId === 'string' ? cf.activeSlideId.trim() : '';
        const activeSlideId = parsedSlides.some((s) => s.id === reqActiveId)
          ? reqActiveId
          : parsedSlides.some((s) => s.id === db.settings.heroVideos?.config?.activeSlideId)
            ? (db.settings.heroVideos?.config?.activeSlideId as string)
            : parsedSlides[0].id;
        const autoAdvanceSeconds =
          typeof cf.autoAdvanceSeconds === 'number' && Number.isFinite(cf.autoAdvanceSeconds)
            ? Math.min(30, Math.max(3, Math.round(cf.autoAdvanceSeconds)))
            : db.settings.heroVideos?.config?.autoAdvanceSeconds || 9;

        db.settings.heroVideos = {
          slides: parsedSlides,
          config: {
            activeSlideId,
            autoAdvanceSeconds,
            mobileLayout: mergedMobile,
            updatedAtMs: firestoreHeroTs > 0 ? firestoreHeroTs : Date.now(),
          },
          hiddenBuiltInVideos: db.settings.heroVideos?.hiddenBuiltInVideos || [],
        };
        configChanged = true;
      }
    }
  }

  // 2. Public Store Settings
  let settingsHydratedFromFirestore = false;
  const settingsDoc = settingsRes.status === 'fulfilled' ? settingsRes.value : null;
  if (settingsDoc) {
    const sf = settingsDoc.fields;
    const remoteTs = settingsDoc.updateTimeMs;
    const localTs = initialSettingsTs;
    const localDefault = initialSettingsAtFactoryDefault;

    if (remoteTs > localTs || (localDefault && (remoteTs > 0 || (typeof sf.storeName === 'string' && sf.storeName !== 'Classy Cases')))) {
      const storeName =
        typeof sf.storeName === 'string' && sf.storeName.trim()
          ? sf.storeName.trim()
          : db.settings.storeName;
      const tagline = typeof sf.tagline === 'string' ? sf.tagline : db.settings.tagline;
      const phone = typeof sf.phone === 'string' ? sf.phone : db.settings.phone;
      const email = typeof sf.email === 'string' ? sf.email : db.settings.email;
      const address = typeof sf.address === 'string' ? sf.address : db.settings.address;
      const openingHours =
        typeof sf.openingHours === 'string' ? sf.openingHours : db.settings.openingHours;
      const shippingInsideDhaka =
        typeof sf.shippingInsideDhaka === 'number' && Number.isFinite(sf.shippingInsideDhaka)
          ? Math.max(0, sf.shippingInsideDhaka)
          : db.settings.shippingInsideDhaka;
      const shippingOutsideDhaka =
        typeof sf.shippingOutsideDhaka === 'number' && Number.isFinite(sf.shippingOutsideDhaka)
          ? Math.max(0, sf.shippingOutsideDhaka)
          : db.settings.shippingOutsideDhaka;
      const freeShippingThreshold =
        typeof sf.freeShippingThreshold === 'number' && Number.isFinite(sf.freeShippingThreshold)
          ? Math.max(0, sf.freeShippingThreshold)
          : db.settings.freeShippingThreshold;

      const scRaw =
        sf.storefrontConfig && typeof sf.storefrontConfig === 'object'
          ? (sf.storefrontConfig as Partial<StoreSettings['storefrontConfig']>)
          : undefined;
      const pgRaw =
        sf.paymentGatewaysPublic && typeof sf.paymentGatewaysPublic === 'object'
          ? (sf.paymentGatewaysPublic as Record<string, Record<string, unknown>>)
          : undefined;
      const msRaw =
        sf.marketingSettings && typeof sf.marketingSettings === 'object'
          ? (sf.marketingSettings as Record<string, unknown>)
          : undefined;

      db.settings = {
        ...db.settings,
        storeName,
        tagline,
        logoUrl: typeof sf.logoUrl === 'string' ? sf.logoUrl : db.settings.logoUrl,
        faviconUrl: typeof sf.faviconUrl === 'string' ? sf.faviconUrl : db.settings.faviconUrl,
        orderPrefix:
          typeof sf.orderPrefix === 'string' ? sf.orderPrefix : db.settings.orderPrefix,
        takePreOrders:
          typeof sf.takePreOrders === 'boolean' ? sf.takePreOrders : db.settings.takePreOrders,
        phone,
        email,
        address,
        openingHours,
        shippingInsideDhaka,
        shippingOutsideDhaka,
        freeShippingThreshold,
        seoTitle: typeof sf.seoTitle === 'string' ? sf.seoTitle : db.settings.seoTitle,
        seoDescription:
          typeof sf.seoDescription === 'string' ? sf.seoDescription : db.settings.seoDescription,
        ...(scRaw
          ? {
              storefrontConfig: {
                ...(db.settings.storefrontConfig || {}),
                ...scRaw,
                shopPageColumns: [2, 3, 4, 5].includes(Number(scRaw.shopPageColumns))
                  ? (Number(scRaw.shopPageColumns) as 2 | 3 | 4 | 5)
                  : db.settings.storefrontConfig?.shopPageColumns || 5,
                homeCustomization: mergeHomeCustomization(
                  scRaw.homeCustomization || db.settings.storefrontConfig?.homeCustomization
                ),
              } as StoreSettings['storefrontConfig'],
            }
          : {}),
        ...(sf.headerConfig && typeof sf.headerConfig === 'object'
          ? {
              headerConfig: mergeHeaderConfig(
                sf.headerConfig as Partial<StoreSettings['headerConfig']>
              ),
            }
          : {}),
        ...(sf.footerConfig && typeof sf.footerConfig === 'object'
          ? {
              footerConfig: mergeFooterConfig(
                sf.footerConfig as Partial<StoreSettings['footerConfig']>,
                {
                  storeName,
                  tagline,
                  phone,
                  email,
                  address,
                  openingHours,
                  shippingInsideDhaka,
                  shippingOutsideDhaka,
                  freeShippingThreshold,
                }
              ),
            }
          : {}),
        ...(msRaw
          ? {
              marketingSettings: {
                metaPixelId:
                  typeof msRaw.metaPixelId === 'string'
                    ? msRaw.metaPixelId
                    : db.settings.marketingSettings?.metaPixelId || '',
                gtmId:
                  typeof msRaw.gtmId === 'string'
                    ? msRaw.gtmId
                    : db.settings.marketingSettings?.gtmId || '',
                tiktokPixelId:
                  typeof msRaw.tiktokPixelId === 'string'
                    ? msRaw.tiktokPixelId
                    : db.settings.marketingSettings?.tiktokPixelId || '',
              },
            }
          : {}),
        ...(pgRaw
          ? {
              paymentGateways: {
                bkash: {
                  ...db.settings.paymentGateways.bkash,
                  enabled:
                    pgRaw.bkash?.enabled !== undefined
                      ? Boolean(pgRaw.bkash.enabled)
                      : db.settings.paymentGateways.bkash.enabled,
                  mode:
                    pgRaw.bkash?.mode === 'live' || pgRaw.bkash?.mode === 'sandbox'
                      ? pgRaw.bkash.mode
                      : db.settings.paymentGateways.bkash.mode,
                  logoUrl:
                    typeof pgRaw.bkash?.logoUrl === 'string'
                      ? pgRaw.bkash.logoUrl
                      : db.settings.paymentGateways.bkash.logoUrl,
                },
                nagad: {
                  ...db.settings.paymentGateways.nagad,
                  enabled:
                    pgRaw.nagad?.enabled !== undefined
                      ? Boolean(pgRaw.nagad.enabled)
                      : db.settings.paymentGateways.nagad.enabled,
                  mode:
                    pgRaw.nagad?.mode === 'live' || pgRaw.nagad?.mode === 'sandbox'
                      ? pgRaw.nagad.mode
                      : db.settings.paymentGateways.nagad.mode,
                  logoUrl:
                    typeof pgRaw.nagad?.logoUrl === 'string'
                      ? pgRaw.nagad.logoUrl
                      : db.settings.paymentGateways.nagad.logoUrl,
                },
                card: {
                  ...db.settings.paymentGateways.card,
                  enabled:
                    pgRaw.card?.enabled !== undefined
                      ? Boolean(pgRaw.card.enabled)
                      : db.settings.paymentGateways.card.enabled,
                  provider:
                    typeof pgRaw.card?.provider === 'string' && pgRaw.card.provider
                      ? pgRaw.card.provider
                      : db.settings.paymentGateways.card.provider,
                  mode:
                    pgRaw.card?.mode === 'live' || pgRaw.card?.mode === 'sandbox'
                      ? pgRaw.card.mode
                      : db.settings.paymentGateways.card.mode,
                  logoUrl:
                    typeof pgRaw.card?.logoUrl === 'string'
                      ? pgRaw.card.logoUrl
                      : db.settings.paymentGateways.card.logoUrl,
                },
                cod: {
                  ...db.settings.paymentGateways.cod,
                  enabled:
                    pgRaw.cod?.enabled !== undefined
                      ? Boolean(pgRaw.cod.enabled)
                      : db.settings.paymentGateways.cod.enabled,
                  logoUrl:
                    typeof pgRaw.cod?.logoUrl === 'string'
                      ? pgRaw.cod.logoUrl
                      : db.settings.paymentGateways.cod.logoUrl,
                },
              },
            }
          : {}),
        updatedAtMs: Math.max(localTs, remoteTs, Date.now() > 0 ? remoteTs : 1),
      };
      configChanged = true;
      settingsHydratedFromFirestore = true;
    }
  }

  // 3. Categories
  const categoryDocs = categoriesRes.status === 'fulfilled' ? categoriesRes.value : [];
  if (categoryDocs.length > 0) {
    const parsedCategories: Category[] = categoryDocs
      .map((d, idx) => {
        const f = d.fields;
        const name = typeof f.name === 'string' && f.name.trim() ? f.name.trim() : 'Category';
        const slug =
          typeof f.slug === 'string' && f.slug.trim()
            ? f.slug.trim()
            : name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || d.id;
        const bk = f.brandKey;
        const brandKey: Category['brandKey'] =
          bk === 'motorola' || bk === 'vivo' || bk === 'xiaomi' || bk === 'custom' ? bk : 'custom';
        return {
          cat: {
            id: d.id,
            name,
            slug,
            brandKey,
            featured: f.featured !== false,
            active: f.active !== false,
            parentId: typeof f.parentId === 'string' ? f.parentId.trim() : '',
            description: typeof f.description === 'string' ? f.description : '',
            googleCategory: typeof f.googleCategory === 'string' ? f.googleCategory : '',
            seoTitle: typeof f.seoTitle === 'string' ? f.seoTitle : '',
            seoDescription: typeof f.seoDescription === 'string' ? f.seoDescription : '',
            image: typeof f.image === 'string' ? f.image : '',
            shippingClass: typeof f.shippingClass === 'string' ? f.shippingClass : 'No class',
            isDefault: Boolean(f.isDefault),
          } as Category,
          sortOrder:
            typeof f.sortOrder === 'number' && Number.isFinite(f.sortOrder) ? f.sortOrder : idx,
        };
      })
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((item) => item.cat);

    const localCatsDefault = areCategoriesAtFactoryDefault(db.categories);
    const remoteCatsDefault = areCategoriesAtFactoryDefault(parsedCategories);
    const maxCatRemoteTs = categoryDocs.reduce((acc, d) => Math.max(acc, d.updateTimeMs), 0);
    const localCatsTs =
      db.settings.categoriesUpdatedAtMs ||
      (db.categoriesModified ? db.settings.updatedAtMs || 0 : 0);

    if (
      (!db.categoriesModified && localCatsDefault && !remoteCatsDefault) ||
      (settingsHydratedFromFirestore && !remoteCatsDefault) ||
      (maxCatRemoteTs > localCatsTs &&
        !remoteCatsDefault &&
        JSON.stringify(parsedCategories) !== JSON.stringify(db.categories))
    ) {
      db.categories = parsedCategories;
      db.categoriesModified = true;
      db.settings.categoriesUpdatedAtMs = Math.max(
        db.settings.categoriesUpdatedAtMs || 0,
        maxCatRemoteTs
      );
      configChanged = true;
      if (isSqlConfigured()) {
        await trySqlWrite('hydrateCategoriesFromFirestore', () =>
          replaceCategoriesInSql(parsedCategories, true)
        );
      }
    }
  }

  // 4. Products
  const productDocs = productsRes.status === 'fulfilled' ? productsRes.value : [];
  if (productDocs.length > 0) {
    const parsedProducts: Array<Product & { sortOrder: number }> = productDocs
      .map((d, idx) => {
        const f = d.fields;
        const price = typeof f.price === 'number' && Number.isFinite(f.price) ? Math.max(0, f.price) : 0;
        const originalPrice =
          typeof f.originalPrice === 'number' && Number.isFinite(f.originalPrice)
            ? Math.max(0, f.originalPrice)
            : price;
        const brandModels = Array.isArray(f.brandModels)
          ? f.brandModels.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
          : [];
        return {
          id: d.id,
          title: typeof f.title === 'string' && f.title.trim() ? f.title.trim() : 'Phone Case',
          slug: typeof f.slug === 'string' && f.slug.trim() ? f.slug.trim() : d.id,
          category:
            typeof f.category === 'string' && f.category.trim() ? f.category.trim() : 'Motorola',
          brand: typeof f.brand === 'string' ? f.brand : '',
          alsoShowIn: Array.isArray(f.alsoShowIn)
            ? f.alsoShowIn.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            : [],
          brandModels: brandModels.length > 0 ? brandModels : ['Standard Fit'],
          variantOptions: Array.isArray(f.variantOptions)
            ? (f.variantOptions as ProductVariantOption[])
            : [],
          variants: Array.isArray(f.variants) ? (f.variants as ProductVariant[]) : [],
          price,
          originalPrice,
          costPrice:
            typeof f.costPrice === 'number' && Number.isFinite(f.costPrice)
              ? Math.max(0, f.costPrice)
              : 0,
          discountPercent:
            originalPrice > price
              ? Math.round(((originalPrice - price) / originalPrice) * 100)
              : 0,
          stock:
            typeof f.stock === 'number' && Number.isFinite(f.stock)
              ? Math.max(0, Math.floor(f.stock))
              : 0,
          lowStockThreshold:
            typeof f.lowStockThreshold === 'number' && Number.isFinite(f.lowStockThreshold)
              ? Math.max(0, Math.floor(f.lowStockThreshold))
              : 5,
          trackStock: f.trackStock !== false,
          preOrderMode: (
            f.preOrderMode === 'allow' || f.preOrderMode === 'disallow'
              ? f.preOrderMode
              : 'store_default'
          ) as Product['preOrderMode'],
          sku: typeof f.sku === 'string' ? f.sku : '',
          image:
            typeof f.image === 'string' && f.image.trim()
              ? f.image.trim()
              : '/src/assets/images/case_magsafe_frosted_gold_1795455910914.jpg',
          galleryImages: Array.isArray(f.galleryImages)
            ? f.galleryImages.filter((g): g is string => typeof g === 'string' && g.trim().length > 0).slice(0, 4)
            : [],
          shortDescription: typeof f.shortDescription === 'string' ? f.shortDescription : '',
          description: typeof f.description === 'string' ? f.description : '',
          requiresShipping: f.requiresShipping !== false,
          weightKg:
            typeof f.weightKg === 'number' && Number.isFinite(f.weightKg)
              ? Math.max(0, f.weightKg)
              : 0.5,
          shippingClass: typeof f.shippingClass === 'string' ? f.shippingClass : 'No class',
          specifications: Array.isArray(f.specifications)
            ? (f.specifications as Product['specifications'])
            : [],
          customerPrompt: typeof f.customerPrompt === 'string' ? f.customerPrompt : '',
          seoTitle: typeof f.seoTitle === 'string' ? f.seoTitle : '',
          seoDescription: typeof f.seoDescription === 'string' ? f.seoDescription : '',
          active: f.active !== false,
          featured: Boolean(f.featured),
          createdAt:
            typeof f.createdAtIso === 'string' && f.createdAtIso
              ? f.createdAtIso
              : new Date().toISOString(),
          updatedAtMs: d.updateTimeMs || undefined,
          sortOrder:
            typeof f.sortOrder === 'number' && Number.isFinite(f.sortOrder) ? f.sortOrder : idx,
        };
      })
      .sort((a, b) => a.sortOrder - b.sortOrder);

    const maxRemoteProdTs = parsedProducts.reduce(
      (acc, p) => Math.max(acc, p.updatedAtMs || 0),
      0
    );
    const maxSqlProdTs = db.products.reduce(
      (acc, p) => Math.max(acc, p.updatedAtMs || 0),
      0
    );

    if (!db.catalogModified || maxRemoteProdTs > maxSqlProdTs) {
      const cleanedProducts: Product[] = parsedProducts.map(({ sortOrder: _s, ...p }) => p);
      db.products = cleanedProducts;
      db.catalogModified = true;
      configChanged = true;
      if (isSqlConfigured()) {
        await trySqlWrite('hydrateProductsFromFirestore', () =>
          replaceProductsInSql(cleanedProducts)
        );
      }
    }
  }

  if (configChanged) {
    if (isSqlConfigured()) {
      await trySqlWrite('hydrateConfigFromFirestore', () =>
        saveStoreConfigToSql({
          settings: db.settings,
          catalogModified: Boolean(db.catalogModified),
          categoriesModified: Boolean(db.categoriesModified),
        })
      );
    }
    saveDatabase();
  }
}

function maybeRefreshFromFirestoreBackground(): void {
  const now = Date.now();
  if (firestoreRefreshInFlight || now - lastFirestoreRefreshAt < 20_000) {
    return;
  }
  firestoreRefreshInFlight = hydrateStoreFromFirestoreRest(6500)
    .catch(() => {})
    .finally(() => {
      firestoreRefreshInFlight = null;
    });
}

async function ensureFreshStoreForPublicRead(): Promise<void> {
  const looksDefaultOrCold =
    areSettingsAtFactoryDefaultServer(db.settings) ||
    !db.catalogModified ||
    areCategoriesAtFactoryDefault(db.categories) ||
    !(db.settings.heroVideos?.slides && db.settings.heroVideos.slides.length > 0);

  if (firestoreRefreshInFlight) {
    await Promise.race([
      firestoreRefreshInFlight,
      new Promise<void>((resolve) => setTimeout(resolve, 6500)),
    ]).catch(() => {});
    return;
  }

  if (looksDefaultOrCold) {
    firestoreRefreshInFlight = hydrateStoreFromFirestoreRest(6500)
      .catch(() => {})
      .finally(() => {
        firestoreRefreshInFlight = null;
      });
    await firestoreRefreshInFlight;
    return;
  }

  maybeRefreshFromFirestoreBackground();
}

async function findActiveCouponInFirestoreRest(code: string): Promise<Coupon | null> {
  try {
    const projectId = firebaseConfig.projectId;
    const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
    if (!projectId || !code) return null;
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents:runQuery`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'coupons' }],
          where: {
            compositeFilter: {
              op: 'AND',
              filters: [
                { fieldFilter: { field: { fieldPath: 'active' }, op: 'EQUAL', value: { booleanValue: true } } },
                { fieldFilter: { field: { fieldPath: 'code' }, op: 'EQUAL', value: { stringValue: code } } },
              ],
            },
          },
          limit: 1,
        },
      }),
    });
    if (!resp.ok) return null;
    const rows = (await resp.json().catch(() => [])) as Array<{
      document?: { name?: string; fields?: Record<string, FirestoreFieldVal> };
    }>;
    const docData = rows.find((r) => r.document?.fields)?.document;
    if (!docData?.fields) return null;
    const f = docData.fields;
    const pct = Number(f.discountPercent?.integerValue ?? f.discountPercent?.doubleValue ?? 0);
    if (!Number.isFinite(pct) || pct < 1 || pct > 90) return null;
    const id = docData.name?.split('/').pop() || `coup-${code.toLowerCase()}`;
    const coupon: Coupon = { id, code, discountPercent: pct, active: true };
    if (!db.coupons.some((c) => c.code === code)) {
      db.coupons.push(coupon);
      saveDatabase();
    }
    return coupon;
  } catch {
    return null;
  }
}

async function findActiveProductInFirestoreRest(productId: string): Promise<Product | null> {
  try {
    const projectId = firebaseConfig.projectId;
    const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
    if (!projectId || !productId || !/^[a-zA-Z0-9_-]+$/.test(productId)) return null;
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/products/${encodeURIComponent(productId)}`;
    const resp = await fetch(url);
    if (!resp.ok) return null;
    const docData = (await resp.json().catch(() => null)) as {
      fields?: Record<string, FirestoreFieldVal>;
    } | null;
    const f = docData?.fields;
    if (!f || f.active?.booleanValue === false) return null;
    const price = Number(f.price?.integerValue ?? f.price?.doubleValue ?? 0);
    const originalPrice = Number(f.originalPrice?.integerValue ?? f.originalPrice?.doubleValue ?? price);
    const stock = Number(f.stock?.integerValue ?? f.stock?.doubleValue ?? 0);
    const brandModels = (f.brandModels?.arrayValue?.values || [])
      .map((v) => v.stringValue || '')
      .filter(Boolean);
    const hydrated: Product = {
      id: productId,
      title: f.title?.stringValue || 'Phone Case',
      slug: f.slug?.stringValue || productId,
      category: f.category?.stringValue || 'Motorola',
      brand: f.brand?.stringValue || '',
      brandModels: brandModels.length > 0 ? brandModels : ['Standard Fit'],
      price: Math.max(0, price),
      originalPrice: Math.max(0, originalPrice),
      discountPercent: Math.min(
        100,
        Math.max(
          0,
          Number(f.discountPercent?.integerValue ?? f.discountPercent?.doubleValue ?? 0) ||
            (originalPrice > price ? Math.round(((originalPrice - price) / originalPrice) * 100) : 0)
        )
      ),
      stock: Math.max(0, Math.floor(stock)),
      sku: f.sku?.stringValue || '',
      image: f.image?.stringValue || '',
      description: f.description?.stringValue || '',
      active: true,
      featured: Boolean(f.featured?.booleanValue),
      createdAt: f.createdAtIso?.stringValue || new Date().toISOString(),
    };
    if (!db.products.some((p) => p.id === hydrated.id)) {
      db.products.push(hydrated);
      saveDatabase();
    }
    return hydrated;
  } catch {
    return null;
  }
}

function buildOrderCalculation(
  rawItems: Array<{ productId: string; quantity: number; model?: string }>,
  deliveryArea: 'inside_dhaka' | 'outside_dhaka',
  couponCode?: string
) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new Error('Cart is empty');
  }

  const orderItems: OrderItem[] = [];
  let subtotal = 0;

  for (const reqItem of rawItems) {
    if (!reqItem || typeof reqItem.productId !== 'string' || !Number.isInteger(reqItem.quantity) || reqItem.quantity < 1) {
      throw new Error('Invalid order item');
    }
    const product = db.products.find((p) => p.id === reqItem.productId);
    if (!product) {
      throw new Error('Product not found');
    }
    if (!db.settings.takePreOrders && product.stock < reqItem.quantity) {
      throw new Error(`Insufficient stock for ${product.title}`);
    }
    const lineTotal = product.price * reqItem.quantity;
    subtotal += lineTotal;
    orderItems.push({
      productId: product.id,
      title: product.title,
      model: (reqItem.model || product.brandModels[0] || 'Standard Fit').slice(0, 80),
      image: product.image,
      price: product.price,
      quantity: reqItem.quantity,
    });
  }

  let discountAmount = 0;
  let appliedCoupon: string | undefined;
  if (couponCode && typeof couponCode === 'string') {
    const normalized = couponCode.trim().toUpperCase();
    const coupon = db.coupons.find((c) => c.code === normalized && c.active);
    if (coupon) {
      discountAmount = Math.round((subtotal * coupon.discountPercent) / 100);
      appliedCoupon = coupon.code;
    }
  }

  const afterDiscount = Math.max(0, subtotal - discountAmount);
  const baseShipping =
    deliveryArea === 'outside_dhaka' ? db.settings.shippingOutsideDhaka : db.settings.shippingInsideDhaka;
  const shippingFee =
    db.settings.freeShippingThreshold > 0 && afterDiscount >= db.settings.freeShippingThreshold ? 0 : baseShipping;
  const total = afterDiscount + shippingFee;

  return { orderItems, subtotal, discountAmount, appliedCoupon, shippingFee, total };
}

async function finalizeOrder(params: {
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  deliveryAddress: string;
  deliveryArea: 'inside_dhaka' | 'outside_dhaka';
  items: OrderItem[];
  subtotal: number;
  shippingFee: number;
  discountAmount: number;
  couponCode?: string;
  total: number;
  paymentMethod: PaymentMethod;
  paymentStatus: 'paid' | 'pending';
  transactionId: string;
  source: 'Web' | 'POS';
  channel: string;
  userId?: number;
  firebaseUid?: string;
}): Promise<Order> {
  const num = db.settings.nextOrderNumber;
  db.settings.nextOrderNumber += 1;
  const orderNumber = `${db.settings.orderPrefix}${num}`;
  const now = new Date().toISOString();

  const updatedProducts: Product[] = [];
  for (const item of params.items) {
    const product = db.products.find((p) => p.id === item.productId);
    if (product) {
      product.stock = Math.max(0, product.stock - item.quantity);
      updatedProducts.push(product);
    }
  }

  const order: Order = {
    id: `ord-${crypto.randomUUID().slice(0, 8)}`,
    orderNumber,
    customerName: params.customerName,
    customerPhone: params.customerPhone,
    customerEmail: params.customerEmail,
    deliveryAddress: params.deliveryAddress,
    deliveryArea: params.deliveryArea,
    items: params.items,
    subtotal: params.subtotal,
    shippingFee: params.shippingFee,
    discountAmount: params.discountAmount,
    couponCode: params.couponCode,
    total: params.total,
    paymentMethod: params.paymentMethod,
    paymentStatus: params.paymentStatus,
    fulfillmentStatus: params.paymentStatus === 'paid' ? 'confirmed' : 'pending',
    transactionId: params.transactionId,
    source: params.source,
    channel: params.channel,
    firebaseUid: params.firebaseUid,
    createdAt: now,
    updatedAt: now,
  };

  if (isSqlConfigured()) {
    await insertOrderToSql(order, db.settings, updatedProducts, params.userId);
  }
  db.orders.unshift(order);
  saveDatabase();
  return order;
}

function computeDashboardAnalytics(): DashboardAnalytics {
  const validOrders = db.orders.filter((o) => o.fulfillmentStatus !== 'cancelled');
  const totalOrders = validOrders.length;
  const bookedSales = validOrders.reduce((acc, o) => acc + o.total, 0);
  const deliveredSales = validOrders
    .filter((o) => o.fulfillmentStatus === 'delivered' || o.paymentStatus === 'paid')
    .reduce((acc, o) => acc + o.total, 0);
  const estimateFromOrders = validOrders.reduce((acc, o) => acc + Math.round(o.total * 0.35), 0);

  const placedCount = validOrders.length;
  const shippedOrDeliveredCount = validOrders.filter(
    (o) => o.fulfillmentStatus === 'shipped' || o.fulfillmentStatus === 'delivered'
  ).length;

  const needsAttentionOrders = validOrders.filter(
    (o) => o.fulfillmentStatus === 'pending' || o.fulfillmentStatus === 'confirmed'
  );

  const hourBuckets = [0, 3, 6, 9, 12, 15, 18, 21];
  const todayStr = new Date().toISOString().slice(0, 10);
  const yesterdayDate = new Date(Date.now() - 86400000).toISOString().slice(0, 10);

  const hourlySeries = hourBuckets.map((h) => {
    const label = h === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h - 12} PM`;
    const today = validOrders.filter((o) => {
      if (!o.createdAt.startsWith(todayStr)) return false;
      const oh = new Date(o.createdAt).getHours();
      return oh >= h && oh < h + 3;
    }).length;
    const yesterday = validOrders.filter((o) => {
      if (!o.createdAt.startsWith(yesterdayDate)) return false;
      const oh = new Date(o.createdAt).getHours();
      return oh >= h && oh < h + 3;
    }).length;
    return { label, today, yesterday };
  });

  const dayLabel = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const orderVolumeSeries = [{ label: dayLabel, placed: placedCount, shipped: shippedOrDeliveredCount }];

  const productMap = new Map<string, { productId: string; title: string; image: string; unitsSold: number; revenue: number }>();
  for (const ord of validOrders) {
    for (const item of ord.items) {
      const existing = productMap.get(item.productId) || {
        productId: item.productId,
        title: item.title,
        image: item.image,
        unitsSold: 0,
        revenue: 0,
      };
      existing.unitsSold += item.quantity;
      existing.revenue += item.price * item.quantity;
      productMap.set(item.productId, existing);
    }
  }
  const topProducts = Array.from(productMap.values()).sort((a, b) => b.unitsSold - a.unitsSold).slice(0, 5);

  const sourceMap = new Map<string, { source: string; count: number; total: number }>();
  const channelMap = new Map<string, { channel: string; count: number; total: number }>();
  for (const ord of validOrders) {
    const s = sourceMap.get(ord.source) || { source: ord.source, count: 0, total: 0 };
    s.count += 1;
    s.total += ord.total;
    sourceMap.set(ord.source, s);

    const c = channelMap.get(ord.channel) || { channel: ord.channel, count: 0, total: 0 };
    c.count += 1;
    c.total += ord.total;
    channelMap.set(ord.channel, c);
  }

  return {
    totalOrders,
    bookedSales,
    deliveredSales,
    estimateFromOrders,
    placedCount,
    shippedOrDeliveredCount,
    needsAttentionOrders,
    hourlySeries,
    orderVolumeSeries,
    topProducts,
    ordersBySource: Array.from(sourceMap.values()),
    salesByChannel: Array.from(channelMap.values()),
    totalProducts: db.products.length,
    lowStockProducts: db.products.filter((p) => p.trackStock !== false && p.stock < 5),
  };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);

  const ensureHeroVideosDir = () => {
    const dir = path.resolve(activeDataDir, 'hero-videos');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
  };

  const getPublicHeroVideosDir = () => {
    return path.resolve(process.cwd(), 'public', 'media', 'hero-videos');
  };

  const getDistHeroVideosDir = () => {
    return path.resolve(process.cwd(), 'dist', 'media', 'hero-videos');
  };

  const writeHeroMediaMirrors = (filename: string, rawBuffer: Buffer) => {
    const primaryDir = ensureHeroVideosDir();
    fs.writeFileSync(path.join(primaryDir, filename), rawBuffer);

    const mirrorDirs = [getPublicHeroVideosDir()];
    const distRoot = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distRoot)) {
      mirrorDirs.push(getDistHeroVideosDir());
    }
    for (const mirrorDir of mirrorDirs) {
      try {
        if (!fs.existsSync(mirrorDir)) {
          fs.mkdirSync(mirrorDir, { recursive: true });
        }
        fs.writeFileSync(path.join(mirrorDir, filename), rawBuffer);
      } catch {
        // Ignore read-only mirror directories in restricted runtimes
      }
    }
  };

  const inferHeroMediaMime = (fileName: string, fallback = 'video/mp4') => {
    const lower = fileName.toLowerCase();
    if (lower.endsWith('.webm')) return 'video/webm';
    if (lower.endsWith('.mov')) return 'video/quicktime';
    if (lower.endsWith('.ogv')) return 'video/ogg';
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.mp4')) return 'video/mp4';
    return fallback;
  };

  const serveMediaBufferWithRange = (
    req: Request,
    res: Response,
    buffer: Buffer,
    mimeType: string
  ) => {
    const total = buffer.length;
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.setHeader('Content-Type', mimeType);

    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', total);
      res.status(200).end();
      return;
    }

    const rangeHeader = req.headers.range;
    if (rangeHeader && typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
      const match = rangeHeader.replace('bytes=', '').match(/^(\d*)-(\d*)$/);
      if (match) {
        const start = match[1] ? Number.parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(total - 1, Number.parseInt(match[2], 10)) : total - 1;
        if (!Number.isNaN(start) && !Number.isNaN(end) && start >= 0 && start <= end && start < total) {
          const chunk = buffer.subarray(start, end + 1);
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
          res.setHeader('Content-Length', chunk.length);
          res.end(chunk);
          return;
        }
        res.status(416).setHeader('Content-Range', `bytes */${total}`).end();
        return;
      }
    }

    res.status(200);
    res.setHeader('Content-Length', total);
    res.end(buffer);
  };

  app.use('/media/hero-videos', (req, res, next) => {
    express.static(ensureHeroVideosDir(), {
      maxAge: '7d',
      fallthrough: true,
    })(req, res, next);
  });

  app.use('/media/hero-videos', (req, res, next) => {
    const pubDir = getPublicHeroVideosDir();
    if (!fs.existsSync(pubDir)) {
      next();
      return;
    }
    express.static(pubDir, {
      maxAge: '7d',
      fallthrough: true,
    })(req, res, next);
  });

  app.use('/media/hero-videos', (req, res, next) => {
    const distDirHero = getDistHeroVideosDir();
    if (!fs.existsSync(distDirHero)) {
      next();
      return;
    }
    express.static(distDirHero, {
      maxAge: '7d',
      fallthrough: true,
    })(req, res, next);
  });

  app.use('/media/hero-videos', async (req, res) => {
    const rawBase = path.basename(req.path || '').trim();
    if (isSqlConfigured() && rawBase && /^[a-zA-Z0-9._-]+$/.test(rawBase)) {
      try {
        const record = await getHeroMediaFromSql(rawBase);
        if (record && record.buffer.length > 0) {
          try {
            writeHeroMediaMirrors(rawBase, record.buffer);
          } catch {
            // ignore mirror cache errors
          }
          serveMediaBufferWithRange(
            req,
            res,
            record.buffer,
            inferHeroMediaMime(rawBase, record.mimeType)
          );
          return;
        }
      } catch {
        // fall through to 404
      }
    }
    res.status(404).json({ error: 'Hero video file not found' });
  });

  app.use(
    '/assets/videos',
    express.static(path.resolve(process.cwd(), 'public/assets/videos'), {
      maxAge: '1d',
      fallthrough: true,
    })
  );

  app.use(express.json({ limit: '20mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.use('/api', async (_req, _res, next) => {
    try {
      await ensureStoreLoaded();
    } catch (err) {
      console.warn('Store init recovered with local fallback:', err);
      markSqlUnavailable();
      db = loadDatabase();
      storeLoaded = true;
    }
    next();
  });

  const isSafeImageSource = (val: unknown): val is string => {
    if (typeof val !== 'string') return false;
    const trimmed = val.trim();
    return (
      trimmed.startsWith('/src/assets/') ||
      trimmed.startsWith('/assets/') ||
      trimmed.startsWith('/media/') ||
      /^https?:\/\//i.test(trimmed) ||
      /^data:image\/(png|jpeg|jpg|pjpeg|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)(?:;charset=[^;]+)?;base64,[A-Za-z0-9+/=\s]+$/i.test(
        trimmed
      )
    );
  };

  function buildSimulatedReviews(product: Product): ProductReview[] {
    const models =
      product.brandModels && product.brandModels.length > 0
        ? product.brandModels
        : [`${product.category} Series`];
    const seed = product.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);

    const templates = [
      {
        authorName: 'Tanvir Ahmed',
        rating: 5,
        daysAgo: 3,
        comment: `Cutouts line up perfectly on my ${models[0]}. The buttons feel crisp and the raised camera lip protects the lenses on flat tables.`,
      },
      {
        authorName: 'Nusrat Jahan',
        rating: 5,
        daysAgo: 8,
        comment: `Ordered for my ${models[1 % models.length]} and received delivery in Dhaka within 24 hours. Grip feels premium without making the phone bulky.`,
      },
      {
        authorName: 'Sabbir Hossain',
        rating: seed % 2 === 0 ? 5 : 4,
        daysAgo: 14,
        comment: `Really happy with the finish and build quality at ৳${product.price}. Fits ${models[2 % models.length]} snugly with zero wobble.`,
      },
      {
        authorName: 'Farhana Karim',
        rating: 4,
        daysAgo: 21,
        comment: `Nice matte texture that keeps fingerprints away. Color and packaging matched the photos exactly.`,
      },
    ];

    return templates.map((tpl, idx) => ({
      id: `sim-rev-${product.id}-${idx + 1}`,
      productId: product.id,
      authorName: tpl.authorName,
      deviceModel: models[idx % models.length],
      rating: tpl.rating,
      comment: tpl.comment,
      verifiedPurchase: true,
      createdAt: new Date(Date.now() - tpl.daysAgo * 86400000).toISOString(),
    }));
  }

  function buildPublicHeroVideosPayload() {
    const saved = db.settings.heroVideos;
    if (saved && Array.isArray(saved.slides) && saved.slides.length > 0) {
      return {
        slides: saved.slides.filter((s) => s.active !== false),
        config: saved.config || {
          activeSlideId: saved.slides[0].id,
          autoAdvanceSeconds: 9,
          updatedAtMs: db.settings.updatedAtMs || 0,
        },
      };
    }
    return {
      slides: [] as HeroVideoSlideConfig[],
      config: saved?.config || null,
    };
  }

  function buildPublicReviewsPayload() {
    const activeProducts = db.products.filter((p) => p.active !== false);
    const productMap = new Map(activeProducts.map((p) => [p.id, p]));
    const fallbackProduct = activeProducts[0];

    const cities = ['Dhaka', 'Chattogram', 'Sylhet', 'Rajshahi', 'Khulna', 'Cumilla', 'Gazipur', 'Narayanganj'];

    const userStorefrontReviews = (db.reviews || [])
      .map((rev, idx) => {
        const prod = productMap.get(rev.productId) || fallbackProduct;
        if (!prod) return null;
        return {
          id: rev.id,
          productId: prod.id,
          productTitle: prod.title,
          productImage: prod.image,
          productPrice: prod.price,
          authorName: rev.authorName,
          city: cities[idx % cities.length],
          deviceModel: rev.deviceModel || prod.brandModels[0] || 'Standard Fit',
          rating: rev.rating,
          comment: rev.comment,
          verifiedPurchase: rev.verifiedPurchase,
          createdAt: rev.createdAt,
        };
      })
      .filter((item): item is NonNullable<typeof item> => Boolean(item));

    const showcaseReviews = activeProducts.slice(0, 6).flatMap((prod, pIdx) => {
      const sim = buildSimulatedReviews(prod);
      const selected =
        activeProducts.length <= 2
          ? sim
          : pIdx < 3
            ? sim.slice(0, 2)
            : sim.slice(0, 1);
      return selected.map((rev, rIdx) => ({
        id: `storefront-${rev.id}`,
        productId: prod.id,
        productTitle: prod.title,
        productImage: prod.image,
        productPrice: prod.price,
        authorName: rev.authorName,
        city: cities[(pIdx + rIdx * 3) % cities.length],
        deviceModel: rev.deviceModel,
        rating: rev.rating,
        comment: rev.comment,
        verifiedPurchase: true,
        createdAt: rev.createdAt,
      }));
    });

    const onlyFiveStar = db.settings.storefrontConfig?.homeReviewsOnlyFiveStar !== false;
    const allCombined = [...userStorefrontReviews, ...showcaseReviews];
    const combined = (onlyFiveStar
      ? allCombined.filter((r) => r.rating >= 5)
      : allCombined
    ).slice(0, 12);
    const totalCount = combined.length;
    const sum = combined.reduce((acc, r) => acc + r.rating, 0);
    const averageRating = totalCount > 0 ? Number((sum / totalCount).toFixed(1)) : 5.0;
    const fiveStarCount = combined.filter((r) => r.rating >= 5).length;

    return {
      reviews: combined,
      averageRating,
      totalCount,
      fiveStarPercent: totalCount > 0 ? Math.round((fiveStarCount / totalCount) * 100) : 100,
      onlyFiveStar,
    };
  }

  function buildPublicStorefrontBootstrap() {
    const activeCategories = db.categories.filter((c) => c.active !== false);
    const activeProducts = db.products.filter((p) => p.active !== false);
    const payload = {
      settings: sanitizeSettingsForPublic(db.settings),
      categories: activeCategories,
      products: activeProducts,
      catalogModified: Boolean(db.catalogModified),
      categoriesModified:
        Boolean(db.categoriesModified) || !areCategoriesAtFactoryDefault(db.categories),
      heroVideos: buildPublicHeroVideosPayload(),
      reviews: buildPublicReviewsPayload(),
    };
    if (JSON.stringify(payload).length > 2_000_000) {
      return {
        ...payload,
        products: activeProducts.map((p) =>
          Array.isArray(p.galleryImages) && p.galleryImages.some((img) => img.startsWith('data:'))
            ? {
                ...p,
                galleryImages: p.galleryImages.filter((img) => !img.startsWith('data:')),
              }
            : p
        ),
      };
    }
    return payload;
  }

  // Public Storefront APIs
  app.get('/api/storefront', async (req, res) => {
    await ensureFreshStoreForPublicRead();
    res.setHeader('Cache-Control', 'no-store');
    const payload = {
      settings: sanitizeSettingsForPublic(db.settings),
      categories: db.categories.filter((c) => c.active !== false),
      products: db.products.filter((p) => p.active !== false),
      catalogModified: Boolean(db.catalogModified),
      categoriesModified:
        Boolean(db.categoriesModified) || !areCategoriesAtFactoryDefault(db.categories),
    };
    const acceptEncoding = typeof req.headers['accept-encoding'] === 'string' ? req.headers['accept-encoding'] : '';
    if (acceptEncoding.includes('gzip')) {
      const jsonStr = JSON.stringify(payload);
      zlib.gzip(Buffer.from(jsonStr, 'utf8'), (err, compressed) => {
        if (err || !compressed) {
          res.type('application/json').send(jsonStr);
          return;
        }
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.send(compressed);
      });
      return;
    }
    res.json(payload);
  });

  app.get('/api/hero-videos', async (_req, res) => {
    await ensureFreshStoreForPublicRead();
    res.setHeader('Cache-Control', 'no-store');
    const saved = db.settings.heroVideos;
    if (saved && Array.isArray(saved.slides) && saved.slides.length > 0) {
      res.json({
        slides: saved.slides,
        config: saved.config || {
          activeSlideId: saved.slides[0].id,
          autoAdvanceSeconds: 9,
          updatedAtMs: db.settings.updatedAtMs || 0,
        },
      });
      return;
    }
    res.json({ slides: [], config: null });
  });

  app.get('/api/reviews', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildPublicReviewsPayload());
  });

  app.get('/api/products/:id/reviews', (req, res) => {
    const product = db.products.find((p) => p.id === req.params.id);
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    const userReviews = (db.reviews || []).filter((r) => r.productId === product.id);
    const simulated = buildSimulatedReviews(product);
    const allReviews = [...userReviews, ...simulated];
    const totalCount = allReviews.length;
    const sum = allReviews.reduce((acc, r) => acc + r.rating, 0);
    const averageRating = totalCount > 0 ? Number((sum / totalCount).toFixed(1)) : 0;

    const ratingBreakdown: Record<number, number> = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
    for (const r of allReviews) {
      const bucket = Math.min(5, Math.max(1, Math.round(r.rating)));
      ratingBreakdown[bucket] = (ratingBreakdown[bucket] || 0) + 1;
    }

    res.json({
      reviews: allReviews,
      averageRating,
      totalCount,
      ratingBreakdown,
    });
  });

  app.post('/api/products/:id/reviews', async (req, res) => {
    const product = db.products.find((p) => p.id === req.params.id);
    if (!product) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    const authorName = typeof req.body?.authorName === 'string' ? req.body.authorName.trim() : '';
    const deviceModel =
      typeof req.body?.deviceModel === 'string' && req.body.deviceModel.trim()
        ? req.body.deviceModel.trim()
        : product.brandModels[0] || 'Standard Fit';
    const comment = typeof req.body?.comment === 'string' ? req.body.comment.trim() : '';
    const rating = Math.round(Number(req.body?.rating));

    if (authorName.length < 2) {
      res.status(400).json({ error: 'Please enter your name' });
      return;
    }
    if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
      res.status(400).json({ error: 'Rating must be between 1 and 5 stars' });
      return;
    }
    if (comment.length < 5) {
      res.status(400).json({ error: 'Please write a short review (at least 5 characters)' });
      return;
    }

    const review: ProductReview = {
      id: `rev-${crypto.randomUUID().slice(0, 8)}`,
      productId: product.id,
      authorName: authorName.slice(0, 60),
      deviceModel: deviceModel.slice(0, 60),
      rating,
      comment: comment.slice(0, 500),
      verifiedPurchase: false,
      createdAt: new Date().toISOString(),
    };

    try {
      if (isSqlConfigured()) {
        await insertReviewToSql(review);
      }
      db.reviews.unshift(review);
      saveDatabase();
      res.status(201).json({ review });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save review' });
    }
  });

  app.post('/api/coupons/validate', async (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    let coupon = db.coupons.find((c) => c.code === code && c.active);
    if (!coupon && code) {
      coupon = (await findActiveCouponInFirestoreRest(code)) || undefined;
    }
    if (!coupon) {
      res.status(404).json({ error: 'Invalid or expired promo code' });
      return;
    }
    res.json({ code: coupon.code, discountPercent: coupon.discountPercent });
  });

  app.post('/api/newsletter', async (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: 'Please enter a valid email address' });
      return;
    }
    try {
      if (!db.subscribers.some((s) => s.email === email)) {
        const sub: Subscriber = {
          id: `sub-${crypto.randomUUID().slice(0, 8)}`,
          email,
          subscribedAt: new Date().toISOString(),
        };
        if (isSqlConfigured()) {
          await insertSubscriberToSql(sub);
        }
        db.subscribers.unshift(sub);
        saveDatabase();
      }
      res.json({ ok: true, message: 'Subscribed to Classy Cases updates' });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Subscription failed' });
    }
  });

  app.get('/api/orders/track', (req, res) => {
    const orderNumber = typeof req.query.orderNumber === 'string' ? req.query.orderNumber.trim() : '';
    const phone = typeof req.query.phone === 'string' ? req.query.phone.trim() : '';
    if (!orderNumber || !phone) {
      res.status(400).json({ error: 'Order number and phone number are required' });
      return;
    }
    const phoneTail = normalizePhoneTail(phone);
    if (phoneTail.length < 8) {
      res.status(400).json({ error: 'Please enter a valid phone number' });
      return;
    }
    const found = db.orders.find(
      (o) =>
        o.orderNumber.toLowerCase() === orderNumber.toLowerCase() &&
        normalizePhoneTail(o.customerPhone) === phoneTail
    );
    if (!found) {
      res.status(404).json({ error: 'No matching order found. Please check your Order ID and phone number.' });
      return;
    }
    res.json({
      order: found,
      customerOrderToken: createCustomerOrderToken(found.customerPhone),
    });
  });

  app.post('/api/orders/history', (req, res) => {
    const rawTokens = Array.isArray(req.body?.tokens) ? req.body.tokens : [];
    const lookupOrderNumber =
      typeof req.body?.orderNumber === 'string'
        ? req.body.orderNumber.trim().replace(/^#/, '')
        : '';
    const lookupPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';

    const verifiedTails = new Set<string>();
    for (const token of rawTokens.slice(0, 20)) {
      const tail = verifyCustomerOrderToken(token);
      if (tail) {
        verifiedTails.add(tail);
      }
    }

    let newToken: string | undefined;
    if (lookupOrderNumber || lookupPhone) {
      if (!lookupOrderNumber || !lookupPhone) {
        res.status(400).json({ error: 'Both Order Number and Phone Number are required to verify an order.' });
        return;
      }
      const phoneTail = normalizePhoneTail(lookupPhone);
      if (phoneTail.length < 8) {
        res.status(400).json({ error: 'Please enter a valid phone number.' });
        return;
      }
      const matched = db.orders.find(
        (o) =>
          o.orderNumber.toLowerCase() === lookupOrderNumber.toLowerCase() &&
          normalizePhoneTail(o.customerPhone) === phoneTail
      );
      if (!matched) {
        res.status(404).json({ error: 'No matching order found. Please verify your Order Number and Phone Number.' });
        return;
      }
      verifiedTails.add(normalizePhoneTail(matched.customerPhone));
      newToken = createCustomerOrderToken(matched.customerPhone);
    }

    if (verifiedTails.size === 0) {
      res.json({ orders: [] });
      return;
    }

    const orders = db.orders
      .filter((o) => verifiedTails.has(normalizePhoneTail(o.customerPhone)))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    res.json({ orders, newToken });
  });

  // Customer Email & Password Authentication Routes (Cloud SQL + HMAC Session)
  app.get('/api/account/auth/me', async (req, res) => {
    try {
      const bearer = extractBearerToken(req);
      const rawToken =
        bearer && bearer.split('.').length === 2 ? bearer : extractCustomerCookieToken(req);
      if (!rawToken) {
        res.json({ authenticated: false });
        return;
      }

      const decoded = verifyCustomerAccountSessionToken(rawToken);
      if (!decoded?.uid) {
        res.json({ authenticated: false });
        return;
      }

      const sqlUser = isSqlConfigured() ? await getUserByUid(decoded.uid) : null;
      if (sqlUser?.status === 'deactivated' || (await isCustomerDeactivated(decoded.uid))) {
        clearCustomerSessionCookie(req, res);
        res.json({ authenticated: false });
        return;
      }

      const email = sqlUser?.email || (typeof decoded.email === 'string' ? decoded.email : '');
      const displayName =
        sqlUser?.displayName || (typeof decoded.name === 'string' ? decoded.name : '');
      const profile = await ensureCustomerProfileRecord(decoded.uid, {
        email,
        name: displayName,
        picture: sqlUser?.photoUrl || '',
      });

      const resolvedName = profile.displayName || displayName;
      const resolvedEmail = profile.email || email;
      const resolvedPhoto = profile.photoUrl || sqlUser?.photoUrl || '';
      const refreshedToken = createCustomerAccountSessionToken({
        uid: decoded.uid,
        email: resolvedEmail,
        name: resolvedName,
      });
      setCustomerSessionCookie(req, res, refreshedToken);

      res.json({
        authenticated: true,
        token: refreshedToken,
        user: {
          uid: decoded.uid,
          email: resolvedEmail,
          displayName: resolvedName,
          photoURL: resolvedPhoto,
          emailVerified: true,
        },
      });
    } catch (err) {
      console.error('Failed to check customer session:', err);
      res.json({ authenticated: false });
    }
  });

  app.post('/api/account/auth/register', async (req, res) => {
    try {
      const body = req.body || {};
      const displayName =
        typeof body.displayName === 'string' ? body.displayName.trim() : '';
      const email =
        typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';

      if (displayName.length < 2 || displayName.length > 80) {
        res.status(400).json({ error: 'Please enter your full name (2 to 80 characters).' });
        return;
      }
      if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.status(400).json({ error: 'Please enter a valid email address.' });
        return;
      }
      if (password.length < 6 || password.length > 128) {
        res.status(400).json({ error: 'Password must be between 6 and 128 characters.' });
        return;
      }
      if (!isSqlConfigured()) {
        res.status(503).json({ error: 'Account database is temporarily unavailable.' });
        return;
      }

      const existing = await findUserByEmailSql(email);
      if (existing) {
        res.status(409).json({
          error: 'An account with this email already exists. Try signing in instead.',
        });
        return;
      }

      const { salt, passwordHash } = hashPassword(password);
      const uid = `cust-${crypto.randomUUID().slice(0, 12)}`;
      await createPasswordUserInSql({
        uid,
        email,
        displayName,
        passwordSalt: salt,
        passwordHash,
      });

      await ensureCustomerProfileRecord(
        uid,
        { email, name: displayName },
        { email, displayName },
        true
      );

      const token = createCustomerAccountSessionToken({
        uid,
        email,
        name: displayName,
      });
      setCustomerSessionCookie(req, res, token);

      res.status(201).json({
        token,
        user: {
          uid,
          email,
          displayName,
          photoURL: '',
          emailVerified: true,
        },
      });
    } catch (err) {
      console.error('Failed to register customer account:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to create account right now.',
      });
    }
  });

  app.post('/api/account/auth/login', async (req, res) => {
    try {
      const body = req.body || {};
      const email =
        typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      const password = typeof body.password === 'string' ? body.password : '';

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !password) {
        res.status(400).json({ error: 'Please enter a valid email address and password.' });
        return;
      }
      if (!isSqlConfigured()) {
        res.status(503).json({ error: 'Account database is temporarily unavailable.' });
        return;
      }

      const userRow = await findUserByEmailSql(email);
      if (!userRow || !userRow.passwordSalt || !userRow.passwordHash) {
        res.status(401).json({
          error: 'Incorrect email or password. Please check your credentials and try again.',
        });
        return;
      }

      const validPassword = verifyScryptPassword(password, {
        salt: userRow.passwordSalt,
        passwordHash: userRow.passwordHash,
        claimedAt: '',
      });
      if (!validPassword) {
        res.status(401).json({
          error: 'Incorrect email or password. Please check your credentials and try again.',
        });
        return;
      }

      if (userRow.status === 'deactivated' || (await isCustomerDeactivated(userRow.uid))) {
        res.status(403).json({
          error: 'Your account has been deactivated by an administrator. Please contact support.',
          accountDeactivated: true,
        });
        return;
      }

      await getOrCreateUser(userRow.uid, userRow.email);
      const profile = await ensureCustomerProfileRecord(
        userRow.uid,
        {
          email: userRow.email,
          name: userRow.displayName || '',
          picture: userRow.photoUrl || '',
        },
        undefined,
        true
      );

      const resolvedName = profile.displayName || userRow.displayName || '';
      const resolvedPhoto = profile.photoUrl || userRow.photoUrl || '';
      const token = createCustomerAccountSessionToken({
        uid: userRow.uid,
        email: userRow.email,
        name: resolvedName,
      });
      setCustomerSessionCookie(req, res, token);

      res.json({
        token,
        user: {
          uid: userRow.uid,
          email: userRow.email,
          displayName: resolvedName,
          photoURL: resolvedPhoto,
          emailVerified: true,
        },
      });
    } catch (err) {
      console.error('Failed to sign in customer:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to sign in right now.',
      });
    }
  });

  app.post('/api/account/auth/logout', (req, res) => {
    clearCustomerSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Authenticated Customer Account Profile, Addresses & Order History Routes
  app.get('/api/account/profile', requireAuth, async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const profile = await ensureCustomerProfileRecord(uid, req.user, undefined, true);
      res.json({ profile });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load profile' });
    }
  });

  app.put('/api/account/profile', requireAuth, async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (await isCustomerDeactivated(uid)) {
      res.status(403).json({
        error: 'Your account has been deactivated by an administrator. Please contact support.',
        accountDeactivated: true,
      });
      return;
    }

    const body = req.body || {};
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
    const district = typeof body.district === 'string' ? body.district.trim() : '';
    const address = typeof body.address === 'string' ? body.address.trim() : '';
    const rawDeliveryArea = body.deliveryArea;
    const deliveryArea: 'inside_dhaka' | 'outside_dhaka' =
      rawDeliveryArea === 'outside_dhaka' ? 'outside_dhaka' : 'inside_dhaka';

    if (displayName.length > 80) {
      res.status(400).json({ error: 'Display name must be 80 characters or fewer.' });
      return;
    }
    if (phone.length > 32) {
      res.status(400).json({ error: 'Phone number must be 32 characters or fewer.' });
      return;
    }
    if (district.length > 60) {
      res.status(400).json({ error: 'District must be 60 characters or fewer.' });
      return;
    }
    if (address.length > 300) {
      res.status(400).json({ error: 'Delivery address must be 300 characters or fewer.' });
      return;
    }

    let nextPhotoUrl: string | undefined;
    if (body.photoUrl !== undefined) {
      if (typeof body.photoUrl !== 'string') {
        res.status(400).json({ error: 'Invalid profile photo format.' });
        return;
      }
      const trimmedPhoto = body.photoUrl.trim();
      if (trimmedPhoto === '') {
        nextPhotoUrl = '';
      } else if (trimmedPhoto.startsWith('https://')) {
        if (trimmedPhoto.length > 1000) {
          res.status(400).json({ error: 'Profile photo URL is too long.' });
          return;
        }
        nextPhotoUrl = trimmedPhoto;
      } else if (
        trimmedPhoto.length <= 250000 &&
        /^data:image\/(png|jpeg|jpg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/.test(trimmedPhoto)
      ) {
        nextPhotoUrl = trimmedPhoto;
      } else {
        res.status(400).json({ error: 'Profile photo must be a compressed image under 250KB or HTTPS URL.' });
        return;
      }
    }

    const profiles = await getMergedCustomerProfilesMap();
    const existing = profiles[uid];
    const now = new Date().toISOString();
    const emailFromToken = typeof req.user?.email === 'string' ? req.user.email : '';
    const pictureFromToken = typeof req.user?.picture === 'string' ? req.user.picture : '';

    let nextAddresses =
      body.addresses !== undefined
        ? sanitizeSavedAddresses(body.addresses)
        : existing?.addresses
          ? [...existing.addresses]
          : [];

    if (body.addresses === undefined && address) {
      const defaultIdx = nextAddresses.findIndex((a) => a.isDefault);
      if (defaultIdx >= 0) {
        nextAddresses[defaultIdx] = {
          ...nextAddresses[defaultIdx],
          recipientName: displayName || nextAddresses[defaultIdx].recipientName,
          phone: phone || nextAddresses[defaultIdx].phone,
          district: district || nextAddresses[defaultIdx].district,
          address,
          deliveryArea,
        };
      } else {
        nextAddresses.unshift({
          id: `addr-${crypto.randomUUID().slice(0, 8)}`,
          label: 'Home',
          recipientName: displayName || existing?.displayName || '',
          phone,
          district,
          address,
          deliveryArea,
          isDefault: true,
        });
      }
      nextAddresses = sanitizeSavedAddresses(nextAddresses);
    }

    const defaultAddr = nextAddresses.find((a) => a.isDefault) || nextAddresses[0];
    const resolvedPhotoUrl =
      nextPhotoUrl !== undefined
        ? nextPhotoUrl
        : existing !== undefined
          ? existing.photoUrl
          : pictureFromToken;

    const updated = normalizeCustomerProfileRecord({
      uid,
      email: emailFromToken || existing?.email || '',
      displayName: displayName || existing?.displayName || (typeof req.user?.name === 'string' ? req.user.name : ''),
      phone: phone || defaultAddr?.phone || '',
      district: district || defaultAddr?.district || '',
      address: address || defaultAddr?.address || '',
      deliveryArea: address ? deliveryArea : defaultAddr?.deliveryArea || deliveryArea,
      photoUrl: resolvedPhotoUrl,
      status: existing?.status === 'deactivated' ? 'deactivated' : 'active',
      addresses: nextAddresses,
      lastLoginAt: existing?.lastLoginAt || now,
      adminNote: existing?.adminNote,
      deactivatedAt: existing?.deactivatedAt,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    });

    profiles[uid] = updated;
    saveCustomerProfiles(profiles);
    if (isSqlConfigured()) {
      void upsertCustomerProfileToSql(updated).catch(() => {});
    }
    res.json({ profile: updated });
  });

  app.post('/api/account/addresses', requireAuth, async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (await isCustomerDeactivated(uid)) {
      res.status(403).json({
        error: 'Your account has been deactivated by an administrator. Please contact support.',
        accountDeactivated: true,
      });
      return;
    }

    const body = req.body || {};
    const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 40) : 'Home';
    const recipientName = typeof body.recipientName === 'string' ? body.recipientName.trim().slice(0, 80) : '';
    const phone = typeof body.phone === 'string' ? body.phone.trim().slice(0, 32) : '';
    const district = typeof body.district === 'string' ? body.district.trim().slice(0, 60) : '';
    const addressLine = typeof body.address === 'string' ? body.address.trim().slice(0, 300) : '';
    const deliveryArea: 'inside_dhaka' | 'outside_dhaka' =
      body.deliveryArea === 'outside_dhaka' ? 'outside_dhaka' : 'inside_dhaka';
    const isDefault = Boolean(body.isDefault);

    if (addressLine.length < 3) {
      res.status(400).json({ error: 'Please enter a complete delivery address.' });
      return;
    }
    if (phone && phone.replace(/\D/g, '').length < 8) {
      res.status(400).json({ error: 'Please enter a valid phone number.' });
      return;
    }

    const current = await ensureCustomerProfileRecord(uid, req.user);
    const profiles = await getMergedCustomerProfilesMap();
    const list = [...(current.addresses || [])];

    const requestedId =
      typeof body.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(body.id.trim())
        ? body.id.trim()
        : '';
    const existingIdx = requestedId ? list.findIndex((a) => a.id === requestedId) : -1;

    if (existingIdx === -1 && list.length >= 10) {
      res.status(400).json({ error: 'You can save up to 10 delivery addresses.' });
      return;
    }

    const nextEntry: CustomerSavedAddress = {
      id: existingIdx >= 0 ? list[existingIdx].id : `addr-${crypto.randomUUID().slice(0, 8)}`,
      label,
      recipientName: recipientName || current.displayName || '',
      phone: phone || current.phone || '',
      district: district || current.district || '',
      address: addressLine,
      deliveryArea,
      isDefault: isDefault || list.length === 0,
    };

    if (nextEntry.isDefault) {
      for (let i = 0; i < list.length; i += 1) {
        list[i] = { ...list[i], isDefault: false };
      }
    }

    if (existingIdx >= 0) {
      list[existingIdx] = nextEntry;
    } else {
      list.unshift(nextEntry);
    }

    const sanitizedList = sanitizeSavedAddresses(list);
    const primary = sanitizedList.find((a) => a.isDefault) || sanitizedList[0];
    const now = new Date().toISOString();

    const updated = normalizeCustomerProfileRecord({
      ...current,
      addresses: sanitizedList,
      phone: primary?.phone || current.phone,
      district: primary?.district || current.district,
      address: primary?.address || current.address,
      deliveryArea: primary?.deliveryArea || current.deliveryArea,
      updatedAt: now,
    });

    profiles[uid] = updated;
    saveCustomerProfiles(profiles);
    if (isSqlConfigured()) {
      void upsertCustomerProfileToSql(updated).catch(() => {});
    }

    res.json({ profile: updated, address: nextEntry });
  });

  app.delete('/api/account/addresses/:addressId', requireAuth, async (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    if (await isCustomerDeactivated(uid)) {
      res.status(403).json({
        error: 'Your account has been deactivated by an administrator. Please contact support.',
        accountDeactivated: true,
      });
      return;
    }

    const current = await ensureCustomerProfileRecord(uid, req.user);
    const profiles = await getMergedCustomerProfilesMap();
    const targetId = String(req.params.addressId || '').trim();
    const filtered = (current.addresses || []).filter((a) => a.id !== targetId);
    const sanitizedList = sanitizeSavedAddresses(filtered);
    const primary = sanitizedList.find((a) => a.isDefault) || sanitizedList[0];
    const now = new Date().toISOString();

    const updated = normalizeCustomerProfileRecord({
      ...current,
      addresses: sanitizedList,
      district: primary ? primary.district : '',
      address: primary ? primary.address : '',
      deliveryArea: primary ? primary.deliveryArea : current.deliveryArea,
      updatedAt: now,
    });

    profiles[uid] = updated;
    saveCustomerProfiles(profiles);
    if (isSqlConfigured()) {
      void upsertCustomerProfileToSql(updated).catch(() => {});
    }

    res.json({ profile: updated });
  });

  app.get('/api/account/orders', requireAuth, (req: AuthRequest, res) => {
    const uid = req.user?.uid;
    if (!uid) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const verifiedEmail =
      req.user?.email_verified === true && typeof req.user?.email === 'string'
        ? req.user.email.trim().toLowerCase()
        : '';

    const orders = db.orders
      .filter((order) => {
        if (order.firebaseUid && order.firebaseUid === uid) return true;
        if (verifiedEmail && order.customerEmail && order.customerEmail.trim().toLowerCase() === verifiedEmail) {
          return true;
        }
        return false;
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    res.json({ orders });
  });

  // Checkout & Online Payment Gateway Routes
  app.post('/api/checkout/initiate', optionalAuth, async (req: AuthRequest, res) => {
    try {
      const {
        customerName,
        customerPhone,
        customerEmail = '',
        district = '',
        deliveryAddress,
        deliveryArea = 'inside_dhaka',
        items,
        couponCode,
        paymentMethod,
        source = 'Web',
      } = req.body || {};

      if (typeof customerName !== 'string' || customerName.trim().length < 2) {
        res.status(400).json({ error: 'Full name is required' });
        return;
      }
      if (typeof deliveryAddress !== 'string' || deliveryAddress.trim().length < 5) {
        res.status(400).json({ error: 'Complete delivery address is required' });
        return;
      }
      if (source !== 'POS' && (typeof district !== 'string' || district.trim().length < 2)) {
        res.status(400).json({ error: 'District is required' });
        return;
      }
      if (typeof customerPhone !== 'string' || customerPhone.replace(/\D/g, '').length < 8) {
        res.status(400).json({ error: 'Valid phone number is required' });
        return;
      }
      if (!['bkash', 'nagad', 'card', 'cod'].includes(paymentMethod)) {
        res.status(400).json({ error: 'Unsupported payment method' });
        return;
      }

      const gatewayConfig = db.settings.paymentGateways[paymentMethod as PaymentMethod];
      if (!gatewayConfig?.enabled) {
        res.status(400).json({ error: 'Selected payment method is currently disabled' });
        return;
      }

      if (req.user?.uid && (await isCustomerDeactivated(req.user.uid))) {
        res.status(403).json({
          error: 'Your account has been deactivated by an administrator. Please contact support.',
          accountDeactivated: true,
        });
        return;
      }

      const area = deliveryArea === 'outside_dhaka' ? 'outside_dhaka' : 'inside_dhaka';
      if (Array.isArray(items)) {
        for (const reqItem of items) {
          if (reqItem && typeof reqItem.productId === 'string') {
            if (!db.products.some((p) => p.id === reqItem.productId)) {
              await findActiveProductInFirestoreRest(reqItem.productId);
            }
          }
        }
      }
      if (typeof couponCode === 'string' && couponCode.trim()) {
        const normalizedCode = couponCode.trim().toUpperCase();
        if (!db.coupons.some((c) => c.code === normalizedCode && c.active)) {
          await findActiveCouponInFirestoreRest(normalizedCode);
        }
      }
      const calc = buildOrderCalculation(items, area, couponCode);

      if (req.user?.uid) {
        await ensureCustomerProfileRecord(req.user.uid, req.user, {
          displayName: customerName.trim(),
          phone: customerPhone.trim(),
          email: typeof customerEmail === 'string' ? customerEmail.trim() : '',
          district: typeof district === 'string' ? district.trim() : '',
          address: deliveryAddress.trim(),
          deliveryArea: area,
        });
      }

      if (paymentMethod === 'cod') {
        const order = await finalizeOrder({
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          customerEmail: typeof customerEmail === 'string' ? customerEmail.trim() : '',
          deliveryAddress: deliveryAddress.trim(),
          deliveryArea: area,
          items: calc.orderItems,
          subtotal: calc.subtotal,
          shippingFee: calc.shippingFee,
          discountAmount: calc.discountAmount,
          couponCode: calc.appliedCoupon,
          total: calc.total,
          paymentMethod: 'cod',
          paymentStatus: 'pending',
          transactionId: `COD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          source: source === 'POS' ? 'POS' : 'Web',
          channel: 'Direct Storefront',
          userId: req.dbUserId,
          firebaseUid: req.user?.uid,
        });
        res.json({
          status: 'completed',
          order,
          customerOrderToken: createCustomerOrderToken(order.customerPhone),
        });
        return;
      }

      const paymentSessionId = `pay_${crypto.randomUUID()}`;
      pendingPayments.set(paymentSessionId, {
        id: paymentSessionId,
        customerName: customerName.trim(),
        customerPhone: customerPhone.trim(),
        customerEmail: typeof customerEmail === 'string' ? customerEmail.trim() : '',
        deliveryAddress: deliveryAddress.trim(),
        deliveryArea: area,
        items: calc.orderItems,
        subtotal: calc.subtotal,
        shippingFee: calc.shippingFee,
        discountAmount: calc.discountAmount,
        couponCode: calc.appliedCoupon,
        total: calc.total,
        paymentMethod,
        source: source === 'POS' ? 'POS' : 'Web',
        channel:
          paymentMethod === 'bkash'
            ? 'bKash Checkout'
            : paymentMethod === 'nagad'
              ? 'Nagad Checkout'
              : 'SSLCommerz Card',
        firebaseUid: req.user?.uid,
        dbUserId: req.dbUserId,
        createdAt: Date.now(),
      });

      res.json({
        status: 'awaiting_payment',
        paymentSessionId,
        amount: calc.total,
        subtotal: calc.subtotal,
        shippingFee: calc.shippingFee,
        discountAmount: calc.discountAmount,
        paymentMethod,
        mode: 'mode' in gatewayConfig ? gatewayConfig.mode : 'sandbox',
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Checkout failed' });
    }
  });

  app.post('/api/payments/verify', optionalAuth, async (req: AuthRequest, res) => {
    const { paymentSessionId, accountNumber, pinOrOtp, cardNumber } = req.body || {};
    if (typeof paymentSessionId !== 'string') {
      res.status(400).json({ error: 'Invalid payment session' });
      return;
    }
    const session = pendingPayments.get(paymentSessionId);
    if (!session || Date.now() - session.createdAt > 15 * 60 * 1000) {
      res.status(404).json({ error: 'Payment session expired or not found' });
      return;
    }

    if (session.paymentMethod === 'bkash' || session.paymentMethod === 'nagad') {
      const digits = typeof accountNumber === 'string' ? accountNumber.replace(/\D/g, '') : '';
      const code = typeof pinOrOtp === 'string' ? pinOrOtp.trim() : '';
      if (digits.length < 11) {
        res.status(400).json({ error: 'Please enter a valid 11-digit mobile wallet number' });
        return;
      }
      if (code.length < 4) {
        res.status(400).json({ error: 'Please enter the 4–6 digit verification code / PIN' });
        return;
      }
    } else if (session.paymentMethod === 'card') {
      const cardDigits = typeof cardNumber === 'string' ? cardNumber.replace(/\D/g, '') : '';
      if (cardDigits.length < 12) {
        res.status(400).json({ error: 'Please enter a valid Visa or Mastercard number' });
        return;
      }
    }

    const activeUid = session.firebaseUid ?? req.user?.uid;
    if (activeUid && (await isCustomerDeactivated(activeUid))) {
      res.status(403).json({
        error: 'Your account has been deactivated by an administrator. Please contact support.',
        accountDeactivated: true,
      });
      return;
    }

    pendingPayments.delete(paymentSessionId);
    const prefix =
      session.paymentMethod === 'bkash' ? 'BKS' : session.paymentMethod === 'nagad' ? 'NGD' : 'SSL';
    const transactionId = `${prefix}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;

    try {
      const order = await finalizeOrder({
        customerName: session.customerName,
        customerPhone: session.customerPhone,
        customerEmail: session.customerEmail,
        deliveryAddress: session.deliveryAddress,
        deliveryArea: session.deliveryArea,
        items: session.items,
        subtotal: session.subtotal,
        shippingFee: session.shippingFee,
        discountAmount: session.discountAmount,
        couponCode: session.couponCode,
        total: session.total,
        paymentMethod: session.paymentMethod,
        paymentStatus: 'paid',
        transactionId,
        source: session.source,
        channel: session.channel,
        userId: session.dbUserId ?? req.dbUserId,
        firebaseUid: session.firebaseUid ?? req.user?.uid,
      });

      res.json({
        status: 'paid',
        order,
        customerOrderToken: createCustomerOrderToken(order.customerPhone),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Payment confirmation failed' });
    }
  });

  // Admin Auth Routes
  app.get('/api/admin/auth/status', (req, res) => {
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    const needsSetup = !envPasscode && !db.adminAuth;
    const bearerToken = extractBearerToken(req);
    const cookieToken = extractAdminCookieToken(req);
    const hasValidSession = Boolean(
      (bearerToken && verifySessionToken(bearerToken)) ||
        (cookieToken && verifySessionToken(cookieToken))
    );

    if (hasValidSession) {
      const refreshedToken = createSessionToken();
      setAdminSessionCookie(req, res, refreshedToken);
      res.json({ needsSetup, authenticated: true, token: refreshedToken });
      return;
    }

    res.json({ needsSetup, authenticated: false });
  });

  app.post('/api/admin/auth/setup', async (req, res) => {
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    if (envPasscode || db.adminAuth) {
      res.status(409).json({ error: 'Admin password is already configured' });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters' });
      return;
    }
    try {
      const hashed = hashPassword(password);
      db.adminAuth = {
        salt: hashed.salt,
        passwordHash: hashed.passwordHash,
        claimedAt: new Date().toISOString(),
      };
      saveDatabase();
      if (isSqlConfigured()) {
        try {
          await saveStoreConfigToSql({ adminAuth: db.adminAuth });
        } catch (sqlErr) {
          console.warn('[Store] SQL adminAuth save skipped:', sqlErr);
          markSqlUnavailable();
        }
      }
      const token = createSessionToken();
      setAdminSessionCookie(req, res, token);
      res.json({ token });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Admin setup failed' });
    }
  });

  app.post('/api/admin/auth/firebase', async (req, res) => {
    const bearer = extractBearerToken(req);
    const idToken = bearer || (typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '');
    if (!idToken) {
      res.status(401).json({ error: 'Google sign-in token is required' });
      return;
    }

    try {
      const decoded = await adminAuth.verifyIdToken(idToken);
      const email = (decoded.email || '').trim().toLowerCase();
      const isVerifiedBootstrappedAdmin = Boolean(
        decoded.email_verified && email && BOOTSTRAPPED_ADMIN_EMAILS.has(email)
      );
      const existingUser = isSqlConfigured() ? await getUserByUid(decoded.uid) : null;
      const storeOwnerEmail = (db.settings.email || '').trim().toLowerCase();

      const isVerifiedStoreOwnerEmail = Boolean(
        decoded.email_verified && email && storeOwnerEmail && email === storeOwnerEmail
      );

      const isAuthorized =
        isVerifiedBootstrappedAdmin ||
        existingUser?.role === 'admin' ||
        isVerifiedStoreOwnerEmail ||
        (db.adminOwnerUid && db.adminOwnerUid === decoded.uid) ||
        (!db.adminOwnerUid && !db.adminAuth);

      if (!isAuthorized) {
        res.status(403).json({
          error: 'This Google account does not have store admin access. Sign in with the store owner Google account or admin password.',
        });
        return;
      }

      if (!db.adminOwnerUid) {
        db.adminOwnerUid = decoded.uid;
        if (isSqlConfigured()) {
          await saveStoreConfigToSql({ adminOwnerUid: decoded.uid });
        }
        saveDatabase();
      }

      if (isSqlConfigured()) {
        await getOrCreateUser(decoded.uid, decoded.email || '', 'admin');
      }

      const token = createSessionToken();
      setAdminSessionCookie(req, res, token);
      res.json({ token, user: { uid: decoded.uid, email: decoded.email || '' } });
    } catch (err) {
      console.error('Firebase admin auth failed:', err);
      res.status(401).json({ error: 'Google sign-in verification failed. Please try again.' });
    }
  });

  app.post('/api/admin/auth/login', (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const envPasscode = process.env.ADMIN_PASSCODE?.trim();

    if (envPasscode) {
      if (!verifyEnvPasscode(password, envPasscode)) {
        res.status(401).json({ error: 'Invalid admin password' });
        return;
      }
      const token = createSessionToken();
      setAdminSessionCookie(req, res, token);
      res.json({ token });
      return;
    }

    if (!db.adminAuth) {
      res.status(400).json({ error: 'Admin account has not been claimed yet' });
      return;
    }

    if (!verifyScryptPassword(password, db.adminAuth)) {
      res.status(401).json({ error: 'Invalid admin password' });
      return;
    }

    const token = createSessionToken();
    setAdminSessionCookie(req, res, token);
    res.json({ token });
  });

  app.post('/api/admin/auth/logout', (req, res) => {
    clearAdminSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Protected Admin Routes
  app.get('/api/admin/overview', requireAdmin, (_req, res) => {
    res.json({
      analytics: computeDashboardAnalytics(),
      orders: db.orders,
      products: db.products,
      categories: db.categories,
      settings: db.settings,
      subscribers: db.subscribers,
      coupons: db.coupons,
      expenses: db.expenses || [],
      reviews: db.reviews || [],
      catalogModified: Boolean(db.catalogModified),
      categoriesModified: Boolean(db.categoriesModified) || !areCategoriesAtFactoryDefault(db.categories),
    });
  });

  app.post('/api/admin/products/sync', requireAdmin, async (req, res) => {
    const incoming = req.body?.products;
    if (!Array.isArray(incoming)) {
      res.status(400).json({ error: 'Invalid products payload' });
      return;
    }

    const existingById = new Map(db.products.map((p) => [p.id, p]));
    const sanitized: Product[] = incoming
      .filter((item): item is Product => Boolean(item && typeof item === 'object' && typeof item.title === 'string' && item.title.trim()))
      .map((item) => {
        const id =
          typeof item.id === 'string' && item.id.trim()
            ? item.id.trim()
            : `prod-${crypto.randomUUID().slice(0, 8)}`;
        const existing = existingById.get(id);
        const price = Number.isFinite(Number(item.price)) ? Math.max(0, Number(item.price)) : 0;
        const originalPrice = Number.isFinite(Number(item.originalPrice)) ? Math.max(0, Number(item.originalPrice)) : price;
        const incomingImageValid = isSafeImageSource(item.image) && item.image.trim() !== '';
        const existingImageValid =
          existing && isSafeImageSource(existing.image) && existing.image.trim() !== '';
        const safeImg = incomingImageValid
          ? item.image.trim()
          : existingImageValid
            ? existing.image.trim()
            : '/src/assets/images/case_magsafe_frosted_gold_1795455910914.jpg';
        const incomingGallery = Array.isArray(item.galleryImages)
          ? item.galleryImages.filter(isSafeImageSource).map((g) => g.trim()).slice(0, 4)
          : [];
        const safeGallery =
          incomingGallery.length > 0
            ? incomingGallery
            : !incomingImageValid && existing && Array.isArray(existing.galleryImages)
              ? existing.galleryImages.filter(isSafeImageSource).map((g) => g.trim()).slice(0, 4)
              : [];
        return {
          ...item,
          id,
          title: item.title.trim(),
          price,
          originalPrice,
          discountPercent: originalPrice > price ? Math.round(((originalPrice - price) / originalPrice) * 100) : 0,
          stock: Number.isFinite(Number(item.stock)) ? Math.max(0, Math.floor(Number(item.stock))) : 0,
          image: safeImg,
          galleryImages: safeGallery,
          brandModels: Array.isArray(item.brandModels) && item.brandModels.length > 0 ? item.brandModels.map(String) : ['Standard Fit'],
          updatedAtMs:
            typeof item.updatedAtMs === 'number' && Number.isFinite(item.updatedAtMs)
              ? item.updatedAtMs
              : Date.now(),
        };
      });

    try {
      db.products = sanitized;
      db.catalogModified = true;
      db.settings.updatedAtMs = Math.max(Date.now(), db.settings.updatedAtMs || 0);
      await trySqlWrite('replaceProductsInSql', async () => {
        await replaceProductsInSql(sanitized);
        await saveStoreConfigToSql({ catalogModified: true, settings: db.settings });
      });
      saveDatabase();
      res.json({ products: db.products, catalogModified: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to sync products' });
    }
  });

  app.post('/api/admin/products', requireAdmin, async (req, res) => {
    const body = req.body || {};
    const {
      title,
      slug,
      category,
      brand,
      alsoShowIn,
      price,
      originalPrice,
      costPrice,
      stock,
      lowStockThreshold,
      trackStock,
      preOrderMode,
      sku,
      image,
      galleryImages,
      shortDescription,
      description,
      requiresShipping,
      weightKg,
      shippingClass,
      specifications,
      customerPrompt,
      seoTitle,
      seoDescription,
      brandModels,
      variantOptions,
      variants,
      active,
      featured,
    } = body;

    if (typeof title !== 'string' || title.trim().length < 2) {
      res.status(400).json({ error: 'Product name is required' });
      return;
    }
    const numericPrice = Number(price);
    const numericOriginal = Number(originalPrice) || numericPrice;
    const numericCost = Math.max(0, Number(costPrice) || 0);
    const numericStock = Math.max(0, Math.floor(Number(stock) || 0));
    const numericLowStock = Math.max(0, Math.floor(Number(lowStockThreshold ?? 5) || 5));
    if (!Number.isFinite(numericPrice) || numericPrice < 0) {
      res.status(400).json({ error: 'Valid price is required' });
      return;
    }
    const discountPercent =
      numericOriginal > numericPrice ? Math.round(((numericOriginal - numericPrice) / numericOriginal) * 100) : 0;
    if (typeof image === 'string' && image.trim() !== '' && !isSafeImageSource(image)) {
      res.status(400).json({ error: 'Invalid product image format. Please upload a PNG, JPG, WEBP, or GIF image.' });
      return;
    }
    const safeImage =
      typeof image === 'string' && image.trim() !== ''
        ? image.trim()
        : '/src/assets/images/case_magsafe_frosted_gold_1795455910914.jpg';
    const safeGallery = Array.isArray(galleryImages)
      ? galleryImages.filter(isSafeImageSource).map((g) => g.trim()).slice(0, 4)
      : [];

    const fallbackSlug = title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');

    const safeVariantOptions: ProductVariantOption[] = Array.isArray(variantOptions)
      ? variantOptions
          .filter((o) => o && typeof o.name === 'string' && Array.isArray(o.values))
          .map((o) => ({
            name: o.name.trim(),
            values: o.values.map((v: unknown) => String(v).trim()).filter(Boolean),
          }))
          .filter((o) => o.name.length > 0 && o.values.length > 0)
      : [];

    const safeVariants: ProductVariant[] = Array.isArray(variants)
      ? variants
          .filter((v) => v && typeof v.label === 'string' && v.label.trim())
          .map((v, idx) => ({
            id: typeof v.id === 'string' && v.id.trim() ? v.id.trim() : `var-${idx + 1}`,
            label: v.label.trim(),
            sku: typeof v.sku === 'string' ? v.sku.trim() : '',
            price: Number.isFinite(Number(v.price)) ? Math.max(0, Number(v.price)) : numericPrice,
            stock: Number.isFinite(Number(v.stock)) ? Math.max(0, Math.floor(Number(v.stock))) : numericStock,
            active: typeof v.active === 'boolean' ? v.active : true,
          }))
      : [];

    const product: Product = {
      id: `prod-${crypto.randomUUID().slice(0, 8)}`,
      title: title.trim(),
      slug: typeof slug === 'string' && slug.trim() ? slug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-') : fallbackSlug,
      category: typeof category === 'string' && category.trim() ? category.trim() : 'Motorola',
      brand: typeof brand === 'string' ? brand.trim() : '',
      alsoShowIn: Array.isArray(alsoShowIn) ? alsoShowIn.map(String).filter(Boolean) : [],
      brandModels: Array.isArray(brandModels) && brandModels.length > 0 ? brandModels.map(String) : ['Standard Fit'],
      variantOptions: safeVariantOptions,
      variants: safeVariants,
      price: numericPrice,
      originalPrice: numericOriginal,
      costPrice: numericCost,
      discountPercent,
      stock: numericStock,
      lowStockThreshold: numericLowStock,
      trackStock: typeof trackStock === 'boolean' ? trackStock : true,
      preOrderMode: preOrderMode === 'allow' || preOrderMode === 'disallow' ? preOrderMode : 'store_default',
      sku: typeof sku === 'string' && sku.trim() ? sku.trim() : `CC-${Date.now().toString().slice(-4)}`,
      image: safeImage,
      galleryImages: safeGallery,
      shortDescription: typeof shortDescription === 'string' ? shortDescription.trim() : '',
      description: typeof description === 'string' ? description.trim() : '',
      requiresShipping: typeof requiresShipping === 'boolean' ? requiresShipping : true,
      weightKg: Number.isFinite(Number(weightKg)) ? Math.max(0, Number(weightKg)) : 0.5,
      shippingClass: typeof shippingClass === 'string' ? shippingClass.trim() : 'No class',
      specifications: Array.isArray(specifications)
        ? specifications
            .filter((s) => s && typeof s.label === 'string' && typeof s.value === 'string')
            .map((s) => ({ label: s.label.trim(), value: s.value.trim() }))
        : [],
      customerPrompt: typeof customerPrompt === 'string' ? customerPrompt.trim() : '',
      seoTitle: typeof seoTitle === 'string' ? seoTitle.trim() : '',
      seoDescription: typeof seoDescription === 'string' ? seoDescription.trim() : '',
      active: typeof active === 'boolean' ? active : true,
      featured: Boolean(featured),
      createdAt: new Date().toISOString(),
      updatedAtMs: Date.now(),
    };
    try {
      db.settings.updatedAtMs = Math.max(Date.now(), db.settings.updatedAtMs || 0);
      await trySqlWrite('createProduct', async () => {
        await upsertProductToSql(product, 0);
        await saveStoreConfigToSql({ catalogModified: true, settings: db.settings });
      });
      db.products.unshift(product);
      db.catalogModified = true;
      saveDatabase();
      res.status(201).json({ product });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create product' });
    }
  });

  app.put('/api/admin/products/:id', requireAdmin, async (req, res) => {
    const body = req.body || {};
    let product = db.products.find((p) => p.id === req.params.id);
    let isUpsertNew = false;
    if (!product) {
      if (typeof body.title === 'string' && body.title.trim().length >= 2) {
        const numericPrice = Number(body.price);
        const safePrice = Number.isFinite(numericPrice) && numericPrice >= 0 ? numericPrice : 0;
        const safeOriginal = Number(body.originalPrice) || safePrice;
        product = {
          id: req.params.id,
          title: body.title.trim(),
          slug:
            typeof body.slug === 'string' && body.slug.trim()
              ? body.slug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-')
              : body.title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''),
          category: typeof body.category === 'string' && body.category.trim() ? body.category.trim() : 'Motorola',
          brand: typeof body.brand === 'string' ? body.brand.trim() : '',
          alsoShowIn: Array.isArray(body.alsoShowIn) ? body.alsoShowIn.map(String).filter(Boolean) : [],
          brandModels:
            Array.isArray(body.brandModels) && body.brandModels.length > 0
              ? body.brandModels.map(String)
              : ['Standard Fit'],
          variantOptions: [],
          variants: [],
          price: safePrice,
          originalPrice: safeOriginal,
          costPrice: Math.max(0, Number(body.costPrice) || 0),
          discountPercent:
            safeOriginal > safePrice ? Math.round(((safeOriginal - safePrice) / safeOriginal) * 100) : 0,
          stock: Math.max(0, Math.floor(Number(body.stock) || 0)),
          lowStockThreshold: Math.max(0, Math.floor(Number(body.lowStockThreshold ?? 5) || 5)),
          trackStock: typeof body.trackStock === 'boolean' ? body.trackStock : true,
          preOrderMode:
            body.preOrderMode === 'allow' || body.preOrderMode === 'disallow'
              ? body.preOrderMode
              : 'store_default',
          sku: typeof body.sku === 'string' && body.sku.trim() ? body.sku.trim() : `CC-${Date.now().toString().slice(-4)}`,
          image: '/src/assets/images/case_magsafe_frosted_gold_1795455910914.jpg',
          galleryImages: [],
          shortDescription: '',
          description: '',
          requiresShipping: typeof body.requiresShipping === 'boolean' ? body.requiresShipping : true,
          weightKg: Number.isFinite(Number(body.weightKg)) ? Math.max(0, Number(body.weightKg)) : 0.5,
          shippingClass: typeof body.shippingClass === 'string' ? body.shippingClass.trim() : 'No class',
          specifications: [],
          customerPrompt: '',
          seoTitle: '',
          seoDescription: '',
          active: typeof body.active === 'boolean' ? body.active : true,
          featured: Boolean(body.featured),
          createdAt: new Date().toISOString(),
          updatedAtMs: Date.now(),
        };
        isUpsertNew = true;
      } else {
        res.status(404).json({ error: 'Product not found' });
        return;
      }
    }
    const {
      title,
      slug,
      category,
      brand,
      alsoShowIn,
      price,
      originalPrice,
      costPrice,
      stock,
      lowStockThreshold,
      trackStock,
      preOrderMode,
      sku,
      image,
      galleryImages,
      shortDescription,
      description,
      requiresShipping,
      weightKg,
      shippingClass,
      specifications,
      customerPrompt,
      seoTitle,
      seoDescription,
      brandModels,
      variantOptions,
      variants,
      active,
      featured,
    } = body;

    if (typeof title === 'string' && title.trim()) product.title = title.trim();
    if (typeof slug === 'string' && slug.trim()) {
      product.slug = slug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    }
    if (typeof category === 'string' && category.trim()) product.category = category.trim();
    if (typeof brand === 'string') product.brand = brand.trim();
    if (Array.isArray(alsoShowIn)) product.alsoShowIn = alsoShowIn.map(String).filter(Boolean);
    if (price !== undefined && Number.isFinite(Number(price)) && Number(price) >= 0) {
      product.price = Number(price);
    }
    if (originalPrice !== undefined && Number.isFinite(Number(originalPrice)) && Number(originalPrice) >= 0) {
      product.originalPrice = Number(originalPrice);
    }
    if (costPrice !== undefined && Number.isFinite(Number(costPrice)) && Number(costPrice) >= 0) {
      product.costPrice = Number(costPrice);
    }
    product.discountPercent =
      product.originalPrice > product.price
        ? Math.round(((product.originalPrice - product.price) / product.originalPrice) * 100)
        : 0;
    if (stock !== undefined && Number.isFinite(Number(stock))) {
      product.stock = Math.max(0, Math.floor(Number(stock)));
    }
    if (lowStockThreshold !== undefined && Number.isFinite(Number(lowStockThreshold))) {
      product.lowStockThreshold = Math.max(0, Math.floor(Number(lowStockThreshold)));
    }
    if (typeof trackStock === 'boolean') product.trackStock = trackStock;
    if (preOrderMode === 'store_default' || preOrderMode === 'allow' || preOrderMode === 'disallow') {
      product.preOrderMode = preOrderMode;
    }
    if (typeof sku === 'string' && sku.trim()) product.sku = sku.trim();
    if (typeof image === 'string' && image.trim() !== '') {
      if (!isSafeImageSource(image)) {
        res.status(400).json({ error: 'Invalid product image format. Please upload a PNG, JPG, WEBP, or GIF image.' });
        return;
      }
      product.image = image.trim();
    }
    if (Array.isArray(galleryImages)) {
      product.galleryImages = galleryImages.filter(isSafeImageSource).map((g) => g.trim()).slice(0, 4);
    }
    if (typeof shortDescription === 'string') product.shortDescription = shortDescription.trim();
    if (typeof description === 'string') product.description = description.trim();
    if (typeof requiresShipping === 'boolean') product.requiresShipping = requiresShipping;
    if (weightKg !== undefined && Number.isFinite(Number(weightKg))) {
      product.weightKg = Math.max(0, Number(weightKg));
    }
    if (typeof shippingClass === 'string') product.shippingClass = shippingClass.trim();
    if (Array.isArray(specifications)) {
      product.specifications = specifications
        .filter((s) => s && typeof s.label === 'string' && typeof s.value === 'string')
        .map((s) => ({ label: s.label.trim(), value: s.value.trim() }));
    }
    if (typeof customerPrompt === 'string') product.customerPrompt = customerPrompt.trim();
    if (typeof seoTitle === 'string') product.seoTitle = seoTitle.trim();
    if (typeof seoDescription === 'string') product.seoDescription = seoDescription.trim();
    if (Array.isArray(brandModels)) product.brandModels = brandModels.map(String);
    if (Array.isArray(variantOptions)) {
      product.variantOptions = variantOptions
        .filter((o) => o && typeof o.name === 'string' && Array.isArray(o.values))
        .map((o) => ({
          name: o.name.trim(),
          values: o.values.map((v: unknown) => String(v).trim()).filter(Boolean),
        }))
        .filter((o) => o.name.length > 0 && o.values.length > 0);
    }
    if (Array.isArray(variants)) {
      product.variants = variants
        .filter((v) => v && typeof v.label === 'string' && v.label.trim())
        .map((v, idx) => ({
          id: typeof v.id === 'string' && v.id.trim() ? v.id.trim() : `var-${idx + 1}`,
          label: v.label.trim(),
          sku: typeof v.sku === 'string' ? v.sku.trim() : '',
          price: Number.isFinite(Number(v.price)) ? Math.max(0, Number(v.price)) : product.price,
          stock: Number.isFinite(Number(v.stock)) ? Math.max(0, Math.floor(Number(v.stock))) : product.stock,
          active: typeof v.active === 'boolean' ? v.active : true,
        }));
    }
    if (typeof active === 'boolean') product.active = active;
    if (typeof featured === 'boolean') product.featured = featured;
    product.updatedAtMs = Date.now();

    try {
      db.settings.updatedAtMs = Math.max(Date.now(), db.settings.updatedAtMs || 0);
      await trySqlWrite('updateProduct', async () => {
        await upsertProductToSql(product, isUpsertNew ? 0 : undefined);
        await saveStoreConfigToSql({ catalogModified: true, settings: db.settings });
      });
      if (isUpsertNew) {
        db.products.unshift(product);
      }
      db.catalogModified = true;
      saveDatabase();
      res.json({ product });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update product' });
    }
  });

  app.delete('/api/admin/products/:id', requireAdmin, async (req, res) => {
    const idx = db.products.findIndex((p) => p.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }
    try {
      db.settings.updatedAtMs = Math.max(Date.now(), db.settings.updatedAtMs || 0);
      await trySqlWrite('deleteProduct', async () => {
        await deleteProductFromSql(req.params.id);
        await saveStoreConfigToSql({ catalogModified: true, settings: db.settings });
      });
      db.products.splice(idx, 1);
      db.catalogModified = true;
      saveDatabase();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete product' });
    }
  });

  app.post('/api/admin/categories', requireAdmin, async (req, res) => {
    const body = req.body || {};
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 1) {
      res.status(400).json({ error: 'Category name is required' });
      return;
    }

    const rawSlugSource = typeof body.slug === 'string' && body.slug.trim() ? body.slug.trim() : name;
    let slug = rawSlugSource
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    if (!slug) {
      slug = `category-${crypto.randomUUID().slice(0, 6)}`;
    }

    if (db.categories.some((c) => c.slug.toLowerCase() === slug.toLowerCase())) {
      res.status(409).json({ error: `A category with URL "/${slug}" already exists.` });
      return;
    }

    const rawImage = typeof body.image === 'string' ? body.image.trim() : '';
    if (rawImage && !isSafeImageSource(rawImage)) {
      res.status(400).json({
        error: 'Category image must be an HTTPS image URL or PNG/JPG/WEBP/GIF/AVIF/ICO upload.',
      });
      return;
    }

    const category: Category = {
      id: `cat-${crypto.randomUUID().slice(0, 6)}`,
      name,
      slug,
      brandKey: 'custom',
      featured: body.featured !== false,
      active: body.active !== false,
      parentId: typeof body.parentId === 'string' ? body.parentId.trim() : '',
      description: typeof body.description === 'string' ? body.description.trim() : '',
      googleCategory: typeof body.googleCategory === 'string' ? body.googleCategory.trim() : '',
      seoTitle: typeof body.seoTitle === 'string' ? body.seoTitle.trim() : '',
      seoDescription: typeof body.seoDescription === 'string' ? body.seoDescription.trim() : '',
      image: rawImage,
      shippingClass: typeof body.shippingClass === 'string' ? body.shippingClass.trim() : 'No class',
    };
    try {
      const catNow = Date.now();
      db.settings.updatedAtMs = Math.max(catNow, db.settings.updatedAtMs || 0);
      db.settings.categoriesUpdatedAtMs = Math.max(catNow, db.settings.categoriesUpdatedAtMs || 0);
      await trySqlWrite('createCategory', async () => {
        await upsertCategoryToSql(category, db.categories.length);
        await saveStoreConfigToSql({ categoriesModified: true, settings: db.settings });
      });
      db.categories.push(category);
      db.categoriesModified = true;
      saveDatabase();
      res.status(201).json({ category });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create category' });
    }
  });

  app.put('/api/admin/categories/reorder', requireAdmin, async (req, res) => {
    const orderedIds = Array.isArray(req.body?.orderedIds)
      ? req.body.orderedIds.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0)
      : null;

    if (!orderedIds || orderedIds.length === 0) {
      res.status(400).json({ error: 'orderedIds array is required' });
      return;
    }

    const byId = new Map(db.categories.map((c) => [c.id, c]));
    const nextList: Category[] = [];
    const seen = new Set<string>();

    for (const id of orderedIds) {
      const cat = byId.get(id);
      if (cat && !seen.has(id)) {
        seen.add(id);
        nextList.push(cat);
      }
    }
    for (const cat of db.categories) {
      if (!seen.has(cat.id)) {
        seen.add(cat.id);
        nextList.push(cat);
      }
    }

    try {
      db.categories = nextList;
      db.categoriesModified = true;
      const catNow = Date.now();
      db.settings.updatedAtMs = Math.max(catNow, db.settings.updatedAtMs || 0);
      db.settings.categoriesUpdatedAtMs = Math.max(catNow, db.settings.categoriesUpdatedAtMs || 0);
      await trySqlWrite('reorderCategories', async () => {
        await reorderCategoriesInSql(nextList.map((c) => c.id));
        await saveStoreConfigToSql({ categoriesModified: true, settings: db.settings });
      });
      saveDatabase();
      res.json({ categories: db.categories });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to reorder categories' });
    }
  });

  app.put('/api/admin/categories/:id', requireAdmin, async (req, res) => {
    const body = req.body || {};
    let category = db.categories.find((c) => c.id === req.params.id);
    let isUpsertNew = false;
    if (!category) {
      const incomingName = typeof body.name === 'string' ? body.name.trim() : '';
      if (!incomingName) {
        res.status(404).json({ error: 'Category not found' });
        return;
      }
      const slugBase = (typeof body.slug === 'string' && body.slug.trim() ? body.slug.trim() : incomingName)
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      category = {
        id: req.params.id,
        name: incomingName,
        slug: slugBase || `category-${crypto.randomUUID().slice(0, 6)}`,
        brandKey: 'custom',
        featured: body.featured !== false,
        active: body.active !== false,
        parentId: '',
        description: '',
        googleCategory: '',
        seoTitle: '',
        seoDescription: '',
        image: '',
        shippingClass: 'No class',
      };
      isUpsertNew = true;
    }
    if (typeof body.name === 'string') {
      const trimmed = body.name.trim();
      if (trimmed.length < 1) {
        res.status(400).json({ error: 'Category name is required' });
        return;
      }
      category.name = trimmed;
    }
    if (typeof body.slug === 'string' && body.slug.trim()) {
      const nextSlug = body.slug
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/^-+|-+$/g, '');
      if (
        nextSlug &&
        db.categories.some((c) => c.id !== category.id && c.slug.toLowerCase() === nextSlug.toLowerCase())
      ) {
        res.status(409).json({ error: `URL "/${nextSlug}" is already used by another category.` });
        return;
      }
      if (nextSlug) category.slug = nextSlug;
    }
    if (typeof body.active === 'boolean') category.active = body.active;
    if (typeof body.featured === 'boolean') category.featured = body.featured;
    if (typeof body.parentId === 'string') {
      const nextParentId = body.parentId.trim();
      category.parentId = nextParentId === category.id ? '' : nextParentId;
    }
    if (typeof body.description === 'string') category.description = body.description.trim();
    if (typeof body.googleCategory === 'string') category.googleCategory = body.googleCategory.trim();
    if (typeof body.seoTitle === 'string') category.seoTitle = body.seoTitle.trim();
    if (typeof body.seoDescription === 'string') category.seoDescription = body.seoDescription.trim();
    if (typeof body.shippingClass === 'string') category.shippingClass = body.shippingClass.trim();
    if (body.image !== undefined) {
      const rawImage = typeof body.image === 'string' ? body.image.trim() : '';
      if (rawImage && !isSafeImageSource(rawImage)) {
        res.status(400).json({
          error: 'Category image must be an HTTPS image URL or PNG/JPG/WEBP/GIF/AVIF/ICO upload.',
        });
        return;
      }
      category.image = rawImage;
    }
    try {
      if (isUpsertNew) {
        db.categories.push(category);
      }
      const catNow = Date.now();
      db.settings.updatedAtMs = Math.max(catNow, db.settings.updatedAtMs || 0);
      db.settings.categoriesUpdatedAtMs = Math.max(catNow, db.settings.categoriesUpdatedAtMs || 0);
      await trySqlWrite('updateCategory', async () => {
        await upsertCategoryToSql(category, isUpsertNew ? db.categories.length - 1 : undefined);
        await saveStoreConfigToSql({ categoriesModified: true, settings: db.settings });
      });
      db.categoriesModified = true;
      saveDatabase();
      res.json({ category });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update category' });
    }
  });

  app.delete('/api/admin/categories/:id', requireAdmin, async (req, res) => {
    const idx = db.categories.findIndex((c) => c.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Category not found' });
      return;
    }
    const deletedId = db.categories[idx].id;
    try {
      db.categories.splice(idx, 1);
      const reparented: Category[] = [];
      for (const child of db.categories) {
        if (child.parentId === deletedId) {
          child.parentId = '';
          reparented.push(child);
        }
      }
      const catNow = Date.now();
      db.settings.updatedAtMs = Math.max(catNow, db.settings.updatedAtMs || 0);
      db.settings.categoriesUpdatedAtMs = Math.max(catNow, db.settings.categoriesUpdatedAtMs || 0);
      await trySqlWrite('deleteCategory', async () => {
        await deleteCategoryFromSql(deletedId);
        for (const child of reparented) {
          await upsertCategoryToSql(child);
        }
        await saveStoreConfigToSql({ categoriesModified: true, settings: db.settings });
      });
      db.categoriesModified = true;
      saveDatabase();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete category' });
    }
  });

  app.post('/api/admin/categories/sync', requireAdmin, async (req, res) => {
    const incoming = req.body?.categories;
    const replace = Boolean(req.body?.replace);
    if (!Array.isArray(incoming)) {
      res.status(400).json({ error: 'Invalid categories payload' });
      return;
    }

    const existingById = new Map(db.categories.map((c) => [c.id, c]));
    const normalizedList: Category[] = [];
    let changed = false;

    for (let i = 0; i < incoming.length; i += 1) {
      const raw = incoming[i];
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.name !== 'string') {
        continue;
      }
      const id = raw.id.trim();
      const name = raw.name.trim();
      if (!id || !name) continue;
      const rawImage = typeof raw.image === 'string' ? raw.image.trim() : '';
      const safeImg = rawImage && isSafeImageSource(rawImage) ? rawImage : '';
      const slugSource = typeof raw.slug === 'string' && raw.slug.trim() ? raw.slug.trim() : name;
      const slug =
        slugSource
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/^-+|-+$/g, '') || id.toLowerCase();
      const brandKey =
        raw.brandKey === 'motorola' || raw.brandKey === 'vivo' || raw.brandKey === 'xiaomi'
          ? raw.brandKey
          : 'custom';
      const normalized: Category = {
        id,
        name,
        slug,
        brandKey,
        featured: raw.featured !== false,
        active: raw.active !== false,
        parentId: typeof raw.parentId === 'string' && raw.parentId.trim() !== id ? raw.parentId.trim() : '',
        description: typeof raw.description === 'string' ? raw.description.trim() : '',
        googleCategory: typeof raw.googleCategory === 'string' ? raw.googleCategory.trim() : '',
        seoTitle: typeof raw.seoTitle === 'string' ? raw.seoTitle.trim() : '',
        seoDescription: typeof raw.seoDescription === 'string' ? raw.seoDescription.trim() : '',
        image: safeImg,
        shippingClass: typeof raw.shippingClass === 'string' ? raw.shippingClass.trim() : 'No class',
        isDefault: Boolean(raw.isDefault),
      };
      normalizedList.push(normalized);

      if (!replace) {
        const prev = existingById.get(id);
        if (!prev) {
          db.categories.push(normalized);
          existingById.set(id, normalized);
          await trySqlWrite('syncNewCategory', () => upsertCategoryToSql(normalized, db.categories.length));
          changed = true;
        } else if ((!prev.image && normalized.image) || (!prev.description && normalized.description)) {
          Object.assign(prev, normalized);
          await trySqlWrite('syncUpdateCategory', () => upsertCategoryToSql(prev));
          changed = true;
        }
      }
    }

    if (replace && normalizedList.length > 0) {
      db.categories = normalizedList;
      await trySqlWrite('syncReplaceCategories', () =>
        replaceCategoriesInSql(normalizedList, true)
      );
      changed = true;
    }

    if (changed) {
      db.categoriesModified = true;
      const catNow = Date.now();
      db.settings.updatedAtMs = Math.max(catNow, db.settings.updatedAtMs || 0);
      db.settings.categoriesUpdatedAtMs = Math.max(catNow, db.settings.categoriesUpdatedAtMs || 0);
      await trySqlWrite('markCategoriesModified', () =>
        saveStoreConfigToSql({ categoriesModified: true, settings: db.settings })
      );
      saveDatabase();
    }
    res.json({
      categories: db.categories,
      categoriesModified: Boolean(db.categoriesModified) || !areCategoriesAtFactoryDefault(db.categories),
    });
  });

  app.patch('/api/admin/orders/:id', requireAdmin, async (req, res) => {
    const order = db.orders.find((o) => o.id === req.params.id);
    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    const {
      fulfillmentStatus,
      paymentStatus,
      customerName,
      customerPhone,
      deliveryAddress,
      deliveryArea,
      adminNote,
      courier,
      restoreStock,
    } = req.body || {};

    const now = new Date().toISOString();
    const prevStatus = order.fulfillmentStatus;
    const allowedFulfillment: FulfillmentStatus[] = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'];
    if (fulfillmentStatus && allowedFulfillment.includes(fulfillmentStatus)) {
      order.fulfillmentStatus = fulfillmentStatus;
      if (fulfillmentStatus === 'confirmed' && !order.confirmedAt) {
        order.confirmedAt = now;
      }
      if (fulfillmentStatus === 'shipped') {
        if (!order.confirmedAt) order.confirmedAt = now;
        if (!order.shippedAt) order.shippedAt = now;
        if (order.courier && order.courier.status === 'booked') {
          order.courier.status = 'in_transit';
        }
      }
      if (fulfillmentStatus === 'delivered') {
        if (!order.confirmedAt) order.confirmedAt = now;
        if (!order.shippedAt) order.shippedAt = now;
        if (!order.deliveredAt) order.deliveredAt = now;
        if (order.paymentMethod === 'cod') {
          order.paymentStatus = 'paid';
        }
        if (order.courier) {
          order.courier.status = 'delivered';
        }
      }
      if (fulfillmentStatus === 'cancelled') {
        if (order.courier) {
          order.courier.status = 'cancelled';
        }
        if (restoreStock === true && prevStatus !== 'cancelled') {
          for (const item of order.items) {
            const product = db.products.find((p) => p.id === item.productId);
            if (product && product.trackStock !== false) {
              product.stock = Math.max(0, product.stock + item.quantity);
              await trySqlWrite('restoreOrderStock', () => upsertProductToSql(product));
            }
          }
        }
      }
    }

    if (paymentStatus && ['paid', 'pending', 'failed'].includes(paymentStatus)) {
      order.paymentStatus = paymentStatus;
    }

    if (typeof customerName === 'string' && customerName.trim()) {
      order.customerName = customerName.trim().slice(0, 120);
    }
    if (typeof customerPhone === 'string' && customerPhone.trim()) {
      order.customerPhone = customerPhone.trim().slice(0, 32);
    }
    if (typeof deliveryAddress === 'string' && deliveryAddress.trim()) {
      order.deliveryAddress = deliveryAddress.trim().slice(0, 300);
    }
    if (deliveryArea === 'inside_dhaka' || deliveryArea === 'outside_dhaka') {
      order.deliveryArea = deliveryArea;
    }
    if (typeof adminNote === 'string') {
      order.adminNote = adminNote.trim().slice(0, 500);
    }
    if (courier && typeof courier === 'object') {
      const existing = order.courier;
      const validProvider = ['Steadfast', 'Pathao', 'RedX', 'Manual'].includes(courier.provider)
        ? courier.provider
        : existing?.provider || 'Manual';
      const validCourierStatus = ['booked', 'in_transit', 'delivered', 'cancelled'].includes(courier.status)
        ? courier.status
        : existing?.status || 'booked';
      order.courier = {
        provider: validProvider,
        consignmentId:
          typeof courier.consignmentId === 'string' && courier.consignmentId.trim()
            ? courier.consignmentId.trim().slice(0, 80)
            : existing?.consignmentId || '',
        trackingCode:
          typeof courier.trackingCode === 'string' && courier.trackingCode.trim()
            ? courier.trackingCode.trim().slice(0, 80)
            : existing?.trackingCode || '',
        status: validCourierStatus,
        bookedAt: existing?.bookedAt || now,
        parcelWeightKg:
          Number.isFinite(Number(courier.parcelWeightKg)) && Number(courier.parcelWeightKg) > 0
            ? Number(courier.parcelWeightKg)
            : existing?.parcelWeightKg || 0.25,
        codAmount:
          Number.isFinite(Number(courier.codAmount)) && Number(courier.codAmount) >= 0
            ? Number(courier.codAmount)
            : existing?.codAmount ?? (order.paymentStatus === 'paid' ? 0 : order.total),
        note: typeof courier.note === 'string' ? courier.note.trim().slice(0, 300) : existing?.note,
        mode: courier.mode === 'api' || courier.mode === 'manual' ? courier.mode : existing?.mode || 'manual',
      };
    }

    order.updatedAt = now;
    try {
      await trySqlWrite('updateOrder', () => updateOrderInSql(order));
      saveDatabase();
      res.json({ order });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update order' });
    }
  });

  app.post('/api/admin/orders/:id/courier-book', requireAdmin, async (req, res) => {
    const order = db.orders.find((o) => o.id === req.params.id);
    if (!order) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    if (order.fulfillmentStatus === 'cancelled') {
      res.status(400).json({ error: 'Cannot book a courier for a cancelled order.' });
      return;
    }

    const {
      provider: rawProvider,
      parcelWeightKg: rawWeight,
      codAmount: rawCod,
      note: rawNote,
      trackingCode: rawTracking,
      consignmentId: rawConsignment,
      markShipped = false,
      mode: requestedMode,
    } = req.body || {};

    const provider: OrderCourierInfo['provider'] = ['Steadfast', 'Pathao', 'RedX', 'Manual'].includes(rawProvider)
      ? rawProvider
      : db.settings.deliverySettings?.courierProvider &&
          db.settings.deliverySettings.courierProvider !== 'None'
        ? db.settings.deliverySettings.courierProvider
        : 'Steadfast';

    const parcelWeightKg =
      Number.isFinite(Number(rawWeight)) && Number(rawWeight) > 0 ? Number(rawWeight) : 0.25;
    const codAmount =
      Number.isFinite(Number(rawCod)) && Number(rawCod) >= 0
        ? Math.round(Number(rawCod))
        : order.paymentStatus === 'paid'
          ? 0
          : order.total;
    const note = typeof rawNote === 'string' ? rawNote.trim().slice(0, 300) : '';
    const manualTracking = typeof rawTracking === 'string' ? rawTracking.trim() : '';
    const manualConsignment = typeof rawConsignment === 'string' ? rawConsignment.trim() : '';

    const now = new Date().toISOString();
    let finalTrackingCode = manualTracking;
    let finalConsignmentId = manualConsignment;
    let bookingMode: 'api' | 'manual' = 'manual';

    const apiKey = db.settings.deliverySettings?.courierApiKey?.trim() || '';
    const secretKey = db.settings.deliverySettings?.courierSecretKey?.trim() || '';

    if (
      provider === 'Steadfast' &&
      requestedMode !== 'manual' &&
      !manualTracking &&
      apiKey &&
      secretKey
    ) {
      try {
        const sfRes = await fetch('https://portal.packzy.com/api/v1/create_order', {
          method: 'POST',
          headers: {
            'Api-Key': apiKey,
            'Secret-Key': secretKey,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            invoice: order.orderNumber,
            recipient_name: order.customerName,
            recipient_phone: order.customerPhone,
            recipient_address: order.deliveryAddress,
            cod_amount: codAmount,
            note: note || `Classy Cases #${order.orderNumber}`,
          }),
          signal: AbortSignal.timeout(8000),
        });
        const sfData = (await sfRes.json().catch(() => ({}))) as {
          status?: number;
          message?: string;
          errors?: Record<string, string[]>;
          consignment?: {
            consignment_id?: number | string;
            tracking_code?: string;
          };
        };
        if (!sfRes.ok || !sfData.consignment?.tracking_code) {
          const detail =
            sfData.message ||
            (sfData.errors ? Object.values(sfData.errors).flat().join(', ') : '') ||
            `Steadfast API returned ${sfRes.status}`;
          res.status(400).json({ error: `Steadfast booking failed: ${detail}` });
          return;
        }
        finalConsignmentId = String(sfData.consignment.consignment_id || order.orderNumber);
        finalTrackingCode = String(sfData.consignment.tracking_code);
        bookingMode = 'api';
      } catch (err) {
        res.status(502).json({
          error: `Could not reach Steadfast API (${err instanceof Error ? err.message : 'network error'}). You can book in Manual mode with your consignment/tracking code.`,
        });
        return;
      }
    }

    if (!finalTrackingCode || !finalConsignmentId) {
      const prefixMap: Record<OrderCourierInfo['provider'], string> = {
        Steadfast: 'STF',
        Pathao: 'PTH',
        RedX: 'RDX',
        Manual: 'MAN',
      };
      const prefix = prefixMap[provider];
      const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
      if (!finalConsignmentId) {
        finalConsignmentId = `${prefix}-CN-${order.orderNumber}-${suffix}`;
      }
      if (!finalTrackingCode) {
        finalTrackingCode = `${prefix}-${order.orderNumber}-${suffix}`;
      }
    }

    order.courier = {
      provider,
      consignmentId: finalConsignmentId,
      trackingCode: finalTrackingCode,
      status: markShipped ? 'in_transit' : 'booked',
      bookedAt: now,
      parcelWeightKg,
      codAmount,
      note: note || undefined,
      mode: bookingMode,
    };

    if (!order.confirmedAt) {
      order.confirmedAt = now;
    }
    if (markShipped) {
      order.fulfillmentStatus = 'shipped';
      if (!order.shippedAt) order.shippedAt = now;
    } else if (order.fulfillmentStatus === 'pending') {
      order.fulfillmentStatus = 'confirmed';
    }
    order.updatedAt = now;

    try {
      await trySqlWrite('courierBookOrder', () => updateOrderInSql(order));
      saveDatabase();
      res.json({ order });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save courier booking' });
    }
  });

  app.post('/api/admin/pos-order', requireAdmin, async (req, res) => {
    try {
      const { customerName, customerPhone, items, paymentMethod = 'cod' } = req.body || {};
      const calc = buildOrderCalculation(items, 'inside_dhaka');
      const order = await finalizeOrder({
        customerName: typeof customerName === 'string' && customerName.trim() ? customerName.trim() : 'Walk-in Customer',
        customerPhone: typeof customerPhone === 'string' && customerPhone.trim() ? customerPhone.trim() : '01700000000',
        customerEmail: '',
        deliveryAddress: 'In-Store Pickup — Dhaka Counter',
        deliveryArea: 'inside_dhaka',
        items: calc.orderItems,
        subtotal: calc.subtotal,
        shippingFee: 0,
        discountAmount: 0,
        total: calc.subtotal,
        paymentMethod: ['bkash', 'nagad', 'card', 'cod'].includes(paymentMethod) ? paymentMethod : 'cod',
        paymentStatus: 'paid',
        transactionId: `POS-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
        source: 'POS',
        channel: 'Point of Sale',
      });
      res.status(201).json({ order });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'POS order failed' });
    }
  });

  app.put('/api/admin/settings', requireAdmin, async (req, res) => {
    const body = req.body || {};
    const s = db.settings;
    const isSafeBrandAsset = (val: unknown): val is string => {
      if (typeof val !== 'string') return false;
      const trimmed = val.trim();
      return (
        trimmed === '' ||
        trimmed.startsWith('/src/assets/') ||
        trimmed.startsWith('/assets/') ||
        trimmed.startsWith('/media/') ||
        /^https?:\/\//i.test(trimmed) ||
        /^data:image\/(png|jpeg|jpg|pjpeg|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)(?:;charset=[^;]+)?;base64,[A-Za-z0-9+/=\s]+$/i.test(
          trimmed
        )
      );
    };

    if (typeof body.storeName === 'string' && body.storeName.trim()) s.storeName = body.storeName.trim();
    if (typeof body.tagline === 'string') s.tagline = body.tagline.trim();
    if (body.logoUrl !== undefined) {
      if (!isSafeBrandAsset(body.logoUrl)) {
        res.status(400).json({ error: 'Logo must be an HTTPS image URL or PNG/JPG/WEBP/GIF upload.' });
        return;
      }
      s.logoUrl = body.logoUrl.trim();
    }
    if (body.faviconUrl !== undefined) {
      if (!isSafeBrandAsset(body.faviconUrl)) {
        res.status(400).json({ error: 'Favicon must be an HTTPS image URL or PNG/JPG/WEBP/GIF/ICO upload.' });
        return;
      }
      s.faviconUrl = body.faviconUrl.trim();
    }
    if (typeof body.orderPrefix === 'string') s.orderPrefix = body.orderPrefix.trim().slice(0, 10);
    if (typeof body.takePreOrders === 'boolean') s.takePreOrders = body.takePreOrders;
    if (typeof body.autoMovePending === 'boolean') s.autoMovePending = body.autoMovePending;
    if (body.costingMethod === 'FIFO' || body.costingMethod === 'Weighted Average') s.costingMethod = body.costingMethod;
    if (typeof body.phone === 'string') s.phone = body.phone.trim();
    if (typeof body.email === 'string') s.email = body.email.trim();
    if (typeof body.address === 'string') s.address = body.address.trim();
    if (typeof body.openingHours === 'string') s.openingHours = body.openingHours.trim();
    if (Number.isFinite(Number(body.shippingInsideDhaka))) s.shippingInsideDhaka = Math.max(0, Number(body.shippingInsideDhaka));
    if (Number.isFinite(Number(body.shippingOutsideDhaka))) s.shippingOutsideDhaka = Math.max(0, Number(body.shippingOutsideDhaka));
    if (Number.isFinite(Number(body.freeShippingThreshold))) s.freeShippingThreshold = Math.max(0, Number(body.freeShippingThreshold));
    if (typeof body.seoTitle === 'string') s.seoTitle = body.seoTitle.trim();
    if (typeof body.seoDescription === 'string') s.seoDescription = body.seoDescription.trim();
    if (body.paymentGateways && typeof body.paymentGateways === 'object') {
      const pg = body.paymentGateways;
      if (pg.bkash) {
        s.paymentGateways.bkash.enabled = Boolean(pg.bkash.enabled);
        if (typeof pg.bkash.merchantNumber === 'string') s.paymentGateways.bkash.merchantNumber = pg.bkash.merchantNumber.trim();
        if (pg.bkash.mode === 'sandbox' || pg.bkash.mode === 'live') s.paymentGateways.bkash.mode = pg.bkash.mode;
        if (pg.bkash.logoUrl !== undefined) {
          if (!isSafeBrandAsset(pg.bkash.logoUrl)) {
            res.status(400).json({ error: 'bKash logo must be an HTTPS image URL or PNG/JPG/WEBP/GIF upload.' });
            return;
          }
          s.paymentGateways.bkash.logoUrl = pg.bkash.logoUrl.trim();
        }
      }
      if (pg.nagad) {
        s.paymentGateways.nagad.enabled = Boolean(pg.nagad.enabled);
        if (typeof pg.nagad.merchantNumber === 'string') s.paymentGateways.nagad.merchantNumber = pg.nagad.merchantNumber.trim();
        if (pg.nagad.mode === 'sandbox' || pg.nagad.mode === 'live') s.paymentGateways.nagad.mode = pg.nagad.mode;
        if (pg.nagad.logoUrl !== undefined) {
          if (!isSafeBrandAsset(pg.nagad.logoUrl)) {
            res.status(400).json({ error: 'Nagad logo must be an HTTPS image URL or PNG/JPG/WEBP/GIF upload.' });
            return;
          }
          s.paymentGateways.nagad.logoUrl = pg.nagad.logoUrl.trim();
        }
      }
      if (pg.card) {
        s.paymentGateways.card.enabled = Boolean(pg.card.enabled);
        if (typeof pg.card.storeId === 'string') s.paymentGateways.card.storeId = pg.card.storeId.trim();
        if (pg.card.mode === 'sandbox' || pg.card.mode === 'live') s.paymentGateways.card.mode = pg.card.mode;
        if (pg.card.logoUrl !== undefined) {
          if (!isSafeBrandAsset(pg.card.logoUrl)) {
            res.status(400).json({ error: 'Card gateway logo must be an HTTPS image URL or PNG/JPG/WEBP/GIF upload.' });
            return;
          }
          s.paymentGateways.card.logoUrl = pg.card.logoUrl.trim();
        }
      }
      if (pg.cod) {
        s.paymentGateways.cod.enabled = Boolean(pg.cod.enabled);
        if (pg.cod.logoUrl !== undefined) {
          if (!isSafeBrandAsset(pg.cod.logoUrl)) {
            res.status(400).json({ error: 'COD icon must be an HTTPS image URL or PNG/JPG/WEBP/GIF upload.' });
            return;
          }
          s.paymentGateways.cod.logoUrl = pg.cod.logoUrl.trim();
        }
      }
    }
    if (body.storefrontConfig && typeof body.storefrontConfig === 'object') {
      const sc = body.storefrontConfig;
      s.storefrontConfig = {
        shopPageColumns: ([2, 3, 4, 5].includes(Number(sc.shopPageColumns))
          ? Number(sc.shopPageColumns)
          : 5) as 2 | 3 | 4 | 5,
        showOutOfStock: sc.showOutOfStock !== false,
        showStockBadgeOnProduct: sc.showStockBadgeOnProduct !== false,
        showRelatedProducts: sc.showRelatedProducts !== false,
        checkoutRequireEmail: Boolean(sc.checkoutRequireEmail),
        checkoutNoteEnabled: sc.checkoutNoteEnabled !== false,
        thankYouHeadline: typeof sc.thankYouHeadline === 'string' ? sc.thankYouHeadline.trim() : 'Thank you for your order!',
        thankYouMessage: typeof sc.thankYouMessage === 'string' ? sc.thankYouMessage.trim() : '',
        reviewsEnabled: sc.reviewsEnabled !== false,
        reviewsAutoApprove: sc.reviewsAutoApprove !== false,
        homeReviewsOnlyFiveStar: sc.homeReviewsOnlyFiveStar !== false,
        homeCustomization: mergeHomeCustomization(
          sc.homeCustomization || s.storefrontConfig?.homeCustomization
        ),
        sizeGuideTitle: typeof sc.sizeGuideTitle === 'string' ? sc.sizeGuideTitle.trim() : 'Phone Model & Case Fit Guide',
        sizeGuideNotes: typeof sc.sizeGuideNotes === 'string' ? sc.sizeGuideNotes.trim() : '',
        offerPageTitle: typeof sc.offerPageTitle === 'string' ? sc.offerPageTitle.trim() : 'Flash Deals & Combo Offers',
        offerPageBannerText: typeof sc.offerPageBannerText === 'string' ? sc.offerPageBannerText.trim() : '',
        popupOfferEnabled: Boolean(sc.popupOfferEnabled),
        popupOfferHeadline: typeof sc.popupOfferHeadline === 'string' ? sc.popupOfferHeadline.trim() : '',
        popupOfferCode: typeof sc.popupOfferCode === 'string' ? sc.popupOfferCode.trim().toUpperCase() : '',
      };
    }
    if (body.headerConfig && typeof body.headerConfig === 'object') {
      s.headerConfig = mergeHeaderConfig(body.headerConfig);
    }
    if (body.footerConfig && typeof body.footerConfig === 'object') {
      const fcInput = body.footerConfig as Record<string, unknown>;
      if (fcInput.footerLogoUrl !== undefined && !isSafeBrandAsset(fcInput.footerLogoUrl)) {
        res.status(400).json({ error: 'Footer logo must be an HTTPS image URL or PNG/JPG/WEBP/GIF upload.' });
        return;
      }
      s.footerConfig = mergeFooterConfig(body.footerConfig, {
        storeName: s.storeName,
        tagline: s.tagline,
        phone: s.phone,
        email: s.email,
        address: s.address,
        openingHours: s.openingHours,
        shippingInsideDhaka: s.shippingInsideDhaka,
        shippingOutsideDhaka: s.shippingOutsideDhaka,
        freeShippingThreshold: s.freeShippingThreshold,
      });
    }
    if (body.orderSettings && typeof body.orderSettings === 'object') {
      const os = body.orderSettings;
      s.orderSettings = {
        sources: Array.isArray(os.sources) ? os.sources.map((x: unknown) => String(x).trim()).filter(Boolean) : [],
        quickNotes: Array.isArray(os.quickNotes) ? os.quickNotes.map((x: unknown) => String(x).trim()).filter(Boolean) : [],
      };
    }
    if (body.deliverySettings && typeof body.deliverySettings === 'object') {
      const ds = body.deliverySettings;
      s.deliverySettings = {
        shippingClasses: Array.isArray(ds.shippingClasses)
          ? ds.shippingClasses
              .filter((c: unknown) => c && typeof (c as { name?: unknown }).name === 'string')
              .map((c: { name: string; fee?: unknown; defaultWeightKg?: unknown }) => ({
                name: c.name.trim(),
                fee: Math.max(0, Number(c.fee) || 0),
                defaultWeightKg: Math.max(0, Number(c.defaultWeightKg) || 0),
              }))
              .filter((c: { name: string }) => c.name.length > 0)
          : [],
        courierProvider:
          ds.courierProvider === 'Steadfast' ||
          ds.courierProvider === 'Pathao' ||
          ds.courierProvider === 'RedX'
            ? ds.courierProvider
            : 'None',
        courierApiKey: typeof ds.courierApiKey === 'string' ? ds.courierApiKey.trim() : '',
        courierSecretKey: typeof ds.courierSecretKey === 'string' ? ds.courierSecretKey.trim() : '',
        fraudCheckEnabled: ds.fraudCheckEnabled !== false,
        fraudThresholdPercent: Math.min(100, Math.max(0, Number(ds.fraudThresholdPercent) || 30)),
      };
    }
    if (body.marketingSettings && typeof body.marketingSettings === 'object') {
      const ms = body.marketingSettings;
      s.marketingSettings = {
        metaPixelId: typeof ms.metaPixelId === 'string' ? ms.metaPixelId.trim() : '',
        gtmId: typeof ms.gtmId === 'string' ? ms.gtmId.trim() : '',
        tiktokPixelId: typeof ms.tiktokPixelId === 'string' ? ms.tiktokPixelId.trim() : '',
      };
    }
    if (body.systemSettings && typeof body.systemSettings === 'object') {
      const sys = body.systemSettings;
      s.systemSettings = {
        smtpFromName: typeof sys.smtpFromName === 'string' ? sys.smtpFromName.trim() : s.storeName,
        smtpReplyTo: typeof sys.smtpReplyTo === 'string' ? sys.smtpReplyTo.trim() : s.email,
        orderEmailNotifications: sys.orderEmailNotifications !== false,
        lowStockAlertEnabled: sys.lowStockAlertEnabled !== false,
        requireTwoFactorAdmin: Boolean(sys.requireTwoFactorAdmin),
        invoiceHeaderNote: typeof sys.invoiceHeaderNote === 'string' ? sys.invoiceHeaderNote.trim() : '',
        invoiceFooterNote: typeof sys.invoiceFooterNote === 'string' ? sys.invoiceFooterNote.trim() : '',
        supportAccessEnabled: Boolean(sys.supportAccessEnabled),
      };
    }
    const incomingUpdatedAtMs =
      typeof body.updatedAtMs === 'number' && Number.isFinite(body.updatedAtMs) && body.updatedAtMs > 0
        ? body.updatedAtMs
        : Date.now();
    s.updatedAtMs = Math.max(Date.now(), incomingUpdatedAtMs);
    try {
      saveDatabase();
      await trySqlWrite('saveSettings', () => saveStoreConfigToSql({ settings: s }));
      res.json({ settings: s });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save settings' });
    }
  });

  app.get('/api/admin/hero-videos/library', requireAdmin, async (_req, res) => {
    const hiddenSet = new Set(db.settings.heroVideos?.hiddenBuiltInVideos || []);
    const items: Array<{ name: string; url: string; source: 'bundled' | 'uploaded'; sizeBytes?: number }> = [];
    const bundledDir = path.resolve(process.cwd(), 'public', 'assets', 'videos');
    try {
      if (fs.existsSync(bundledDir)) {
        for (const file of fs.readdirSync(bundledDir)) {
          if (/\.(mp4|webm|mov|ogv)$/i.test(file)) {
            const url = `/assets/videos/${file}`;
            if (hiddenSet.has(url)) continue;
            const stat = fs.statSync(path.join(bundledDir, file));
            items.push({
              name: file,
              url,
              source: 'bundled',
              sizeBytes: stat.size,
            });
          }
        }
      }
    } catch {
      // ignore bundled dir read error
    }

    const seenUrls = new Set<string>();
    const uploadedEntries: Array<{
      name: string;
      url: string;
      source: 'uploaded';
      sizeBytes: number;
      mtimeMs: number;
    }> = [];

    for (const dir of [ensureHeroVideosDir(), getPublicHeroVideosDir()]) {
      try {
        if (!fs.existsSync(dir)) continue;
        for (const file of fs.readdirSync(dir)) {
          if (!/\.(mp4|webm|mov|ogv)$/i.test(file)) continue;
          const url = `/media/hero-videos/${file}`;
          if (seenUrls.has(url)) continue;
          seenUrls.add(url);
          const stat = fs.statSync(path.join(dir, file));
          uploadedEntries.push({
            name: file,
            url,
            source: 'uploaded',
            sizeBytes: stat.size,
            mtimeMs: stat.mtimeMs,
          });
        }
      } catch {
        // ignore uploaded dir read error
      }
    }

    if (isSqlConfigured()) {
      try {
        const sqlFiles = await listHeroMediaFromSql();
        for (const entry of sqlFiles) {
          if (!/\.(mp4|webm|mov|ogv)$/i.test(entry.filename)) continue;
          const url = `/media/hero-videos/${entry.filename}`;
          if (seenUrls.has(url)) continue;
          seenUrls.add(url);
          uploadedEntries.push({
            name: entry.filename,
            url,
            source: 'uploaded',
            sizeBytes: entry.sizeBytes,
            mtimeMs: entry.mtimeMs,
          });
        }
      } catch {
        // ignore SQL library list fallback error
      }
    }

    uploadedEntries.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const entry of uploadedEntries) {
      items.push({
        name: entry.name,
        url: entry.url,
        source: entry.source,
        sizeBytes: entry.sizeBytes,
      });
    }

    res.json({ videos: items });
  });

  app.post(
    '/api/admin/hero-videos/upload',
    requireAdmin,
    express.raw({
      type: () => true,
      limit: '25mb',
    }),
    async (req, res) => {
      const rawBuffer = req.body;
      if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length === 0) {
        res.status(400).json({ error: 'No video file payload was received.' });
        return;
      }

      const rawName = String(req.headers['x-filename'] || 'hero-video.mp4').trim();
      const preserveRaw = String(req.headers['x-preserve-filename'] || '').trim();
      const extMatch = rawName.toLowerCase().match(/\.(mp4|webm|mov|ogv)$/);
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      const ext = extMatch
        ? extMatch[1]
        : contentType.includes('webm')
          ? 'webm'
          : contentType.includes('quicktime')
            ? 'mov'
            : contentType.includes('ogg')
              ? 'ogv'
              : 'mp4';

      const baseSlug = rawName
        .replace(/\.[^.]+$/, '')
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'hero-video';

      const filename =
        preserveRaw && /^[a-zA-Z0-9._-]+\.(mp4|webm|mov|ogv)$/i.test(preserveRaw)
          ? path.basename(preserveRaw)
          : `${Date.now()}-${baseSlug}.${ext}`;
      const mimeType = inferHeroMediaMime(filename, contentType || 'video/mp4');

      try {
        writeHeroMediaMirrors(filename, rawBuffer);
        await trySqlWrite('saveHeroMedia', () => saveHeroMediaToSql(filename, mimeType, rawBuffer));
        res.status(201).json({
          url: `/media/hero-videos/${filename}`,
          filename,
          sizeBytes: rawBuffer.length,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to store uploaded video file',
        });
      }
    }
  );

  app.post(
    '/api/admin/hero-videos/poster',
    requireAdmin,
    express.raw({
      type: () => true,
      limit: '2mb',
    }),
    async (req, res) => {
      const rawBuffer = req.body;
      if (!Buffer.isBuffer(rawBuffer) || rawBuffer.length === 0) {
        res.status(400).json({ error: 'No poster image payload was received.' });
        return;
      }

      const rawName = String(req.headers['x-filename'] || 'hero-poster.jpg').trim();
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      const ext = contentType.includes('png')
        ? 'png'
        : contentType.includes('webp')
          ? 'webp'
          : 'jpg';
      const baseSlug =
        rawName
          .replace(/\.[^.]+$/, '')
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 36) || 'hero-poster';

      const filename = `poster-${Date.now()}-${baseSlug}.${ext}`;
      const mimeType = inferHeroMediaMime(filename, contentType || 'image/jpeg');
      try {
        writeHeroMediaMirrors(filename, rawBuffer);
        await trySqlWrite('saveHeroPoster', () => saveHeroMediaToSql(filename, mimeType, rawBuffer));
        res.status(201).json({
          url: `/media/hero-videos/${filename}`,
          filename,
          sizeBytes: rawBuffer.length,
        });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to store hero poster image',
        });
      }
    }
  );

  app.put('/api/admin/hero-videos/config', requireAdmin, async (req, res) => {
    const rawSlides = Array.isArray(req.body?.slides) ? req.body.slides : null;
    if (!rawSlides || rawSlides.length === 0) {
      res.status(400).json({ error: 'At least one hero video slide is required.' });
      return;
    }

    const normalizeLocalAssetUrl = (raw: string): string => {
      const trimmed = raw.trim().slice(0, 1000);
      const match = trimmed.match(/^https?:\/\/[^/]+(\/(?:media|assets|src\/assets)\/.*)$/i);
      if (match && match[1]) {
        return match[1];
      }
      return trimmed;
    };

    const isSafeVideo = (url: string) =>
      url.startsWith('https://') ||
      url.startsWith('/assets/videos/') ||
      url.startsWith('/media/hero-videos/');

    const isSafePoster = (url: string) =>
      url === '' ||
      url.startsWith('https://') ||
      url.startsWith('/src/assets/images/') ||
      url.startsWith('/assets/') ||
      url.startsWith('/media/');

    const sanitizedSlides: HeroVideoSlideConfig[] = [];
    const seenIds = new Set<string>();

    for (let idx = 0; idx < rawSlides.length; idx++) {
      const item = rawSlides[idx] as Record<string, unknown>;
      if (!item || typeof item !== 'object') continue;
      const rawId = typeof item.id === 'string' ? item.id.trim().toLowerCase() : `slide-${idx + 1}`;
      const cleanId = rawId.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || `slide-${idx + 1}`;
      if (seenIds.has(cleanId)) continue;
      seenIds.add(cleanId);

      const videoSrc = typeof item.videoSrc === 'string' ? normalizeLocalAssetUrl(item.videoSrc) : '';
      if (!videoSrc || !isSafeVideo(videoSrc)) {
        res.status(400).json({
          error: `Invalid video URL for slide "${typeof item.label === 'string' ? item.label : cleanId}".`,
        });
        return;
      }

      const posterSrc = typeof item.posterSrc === 'string' ? normalizeLocalAssetUrl(item.posterSrc) : '';
      if (!isSafePoster(posterSrc)) {
        res.status(400).json({
          error: `Invalid poster URL for slide "${typeof item.label === 'string' ? item.label : cleanId}".`,
        });
        return;
      }

      const nowHeroMs = Date.now();
      sanitizedSlides.push({
        id: cleanId,
        label: (typeof item.label === 'string' && item.label.trim() ? item.label.trim() : 'Hero Video').slice(0, 60),
        kicker: (typeof item.kicker === 'string' ? item.kicker.trim() : '').slice(0, 140),
        headline: (typeof item.headline === 'string' && item.headline.trim() ? item.headline.trim() : 'New Arrival Showcase').slice(0, 140),
        description: (typeof item.description === 'string' ? item.description.trim() : '').slice(0, 320),
        videoSrc,
        posterSrc,
        posterAlt: (typeof item.posterAlt === 'string' ? item.posterAlt.trim() : 'Hero showcase slide').slice(0, 200),
        categoryTarget: (typeof item.categoryTarget === 'string' && item.categoryTarget.trim() ? item.categoryTarget.trim() : 'All').slice(0, 60),
        featuredProductId: (typeof item.featuredProductId === 'string' ? item.featuredProductId.trim() : '').slice(0, 64),
        startingPrice: Math.min(1000000, Math.max(0, Number(item.startingPrice) || 0)),
        sortOrder: Math.min(100, Math.max(0, Math.round(Number(item.sortOrder) ?? idx))),
        active: item.active !== false,
        updatedAtMs: nowHeroMs,
      });
    }

    if (sanitizedSlides.length === 0) {
      res.status(400).json({ error: 'At least one valid hero video slide is required.' });
      return;
    }

    const rawConfig = (req.body?.config && typeof req.body.config === 'object' ? req.body.config : {}) as Record<string, unknown>;
    const requestedActiveId = typeof rawConfig.activeSlideId === 'string' ? rawConfig.activeSlideId.trim().slice(0, 64) : '';
    const activeSlideId = sanitizedSlides.some((s) => s.id === requestedActiveId)
      ? requestedActiveId
      : sanitizedSlides[0].id;
    const autoAdvanceSeconds = Math.min(
      30,
      Math.max(3, Math.round(Number(rawConfig.autoAdvanceSeconds) || 9))
    );

    const rawMobile = (
      rawConfig.mobileLayout && typeof rawConfig.mobileLayout === 'object'
        ? rawConfig.mobileLayout
        : {}
    ) as Record<string, unknown>;
    const validPositions = ['bottom-left', 'center', 'top-left'] as const;
    const validSizes = ['xs', 'sm', 'md'] as const;
    const mobilePosition = validPositions.includes(rawMobile.position as typeof validPositions[number])
      ? (rawMobile.position as HeroMobileLayoutConfig['position'])
      : 'bottom-left';
    const mobileTextSize = validSizes.includes(rawMobile.textSize as typeof validSizes[number])
      ? (rawMobile.textSize as HeroMobileLayoutConfig['textSize'])
      : 'xs';

    const sanitizedMobileLayout: HeroMobileLayoutConfig = {
      position: mobilePosition,
      textSize: mobileTextSize,
      showKicker: rawMobile.showKicker === true,
      showDescription: rawMobile.showDescription === true,
      showExploreButton: rawMobile.showExploreButton !== false,
      showProductButton: rawMobile.showProductButton === true,
      showArrows: rawMobile.showArrows === true,
    };

    const configSavedAtMs = Date.now();
    const sanitizedConfig: HeroPlaybackSettings = {
      activeSlideId,
      autoAdvanceSeconds,
      mobileLayout: sanitizedMobileLayout,
      updatedAtMs: configSavedAtMs,
    };

    db.settings.heroVideos = {
      slides: sanitizedSlides.sort((a, b) => a.sortOrder - b.sortOrder),
      config: sanitizedConfig,
      hiddenBuiltInVideos: db.settings.heroVideos?.hiddenBuiltInVideos || [],
    };
    db.settings.updatedAtMs = Math.max(configSavedAtMs, db.settings.updatedAtMs || 0);

    try {
      await trySqlWrite('saveHeroConfig', () => saveStoreConfigToSql({ settings: db.settings }));
      saveDatabase();
      res.json(db.settings.heroVideos);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to save hero video configuration',
      });
    }
  });

  app.delete('/api/admin/hero-videos/file', requireAdmin, async (req, res) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const isUploaded = rawUrl.startsWith('/media/hero-videos/');
    const isBundled = rawUrl.startsWith('/assets/videos/');
    if (!isUploaded && !isBundled) {
      res.status(400).json({ error: 'Only library hero video files can be deleted.' });
      return;
    }

    const fileName = path.basename(rawUrl);
    if (!fileName || !/^[a-zA-Z0-9._-]+$/.test(fileName)) {
      res.status(400).json({ error: 'Invalid video file name.' });
      return;
    }

    if (isBundled) {
      const normalizedUrl = `/assets/videos/${fileName}`;
      const existingHero = db.settings.heroVideos;
      const hidden = new Set(existingHero?.hiddenBuiltInVideos || []);
      hidden.add(normalizedUrl);
      db.settings.heroVideos = {
        slides: existingHero?.slides || [],
        config: existingHero?.config || { activeSlideId: 'magsafe-video', autoAdvanceSeconds: 9 },
        hiddenBuiltInVideos: Array.from(hidden),
      };

      const bundledDir = path.resolve(process.cwd(), 'public', 'assets', 'videos');
      const targetPath = path.resolve(bundledDir, fileName);
      if (targetPath.startsWith(bundledDir + path.sep) && fs.existsSync(targetPath)) {
        try {
          fs.unlinkSync(targetPath);
        } catch {
          // Public folder may be read-only in production; hiddenBuiltInVideos persists removal
        }
      }

      try {
        await trySqlWrite('saveHiddenBuiltInHero', () => saveStoreConfigToSql({ settings: db.settings }));
        saveDatabase();
        res.json({ ok: true, deletedUrl: normalizedUrl });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : 'Failed to remove built-in reel',
        });
      }
      return;
    }

    const candidateDirs = [ensureHeroVideosDir(), getPublicHeroVideosDir(), getDistHeroVideosDir()];
    try {
      for (const dir of candidateDirs) {
        const targetPath = path.resolve(dir, fileName);
        if (!targetPath.startsWith(dir + path.sep)) continue;
        if (fs.existsSync(targetPath)) {
          fs.unlinkSync(targetPath);
        }
      }
      await trySqlWrite('deleteHeroMedia', () => deleteHeroMediaFromSql(fileName));
      res.json({ ok: true, deletedUrl: `/media/hero-videos/${fileName}` });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete uploaded video file',
      });
    }
  });

  app.post('/api/admin/coupons', requireAdmin, async (req, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    const discountPercent = Number(req.body?.discountPercent);
    if (!code || !Number.isFinite(discountPercent) || discountPercent <= 0 || discountPercent > 90) {
      res.status(400).json({ error: 'Valid coupon code and discount (1–90%) required' });
      return;
    }
    if (db.coupons.some((c) => c.code === code)) {
      res.status(409).json({ error: 'Coupon code already exists' });
      return;
    }
    const coupon: Coupon = {
      id: `coup-${crypto.randomUUID().slice(0, 6)}`,
      code,
      discountPercent,
      active: true,
    };
    try {
      await trySqlWrite('insertCoupon', () => insertCouponToSql(coupon));
      db.coupons.unshift(coupon);
      saveDatabase();
      res.status(201).json({ coupon });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create coupon' });
    }
  });

  app.post('/api/admin/expenses', requireAdmin, async (req, res) => {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const category = typeof req.body?.category === 'string' && req.body.category.trim() ? req.body.category.trim() : 'Operations';
    const amount = Number(req.body?.amount);
    const date = typeof req.body?.date === 'string' && req.body.date.trim() ? req.body.date.trim() : new Date().toISOString().slice(0, 10);
    const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';

    if (title.length < 2 || !Number.isFinite(amount) || amount <= 0) {
      res.status(400).json({ error: 'Valid expense title and positive amount are required' });
      return;
    }

    const expense: Expense = {
      id: `exp-${crypto.randomUUID().slice(0, 8)}`,
      title,
      category,
      amount,
      date,
      note,
      createdAt: new Date().toISOString(),
    };
    try {
      await trySqlWrite('insertExpense', () => insertExpenseToSql(expense));
      db.expenses.unshift(expense);
      saveDatabase();
      res.status(201).json({ expense });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save expense' });
    }
  });

  app.delete('/api/admin/expenses/:id', requireAdmin, async (req, res) => {
    const idx = db.expenses.findIndex((e) => e.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Expense not found' });
      return;
    }
    try {
      await trySqlWrite('deleteExpense', () => deleteExpenseFromSql(req.params.id));
      db.expenses.splice(idx, 1);
      saveDatabase();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete expense' });
    }
  });

  app.patch('/api/admin/reviews/:id', requireAdmin, async (req, res) => {
    const review = (db.reviews || []).find((r) => r.id === req.params.id);
    if (!review) {
      res.status(404).json({ error: 'Review not found' });
      return;
    }
    const verifiedPurchase =
      typeof req.body?.verifiedPurchase === 'boolean'
        ? req.body.verifiedPurchase
        : !review.verifiedPurchase;

    try {
      await trySqlWrite('updateReviewVerified', () => updateReviewVerifiedInSql(review.id, verifiedPurchase));
      review.verifiedPurchase = verifiedPurchase;
      saveDatabase();
      res.json({ review });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update review' });
    }
  });

  app.delete('/api/admin/reviews/:id', requireAdmin, async (req, res) => {
    const list = db.reviews || [];
    const idx = list.findIndex((r) => r.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: 'Review not found' });
      return;
    }
    try {
      await trySqlWrite('deleteReview', () => deleteReviewFromSql(req.params.id));
      list.splice(idx, 1);
      db.reviews = list;
      saveDatabase();
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to delete review' });
    }
  });

  app.post('/api/admin/orders/sync', requireAdmin, async (req, res) => {
    const incoming = req.body?.orders;
    if (!Array.isArray(incoming)) {
      res.status(400).json({ error: 'Invalid orders payload' });
      return;
    }
    const existingById = new Map(db.orders.map((o) => [o.id, o]));
    let changed = false;
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id.trim()) continue;
      const ord = raw as Order;
      const prev = existingById.get(ord.id);
      if (!prev) {
        db.orders.push(ord);
        existingById.set(ord.id, ord);
        await trySqlWrite('syncOrder', () => insertOrderToSql(ord, db.settings, []));
        changed = true;
      } else {
        const prevMs = new Date(prev.updatedAt || prev.createdAt || 0).getTime() || 0;
        const nextMs = new Date(ord.updatedAt || ord.createdAt || 0).getTime() || 0;
        if (nextMs > prevMs) {
          Object.assign(prev, ord);
          await trySqlWrite('syncUpdateOrder', () => updateOrderInSql(prev));
          changed = true;
        }
      }
    }
    if (changed) {
      db.orders.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      saveDatabase();
    }
    res.json({ orders: db.orders });
  });

  app.post('/api/admin/coupons/sync', requireAdmin, async (req, res) => {
    const incoming = req.body?.coupons;
    if (!Array.isArray(incoming)) {
      res.status(400).json({ error: 'Invalid coupons payload' });
      return;
    }
    const existingByCode = new Set(db.coupons.map((c) => c.code.trim().toUpperCase()));
    const existingById = new Set(db.coupons.map((c) => c.id));
    let changed = false;
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object' || typeof raw.code !== 'string') continue;
      const code = raw.code.trim().toUpperCase();
      const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `coup-${crypto.randomUUID().slice(0, 6)}`;
      const discountPercent = Number(raw.discountPercent);
      if (!code || !Number.isFinite(discountPercent) || discountPercent < 1 || discountPercent > 90) continue;
      if (existingById.has(id) || existingByCode.has(code)) continue;
      const coupon: Coupon = {
        id,
        code,
        discountPercent,
        active: raw.active !== false,
      };
      db.coupons.push(coupon);
      existingById.add(id);
      existingByCode.add(code);
      await trySqlWrite('syncCoupon', () => insertCouponToSql(coupon));
      changed = true;
    }
    if (changed) saveDatabase();
    res.json({ coupons: db.coupons });
  });

  app.post('/api/admin/expenses/sync', requireAdmin, async (req, res) => {
    const incoming = req.body?.expenses;
    if (!Array.isArray(incoming)) {
      res.status(400).json({ error: 'Invalid expenses payload' });
      return;
    }
    const existingIds = new Set(db.expenses.map((e) => e.id));
    let changed = false;
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.title !== 'string') continue;
      const id = raw.id.trim();
      const amount = Number(raw.amount);
      if (!id || !raw.title.trim() || !Number.isFinite(amount) || amount <= 0) continue;
      if (existingIds.has(id)) continue;
      const expense: Expense = {
        id,
        title: raw.title.trim(),
        category: typeof raw.category === 'string' && raw.category.trim() ? raw.category.trim() : 'Operations',
        amount,
        date: typeof raw.date === 'string' && raw.date.trim() ? raw.date.trim() : new Date().toISOString().slice(0, 10),
        note: typeof raw.note === 'string' ? raw.note.trim() : '',
        createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : new Date().toISOString(),
      };
      db.expenses.push(expense);
      existingIds.add(id);
      await trySqlWrite('syncExpense', () => insertExpenseToSql(expense));
      changed = true;
    }
    if (changed) {
      db.expenses.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      saveDatabase();
    }
    res.json({ expenses: db.expenses });
  });

  app.post('/api/admin/reviews/sync', requireAdmin, async (req, res) => {
    const incoming = req.body?.reviews;
    if (!Array.isArray(incoming)) {
      res.status(400).json({ error: 'Invalid reviews payload' });
      return;
    }
    if (!Array.isArray(db.reviews)) db.reviews = [];
    const existingIds = new Set(db.reviews.map((r) => r.id));
    let changed = false;
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || typeof raw.comment !== 'string') continue;
      const id = raw.id.trim();
      if (!id || !raw.comment.trim() || existingIds.has(id)) continue;
      const review: ProductReview = {
        id,
        productId: typeof raw.productId === 'string' && raw.productId.trim() ? raw.productId.trim() : 'prod-1',
        authorName: typeof raw.authorName === 'string' && raw.authorName.trim() ? raw.authorName.trim() : 'Customer',
        deviceModel: typeof raw.deviceModel === 'string' ? raw.deviceModel.trim() : '',
        rating: Math.min(5, Math.max(1, Math.round(Number(raw.rating) || 5))),
        comment: raw.comment.trim(),
        verifiedPurchase: Boolean(raw.verifiedPurchase),
        createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : new Date().toISOString(),
      };
      db.reviews.push(review);
      existingIds.add(id);
      await trySqlWrite('syncReview', () => insertReviewToSql(review));
      changed = true;
    }
    if (changed) {
      db.reviews.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      saveDatabase();
    }
    res.json({ reviews: db.reviews });
  });

  app.post('/api/admin/subscribers/sync', requireAdmin, async (req, res) => {
    const incoming = req.body?.subscribers;
    if (!Array.isArray(incoming)) {
      res.status(400).json({ error: 'Invalid subscribers payload' });
      return;
    }
    const existingEmails = new Set(db.subscribers.map((s) => s.email.trim().toLowerCase()));
    let changed = false;
    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object' || typeof raw.email !== 'string') continue;
      const email = raw.email.trim().toLowerCase();
      if (!email || !email.includes('@') || existingEmails.has(email)) continue;
      const sub: Subscriber = {
        id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `sub-${crypto.randomUUID().slice(0, 8)}`,
        email,
        subscribedAt: typeof raw.subscribedAt === 'string' && raw.subscribedAt ? raw.subscribedAt : new Date().toISOString(),
      };
      db.subscribers.push(sub);
      existingEmails.add(email);
      await trySqlWrite('syncSubscriber', () => insertSubscriberToSql(sub));
      changed = true;
    }
    if (changed) saveDatabase();
    res.json({ subscribers: db.subscribers });
  });

  // Admin Customer Management Routes (never exposes password hashes or auth secrets)
  app.get('/api/admin/customers', requireAdmin, async (req, res) => {
    try {
      const profilesMap = await getMergedCustomerProfilesMap();
      const { records } = buildAdminCustomerDirectory(profilesMap, db.orders);

      const registeredRecords = records.filter((r) => r.isRegistered);
      const guestRecords = records.filter((r) => !r.isRegistered);
      const stats = {
        totalRegistered: registeredRecords.length,
        activeCount: registeredRecords.filter((r) => r.status === 'active').length,
        deactivatedCount: registeredRecords.filter((r) => r.status === 'deactivated').length,
        guestCount: guestRecords.length,
        totalCustomers: records.length,
        totalRevenue: records.reduce((sum, r) => sum + r.totalSpent, 0),
        repeatBuyers: records.filter((r) => r.orderCount >= 2).length,
      };

      const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
      const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim().toLowerCase() : 'all';
      const dateFrom = typeof req.query.dateFrom === 'string' ? req.query.dateFrom.trim() : '';
      const dateTo = typeof req.query.dateTo === 'string' ? req.query.dateTo.trim() : '';
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy.trim() : 'newest';

      const fromMs = dateFrom ? new Date(`${dateFrom}T00:00:00.000Z`).getTime() : NaN;
      const toMs = dateTo ? new Date(`${dateTo}T23:59:59.999Z`).getTime() : NaN;

      const filtered = records.filter((rec) => {
        if (statusFilter === 'active' && rec.status !== 'active') return false;
        if (statusFilter === 'deactivated' && rec.status !== 'deactivated') return false;
        if (statusFilter === 'registered' && !rec.isRegistered) return false;
        if (statusFilter === 'guest' && rec.isRegistered) return false;

        if (!Number.isNaN(fromMs)) {
          const createdMs = new Date(rec.createdAt).getTime();
          if (Number.isNaN(createdMs) || createdMs < fromMs) return false;
        }
        if (!Number.isNaN(toMs)) {
          const createdMs = new Date(rec.createdAt).getTime();
          if (Number.isNaN(createdMs) || createdMs > toMs) return false;
        }

        if (search) {
          const haystack = [
            rec.displayName,
            rec.email,
            rec.phone,
            rec.address,
            rec.district,
            rec.uid || '',
          ]
            .join(' ')
            .toLowerCase();
          if (!haystack.includes(search)) return false;
        }
        return true;
      });

      filtered.sort((a, b) => {
        if (sortBy === 'orders') return b.orderCount - a.orderCount || b.totalSpent - a.totalSpent;
        if (sortBy === 'spent') return b.totalSpent - a.totalSpent || b.orderCount - a.orderCount;
        if (sortBy === 'name') return a.displayName.localeCompare(b.displayName);
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });

      const limit = Math.min(100, Math.max(1, Number.parseInt(String(req.query.limit || '10'), 10) || 10));
      const totalItems = filtered.length;
      const totalPages = Math.max(1, Math.ceil(totalItems / limit));
      const rawPage = Number.parseInt(String(req.query.page || '1'), 10) || 1;
      const page = Math.min(totalPages, Math.max(1, rawPage));
      const start = (page - 1) * limit;

      res.json({
        customers: filtered.slice(start, start + limit),
        stats,
        pagination: {
          page,
          limit,
          totalItems,
          totalPages,
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load customers' });
    }
  });

  app.get('/api/admin/customers/:id', requireAdmin, async (req, res) => {
    try {
      const targetId = String(req.params.id || '').trim();
      const profilesMap = await getMergedCustomerProfilesMap();
      const { records, ordersByCustomerId } = buildAdminCustomerDirectory(profilesMap, db.orders);
      const customer = records.find((r) => r.id === targetId || r.uid === targetId);
      if (!customer) {
        res.status(404).json({ error: 'Customer not found' });
        return;
      }

      const orders = ordersByCustomerId.get(customer.id) || [];
      const orderDeliveryAddresses: CustomerSavedAddress[] = [];
      const seenAddr = new Set(
        customer.addresses.map((a) => `${a.address.trim().toLowerCase()}|${a.phone.trim()}`)
      );
      for (const ord of orders) {
        const key = `${ord.deliveryAddress.trim().toLowerCase()}|${ord.customerPhone.trim()}`;
        if (!ord.deliveryAddress.trim() || seenAddr.has(key)) continue;
        seenAddr.add(key);
        orderDeliveryAddresses.push({
          id: `hist-${ord.id}`,
          label: `Order #${ord.orderNumber}`,
          recipientName: ord.customerName,
          phone: ord.customerPhone,
          district: '',
          address: ord.deliveryAddress,
          deliveryArea: ord.deliveryArea,
          isDefault: false,
        });
      }

      const combinedAddresses =
        customer.isRegistered
          ? [...customer.addresses, ...orderDeliveryAddresses]
          : customer.addresses;

      const enrichedCustomer: AdminCustomerRecord = {
        ...customer,
        addresses: combinedAddresses,
        recentActivity: buildCustomerActivityTimeline(customer, orders),
      };

      res.json({ customer: enrichedCustomer, orders });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load customer details' });
    }
  });

  app.patch('/api/admin/customers/:id/status', requireAdmin, async (req, res) => {
    try {
      const targetId = String(req.params.id || '').trim();
      const nextStatus: CustomerAccountStatus | null =
        req.body?.status === 'active' || req.body?.status === 'deactivated' ? req.body.status : null;

      if (!nextStatus) {
        res.status(400).json({ error: 'Status must be "active" or "deactivated".' });
        return;
      }

      if (targetId.startsWith('guest-')) {
        res.status(400).json({ error: 'Only registered customer accounts can be activated or deactivated.' });
        return;
      }

      const profiles = await getMergedCustomerProfilesMap();
      let existing = profiles[targetId];
      if (!existing) {
        const linkedOrders = db.orders.filter((o) => o.firebaseUid === targetId);
        if (linkedOrders.length === 0) {
          res.status(404).json({ error: 'Registered customer account not found.' });
          return;
        }
        const latest = linkedOrders[0];
        existing = await ensureCustomerProfileRecord(targetId, undefined, {
          displayName: latest.customerName,
          phone: latest.customerPhone,
          email: latest.customerEmail,
          address: latest.deliveryAddress,
          deliveryArea: latest.deliveryArea,
        });
      }

      const now = new Date().toISOString();
      const adminNote =
        typeof req.body?.adminNote === 'string'
          ? req.body.adminNote.trim().slice(0, 300)
          : existing.adminNote;

      const updatedProfile = normalizeCustomerProfileRecord({
        ...existing,
        status: nextStatus,
        deactivatedAt: nextStatus === 'deactivated' ? now : undefined,
        adminNote,
        updatedAt: now,
      });

      profiles[targetId] = updatedProfile;
      saveCustomerProfiles(profiles);
      if (isSqlConfigured()) {
        await updateCustomerStatusInSql(targetId, nextStatus, adminNote).catch(() => {});
      }

      const { records } = buildAdminCustomerDirectory(profiles, db.orders);
      const updatedRecord = records.find((r) => r.id === targetId);
      res.json({ customer: updatedRecord || updatedProfile });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update customer status' });
    }
  });

  async function injectStorefrontBootstrapHtml(html: string): Promise<string> {
    try {
      await ensureStoreLoaded();
      await ensureFreshStoreForPublicRead();
      const bootstrap = buildPublicStorefrontBootstrap();
      const serialized = JSON.stringify(bootstrap)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
      if (serialized.length <= 4_500_000 && html.includes('</head>')) {
        return html.replace(
          '</head>',
          `<script>window.__CLASSY_STORE_BOOTSTRAP__=${serialized};</script>\n  </head>`
        );
      }
    } catch {
      // Fallback safely to normal client fetch
    }
    return html;
  }

  function isStorefrontHtmlNavigation(req: express.Request): boolean {
    if (req.method !== 'GET') return false;
    const accept = typeof req.headers.accept === 'string' ? req.headers.accept : '';
    if (!accept.includes('text/html')) return false;
    const reqPath = req.path || '/';
    if (
      reqPath === '/admin' ||
      reqPath.startsWith('/admin/') ||
      reqPath.startsWith('/api/') ||
      reqPath.startsWith('/@') ||
      reqPath.startsWith('/src/') ||
      reqPath.startsWith('/node_modules/') ||
      reqPath.startsWith('/assets/') ||
      reqPath.startsWith('/media/')
    ) {
      return false;
    }
    return !/\.[a-z0-9]{1,8}$/i.test(reqPath);
  }

  // Vite Dev Middleware or Static Production Build
  const distDir = path.resolve(process.cwd(), 'dist');
  const isProd =
    process.env.NODE_ENV === 'production' ||
    (process.env.NODE_ENV !== 'development' &&
      Boolean(process.env.K_SERVICE) &&
      fs.existsSync(path.join(distDir, 'index.html')));
  const serveStaticDist = () => {
    const distIndexPath = path.join(distDir, 'index.html');
    app.use(express.static(distDir, { index: false }));
    app.get('*', async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (req.path === '/admin' || req.path.startsWith('/admin/')) {
        res.sendFile(distIndexPath);
        return;
      }
      try {
        const rawHtml = fs.readFileSync(distIndexPath, 'utf-8');
        const hydratedHtml = await injectStorefrontBootstrapHtml(rawHtml);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.send(hydratedHtml);
      } catch {
        res.sendFile(distIndexPath);
      }
    });
  };

  if (!isProd) {
    try {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(async (req, res, next) => {
        if (!isStorefrontHtmlNavigation(req)) {
          next();
          return;
        }
        try {
          const templatePath = path.resolve(process.cwd(), 'index.html');
          const rawTemplate = fs.readFileSync(templatePath, 'utf-8');
          const transformed = await vite.transformIndexHtml(req.originalUrl, rawTemplate);
          const hydratedHtml = await injectStorefrontBootstrapHtml(transformed);
          res.status(200);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(hydratedHtml);
        } catch (err) {
          vite.ssrFixStacktrace(err as Error);
          next(err);
        }
      });
      app.use(vite.middlewares);
    } catch (err) {
      if (fs.existsSync(path.join(distDir, 'index.html'))) {
        serveStaticDist();
      } else {
        throw err;
      }
    }
  } else {
    serveStaticDist();
  }

  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Classy Cases server listening on http://localhost:${PORT}`);
    void ensureStoreLoaded().catch(() => {});
  });
}

startServer().catch((err) => {
  console.error('Server startup failed:', err);
  process.exit(1);
});
