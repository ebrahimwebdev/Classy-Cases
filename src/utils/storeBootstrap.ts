import type { Category, Product } from '../types';
import type { PublicStoreSettingsPayload } from '../services/storeSettingsFirestore';
import type { HeroPlaybackConfig, HeroVideoSlide } from '../services/heroVideoFirestore';

export interface StorefrontBootstrapReviews {
  reviews: Array<{
    id: string;
    productId: string;
    productTitle: string;
    productImage: string;
    productPrice: number;
    authorName: string;
    city: string;
    deviceModel: string;
    rating: number;
    comment: string;
    verifiedPurchase: boolean;
    createdAt: string;
  }>;
  averageRating: number;
  totalCount: number;
  fiveStarPercent: number;
  onlyFiveStar?: boolean;
}

export interface StorefrontBootstrapPayload {
  settings: PublicStoreSettingsPayload | null;
  categories: Category[];
  products: Product[];
  catalogModified: boolean;
  categoriesModified?: boolean;
  heroVideos: {
    slides: HeroVideoSlide[];
    config: HeroPlaybackConfig | null;
  } | null;
  reviews: StorefrontBootstrapReviews | null;
}

declare global {
  interface Window {
    __CLASSY_STORE_BOOTSTRAP__?: StorefrontBootstrapPayload;
  }
}

export function readInitialStoreBootstrap(): StorefrontBootstrapPayload | null {
  if (typeof window === 'undefined') return null;
  const raw = window.__CLASSY_STORE_BOOTSTRAP__;
  if (!raw || typeof raw !== 'object') return null;
  return raw;
}
