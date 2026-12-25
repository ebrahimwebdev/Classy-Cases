import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  BarChart2,
  BarChart3,
  Barcode,
  Bell,
  Box,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Clock,
  Cloud,
  CloudUpload,
  Copy,
  CreditCard,
  DollarSign,
  Eye,
  Film,
  Filter,
  FolderOpen,
  HelpCircle,
  History,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  LogOut,
  Megaphone,
  Menu,
  Moon,
  Package,
  Plus,
  QrCode,
  Receipt,
  RefreshCw,
  ScanLine,
  Search,
  Settings,
  ShieldCheck,
  ShoppingBag,
  ShoppingCart,
  SlidersHorizontal,
  Star,
  Store,
  Sun,
  Tag,
  Trash2,
  TrendingUp,
  Truck,
  UserCheck,
  Users,
  Wallet,
  Wrench,
  X,
} from 'lucide-react';
import type {
  AdminCustomerRecord,
  Category,
  Coupon,
  DashboardAnalytics,
  Expense,
  FulfillmentStatus,
  Order,
  Product,
  ProductReview,
  StoreSettings,
  Subscriber,
} from '../types';
import {
  AdminAccountingReportsView,
  type AccountingReportSection,
} from './AdminAccountingReportsView';
import {
  AdminInventoryCatalogViews,
  type CategoryFormPayload,
  type InventoryCatalogSection,
} from './AdminInventoryCatalogViews';
import { AdminProductEditor, type ProductEditorPayload } from './AdminProductEditor';
import { AdminOrderDetailModal } from './AdminOrderDetailModal';
import { AdminProductsView } from './AdminProductsView';
import { AdminCustomersView } from './AdminCustomersView';
import { AdminCustomerOverviewSection } from './AdminCustomerOverviewSection';
import {
  AdminLiveActivityToastStack,
  AdminRecentActivityDrawer,
  AdminRecentActivityPanel,
} from './AdminRecentActivityPanel';
import { AdminSettings, type SettingsTab } from './AdminSettings';
import { formatFirebaseAuthError, useFirebaseAuth } from '../context/FirebaseAuthContext';
import { usePersistedProducts } from '../hooks/usePersistedProducts';
import { auth } from '../lib/firebase';
import {
  mergeActivityFeeds,
  subscribeAdminCustomerActivityFromFirestore,
  type AdminCustomerActivityEvent,
} from '../services/adminActivityService';
import {
  deleteCategoryFromFirestore,
  fetchAdminCategoriesFromFirestore,
  saveCategoryToFirestore,
  syncCategoriesToFirestore,
} from '../services/categoryFirestore';
import {
  deleteExpenseFromFirestore,
  deleteReviewFromFirestore,
  fetchAdminCouponsFromFirestore,
  fetchAdminExpensesFromFirestore,
  fetchAdminSubscribersFromFirestore,
  fetchPublicReviewsFromFirestore,
  saveCouponToFirestore,
  saveExpenseToFirestore,
  saveReviewToFirestore,
  syncCouponsBatchToFirestore,
  syncExpensesBatchToFirestore,
  syncReviewsBatchToFirestore,
  syncSubscribersBatchToFirestore,
} from '../services/catalogFirestore';
import {
  fetchAdminOrdersFromFirestore,
  syncCustomerOrdersBatchToFirestoreAsAdmin,
  syncOrderToFirestoreAsAdmin,
} from '../services/orderFirestore';
import {
  deleteProductFromFirestore,
  fetchAdminProductsFromFirestore,
  saveProductToFirestore,
  syncProductsToFirestore,
} from '../services/productFirestore';
import {
  areProductsAtFactoryDefault,
  hasLocalCatalogChanges,
  isUnresolvedImageRef,
  loadBestLocalCatalogSnapshot,
} from '../services/productStorage';
import {
  areCategoriesAtFactoryDefault,
  hasLocalCategoriesChanges,
  loadStoredCategories,
  saveStoredCategories,
} from '../services/settingsStorage';
import {
  areSettingsAtFactoryDefault,
  fetchAdminStoreSettingsFromFirestore,
  hasPendingSettingsSync,
  loadCachedAdminSettings,
  mergeCloudDocsIntoStoreSettings,
  saveCachedAdminSettings,
  saveStoreSettingsToFirestore,
  setPendingSettingsSync,
} from '../services/storeSettingsFirestore';
import { fetchWithTimeout, withTimeout } from '../utils/asyncTimeout';

type AdminSection =
  | 'Dashboard'
  | 'Inventory Dashboard'
  | 'Web Orders'
  | 'Orders'
  | 'Point of Sale'
  | 'Order Scan'
  | 'Purchases'
  | 'Customers'
  | 'Reviews'
  | 'Marketing'
  | 'Products'
  | 'Import Product'
  | 'Catalog Categories'
  | 'Brands'
  | 'Warranties'
  | 'Stock Levels'
  | 'Stock Tracker'
  | 'Stock Adjustment'
  | 'Barcodes'
  | 'Transactions'
  | 'Expenses'
  | 'Payroll'
  | 'Accounts'
  | 'Categories'
  | 'Courier payments'
  | 'Activity log'
  | 'Profit & Sales'
  | 'More Reports'
  | 'Settings';

interface AdminDashboardProps {
  adminToken: string | null;
  onAdminTokenChange: (token: string | null) => void;
  onBackToStore: () => void;
}

const PRESET_PRODUCT_IMAGES = [
  { label: 'Frosted MagSafe Rose Gold', url: '/src/assets/images/case_magsafe_frosted_gold_1795455910914.jpg' },
  { label: 'Frosted MagSafe Copper', url: '/src/assets/images/case_magsafe_frosted_copper_1795455911268.jpg' },
  { label: 'Pastel Silicone Electroplated', url: '/src/assets/images/case_pastel_electroplated_1795455911610.jpg' },
  { label: 'Carbon Lens Holder Kickstand', url: '/src/assets/images/case_carbon_lens_holder_1795455912129.jpg' },
  { label: 'Luxury Carbon PU Red Trim', url: '/src/assets/images/case_luxury_carbon_red_1795455912097.jpg' },
  { label: 'Crystal Clear MagSafe Armor', url: '/src/assets/images/case_crystal_clear_vivo_1795455912579.jpg' },
];

const VERIFIED_ADMIN_EMAILS = new Set([
  'classycases.bd@gmail.com',
  'ibrahimzadran.info@gmail.com',
  'mdebrahim.contact@gmail.com',
  'official.fashionlife@gmail.com',
]);

function isVerifiedAdminFirebaseUser(
  user: { email?: string | null; emailVerified?: boolean } | null | undefined,
  storeOwnerEmail?: string | null
): boolean {
  if (!user || user.emailVerified === false || !user.email) return false;
  const email = user.email.trim().toLowerCase();
  if (VERIFIED_ADMIN_EMAILS.has(email)) return true;
  const owner = (storeOwnerEmail || '').trim().toLowerCase();
  return Boolean(owner && email === owner);
}

function formatCloudSyncError(raw: string): string {
  const text = (raw || '').trim();
  if (!text) return 'Cloud sync failed.';
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text) as {
        error?: string;
        path?: string | null;
      };
      const path = typeof parsed.path === 'string' ? parsed.path : '';
      const area = path.startsWith('storeSettings')
        ? 'Store settings / logo'
        : path.startsWith('products')
          ? 'Products'
          : path.startsWith('categories')
            ? 'Categories'
            : path || 'Cloud data';
      const errMsg = typeof parsed.error === 'string' ? parsed.error : '';
      if (/missing or insufficient permissions|permission_denied|permission/i.test(errMsg)) {
        return `${area}: blocked by Firebase Firestore permissions. Please publish the latest Firestore security rules in Firebase Console and try again.`;
      }
      if (errMsg) return `${area}: ${errMsg}`;
    } catch {
      // fall through to raw message
    }
  }
  return text;
}

