import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import type {
  FooterConfigSettings,
  HeaderConfigSettings,
  MarketingConfigSettings,
  StorefrontPageConfig,
  StoreSettings,
} from '../types';
import {
  ensureFirestoreSafeImageUrl,
  normalizeImageUrlForFirestore,
} from '../utils/imageCompress';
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

function clampFinite(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function safeStr(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, maxLen);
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

export function areSettingsAtFactoryDefault(
  s: StoreSettings | PublicStoreSettingsPayload | null | undefined
): boolean {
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

async function prepareAssetUrlForCloud(
  raw: unknown,
  maxChars: number,
  maxDimension: number,
  preferPng = false
): Promise<string> {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  return ensureFirestoreSafeImageUrl(raw, { maxChars, maxDimension, preferPng });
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

  // Ensure the Firebase Auth token is fresh before writing protected storeSettings docs
  await currentUser.getIdToken().catch(() => undefined);

  const nowMs =
    typeof settings.updatedAtMs === 'number' &&
    Number.isFinite(settings.updatedAtMs) &&
    settings.updatedAtMs > 0
      ? Math.round(settings.updatedAtMs)
      : Date.now();

  const rawPg = settings.paymentGateways || {
    bkash: { enabled: true, merchantNumber: '', mode: 'sandbox' as const, logoUrl: '' },
    nagad: { enabled: true, merchantNumber: '', mode: 'sandbox' as const, logoUrl: '' },
    card: { enabled: true, provider: 'SSLCommerz', storeId: '', mode: 'sandbox' as const, logoUrl: '' },
    cod: { enabled: true, logoUrl: '' },
  };

  const [logoUrl, faviconUrl, bkashLogo, nagadLogo, cardLogo, codLogo, footerLogoUrl] =
    await Promise.all([
      prepareAssetUrlForCloud(settings.logoUrl, 140000, 600, true),
      prepareAssetUrlForCloud(settings.faviconUrl, 70000, 192, true),
      prepareAssetUrlForCloud(rawPg.bkash?.logoUrl, 60000, 220, true),
      prepareAssetUrlForCloud(rawPg.nagad?.logoUrl, 60000, 220, true),
      prepareAssetUrlForCloud(rawPg.card?.logoUrl, 60000, 220, true),
      prepareAssetUrlForCloud(rawPg.cod?.logoUrl, 60000, 220, true),
      prepareAssetUrlForCloud(settings.footerConfig?.footerLogoUrl, 140000, 600, true),
    ]);

  const rawHomeCustom = mergeHomeCustomization(settings.storefrontConfig?.homeCustomization);
  const compactedSections = await Promise.all(
    rawHomeCustom.sections.map(async (section) => ({
      ...section,
      promoImageUrl: section.promoImageUrl
        ? await prepareAssetUrlForCloud(section.promoImageUrl, 90000, 800, false)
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
      storeName: safeStr(settings.storeName, 120, 'Classy Cases') || 'Classy Cases',
      tagline: safeStr(settings.tagline, 320),
      phone: safeStr(settings.phone, 40),
      email: safeStr(settings.email, 254),
      address: safeStr(settings.address, 320),
      openingHours: safeStr(settings.openingHours, 160),
      shippingInsideDhaka: clampFinite(settings.shippingInsideDhaka, 0, 100000, 60),
      shippingOutsideDhaka: clampFinite(settings.shippingOutsideDhaka, 0, 100000, 120),
      freeShippingThreshold: clampFinite(settings.freeShippingThreshold, 0, 10000000, 1500),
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
      safeStr(settings.storefrontConfig?.thankYouHeadline, 200) || 'Thank you for your order!',
    thankYouMessage: safeStr(settings.storefrontConfig?.thankYouMessage, 600),
    reviewsEnabled: settings.storefrontConfig?.reviewsEnabled !== false,
    reviewsAutoApprove: settings.storefrontConfig?.reviewsAutoApprove !== false,
    homeReviewsOnlyFiveStar: settings.storefrontConfig?.homeReviewsOnlyFiveStar !== false,
    homeCustomization: {
      ...rawHomeCustom,
      sections: compactedSections,
    },
    sizeGuideTitle:
      safeStr(settings.storefrontConfig?.sizeGuideTitle, 200) || 'Phone Model & Case Fit Guide',
    sizeGuideNotes: safeStr(settings.storefrontConfig?.sizeGuideNotes, 2000),
    offerPageTitle:
      safeStr(settings.storefrontConfig?.offerPageTitle, 200) || 'Flash Deals & Combo Offers',
    offerPageBannerText: safeStr(settings.storefrontConfig?.offerPageBannerText, 400),
    popupOfferEnabled: Boolean(settings.storefrontConfig?.popupOfferEnabled),
    popupOfferHeadline: safeStr(settings.storefrontConfig?.popupOfferHeadline, 200),
    popupOfferCode: safeStr(settings.storefrontConfig?.popupOfferCode, 60),
  };

  const safeStoreName = safeStr(settings.storeName, 120, 'Classy Cases') || 'Classy Cases';
  const safeEmail = safeStr(settings.email, 254);

  const publicPayload = stripUndefinedDeep({
    storeName: safeStoreName,
    tagline: safeStr(settings.tagline, 320),
    logoUrl,
    faviconUrl,
    orderPrefix: safeStr(settings.orderPrefix, 20),
    takePreOrders: settings.takePreOrders !== false,
    phone: safeStr(settings.phone, 40),
    email: safeEmail,
    address: safeStr(settings.address, 320),
    openingHours: safeStr(settings.openingHours, 160),
    shippingInsideDhaka: clampFinite(settings.shippingInsideDhaka, 0, 100000, 60),
    shippingOutsideDhaka: clampFinite(settings.shippingOutsideDhaka, 0, 100000, 120),
    freeShippingThreshold: clampFinite(settings.freeShippingThreshold, 0, 10000000, 1500),
    seoTitle: safeStr(settings.seoTitle, 200),
    seoDescription: safeStr(settings.seoDescription, 500),
    paymentGatewaysPublic: {
      bkash: {
        enabled: rawPg.bkash?.enabled !== false,
        mode: rawPg.bkash?.mode === 'live' ? 'live' : 'sandbox',
        logoUrl: bkashLogo,
      },
      nagad: {
        enabled: rawPg.nagad?.enabled !== false,
        mode: rawPg.nagad?.mode === 'live' ? 'live' : 'sandbox',
        logoUrl: nagadLogo,
      },
      card: {
        enabled: rawPg.card?.enabled !== false,
        provider: safeStr(rawPg.card?.provider, 80, 'SSLCommerz') || 'SSLCommerz',
        mode: rawPg.card?.mode === 'live' ? 'live' : 'sandbox',
        logoUrl: cardLogo,
      },
      cod: {
        enabled: rawPg.cod?.enabled !== false,
        logoUrl: codLogo,
      },
    },
    storefrontConfig: storefrontConfigPayload,
    headerConfig: mergedHeader,
    footerConfig: mergedFooter,
    marketingSettings: {
      metaPixelId: safeStr(settings.marketingSettings?.metaPixelId, 80),
      gtmId: safeStr(settings.marketingSettings?.gtmId, 80),
      tiktokPixelId: safeStr(settings.marketingSettings?.tiktokPixelId, 80),
    },
    updatedAtMs: Math.max(0, nowMs),
    updatedAt: serverTimestamp(),
    updatedByUid: currentUser.uid,
  });

  const privatePayload = stripUndefinedDeep({
    nextOrderNumber: Math.round(clampFinite(settings.nextOrderNumber, 1, 100000000, 1001)),
    autoMovePending: settings.autoMovePending !== false,
    costingMethod:
      settings.costingMethod === 'Weighted Average' ? 'Weighted Average' : 'FIFO',
    bkashMerchantNumber: safeStr(rawPg.bkash?.merchantNumber, 40),
    nagadMerchantNumber: safeStr(rawPg.nagad?.merchantNumber, 40),
    cardStoreId: safeStr(rawPg.card?.storeId, 120),
    orderSettings:
      settings.orderSettings && typeof settings.orderSettings === 'object'
        ? settings.orderSettings
        : { sources: ['Web', 'POS'], quickNotes: [] },
    deliverySettings:
      settings.deliverySettings && typeof settings.deliverySettings === 'object'
        ? settings.deliverySettings
        : {
            shippingClasses: [],
            courierProvider: 'None',
            courierApiKey: '',
            courierSecretKey: '',
            fraudCheckEnabled: true,
            fraudThresholdPercent: 30,
          },
    systemSettings:
      settings.systemSettings && typeof settings.systemSettings === 'object'
        ? settings.systemSettings
        : {
            smtpFromName: safeStoreName,
            smtpReplyTo: safeEmail,
            orderEmailNotifications: true,
            lowStockAlertEnabled: true,
            requireTwoFactorAdmin: false,
            invoiceHeaderNote: '',
            invoiceFooterNote: '',
            supportAccessEnabled: false,
          },
    updatedAtMs: Math.max(0, nowMs),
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
      bkash: {
        enabled: rawPg.bkash?.enabled !== false,
        merchantNumber: safeStr(rawPg.bkash?.merchantNumber, 40),
        mode: rawPg.bkash?.mode === 'live' ? 'live' : 'sandbox',
        logoUrl: bkashLogo,
      },
      nagad: {
        enabled: rawPg.nagad?.enabled !== false,
        merchantNumber: safeStr(rawPg.nagad?.merchantNumber, 40),
        mode: rawPg.nagad?.mode === 'live' ? 'live' : 'sandbox',
        logoUrl: nagadLogo,
      },
      card: {
        enabled: rawPg.card?.enabled !== false,
        provider: safeStr(rawPg.card?.provider, 80, 'SSLCommerz') || 'SSLCommerz',
        storeId: safeStr(rawPg.card?.storeId, 120),
        mode: rawPg.card?.mode === 'live' ? 'live' : 'sandbox',
        logoUrl: cardLogo,
      },
      cod: {
        enabled: rawPg.cod?.enabled !== false,
        logoUrl: codLogo,
      },
    },
    updatedAtMs: nowMs,
  };

  saveCachedAdminSettings(nextSettings);
  setPendingSettingsSync(false);
  return nextSettings;
}
