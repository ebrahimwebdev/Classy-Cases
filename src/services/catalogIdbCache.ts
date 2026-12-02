import type { Product } from '../types';

const DB_NAME = 'classy_cases_catalog_idb_v1';
const STORE_NAME = 'catalog_snapshots';
const SNAPSHOT_KEY = 'products_v1';

export interface CatalogIdbSnapshot {
  products: Product[];
  hasLocalChanges: boolean;
  updatedAt: string;
}

function hasIndexedDb(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

function hasResolvedImageValue(val: unknown): val is string {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  return (
    trimmed.length > 0 &&
    !trimmed.startsWith('ls-img://') &&
    !trimmed.startsWith('idb-img://')
  );
}

function openCatalogDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveCatalogSnapshotToIdb(
  products: Product[],
  hasLocalChanges: boolean
): Promise<void> {
  const db = await openCatalogDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);

      const finishWrite = (existingMap: Map<string, Product>) => {
        const mergedProducts = products.map((product) => {
          const prev = existingMap.get(product.id);
          const nextImage = hasResolvedImageValue(product.image)
            ? product.image
            : prev && hasResolvedImageValue(prev.image)
              ? prev.image
              : '';
          const nextGallery =
            Array.isArray(product.galleryImages) && product.galleryImages.length > 0
              ? product.galleryImages
              : prev?.galleryImages;
          return {
            ...product,
            image: nextImage,
            ...(nextGallery !== undefined ? { galleryImages: nextGallery } : {}),
          };
        });

        const payload: CatalogIdbSnapshot = {
          products: mergedProducts,
          hasLocalChanges,
          updatedAt: new Date().toISOString(),
        };
        store.put(payload, SNAPSHOT_KEY);
      };

      const needsExistingLookup = products.some((p) => !hasResolvedImageValue(p.image));
      if (needsExistingLookup) {
        const getReq = store.get(SNAPSHOT_KEY);
        getReq.onsuccess = () => {
          const prevSnap = getReq.result as Partial<CatalogIdbSnapshot> | undefined;
          const prevMap = new Map<string, Product>(
            Array.isArray(prevSnap?.products) ? prevSnap.products.map((p) => [p.id, p]) : []
          );
          finishWrite(prevMap);
        };
        getReq.onerror = () => finishWrite(new Map());
      } else {
        finishWrite(new Map());
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    // ignore IndexedDB errors
  } finally {
    try {
      db.close();
    } catch {
      // ignore close errors
    }
  }
}

export async function loadCatalogSnapshotFromIdb(): Promise<CatalogIdbSnapshot | null> {
  const db = await openCatalogDb();
  if (!db) return null;
  try {
    return await new Promise<CatalogIdbSnapshot | null>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(SNAPSHOT_KEY);
      req.onsuccess = () => {
        const val = req.result as Partial<CatalogIdbSnapshot> | undefined;
        if (val && Array.isArray(val.products)) {
          resolve({
            products: val.products,
            hasLocalChanges: Boolean(val.hasLocalChanges),
            updatedAt: typeof val.updatedAt === 'string' ? val.updatedAt : '',
          });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
      // ignore close errors
    }
  }
}