export function AdminDashboard({
  adminToken,
  onAdminTokenChange,
  onBackToStore,
}: AdminDashboardProps) {
  const setAdminToken = onAdminTokenChange;
  const {
    user: firebaseUser,
    loading: firebaseAuthLoading,
    signInWithGoogle,
    signOutUser,
  } = useFirebaseAuth();
  const [needsSetup, setNeedsSetup] = useState<boolean>(false);
  const [authLoading, setAuthLoading] = useState<boolean>(() => !adminToken);
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [authSubmitting, setAuthSubmitting] = useState(false);

  // Dashboard data
  const [activeSection, setActiveSection] = useState<AdminSection>('Dashboard');
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('General');
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('classycases_admin_dark') !== 'false';
    } catch {
      return true;
    }
  });

  function toggleDarkMode() {
    setDarkMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('classycases_admin_dark', next ? 'true' : 'false');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }
  const [analytics, setAnalytics] = useState<DashboardAnalytics | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const {
    products,
    persistProducts,
    syncWithServerCatalog,
  } = usePersistedProducts({ activeOnly: false });
  const [categories, setCategories] = useState<Category[]>(() => loadStoredCategories() || []);
  const [settings, setSettings] = useState<StoreSettings | null>(() => loadCachedAdminSettings());
  const [subscribers, setSubscribers] = useState<Subscriber[]>([]);
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [reviews, setReviews] = useState<ProductReview[]>([]);
  const [savingHomeReviews, setSavingHomeReviews] = useState(false);
  const [dataLoading, setDataLoading] = useState(false);
  const [overviewError, setOverviewError] = useState('');
  const [cloudSyncWarning, setCloudSyncWarning] = useState('');
  const [cloudSyncBusy, setCloudSyncBusy] = useState(false);

  // Interactive Dashboard filters
  const [hourlyMode, setHourlyMode] = useState<'Combined' | 'Today' | 'Yesterday'>('Combined');
  const [globalSearch, setGlobalSearch] = useState('');
  const [orderStatusFilter, setOrderStatusFilter] = useState<string>('all');

  // Product editor page state
  const [productEditorOpen, setProductEditorOpen] = useState(false);
  const [productSaving, setProductSaving] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [prefillProductCategories, setPrefillProductCategories] = useState<{
    mainCategory: string;
    alsoShowIn: string[];
  } | null>(null);
  const [catalogMenuOpen, setCatalogMenuOpen] = useState(true);
  const [stockToolsMenuOpen, setStockToolsMenuOpen] = useState(true);

  // Order scan & detail inspection modal
  const [scanQuery, setScanQuery] = useState('');
  const [scannedOrder, setScannedOrder] = useState<Order | null>(null);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);

  // Recent Customer Activity (live Firestore notifications + slide-over sidebar)
  const [activityDrawerOpen, setActivityDrawerOpen] = useState(false);
  const [firestoreActivityEvents, setFirestoreActivityEvents] = useState<
    AdminCustomerActivityEvent[]
  >([]);
  const [firestoreLiveOrders, setFirestoreLiveOrders] = useState<Order[]>([]);
  const [serverCustomers, setServerCustomers] = useState<AdminCustomerRecord[]>([]);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState('');
  const [activityLastSyncedAt, setActivityLastSyncedAt] = useState<string | null>(null);
  const [unreadActivityIds, setUnreadActivityIds] = useState<Set<string>>(() => new Set());
  const [liveActivityToasts, setLiveActivityToasts] = useState<AdminCustomerActivityEvent[]>([]);
  const toastTimeoutsRef = useRef<Map<string, number>>(new Map());

  // POS state
  const [posItems, setPosItems] = useState<{ productId: string; quantity: number }[]>([]);
  const [posCustomer, setPosCustomer] = useState('');
  const [posPhone, setPosPhone] = useState('');
  const [posMethod, setPosMethod] = useState<'cod' | 'bkash' | 'nagad' | 'card'>('cod');
  const [posMsg, setPosMsg] = useState('');

  // Coupon creation
  const [newCouponCode, setNewCouponCode] = useState('');
  const [newCouponPct, setNewCouponPct] = useState('10');

  const adminTokenRef = useRef<string | null>(adminToken);
  useEffect(() => {
    adminTokenRef.current = adminToken;
  }, [adminToken]);

  useEffect(() => {
    let active = true;
    async function checkAuth() {
      const tokenToUse = adminTokenRef.current;
      try {
        const res = await fetch('/api/admin/auth/status', {
          credentials: 'same-origin',
          headers: tokenToUse ? { Authorization: `Bearer ${tokenToUse}` } : undefined,
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!active) return;
        setNeedsSetup(Boolean(data.needsSetup));
        if (data.authenticated && typeof data.token === 'string') {
          setAdminToken(data.token);
        } else if (data.authenticated === false && tokenToUse) {
          setAdminToken(null);
        }
      } catch {
        // Ignore transient network errors so admin stays signed in
      } finally {
        if (active) setAuthLoading(false);
      }
    }

    void checkAuth();

    const intervalId = window.setInterval(() => {
      if (adminTokenRef.current) {
        void checkAuth();
      }
    }, 15 * 60 * 1000);

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible' && adminTokenRef.current) {
        void checkAuth();
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      active = false;
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  function syncStorefrontMetaCacheFromAdmin(nextSettings: StoreSettings, nextCategories: Category[]) {
    if (typeof window === 'undefined') return;
    try {
      const publicPayload = {
        storeName: nextSettings.storeName,
        tagline: nextSettings.tagline,
        logoUrl: nextSettings.logoUrl || '',
        faviconUrl: nextSettings.faviconUrl || '',
        orderPrefix: nextSettings.orderPrefix,
        takePreOrders: nextSettings.takePreOrders,
        phone: nextSettings.phone,
        email: nextSettings.email,
        address: nextSettings.address,
        openingHours: nextSettings.openingHours,
        shippingInsideDhaka: nextSettings.shippingInsideDhaka,
        shippingOutsideDhaka: nextSettings.shippingOutsideDhaka,
        freeShippingThreshold: nextSettings.freeShippingThreshold,
        seoTitle: nextSettings.seoTitle || '',
        seoDescription: nextSettings.seoDescription || '',
        reviewsEnabled: nextSettings.storefrontConfig?.reviewsEnabled !== false,
        homeReviewsOnlyFiveStar: nextSettings.storefrontConfig?.homeReviewsOnlyFiveStar !== false,
        homeCustomization: nextSettings.storefrontConfig?.homeCustomization,
        shopPageColumns: nextSettings.storefrontConfig?.shopPageColumns ?? 5,
        storefrontConfig: nextSettings.storefrontConfig,
        headerConfig: nextSettings.headerConfig,
        footerConfig: nextSettings.footerConfig,
        marketingSettings: nextSettings.marketingSettings,
        paymentGateways: {
          bkash: {
            enabled: nextSettings.paymentGateways.bkash.enabled,
            mode: nextSettings.paymentGateways.bkash.mode,
            logoUrl: nextSettings.paymentGateways.bkash.logoUrl || '',
          },
          nagad: {
            enabled: nextSettings.paymentGateways.nagad.enabled,
            mode: nextSettings.paymentGateways.nagad.mode,
            logoUrl: nextSettings.paymentGateways.nagad.logoUrl || '',
          },
          card: {
            enabled: nextSettings.paymentGateways.card.enabled,
            provider: nextSettings.paymentGateways.card.provider,
            mode: nextSettings.paymentGateways.card.mode,
            logoUrl: nextSettings.paymentGateways.card.logoUrl || '',
          },
          cod: {
            enabled: nextSettings.paymentGateways.cod.enabled,
            logoUrl: nextSettings.paymentGateways.cod.logoUrl || '',
          },
        },
        updatedAtMs: nextSettings.updatedAtMs,
      };
      const activeCategories = nextCategories.filter((c) => c.active !== false);
      try {
        window.localStorage.setItem(
          'classy_cases_storefront_meta_v1',
          JSON.stringify({
            settings: publicPayload,
            categories: activeCategories,
          })
        );
      } catch {
        const compactCategories = activeCategories.map((c) =>
          c.image && c.image.startsWith('data:') ? { ...c, image: '' } : c
        );
        const compactPayload = {
          ...publicPayload,
          logoUrl:
            typeof publicPayload.logoUrl === 'string' && publicPayload.logoUrl.startsWith('data:')
              ? ''
              : publicPayload.logoUrl,
          faviconUrl:
            typeof publicPayload.faviconUrl === 'string' &&
            publicPayload.faviconUrl.startsWith('data:')
              ? ''
              : publicPayload.faviconUrl,
        };
        window.localStorage.setItem(
          'classy_cases_storefront_meta_v1',
          JSON.stringify({
            settings: compactPayload,
            categories: compactCategories,
          })
        );
      }
    } catch {
      // ignore storage quota errors
    }
  }

  async function fetchOverview(token: string, options?: { markLocalChanges?: boolean }) {
    setDataLoading(true);
    setOverviewError('');
    try {
      const res = await fetchWithTimeout(
        '/api/admin/overview',
        {
          credentials: 'same-origin',
          headers: { Authorization: `Bearer ${token}` },
        },
        18000
      );
      if (res.status === 401) {
        setAdminToken(null);
        return;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        setOverviewError(
          (data && typeof data.error === 'string' && data.error) ||
            `Failed to load store data (HTTP ${res.status}).`
        );
        return;
      }
      setAnalytics(data.analytics);
      const serverOrders: Order[] = Array.isArray(data.orders) ? data.orders : [];
      setOrders(serverOrders);

      // 1) Resolve local (IndexedDB + localStorage) + server Products
      const serverProducts: Product[] = data.products || [];
      let effectiveProducts: Product[] = serverProducts;
      const localCatalogSnapshot = await loadBestLocalCatalogSnapshot();

      const maxServerTs = serverProducts.reduce(
        (max, p) => Math.max(max, typeof p.updatedAtMs === 'number' ? p.updatedAtMs : 0),
        0
      );
      const maxLocalSnapshotTs =
        localCatalogSnapshot?.products.reduce(
          (max, p) => Math.max(max, typeof p.updatedAtMs === 'number' ? p.updatedAtMs : 0),
          0
        ) || 0;

      const shouldRestoreLocalCatalogToServer = Boolean(
        localCatalogSnapshot &&
          localCatalogSnapshot.hasLocalChanges &&
          localCatalogSnapshot.products.length > 0 &&
          (!data.catalogModified || maxLocalSnapshotTs > maxServerTs)
      );

      if (shouldRestoreLocalCatalogToServer && localCatalogSnapshot) {
        const serverById = new Map(serverProducts.map((sp) => [sp.id, sp]));
        const hydratedStored = localCatalogSnapshot.products.map((p) => {
          if (!isUnresolvedImageRef(p.image)) return p;
          const match = serverById.get(p.id);
          return match && !isUnresolvedImageRef(match.image)
            ? {
                ...p,
                image: match.image,
                galleryImages:
                  p.galleryImages && p.galleryImages.length > 0
                    ? p.galleryImages
                    : match.galleryImages,
              }
            : p;
        });
        const syncRes = await fetchWithTimeout(
          '/api/admin/products/sync',
          {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ products: hydratedStored }),
          },
          15000
        ).catch(() => null);
        if (syncRes?.ok) {
          const syncData = await syncRes.json().catch(() => ({}));
          effectiveProducts = syncData.products || hydratedStored;
          persistProducts(effectiveProducts, true);
        } else {
          effectiveProducts = syncWithServerCatalog(serverProducts, Boolean(data.catalogModified));
        }
      } else if (
        options?.markLocalChanges &&
        (Boolean(data.catalogModified) || !areProductsAtFactoryDefault(serverProducts))
      ) {
        persistProducts(serverProducts, true);
      } else {
        effectiveProducts = syncWithServerCatalog(serverProducts, Boolean(data.catalogModified));
      }

      // 2) Resolve local + server Settings
      const serverSettings: StoreSettings | null = data.settings || null;
      const cachedSettings = loadCachedAdminSettings();
      let effectiveSettings: StoreSettings | null = serverSettings || cachedSettings;

      const serverIsDefault = areSettingsAtFactoryDefault(serverSettings);
      const cachedHasEdits = cachedSettings && !areSettingsAtFactoryDefault(cachedSettings);
      if (
        cachedSettings &&
        (hasPendingSettingsSync() ||
          (serverIsDefault && cachedHasEdits) ||
          ((cachedSettings.updatedAtMs || 0) > (serverSettings?.updatedAtMs || 0) &&
            (cachedSettings.updatedAtMs || 0) > 0))
      ) {
        const restoreRes = await fetchWithTimeout(
          '/api/admin/settings',
          {
            method: 'PUT',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(cachedSettings),
          },
          15000
        ).catch(() => null);
        if (restoreRes?.ok) {
          const restoreData = await restoreRes.json().catch(() => ({}));
          effectiveSettings = restoreData.settings || cachedSettings;
        } else {
          effectiveSettings = cachedSettings;
        }
      } else if (serverSettings && !serverIsDefault) {
        saveCachedAdminSettings(serverSettings);
      }

      const serverCategories: Category[] = Array.isArray(data.categories) ? data.categories : [];
      const storedCategories = loadStoredCategories();
      const serverCatsModified =
        Boolean(data.categoriesModified) || !areCategoriesAtFactoryDefault(serverCategories);
      let mergedCategories = serverCategories;

      if (
        !serverCatsModified &&
        hasLocalCategoriesChanges() &&
        storedCategories &&
        storedCategories.length > 0 &&
        !areCategoriesAtFactoryDefault(storedCategories)
      ) {
        const catSyncRes = await fetchWithTimeout(
          '/api/admin/categories/sync',
          {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ categories: storedCategories, replace: true }),
          },
          15000
        ).catch(() => null);
        if (catSyncRes?.ok) {
          const catSyncData = await catSyncRes.json().catch(() => ({}));
          mergedCategories = Array.isArray(catSyncData.categories)
            ? catSyncData.categories
            : storedCategories;
        } else {
          mergedCategories = storedCategories;
        }
      }
      saveStoredCategories(mergedCategories, {
        markLocalChanges:
          options?.markLocalChanges ||
          hasLocalCategoriesChanges() ||
          !areCategoriesAtFactoryDefault(mergedCategories),
      });

      // Apply server/cached state immediately so Settings & Store tabs never wait on Firebase
      setCategories(mergedCategories);
      if (effectiveSettings) {
        setSettings(effectiveSettings);
        syncStorefrontMetaCacheFromAdmin(effectiveSettings, mergedCategories);
      }
      let mergedOrders: Order[] = serverOrders;
      let mergedSubscribers: Subscriber[] = Array.isArray(data.subscribers) ? data.subscribers : [];
      let mergedCoupons: Coupon[] = Array.isArray(data.coupons) ? data.coupons : [];
      let mergedExpenses: Expense[] = Array.isArray(data.expenses) ? data.expenses : [];
      let mergedReviews: ProductReview[] = Array.isArray(data.reviews) ? data.reviews : [];

      setSubscribers(mergedSubscribers);
      setCoupons(mergedCoupons);
      setExpenses(mergedExpenses);
      setReviews(mergedReviews);

      // 3) Background Firestore mirror when a verified Admin Google account is active
      if (
        auth.currentUser &&
        isVerifiedAdminFirebaseUser(auth.currentUser, effectiveSettings?.email || settings?.email)
      ) {
        let analyticsNeedsRefresh = false;
        const cloudErrors: string[] = [];
        try {
          const [
            firestoreCategoriesRes,
            firestoreSettingsRes,
            firestoreProductsRes,
            firestoreOrdersRes,
            firestoreCouponsRes,
            firestoreExpensesRes,
            firestoreReviewsRes,
            firestoreSubscribersRes,
          ] = await withTimeout(
            Promise.allSettled([
              fetchAdminCategoriesFromFirestore(),
              fetchAdminStoreSettingsFromFirestore(),
              fetchAdminProductsFromFirestore(),
              fetchAdminOrdersFromFirestore(),
              fetchAdminCouponsFromFirestore(),
              fetchAdminExpensesFromFirestore(),
              fetchPublicReviewsFromFirestore(),
              fetchAdminSubscribersFromFirestore(),
            ]),
            18000,
            'Cloud Sync read'
          );

          if (firestoreCategoriesRes.status === 'fulfilled') {
            try {
              const firestoreCategories = firestoreCategoriesRes.value;
              const shouldReplaceDefaults =
                !serverCatsModified &&
                !hasLocalCategoriesChanges() &&
                !areCategoriesAtFactoryDefault(firestoreCategories);
              if (firestoreCategories.length > 0 && shouldReplaceDefaults) {
                const syncRes = await fetchWithTimeout(
                  '/api/admin/categories/sync',
                  {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                      'Content-Type': 'application/json',
                      'X-Requested-With': 'XMLHttpRequest',
                      Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({
                      categories: firestoreCategories,
                      replace: true,
                    }),
                  },
                  15000
                );
                if (syncRes.ok) {
                  const syncData = await syncRes.json().catch(() => ({}));
                  if (Array.isArray(syncData.categories)) {
                    mergedCategories = syncData.categories;
                  }
                }
              } else if (mergedCategories.length > 0) {
                const localCatsFingerprint = JSON.stringify(
                  mergedCategories.map((c) => ({
                    id: c.id,
                    name: c.name,
                    slug: c.slug,
                    parentId: c.parentId,
                    featured: c.featured,
                    active: c.active,
                    imageLen: (c.image || '').length,
                  }))
                );
                const remoteCatsFingerprint = JSON.stringify(
                  firestoreCategories.map((c) => ({
                    id: c.id,
                    name: c.name,
                    slug: c.slug,
                    parentId: c.parentId,
                    featured: c.featured,
                    active: c.active,
                    imageLen: (c.image || '').length,
                  }))
                );
                if (
                  firestoreCategories.length === 0 ||
                  localCatsFingerprint !== remoteCatsFingerprint
                ) {
                  await withTimeout(
                    syncCategoriesToFirestore(mergedCategories),
                    30000,
                    'Category Cloud Sync'
                  );
                }
              }
            } catch (err) {
              cloudErrors.push(
                err instanceof Error && err.message ? err.message : 'Categories sync failed'
              );
            }
          } else if (
            mergedCategories.length > 0 &&
            (serverCatsModified || hasLocalCategoriesChanges())
          ) {
            try {
              await withTimeout(
                syncCategoriesToFirestore(mergedCategories),
                30000,
                'Category Cloud Sync'
              );
            } catch (err) {
              cloudErrors.push(
                err instanceof Error && err.message ? err.message : 'Categories sync failed'
              );
            }
          } else {
            cloudErrors.push('Could not read categories from cloud');
          }

          if (firestoreSettingsRes.status === 'fulfilled' && effectiveSettings) {
            try {
              const remote = firestoreSettingsRes.value;
              const localTs = effectiveSettings.updatedAtMs || 0;
              const remoteTs = remote.updatedAtMs || 0;
              const localDefault = areSettingsAtFactoryDefault(effectiveSettings);

              if (
                remote.publicSettings &&
                ((remoteTs > localTs && !hasPendingSettingsSync()) ||
                  (localDefault && !hasPendingSettingsSync()))
              ) {
                const hydrated = mergeCloudDocsIntoStoreSettings(
                  effectiveSettings,
                  remote.publicSettings,
                  remote.privateData
                );
                const hydrateRes = await fetchWithTimeout(
                  '/api/admin/settings',
                  {
                    method: 'PUT',
                    credentials: 'same-origin',
                    headers: {
                      'Content-Type': 'application/json',
                      'X-Requested-With': 'XMLHttpRequest',
                      Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify(hydrated),
                  },
                  15000
                ).catch(() => null);
                if (hydrateRes?.ok) {
                  const hData = await hydrateRes.json().catch(() => ({}));
                  effectiveSettings = (hData.settings || hydrated) as StoreSettings;
                } else {
                  effectiveSettings = hydrated;
                }
                saveCachedAdminSettings(effectiveSettings);
                setPendingSettingsSync(false);
              } else if (
                !localDefault ||
                hasPendingSettingsSync() ||
                !remote.publicSettings
              ) {
                if (localTs > remoteTs || !remote.publicSettings || hasPendingSettingsSync()) {
                  effectiveSettings = await withTimeout(
                    saveStoreSettingsToFirestore(effectiveSettings),
                    25000,
                    'Settings Cloud Sync'
                  );
                  setPendingSettingsSync(false);
                }
              }
            } catch (err) {
              cloudErrors.push(
                err instanceof Error && err.message ? err.message : 'Store settings sync failed'
              );
            }
          } else if (
            effectiveSettings &&
            (!areSettingsAtFactoryDefault(effectiveSettings) || hasPendingSettingsSync())
          ) {
            try {
              effectiveSettings = await withTimeout(
                saveStoreSettingsToFirestore(effectiveSettings),
                25000,
                'Settings Cloud Sync'
              );
              setPendingSettingsSync(false);
            } catch (err) {
              cloudErrors.push(
                err instanceof Error && err.message ? err.message : 'Store settings sync failed'
              );
            }
          }

          if (firestoreProductsRes.status === 'fulfilled') {
            try {
              const remoteProducts = firestoreProductsRes.value;
              const maxLocalProdTs = effectiveProducts.reduce(
                (m, p) => Math.max(m, typeof p.updatedAtMs === 'number' ? p.updatedAtMs : 0),
                0
              );
              const maxRemoteProdTs = remoteProducts.reduce(
                (m, p) => Math.max(m, typeof p.updatedAtMs === 'number' ? p.updatedAtMs : 0),
                0
              );
              const remoteById = new Map(remoteProducts.map((rp) => [rp.id, rp]));
              const localIds = new Set(effectiveProducts.map((lp) => lp.id));
              const hasMissingOrNewerLocalProduct = effectiveProducts.some((lp) => {
                const rp = remoteById.get(lp.id);
                if (!rp) return true;
                return (lp.updatedAtMs || 0) > (rp.updatedAtMs || 0);
              });
              const hasStaleRemoteProduct =
                Boolean(data.catalogModified || hasLocalCatalogChanges()) &&
                remoteProducts.some((rp) => !localIds.has(rp.id));

              const effectiveProductsAreDefaults =
                !data.catalogModified && areProductsAtFactoryDefault(effectiveProducts);
              const serverSettingsTs = effectiveSettings?.updatedAtMs || 0;
              const effectiveLocalProdTs = Math.max(maxLocalProdTs, serverSettingsTs);
              const shouldPullFirestoreProducts =
                remoteProducts.length > 0 &&
                ((!data.catalogModified && !hasLocalCatalogChanges()) ||
                  effectiveProductsAreDefaults ||
                  maxRemoteProdTs > effectiveLocalProdTs);

              if (shouldPullFirestoreProducts) {
                // Keep any brand-new local product edited more recently than remote snapshot
                const extraLocalNewer = effectiveProductsAreDefaults
                  ? []
                  : effectiveProducts.filter(
                      (lp) => !remoteById.has(lp.id) && (lp.updatedAtMs || 0) > maxRemoteProdTs
                    );
                const mergedCatalog =
                  extraLocalNewer.length > 0
                    ? [...extraLocalNewer, ...remoteProducts]
                    : remoteProducts;
                const syncProdRes = await fetchWithTimeout(
                  '/api/admin/products/sync',
                  {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                      'Content-Type': 'application/json',
                      'X-Requested-With': 'XMLHttpRequest',
                      Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({ products: mergedCatalog }),
                  },
                  20000
                ).catch(() => null);
                if (syncProdRes?.ok) {
                  const spData = await syncProdRes.json().catch(() => ({}));
                  effectiveProducts = spData.products || mergedCatalog;
                } else {
                  effectiveProducts = mergedCatalog;
                }
                persistProducts(effectiveProducts, true);
                if (extraLocalNewer.length > 0) {
                  await withTimeout(
                    syncProductsToFirestore(effectiveProducts, { removeStaleRemote: true }),
                    45000,
                    'Product Cloud Sync'
                  );
                }
              } else if (
                effectiveProducts.length > 0 &&
                !effectiveProductsAreDefaults &&
                (remoteProducts.length === 0 ||
                  hasMissingOrNewerLocalProduct ||
                  hasStaleRemoteProduct ||
                  maxLocalProdTs > maxRemoteProdTs)
              ) {
                await withTimeout(
                  syncProductsToFirestore(effectiveProducts, {
                    removeStaleRemote: Boolean(
                      data.catalogModified ||
                        (hasLocalCatalogChanges() && !areProductsAtFactoryDefault(effectiveProducts))
                    ),
                  }),
                  45000,
                  'Product Cloud Sync'
                );
              }
            } catch (err) {
              cloudErrors.push(
                err instanceof Error && err.message ? err.message : 'Products sync failed'
              );
            }
          } else if (
            effectiveProducts.length > 0 &&
            (data.catalogModified || hasLocalCatalogChanges()) &&
            !(!data.catalogModified && areProductsAtFactoryDefault(effectiveProducts))
          ) {
            try {
              await withTimeout(
                syncProductsToFirestore(effectiveProducts, { removeStaleRemote: true }),
                45000,
                'Product Cloud Sync'
              );
            } catch (err) {
              cloudErrors.push(
                err instanceof Error && err.message ? err.message : 'Products sync failed'
              );
            }
          } else if (firestoreProductsRes.status === 'rejected') {
            cloudErrors.push('Could not read products from cloud');
          }

          if (firestoreOrdersRes.status === 'fulfilled') {
            try {
              const remoteOrders = firestoreOrdersRes.value;
              const serverById = new Map(mergedOrders.map((o) => [o.id, o]));
              const remoteById = new Map(remoteOrders.map((o) => [o.id, o]));

              const toSyncToServer = remoteOrders.filter((ro) => {
                const local = serverById.get(ro.id);
                if (!local) return true;
                const localMs = new Date(local.updatedAt || local.createdAt || 0).getTime() || 0;
                const remoteMs = new Date(ro.updatedAt || ro.createdAt || 0).getTime() || 0;
                return remoteMs > localMs;
              });

              if (toSyncToServer.length > 0) {
                const ordSyncRes = await fetchWithTimeout(
                  '/api/admin/orders/sync',
                  {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                      'Content-Type': 'application/json',
                      'X-Requested-With': 'XMLHttpRequest',
                      Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({ orders: toSyncToServer }),
                  },
                  15000
                ).catch(() => null);
                if (ordSyncRes?.ok) {
                  const ordData = await ordSyncRes.json().catch(() => ({}));
                  if (Array.isArray(ordData.orders)) {
                    mergedOrders = ordData.orders as Order[];
                    analyticsNeedsRefresh = true;
                  }
                }
              }

              const toPushToFirestore = mergedOrders.filter((lo) => {
                const rem = remoteById.get(lo.id);
                if (!rem) return true;
                const localMs = new Date(lo.updatedAt || lo.createdAt || 0).getTime() || 0;
                const remoteMs = new Date(rem.updatedAt || rem.createdAt || 0).getTime() || 0;
                return localMs > remoteMs;
              });
              if (toPushToFirestore.length > 0) {
                await withTimeout(
                  syncCustomerOrdersBatchToFirestoreAsAdmin(toPushToFirestore),
                  12000,
                  'Orders Cloud Sync'
                );
              }
            } catch {
              // Non-fatal: Cloud SQL orders are authoritative
            }
          }

          if (firestoreCouponsRes.status === 'fulfilled') {
            try {
              const remoteCoupons = firestoreCouponsRes.value;
              if (mergedCoupons.length === 0 && !effectiveSettings?.updatedAtMs && remoteCoupons.length > 0) {
                const coupSyncRes = await fetchWithTimeout(
                  '/api/admin/coupons/sync',
                  {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                      'Content-Type': 'application/json',
                      'X-Requested-With': 'XMLHttpRequest',
                      Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({ coupons: remoteCoupons }),
                  },
                  15000
                ).catch(() => null);
                if (coupSyncRes?.ok) {
                  const coupData = await coupSyncRes.json().catch(() => ({}));
                  if (Array.isArray(coupData.coupons)) {
                    mergedCoupons = coupData.coupons as Coupon[];
                  }
                }
              } else if (mergedCoupons.length > 0) {
                const remoteCodes = new Set(remoteCoupons.map((c) => c.code.trim().toUpperCase()));
                const remoteIds = new Set(remoteCoupons.map((c) => c.id));
                const missingInFirestore = mergedCoupons.filter(
                  (c) => !remoteIds.has(c.id) && !remoteCodes.has(c.code.trim().toUpperCase())
                );
                if (missingInFirestore.length > 0) {
                  await withTimeout(
                    syncCouponsBatchToFirestore(missingInFirestore),
                    12000,
                    'Coupons Cloud Sync'
                  );
                }
              }
            } catch {
              // Non-fatal
            }
          }

          if (firestoreExpensesRes.status === 'fulfilled') {
            try {
              const remoteExpenses = firestoreExpensesRes.value;
              if (mergedExpenses.length === 0 && !effectiveSettings?.updatedAtMs && remoteExpenses.length > 0) {
                const expSyncRes = await fetchWithTimeout(
                  '/api/admin/expenses/sync',
                  {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                      'Content-Type': 'application/json',
                      'X-Requested-With': 'XMLHttpRequest',
                      Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({ expenses: remoteExpenses }),
                  },
                  15000
                ).catch(() => null);
                if (expSyncRes?.ok) {
                  const expData = await expSyncRes.json().catch(() => ({}));
                  if (Array.isArray(expData.expenses)) {
                    mergedExpenses = expData.expenses as Expense[];
                    analyticsNeedsRefresh = true;
                  }
                }
              } else if (mergedExpenses.length > 0) {
                const remoteIds = new Set(remoteExpenses.map((e) => e.id));
                const missingInFirestore = mergedExpenses.filter((e) => !remoteIds.has(e.id));
                if (missingInFirestore.length > 0) {
                  await withTimeout(
                    syncExpensesBatchToFirestore(missingInFirestore),
                    12000,
                    'Expenses Cloud Sync'
                  );
                }
              }
            } catch {
              // Non-fatal
            }
          }

          if (firestoreReviewsRes.status === 'fulfilled') {
            try {
              const remoteReviews = firestoreReviewsRes.value;
              const serverIds = new Set(mergedReviews.map((r) => r.id));
              const cutoffMs = effectiveSettings?.updatedAtMs || 0;
              const newerRemoteReviews = remoteReviews.filter(
                (r) =>
                  !serverIds.has(r.id) &&
                  (!cutoffMs || (new Date(r.createdAt || 0).getTime() || 0) > cutoffMs)
              );
              if (newerRemoteReviews.length > 0) {
                const revSyncRes = await fetchWithTimeout(
                  '/api/admin/reviews/sync',
                  {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                      'Content-Type': 'application/json',
                      'X-Requested-With': 'XMLHttpRequest',
                      Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({ reviews: newerRemoteReviews }),
                  },
                  15000
                ).catch(() => null);
                if (revSyncRes?.ok) {
                  const revData = await revSyncRes.json().catch(() => ({}));
                  if (Array.isArray(revData.reviews)) {
                    mergedReviews = revData.reviews as ProductReview[];
                  }
                }
              }
              if (mergedReviews.length > 0) {
                const remoteIds = new Set(remoteReviews.map((r) => r.id));
                const missingInFirestore = mergedReviews.filter((r) => !remoteIds.has(r.id));
                if (missingInFirestore.length > 0) {
                  await withTimeout(
                    syncReviewsBatchToFirestore(missingInFirestore),
                    12000,
                    'Reviews Cloud Sync'
                  );
                }
              }
            } catch {
              // Non-fatal
            }
          }

          if (firestoreSubscribersRes.status === 'fulfilled') {
            try {
              const remoteSubscribers = firestoreSubscribersRes.value;
              if (mergedSubscribers.length === 0 && !effectiveSettings?.updatedAtMs && remoteSubscribers.length > 0) {
                const subSyncRes = await fetchWithTimeout(
                  '/api/admin/subscribers/sync',
                  {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                      'Content-Type': 'application/json',
                      'X-Requested-With': 'XMLHttpRequest',
                      Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({ subscribers: remoteSubscribers }),
                  },
                  15000
                ).catch(() => null);
                if (subSyncRes?.ok) {
                  const subData = await subSyncRes.json().catch(() => ({}));
                  if (Array.isArray(subData.subscribers)) {
                    mergedSubscribers = subData.subscribers as Subscriber[];
                  }
                }
              } else if (mergedSubscribers.length > 0) {
                const remoteEmails = new Set(
                  remoteSubscribers.map((s) => s.email.trim().toLowerCase())
                );
                const missingInFirestore = mergedSubscribers.filter(
                  (s) => s.email && !remoteEmails.has(s.email.trim().toLowerCase())
                );
                if (missingInFirestore.length > 0) {
                  await withTimeout(
                    syncSubscribersBatchToFirestore(missingInFirestore),
                    12000,
                    'Subscribers Cloud Sync'
                  );
                }
              }
            } catch {
              // Non-fatal
            }
          }

          if (analyticsNeedsRefresh) {
            const refreshedRes = await fetchWithTimeout(
              '/api/admin/overview',
              {
                credentials: 'same-origin',
                headers: { Authorization: `Bearer ${token}` },
              },
              15000
            ).catch(() => null);
            if (refreshedRes?.ok) {
              const refreshedData = await refreshedRes.json().catch(() => null);
              if (refreshedData?.analytics) {
                setAnalytics(refreshedData.analytics as DashboardAnalytics);
              }
            }
          }
          if (cloudErrors.length > 0) {
            const formatted = Array.from(
              new Set(cloudErrors.map((e) => formatCloudSyncError(e)).filter(Boolean))
            );
            setCloudSyncWarning(
              `Some changes could not sync to Firebase Cloud — ${formatted.join(' | ')}`
            );
          } else {
            setCloudSyncWarning('');
          }
        } catch (err) {
          console.warn('[Admin] Background Firestore mirror skipped:', err);
          setCloudSyncWarning(
            err instanceof Error && err.message
              ? `Cloud sync paused: ${err.message}`
              : 'Cloud sync paused. Click Retry Cloud Sync to push latest changes.'
          );
        }
      }

      setOrders(mergedOrders);
      setCoupons(mergedCoupons);
      setExpenses(mergedExpenses);
      setReviews(mergedReviews);
      setSubscribers(mergedSubscribers);
      setCategories(mergedCategories);
      saveStoredCategories(mergedCategories, {
        markLocalChanges:
          hasLocalCategoriesChanges() || !areCategoriesAtFactoryDefault(mergedCategories),
      });
      if (effectiveSettings) {
        setSettings(effectiveSettings);
        syncStorefrontMetaCacheFromAdmin(effectiveSettings, mergedCategories);
      }

      try {
        const custRes = await fetchWithTimeout(
          '/api/admin/customers?status=registered&sortBy=newest&limit=25',
          {
            credentials: 'same-origin',
            headers: { Authorization: `Bearer ${token}` },
          },
          12000
        );
        if (custRes.ok) {
          const custData = await custRes.json().catch(() => ({}));
          if (Array.isArray(custData.customers)) {
            setServerCustomers(custData.customers as AdminCustomerRecord[]);
          }
        }
      } catch {
        // Non-fatal: Firestore stream still provides live registrations
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setOverviewError('Store server request timed out. Retrying may help.');
      } else {
        setOverviewError(
          err instanceof Error
            ? err.message
            : 'Unable to reach store server while loading settings.'
        );
      }
    } finally {
      setDataLoading(false);
    }
  }

  useEffect(() => {
    if (adminToken) {
      fetchOverview(adminToken);
    }
  }, [adminToken, firebaseUser?.uid]);

  const dismissLiveToast = useCallback((id: string) => {
    const existingTimer = toastTimeoutsRef.current.get(id);
    if (existingTimer) {
      window.clearTimeout(existingTimer);
      toastTimeoutsRef.current.delete(id);
    }
    setLiveActivityToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  useEffect(() => {
    if (!adminToken || firebaseAuthLoading) return;
    if (!isVerifiedAdminFirebaseUser(firebaseUser, settings?.email)) {
      setFirestoreActivityEvents([]);
      setFirestoreLiveOrders([]);
      setActivityError('');
      setActivityLoading(false);
      return;
    }

    setActivityLoading(true);
    setActivityError('');
    let refreshTimer: number | null = null;

    const unsubscribe = subscribeAdminCustomerActivityFromFirestore({
      onUpdate: ({ events, firestoreOrders, lastSyncedAt }) => {
        setFirestoreActivityEvents(events);
        setFirestoreLiveOrders(firestoreOrders);
        setActivityLastSyncedAt(lastSyncedAt);
        setActivityError('');
        setActivityLoading(false);
      },
      onLiveEvent: (ev) => {
        setUnreadActivityIds((prev) => {
          const next = new Set(prev);
          next.add(ev.id);
          return next;
        });
        setLiveActivityToasts((prev) => [ev, ...prev.filter((t) => t.id !== ev.id)].slice(0, 3));
        const existingTimer = toastTimeoutsRef.current.get(ev.id);
        if (existingTimer) window.clearTimeout(existingTimer);
        const timerId = window.setTimeout(() => {
          toastTimeoutsRef.current.delete(ev.id);
          setLiveActivityToasts((prev) => prev.filter((t) => t.id !== ev.id));
        }, 9000);
        toastTimeoutsRef.current.set(ev.id, timerId);

        if (ev.type === 'order') {
          if (refreshTimer) window.clearTimeout(refreshTimer);
          refreshTimer = window.setTimeout(() => {
            void fetchOverview(adminToken);
          }, 600);
        }
      },
      onError: (err) => {
        setActivityError(err.message);
        setActivityLoading(false);
      },
    });

    return () => {
      unsubscribe();
      if (refreshTimer) window.clearTimeout(refreshTimer);
    };
  }, [adminToken, firebaseUser, firebaseAuthLoading]);

  useEffect(() => {
    return () => {
      toastTimeoutsRef.current.forEach((timerId) => window.clearTimeout(timerId));
      toastTimeoutsRef.current.clear();
    };
  }, []);

  const mergedActivityEvents = useMemo(
    () => mergeActivityFeeds(firestoreActivityEvents, orders, serverCustomers, 40),
    [firestoreActivityEvents, orders, serverCustomers]
  );

  const handleMarkAllActivityRead = useCallback(() => {
    setUnreadActivityIds(new Set());
  }, []);

  const handleSelectActivityEvent = useCallback((ev: AdminCustomerActivityEvent) => {
    setUnreadActivityIds((prev) => {
      if (!prev.has(ev.id)) return prev;
      const next = new Set(prev);
      next.delete(ev.id);
      return next;
    });
    if (ev.type === 'registration' && ev.customerId) {
      setSelectedCustomerId(ev.customerId);
      setActiveSection('Customers');
      setProductEditorOpen(false);
    } else if (ev.type === 'order' && ev.orderId) {
      setSelectedOrderId(ev.orderId);
    }
  }, []);

  async function handleSetupSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    if (passwordInput.length < 6) {
      setAuthError('Please choose a password of at least 6 characters.');
      return;
    }
    if (passwordInput !== confirmPasswordInput) {
      setAuthError('Passwords do not match.');
      return;
    }
    setAuthSubmitting(true);
    try {
      const res = await fetch('/api/admin/auth/setup', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ password: passwordInput }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || 'Setup failed');
        return;
      }
      setNeedsSetup(false);
      setAdminToken(data.token);
      setPasswordInput('');
      setConfirmPasswordInput('');
    } catch {
      setAuthError('Network error during setup');
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    setAuthSubmitting(true);
    try {
      const res = await fetch('/api/admin/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ password: passwordInput }),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || 'Invalid password');
        return;
      }
      setAdminToken(data.token);
      setPasswordInput('');
    } catch {
      setAuthError('Network error during sign in');
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleGoogleAdminSignIn() {
    setAuthError('');
    setAuthSubmitting(true);
    try {
      const { idToken } = await signInWithGoogle();
      const res = await fetch('/api/admin/auth/firebase', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ idToken }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAuthError(data.error || 'Google sign-in failed.');
        return;
      }
      setNeedsSetup(false);
      setAdminToken(data.token);
      setPasswordInput('');
      setConfirmPasswordInput('');
    } catch (err: unknown) {
      setAuthError(formatFirebaseAuthError(err));
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleConnectGoogleAndSyncCloud() {
    setCloudSyncBusy(true);
    setCloudSyncWarning('');
    try {
      if (!isVerifiedAdminFirebaseUser(auth.currentUser, settings?.email)) {
        const { idToken } = await signInWithGoogle();
        const res = await fetchWithTimeout(
          '/api/admin/auth/firebase',
          {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
              Authorization: `Bearer ${idToken}`,
            },
            body: JSON.stringify({ idToken }),
          },
          20000
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || 'Google sign-in failed.');
        }
        if (typeof data.token === 'string' && data.token) {
          setAdminToken(data.token);
          await fetchOverview(data.token);
        } else if (adminToken) {
          await fetchOverview(adminToken);
        }
      } else if (adminToken) {
        await fetchOverview(adminToken);
      }
    } catch (err: unknown) {
      setCloudSyncWarning(formatFirebaseAuthError(err));
    } finally {
      setCloudSyncBusy(false);
    }
  }

  async function handleAdminLogout() {
    try {
      await fetch('/api/admin/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      });
    } catch {
      // ignore network errors on logout
    }
    try {
      await signOutUser();
    } catch {
      // ignore firebase sign-out errors
    }
    setAdminToken(null);
  }

  function openAddProduct() {
    setProductSaving(false);
    setEditingProduct(null);
    setPrefillProductCategories(null);
    setActiveSection('Products');
    setProductEditorOpen(true);
  }

  function openEditProduct(p: Product) {
    setProductSaving(false);
    setEditingProduct(p);
    setPrefillProductCategories(null);
    setActiveSection('Products');
    setProductEditorOpen(true);
  }

  function handleNewProductInCategory(cat: Category) {
    let rootCat = cat;
    const visited = new Set<string>([cat.id]);
    while (rootCat.parentId) {
      const parent = categories.find((c) => c.id === rootCat.parentId);
      if (!parent || visited.has(parent.id)) break;
      visited.add(parent.id);
      rootCat = parent;
    }
    setProductSaving(false);
    setEditingProduct(null);
    setPrefillProductCategories(
      rootCat.id !== cat.id
        ? { mainCategory: rootCat.name, alsoShowIn: [cat.name] }
        : { mainCategory: cat.name, alsoShowIn: [] }
    );
    setActiveSection('Products');
    setProductEditorOpen(true);
  }

  async function handleSaveProduct(payload: ProductEditorPayload) {
    if (!adminToken) {
      throw new Error('Admin session expired. Please sign in again.');
    }
    setProductSaving(true);
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 25000);
    let savedProduct: Product | null = null;
    let savedIndex = 0;
    try {
      const url = editingProduct ? `/api/admin/products/${editingProduct.id}` : '/api/admin/products';
      const method = editingProduct ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        credentials: 'same-origin',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setAdminToken(null);
        throw new Error('Your admin session expired. Please sign in again.');
      }
      if (!res.ok) {
        throw new Error(data.error || 'Failed to save product. Please try again.');
      }
      if (data.product) {
        const saved: Product = data.product;
        savedProduct = saved;
        const exists = products.some((p) => p.id === saved.id);
        const nextProducts = exists
          ? products.map((p) => (p.id === saved.id ? saved : p))
          : [saved, ...products];
        savedIndex = Math.max(0, nextProducts.findIndex((p) => p.id === saved.id));
        persistProducts(nextProducts, true);
      }
      setProductEditorOpen(false);
      setEditingProduct(null);
      setPrefillProductCategories(null);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('Save request timed out. Please try again.');
      }
      throw err;
    } finally {
      window.clearTimeout(timeoutId);
      setProductSaving(false);
    }

    await runCloudWriteAndRefresh(
      'Product Firestore save',
      savedProduct ? () => saveProductToFirestore(savedProduct!, savedIndex) : null,
      { markLocalChanges: true }
    );
  }

  async function runCloudWriteAndRefresh(
    taskLabel: string,
    cloudFn: (() => Promise<unknown>) | null,
    options?: { markLocalChanges?: boolean }
  ) {
    if (cloudFn) {
      if (isVerifiedAdminFirebaseUser(auth.currentUser, settings?.email)) {
        try {
          await withTimeout(cloudFn(), 30000, taskLabel);
        } catch (err) {
          const msg = err instanceof Error ? formatCloudSyncError(err.message) : `${taskLabel} failed.`;
          console.warn(`[Admin] Background Firestore mirror skipped (${taskLabel}):`, err);
          setCloudSyncWarning(`Saved locally, but Cloud Sync failed (${taskLabel}): ${msg}`);
        }
      } else {
        setCloudSyncWarning(
          'Saved on this device/server only. Connect your Admin Google account above so new devices show these changes.'
        );
      }
    }
    if (adminToken) {
      await fetchOverview(adminToken, options);
    }
  }

  async function handleCreateImportedProduct(payload: ProductEditorPayload) {
    if (!adminToken) return;
    let res: Response;
    try {
      res = await fetchWithTimeout(
        '/api/admin/products',
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify(payload),
        },
        20000
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        const msg = 'Import request timed out. Please try again.';
        setOverviewError(msg);
        throw new Error(msg);
      }
      throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      setAdminToken(null);
      throw new Error('Your admin session expired. Please sign in again.');
    }
    if (!res.ok) {
      const msg = data.error || 'Failed to create imported product.';
      setOverviewError(msg);
      throw new Error(msg);
    }
    if (data.product) {
      const created: Product = data.product;
      persistProducts([created, ...products], true);
      void runCloudWriteAndRefresh(
        'Product Firestore sync',
        () => saveProductToFirestore(created, 0),
        { markLocalChanges: true }
      );
      return;
    }
    void fetchOverview(adminToken, { markLocalChanges: true });
  }

  async function handleToggleProductActive(p: Product) {
    if (!adminToken) return;
    try {
      const res = await fetchWithTimeout(
        `/api/admin/products/${p.id}`,
        {
          method: 'PUT',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({ ...p, active: p.active === false }),
        },
        20000
      );
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setAdminToken(null);
        return;
      }
      if (!res.ok) {
        setOverviewError(data.error || `Failed to update status for "${p.title}".`);
        return;
      }
      if (data.product) {
        const updated: Product = data.product;
        const exists = products.some((item) => item.id === updated.id);
        persistProducts(
          exists
            ? products.map((item) => (item.id === p.id ? updated : item))
            : [updated, ...products],
          true
        );
        const idx = Math.max(0, products.findIndex((item) => item.id === p.id));
        void runCloudWriteAndRefresh(
          'Product Firestore sync',
          () => saveProductToFirestore(updated, idx),
          { markLocalChanges: true }
        );
        return;
      }
      void fetchOverview(adminToken, { markLocalChanges: true });
    } catch (err) {
      setOverviewError(
        err instanceof DOMException && err.name === 'AbortError'
          ? 'Status update timed out. Please try again.'
          : `Failed to update status for "${p.title}".`
      );
    }
  }

  async function handleDuplicateProduct(p: Product) {
    if (!adminToken) return;
    try {
      const res = await fetchWithTimeout(
        '/api/admin/products',
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({
            ...p,
            title: `${p.title} (Copy)`,
            sku: `${p.sku}-${Math.floor(10 + Math.random() * 90)}`,
            slug: `${p.slug}-copy-${Math.floor(10 + Math.random() * 90)}`,
          }),
        },
        20000
      );
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setAdminToken(null);
        return;
      }
      if (!res.ok) {
        setOverviewError(data.error || `Failed to duplicate "${p.title}".`);
        return;
      }
      if (data.product) {
        const duplicated: Product = data.product;
        persistProducts([duplicated, ...products], true);
        void runCloudWriteAndRefresh(
          'Product Firestore sync',
          () => saveProductToFirestore(duplicated, 0),
          { markLocalChanges: true }
        );
        return;
      }
      void fetchOverview(adminToken, { markLocalChanges: true });
    } catch (err) {
      setOverviewError(
        err instanceof DOMException && err.name === 'AbortError'
          ? 'Duplicate request timed out. Please try again.'
          : `Failed to duplicate "${p.title}".`
      );
    }
  }

  async function handleCreateCategoryByName(input: string | CategoryFormPayload) {
    if (!adminToken) {
      throw new Error('Admin session expired. Please sign in again.');
    }
    const payload: CategoryFormPayload =
      typeof input === 'string' ? { name: input.trim() } : { ...input, name: input.name.trim() };
    if (!payload.name) {
      throw new Error('Category name is required.');
    }
    let res: Response;
    try {
      res = await fetchWithTimeout(
        '/api/admin/categories',
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify(payload),
        },
        20000
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('Save request timed out. Please try again.');
      }
      throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      setAdminToken(null);
      throw new Error('Your admin session expired. Please sign in again.');
    }
    if (!res.ok) {
      throw new Error(data.error || 'Failed to create category.');
    }
    const createdCategory: Category | undefined = data.category;
    if (createdCategory) {
      const nextList = [...categories, createdCategory];
      setCategories(nextList);
      saveStoredCategories(nextList, { markLocalChanges: true });
      if (settings) {
        syncStorefrontMetaCacheFromAdmin(settings, nextList);
      }
      void runCloudWriteAndRefresh(
        'Category Firestore create',
        () => saveCategoryToFirestore(createdCategory, categories.length, nextList),
        { markLocalChanges: true }
      );
      return;
    }
    void fetchOverview(adminToken, { markLocalChanges: true });
  }

  async function handleUpdateCategory(id: string, patch: Partial<CategoryFormPayload>) {
    if (!adminToken) {
      throw new Error('Admin session expired. Please sign in again.');
    }
    const currentCategory = categories.find((c) => c.id === id);
    const fullPatch = currentCategory
      ? {
          ...currentCategory,
          ...patch,
        }
      : patch;
    let res: Response;
    try {
      res = await fetchWithTimeout(
        `/api/admin/categories/${id}`,
        {
          method: 'PUT',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify(fullPatch),
        },
        20000
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('Save request timed out. Please try again.');
      }
      throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      setAdminToken(null);
      throw new Error('Your admin session expired. Please sign in again.');
    }
    if (!res.ok) {
      throw new Error(data.error || 'Failed to update category.');
    }
    const updatedCategory: Category | undefined = data.category;
    if (updatedCategory) {
      const idx = Math.max(0, categories.findIndex((c) => c.id === id));
      const exists = categories.some((c) => c.id === updatedCategory.id);
      const nextList = exists
        ? categories.map((c) => (c.id === updatedCategory.id ? updatedCategory : c))
        : [...categories, updatedCategory];
      setCategories(nextList);
      saveStoredCategories(nextList, { markLocalChanges: true });
      if (settings) {
        syncStorefrontMetaCacheFromAdmin(settings, nextList);
      }
      void runCloudWriteAndRefresh(
        'Category Firestore update',
        () => saveCategoryToFirestore(updatedCategory, idx, nextList),
        { markLocalChanges: true }
      );
      return;
    }
    void fetchOverview(adminToken, { markLocalChanges: true });
  }

  async function handleDeleteProduct(id: string) {
    if (!adminToken) return;
    try {
      const res = await fetchWithTimeout(
        `/api/admin/products/${id}`,
        {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${adminToken}`,
          },
        },
        20000
      );
      if (res.ok) {
        persistProducts(
          products.filter((p) => p.id !== id),
          true
        );
        void runCloudWriteAndRefresh(
          'Product Firestore delete',
          () => deleteProductFromFirestore(id),
          { markLocalChanges: true }
        );
      }
    } catch (err) {
      setOverviewError(
        err instanceof DOMException && err.name === 'AbortError'
          ? 'Delete request timed out. Please try again.'
          : 'Failed to delete product.'
      );
    }
  }

  async function handleUpdateOrderStatus(orderId: string, fulfillmentStatus: FulfillmentStatus) {
    if (!adminToken) return;
    const res = await fetchWithTimeout(
      `/api/admin/orders/${orderId}`,
      {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ fulfillmentStatus }),
      },
      20000
    ).catch(() => null);
    if (res?.ok) {
      const data = await res.json().catch(() => ({}));
      if (data.order && isVerifiedAdminFirebaseUser(auth.currentUser, settings?.email)) {
        void withTimeout(syncOrderToFirestoreAsAdmin(data.order as Order), 10000, 'Order sync').catch(
          () => {}
        );
      }
      void fetchOverview(adminToken);
    }
  }

  function handleOrderUpdatedFromModal(updatedOrder: Order) {
    setOrders((prev) => prev.map((o) => (o.id === updatedOrder.id ? updatedOrder : o)));
    if (scannedOrder && scannedOrder.id === updatedOrder.id) {
      setScannedOrder(updatedOrder);
    }
    if (isVerifiedAdminFirebaseUser(auth.currentUser, settings?.email)) {
      void withTimeout(syncOrderToFirestoreAsAdmin(updatedOrder), 10000, 'Order sync').catch(
        () => {}
      );
    }
    if (adminToken) {
      void fetchOverview(adminToken);
    }
  }

  async function handleQuickStockChange(p: Product, delta: number) {
    if (!adminToken) return;
    try {
      const res = await fetchWithTimeout(
        `/api/admin/products/${p.id}`,
        {
          method: 'PUT',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({ ...p, stock: Math.max(0, p.stock + delta) }),
        },
        20000
      );
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setAdminToken(null);
        return;
      }
      if (!res.ok) {
        setOverviewError(data.error || `Failed to update stock for "${p.title}".`);
        return;
      }
      if (data.product) {
        const saved = data.product as Product;
        persistProducts(
          products.map((item) => (item.id === p.id ? saved : item)),
          true
        );
        const idx = Math.max(0, products.findIndex((item) => item.id === p.id));
        void runCloudWriteAndRefresh(
          'Stock Firestore sync',
          () => saveProductToFirestore(saved, idx),
          { markLocalChanges: true }
        );
        return;
      }
      void fetchOverview(adminToken, { markLocalChanges: true });
    } catch (err) {
      setOverviewError(
        err instanceof DOMException && err.name === 'AbortError'
          ? 'Stock update timed out. Please try again.'
          : `Failed to update stock for "${p.title}".`
      );
    }
  }

  async function handleDeleteCategory(id: string) {
    if (!adminToken) {
      throw new Error('Admin session expired. Please sign in again.');
    }
    const reparentedChildren = categories
      .filter((c) => c.parentId === id)
      .map((c) => ({ ...c, parentId: '' }));
    let res: Response;
    try {
      res = await fetchWithTimeout(
        `/api/admin/categories/${id}`,
        {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${adminToken}`,
          },
        },
        20000
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('Delete request timed out. Please try again.');
      }
      throw err;
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      setAdminToken(null);
      throw new Error('Your admin session expired. Please sign in again.');
    }
    if (!res.ok) {
      throw new Error(data.error || 'Failed to delete category.');
    }
    const nextList = categories
      .filter((c) => c.id !== id)
      .map((c) => (c.parentId === id ? { ...c, parentId: '' } : c));
    setCategories(nextList);
    saveStoredCategories(nextList, { markLocalChanges: true });
    if (settings) {
      syncStorefrontMetaCacheFromAdmin(settings, nextList);
    }
    void runCloudWriteAndRefresh(
      'Category Firestore delete',
      () => deleteCategoryFromFirestore(id, reparentedChildren),
      { markLocalChanges: true }
    );
  }

  async function handleReorderCategories(nextCategories: Category[]) {
    if (!adminToken) {
      throw new Error('Admin session expired. Please sign in again.');
    }
    const previous = categories;
    setCategories(nextCategories);
    try {
      const res = await fetchWithTimeout(
        '/api/admin/categories/reorder',
        {
          method: 'PUT',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({ orderedIds: nextCategories.map((c) => c.id) }),
        },
        20000
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to save category order.');
      }
      const persistedCategories: Category[] = Array.isArray(data.categories)
        ? data.categories
        : nextCategories;
      setCategories(persistedCategories);
      saveStoredCategories(persistedCategories, { markLocalChanges: true });
      if (settings) {
        syncStorefrontMetaCacheFromAdmin(settings, persistedCategories);
      }
      void runCloudWriteAndRefresh(
        'Category reorder Firestore sync',
        () => syncCategoriesToFirestore(persistedCategories),
        { markLocalChanges: true }
      );
    } catch (err) {
      setCategories(previous);
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('Save request timed out. Please try again.');
      }
      throw err;
    }
  }

  async function handleAssignProductsToCategory(targetCategory: Category, selectedProductIds: string[]) {
    if (!adminToken) {
      throw new Error('Admin session expired. Please sign in again.');
    }
    const targetName = targetCategory.name.trim();
    const targetKey = targetName.toLowerCase();
    const selectedSet = new Set(selectedProductIds);
    const parentCategory = targetCategory.parentId
      ? categories.find((c) => c.id === targetCategory.parentId)
      : undefined;

    const updatedProductsMap = new Map<string, Product>();

    try {
      for (const product of products) {
        const mainMatches = product.category.trim().toLowerCase() === targetKey;
        const existingAlso = product.alsoShowIn || [];
        const alsoMatches = existingAlso.some((c) => c.trim().toLowerCase() === targetKey);
        const isCurrentlyAssigned = mainMatches || alsoMatches;
        const shouldBeAssigned = selectedSet.has(product.id);

        if (shouldBeAssigned === isCurrentlyAssigned) continue;

        let nextMainCategory = product.category;
        let nextAlsoShowIn = [...existingAlso];

        if (shouldBeAssigned) {
          if (!mainMatches && !alsoMatches) {
            nextAlsoShowIn.push(targetName);
          }
        } else {
          nextAlsoShowIn = nextAlsoShowIn.filter((c) => c.trim().toLowerCase() !== targetKey);
          if (mainMatches) {
            if (parentCategory) {
              nextMainCategory = parentCategory.name;
            } else if (nextAlsoShowIn.length > 0) {
              nextMainCategory = nextAlsoShowIn[0];
              nextAlsoShowIn = nextAlsoShowIn.slice(1);
            } else {
              nextMainCategory = 'Uncategorized';
            }
          }
        }

        const res = await fetchWithTimeout(
          `/api/admin/products/${product.id}`,
          {
            method: 'PUT',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({
              category: nextMainCategory,
              alsoShowIn: nextAlsoShowIn,
            }),
          },
          20000
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || `Failed to update ${product.title}.`);
        }
        if (data.product) {
          updatedProductsMap.set(product.id, data.product as Product);
        } else {
          updatedProductsMap.set(product.id, {
            ...product,
            category: nextMainCategory,
            alsoShowIn: nextAlsoShowIn,
          });
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw new Error('Save request timed out. Please try again.');
      }
      throw err;
    }

    if (updatedProductsMap.size > 0) {
      const nextProducts = products.map((p) => updatedProductsMap.get(p.id) || p);
      persistProducts(nextProducts, true);
      await runCloudWriteAndRefresh(
        'Category product assign Firestore sync',
        () =>
          Promise.all(
            Array.from(updatedProductsMap.values()).map((prod) => {
              const idx = Math.max(0, nextProducts.findIndex((item) => item.id === prod.id));
              return saveProductToFirestore(prod, idx);
            })
          ),
        { markLocalChanges: true }
      );
    }
  }

  async function handlePosSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!adminToken || posItems.length === 0) return;
    setPosMsg('');
    try {
      const res = await fetchWithTimeout(
        '/api/admin/pos-order',
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({
            customerName: posCustomer || 'Walk-in Customer',
            customerPhone: posPhone || '01700000000',
            items: posItems,
            paymentMethod: posMethod,
          }),
        },
        20000
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.order) {
        if (isVerifiedAdminFirebaseUser(auth.currentUser, settings?.email)) {
          void withTimeout(
            syncOrderToFirestoreAsAdmin(data.order as Order),
            10000,
            'POS Order sync'
          ).catch(() => {});
        }
        setPosItems([]);
        setPosCustomer('');
        setPosPhone('');
        setPosMsg(`POS Order #${data.order.orderNumber} recorded (৳${data.order.total})`);
        void fetchOverview(adminToken);
      } else if (!res.ok) {
        setPosMsg(data.error || 'Failed to record POS order.');
      }
    } catch (err) {
      setPosMsg(
        err instanceof DOMException && err.name === 'AbortError'
          ? 'POS order request timed out. Please try again.'
          : 'Network error while saving POS order.'
      );
    }
  }

  async function handleAddCoupon(e: React.FormEvent) {
    e.preventDefault();
    if (!adminToken || !newCouponCode.trim()) return;
    const res = await fetchWithTimeout(
      '/api/admin/coupons',
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ code: newCouponCode.trim(), discountPercent: Number(newCouponPct) }),
      },
      20000
    ).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (res?.ok) {
      if (data.coupon && isVerifiedAdminFirebaseUser(auth.currentUser, settings?.email)) {
        void withTimeout(saveCouponToFirestore(data.coupon as Coupon), 10000, 'Coupon sync').catch(
          () => {}
        );
      }
      setNewCouponCode('');
      void fetchOverview(adminToken);
    }
  }

  async function handleAddExpense(payload: {
    title: string;
    category: string;
    amount: number;
    date: string;
    note?: string;
  }) {
    if (!adminToken) return;
    const res = await fetchWithTimeout(
      '/api/admin/expenses',
      {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify(payload),
      },
      20000
    );
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      if (data.expense) {
        setExpenses((prev) => [data.expense as Expense, ...prev]);
        if (isVerifiedAdminFirebaseUser(auth.currentUser, settings?.email)) {
          void withTimeout(
            saveExpenseToFirestore(data.expense as Expense),
            10000,
            'Expense sync'
          ).catch(() => {});
        }
      }
      void fetchOverview(adminToken);
    }
  }

  async function handleDeleteExpense(id: string) {
    if (!adminToken) return;
    const res = await fetchWithTimeout(
      `/api/admin/expenses/${id}`,
      {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${adminToken}`,
        },
      },
      20000
    );
    if (res.ok) {
      setExpenses((prev) => prev.filter((item) => item.id !== id));
      if (isVerifiedAdminFirebaseUser(auth.currentUser, settings?.email)) {
        void withTimeout(deleteExpenseFromFirestore(id), 10000, 'Expense delete sync').catch(
          () => {}
        );
      }
      void fetchOverview(adminToken);
    }
  }

  async function handleToggleReviewVerified(review: ProductReview) {
    if (!adminToken) return;
    const res = await fetchWithTimeout(
      `/api/admin/reviews/${review.id}`,
      {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ verifiedPurchase: !review.verifiedPurchase }),
      },
      20000
    );
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      if (data.review) {
        const updatedReview = data.review as ProductReview;
        setReviews((prev) => prev.map((r) => (r.id === review.id ? updatedReview : r)));
        if (isVerifiedAdminFirebaseUser(auth.currentUser, settings?.email)) {
          void withTimeout(saveReviewToFirestore(updatedReview), 10000, 'Review sync').catch(
            () => {}
          );
        }
      }
      void fetchOverview(adminToken);
    }
  }

  async function handleDeleteReview(id: string) {
    if (!adminToken) return;
    const res = await fetchWithTimeout(
      `/api/admin/reviews/${id}`,
      {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${adminToken}`,
        },
      },
      20000
    );
    if (res.ok) {
      setReviews((prev) => prev.filter((r) => r.id !== id));
      if (isVerifiedAdminFirebaseUser(auth.currentUser, settings?.email)) {
        void withTimeout(deleteReviewFromFirestore(id), 10000, 'Review delete sync').catch(
          () => {}
        );
      }
      void fetchOverview(adminToken);
    }
  }

  async function handleToggleHomeFiveStarReviews(nextValue: boolean) {
    if (!adminToken || !settings) return;
    setSavingHomeReviews(true);
    try {
      const nextSettings: StoreSettings = {
        ...settings,
        updatedAtMs: Date.now(),
        storefrontConfig: {
          shopPageColumns: settings.storefrontConfig?.shopPageColumns ?? 5,
          showOutOfStock: settings.storefrontConfig?.showOutOfStock ?? true,
          showStockBadgeOnProduct: settings.storefrontConfig?.showStockBadgeOnProduct ?? true,
          showRelatedProducts: settings.storefrontConfig?.showRelatedProducts ?? true,
          checkoutRequireEmail: settings.storefrontConfig?.checkoutRequireEmail ?? false,
          checkoutNoteEnabled: settings.storefrontConfig?.checkoutNoteEnabled ?? true,
          thankYouHeadline: settings.storefrontConfig?.thankYouHeadline ?? 'Thank you for your order!',
          thankYouMessage: settings.storefrontConfig?.thankYouMessage ?? '',
          reviewsEnabled: settings.storefrontConfig?.reviewsEnabled ?? true,
          reviewsAutoApprove: settings.storefrontConfig?.reviewsAutoApprove ?? true,
          homeReviewsOnlyFiveStar: nextValue,
          homeCustomization: settings.storefrontConfig?.homeCustomization,
          sizeGuideTitle: settings.storefrontConfig?.sizeGuideTitle ?? 'Phone Model & Case Fit Guide',
          sizeGuideNotes: settings.storefrontConfig?.sizeGuideNotes ?? '',
          offerPageTitle: settings.storefrontConfig?.offerPageTitle ?? 'Flash Deals & Combo Offers',
          offerPageBannerText: settings.storefrontConfig?.offerPageBannerText ?? '',
          popupOfferEnabled: settings.storefrontConfig?.popupOfferEnabled ?? false,
          popupOfferHeadline: settings.storefrontConfig?.popupOfferHeadline ?? '',
          popupOfferCode: settings.storefrontConfig?.popupOfferCode ?? '',
        },
      };
      const res = await fetchWithTimeout(
        '/api/admin/settings',
        {
          method: 'PUT',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify(nextSettings),
        },
        20000
      );
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) {
        setAdminToken(null);
        return;
      }
      if (res.ok && data.settings) {
        const savedSettings = data.settings as StoreSettings;
        setSettings(savedSettings);
        saveCachedAdminSettings(savedSettings);
        syncStorefrontMetaCacheFromAdmin(savedSettings, categories);
        if (isVerifiedAdminFirebaseUser(auth.currentUser, savedSettings.email)) {
          try {
            const cloudSaved = await withTimeout(
              saveStoreSettingsToFirestore(savedSettings),
              12000,
              'Settings Cloud Sync'
            );
            setSettings(cloudSaved);
            saveCachedAdminSettings(cloudSaved);
            setPendingSettingsSync(false);
            syncStorefrontMetaCacheFromAdmin(cloudSaved, categories);
          } catch {
            setPendingSettingsSync(true);
          }
        } else {
          setPendingSettingsSync(true);
        }
      }
    } finally {
      setSavingHomeReviews(false);
    }
  }

  // Auth Gate Screen
  if (authLoading) {
    return (
      <div className={`${darkMode ? 'dark admin-dark' : ''} min-h-screen bg-[#f8f9fb] dark:bg-slate-950 flex items-center justify-center`}>
        <Loader2 className="w-6 h-6 animate-spin text-indigo-600 dark:text-indigo-400" />
      </div>
    );
  }

  if (!adminToken) {
    return (
      <div className={`${darkMode ? 'dark admin-dark' : ''} min-h-screen bg-[#f8f9fb] dark:bg-slate-950 flex flex-col items-center justify-center p-4`}>
        <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm p-7 space-y-6">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-brand text-2xl font-black text-slate-900 dark:text-slate-100">Classy Cases</div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                {needsSetup
                  ? 'First-time setup: claim your Store Owner admin password'
                  : 'Sign in to access your Store Dashboard & Payment Settings'}
              </p>
            </div>
            <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5" />
            </div>
          </div>

          {needsSetup ? (
            <form onSubmit={handleSetupSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Create Admin Password (min 6 chars)
                </label>
                <input
                  type="password"
                  required
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="Enter a strong password"
                  className="w-full px-3 py-2.5 text-sm border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-indigo-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Confirm Password
                </label>
                <input
                  type="password"
                  required
                  value={confirmPasswordInput}
                  onChange={(e) => setConfirmPasswordInput(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full px-3 py-2.5 text-sm border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-indigo-600"
                />
              </div>
              {authError && <p className="text-xs text-red-600 dark:text-red-400">{authError}</p>}
              <button
                type="submit"
                disabled={authSubmitting}
                className="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors disabled:opacity-60"
              >
                {authSubmitting ? 'Saving...' : 'Claim Admin Access'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">Admin Password</label>
                <input
                  type="password"
                  required
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="Enter your admin password"
                  className="w-full px-3 py-2.5 text-sm border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:border-indigo-600"
                />
              </div>
              {authError && <p className="text-xs text-red-600 dark:text-red-400">{authError}</p>}
              <button
                type="submit"
                disabled={authSubmitting}
                className="w-full py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 transition-colors disabled:opacity-60"
              >
                {authSubmitting ? 'Signing in...' : 'Sign in to Dashboard'}
              </button>
            </form>
          )}

          <div className="relative flex items-center py-1">
            <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
            <span className="mx-3 text-[11px] font-medium uppercase tracking-wider text-slate-400 dark:text-slate-500">
              or
            </span>
            <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
          </div>

          <button
            type="button"
            onClick={handleGoogleAdminSignIn}
            disabled={authSubmitting}
            className="w-full py-2.5 px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-sm font-semibold hover:bg-slate-50 dark:hover:bg-slate-700/70 transition-colors inline-flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
          >
            <Cloud className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
            <span>Sign in with Google</span>
          </button>

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 text-center">
            <button
              type="button"
              onClick={onBackToStore}
              className="text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100"
            >
              ← Back to Classy Cases Storefront
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Settings View
  if (activeSection === 'Settings' && settings) {
    return (
      <div className={`${darkMode ? 'dark admin-dark' : ''} w-full max-w-full overflow-x-hidden`}>
        <AdminSettings
          settings={settings}
          adminToken={adminToken}
          initialTab={settingsInitialTab}
          categories={categories}
          products={products}
          onSettingsUpdated={async (updated) => {
            setSettings(updated);
            saveCachedAdminSettings(updated);
            syncStorefrontMetaCacheFromAdmin(updated, categories);
            if (!isVerifiedAdminFirebaseUser(auth.currentUser, updated.email)) {
              setPendingSettingsSync(true);
              return {
                cloudSynced: false,
                reason:
                  'Saved on this server. Connect your Admin Google account to sync across all devices.',
              };
            }
            try {
              const cloudSaved = await withTimeout(
                saveStoreSettingsToFirestore(updated),
                12000,
                'Settings Cloud Sync'
              );
              setSettings(cloudSaved);
              saveCachedAdminSettings(cloudSaved);
              setPendingSettingsSync(false);
              syncStorefrontMetaCacheFromAdmin(cloudSaved, categories);
              return { cloudSynced: true };
            } catch (err) {
              setPendingSettingsSync(true);
              return {
                cloudSynced: false,
                reason:
                  err instanceof Error && err.message
                    ? `Saved on server, but cloud sync failed: ${formatCloudSyncError(err.message)}`
                    : 'Saved on server, but cloud sync could not complete.',
              };
            }
          }}
          onSessionExpired={() => setAdminToken(null)}
          onCloseToDashboard={() => setActiveSection('Dashboard')}
          onOpenStorefront={onBackToStore}
        />
      </div>
    );
  }

  const operationsNav: { label: AdminSection; icon: React.ReactNode; badge?: number }[] = [
    { label: 'Dashboard', icon: <LayoutGrid className="w-4 h-4" /> },
    { label: 'Inventory Dashboard', icon: <Clock className="w-4 h-4" /> },
    {
      label: 'Web Orders',
      icon: <ShoppingBag className="w-4 h-4" />,
      badge: orders.filter((o) => o.source === 'Web' && o.fulfillmentStatus === 'pending').length || undefined,
    },
    { label: 'Orders', icon: <ShoppingCart className="w-4 h-4" /> },
    { label: 'Point of Sale', icon: <CreditCard className="w-4 h-4" /> },
    { label: 'Order Scan', icon: <ScanLine className="w-4 h-4" /> },
    { label: 'Purchases', icon: <Package className="w-4 h-4" /> },
    { label: 'Customers', icon: <Users className="w-4 h-4" /> },
    {
      label: 'Reviews',
      icon: <Star className="w-4 h-4" />,
      badge: reviews.length || undefined,
    },
    { label: 'Marketing', icon: <Megaphone className="w-4 h-4" /> },
  ];

  const catalogSubNav: { section: AdminSection; label: string; icon: React.ReactNode }[] = [
    { section: 'Catalog Categories', label: 'Categories', icon: <LayoutGrid className="w-3.5 h-3.5" /> },
    { section: 'Brands', label: 'Brands', icon: <Tag className="w-3.5 h-3.5" /> },
    { section: 'Warranties', label: 'Warranties', icon: <ShieldCheck className="w-3.5 h-3.5" /> },
  ];

  const stockToolsSubNav: { section: AdminSection; label: string; icon: React.ReactNode }[] = [
    { section: 'Stock Levels', label: 'Stock Levels', icon: <Layers className="w-3.5 h-3.5" /> },
    { section: 'Stock Tracker', label: 'Stock Tracker', icon: <TrendingUp className="w-3.5 h-3.5" /> },
    { section: 'Stock Adjustment', label: 'Stock Adjustment', icon: <SlidersHorizontal className="w-3.5 h-3.5" /> },
    { section: 'Barcodes', label: 'Barcodes', icon: <Barcode className="w-3.5 h-3.5" /> },
  ];

  const accountingNav: {
    label: AdminSection;
    icon: React.ReactNode;
    hasSubmenu?: boolean;
  }[] = [
    { label: 'Transactions', icon: <ArrowLeftRight className="w-4 h-4" /> },
    { label: 'Expenses', icon: <Receipt className="w-4 h-4" /> },
    { label: 'Payroll', icon: <Users className="w-4 h-4" />, hasSubmenu: true },
    { label: 'Accounts', icon: <Wallet className="w-4 h-4" /> },
    { label: 'Categories', icon: <LayoutGrid className="w-4 h-4" /> },
    { label: 'Courier payments', icon: <Truck className="w-4 h-4" /> },
    { label: 'Activity log', icon: <History className="w-4 h-4" /> },
  ];

  const reportsNav: {
    label: AdminSection;
    icon: React.ReactNode;
    hasSubmenu?: boolean;
  }[] = [
    { label: 'Profit & Sales', icon: <ClipboardList className="w-4 h-4" /> },
    { label: 'More Reports', icon: <BarChart2 className="w-4 h-4" />, hasSubmenu: true },
  ];

  const inventoryCatalogSections: AdminSection[] = [
    'Import Product',
    'Catalog Categories',
    'Brands',
    'Warranties',
    'Stock Levels',
    'Stock Tracker',
    'Stock Adjustment',
    'Barcodes',
  ];

  const accountingReportSections: AccountingReportSection[] = [
    'Transactions',
    'Expenses',
    'Payroll',
    'Accounts',
    'Categories',
    'Courier payments',
    'Activity log',
    'Profit & Sales',
    'More Reports',
  ];

  // Filtered orders for search & filter
  const filteredOrders = orders.filter((o) => {
    const q = globalSearch.trim().toLowerCase();
    const matchesSearch =
      !q ||
      o.orderNumber.toLowerCase().includes(q) ||
      o.customerName.toLowerCase().includes(q) ||
      o.customerPhone.includes(q) ||
      o.deliveryAddress.toLowerCase().includes(q) ||
      o.transactionId.toLowerCase().includes(q) ||
      Boolean(o.courier?.trackingCode.toLowerCase().includes(q));
    const matchesStatus =
      orderStatusFilter === 'all' ||
      (orderStatusFilter === 'courier_booked'
        ? Boolean(o.courier) && o.fulfillmentStatus !== 'delivered' && o.fulfillmentStatus !== 'cancelled'
        : o.fulfillmentStatus === orderStatusFilter);
    const matchesWeb = activeSection === 'Web Orders' ? o.source === 'Web' : true;
    return matchesSearch && matchesStatus && matchesWeb;
  });

  const selectedOrder = selectedOrderId
    ? orders.find((o) => o.id === selectedOrderId) ||
      firestoreLiveOrders.find((o) => o.id === selectedOrderId) ||
      null
    : null;
  const activeScannedOrder = scannedOrder
    ? orders.find((o) => o.id === scannedOrder.id) || scannedOrder
    : null;

  const lowStockAlertProducts = products.filter(
    (p) => p.trackStock !== false && p.stock < 5
  );
  const lowStockOnlyCount = lowStockAlertProducts.filter((p) => p.stock > 0).length;

  // Hourly SVG path calculation
  const hourlySeries = analytics?.hourlySeries || [];
  const maxHourly = Math.max(4, ...hourlySeries.map((h) => Math.max(h.today, h.yesterday)));
  const buildPolyline = (values: number[], width: number, height: number) => {
    if (values.length === 0) return '';
    return values
      .map((val, idx) => {
        const x = (idx / Math.max(1, values.length - 1)) * width;
        const y = height - (val / maxHourly) * height;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  };

  return (
    <div className={`${darkMode ? 'dark admin-dark' : ''} w-full max-w-full min-h-screen flex bg-[#f8f9fb] dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-x-hidden`}>
      {/* Mobile Sidebar Drawer */}
      {mobileSidebarOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/40"
            onClick={() => setMobileSidebarOpen(false)}
          />
          <aside className="relative z-10 w-64 max-w-[80vw] bg-[#fcfcfd] dark:bg-slate-900 h-full border-r border-slate-200 dark:border-slate-800 flex flex-col justify-between overflow-y-auto">
            <div>
              <div className="h-14 px-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-7 h-7 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-800 flex items-center justify-center shrink-0">
                    <Store className="w-4 h-4 text-slate-700 dark:text-slate-300" />
                  </div>
                  <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                    {settings?.storeName || 'Classy Cases'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileSidebarOpen(false)}
                  className="p-1.5 rounded-md text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="Close navigation"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-3 space-y-5">
                <div>
                  <div className="px-2.5 text-[11px] font-medium text-slate-400 dark:text-slate-500 mb-1.5">Operations</div>
                  <nav className="space-y-0.5">
                    {operationsNav.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => {
                          if (item.label === 'Customers') setSelectedCustomerId(null);
                          setActiveSection(item.label);
                          setMobileSidebarOpen(false);
                        }}
                        className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs transition-colors ${
                          activeSection === item.label
                            ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-semibold'
                            : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 truncate">
                          {item.icon}
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.badge !== undefined && (
                          <span className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                            {item.badge}
                          </span>
                        )}
                      </button>
                    ))}
                  </nav>
                </div>
                <div>
                  <div className="px-2.5 text-[11px] font-medium text-slate-400 dark:text-slate-500 mb-1.5">Inventory</div>
                  <nav className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveSection('Products');
                        setProductEditorOpen(false);
                        setMobileSidebarOpen(false);
                      }}
                      className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                        activeSection === 'Products'
                          ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-semibold'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Box className="w-4 h-4 shrink-0" />
                        <span className="truncate">Products</span>
                      </span>
                      {lowStockAlertProducts.length > 0 && (
                        <span
                          title={`${lowStockAlertProducts.length} product(s) below 5 units`}
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[10px] font-bold tabular-nums shrink-0"
                        >
                          <AlertTriangle className="w-2.5 h-2.5 text-amber-600 dark:text-amber-400" />
                          {lowStockAlertProducts.length}
                        </span>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setActiveSection('Import Product');
                        setProductEditorOpen(false);
                        setMobileSidebarOpen(false);
                      }}
                      className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                        activeSection === 'Import Product'
                          ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-semibold'
                          : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                      }`}
                    >
                      <CloudUpload className="w-4 h-4" />
                      <span className="truncate">Import Product</span>
                    </button>

                    <div>
                      <button
                        type="button"
                        onClick={() => setCatalogMenuOpen((v) => !v)}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
                      >
                        <span className="flex items-center gap-2.5">
                          <FolderOpen className="w-4 h-4" />
                          <span>Catalog</span>
                        </span>
                        <ChevronDown
                          className={`w-3.5 h-3.5 text-slate-400 dark:text-slate-500 transition-transform ${
                            catalogMenuOpen ? '' : '-rotate-90'
                          }`}
                        />
                      </button>
                      {catalogMenuOpen && (
                        <div className="ml-3.5 pl-2.5 border-l border-slate-200 dark:border-slate-800 mt-0.5 space-y-0.5">
                          {catalogSubNav.map((sub) => (
                            <button
                              key={sub.section}
                              type="button"
                              onClick={() => {
                                setActiveSection(sub.section);
                                setProductEditorOpen(false);
                                setMobileSidebarOpen(false);
                              }}
                              className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                                activeSection === sub.section
                                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold'
                                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                              }`}
                            >
                              {sub.icon}
                              <span className="truncate">{sub.label}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <button
                        type="button"
                        onClick={() => setStockToolsMenuOpen((v) => !v)}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
                      >
                        <span className="flex items-center gap-2.5">
                          <Wrench className="w-4 h-4" />
                          <span>Stock Tools</span>
                        </span>
                        <ChevronDown
                          className={`w-3.5 h-3.5 text-slate-400 dark:text-slate-500 transition-transform ${
                            stockToolsMenuOpen ? '' : '-rotate-90'
                          }`}
                        />
                      </button>
                      {stockToolsMenuOpen && (
                        <div className="ml-3.5 pl-2.5 border-l border-slate-200 dark:border-slate-800 mt-0.5 space-y-0.5">
                          {stockToolsSubNav.map((sub) => (
                            <button
                              key={sub.section}
                              type="button"
                              onClick={() => {
                                setActiveSection(sub.section);
                                setProductEditorOpen(false);
                                setMobileSidebarOpen(false);
                              }}
                              className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                                activeSection === sub.section
                                  ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold'
                                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                              }`}
                            >
                              {sub.icon}
                              <span className="truncate">{sub.label}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </nav>
                </div>
                <div>
                  <div className="px-2.5 text-[11px] font-medium text-slate-400 dark:text-slate-500 mb-1.5">Accounting</div>
                  <nav className="space-y-0.5">
                    {accountingNav.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => {
                          setActiveSection(item.label);
                          setProductEditorOpen(false);
                          setMobileSidebarOpen(false);
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                          activeSection === item.label
                            ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-semibold'
                            : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          {item.icon}
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.hasSubmenu && <ChevronRight className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />}
                      </button>
                    ))}
                  </nav>
                </div>
                <div>
                  <div className="px-2.5 text-[11px] font-medium text-slate-400 dark:text-slate-500 mb-1.5">Reports</div>
                  <nav className="space-y-0.5">
                    {reportsNav.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => {
                          setActiveSection(item.label);
                          setProductEditorOpen(false);
                          setMobileSidebarOpen(false);
                        }}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                          activeSection === item.label
                            ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-semibold'
                            : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          {item.icon}
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.hasSubmenu && <ChevronRight className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />}
                      </button>
                    ))}
                  </nav>
                </div>
              </div>
            </div>
            <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-1">
              <button
                type="button"
                onClick={() => {
                  setSettingsInitialTab('Hero Video');
                  setActiveSection('Settings');
                  setMobileSidebarOpen(false);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100"
              >
                <Film className="w-4 h-4" />
                <span>Hero Video</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSettingsInitialTab('General');
                  setActiveSection('Settings');
                  setMobileSidebarOpen(false);
                }}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100"
              >
                <Settings className="w-4 h-4" />
                <span>Settings</span>
              </button>
              <button
                type="button"
                onClick={onBackToStore}
                className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/20"
              >
                <Store className="w-4 h-4" />
                <span>View Live Storefront</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Left Sidebar matching Screenshot 2 */}
      <aside className="w-60 bg-[#fcfcfd] dark:bg-slate-900 border-r border-slate-200 dark:border-slate-800 hidden lg:flex flex-col justify-between shrink-0">
        <div>
          {/* Store Switcher */}
          <div className="h-14 px-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-800 flex items-center justify-center shrink-0">
                <Store className="w-4 h-4 text-slate-700 dark:text-slate-300" />
              </div>
              <span className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                {settings?.storeName || 'Classy Cases'}
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
            </div>
            <button
              type="button"
              onClick={onBackToStore}
              title="Back to Storefront"
              className="p-1.5 rounded-md text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Store className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-3 space-y-5">
            {/* Operations */}
            <div>
              <div className="px-2.5 text-[11px] font-medium text-slate-400 dark:text-slate-500 mb-1.5">Operations</div>
              <nav className="space-y-0.5">
                {operationsNav.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => {
                      if (item.label === 'Customers') setSelectedCustomerId(null);
                      setActiveSection(item.label);
                      setProductEditorOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-2.5 py-2 rounded-lg text-xs transition-colors ${
                      activeSection === item.label
                        ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-semibold'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      {item.icon}
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.badge !== undefined && (
                      <span className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 tabular-nums">
                        {item.badge}
                      </span>
                    )}
                  </button>
                ))}
              </nav>
            </div>

            {/* Inventory */}
            <div>
              <div className="px-2.5 text-[11px] font-medium text-slate-400 dark:text-slate-500 mb-1.5">Inventory</div>
              <nav className="space-y-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setActiveSection('Products');
                    setProductEditorOpen(false);
                  }}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                    activeSection === 'Products'
                      ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-semibold'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Box className="w-4 h-4 shrink-0" />
                    <span className="truncate">Products</span>
                  </span>
                  {lowStockAlertProducts.length > 0 && (
                    <span
                      title={`${lowStockAlertProducts.length} product(s) below 5 units`}
                      className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[10px] font-bold tabular-nums shrink-0"
                    >
                      <AlertTriangle className="w-2.5 h-2.5 text-amber-600 dark:text-amber-400" />
                      {lowStockAlertProducts.length}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setActiveSection('Import Product');
                    setProductEditorOpen(false);
                  }}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                    activeSection === 'Import Product'
                      ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-semibold'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <CloudUpload className="w-4 h-4" />
                  <span className="truncate">Import Product</span>
                </button>

                <div>
                  <button
                    type="button"
                    onClick={() => setCatalogMenuOpen((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
                  >
                    <span className="flex items-center gap-2.5">
                      <FolderOpen className="w-4 h-4" />
                      <span>Catalog</span>
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-slate-400 dark:text-slate-500 transition-transform ${
                        catalogMenuOpen ? '' : '-rotate-90'
                      }`}
                    />
                  </button>
                  {catalogMenuOpen && (
                    <div className="ml-3.5 pl-2.5 border-l border-slate-200 dark:border-slate-800 mt-0.5 space-y-0.5">
                      {catalogSubNav.map((sub) => (
                        <button
                          key={sub.section}
                          type="button"
                          onClick={() => {
                            setActiveSection(sub.section);
                            setProductEditorOpen(false);
                          }}
                          className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                            activeSection === sub.section
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold'
                              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                          }`}
                        >
                          {sub.icon}
                          <span className="truncate">{sub.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => setStockToolsMenuOpen((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100 transition-colors"
                  >
                    <span className="flex items-center gap-2.5">
                      <Wrench className="w-4 h-4" />
                      <span>Stock Tools</span>
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-slate-400 dark:text-slate-500 transition-transform ${
                        stockToolsMenuOpen ? '' : '-rotate-90'
                      }`}
                    />
                  </button>
                  {stockToolsMenuOpen && (
                    <div className="ml-3.5 pl-2.5 border-l border-slate-200 dark:border-slate-800 mt-0.5 space-y-0.5">
                      {stockToolsSubNav.map((sub) => (
                        <button
                          key={sub.section}
                          type="button"
                          onClick={() => {
                            setActiveSection(sub.section);
                            setProductEditorOpen(false);
                          }}
                          className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                            activeSection === sub.section
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold'
                              : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                          }`}
                        >
                          {sub.icon}
                          <span className="truncate">{sub.label}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </nav>
            </div>

            {/* Accounting */}
            <div>
              <div className="px-2.5 text-[11px] font-medium text-slate-400 dark:text-slate-500 mb-1.5">Accounting</div>
              <nav className="space-y-0.5">
                {accountingNav.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => {
                      setActiveSection(item.label);
                      setProductEditorOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                      activeSection === item.label
                        ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-semibold'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      {item.icon}
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.hasSubmenu && <ChevronRight className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />}
                  </button>
                ))}
              </nav>
            </div>

            {/* Reports */}
            <div>
              <div className="px-2.5 text-[11px] font-medium text-slate-400 dark:text-slate-500 mb-1.5">Reports</div>
              <nav className="space-y-0.5">
                {reportsNav.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => {
                      setActiveSection(item.label);
                      setProductEditorOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs transition-colors ${
                      activeSection === item.label
                        ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-semibold'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      {item.icon}
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.hasSubmenu && <ChevronRight className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />}
                  </button>
                ))}
              </nav>
            </div>
          </div>
        </div>

        {/* Bottom Links */}
        <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-1">
          <button
            type="button"
            onClick={() => {
              setSettingsInitialTab('Hero Video');
              setActiveSection('Settings');
            }}
            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100"
          >
            <Film className="w-4 h-4" />
            <span>Hero Video</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSettingsInitialTab('General');
              setActiveSection('Settings');
            }}
            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100"
          >
            <Settings className="w-4 h-4" />
            <span>Settings</span>
          </button>
          <button
            type="button"
            onClick={onBackToStore}
            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/20"
          >
            <Store className="w-4 h-4" />
            <span>View Live Storefront</span>
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 w-full flex flex-col min-w-0">
        {/* Top Bar matching Screenshot 2 */}
        <header className="h-14 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-6 flex items-center justify-between gap-2 sm:gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-2 text-xs sm:text-sm min-w-0">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open admin menu"
              className="lg:hidden p-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>
            <span className="text-slate-500 dark:text-slate-400 hidden sm:inline">Home</span>
            <span className="text-slate-400 dark:text-slate-500 hidden sm:inline">›</span>
            {activeSection === 'Products' && productEditorOpen ? (
              <button
                type="button"
                onClick={() => {
                  setProductEditorOpen(false);
                  setEditingProduct(null);
                }}
                className="font-semibold text-slate-900 dark:text-slate-100 hover:text-indigo-600 truncate"
              >
                Products
              </button>
            ) : (
              <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                {activeSection === 'Catalog Categories' ? 'Categories' : activeSection}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <div className="hidden md:flex items-center bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-1.5 w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 mr-2 shrink-0" />
              <input
                type="text"
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder="Search orders, customers..."
                className="bg-transparent text-xs w-full focus:outline-none"
              />
              <span className="text-[10px] text-slate-400 dark:text-slate-500 font-mono shrink-0">⌘K</span>
            </div>

            <button
              type="button"
              onClick={onBackToStore}
              title="View Storefront"
              className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center hover:bg-indigo-100 dark:hover:bg-indigo-500/25"
            >
              <Store className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={toggleDarkMode}
              title={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 flex items-center justify-center hover:bg-slate-50 dark:hover:bg-slate-800/70"
            >
              {darkMode ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={() => setActiveSection('Settings')}
              title="Store Settings"
              className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 flex items-center justify-center hover:bg-slate-50 dark:hover:bg-slate-800/70"
            >
              <Settings className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={openAddProduct}
              title="Add New Product"
              className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 flex items-center justify-center hover:bg-slate-50 dark:hover:bg-slate-800/70"
            >
              <Plus className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setActivityDrawerOpen((prev) => !prev)}
              title="Recent Customer Activity & Live Notifications"
              aria-label="Open Recent Customer Activity sidebar"
              className={`w-8 h-8 rounded-lg border flex items-center justify-center relative cursor-pointer transition-colors ${
                activityDrawerOpen
                  ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-500/20 text-indigo-600 dark:text-indigo-300'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70'
              }`}
            >
              <Bell className="w-4 h-4" />
              {unreadActivityIds.size > 0 ? (
                <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full bg-indigo-600 text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {unreadActivityIds.size > 9 ? '9+' : unreadActivityIds.size}
                </span>
              ) : (
                (analytics?.needsAttentionOrders.length || 0) > 0 && (
                  <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-amber-500 text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                    {analytics?.needsAttentionOrders.length}
                  </span>
                )
              )}
            </button>

            <div className="w-8 h-8 rounded-full bg-indigo-100 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 font-bold text-xs flex items-center justify-center">
              ME
            </div>

            <button
              type="button"
              onClick={handleAdminLogout}
              title="Sign out of Admin"
              aria-label="Sign out of Admin"
              className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-400 flex items-center justify-center hover:bg-rose-50 dark:hover:bg-rose-500/20 hover:text-rose-600 dark:hover:text-rose-400 hover:border-rose-200 dark:hover:border-rose-500/40 cursor-pointer transition-colors"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Mobile Quick Nav */}
        <div className="lg:hidden bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 py-2 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {(['Dashboard', 'Orders', 'Products', 'Point of Sale', 'Settings'] as AdminSection[]).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => {
                setActiveSection(tab);
                setProductEditorOpen(false);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 ${
                activeSection === tab ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        {/* Viewport Content */}
        <main className="flex-1 w-full min-w-0 p-4 sm:p-6 overflow-y-auto overflow-x-hidden">
          <div className="w-full min-w-0 max-w-7xl mx-auto space-y-5">
            {overviewError && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 flex items-center justify-between gap-3 text-xs text-rose-700 dark:text-rose-300">
                <span className="font-medium">{overviewError}</span>
                <button
                  type="button"
                  onClick={() => {
                    setOverviewError('');
                  }}
                  className="p-1 rounded hover:bg-rose-100 dark:hover:bg-rose-500/25 shrink-0"
                  aria-label="Dismiss error"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
            {adminToken &&
              !firebaseAuthLoading &&
              (!isVerifiedAdminFirebaseUser(firebaseUser, settings?.email) ||
                cloudSyncWarning) && (
                <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-200">
                  <div className="flex items-start gap-2.5 min-w-0 flex-1">
                    <Cloud className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-semibold">
                        {!isVerifiedAdminFirebaseUser(firebaseUser, settings?.email)
                          ? 'Cloud Sync requires Admin Google sign-in'
                          : 'Cloud Sync notice'}
                      </div>
                      <p className="text-[11px] text-amber-800/90 dark:text-amber-300/90">
                        {cloudSyncWarning ||
                          'Your changes are saved on this browser/server, but new devices will show old data until you connect your Admin Google account and sync to Firebase.'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={cloudSyncBusy}
                      onClick={() => void handleConnectGoogleAndSyncCloud()}
                      className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      {cloudSyncBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <CloudUpload className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {!isVerifiedAdminFirebaseUser(firebaseUser, settings?.email)
                          ? 'Connect Google & Sync Cloud'
                          : 'Retry Cloud Sync'}
                      </span>
                    </button>
                    {isVerifiedAdminFirebaseUser(firebaseUser, settings?.email) &&
                      cloudSyncWarning && (
                        <button
                          type="button"
                          onClick={() => setCloudSyncWarning('')}
                          className="p-1 rounded hover:bg-amber-100 dark:hover:bg-amber-500/20"
                          aria-label="Dismiss sync notice"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                  </div>
                </div>
              )}
            {/* DASHBOARD VIEW (Screenshot 2) */}
            {activeSection === 'Dashboard' && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Dashboard</h1>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">All orders · Today</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setActiveSection('Orders')}
                      className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 inline-flex items-center gap-1.5"
                    >
                      <Filter className="w-3.5 h-3.5" />
                      <span>Filters</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => adminToken && fetchOverview(adminToken)}
                      className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70"
                      title="Refresh dashboard"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${dataLoading ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                </div>

                {/* 4 KPI Stat Cards */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
                        <span>Orders</span>
                        <HelpCircle className="w-3 h-3 text-slate-400 dark:text-slate-500" />
                      </div>
                      <div className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
                        {analytics?.totalOrders ?? 0}
                      </div>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center">
                      <Box className="w-5 h-5" />
                    </div>
                  </div>

                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
                        <span>Booked sales</span>
                        <HelpCircle className="w-3 h-3 text-slate-400 dark:text-slate-500" />
                      </div>
                      <div className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
                        ৳{analytics?.bookedSales ?? 0}
                      </div>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-amber-50 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center">
                      <Clock className="w-5 h-5" />
                    </div>
                  </div>

                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
                        <span>Delivered sales</span>
                        <HelpCircle className="w-3 h-3 text-slate-400 dark:text-slate-500" />
                      </div>
                      <div className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
                        ৳{analytics?.deliveredSales ?? 0}
                      </div>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                      <DollarSign className="w-5 h-5" />
                    </div>
                  </div>

                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex items-center justify-between">
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
                        <span>Estimate from orders</span>
                        <HelpCircle className="w-3 h-3 text-slate-400 dark:text-slate-500" />
                      </div>
                      <div className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
                        ৳{analytics?.estimateFromOrders ?? 0}
                      </div>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-cyan-50 dark:bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 flex items-center justify-center">
                      <TrendingUp className="w-5 h-5" />
                    </div>
                  </div>
                </div>

                {/* Customer Overview (Live Store Customers) */}
                <AdminCustomerOverviewSection
                  customers={serverCustomers}
                  loading={dataLoading}
                  onRefresh={() => adminToken && void fetchOverview(adminToken)}
                  onOpenCustomers={() => {
                    setSelectedCustomerId(null);
                    setActiveSection('Customers');
                  }}
                />

                {/* Recent Customer Activity (Live Store Registrations & Orders) */}
                <AdminRecentActivityPanel
                  events={mergedActivityEvents}
                  unreadIds={unreadActivityIds}
                  firebaseConnected={Boolean(
                    firebaseUser && isVerifiedAdminFirebaseUser(firebaseUser, settings?.email)
                  )}
                  loading={activityLoading}
                  errorMessage={
                    firebaseUser && isVerifiedAdminFirebaseUser(firebaseUser, settings?.email)
                      ? activityError
                      : ''
                  }
                  lastSyncedAt={activityLastSyncedAt}
                  onSelectEvent={handleSelectActivityEvent}
                  onMarkAllRead={handleMarkAllActivityRead}
                  onOpenSidebar={() => setActivityDrawerOpen(true)}
                />

                {/* Middle Row: Needs attention + Order Volume */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Needs attention</h2>
                      {lowStockAlertProducts.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setActiveSection('Products')}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-200 text-[10px] font-semibold hover:bg-amber-100 transition-colors"
                        >
                          <AlertTriangle className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                          <span>
                            {lowStockOnlyCount > 0 ? `${lowStockOnlyCount} Low Stock` : `${lowStockAlertProducts.length} Stock Alert`}
                          </span>
                        </button>
                      )}
                    </div>
                    {(analytics?.needsAttentionOrders.length || 0) === 0 && lowStockAlertProducts.length === 0 ? (
                      <div className="flex-1 flex flex-col items-center justify-center py-14 text-center">
                        <div className="w-10 h-10 rounded-full bg-emerald-50 dark:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mb-3">
                          <CheckCircle2 className="w-5 h-5" />
                        </div>
                        <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">All caught up</p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Nothing is waiting for you right now.</p>
                      </div>
                    ) : (
                      <div className="mt-4 space-y-2.5 max-h-64 overflow-y-auto">
                        {lowStockAlertProducts.map((prod) => (
                          <div
                            key={`low-${prod.id}`}
                            className="p-3 rounded-lg border border-amber-200 dark:border-amber-500/30 bg-amber-50/50 dark:bg-amber-500/10 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0 flex items-center gap-2.5">
                              <img
                                src={prod.image}
                                alt={prod.title}
                                referrerPolicy="no-referrer"
                                className="w-8 h-8 rounded-md object-cover border border-amber-200 dark:border-amber-500/30 shrink-0 bg-white dark:bg-slate-900"
                              />
                              <div className="min-w-0">
                                <button
                                  type="button"
                                  onClick={() => openEditProduct(prod)}
                                  className="text-xs font-semibold text-slate-900 dark:text-slate-100 hover:text-indigo-600 truncate block text-left w-full"
                                >
                                  {prod.title}
                                </button>
                                <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                  {prod.stock <= 0 ? (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-[10px] font-semibold">
                                      Out of Stock
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-200 text-[10px] font-semibold">
                                      <AlertTriangle className="w-2.5 h-2.5 text-amber-600 dark:text-amber-400" />
                                      Low Stock
                                    </span>
                                  )}
                                  <span className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                                    {prod.stock} left
                                  </span>
                                </div>
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleQuickStockChange(prod, 5)}
                              className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-500/40 text-amber-800 dark:text-amber-200 text-[11px] font-semibold hover:bg-amber-100 shrink-0"
                            >
                              +5 Restock
                            </button>
                          </div>
                        ))}
                        {analytics?.needsAttentionOrders.map((ord) => (
                          <div
                            key={ord.id}
                            className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/50 flex items-center justify-between gap-2"
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedOrderId(ord.id)}
                              className="min-w-0 text-left hover:text-indigo-600 dark:hover:text-indigo-400"
                            >
                              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                                #{ord.orderNumber} · {ord.customerName}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                ৳{ord.total} · {ord.paymentMethod.toUpperCase()} ({ord.paymentStatus})
                              </div>
                            </button>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => setSelectedOrderId(ord.id)}
                                className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 text-[11px] font-semibold hover:border-indigo-400"
                              >
                                View / Book
                              </button>
                              <button
                                type="button"
                                onClick={() => handleUpdateOrderStatus(ord.id, 'shipped')}
                                className="px-2.5 py-1 rounded-md bg-indigo-600 text-white text-[11px] font-semibold hover:bg-indigo-700"
                              >
                                Ship
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Order Volume</h2>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          Placed vs now shipped or delivered · all statuses · Today
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="text-center px-3 py-1">
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Placed</div>
                          <div className="text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                            {analytics?.placedCount ?? 0}
                          </div>
                        </div>
                        <div className="text-center px-3 py-1 rounded-lg border border-slate-200 dark:border-slate-800">
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">Shipped / delivered</div>
                          <div className="text-sm font-bold text-slate-900 dark:text-slate-100 tabular-nums">
                            {analytics?.shippedOrDeliveredCount ?? 0}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="mt-6">
                      <div className="flex gap-4">
                        <div className="flex flex-col justify-between text-[10px] text-slate-400 dark:text-slate-500 tabular-nums h-44 py-1">
                          <span>{Math.max(4, analytics?.placedCount ?? 0)}</span>
                          <span>{Math.max(3, Math.ceil((analytics?.placedCount ?? 0) * 0.75))}</span>
                          <span>{Math.max(2, Math.ceil((analytics?.placedCount ?? 0) * 0.5))}</span>
                          <span>{Math.max(1, Math.ceil((analytics?.placedCount ?? 0) * 0.25))}</span>
                          <span>0</span>
                        </div>
                        <div className="flex-1 flex flex-col justify-end">
                          <div className="h-44 border-b border-slate-200 dark:border-slate-800 flex items-end justify-center gap-10 pb-0">
                            <div className="flex flex-col items-center gap-1">
                              <div
                                style={{
                                  height: `${Math.min(
                                    160,
                                    Math.max(4, ((analytics?.placedCount ?? 0) / Math.max(4, analytics?.placedCount ?? 1)) * 150)
                                  )}px`,
                                }}
                                className="w-10 rounded-t-md bg-indigo-500 transition-all"
                              />
                            </div>
                            <div className="flex flex-col items-center gap-1">
                              <div
                                style={{
                                  height: `${Math.min(
                                    160,
                                    Math.max(
                                      4,
                                      ((analytics?.shippedOrDeliveredCount ?? 0) /
                                        Math.max(4, analytics?.placedCount ?? 1)) *
                                        150
                                    )
                                  )}px`,
                                }}
                                className="w-10 rounded-t-md bg-orange-500 transition-all"
                              />
                            </div>
                          </div>
                          <div className="text-[10px] text-slate-400 dark:text-slate-500 text-center mt-2">
                            {analytics?.orderVolumeSeries[0]?.label || 'Today'}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center justify-center gap-5 mt-3 text-[11px] text-slate-600 dark:text-slate-400">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-indigo-500" />
                          Placed
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-orange-500" />
                          Now shipped / delivered
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Row 3: Hourly Web Orders + Web Order Report */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                  <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                          <span>Hourly Web Orders</span>
                          <HelpCircle className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                        </h2>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          {new Date().toISOString().slice(0, 10)} vs yesterday
                        </p>
                      </div>
                      <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/60 p-0.5 text-xs">
                        {(['Combined', 'Today', 'Yesterday'] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => setHourlyMode(mode)}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                              hourlyMode === mode ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs' : 'text-slate-600 dark:text-slate-400'
                            }`}
                          >
                            {mode}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="mt-5">
                      <div className="flex gap-3">
                        <div className="flex flex-col justify-between text-[10px] text-slate-400 dark:text-slate-500 tabular-nums h-40">
                          <span>{maxHourly}</span>
                          <span>{Math.round(maxHourly * 0.75)}</span>
                          <span>{Math.round(maxHourly * 0.5)}</span>
                          <span>{Math.round(maxHourly * 0.25)}</span>
                          <span>0</span>
                        </div>
                        <div className="flex-1">
                          <svg viewBox="0 0 600 160" className="w-full h-40 overflow-visible">
                            <line x1="0" y1="160" x2="600" y2="160" className="stroke-slate-200 dark:stroke-slate-800" strokeWidth="1" />
                            {(hourlyMode === 'Combined' || hourlyMode === 'Yesterday') && (
                              <polyline
                                fill="none"
                                stroke="#94a3b8"
                                strokeWidth="2"
                                strokeDasharray="4 4"
                                points={buildPolyline(
                                  hourlySeries.map((h) => h.yesterday),
                                  600,
                                  160
                                )}
                              />
                            )}
                            {(hourlyMode === 'Combined' || hourlyMode === 'Today') && (
                              <polyline
                                fill="none"
                                stroke="#6366f1"
                                strokeWidth="2.5"
                                points={buildPolyline(
                                  hourlySeries.map((h) => h.today),
                                  600,
                                  160
                                )}
                              />
                            )}
                          </svg>
                          <div className="flex justify-between text-[10px] text-slate-400 dark:text-slate-500 mt-1.5">
                            {hourlySeries.map((h) => (
                              <span key={h.label}>{h.label}</span>
                            ))}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center justify-center gap-5 mt-3 text-[11px] text-slate-600 dark:text-slate-400">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-3 h-0.5 bg-indigo-500" />
                          Today
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-3 h-0.5 border-t-2 border-dashed border-slate-400" />
                          Yesterday
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Web Order Report</h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">All statuses · Today</p>
                    {orders.filter((o) => o.source === 'Web').length === 0 ? (
                      <div className="flex-1 flex flex-col items-center justify-center py-12 text-center">
                        <div className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 flex items-center justify-center mb-2">
                          <BarChart3 className="w-4 h-4" />
                        </div>
                        <p className="text-xs font-medium text-slate-600 dark:text-slate-400">No data available</p>
                      </div>
                    ) : (
                      <div className="mt-4 space-y-2.5">
                        {(['bkash', 'nagad', 'card', 'cod'] as const).map((method) => {
                          const subset = orders.filter((o) => o.source === 'Web' && o.paymentMethod === method);
                          if (subset.length === 0) return null;
                          const sum = subset.reduce((a, b) => a + b.total, 0);
                          return (
                            <div
                              key={method}
                              className="flex items-center justify-between text-xs py-2 border-b border-slate-100 dark:border-slate-800 last:border-0"
                            >
                              <span className="uppercase font-semibold text-slate-700 dark:text-slate-300">{method}</span>
                              <span className="tabular-nums text-slate-900 dark:text-slate-100 font-medium">
                                {subset.length} orders · ৳{sum}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* Row 4: Top Products + Orders by Source */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Top Products</h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">All · Today</p>
                    {(analytics?.topProducts.length || 0) === 0 ? (
                      <div className="py-12 text-center">
                        <div className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 flex items-center justify-center mx-auto mb-2">
                          <Box className="w-4 h-4" />
                        </div>
                        <p className="text-xs font-medium text-slate-600 dark:text-slate-400">No data available</p>
                      </div>
                    ) : (
                      <div className="mt-4 space-y-3">
                        {analytics?.topProducts.map((tp) => (
                          <div key={tp.productId} className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <img
                                src={tp.image}
                                alt={tp.title}
                                referrerPolicy="no-referrer"
                                className="w-9 h-9 rounded-lg object-cover border border-slate-200 dark:border-slate-800 shrink-0"
                              />
                              <span className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate">{tp.title}</span>
                            </div>
                            <div className="text-right shrink-0">
                              <div className="text-xs font-bold text-slate-900 dark:text-slate-100 tabular-nums">৳{tp.revenue}</div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">{tp.unitsSold} sold</div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <div className="flex items-center justify-between">
                      <div>
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                          <span>Orders by Source</span>
                          <HelpCircle className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                        </h2>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">All · Today</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveSection('Orders')}
                        className="text-xs font-semibold text-slate-700 dark:text-slate-300 hover:text-indigo-600"
                      >
                        View Report
                      </button>
                    </div>
                    {(analytics?.ordersBySource.length || 0) === 0 ? (
                      <div className="py-12 text-center">
                        <div className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 flex items-center justify-center mx-auto mb-2">
                          <BarChart3 className="w-4 h-4" />
                        </div>
                        <p className="text-xs font-medium text-slate-600 dark:text-slate-400">No data available</p>
                      </div>
                    ) : (
                      <div className="mt-4 space-y-2.5">
                        {analytics?.ordersBySource.map((src) => (
                          <div key={src.source} className="flex items-center justify-between text-xs py-2 border-b border-slate-100 dark:border-slate-800 last:border-0">
                            <span className="font-semibold text-slate-800 dark:text-slate-200">{src.source}</span>
                            <span className="tabular-nums text-slate-600 dark:text-slate-400">
                              {src.count} orders · <strong className="text-slate-900 dark:text-slate-100">৳{src.total}</strong>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Row 5: Sales by marketing channel */}
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <span>Sales by marketing channel</span>
                    <HelpCircle className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">All · Today</p>
                  {(analytics?.salesByChannel.length || 0) === 0 ? (
                    <div className="py-12 text-center">
                      <div className="w-9 h-9 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 flex items-center justify-center mx-auto mb-2">
                        <BarChart3 className="w-4 h-4" />
                      </div>
                      <p className="text-xs font-medium text-slate-600 dark:text-slate-400">No data available</p>
                    </div>
                  ) : (
                    <div className="mt-4 space-y-2.5">
                      {analytics?.salesByChannel.map((ch) => (
                        <div key={ch.channel} className="flex items-center justify-between text-xs py-2 border-b border-slate-100 dark:border-slate-800 last:border-0">
                          <span className="font-semibold text-slate-800 dark:text-slate-200">{ch.channel}</span>
                          <span className="tabular-nums text-slate-600 dark:text-slate-400">
                            {ch.count} orders · <strong className="text-slate-900 dark:text-slate-100">৳{ch.total}</strong>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}

            {/* PRODUCTS VIEW & ADD/EDIT PRODUCT EDITOR */}
            {activeSection === 'Products' &&
              (productEditorOpen ? (
                <AdminProductEditor
                  key={
                    editingProduct?.id ||
                    (prefillProductCategories
                      ? `new-${prefillProductCategories.mainCategory}-${prefillProductCategories.alsoShowIn.join(',')}`
                      : 'new')
                  }
                  editingProduct={editingProduct}
                  initialMainCategory={prefillProductCategories?.mainCategory}
                  initialAlsoShowIn={prefillProductCategories?.alsoShowIn}
                  categories={categories}
                  presetImages={PRESET_PRODUCT_IMAGES}
                  saving={productSaving}
                  onCancel={() => {
                    setProductSaving(false);
                    setProductEditorOpen(false);
                    setEditingProduct(null);
                    setPrefillProductCategories(null);
                  }}
                  onSave={handleSaveProduct}
                  onCreateCategory={handleCreateCategoryByName}
                  onViewStorefront={onBackToStore}
                />
              ) : (
                <AdminProductsView
                  products={products}
                  categories={categories}
                  orders={orders}
                  onAddProduct={openAddProduct}
                  onEditProduct={openEditProduct}
                  onToggleActive={handleToggleProductActive}
                  onQuickRestock={handleQuickStockChange}
                  onDuplicateProduct={handleDuplicateProduct}
                  onDeleteProduct={handleDeleteProduct}
                />
              ))}

            {/* CATALOG & STOCK TOOLS SUB-VIEWS */}
            {inventoryCatalogSections.includes(activeSection) && (
              <AdminInventoryCatalogViews
                section={
                  (activeSection === 'Catalog Categories'
                    ? 'Categories'
                    : activeSection) as InventoryCatalogSection
                }
                products={products}
                categories={categories}
                shippingClasses={settings?.deliverySettings?.shippingClasses?.map((c) => c.name)}
                onQuickStockChange={handleQuickStockChange}
                onCreateCategory={handleCreateCategoryByName}
                onUpdateCategory={handleUpdateCategory}
                onDeleteCategory={handleDeleteCategory}
                onReorderCategories={handleReorderCategories}
                onAssignProductsToCategory={handleAssignProductsToCategory}
                onNewProductInCategory={handleNewProductInCategory}
                onCreateProduct={handleCreateImportedProduct}
                onEditProduct={openEditProduct}
              />
            )}

            {/* ORDERS / WEB ORDERS VIEW */}
            {(activeSection === 'Orders' || activeSection === 'Web Orders') && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">{activeSection}</h1>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Click any order to view full customer address, models, verify payment, print slip, and book courier dispatch
                    </p>
                  </div>
                  <div className="flex items-center gap-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-1 text-xs overflow-x-auto no-scrollbar max-w-full">
                    {[
                      { id: 'all', label: 'All' },
                      { id: 'pending', label: 'Pending' },
                      { id: 'confirmed', label: 'Confirmed' },
                      { id: 'courier_booked', label: 'Courier Booked' },
                      { id: 'shipped', label: 'Shipped' },
                      { id: 'delivered', label: 'Delivered' },
                      { id: 'cancelled', label: 'Cancelled' },
                    ].map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setOrderStatusFilter(st.id)}
                        className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap shrink-0 ${
                          orderStatusFilter === st.id
                            ? 'bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  {filteredOrders.length === 0 ? (
                    <div className="py-16 text-center space-y-2">
                      <ShoppingBag className="w-8 h-8 text-slate-300 mx-auto" />
                      <p className="text-sm font-medium text-slate-700 dark:text-slate-300">No orders yet</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Orders placed on the Storefront or Point of Sale appear here immediately.
                      </p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[880px] text-left text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                          <tr>
                            <th className="py-3 px-4 font-semibold">Order</th>
                            <th className="py-3 px-4 font-semibold">Customer &amp; Address</th>
                            <th className="py-3 px-4 font-semibold">Items &amp; Models</th>
                            <th className="py-3 px-4 font-semibold">Payment</th>
                            <th className="py-3 px-4 font-semibold">Courier</th>
                            <th className="py-3 px-4 font-semibold text-right">Total</th>
                            <th className="py-3 px-4 font-semibold">Fulfillment</th>
                            <th className="py-3 px-4 font-semibold text-right">View</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {filteredOrders.map((ord) => (
                            <tr
                              key={ord.id}
                              className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                            >
                              <td className="py-3 px-4">
                                <button
                                  type="button"
                                  onClick={() => setSelectedOrderId(ord.id)}
                                  className="font-mono font-bold text-indigo-600 dark:text-indigo-400 hover:underline"
                                >
                                  #{ord.orderNumber}
                                </button>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                  {new Date(ord.createdAt).toLocaleString()}
                                </div>
                              </td>
                              <td className="py-3 px-4 max-w-[220px]">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const phoneDigits =
                                        ord.customerPhone.replace(/\D/g, '') ||
                                        ord.customerPhone.trim();
                                      const custId =
                                        ord.firebaseUid ||
                                        (phoneDigits ? `guest-${phoneDigits}` : `guest-${ord.id}`);
                                      setSelectedCustomerId(custId);
                                      setActiveSection('Customers');
                                    }}
                                    className="font-semibold text-slate-900 dark:text-slate-100 hover:text-indigo-600 dark:hover:text-indigo-400 truncate text-left cursor-pointer"
                                    title="Open customer profile"
                                  >
                                    {ord.customerName}
                                  </button>
                                  {ord.firebaseUid && (
                                    <span className="px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 text-[9px] font-bold uppercase shrink-0">
                                      Registered
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
                                  {ord.customerPhone}
                                </div>
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate" title={ord.deliveryAddress}>
                                  {ord.deliveryArea === 'outside_dhaka' ? 'Outside Dhaka' : 'Inside Dhaka'} · {ord.deliveryAddress}
                                </div>
                              </td>
                              <td className="py-3 px-4 max-w-[220px]">
                                <div className="text-slate-800 dark:text-slate-200 line-clamp-2">
                                  {ord.items
                                    .map((i) => `${i.title.slice(0, 22)} (${i.model}) ×${i.quantity}`)
                                    .join(', ')}
                                </div>
                              </td>
                              <td className="py-3 px-4">
                                <div className="font-semibold uppercase text-slate-800 dark:text-slate-200">
                                  {ord.paymentMethod}
                                </div>
                                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                                  {ord.transactionId}
                                </div>
                                <span
                                  className={`text-[11px] font-semibold ${
                                    ord.paymentStatus === 'paid'
                                      ? 'text-emerald-600 dark:text-emerald-400'
                                      : ord.paymentStatus === 'failed'
                                        ? 'text-rose-600 dark:text-rose-400'
                                        : 'text-amber-600 dark:text-amber-400'
                                  }`}
                                >
                                  {ord.paymentStatus === 'paid'
                                    ? 'Paid'
                                    : ord.paymentStatus === 'failed'
                                      ? 'Failed'
                                      : 'Pending'}
                                </span>
                              </td>
                              <td className="py-3 px-4">
                                {ord.courier ? (
                                  <div>
                                    <div className="font-semibold text-indigo-600 dark:text-indigo-400">
                                      {ord.courier.provider}
                                    </div>
                                    <div className="font-mono text-[11px] text-slate-600 dark:text-slate-300">
                                      {ord.courier.trackingCode}
                                    </div>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setSelectedOrderId(ord.id)}
                                    className="px-2 py-1 rounded border border-dashed border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:border-indigo-500 hover:text-indigo-600"
                                  >
                                    + Book Courier
                                  </button>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right font-bold tabular-nums text-slate-900 dark:text-slate-100">
                                ৳{ord.total}
                              </td>
                              <td className="py-3 px-4">
                                <select
                                  value={ord.fulfillmentStatus}
                                  onChange={(e) =>
                                    handleUpdateOrderStatus(ord.id, e.target.value as FulfillmentStatus)
                                  }
                                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs font-medium capitalize"
                                >
                                  <option value="pending">Pending</option>
                                  <option value="confirmed">Confirmed</option>
                                  <option value="shipped">Shipped</option>
                                  <option value="delivered">Delivered</option>
                                  <option value="cancelled">Cancelled</option>
                                </select>
                              </td>
                              <td className="py-3 px-4 text-right">
                                <button
                                  type="button"
                                  onClick={() => setSelectedOrderId(ord.id)}
                                  className="px-2.5 py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 font-semibold hover:bg-indigo-100 dark:hover:bg-indigo-500/25 inline-flex items-center gap-1"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>View</span>
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* INVENTORY / PURCHASES */}
            {(activeSection === 'Inventory Dashboard' || activeSection === 'Purchases') && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">{activeSection}</h1>
                    <p className="text-xs text-slate-500 dark:text-slate-400">Live inventory count and one-click stock adjustments</p>
                  </div>
                  {lowStockAlertProducts.length > 0 && (
                    <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs font-semibold">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                      <span>
                        {lowStockAlertProducts.length} product{lowStockAlertProducts.length === 1 ? '' : 's'} below 5 units
                      </span>
                    </div>
                  )}
                </div>
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[540px] text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                        <tr>
                          <th className="py-3 px-4 font-semibold">SKU</th>
                          <th className="py-3 px-4 font-semibold">Product</th>
                          <th className="py-3 px-4 font-semibold text-right">Current Stock</th>
                          <th className="py-3 px-4 font-semibold text-right">Adjust</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {products.map((p) => {
                          const isTracked = p.trackStock !== false;
                          const isOutOfStock = isTracked && p.stock <= 0;
                          const isLowStock = isTracked && p.stock > 0 && p.stock < 5;
                          return (
                            <tr key={p.id}>
                              <td className="py-3 px-4 font-mono text-slate-500 dark:text-slate-400">{p.sku}</td>
                              <td className="py-3 px-4 font-semibold text-slate-900 dark:text-slate-100">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span>{p.title}</span>
                                  {isOutOfStock ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-[10px] font-semibold">
                                      Out of Stock
                                    </span>
                                  ) : isLowStock ? (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-200 text-[10px] font-semibold">
                                      <AlertTriangle className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                                      Low Stock
                                    </span>
                                  ) : null}
                                </div>
                              </td>
                              <td
                                className={`py-3 px-4 text-right tabular-nums font-bold ${
                                  isOutOfStock
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : isLowStock
                                      ? 'text-amber-700 dark:text-amber-300'
                                      : 'text-slate-900 dark:text-slate-100'
                                }`}
                              >
                                {p.stock}
                              </td>
                              <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => handleQuickStockChange(p, -1)}
                                  className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/70"
                                >
                                  -1
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleQuickStockChange(p, 5)}
                                  className="px-2.5 py-1 rounded border border-indigo-200 dark:border-indigo-500/30 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-500/20 font-semibold"
                                >
                                  +5 Restock
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {/* POINT OF SALE */}
            {activeSection === 'Point of Sale' && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <div className="lg:col-span-7 space-y-3">
                  <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Point of Sale Counter</h1>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {products.map((p) => {
                      const isTracked = p.trackStock !== false;
                      const isOutOfStock = isTracked && p.stock <= 0;
                      const isLowStock = isTracked && p.stock > 0 && p.stock < 5;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setPosItems((prev) => {
                              const ex = prev.find((i) => i.productId === p.id);
                              if (ex) {
                                return prev.map((i) =>
                                  i.productId === p.id ? { ...i, quantity: i.quantity + 1 } : i
                                );
                              }
                              return [...prev, { productId: p.id, quantity: 1 }];
                            });
                          }}
                          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 flex items-center gap-3 text-left hover:border-indigo-400 transition-colors"
                        >
                          <img
                            src={p.image}
                            alt={p.title}
                            referrerPolicy="no-referrer"
                            className="w-12 h-12 rounded-lg object-cover shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">{p.title}</div>
                            <div className="flex items-center justify-between gap-2 mt-0.5">
                              <span className="text-xs font-bold text-indigo-600 dark:text-indigo-400 tabular-nums">৳{p.price}</span>
                              {isOutOfStock ? (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 text-[10px] font-semibold">
                                  Out of Stock
                                </span>
                              ) : isLowStock ? (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-500/15 border border-amber-200 dark:border-amber-500/30 text-amber-800 dark:text-amber-200 text-[10px] font-semibold">
                                  <AlertTriangle className="w-2.5 h-2.5 text-amber-600 dark:text-amber-400" />
                                  Low Stock ({p.stock})
                                </span>
                              ) : (
                                <span className="text-[10px] text-slate-400 dark:text-slate-500 tabular-nums">{p.stock} in stock</span>
                              )}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <form
                  onSubmit={handlePosSubmit}
                  className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4 h-fit"
                >
                  <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">POS Receipt</h2>
                  <div className="space-y-2 max-h-48 overflow-y-auto">
                    {posItems.length === 0 ? (
                      <p className="text-xs text-slate-500 dark:text-slate-400">Tap products on the left to add to POS ticket.</p>
                    ) : (
                      posItems.map((item) => {
                        const prod = products.find((p) => p.id === item.productId);
                        if (!prod) return null;
                        return (
                          <div key={item.productId} className="flex justify-between text-xs py-1.5 border-b border-slate-100 dark:border-slate-800">
                            <span className="truncate pr-2">
                              {prod.title.slice(0, 26)} × {item.quantity}
                            </span>
                            <span className="font-semibold tabular-nums">৳{prod.price * item.quantity}</span>
                          </div>
                        );
                      })
                    )}
                  </div>

                  <div className="space-y-2.5 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <input
                      type="text"
                      value={posCustomer}
                      onChange={(e) => setPosCustomer(e.target.value)}
                      placeholder="Customer Name (optional)"
                      className="w-full px-3 py-2 text-xs border border-slate-200 dark:border-slate-800 rounded-lg"
                    />
                    <input
                      type="tel"
                      value={posPhone}
                      onChange={(e) => setPosPhone(e.target.value)}
                      placeholder="Phone Number (optional)"
                      className="w-full px-3 py-2 text-xs border border-slate-200 dark:border-slate-800 rounded-lg"
                    />
                    <select
                      value={posMethod}
                      onChange={(e) => setPosMethod(e.target.value as 'cod' | 'bkash' | 'nagad' | 'card')}
                      className="w-full px-3 py-2 text-xs border border-slate-200 dark:border-slate-800 rounded-lg bg-white dark:bg-slate-900"
                    >
                      <option value="cod">Cash Counter</option>
                      <option value="bkash">bKash</option>
                      <option value="nagad">Nagad</option>
                      <option value="card">Card</option>
                    </select>
                  </div>

                  {posMsg && <p className="text-xs font-medium text-emerald-700 dark:text-emerald-300">{posMsg}</p>}

                  <button
                    type="submit"
                    disabled={posItems.length === 0}
                    className="w-full py-2.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
                  >
                    Complete POS Sale
                  </button>
                </form>
              </div>
            )}

            {/* ORDER SCAN */}
            {activeSection === 'Order Scan' && (
              <div className="max-w-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
                <div className="flex items-center gap-2">
                  <QrCode className="w-5 h-5 text-indigo-600 dark:text-indigo-400" />
                  <h1 className="text-lg font-bold text-slate-900 dark:text-slate-100">Order Scan &amp; Dispatch</h1>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={scanQuery}
                    onChange={(e) => setScanQuery(e.target.value)}
                    placeholder="Enter Order # or Courier Tracking Code (e.g. 1001)"
                    className="flex-1 px-3 py-2 text-xs border border-slate-200 dark:border-slate-800 rounded-lg"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const q = scanQuery.trim().replace(/^#/, '').toLowerCase();
                      const found = orders.find(
                        (o) =>
                          o.orderNumber.toLowerCase() === q ||
                          o.courier?.trackingCode.toLowerCase() === q ||
                          o.courier?.consignmentId.toLowerCase() === q
                      );
                      setScannedOrder(found || null);
                    }}
                    className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold"
                  >
                    Lookup
                  </button>
                </div>
                {activeScannedOrder && (
                  <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-bold text-slate-900 dark:text-slate-100">
                        Order #{activeScannedOrder.orderNumber} — {activeScannedOrder.customerName}
                      </div>
                      <span className="font-mono text-slate-600 dark:text-slate-300">
                        {activeScannedOrder.customerPhone}
                      </span>
                    </div>
                    <div className="text-slate-600 dark:text-slate-400">
                      Address: {activeScannedOrder.deliveryAddress}
                    </div>
                    <div className="text-slate-700 dark:text-slate-300">
                      Items: {activeScannedOrder.items.map((i) => `${i.title} (${i.model}) ×${i.quantity}`).join(', ')}
                    </div>
                    <div className="text-slate-600 dark:text-slate-400">
                      Status: <strong className="uppercase">{activeScannedOrder.fulfillmentStatus}</strong> · Total: ৳
                      {activeScannedOrder.total}
                      {activeScannedOrder.courier && (
                        <>
                          {' '}· Courier: <strong>{activeScannedOrder.courier.provider}</strong> ({activeScannedOrder.courier.trackingCode})
                        </>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => setSelectedOrderId(activeScannedOrder.id)}
                        className="px-3 py-1.5 rounded-lg border border-indigo-300 dark:border-indigo-500/40 bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 font-semibold inline-flex items-center gap-1"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>View Full Details &amp; Book Courier</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleUpdateOrderStatus(activeScannedOrder.id, 'shipped')}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white font-semibold"
                      >
                        Mark Shipped
                      </button>
                      <button
                        type="button"
                        onClick={() => handleUpdateOrderStatus(activeScannedOrder.id, 'delivered')}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold"
                      >
                        Mark Delivered
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}



            {/* CUSTOMERS */}
            {activeSection === 'Customers' && (
              <AdminCustomersView
                adminToken={adminToken || ''}
                selectedCustomerId={selectedCustomerId}
                onSelectCustomerId={setSelectedCustomerId}
                onSelectOrder={(orderId) => setSelectedOrderId(orderId)}
              />
            )}

            {/* REVIEWS */}
            {activeSection === 'Reviews' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Customer Reviews</h1>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Customer feedback submitted on product pages ({reviews.length} total)
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsInitialTab('Product Reviews');
                      setActiveSection('Settings');
                    }}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70"
                  >
                    Review Settings
                  </button>
                </div>

                {/* Homepage 5-Star Review Filter Card */}
                {settings && (
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <div className="w-9 h-9 rounded-lg bg-amber-50 dark:bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                        <Star className="w-4 h-4 fill-amber-400 text-amber-400" />
                      </div>
                      <div>
                        <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                          Homepage Review Section: 5-Star Only
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          When enabled, only 5-star reviews appear on the storefront homepage carousel. Turn off to display all star ratings.
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={settings.storefrontConfig?.homeReviewsOnlyFiveStar !== false}
                      disabled={savingHomeReviews}
                      onClick={() =>
                        void handleToggleHomeFiveStarReviews(
                          settings.storefrontConfig?.homeReviewsOnlyFiveStar === false
                        )
                      }
                      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer disabled:opacity-60 ${
                        settings.storefrontConfig?.homeReviewsOnlyFiveStar !== false
                          ? 'bg-indigo-600 border-indigo-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {savingHomeReviews ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Star
                          className={`w-3.5 h-3.5 ${
                            settings.storefrontConfig?.homeReviewsOnlyFiveStar !== false
                              ? 'fill-amber-300 text-amber-300'
                              : 'text-slate-400'
                          }`}
                        />
                      )}
                      <span>
                        {settings.storefrontConfig?.homeReviewsOnlyFiveStar !== false
                          ? '5-Star Only: ON'
                          : 'Showing All Ratings'}
                      </span>
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
                    <div className="text-xs text-slate-500 dark:text-slate-400">Submitted Reviews</div>
                    <div className="text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
                      {reviews.length}
                    </div>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
                    <div className="text-xs text-slate-500 dark:text-slate-400">Average Rating</div>
                    <div className="text-2xl font-bold text-slate-900 dark:text-slate-100 mt-1 tabular-nums">
                      {reviews.length > 0
                        ? (
                            reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length
                          ).toFixed(1)
                        : '—'}{' '}
                      <span className="text-sm font-medium text-amber-500">/ 5</span>
                    </div>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
                    <div className="text-xs text-slate-500 dark:text-slate-400">Verified Buyers</div>
                    <div className="text-2xl font-bold text-emerald-700 dark:text-emerald-300 mt-1 tabular-nums">
                      {reviews.filter((r) => r.verifiedPurchase).length}
                    </div>
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  {reviews.length === 0 ? (
                    <div className="py-14 text-center text-xs text-slate-500 dark:text-slate-400 space-y-1">
                      <p className="font-medium text-slate-700 dark:text-slate-300">No customer reviews submitted yet.</p>
                      <p>
                        When shoppers submit a review from any product page, it will appear right here.
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {reviews.map((rev) => {
                        const product = products.find((p) => p.id === rev.productId);
                        return (
                          <div
                            key={rev.id}
                            className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/60 transition-colors"
                          >
                            <div className="flex items-start gap-3 min-w-0 flex-1">
                              {product?.image ? (
                                <img
                                  src={product.image}
                                  alt={product.title}
                                  className="w-11 h-11 rounded-lg object-cover border border-slate-200 dark:border-slate-800 shrink-0"
                                />
                              ) : (
                                <div className="w-11 h-11 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-800 flex items-center justify-center text-slate-400 dark:text-slate-500 shrink-0">
                                  <Package className="w-4 h-4" />
                                </div>
                              )}
                              <div className="min-w-0 space-y-1 flex-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                                    {rev.authorName}
                                  </span>
                                  <span className="inline-flex items-center gap-0.5 text-amber-500 text-xs font-semibold">
                                    {Array.from({ length: 5 }).map((_, idx) => (
                                      <Star
                                        key={idx}
                                        className={`w-3.5 h-3.5 ${
                                          idx < rev.rating
                                            ? 'fill-amber-400 text-amber-400'
                                            : 'text-slate-200'
                                        }`}
                                      />
                                    ))}
                                  </span>
                                  {rev.verifiedPurchase && (
                                    <span className="px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold">
                                      Verified Buyer
                                    </span>
                                  )}
                                  <span className="text-[11px] text-slate-400 dark:text-slate-500">
                                    {new Date(rev.createdAt).toLocaleString()}
                                  </span>
                                </div>
                                <div className="text-xs text-slate-500 dark:text-slate-400">
                                  Product:{' '}
                                  <span className="font-medium text-slate-700 dark:text-slate-300">
                                    {product?.title || rev.productId}
                                  </span>{' '}
                                  · Model: <span className="font-medium">{rev.deviceModel}</span>
                                </div>
                                <p className="text-xs sm:text-sm text-slate-700 dark:text-slate-300 leading-relaxed pt-1">
                                  &ldquo;{rev.comment}&rdquo;
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                onClick={() => handleToggleReviewVerified(rev)}
                                className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                                  rev.verifiedPurchase
                                    ? 'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100'
                                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70'
                                }`}
                              >
                                {rev.verifiedPurchase ? 'Verified' : 'Mark Verified'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteReview(rev.id)}
                                title="Delete review"
                                className="p-2 rounded-lg border border-rose-200 dark:border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/20 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* MARKETING */}
            {activeSection === 'Marketing' && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                  <div className="flex items-center gap-2">
                    <Tag className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">Promo Coupons</h2>
                  </div>
                  <form onSubmit={handleAddCoupon} className="flex gap-2">
                    <input
                      type="text"
                      value={newCouponCode}
                      onChange={(e) => setNewCouponCode(e.target.value)}
                      placeholder="Code (e.g. EID20)"
                      className="flex-1 px-3 py-1.5 text-xs border border-slate-200 dark:border-slate-800 rounded-lg uppercase"
                    />
                    <input
                      type="number"
                      value={newCouponPct}
                      onChange={(e) => setNewCouponPct(e.target.value)}
                      className="w-20 px-3 py-1.5 text-xs border border-slate-200 dark:border-slate-800 rounded-lg tabular-nums"
                    />
                    <button
                      type="submit"
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold"
                    >
                      Add
                    </button>
                  </form>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {coupons.map((cp) => (
                      <div key={cp.id} className="py-2.5 flex justify-between text-xs">
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">{cp.code}</span>
                        <span className="text-emerald-700 dark:text-emerald-300 font-semibold tabular-nums">{cp.discountPercent}% OFF</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <UserCheck className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                    <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      Newsletter Subscribers ({subscribers.length})
                    </h2>
                  </div>
                  {subscribers.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">No newsletter signups yet.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800">
                      {subscribers.map((s) => (
                        <div key={s.id} className="py-2 flex justify-between text-xs">
                          <span className="text-slate-800 dark:text-slate-200">{s.email}</span>
                          <span className="text-slate-400 dark:text-slate-500">{new Date(s.subscribedAt).toLocaleDateString()}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* ACCOUNTING & REPORTS */}
            {accountingReportSections.includes(activeSection as AccountingReportSection) && (
              <AdminAccountingReportsView
                section={activeSection as AccountingReportSection}
                orders={orders}
                products={products}
                categories={categories}
                expenses={expenses}
                onAddExpense={handleAddExpense}
                onDeleteExpense={handleDeleteExpense}
                onOpenOrder={(ord) => setSelectedOrderId(ord.id)}
              />
            )}

            {/* SETTINGS FALLBACK WHEN DATA IS STILL LOADING OR FAILED */}
            {activeSection === 'Settings' && !settings && (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-3">
                {dataLoading ? (
                  <>
                    <Loader2 className="w-7 h-7 animate-spin text-indigo-600 dark:text-indigo-400 mx-auto" />
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Loading Store Settings…
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Fetching your store configuration from the server.
                    </p>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-7 h-7 text-amber-500 mx-auto" />
                    <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Could not load store settings yet
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {overviewError || 'The server did not return store settings.'}
                    </p>
                    <div className="flex items-center justify-center gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => adminToken && void fetchOverview(adminToken)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Reload Settings</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveSection('Dashboard')}
                        className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Back to Dashboard
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </main>
      </div>

      {selectedOrder && adminToken && (
        <AdminOrderDetailModal
          order={selectedOrder}
          allOrders={orders}
          products={products}
          settings={settings}
          adminToken={adminToken}
          onClose={() => setSelectedOrderId(null)}
          onOrderUpdated={handleOrderUpdatedFromModal}
          onViewCustomer={(customerId) => {
            setSelectedOrderId(null);
            setSelectedCustomerId(customerId);
            setActiveSection('Customers');
          }}
        />
      )}

      <AdminRecentActivityDrawer
        open={activityDrawerOpen}
        events={mergedActivityEvents}
        unreadIds={unreadActivityIds}
        firebaseConnected={Boolean(
          firebaseUser && isVerifiedAdminFirebaseUser(firebaseUser, settings?.email)
        )}
        loading={activityLoading}
        errorMessage={
          firebaseUser && isVerifiedAdminFirebaseUser(firebaseUser, settings?.email)
            ? activityError
            : ''
        }
        lastSyncedAt={activityLastSyncedAt}
        onClose={() => setActivityDrawerOpen(false)}
        onSelectEvent={handleSelectActivityEvent}
        onMarkAllRead={handleMarkAllActivityRead}
      />

      <AdminLiveActivityToastStack
        toasts={liveActivityToasts}
        onDismiss={dismissLiveToast}
        onInspect={handleSelectActivityEvent}
      />
    </div>
  );
}
