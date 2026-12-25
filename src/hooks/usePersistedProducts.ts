import { useCallback, useEffect, useRef, useState } from 'react';
import type { Product } from '../types';
import {
  loadCatalogSnapshotFromIdb,
  type CatalogIdbSnapshot,
} from '../services/catalogIdbCache';
import {
  hasLocalCatalogChanges,
  isUnresolvedImageRef,
  loadCatalogMeta,
  loadStoredProducts,
  saveStoredCatalog,
  subscribeToCatalogStorage,
} from '../services/productStorage';
import { readInitialStoreBootstrap } from '../utils/storeBootstrap';

interface UsePersistedProductsOptions {
  /** When true, only active products are returned (used on the public storefront). */
  activeOnly?: boolean;
}

function filterActive(list: Product[], activeOnly: boolean): Product[] {
  return activeOnly ? list.filter((p) => p.active !== false) : list;
}

function resolveInitialCatalog(activeOnly: boolean): {
  products: Product[];
  hasCached: boolean;
} {
  const stored = loadStoredProducts();
  const meta = loadCatalogMeta();
  const storedComplete =
    stored !== null &&
    !(activeOnly && (meta.incompleteImages || stored.some((p) => isUnresolvedImageRef(p.image))));
  const bootstrap = readInitialStoreBootstrap();
  const bootstrapProducts = Array.isArray(bootstrap?.products) ? bootstrap.products : [];
  const localModified = hasLocalCatalogChanges();

  if (bootstrapProducts.length > 0 && bootstrap?.catalogModified) {
    return {
      products: filterActive(bootstrapProducts, activeOnly),
      hasCached: true,
    };
  }

  if (storedComplete && stored) {
    return {
      products: filterActive(stored, activeOnly),
      hasCached: true,
    };
  }

  // Hold skeleton/loading state while local IndexedDB or remote Firestore catalog resolves
  // rather than flashing factory-default products for 2-3 seconds on new devices.
  return { products: [], hasCached: false };
}

function mergeHydratedImages(
  baseList: Product[],
  idbSnap: CatalogIdbSnapshot | null,
  serverById?: Map<string, Product>
): Product[] {
  const idbById = new Map(
    idbSnap && Array.isArray(idbSnap.products)
      ? idbSnap.products.map((p) => [p.id, p])
      : []
  );
  return baseList.map((p) => {
    const idbMatch = idbById.get(p.id);
    const serverMatch = serverById?.get(p.id);
    const nextImage = !isUnresolvedImageRef(p.image)
      ? p.image
      : idbMatch && !isUnresolvedImageRef(idbMatch.image)
        ? idbMatch.image
        : serverMatch && !isUnresolvedImageRef(serverMatch.image)
          ? serverMatch.image
          : '';
    const nextGallery =
      Array.isArray(p.galleryImages) && p.galleryImages.length > 0
        ? p.galleryImages
        : idbMatch?.galleryImages && idbMatch.galleryImages.length > 0
          ? idbMatch.galleryImages
          : serverMatch?.galleryImages;
    return {
      ...p,
      image: nextImage,
      ...(nextGallery !== undefined ? { galleryImages: nextGallery } : {}),
    };
  });
}

