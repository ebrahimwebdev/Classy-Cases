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
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import type { Product } from '../types';
import { compressDataUrlToLimit, normalizeImageUrlForFirestore } from '../utils/imageCompress';

const PRODUCTS_COLLECTION = 'products';
const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
const FALLBACK_PRODUCT_IMAGE = '/src/assets/images/case_magsafe_frosted_gold_1795455910914.jpg';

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

export function sanitizeProductId(rawId: string): string {
  const cleaned = (rawId || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned && ID_PATTERN.test(cleaned) ? cleaned : `prod-${Date.now()}`;
}

export function sanitizeProductSlug(rawSlug: string, fallbackTitle: string): string {
  const source = (rawSlug || '').trim() || (fallbackTitle || '').trim();
  const cleaned = source
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 140);
  return cleaned || `product-${Date.now()}`;
}

function normalizeProductDoc(
  docId: string,
  data: Record<string, unknown>
): Product & { sortOrder: number } {
  const title =
    typeof data.title === 'string' && data.title.trim() ? data.title.trim() : 'Phone Case';
  const slug =
    typeof data.slug === 'string' && data.slug.trim()
      ? data.slug.trim()
      : sanitizeProductSlug('', title);
  const price =
    typeof data.price === 'number' && Number.isFinite(data.price) ? Math.max(0, data.price) : 0;
  const originalPrice =
    typeof data.originalPrice === 'number' && Number.isFinite(data.originalPrice)
      ? Math.max(0, data.originalPrice)
      : price;
  const discountPercent =
    originalPrice > price
      ? Math.round(((originalPrice - price) / originalPrice) * 100)
      : 0;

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
    id: docId,
    title,
    slug,
    category:
      typeof data.category === 'string' && data.category.trim() ? data.category.trim() : 'Motorola',
    brand: typeof data.brand === 'string' ? data.brand : '',
    alsoShowIn: Array.isArray(data.alsoShowIn)
      ? data.alsoShowIn.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [],
    brandModels:
      Array.isArray(data.brandModels) && data.brandModels.length > 0
        ? data.brandModels.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        : ['Standard Fit'],
    variantOptions: Array.isArray(data.variantOptions)
      ? (data.variantOptions as Product['variantOptions'])
      : [],
    variants: Array.isArray(data.variants) ? (data.variants as Product['variants']) : [],
    price,
    originalPrice,
    costPrice:
      typeof data.costPrice === 'number' && Number.isFinite(data.costPrice)
        ? Math.max(0, data.costPrice)
        : 0,
    discountPercent,
    stock:
      typeof data.stock === 'number' && Number.isFinite(data.stock)
        ? Math.max(0, Math.floor(data.stock))
        : 0,
    lowStockThreshold:
      typeof data.lowStockThreshold === 'number' && Number.isFinite(data.lowStockThreshold)
        ? Math.max(0, Math.floor(data.lowStockThreshold))
        : 5,
    trackStock: data.trackStock !== false,
    preOrderMode:
      data.preOrderMode === 'allow' || data.preOrderMode === 'disallow'
        ? data.preOrderMode
        : 'store_default',
    sku: typeof data.sku === 'string' ? data.sku : '',
    image:
      normalizeImageUrlForFirestore(typeof data.image === 'string' ? data.image : '') ||
      FALLBACK_PRODUCT_IMAGE,
    galleryImages: Array.isArray(data.galleryImages)
      ? data.galleryImages
          .map((g) => normalizeImageUrlForFirestore(typeof g === 'string' ? g : ''))
          .filter(Boolean)
          .slice(0, 4)
      : [],
    shortDescription: typeof data.shortDescription === 'string' ? data.shortDescription : '',
    description: typeof data.description === 'string' ? data.description : '',
    requiresShipping: data.requiresShipping !== false,
    weightKg:
      typeof data.weightKg === 'number' && Number.isFinite(data.weightKg)
        ? Math.max(0, data.weightKg)
        : 0.5,
    shippingClass: typeof data.shippingClass === 'string' ? data.shippingClass : 'No class',
    specifications: Array.isArray(data.specifications)
      ? (data.specifications as Product['specifications'])
      : [],
    customerPrompt: typeof data.customerPrompt === 'string' ? data.customerPrompt : '',
    seoTitle: typeof data.seoTitle === 'string' ? data.seoTitle : '',
    seoDescription: typeof data.seoDescription === 'string' ? data.seoDescription : '',
    active: data.active !== false,
    featured: Boolean(data.featured),
    createdAt:
      typeof data.createdAtIso === 'string' && data.createdAtIso
        ? data.createdAtIso
        : new Date().toISOString(),
    updatedAtMs,
    sortOrder:
      typeof data.sortOrder === 'number' && Number.isFinite(data.sortOrder)
        ? data.sortOrder
        : 0,
  };
}

