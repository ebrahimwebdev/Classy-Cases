import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import type {
  FooterConfigSettings,
  HeaderConfigSettings,
  MarketingConfigSettings,
  StorefrontPageConfig,
  StoreSettings,
} from '../types';
import { compressDataUrlToLimit, normalizeImageUrlForFirestore } from '../utils/imageCompress';
import { mergeFooterConfig, mergeHeaderConfig } from '../utils/headerFooterDefaults';
import { mergeHomeCustomization } from '../utils/homeCustomizationDefaults';

const STORE_SETTINGS_COLLECTION = 'storeSettings';
const PUBLIC_DOC_ID = 'public';
const PRIVATE_DOC_ID = 'private';
const SETTINGS_CACHE_KEY = 'classy_cases_admin_settings_cache_v1';
const SETTINGS_PENDING_SYNC_KEY = 'classy_cases_settings_pending_sync_v1';

export interface PublicStoreSettingsPayload {
  storeName: string;
  tagline: string;
  logoUrl?: string;
  faviconUrl?: string;
  orderPrefix: string;
  takePreOrders: boolean;
  phone: string;
  email: string;
  address: string;
  openingHours: string;
  shippingInsideDhaka: number;
  shippingOutsideDhaka: number;
  freeShippingThreshold: number;
  seoTitle?: string;
  seoDescription?: string;
  reviewsEnabled?: boolean;
  homeReviewsOnlyFiveStar?: boolean;
  homeCustomization?: StorefrontPageConfig['homeCustomization'];
  shopPageColumns?: 2 | 3 | 4 | 5;
  storefrontConfig?: StorefrontPageConfig;
  headerConfig?: HeaderConfigSettings;
  footerConfig?: FooterConfigSettings;
  marketingSettings?: MarketingConfigSettings;
  paymentGateways: {
    bkash: { enabled: boolean; mode: string; logoUrl?: string };
    nagad: { enabled: boolean; mode: string; logoUrl?: string };
    card: { enabled: boolean; provider: string; mode: string; logoUrl?: string };
    cod: { enabled: boolean; logoUrl?: string };
  };
  updatedAtMs?: number;
}

function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export function loadCachedAdminSettings(): StoreSettings | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SETTINGS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoreSettings;
    return parsed && typeof parsed === 'object' && typeof parsed.storeName === 'string'
      ? parsed
      : null;
  } catch {
    return null;
  }
}

export function saveCachedAdminSettings(settings: StoreSettings): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SETTINGS_CACHE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}

export function hasPendingSettingsSync(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SETTINGS_PENDING_SYNC_KEY) === '1';
  } catch {
    return false;
  }
}

