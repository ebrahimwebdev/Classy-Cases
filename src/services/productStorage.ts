import type { Product } from '../types';
import {
  loadCatalogSnapshotFromIdb,
  saveCatalogSnapshotToIdb,
} from './catalogIdbCache';

export const PRODUCTS_STORAGE_KEY = 'classy_cases_products_v1';
export const IMAGES_STORAGE_KEY = 'classy_cases_images_v1';
export const CATALOG_META_STORAGE_KEY = 'classy_cases_catalog_meta_v1';
export const CATALOG_UPDATED_EVENT = 'classy-cases:catalog-updated';

const IMAGE_REF_PREFIX = 'ls-img://';
const IDB_IMAGE_REF_PREFIX = 'idb-img://';
export const FALLBACK_DEFAULT_PRODUCT_IMAGE =
  '/src/assets/images/case_magsafe_frosted_gold_1795455910914.jpg';

export interface CatalogStorageMeta {
  hasLocalChanges: boolean;
  updatedAt: string;
  incompleteImages?: boolean;
}

export function isUnresolvedImageRef(val: unknown): boolean {
  if (typeof val !== 'string') return true;
  const trimmed = val.trim();
  return (
    !trimmed ||
    trimmed.startsWith(IMAGE_REF_PREFIX) ||
    trimmed.startsWith(IDB_IMAGE_REF_PREFIX)
  );
}

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