async function prepareProductPayload(
  product: Product,
  uid: string,
  sortOrder: number,
  existingCreatedAt?: Timestamp | null
) {
  const safeId = sanitizeProductId(product.id);
  const safeTitle = (product.title.trim() || 'Phone Case').slice(0, 200);
  const safeSlug = sanitizeProductSlug(product.slug || '', safeTitle);
  const price = Math.max(0, Math.min(10000000, Number(product.price) || 0));
  const originalPrice = Math.max(
    price,
    Math.min(10000000, Number(product.originalPrice) || price)
  );
  const discountPercent =
    originalPrice > price
      ? Math.round(((originalPrice - price) / originalPrice) * 100)
      : 0;

  const compactedMain =
    (await compressDataUrlToLimit(product.image || '', {
      maxChars: 240000,
      maxDimension: 960,
    })) || FALLBACK_PRODUCT_IMAGE;

  const rawGallery = Array.isArray(product.galleryImages) ? product.galleryImages.slice(0, 4) : [];
  const compactedGallery = (
    await Promise.all(
      rawGallery.map((img) =>
        compressDataUrlToLimit(img, {
          maxChars: 130000,
          maxDimension: 840,
        })
      )
    )
  ).filter((g) => g.length > 0 && g.length <= 160000);

  const nowMs =
    typeof product.updatedAtMs === 'number' && product.updatedAtMs > 0
      ? product.updatedAtMs
      : Date.now();

  return stripUndefinedDeep({
    id: safeId,
    title: safeTitle,
    slug: safeSlug,
    category: (product.category?.trim() || 'Motorola').slice(0, 100),
    brand: (product.brand || '').trim().slice(0, 100),
    alsoShowIn: Array.isArray(product.alsoShowIn)
      ? product.alsoShowIn.map((c) => String(c).trim().slice(0, 100)).filter(Boolean).slice(0, 20)
      : [],
    brandModels:
      Array.isArray(product.brandModels) && product.brandModels.length > 0
        ? product.brandModels.map((m) => String(m).trim().slice(0, 120)).filter(Boolean).slice(0, 50)
        : ['Standard Fit'],
    variantOptions: Array.isArray(product.variantOptions)
      ? product.variantOptions.slice(0, 10).map((o) => ({
          name: String(o.name || '').trim().slice(0, 80),
          values: Array.isArray(o.values)
            ? o.values.map((v) => String(v).trim().slice(0, 80)).filter(Boolean).slice(0, 30)
            : [],
        }))
      : [],
    variants: Array.isArray(product.variants)
      ? product.variants.slice(0, 50).map((v, idx) => ({
          id: String(v.id || `var-${idx + 1}`).trim().slice(0, 64),
          label: String(v.label || '').trim().slice(0, 120),
          sku: String(v.sku || '').trim().slice(0, 80),
          price: Math.max(0, Number(v.price) || price),
          stock: Math.max(0, Math.floor(Number(v.stock) || 0)),
          active: v.active !== false,
        }))
      : [],
    price,
    originalPrice,
    costPrice: Math.max(0, Math.min(10000000, Number(product.costPrice) || 0)),
    discountPercent,
    stock: Math.max(0, Math.min(1000000, Math.floor(Number(product.stock) || 0))),
    lowStockThreshold: Math.max(
      0,
      Math.min(100000, Math.floor(Number(product.lowStockThreshold ?? 5) || 5))
    ),
    trackStock: product.trackStock !== false,
    preOrderMode:
      product.preOrderMode === 'allow' || product.preOrderMode === 'disallow'
        ? product.preOrderMode
        : 'store_default',
    sku: (product.sku || '').trim().slice(0, 80),
    image: compactedMain.slice(0, 320000),
    galleryImages: compactedGallery,
    shortDescription: (product.shortDescription || '').trim().slice(0, 600),
    description: (product.description || '').trim().slice(0, 4000),
    requiresShipping: product.requiresShipping !== false,
    weightKg: Math.max(0, Math.min(500, Number(product.weightKg ?? 0.5) || 0.5)),
    shippingClass: (product.shippingClass || 'No class').trim().slice(0, 80),
    specifications: Array.isArray(product.specifications)
      ? product.specifications.slice(0, 30).map((s) => ({
          label: String(s.label || '').trim().slice(0, 100),
          value: String(s.value || '').trim().slice(0, 300),
        }))
      : [],
    customerPrompt: (product.customerPrompt || '').trim().slice(0, 300),
    seoTitle: (product.seoTitle || '').trim().slice(0, 200),
    seoDescription: (product.seoDescription || '').trim().slice(0, 400),
    active: product.active !== false,
    featured: Boolean(product.featured),
    createdAtIso: (product.createdAt || new Date().toISOString()).slice(0, 64),
    sortOrder: Math.min(10000, Math.max(0, Math.round(Number(sortOrder) || 0))),
    updatedAtMs: nowMs,
    createdAt: existingCreatedAt || serverTimestamp(),
    updatedAt: serverTimestamp(),
    updatedByUid: uid,
  });
}

