import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import type {
  Coupon,
  Expense,
  Product,
  ProductReview,
  ProductSpecification,
  ProductVariant,
  ProductVariantOption,
  StoreSettings,
  Subscriber,
} from '../types';

const PRODUCTS_COLLECTION = 'products';
const STORE_SETTINGS_COLLECTION = 'storeSettings';
const ADMIN_CONFIG_COLLECTION = 'adminConfig';
const COUPONS_COLLECTION = 'coupons';
const EXPENSES_COLLECTION = 'expenses';
const REVIEWS_COLLECTION = 'reviews';
const SUBSCRIBERS_COLLECTION = 'subscribers';
const DEFAULT_DOC_ID = 'default';

const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const MAX_PRODUCT_IMAGE_CHARS = 255000;
const DATA_IMAGE_PATTERN =
  /^data:image\/(png|jpeg|jpg|pjpeg|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)(?:;charset=[^;]+)?;base64,[A-Za-z0-9+/=\s]+$/i;

function sanitizeDocId(rawId: string, prefix: string): string {
  const cleaned = rawId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned && ID_PATTERN.test(cleaned) ? cleaned : `${prefix}-${Date.now()}`;
}

function isSafeImage(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return true;
  if (trimmed.length > MAX_PRODUCT_IMAGE_CHARS) return false;
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/src/assets/images/') ||
    trimmed.startsWith('/assets/') ||
    trimmed.startsWith('/media/') ||
    DATA_IMAGE_PATTERN.test(trimmed)
  );
}

async function compressOversizedDataUrl(url: string): Promise<string> {
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (!trimmed.startsWith('data:image/')) {
    return isSafeImage(trimmed) ? trimmed : '';
  }
  if (trimmed.length <= MAX_PRODUCT_IMAGE_CHARS && DATA_IMAGE_PATTERN.test(trimmed)) {
    return trimmed;
  }
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return '';
  }
  try {
    return await new Promise<string>((resolve) => {
      const img = new Image();
      img.onload = () => {
        const attempts: Array<[number, number]> = [
          [840, 0.76],
          [720, 0.65],
          [560, 0.55],
        ];
        for (const [maxDim, quality] of attempts) {
          const scale = Math.min(1, maxDim / Math.max(img.width || maxDim, img.height || maxDim));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round((img.width || maxDim) * scale));
          canvas.height = Math.max(1, Math.round((img.height || maxDim) * scale));
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const candidate = canvas.toDataURL('image/jpeg', quality);
          if (candidate.length <= MAX_PRODUCT_IMAGE_CHARS) {
            resolve(candidate);
            return;
          }
        }
        resolve('');
      };
      img.onerror = () => resolve('');
      img.src = trimmed;
    });
  } catch {
    return '';
  }
}

/**
 * Recursively converts JS objects into Firestore-safe maps/arrays (drops `undefined`).
 */
function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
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