export function setPendingSettingsSync(pending: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (pending) {
      window.localStorage.setItem(SETTINGS_PENDING_SYNC_KEY, '1');
    } else {
      window.localStorage.removeItem(SETTINGS_PENDING_SYNC_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function areSettingsAtFactoryDefault(s: StoreSettings | null | undefined): boolean {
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

function normalizeAssetUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return normalizeImageUrlForFirestore(raw);
}

async function prepareAssetUrlForCloud(raw: unknown, maxChars: number, maxDimension: number, preferPng = false): Promise<string> {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  const trimmed = raw.trim();
  if (trimmed.startsWith('data:image/')) {
    return compressDataUrlToLimit(trimmed, { maxChars, maxDimension, preferPng });
  }
  return normalizeImageUrlForFirestore(trimmed).slice(0, 1000);
}

export function parsePublicDocToSettings(
  data: Record<string, unknown>
): PublicStoreSettingsPayload {
  const storeName =
    typeof data.storeName === 'string' && data.storeName.trim()
      ? data.storeName.trim()
      : 'Classy Cases';
  const tagline = typeof data.tagline === 'string' ? data.tagline : '';
  const phone = typeof data.phone === 'string' ? data.phone : '';
  const email = typeof data.email === 'string' ? data.email : '';
  const address = typeof data.address === 'string' ? data.address : '';
  const openingHours = typeof data.openingHours === 'string' ? data.openingHours : '';
  const shippingInsideDhaka =
    typeof data.shippingInsideDhaka === 'number' && Number.isFinite(data.shippingInsideDhaka)
      ? Math.max(0, data.shippingInsideDhaka)
      : 60;
  const shippingOutsideDhaka =
    typeof data.shippingOutsideDhaka === 'number' && Number.isFinite(data.shippingOutsideDhaka)
      ? Math.max(0, data.shippingOutsideDhaka)
      : 120;
  const freeShippingThreshold =
    typeof data.freeShippingThreshold === 'number' && Number.isFinite(data.freeShippingThreshold)
      ? Math.max(0, data.freeShippingThreshold)
      : 1500;

  const scRaw =
    data.storefrontConfig && typeof data.storefrontConfig === 'object'
      ? (data.storefrontConfig as Partial<StorefrontPageConfig>)
      : {};
  const shopCols = [2, 3, 4, 5].includes(Number(scRaw.shopPageColumns))
    ? (Number(scRaw.shopPageColumns) as 2 | 3 | 4 | 5)
    : 5;

  const storefrontConfig: StorefrontPageConfig = {
    shopPageColumns: shopCols,
    showOutOfStock: scRaw.showOutOfStock !== false,
    showStockBadgeOnProduct: scRaw.showStockBadgeOnProduct !== false,
    showRelatedProducts: scRaw.showRelatedProducts !== false,
    checkoutRequireEmail: Boolean(scRaw.checkoutRequireEmail),
    checkoutNoteEnabled: scRaw.checkoutNoteEnabled !== false,
    thankYouHeadline:
      typeof scRaw.thankYouHeadline === 'string' && scRaw.thankYouHeadline.trim()
        ? scRaw.thankYouHeadline
        : 'Thank you for your order!',
    thankYouMessage: typeof scRaw.thankYouMessage === 'string' ? scRaw.thankYouMessage : '',
    reviewsEnabled: scRaw.reviewsEnabled !== false,
    reviewsAutoApprove: scRaw.reviewsAutoApprove !== false,
    homeReviewsOnlyFiveStar: scRaw.homeReviewsOnlyFiveStar !== false,
    homeCustomization: mergeHomeCustomization(scRaw.homeCustomization),
    sizeGuideTitle:
      typeof scRaw.sizeGuideTitle === 'string' && scRaw.sizeGuideTitle.trim()
        ? scRaw.sizeGuideTitle
        : 'Phone Model & Case Fit Guide',
    sizeGuideNotes: typeof scRaw.sizeGuideNotes === 'string' ? scRaw.sizeGuideNotes : '',
    offerPageTitle:
      typeof scRaw.offerPageTitle === 'string' && scRaw.offerPageTitle.trim()
        ? scRaw.offerPageTitle
        : 'Flash Deals & Combo Offers',
    offerPageBannerText:
      typeof scRaw.offerPageBannerText === 'string' ? scRaw.offerPageBannerText : '',
    popupOfferEnabled: Boolean(scRaw.popupOfferEnabled),
    popupOfferHeadline:
      typeof scRaw.popupOfferHeadline === 'string' ? scRaw.popupOfferHeadline : '',
    popupOfferCode: typeof scRaw.popupOfferCode === 'string' ? scRaw.popupOfferCode : '',
  };

  const pgRaw =
    data.paymentGatewaysPublic && typeof data.paymentGatewaysPublic === 'object'
      ? (data.paymentGatewaysPublic as Record<string, Record<string, unknown>>)
      : {};

  const headerConfig = mergeHeaderConfig(
    data.headerConfig && typeof data.headerConfig === 'object'
      ? (data.headerConfig as Partial<HeaderConfigSettings>)
      : undefined
  );
  const footerConfig = mergeFooterConfig(
    data.footerConfig && typeof data.footerConfig === 'object'
      ? (data.footerConfig as Partial<FooterConfigSettings>)
      : undefined,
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
  );

  const msRaw =
    data.marketingSettings && typeof data.marketingSettings === 'object'
      ? (data.marketingSettings as Partial<MarketingConfigSettings>)
      : {};

  const rawTs = data.updatedAt as { toMillis?: () => number; seconds?: number } | undefined;
  const serverTsMs =
    typeof rawTs?.toMillis === 'function'
      ? rawTs.toMillis()
      : typeof rawTs?.seconds === 'number'
        ? rawTs.seconds * 1000
        : 0;
  const updatedAtMs =
    typeof data.updatedAtMs === 'number' && Number.isFinite(data.updatedAtMs)
      ? Math.max(data.updatedAtMs, serverTsMs)
      : serverTsMs || undefined;

  return {
    storeName,
    tagline,
    logoUrl: normalizeAssetUrl(data.logoUrl),
    faviconUrl: normalizeAssetUrl(data.faviconUrl),
    orderPrefix: typeof data.orderPrefix === 'string' ? data.orderPrefix : '',
    takePreOrders: data.takePreOrders !== false,
    phone,
    email,
    address,
    openingHours,
    shippingInsideDhaka,
    shippingOutsideDhaka,
    freeShippingThreshold,
    seoTitle: typeof data.seoTitle === 'string' ? data.seoTitle : '',
    seoDescription: typeof data.seoDescription === 'string' ? data.seoDescription : '',
    reviewsEnabled: storefrontConfig.reviewsEnabled,
    homeReviewsOnlyFiveStar: storefrontConfig.homeReviewsOnlyFiveStar,
    homeCustomization: storefrontConfig.homeCustomization,
    shopPageColumns: storefrontConfig.shopPageColumns,
    storefrontConfig,
    headerConfig,
    footerConfig,
    marketingSettings: {
      metaPixelId: typeof msRaw.metaPixelId === 'string' ? msRaw.metaPixelId : '',
      gtmId: typeof msRaw.gtmId === 'string' ? msRaw.gtmId : '',
      tiktokPixelId: typeof msRaw.tiktokPixelId === 'string' ? msRaw.tiktokPixelId : '',
    },
    paymentGateways: {
      bkash: {
        enabled: pgRaw.bkash?.enabled !== false,
        mode: pgRaw.bkash?.mode === 'live' ? 'live' : 'sandbox',
        logoUrl: normalizeAssetUrl(pgRaw.bkash?.logoUrl),
      },
      nagad: {
        enabled: pgRaw.nagad?.enabled !== false,
        mode: pgRaw.nagad?.mode === 'live' ? 'live' : 'sandbox',
        logoUrl: normalizeAssetUrl(pgRaw.nagad?.logoUrl),
      },
      card: {
        enabled: pgRaw.card?.enabled !== false,
        provider:
          typeof pgRaw.card?.provider === 'string' && pgRaw.card.provider
            ? pgRaw.card.provider
            : 'SSLCommerz',
        mode: pgRaw.card?.mode === 'live' ? 'live' : 'sandbox',
        logoUrl: normalizeAssetUrl(pgRaw.card?.logoUrl),
      },
      cod: {
        enabled: pgRaw.cod?.enabled !== false,
        logoUrl: normalizeAssetUrl(pgRaw.cod?.logoUrl),
      },
    },
    updatedAtMs,
  };
}

export async function fetchPublicStoreSettingsFromFirestore(): Promise<PublicStoreSettingsPayload | null> {
  const path = `${STORE_SETTINGS_COLLECTION}/${PUBLIC_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, STORE_SETTINGS_COLLECTION, PUBLIC_DOC_ID));
    if (!snap.exists()) return null;
    return parsePublicDocToSettings(snap.data() as Record<string, unknown>);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function mergeCloudDocsIntoStoreSettings(
  base: StoreSettings,
  publicDoc: PublicStoreSettingsPayload | null,
  privateData: Record<string, unknown> | null
): StoreSettings {
  const merged: StoreSettings = {
    ...base,
    ...(publicDoc
      ? {
          storeName: publicDoc.storeName,
          tagline: publicDoc.tagline,
          logoUrl: publicDoc.logoUrl ?? base.logoUrl,
          faviconUrl: publicDoc.faviconUrl ?? base.faviconUrl,
          orderPrefix: publicDoc.orderPrefix,
          takePreOrders: publicDoc.takePreOrders,
          phone: publicDoc.phone,
          email: publicDoc.email,
          address: publicDoc.address,
          openingHours: publicDoc.openingHours,
          shippingInsideDhaka: publicDoc.shippingInsideDhaka,
          shippingOutsideDhaka: publicDoc.shippingOutsideDhaka,
          freeShippingThreshold: publicDoc.freeShippingThreshold,
          seoTitle: publicDoc.seoTitle ?? base.seoTitle,
          seoDescription: publicDoc.seoDescription ?? base.seoDescription,
          storefrontConfig: publicDoc.storefrontConfig ?? base.storefrontConfig,
          headerConfig: publicDoc.headerConfig ?? base.headerConfig,
          footerConfig: publicDoc.footerConfig ?? base.footerConfig,
          marketingSettings: publicDoc.marketingSettings ?? base.marketingSettings,
          paymentGateways: {
            bkash: {
              ...base.paymentGateways.bkash,
              enabled: publicDoc.paymentGateways.bkash.enabled,
              mode: publicDoc.paymentGateways.bkash.mode === 'live' ? 'live' : 'sandbox',
              logoUrl: publicDoc.paymentGateways.bkash.logoUrl || '',
            },
            nagad: {
              ...base.paymentGateways.nagad,
              enabled: publicDoc.paymentGateways.nagad.enabled,
              mode: publicDoc.paymentGateways.nagad.mode === 'live' ? 'live' : 'sandbox',
              logoUrl: publicDoc.paymentGateways.nagad.logoUrl || '',
            },
            card: {
              ...base.paymentGateways.card,
              enabled: publicDoc.paymentGateways.card.enabled,
              provider: publicDoc.paymentGateways.card.provider,
              mode: publicDoc.paymentGateways.card.mode === 'live' ? 'live' : 'sandbox',
              logoUrl: publicDoc.paymentGateways.card.logoUrl || '',
            },
            cod: {
              ...base.paymentGateways.cod,
              enabled: publicDoc.paymentGateways.cod.enabled,
              logoUrl: publicDoc.paymentGateways.cod.logoUrl || '',
            },
          },
          updatedAtMs: publicDoc.updatedAtMs ?? base.updatedAtMs,
        }
      : {}),
  };

  if (privateData) {
    if (typeof privateData.nextOrderNumber === 'number' && Number.isFinite(privateData.nextOrderNumber)) {
      merged.nextOrderNumber = Math.max(1, Math.round(privateData.nextOrderNumber));
    }
    if (typeof privateData.autoMovePending === 'boolean') {
      merged.autoMovePending = privateData.autoMovePending;
    }
    if (privateData.costingMethod === 'FIFO' || privateData.costingMethod === 'Weighted Average') {
      merged.costingMethod = privateData.costingMethod;
    }
    if (typeof privateData.bkashMerchantNumber === 'string') {
      merged.paymentGateways.bkash.merchantNumber = privateData.bkashMerchantNumber;
    }
    if (typeof privateData.nagadMerchantNumber === 'string') {
      merged.paymentGateways.nagad.merchantNumber = privateData.nagadMerchantNumber;
    }
    if (typeof privateData.cardStoreId === 'string') {
      merged.paymentGateways.card.storeId = privateData.cardStoreId;
    }
    if (privateData.orderSettings && typeof privateData.orderSettings === 'object') {
      merged.orderSettings = privateData.orderSettings as StoreSettings['orderSettings'];
    }
    if (privateData.deliverySettings && typeof privateData.deliverySettings === 'object') {
      merged.deliverySettings = privateData.deliverySettings as StoreSettings['deliverySettings'];
    }
    if (privateData.systemSettings && typeof privateData.systemSettings === 'object') {
      merged.systemSettings = privateData.systemSettings as StoreSettings['systemSettings'];
    }
    if (typeof privateData.updatedAtMs === 'number' && Number.isFinite(privateData.updatedAtMs)) {
      merged.updatedAtMs = Math.max(merged.updatedAtMs || 0, privateData.updatedAtMs);
    }
  }

  return merged;
}

export async function fetchAdminStoreSettingsFromFirestore(): Promise<{
  publicSettings: PublicStoreSettingsPayload | null;
  privateData: Record<string, unknown> | null;
  updatedAtMs: number;
}> {
  const [publicResult, privateResult] = await Promise.allSettled([
    fetchPublicStoreSettingsFromFirestore(),
    (async () => {
      const path = `${STORE_SETTINGS_COLLECTION}/${PRIVATE_DOC_ID}`;
      try {
        const snap = await getDoc(doc(db, STORE_SETTINGS_COLLECTION, PRIVATE_DOC_ID));
        return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, path);
      }
    })(),
  ]);

  if (publicResult.status === 'rejected') {
    throw publicResult.reason;
  }

  const publicSettings = publicResult.value;
  const privateData = privateResult.status === 'fulfilled' ? privateResult.value : null;
  const privateTs =
    privateData && typeof privateData.updatedAtMs === 'number' ? privateData.updatedAtMs : 0;
  const updatedAtMs = Math.max(publicSettings?.updatedAtMs || 0, privateTs);

  return { publicSettings, privateData, updatedAtMs };
}

export async function saveStoreSettingsToFirestore(
  settings: StoreSettings
): Promise<StoreSettings> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Please connect your Google admin account before syncing settings to Firestore.');
  }

  const nowMs =
    typeof settings.updatedAtMs === 'number' && settings.updatedAtMs > 0
      ? settings.updatedAtMs
      : Date.now();

  const [logoUrl, faviconUrl, bkashLogo, nagadLogo, cardLogo, codLogo, footerLogoUrl] =
    await Promise.all([
      prepareAssetUrlForCloud(settings.logoUrl, 180000, 640, true),
      prepareAssetUrlForCloud(settings.faviconUrl, 120000, 256, true),
      prepareAssetUrlForCloud(settings.paymentGateways.bkash.logoUrl, 100000, 256, true),
      prepareAssetUrlForCloud(settings.paymentGateways.nagad.logoUrl, 100000, 256, true),
      prepareAssetUrlForCloud(settings.paymentGateways.card.logoUrl, 100000, 256, true),
      prepareAssetUrlForCloud(settings.paymentGateways.cod.logoUrl, 100000, 256, true),
      prepareAssetUrlForCloud(settings.footerConfig?.footerLogoUrl, 160000, 640, true),
    ]);

  const rawHomeCustom = mergeHomeCustomization(settings.storefrontConfig?.homeCustomization);
  const compactedSections = await Promise.all(
    rawHomeCustom.sections.map(async (section) => ({
      ...section,
      promoImageUrl: section.promoImageUrl
        ? await prepareAssetUrlForCloud(section.promoImageUrl, 140000, 900, false)
        : '',
    }))
  );

  const mergedHeader = mergeHeaderConfig(settings.headerConfig);
  const mergedFooter = mergeFooterConfig(
    {
      ...settings.footerConfig,
      footerLogoUrl,
    },
    {
      storeName: settings.storeName,
      tagline: settings.tagline,
      phone: settings.phone,
      email: settings.email,
      address: settings.address,
      openingHours: settings.openingHours,
      shippingInsideDhaka: settings.shippingInsideDhaka,
      shippingOutsideDhaka: settings.shippingOutsideDhaka,
      freeShippingThreshold: settings.freeShippingThreshold,
    }
  );

  const storefrontConfigPayload: StorefrontPageConfig = {
    shopPageColumns: ([2, 3, 4, 5].includes(Number(settings.storefrontConfig?.shopPageColumns))
      ? Number(settings.storefrontConfig?.shopPageColumns)
      : 5) as 2 | 3 | 4 | 5,
    showOutOfStock: settings.storefrontConfig?.showOutOfStock !== false,
    showStockBadgeOnProduct: settings.storefrontConfig?.showStockBadgeOnProduct !== false,
    showRelatedProducts: settings.storefrontConfig?.showRelatedProducts !== false,
    checkoutRequireEmail: Boolean(settings.storefrontConfig?.checkoutRequireEmail),
    checkoutNoteEnabled: settings.storefrontConfig?.checkoutNoteEnabled !== false,
    thankYouHeadline:
      settings.storefrontConfig?.thankYouHeadline || 'Thank you for your order!',
    thankYouMessage: settings.storefrontConfig?.thankYouMessage || '',
    reviewsEnabled: settings.storefrontConfig?.reviewsEnabled !== false,
    reviewsAutoApprove: settings.storefrontConfig?.reviewsAutoApprove !== false,
    homeReviewsOnlyFiveStar: settings.storefrontConfig?.homeReviewsOnlyFiveStar !== false,
    homeCustomization: {
      ...rawHomeCustom,
      sections: compactedSections,
    },
    sizeGuideTitle: settings.storefrontConfig?.sizeGuideTitle || 'Phone Model & Case Fit Guide',
    sizeGuideNotes: settings.storefrontConfig?.sizeGuideNotes || '',
    offerPageTitle: settings.storefrontConfig?.offerPageTitle || 'Flash Deals & Combo Offers',
    offerPageBannerText: settings.storefrontConfig?.offerPageBannerText || '',
    popupOfferEnabled: Boolean(settings.storefrontConfig?.popupOfferEnabled),
    popupOfferHeadline: settings.storefrontConfig?.popupOfferHeadline || '',
    popupOfferCode: settings.storefrontConfig?.popupOfferCode || '',
  };

  const publicPayload = stripUndefinedDeep({
    storeName: (settings.storeName.trim() || 'Classy Cases').slice(0, 120),
    tagline: (settings.tagline || '').trim().slice(0, 320),
    logoUrl,
    faviconUrl,
    orderPrefix: (settings.orderPrefix || '').trim().slice(0, 20),
    takePreOrders: settings.takePreOrders !== false,
    phone: (settings.phone || '').trim().slice(0, 40),
    email: (settings.email || '').trim().slice(0, 254),
    address: (settings.address || '').trim().slice(0, 320),
    openingHours: (settings.openingHours || '').trim().slice(0, 160),
    shippingInsideDhaka: Math.max(0, Number(settings.shippingInsideDhaka) || 0),
    shippingOutsideDhaka: Math.max(0, Number(settings.shippingOutsideDhaka) || 0),
    freeShippingThreshold: Math.max(0, Number(settings.freeShippingThreshold) || 0),
    seoTitle: (settings.seoTitle || '').trim().slice(0, 200),
    seoDescription: (settings.seoDescription || '').trim().slice(0, 500),
    paymentGatewaysPublic: {
      bkash: {
        enabled: settings.paymentGateways.bkash.enabled !== false,
        mode: settings.paymentGateways.bkash.mode === 'live' ? 'live' : 'sandbox',
        logoUrl: bkashLogo,
      },
      nagad: {
        enabled: settings.paymentGateways.nagad.enabled !== false,
        mode: settings.paymentGateways.nagad.mode === 'live' ? 'live' : 'sandbox',
        logoUrl: nagadLogo,
      },
      card: {
        enabled: settings.paymentGateways.card.enabled !== false,
        provider: (settings.paymentGateways.card.provider || 'SSLCommerz').slice(0, 80),
        mode: settings.paymentGateways.card.mode === 'live' ? 'live' : 'sandbox',
        logoUrl: cardLogo,
      },
      cod: {
        enabled: settings.paymentGateways.cod.enabled !== false,
        logoUrl: codLogo,
      },
    },
    storefrontConfig: storefrontConfigPayload,
    headerConfig: mergedHeader,
    footerConfig: mergedFooter,
    marketingSettings: {
      metaPixelId: (settings.marketingSettings?.metaPixelId || '').trim().slice(0, 80),
      gtmId: (settings.marketingSettings?.gtmId || '').trim().slice(0, 80),
      tiktokPixelId: (settings.marketingSettings?.tiktokPixelId || '').trim().slice(0, 80),
    },
    updatedAtMs: nowMs,
    updatedAt: serverTimestamp(),
    updatedByUid: currentUser.uid,
  });

  const privatePayload = stripUndefinedDeep({
    nextOrderNumber: Math.max(1, Math.round(Number(settings.nextOrderNumber) || 1001)),
    autoMovePending: settings.autoMovePending !== false,
    costingMethod:
      settings.costingMethod === 'Weighted Average' ? 'Weighted Average' : 'FIFO',
    bkashMerchantNumber: (settings.paymentGateways.bkash.merchantNumber || '').trim().slice(0, 40),
    nagadMerchantNumber: (settings.paymentGateways.nagad.merchantNumber || '').trim().slice(0, 40),
    cardStoreId: (settings.paymentGateways.card.storeId || '').trim().slice(0, 120),
    orderSettings: settings.orderSettings || { sources: ['Web', 'POS'], quickNotes: [] },
    deliverySettings: settings.deliverySettings || {
      shippingClasses: [],
      courierProvider: 'None',
      courierApiKey: '',
      courierSecretKey: '',
      fraudCheckEnabled: true,
      fraudThresholdPercent: 30,
    },
    systemSettings: settings.systemSettings || {
      smtpFromName: settings.storeName,
      smtpReplyTo: settings.email,
      orderEmailNotifications: true,
      lowStockAlertEnabled: true,
      requireTwoFactorAdmin: false,
      invoiceHeaderNote: '',
      invoiceFooterNote: '',
      supportAccessEnabled: false,
    },
    updatedAtMs: nowMs,
    updatedAt: serverTimestamp(),
    updatedByUid: currentUser.uid,
  });

  const publicPath = `${STORE_SETTINGS_COLLECTION}/${PUBLIC_DOC_ID}`;
  const privatePath = `${STORE_SETTINGS_COLLECTION}/${PRIVATE_DOC_ID}`;

  try {
    await setDoc(doc(db, STORE_SETTINGS_COLLECTION, PUBLIC_DOC_ID), publicPayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, publicPath);
  }

  try {
    await setDoc(doc(db, STORE_SETTINGS_COLLECTION, PRIVATE_DOC_ID), privatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, privatePath);
  }

  const nextSettings: StoreSettings = {
    ...settings,
    logoUrl,
    faviconUrl,
    storefrontConfig: storefrontConfigPayload,
    headerConfig: mergedHeader,
    footerConfig: mergedFooter,
    paymentGateways: {
      ...settings.paymentGateways,
      bkash: { ...settings.paymentGateways.bkash, logoUrl: bkashLogo },
      nagad: { ...settings.paymentGateways.nagad, logoUrl: nagadLogo },
      card: { ...settings.paymentGateways.card, logoUrl: cardLogo },
      cod: { ...settings.paymentGateways.cod, logoUrl: codLogo },
    },
    updatedAtMs: nowMs,
  };

  saveCachedAdminSettings(nextSettings);
  setPendingSettingsSync(false);
  return nextSettings;
}