export function usePersistedProducts(options: UsePersistedProductsOptions = {}) {
  const { activeOnly = false } = options;

  const [products, setProductsState] = useState<Product[]>(
    () => resolveInitialCatalog(activeOnly).products
  );

  const [hasCachedCatalog, setHasCachedCatalog] = useState<boolean>(
    () => resolveInitialCatalog(activeOnly).hasCached
  );
  const networkSyncedRef = useRef(false);
  const idbSnapshotRef = useRef<CatalogIdbSnapshot | null>(null);

  useEffect(() => {
    let active = true;
    const meta = loadCatalogMeta();
    const bootstrap = readInitialStoreBootstrap();
    const needsIdbHydration =
      !hasCachedCatalog ||
      meta.incompleteImages ||
      products.some((p) => isUnresolvedImageRef(p.image)) ||
      (!bootstrap?.catalogModified && !hasLocalCatalogChanges());

    void loadCatalogSnapshotFromIdb().then((snap) => {
      if (!active || !snap || snap.products.length === 0) return;
      idbSnapshotRef.current = snap;
      const shouldRestoreIdb =
        needsIdbHydration ||
        (!networkSyncedRef.current && snap.hasLocalChanges);
      if (shouldRestoreIdb && (!networkSyncedRef.current || meta.incompleteImages)) {
        setProductsState((prev) => {
          const base =
            networkSyncedRef.current && prev.length > 0 && meta.incompleteImages
              ? prev
              : snap.products;
          const hydrated = mergeHydratedImages(base, snap);
          return filterActive(hydrated, activeOnly);
        });
        setHasCachedCatalog(true);
      } else {
        setProductsState((prev) => {
          if (!prev.some((p) => isUnresolvedImageRef(p.image))) return prev;
          return filterActive(mergeHydratedImages(prev, snap), activeOnly);
        });
      }
    });

    const unsubscribe = subscribeToCatalogStorage(() => {
      const stored = loadStoredProducts();
      const nextMeta = loadCatalogMeta();
      if (
        stored &&
        !(
          activeOnly &&
          (nextMeta.incompleteImages || stored.some((p) => isUnresolvedImageRef(p.image)))
        )
      ) {
        const hydrated = idbSnapshotRef.current
          ? mergeHydratedImages(stored, idbSnapshotRef.current)
          : stored;
        setProductsState(filterActive(hydrated, activeOnly));
        setHasCachedCatalog(true);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [activeOnly, hasCachedCatalog]);

  const persistProducts = useCallback(
    (nextProducts: Product[], markLocalChanges = true) => {
      networkSyncedRef.current = true;
      saveStoredCatalog(nextProducts, { markLocalChanges });
      setProductsState(filterActive(nextProducts, activeOnly));
      setHasCachedCatalog(true);
    },
    [activeOnly]
  );

  /**
   * Reconciles products fetched from the server with localStorage & IndexedDB.
   * If the server has fresh default seed data (`serverCatalogModified === false`)
   * while the browser holds user-saved products/images, the local catalog is preserved
   * with full IndexedDB images hydrated before syncing or rendering.
   */
  const syncWithServerCatalog = useCallback(
    (serverProducts: Product[], serverCatalogModified: boolean): Product[] => {
      if (serverCatalogModified) {
        networkSyncedRef.current = true;
      }
      const stored = loadStoredProducts();
      const meta = loadCatalogMeta();
      const serverById = new Map(serverProducts.map((sp) => [sp.id, sp]));

      if (!serverCatalogModified && hasLocalCatalogChanges()) {
        if (stored && stored.length > 0) {
          const hydrated =
            meta.incompleteImages || stored.some((p) => isUnresolvedImageRef(p.image))
              ? mergeHydratedImages(stored, idbSnapshotRef.current, serverById)
              : stored;
          if (hydrated.some((p) => isUnresolvedImageRef(p.image)) && !idbSnapshotRef.current) {
            void loadCatalogSnapshotFromIdb().then((snap) => {
              if (!snap || snap.products.length === 0) return;
              idbSnapshotRef.current = snap;
              setProductsState(
                filterActive(mergeHydratedImages(hydrated, snap, serverById), activeOnly)
              );
              setHasCachedCatalog(true);
            });
          } else {
            setProductsState(filterActive(hydrated, activeOnly));
            setHasCachedCatalog(true);
          }
          return hydrated;
        }
        if (idbSnapshotRef.current && idbSnapshotRef.current.products.length > 0) {
          const hydratedIdb = mergeHydratedImages(
            idbSnapshotRef.current.products,
            idbSnapshotRef.current,
            serverById
          );
          setProductsState(filterActive(hydratedIdb, activeOnly));
          setHasCachedCatalog(true);
          return hydratedIdb;
        }
        // IndexedDB might not have resolved yet while localStorage was cleared due to quota:
        // NEVER overwrite IndexedDB with factory-default serverProducts before checking IndexedDB!
        void loadCatalogSnapshotFromIdb().then((snap) => {
          if (snap && snap.products.length > 0) {
            idbSnapshotRef.current = snap;
            const hydratedIdb = mergeHydratedImages(snap.products, snap, serverById);
            setProductsState(filterActive(hydratedIdb, activeOnly));
            setHasCachedCatalog(true);
            return;
          }
          saveStoredCatalog(serverProducts, { markLocalChanges: false });
          setProductsState(filterActive(serverProducts, activeOnly));
          setHasCachedCatalog(true);
        });
        return [];
      }

      const safeServerProducts = mergeHydratedImages(serverProducts, idbSnapshotRef.current);
      if (!serverCatalogModified && !idbSnapshotRef.current) {
        void loadCatalogSnapshotFromIdb().then((snap) => {
          if (snap && snap.products.length > 0 && snap.hasLocalChanges) {
            idbSnapshotRef.current = snap;
            const hydratedIdb = mergeHydratedImages(snap.products, snap, serverById);
            setProductsState(filterActive(hydratedIdb, activeOnly));
            setHasCachedCatalog(true);
            return;
          }
          const nextSafe = snap ? mergeHydratedImages(serverProducts, snap) : safeServerProducts;
          saveStoredCatalog(nextSafe, {
            markLocalChanges: hasLocalCatalogChanges(),
          });
          setProductsState(filterActive(nextSafe, activeOnly));
          setHasCachedCatalog(true);
        });
        return safeServerProducts;
      }

      saveStoredCatalog(safeServerProducts, {
        markLocalChanges: serverCatalogModified || hasLocalCatalogChanges(),
      });
      setProductsState(filterActive(safeServerProducts, activeOnly));
      setHasCachedCatalog(true);
      return safeServerProducts;
    },
    [activeOnly]
  );

  return {
    products,
    hasCachedCatalog,
    persistProducts,
    syncWithServerCatalog,
  };
}