export async function fetchPublicProductsFromFirestore(): Promise<Product[]> {
  try {
    const q = query(collection(db, PRODUCTS_COLLECTION), where('active', '==', true));
    const snapshot = await getDocs(q);
    return snapshot.docs
      .map((docSnap) =>
        normalizeProductDoc(docSnap.id, docSnap.data() as Record<string, unknown>)
      )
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
      .map((docSnap) =>
        normalizeProductDoc(docSnap.id, docSnap.data() as Record<string, unknown>)
      )
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map(({ sortOrder: _sortOrder, ...prod }) => prod);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, PRODUCTS_COLLECTION);
  }
}

export async function saveProductToFirestore(
  product: Product,
  sortOrder = 0
): Promise<Product> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Please connect your Google admin account before saving products to Firestore.');
  }

  const safeId = sanitizeProductId(product.id);
  const path = `${PRODUCTS_COLLECTION}/${safeId}`;
  const ref = doc(db, PRODUCTS_COLLECTION, safeId);

  try {
    const existingSnap = await getDoc(ref);
    const existingCreatedAt = existingSnap.exists()
      ? ((existingSnap.data() as { createdAt?: Timestamp }).createdAt ?? null)
      : null;

    const payload = await prepareProductPayload(
      { ...product, id: safeId },
      currentUser.uid,
      sortOrder,
      existingCreatedAt
    );
    await setDoc(ref, payload);
    return {
      ...product,
      id: safeId,
      image: payload.image,
      galleryImages: payload.galleryImages,
      updatedAtMs: payload.updatedAtMs,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteProductFromFirestore(productId: string): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Please connect your Google admin account before deleting products from Firestore.');
  }

  const safeId = sanitizeProductId(productId);
  const path = `${PRODUCTS_COLLECTION}/${safeId}`;
  try {
    await deleteDoc(doc(db, PRODUCTS_COLLECTION, safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function syncProductsToFirestore(
  products: Product[],
  options: { removeStaleRemote?: boolean } = {}
): Promise<Product[]> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Please connect your Google admin account to sync products with Firestore.');
  }

  try {
    const existingSnap = await getDocs(collection(db, PRODUCTS_COLLECTION));
    const existingCreatedMap = new Map<string, Timestamp>();
    existingSnap.docs.forEach((d) => {
      const ts = (d.data() as { createdAt?: Timestamp }).createdAt;
      if (ts) existingCreatedMap.set(d.id, ts);
    });

    const keepIds = new Set<string>();
    const payloads = await Promise.all(
      products.map((product, index) => {
        const safeId = sanitizeProductId(product.id);
        keepIds.add(safeId);
        return prepareProductPayload(
          { ...product, id: safeId },
          currentUser.uid,
          index,
          existingCreatedMap.get(safeId) || null
        );
      })
    );

    const chunkSize = 200;
    for (let start = 0; start < payloads.length; start += chunkSize) {
      const batch = writeBatch(db);
      const end = Math.min(payloads.length, start + chunkSize);
      for (let i = start; i < end; i += 1) {
        const payload = payloads[i];
        batch.set(doc(db, PRODUCTS_COLLECTION, payload.id), payload);
      }
      await batch.commit();
    }

    if (options.removeStaleRemote) {
      const staleIds = existingSnap.docs.map((d) => d.id).filter((id) => !keepIds.has(id));
      for (let start = 0; start < staleIds.length; start += chunkSize) {
        const batch = writeBatch(db);
        staleIds.slice(start, start + chunkSize).forEach((id) => {
          batch.delete(doc(db, PRODUCTS_COLLECTION, id));
        });
        await batch.commit();
      }
    }

    return products.map((product, index) => ({
      ...product,
      id: payloads[index].id,
      image: payloads[index].image,
      galleryImages: payloads[index].galleryImages,
      updatedAtMs: payloads[index].updatedAtMs,
    }));
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, PRODUCTS_COLLECTION);
  }
}