function normalizeProductDoc(id: string, data: Record<string, unknown>): Product & { sortOrder: number } {
  const num = (v: unknown, fallback = 0) =>
    typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);

  const variantOptions: ProductVariantOption[] = Array.isArray(data.variantOptions)
    ? data.variantOptions
        .filter((o): o is ProductVariantOption => Boolean(o && typeof o === 'object'))
        .map((o) => ({
          name: str((o as { name?: unknown }).name),
          values: Array.isArray((o as { values?: unknown }).values)
            ? (o as { values: unknown[] }).values.map((v) => String(v)).filter(Boolean)
            : [],
        }))
    : [];

  const variants: ProductVariant[] = Array.isArray(data.variants)
    ? data.variants
        .filter((v): v is ProductVariant => Boolean(v && typeof v === 'object'))
        .map((v, idx) => ({
          id: str((v as { id?: unknown }).id, `var-${idx + 1}`),
          label: str((v as { label?: unknown }).label),
          sku: str((v as { sku?: unknown }).sku),
          price: Math.max(0, num((v as { price?: unknown }).price)),
          stock: Math.max(0, Math.floor(num((v as { stock?: unknown }).stock))),
          active: (v as { active?: unknown }).active !== false,
        }))
    : [];

  const specifications: ProductSpecification[] = Array.isArray(data.specifications)
    ? data.specifications
        .filter((s): s is ProductSpecification => Boolean(s && typeof s === 'object'))
        .map((s) => ({
          label: str((s as { label?: unknown }).label),
          value: str((s as { value?: unknown }).value),
        }))
    : [];

  return {
    id,
    title: str(data.title, 'Product'),
    slug: str(data.slug),
    category: str(data.category, 'Motorola'),
    brand: str(data.brand),
    alsoShowIn: Array.isArray(data.alsoShowIn) ? data.alsoShowIn.map(String).filter(Boolean) : [],
    brandModels: Array.isArray(data.brandModels)
      ? data.brandModels.map(String).filter(Boolean)
      : ['Standard Fit'],
    variantOptions,
    variants,
    price: Math.max(0, num(data.price)),
    originalPrice: Math.max(0, num(data.originalPrice)),
    costPrice: Math.max(0, num(data.costPrice)),
    discountPercent: Math.min(100, Math.max(0, Math.round(num(data.discountPercent)))),
    stock: Math.max(0, Math.floor(num(data.stock))),
    lowStockThreshold: Math.max(0, Math.floor(num(data.lowStockThreshold, 5))),
    trackStock: data.trackStock !== false,
    preOrderMode:
      data.preOrderMode === 'allow' || data.preOrderMode === 'disallow'
        ? data.preOrderMode
        : 'store_default',
    sku: str(data.sku),
    image: str(data.image),
    galleryImages: Array.isArray(data.galleryImages)
      ? data.galleryImages.map(String).filter(Boolean).slice(0, 4)
      : [],
    shortDescription: str(data.shortDescription),
    description: str(data.description),
    requiresShipping: data.requiresShipping !== false,
    weightKg: Math.max(0, num(data.weightKg, 0.5)),
    shippingClass: str(data.shippingClass, 'No class'),
    specifications,
    customerPrompt: str(data.customerPrompt),
    seoTitle: str(data.seoTitle),
    seoDescription: str(data.seoDescription),
    active: data.active !== false,
    featured: Boolean(data.featured),
    createdAt: str(data.createdAtIso) || new Date().toISOString(),
    sortOrder: Math.max(0, Math.round(num(data.sortOrder))),
  };
}

async function buildValidatedProductPayload(
  product: Product,
  uid: string,
  sortOrder: number,
  existingCreatedAt?: Timestamp | null
) {
  const safeId = sanitizeDocId(product.id, 'prod');
  const mainImage = await compressOversizedDataUrl(product.image || '');
  const galleryRaw = Array.isArray(product.galleryImages) ? product.galleryImages.slice(0, 4) : [];
  const safeGallery: string[] = [];
  for (const g of galleryRaw) {
    const compressed = await compressOversizedDataUrl(g || '');
    if (compressed) safeGallery.push(compressed);
  }

  const price = Math.max(0, Number(product.price) || 0);
  const originalPrice = Math.max(0, Number(product.originalPrice) || price);
  const costPrice = Math.max(0, Number(product.costPrice) || 0);
  const discountPercent =
    originalPrice > price
      ? Math.min(100, Math.max(0, Math.round(((originalPrice - price) / originalPrice) * 100)))
      : 0;

  return {
    id: safeId,
    title: (product.title?.trim() || 'Product').slice(0, 200),
    slug: (product.slug || '').trim().slice(0, 200),
    category: (product.category?.trim() || 'Motorola').slice(0, 100),
    brand: (product.brand || '').trim().slice(0, 100),
    alsoShowIn: Array.isArray(product.alsoShowIn)
      ? product.alsoShowIn.map((x) => String(x).trim()).filter(Boolean).slice(0, 20)
      : [],
    brandModels:
      Array.isArray(product.brandModels) && product.brandModels.length > 0
        ? product.brandModels.map((x) => String(x).trim()).filter(Boolean).slice(0, 100)
        : ['Standard Fit'],
    variantOptions: Array.isArray(product.variantOptions)
      ? product.variantOptions
          .filter((o) => o && typeof o.name === 'string' && o.name.trim())
          .slice(0, 10)
          .map((o) => ({
            name: o.name.trim().slice(0, 80),
            values: Array.isArray(o.values)
              ? o.values.map((v) => String(v).trim()).filter(Boolean).slice(0, 50)
              : [],
          }))
      : [],
    variants: Array.isArray(product.variants)
      ? product.variants
          .filter((v) => v && typeof v.label === 'string' && v.label.trim())
          .slice(0, 100)
          .map((v, idx) => ({
            id: (v.id || `var-${idx + 1}`).trim().slice(0, 64),
            label: v.label.trim().slice(0, 120),
            sku: (v.sku || '').trim().slice(0, 80),
            price: Math.max(0, Number(v.price) || price),
            stock: Math.max(0, Math.floor(Number(v.stock) || 0)),
            active: v.active !== false,
          }))
      : [],
    price,
    originalPrice,
    costPrice,
    discountPercent,
    stock: Math.min(1000000, Math.max(0, Math.floor(Number(product.stock) || 0))),
    lowStockThreshold: Math.min(100000, Math.max(0, Math.floor(Number(product.lowStockThreshold ?? 5) || 0))),
    trackStock: product.trackStock !== false,
    preOrderMode:
      product.preOrderMode === 'allow' || product.preOrderMode === 'disallow'
        ? product.preOrderMode
        : 'store_default',
    sku: (product.sku || '').trim().slice(0, 80),
    image: mainImage,
    galleryImages: safeGallery,
    shortDescription: (product.shortDescription || '').trim().slice(0, 500),
    description: (product.description || '').trim().slice(0, 10000),
    requiresShipping: product.requiresShipping !== false,
    weightKg: Math.min(1000, Math.max(0, Number(product.weightKg ?? 0.5) || 0)),
    shippingClass: (product.shippingClass || 'No class').trim().slice(0, 80),
    specifications: Array.isArray(product.specifications)
      ? product.specifications
          .filter((s) => s && typeof s.label === 'string' && typeof s.value === 'string')
          .slice(0, 30)
          .map((s) => ({
            label: s.label.trim().slice(0, 80),
            value: s.value.trim().slice(0, 200),
          }))
      : [],
    customerPrompt: (product.customerPrompt || '').trim().slice(0, 300),
    seoTitle: (product.seoTitle || '').trim().slice(0, 200),
    seoDescription: (product.seoDescription || '').trim().slice(0, 500),
    active: product.active !== false,
    featured: Boolean(product.featured),
    createdAtIso: (product.createdAt || new Date().toISOString()).slice(0, 64),
    sortOrder: Math.min(10000, Math.max(0, Math.round(Number(sortOrder) || 0))),
    createdAt: existingCreatedAt || serverTimestamp(),
    updatedAt: serverTimestamp(),
    updatedByUid: uid,
  };
}

