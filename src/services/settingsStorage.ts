import type { Category, Coupon, Expense, ProductReview, StoreSettings } from '../types';

const ADMIN_SETTINGS_STORAGE_KEY = 'classy_cases_admin_settings_v1';
const ADMIN_SETTINGS_META_KEY = 'classy_cases_admin_settings_meta_v1';
const ADMIN_CATEGORIES_STORAGE_KEY = 'classy_cases_admin_categories_v1';
const ADMIN_CATEGORIES_META_KEY = 'classy_cases_admin_categories_meta_v1';
const ADMIN_EXTRAS_STORAGE_KEY = 'classy_cases_admin_extras_v1';
const STOREFRONT_META_CACHE_KEY = 'classy_cases_storefront_meta_v1';

interface LocalMeta {
  hasLocalChanges: boolean;
  updatedAt: string;
}

interface AdminExtrasCache {
  coupons?: Coupon[];
  expenses?: Expense[];
  reviews?: ProductReview[];
  updatedAt?: string;
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function readMeta(key: string): LocalMeta {
  if (!isBrowser()) return { hasLocalChanges: false, updatedAt: '' };
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return { hasLocalChanges: false, updatedAt: '' };
    const parsed = JSON.parse(raw) as Partial<LocalMeta>;
    return {
      hasLocalChanges: Boolean(parsed?.hasLocalChanges),
      updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : '',
    };
  } catch {
    return { hasLocalChanges: false, updatedAt: '' };
  }
}

export function hasLocalSettingsChanges(): boolean {
  return readMeta(ADMIN_SETTINGS_META_KEY).hasLocalChanges;
}

export function loadStoredAdminSettings(): StoreSettings | null {
  if (!isBrowser()) return null;
  try {
    const raw = window.localStorage.getItem(ADMIN_SETTINGS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as StoreSettings) : null;
  } catch {
    return null;
  }
}

export function sanitizeAdminSettingsForStorefrontCache(settings: StoreSettings): Record<string, unknown> {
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
    reviewsEnabled: settings.storefrontConfig?.reviewsEnabled !== false,
    homeReviewsOnlyFiveStar: settings.storefrontConfig?.homeReviewsOnlyFiveStar !== false,
    homeCustomization: settings.storefrontConfig?.homeCustomization,
    shopPageColumns: settings.storefrontConfig?.shopPageColumns ?? 5,
    headerConfig: settings.headerConfig,
    footerConfig: settings.footerConfig,
    paymentGateways: {
      bkash: {
        enabled: Boolean(settings.paymentGateways?.bkash?.enabled),
        mode: settings.paymentGateways?.bkash?.mode || 'sandbox',
        logoUrl: settings.paymentGateways?.bkash?.logoUrl || '',
      },
      nagad: {
        enabled: Boolean(settings.paymentGateways?.nagad?.enabled),
        mode: settings.paymentGateways?.nagad?.mode || 'sandbox',
        logoUrl: settings.paymentGateways?.nagad?.logoUrl || '',
      },
      card: {
        enabled: Boolean(settings.paymentGateways?.card?.enabled),
        provider: settings.paymentGateways?.card?.provider || '',
        mode: settings.paymentGateways?.card?.mode || 'sandbox',
        logoUrl: settings.paymentGateways?.card?.logoUrl || '',
      },
      cod: {
        enabled: settings.paymentGateways?.cod?.enabled !== false,
        logoUrl: settings.paymentGateways?.cod?.logoUrl || '',
      },
    },
  };
}