function hashDataUrl(value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16)}_${(h2 >>> 0).toString(16)}_${value.length}`;
}

export function loadStoredImages(): Record<string, string> {
  if (!isBrowser()) return {};
  try {
    const raw = window.localStorage.getItem(IMAGES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (typeof val === 'string' && val.length > 0) {
        result[key] = val;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function resolveImageFromStorage(
  refOrUrl: string,
  imageMap?: Record<string, string>
): string {
  if (!refOrUrl || typeof refOrUrl !== 'string') return '';
  const trimmed = refOrUrl.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith(IDB_IMAGE_REF_PREFIX)) {
    return '';
  }
  if (!trimmed.startsWith(IMAGE_REF_PREFIX)) {
    return trimmed;
  }
  const key = trimmed.slice(IMAGE_REF_PREFIX.length);
  const map = imageMap || loadStoredImages();
  return map[key] || '';
}

export function saveImageToStorage(urlOrDataUrl: string): string {
  if (!urlOrDataUrl || typeof urlOrDataUrl !== 'string') return '';
  const trimmed = urlOrDataUrl.trim();
  if (!trimmed.startsWith('data:image/')) {
    return trimmed;
  }
  if (!isBrowser()) return trimmed;

  const key = hashDataUrl(trimmed);
  const existing = loadStoredImages();
  if (existing[key] !== trimmed) {
    existing[key] = trimmed;
    try {
      window.localStorage.setItem(IMAGES_STORAGE_KEY, JSON.stringify(existing));
    } catch {
      return trimmed;
    }
  }
  return `${IMAGE_REF_PREFIX}${key}`;
}

export function loadCatalogMeta(): CatalogStorageMeta {
  if (!isBrowser()) return { hasLocalChanges: false, updatedAt: '', incompleteImages: false };
  try {
    const raw = window.localStorage.getItem(CATALOG_META_STORAGE_KEY);
    if (!raw) return { hasLocalChanges: false, updatedAt: '', incompleteImages: false };
    const parsed = JSON.parse(raw) as Partial<CatalogStorageMeta>;
    return {
      hasLocalChanges: Boolean(parsed?.hasLocalChanges),
      updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : '',
      incompleteImages: Boolean(parsed?.incompleteImages),
    };
  } catch {
    return { hasLocalChanges: false, updatedAt: '', incompleteImages: false };
  }
}

export function hasLocalCatalogChanges(): boolean {
  return loadCatalogMeta().hasLocalChanges;
}

const FACTORY_PRODUCT_IDS = new Set([
  'prod-1',
  'prod-2',
  'prod-3',
  'prod-4',
  'prod-5',
  'prod-6',
]);

export function areProductsAtFactoryDefault(
  products: Product[] | null | undefined
): boolean {
  if (!Array.isArray(products) || products.length === 0) return true;
  if (products.length !== FACTORY_PRODUCT_IDS.size) return false;
  return products.every(
    (p) =>
      FACTORY_PRODUCT_IDS.has(p.id) &&
      !(typeof p.updatedAtMs === 'number' && p.updatedAtMs > 0) &&
      (!p.image || p.image.startsWith('/src/assets/images/')) &&
      (!Array.isArray(p.galleryImages) || p.galleryImages.length === 0)
  );
}

function resolveProductImages(product: Product, imageMap: Record<string, string>): Product {
  const resolvedMain = resolveImageFromStorage(product.image || '', imageMap);
  const resolvedGallery = Array.isArray(product.galleryImages)
    ? product.galleryImages
        .map((img) => resolveImageFromStorage(img, imageMap))
        .filter((img) => img.length > 0)
    : undefined;

  return {
    ...product,
    image: resolvedMain,
    ...(resolvedGallery !== undefined ? { galleryImages: resolvedGallery } : {}),
  };
}

export function loadStoredProducts(): Product[] | null {
  if (!isBrowser()) return null;
  try {
    const raw = window.localStorage.getItem(PRODUCTS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const imageMap = loadStoredImages();
    return parsed
      .filter((item): item is Product => Boolean(item && typeof item === 'object' && typeof item.id === 'string'))
      .map((item) => resolveProductImages(item, imageMap));
  } catch {
    return null;
  }
}

export async function loadBestLocalCatalogSnapshot(): Promise<{
  products: Product[];
  hasLocalChanges: boolean;
  incompleteImages: boolean;
} | null> {
  if (!isBrowser()) return null;
  const stored = loadStoredProducts();
  const meta = loadCatalogMeta();

  const storedNeedsIdb =
    !stored ||
    meta.incompleteImages ||
    stored.some((p) => isUnresolvedImageRef(p.image));

  if (!storedNeedsIdb && stored) {
    return {
      products: stored,
      hasLocalChanges: meta.hasLocalChanges,
      incompleteImages: false,
    };
  }

  const idbSnap = await loadCatalogSnapshotFromIdb().catch(() => null);
  if (idbSnap && idbSnap.products.length > 0) {
    const idbById = new Map(idbSnap.products.map((p) => [p.id, p]));
    if (!stored) {
      const stillMissing = idbSnap.products.some((p) => isUnresolvedImageRef(p.image));
      return {
        products: idbSnap.products,
        hasLocalChanges: idbSnap.hasLocalChanges || meta.hasLocalChanges,
        incompleteImages: stillMissing,
      };
    }

    const hydrated = stored.map((product) => {
      const idbMatch = idbById.get(product.id);
      const nextImage = !isUnresolvedImageRef(product.image)
        ? product.image
        : idbMatch && !isUnresolvedImageRef(idbMatch.image)
          ? idbMatch.image
          : '';
      const nextGallery =
        Array.isArray(product.galleryImages) && product.galleryImages.length > 0
          ? product.galleryImages
          : idbMatch?.galleryImages;
      return {
        ...product,
        image: nextImage,
        ...(nextGallery !== undefined ? { galleryImages: nextGallery } : {}),
      };
    });

    const stillMissing = hydrated.some((p) => isUnresolvedImageRef(p.image));
    return {
      products: hydrated,
      hasLocalChanges: meta.hasLocalChanges || idbSnap.hasLocalChanges,
      incompleteImages: stillMissing,
    };
  }

  if (!stored) return null;
  return {
    products: stored,
    hasLocalChanges: meta.hasLocalChanges,
    incompleteImages: Boolean(meta.incompleteImages) || stored.some((p) => isUnresolvedImageRef(p.image)),
  };
}

function emitCatalogUpdated(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(CATALOG_UPDATED_EVENT));
  } catch {
    // ignore dispatch error
  }
}

export function saveStoredCatalog(
  products: Product[],
  options: { markLocalChanges?: boolean } = {}
): boolean {
  if (!isBrowser()) return false;

  const existingMeta = loadCatalogMeta();
  const nextHasLocalChanges =
    options.markLocalChanges !== undefined
      ? options.markLocalChanges
      : existingMeta.hasLocalChanges;

  void saveCatalogSnapshotToIdb(products, nextHasLocalChanges);

  const nextImageMap: Record<string, string> = {};
  const existingImageMap = loadStoredImages();

  const dehydrateUrl = (rawUrl: string): string => {
    const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
    if (!trimmed) return '';
    if (trimmed.startsWith(IDB_IMAGE_REF_PREFIX)) {
      return '';
    }
    if (trimmed.startsWith(IMAGE_REF_PREFIX)) {
      const refKey = trimmed.slice(IMAGE_REF_PREFIX.length);
      if (existingImageMap[refKey]) {
        nextImageMap[refKey] = existingImageMap[refKey];
        return trimmed;
      }
      return '';
    }
    if (trimmed.startsWith('data:image/')) {
      const key = hashDataUrl(trimmed);
      nextImageMap[key] = trimmed;
      return `${IMAGE_REF_PREFIX}${key}`;
    }
    return trimmed;
  };

  const dehydratedProducts: Product[] = products.map((product) => ({
    ...product,
    image: dehydrateUrl(product.image),
    ...(Array.isArray(product.galleryImages)
      ? {
          galleryImages: product.galleryImages
            .map(dehydrateUrl)
            .filter((img) => img.length > 0),
        }
      : {}),
  }));

  const hasAnyMissingMainImage = dehydratedProducts.some((p) => isUnresolvedImageRef(p.image));
  const meta: CatalogStorageMeta = {
    hasLocalChanges: nextHasLocalChanges,
    updatedAt: new Date().toISOString(),
    incompleteImages: hasAnyMissingMainImage,
  };

  try {
    window.localStorage.setItem(IMAGES_STORAGE_KEY, JSON.stringify(nextImageMap));
    window.localStorage.setItem(PRODUCTS_STORAGE_KEY, JSON.stringify(dehydratedProducts));
    window.localStorage.setItem(CATALOG_META_STORAGE_KEY, JSON.stringify(meta));
    emitCatalogUpdated();
    return true;
  } catch {
    // Fallback 1: keep main images and drop heavy gallery data URLs
    const compactImageMap: Record<string, string> = {};
    const compactProducts: Product[] = products.map((product) => {
      const mainRef = dehydrateUrl(product.image);
      if (mainRef.startsWith(IMAGE_REF_PREFIX)) {
        const k = mainRef.slice(IMAGE_REF_PREFIX.length);
        if (nextImageMap[k]) compactImageMap[k] = nextImageMap[k];
      }
      return {
        ...product,
        image: mainRef,
        galleryImages: Array.isArray(product.galleryImages)
          ? product.galleryImages.filter((g) => !g.startsWith('data:image/'))
          : undefined,
      };
    });

    try {
      window.localStorage.removeItem(IMAGES_STORAGE_KEY);
      window.localStorage.setItem(IMAGES_STORAGE_KEY, JSON.stringify(compactImageMap));
      window.localStorage.setItem(PRODUCTS_STORAGE_KEY, JSON.stringify(compactProducts));
      window.localStorage.setItem(CATALOG_META_STORAGE_KEY, JSON.stringify(meta));
      emitCatalogUpdated();
      return true;
    } catch {
      // Fallback 2: store explicit IDB sentinel instead of erasing image semantics; full images remain in IndexedDB
      try {
        window.localStorage.removeItem(IMAGES_STORAGE_KEY);
        const lightweightProducts: Product[] = compactProducts.map((product) => ({
          ...product,
          image:
            product.image.startsWith(IMAGE_REF_PREFIX) ||
            product.image.startsWith('data:image/') ||
            product.image.startsWith(IDB_IMAGE_REF_PREFIX)
              ? `${IDB_IMAGE_REF_PREFIX}${product.id}`
              : product.image,
        }));
        const hadDataImages =
          Object.keys(compactImageMap).length > 0 ||
          lightweightProducts.some((p) => p.image.startsWith(IDB_IMAGE_REF_PREFIX));
        const lightweightMeta: CatalogStorageMeta = {
          ...meta,
          incompleteImages: hadDataImages || hasAnyMissingMainImage,
        };
        window.localStorage.setItem(PRODUCTS_STORAGE_KEY, JSON.stringify(lightweightProducts));
        window.localStorage.setItem(CATALOG_META_STORAGE_KEY, JSON.stringify(lightweightMeta));
        return false;
      } catch {
        // Last resort: clear stale product cache so deleted products never flash back; IndexedDB keeps full snapshot
        try {
          window.localStorage.removeItem(IMAGES_STORAGE_KEY);
          window.localStorage.removeItem(PRODUCTS_STORAGE_KEY);
          window.localStorage.setItem(
            CATALOG_META_STORAGE_KEY,
            JSON.stringify({ ...meta, incompleteImages: true })
          );
        } catch {
          // ignore storage quota errors
        }
        return false;
      }
    }
  }
}

export function upsertStoredProduct(product: Product): Product[] {
  const current = loadStoredProducts() || [];
  const idx = current.findIndex((p) => p.id === product.id);
  const next =
    idx >= 0
      ? current.map((p, i) => (i === idx ? product : p))
      : [product, ...current];
  saveStoredCatalog(next, { markLocalChanges: true });
  return next;
}

export function removeStoredProduct(productId: string): Product[] {
  const current = loadStoredProducts() || [];
  const next = current.filter((p) => p.id !== productId);
  saveStoredCatalog(next, { markLocalChanges: true });
  return next;
}

export function subscribeToCatalogStorage(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};

  const handleStorage = (event: StorageEvent) => {
    if (
      event.key === null ||
      event.key === PRODUCTS_STORAGE_KEY ||
      event.key === IMAGES_STORAGE_KEY ||
      event.key === CATALOG_META_STORAGE_KEY
    ) {
      onChange();
    }
  };

  window.addEventListener('storage', handleStorage);
  window.addEventListener(CATALOG_UPDATED_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', handleStorage);
    window.removeEventListener(CATALOG_UPDATED_EVENT, onChange);
  };
}