export async function fetchPublicProductsFromFirestore(): Promise<Product[]> {
  try {
    const q = query(collection(db, PRODUCTS_COLLECTION), where('active', '==', true));
    const snapshot = await getDocs(q);
    return snapshot.docs
      .map((docSnap) => normalizeProductDoc(docSnap.id, docSnap.data() as Record<string, unknown>))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(({ sortOrder: _sortOrder, ...prod }) => prod);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, PRODUCTS_COLLECTION);
  }
}

export async function fetchAdminProductsFromFirestore(): Promise<Product[]> {
  try {
    const snapshot = await getDocs(collection(db, PRODUCTS_COLLECTION));
    return snapshot.docs
      .map((docSnap) => normalizeProductDoc(docSnap.id, docSnap.data() as Record<string, unknown>))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(({ sortOrder: _sortOrder, ...prod }) => prod);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, PRODUCTS_COLLECTION);
  }
}

export async function saveProductToFirestore(product: Product, sortOrder = 0): Promise<Product> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Please connect your Google admin account to save products to Firestore.');
  }
  const safeId = sanitizeDocId(product.id, 'prod');
  const path = `${PRODUCTS_COLLECTION}/${safeId}`;
  const docRef = doc(db, PRODUCTS_COLLECTION, safeId);
  try {
    const existingSnap = await getDoc(docRef);
    const existingCreatedAt = existingSnap.exists()
      ? ((existingSnap.data() as { createdAt?: Timestamp }).createdAt ?? null)
      : null;
    const payload = await buildValidatedProductPayload(
      { ...product, id: safeId },
      currentUser.uid,
      sortOrder,
      existingCreatedAt
    );
    await setDoc(docRef, payload);
    return { ...product, id: safeId, image: payload.image, galleryImages: payload.galleryImages };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteProductFromFirestore(productId: string): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Please connect your Google admin account to delete products from Firestore.');
  }
  const safeId = sanitizeDocId(productId, 'prod');
  const path = `${PRODUCTS_COLLECTION}/${safeId}`;
  try {
    await deleteDoc(doc(db, PRODUCTS_COLLECTION, safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function syncProductsBatchToFirestore(products: Product[]): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) return;
  for (let i = 0; i < products.length; i += 1) {
    await saveProductToFirestore(products[i], i);
  }
}

export async function fetchPublicStoreSettingsFromFirestore(): Promise<Record<string, unknown> | null> {
  const path = `${STORE_SETTINGS_COLLECTION}/${DEFAULT_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, STORE_SETTINGS_COLLECTION, DEFAULT_DOC_ID));
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, unknown>;
    const { id: _id, updatedAt: _u, updatedByUid: _uid, ...rest } = data;
    return rest;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function fetchAdminStoreSettingsFromFirestore(): Promise<StoreSettings | null> {
  const path = `${ADMIN_CONFIG_COLLECTION}/${DEFAULT_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, ADMIN_CONFIG_COLLECTION, DEFAULT_DOC_ID));
    if (!snap.exists()) return null;
    const data = snap.data() as { settings?: StoreSettings };
    return data?.settings || null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function saveStoreSettingsToFirestore(settings: StoreSettings): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) return;

  const publicPath = `${STORE_SETTINGS_COLLECTION}/${DEFAULT_DOC_ID}`;
  const adminPath = `${ADMIN_CONFIG_COLLECTION}/${DEFAULT_DOC_ID}`;

  const logoUrl = await compressOversizedDataUrl(settings.logoUrl || '');
  const faviconUrl = await compressOversizedDataUrl(settings.faviconUrl || '');

  const publicPayload = stripUndefinedDeep({
    id: DEFAULT_DOC_ID,
    storeName: (settings.storeName?.trim() || 'Classy Cases').slice(0, 120),
    tagline: (settings.tagline || '').trim().slice(0, 300),
    logoUrl,
    faviconUrl,
    orderPrefix: (settings.orderPrefix || '').trim().slice(0, 20),
    takePreOrders: settings.takePreOrders !== false,
    phone: (settings.phone || '').trim().slice(0, 40),
    email: (settings.email || '').trim().slice(0, 254),
    address: (settings.address || '').trim().slice(0, 300),
    openingHours: (settings.openingHours || '').trim().slice(0, 120),
    shippingInsideDhaka: Math.max(0, Number(settings.shippingInsideDhaka) || 0),
    shippingOutsideDhaka: Math.max(0, Number(settings.shippingOutsideDhaka) || 0),
    freeShippingThreshold: Math.max(0, Number(settings.freeShippingThreshold) || 0),
    reviewsEnabled: settings.storefrontConfig?.reviewsEnabled !== false,
    homeReviewsOnlyFiveStar: settings.storefrontConfig?.homeReviewsOnlyFiveStar !== false,
    shopPageColumns: ([2, 3, 4, 5].includes(Number(settings.storefrontConfig?.shopPageColumns))
      ? Number(settings.storefrontConfig?.shopPageColumns)
      : 5),
    homeCustomization: settings.storefrontConfig?.homeCustomization || {},
    headerConfig: settings.headerConfig || {},
    footerConfig: settings.footerConfig || {},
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
    updatedAt: serverTimestamp(),
    updatedByUid: currentUser.uid,
  });

  const adminPayload = stripUndefinedDeep({
    id: DEFAULT_DOC_ID,
    settings: {
      ...settings,
      logoUrl,
      faviconUrl,
    },
    updatedAt: serverTimestamp(),
    updatedByUid: currentUser.uid,
  });

  try {
    await setDoc(doc(db, STORE_SETTINGS_COLLECTION, DEFAULT_DOC_ID), publicPayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, publicPath);
  }

  try {
    await setDoc(doc(db, ADMIN_CONFIG_COLLECTION, DEFAULT_DOC_ID), adminPayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, adminPath);
  }
}