export function saveStoredAdminSettings(
  settings: StoreSettings,
  options: { markLocalChanges?: boolean } = {}
): boolean {
  if (!isBrowser()) return false;
  const existingMeta = readMeta(ADMIN_SETTINGS_META_KEY);
  const nextHasLocalChanges =
    options.markLocalChanges !== undefined
      ? options.markLocalChanges
      : existingMeta.hasLocalChanges;

  try {
    window.localStorage.setItem(ADMIN_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    window.localStorage.setItem(
      ADMIN_SETTINGS_META_KEY,
      JSON.stringify({
        hasLocalChanges: nextHasLocalChanges,
        updatedAt: new Date().toISOString(),
      })
    );
  } catch {
    try {
      // Fallback: strip heavy base64 logos if storage quota is tight
      const compact: StoreSettings = {
        ...settings,
        logoUrl: settings.logoUrl?.startsWith('data:') ? '' : settings.logoUrl,
        faviconUrl: settings.faviconUrl?.startsWith('data:') ? '' : settings.faviconUrl,
      };
      window.localStorage.setItem(ADMIN_SETTINGS_STORAGE_KEY, JSON.stringify(compact));
      window.localStorage.setItem(
        ADMIN_SETTINGS_META_KEY,
        JSON.stringify({
          hasLocalChanges: nextHasLocalChanges,
          updatedAt: new Date().toISOString(),
        })
      );
    } catch {
      return false;
    }
  }

  // Also keep public storefront cache in sync
  try {
    const rawSf = window.localStorage.getItem(STOREFRONT_META_CACHE_KEY);
    const parsedSf = rawSf ? (JSON.parse(rawSf) as { categories?: Category[] }) : {};
    window.localStorage.setItem(
      STOREFRONT_META_CACHE_KEY,
      JSON.stringify({
        settings: sanitizeAdminSettingsForStorefrontCache(settings),
        categories: Array.isArray(parsedSf?.categories) ? parsedSf.categories : [],
        settingsModified: nextHasLocalChanges,
      })
    );
  } catch {
    // ignore storefront cache sync error
  }

  return true;
}

export function hasLocalCategoriesChanges(): boolean {
  return readMeta(ADMIN_CATEGORIES_META_KEY).hasLocalChanges;
}

export function loadStoredCategories(): Category[] | null {
  if (!isBrowser()) return null;
  try {
    const raw = window.localStorage.getItem(ADMIN_CATEGORIES_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Category[]) : null;
  } catch {
    return null;
  }
}

export function saveStoredCategories(
  categories: Category[],
  options: { markLocalChanges?: boolean } = {}
): boolean {
  if (!isBrowser()) return false;
  const existingMeta = readMeta(ADMIN_CATEGORIES_META_KEY);
  const nextHasLocalChanges =
    options.markLocalChanges !== undefined
      ? options.markLocalChanges
      : existingMeta.hasLocalChanges;
  const metaJson = JSON.stringify({
    hasLocalChanges: nextHasLocalChanges,
    updatedAt: new Date().toISOString(),
  });
  try {
    window.localStorage.setItem(ADMIN_CATEGORIES_STORAGE_KEY, JSON.stringify(categories));
    window.localStorage.setItem(ADMIN_CATEGORIES_META_KEY, metaJson);
    return true;
  } catch {
    try {
      const compactCategories = categories.map((cat) =>
        cat.image && cat.image.startsWith('data:') ? { ...cat, image: '' } : cat
      );
      window.localStorage.setItem(
        ADMIN_CATEGORIES_STORAGE_KEY,
        JSON.stringify(compactCategories)
      );
      window.localStorage.setItem(ADMIN_CATEGORIES_META_KEY, metaJson);
      return true;
    } catch {
      return false;
    }
  }
}

const FACTORY_DEFAULT_CATEGORY_IDS = new Set(['cat-moto', 'cat-vivo', 'cat-xiaomi']);

export function areCategoriesAtFactoryDefault(cats: Category[] | null | undefined): boolean {
  if (!Array.isArray(cats) || cats.length !== FACTORY_DEFAULT_CATEGORY_IDS.size) {
    return false;
  }
  return cats.every(
    (c) =>
      FACTORY_DEFAULT_CATEGORY_IDS.has(c.id) &&
      !c.image &&
      !c.description &&
      !c.parentId
  );
}

export function saveStoredAdminExtras(patch: Partial<AdminExtrasCache>): void {
  if (!isBrowser()) return;
  try {
    const existing = loadStoredAdminExtras();
    window.localStorage.setItem(
      ADMIN_EXTRAS_STORAGE_KEY,
      JSON.stringify({
        ...existing,
        ...patch,
        updatedAt: new Date().toISOString(),
      })
    );
  } catch {
    // ignore storage quota errors
  }
}

export function loadStoredAdminExtras(): AdminExtrasCache {
  if (!isBrowser()) return {};
  try {
    const raw = window.localStorage.getItem(ADMIN_EXTRAS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as AdminExtrasCache;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}
