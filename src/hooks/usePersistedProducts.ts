import { useCallback, useEffect, useRef, useState } from 'react';
import type { Product } from '../types';
import { loadCatalogSnapshotFromIdb } from '../services/catalogIdbCache';
import {
  hasLocalCatalogChanges,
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
  const storedComplete =
    stored !== null && !(activeOnly && loadCatalogMeta().incompleteImages);
  const bootstrap = readInitialStoreBootstrap();
  const bootstrapProducts = Array.isArray(bootstrap?.products) ? bootstrap.products : [];

  if (bootstrapProducts.length > 0) {
    if (!storedComplete || bootstrap?.catalogModified || !hasLocalCatalogChanges()) {
      return {
        products: filterActive(bootstrapProducts, activeOnly),
        hasCached: true,
      };
    }
  }

  if (storedComplete && stored) {
    return {
      products: filterActive(stored, activeOnly),
      hasCached: true,
    };
  }

  return { products: [], hasCached: false };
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

  useEffect(() => {
    let active = true;
    const meta = loadCatalogMeta();
    const bootstrap = readInitialStoreBootstrap();
    const needsIdbHydration =
      !hasCachedCatalog ||
      meta.incompleteImages ||
      (!bootstrap?.catalogModified && !hasLocalCatalogChanges());

    if (needsIdbHydration) {
      void loadCatalogSnapshotFromIdb().then((snap) => {
        if (!active || !snap || snap.products.length === 0) return;
        if (networkSyncedRef.current && !snap.hasLocalChanges) return;
        setProductsState(filterActive(snap.products, activeOnly));
        setHasCachedCatalog(true);
      });
    }

    const unsubscribe = subscribeToCatalogStorage(() => {
      const stored = loadStoredProducts();
      if (stored && !(activeOnly && loadCatalogMeta().incompleteImages)) {
        setProductsState(filterActive(stored, activeOnly));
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
   * Reconciles products fetched from the server with localStorage.
   * If the server has fresh default seed data (`serverCatalogModified === false`)
   * while the browser holds user-saved products/images in localStorage,
   * the localStorage catalog is preserved and returned.
   */
  const syncWithServerCatalog = useCallback(
    (serverProducts: Product[], serverCatalogModified: boolean): Product[] => {
      if (serverCatalogModified) {
        networkSyncedRef.current = true;
      }
      const stored = loadStoredProducts();
      if (!serverCatalogModified && stored && hasLocalCatalogChanges()) {
        const meta = loadCatalogMeta();
        if (meta.incompleteImages) {
          const serverById = new Map(serverProducts.map((sp) => [sp.id, sp]));
          const hydrated = stored.map((p) => {
            if (p.image) return p;
            const match = serverById.get(p.id);
            return match?.image ? { ...p, image: match.image } : p;
          });
          setProductsState(filterActive(hydrated, activeOnly));
          setHasCachedCatalog(true);
          return hydrated;
        }
        const visible = filterActive(stored, activeOnly);
        setProductsState(visible);
        setHasCachedCatalog(true);
        return stored;
      }

      saveStoredCatalog(serverProducts, {
        markLocalChanges: serverCatalogModified || hasLocalCatalogChanges(),
      });
      setProductsState(filterActive(serverProducts, activeOnly));
      setHasCachedCatalog(true);
      return serverProducts;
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