export async function fetchPublicCouponsFromFirestore(): Promise<Coupon[]> {
  try {
    const q = query(collection(db, COUPONS_COLLECTION), where('active', '==', true));
    const snapshot = await getDocs(q);
    return snapshot.docs.map((docSnap) => {
      const d = docSnap.data() as Record<string, unknown>;
      return {
        id: docSnap.id,
        code: typeof d.code === 'string' ? d.code : '',
        discountPercent: typeof d.discountPercent === 'number' ? d.discountPercent : 10,
        active: d.active !== false,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, COUPONS_COLLECTION);
  }
}

export async function fetchAdminCouponsFromFirestore(): Promise<Coupon[]> {
  try {
    const snapshot = await getDocs(collection(db, COUPONS_COLLECTION));
    return snapshot.docs.map((docSnap) => {
      const d = docSnap.data() as Record<string, unknown>;
      return {
        id: docSnap.id,
        code: typeof d.code === 'string' ? d.code : '',
        discountPercent: typeof d.discountPercent === 'number' ? d.discountPercent : 10,
        active: d.active !== false,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, COUPONS_COLLECTION);
  }
}

export async function saveCouponToFirestore(coupon: Coupon): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) return;
  const safeId = sanitizeDocId(coupon.id, 'coup');
  const path = `${COUPONS_COLLECTION}/${safeId}`;
  const docRef = doc(db, COUPONS_COLLECTION, safeId);
  try {
    const existingSnap = await getDoc(docRef);
    const existingCreatedAt = existingSnap.exists()
      ? ((existingSnap.data() as { createdAt?: Timestamp }).createdAt ?? null)
      : null;
    await setDoc(docRef, {
      id: safeId,
      code: ((coupon.code || 'COUPON').trim().toUpperCase()).slice(0, 40),
      discountPercent: Math.min(90, Math.max(1, Math.round(Number(coupon.discountPercent) || 10))),
      active: coupon.active !== false,
      createdAt: existingCreatedAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedByUid: currentUser.uid,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteCouponFromFirestore(couponId: string): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) return;
  const safeId = sanitizeDocId(couponId, 'coup');
  try {
    await deleteDoc(doc(db, COUPONS_COLLECTION, safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `${COUPONS_COLLECTION}/${safeId}`);
  }
}

export async function syncCouponsBatchToFirestore(coupons: Coupon[]): Promise<void> {
  if (!auth.currentUser) return;
  for (const coupon of coupons) {
    await saveCouponToFirestore(coupon);
  }
}

export async function fetchAdminExpensesFromFirestore(): Promise<Expense[]> {
  try {
    const snapshot = await getDocs(collection(db, EXPENSES_COLLECTION));
    return snapshot.docs.map((docSnap) => {
      const d = docSnap.data() as Record<string, unknown>;
      return {
        id: docSnap.id,
        title: typeof d.title === 'string' ? d.title : '',
        category: typeof d.category === 'string' ? d.category : 'General',
        amount: typeof d.amount === 'number' ? d.amount : 0,
        date: typeof d.date === 'string' ? d.date : '',
        note: typeof d.note === 'string' ? d.note : '',
        createdAt: typeof d.createdAtIso === 'string' ? d.createdAtIso : new Date().toISOString(),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, EXPENSES_COLLECTION);
  }
}

export async function saveExpenseToFirestore(expense: Expense): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) return;
  const safeId = sanitizeDocId(expense.id, 'exp');
  const path = `${EXPENSES_COLLECTION}/${safeId}`;
  const docRef = doc(db, EXPENSES_COLLECTION, safeId);
  try {
    const existingSnap = await getDoc(docRef);
    const existingData = existingSnap.exists() ? (existingSnap.data() as Record<string, unknown>) : null;
    const existingCreatedAt = (existingData?.createdAt as Timestamp | undefined) ?? null;
    const preservedCreatedAtIso =
      typeof existingData?.createdAtIso === 'string' && existingData.createdAtIso
        ? existingData.createdAtIso
        : (expense.createdAt || new Date().toISOString()).slice(0, 64);
    await setDoc(docRef, {
      id: safeId,
      title: (expense.title || 'Expense').trim().slice(0, 160),
      category: (expense.category || 'General').trim().slice(0, 80),
      amount: Math.min(100000000, Math.max(0.01, Number(expense.amount) || 1)),
      date: (expense.date || '').trim().slice(0, 40),
      note: (expense.note || '').trim().slice(0, 400),
      createdAtIso: preservedCreatedAtIso,
      createdAt: existingCreatedAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedByUid: currentUser.uid,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteExpenseFromFirestore(expenseId: string): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) return;
  const safeId = sanitizeDocId(expenseId, 'exp');
  try {
    await deleteDoc(doc(db, EXPENSES_COLLECTION, safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `${EXPENSES_COLLECTION}/${safeId}`);
  }
}

export async function syncExpensesBatchToFirestore(expenses: Expense[]): Promise<void> {
  if (!auth.currentUser) return;
  for (const exp of expenses) {
    await saveExpenseToFirestore(exp);
  }
}

export async function fetchPublicReviewsFromFirestore(): Promise<ProductReview[]> {
  try {
    const snapshot = await getDocs(collection(db, REVIEWS_COLLECTION));
    return snapshot.docs
      .map((docSnap) => {
        const d = docSnap.data() as Record<string, unknown>;
        return {
          id: docSnap.id,
          productId: typeof d.productId === 'string' ? d.productId : '',
          authorName: typeof d.authorName === 'string' ? d.authorName : 'Customer',
          deviceModel: typeof d.deviceModel === 'string' ? d.deviceModel : '',
          rating: typeof d.rating === 'number' ? d.rating : 5,
          comment: typeof d.comment === 'string' ? d.comment : '',
          verifiedPurchase: Boolean(d.verifiedPurchase),
          createdAt: typeof d.createdAtIso === 'string' ? d.createdAtIso : new Date().toISOString(),
        };
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, REVIEWS_COLLECTION);
  }
}

export async function saveReviewToFirestore(review: ProductReview): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) return;
  const safeId = sanitizeDocId(review.id, 'rev');
  const path = `${REVIEWS_COLLECTION}/${safeId}`;
  const docRef = doc(db, REVIEWS_COLLECTION, safeId);
  try {
    const existingSnap = await getDoc(docRef);
    const existingData = existingSnap.exists() ? (existingSnap.data() as Record<string, unknown>) : null;
    const existingCreatedAt = (existingData?.createdAt as Timestamp | undefined) ?? null;
    await setDoc(docRef, {
      id: safeId,
      productId:
        typeof existingData?.productId === 'string' && existingData.productId
          ? existingData.productId
          : (review.productId || 'prod').trim().slice(0, 64),
      authorName:
        typeof existingData?.authorName === 'string' && existingData.authorName
          ? existingData.authorName
          : (review.authorName || 'Customer').trim().slice(0, 80),
      deviceModel:
        typeof existingData?.deviceModel === 'string'
          ? existingData.deviceModel
          : (review.deviceModel || '').trim().slice(0, 100),
      rating:
        typeof existingData?.rating === 'number'
          ? existingData.rating
          : Math.min(5, Math.max(1, Math.round(Number(review.rating) || 5))),
      comment:
        typeof existingData?.comment === 'string' && existingData.comment
          ? existingData.comment
          : (review.comment || 'Great product').trim().slice(0, 1000),
      verifiedPurchase: Boolean(review.verifiedPurchase),
      createdAtIso:
        typeof existingData?.createdAtIso === 'string' && existingData.createdAtIso
          ? existingData.createdAtIso
          : (review.createdAt || new Date().toISOString()).slice(0, 64),
      createdAt: existingCreatedAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedByUid: currentUser.uid,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteReviewFromFirestore(reviewId: string): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) return;
  const safeId = sanitizeDocId(reviewId, 'rev');
  try {
    await deleteDoc(doc(db, REVIEWS_COLLECTION, safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `${REVIEWS_COLLECTION}/${safeId}`);
  }
}

export async function syncReviewsBatchToFirestore(reviews: ProductReview[]): Promise<void> {
  if (!auth.currentUser) return;
  for (const rev of reviews) {
    await saveReviewToFirestore(rev);
  }
}

export async function fetchAdminSubscribersFromFirestore(): Promise<Subscriber[]> {
  try {
    const snapshot = await getDocs(collection(db, SUBSCRIBERS_COLLECTION));
    return snapshot.docs.map((docSnap) => {
      const d = docSnap.data() as Record<string, unknown>;
      return {
        id: docSnap.id,
        email: typeof d.email === 'string' ? d.email : '',
        subscribedAt:
          typeof d.subscribedAtIso === 'string' && d.subscribedAtIso
            ? d.subscribedAtIso
            : new Date().toISOString(),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, SUBSCRIBERS_COLLECTION);
  }
}

export async function saveSubscriberToFirestore(subscriber: Subscriber): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) return;
  const safeId = sanitizeDocId(subscriber.id, 'sub');
  const path = `${SUBSCRIBERS_COLLECTION}/${safeId}`;
  const docRef = doc(db, SUBSCRIBERS_COLLECTION, safeId);
  try {
    const existingSnap = await getDoc(docRef);
    const existingCreatedAt = existingSnap.exists()
      ? ((existingSnap.data() as { createdAt?: Timestamp }).createdAt ?? null)
      : null;
    await setDoc(docRef, {
      id: safeId,
      email: (subscriber.email || '').trim().toLowerCase().slice(0, 254),
      subscribedAtIso: (subscriber.subscribedAt || new Date().toISOString()).slice(0, 64),
      createdAt: existingCreatedAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedByUid: currentUser.uid,
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function syncSubscribersBatchToFirestore(subscribers: Subscriber[]): Promise<void> {
  if (!auth.currentUser) return;
  for (const sub of subscribers) {
    if (sub.email && sub.email.includes('@')) {
      await saveSubscriberToFirestore(sub);
    }
  }
}
