import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { formatTaka, type PhoneCaseProduct } from '../models/phoneCase';
import {
  areUntouchedDefaultSlides,
  DEFAULT_HERO_CONFIG,
  DEFAULT_HERO_MOBILE_LAYOUT,
  DEFAULT_HERO_VIDEO_SLIDES,
  fetchPublicHeroConfig,
  fetchPublicHeroSlides,
  getHeroCandidateTimestamp,
  loadCachedHeroState,
  resolveLatestHeroState,
  saveCachedHeroState,
  type HeroMobileLayoutConfig,
  type HeroPlaybackConfig,
  type HeroVideoSlide,
} from '../services/heroVideoFirestore';
import { readInitialStoreBootstrap } from '../utils/storeBootstrap';
import { fetchWithTimeout, withTimeout } from '../utils/asyncTimeout';

interface HeroBannerProps {
  products: PhoneCaseProduct[];
  onShopNow: (category?: string) => void;
  onInspectProduct: (product: PhoneCaseProduct) => void;
}

function forcePlayVideo(videoEl: HTMLVideoElement | null) {
  if (!videoEl) return;
  videoEl.defaultMuted = true;
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.setAttribute('muted', '');
  videoEl.setAttribute('playsinline', '');
  videoEl.setAttribute('webkit-playsinline', 'true');
  if (videoEl.paused) {
    const playPromise = videoEl.play();
    if (playPromise !== undefined) {
      playPromise.catch(() => {
        // Browser autoplay policy fallback: will resume on first pointer/touch or metadata ready
      });
    }
  }
}

export function HeroBanner({
  products,
  onShopNow,
  onInspectProduct,
}: HeroBannerProps) {
  const initialCacheRef = useRef(loadCachedHeroState());
  const initialBootstrapHeroRef = useRef(readInitialStoreBootstrap()?.heroVideos || null);
  const initialResolvedHero = useMemo(() => {
    const cached = initialCacheRef.current;
    const boot = initialBootstrapHeroRef.current;
    const bootSlides = Array.isArray(boot?.slides)
      ? boot.slides.filter((s) => s.active !== false)
      : [];
    const bootHasCustomOrTimestamped =
      bootSlides.length > 0 &&
      (!areUntouchedDefaultSlides(bootSlides) ||
        getHeroCandidateTimestamp(bootSlides, boot?.config || null) > 0);
    if (bootHasCustomOrTimestamped || cached?.slides?.length) {
      return resolveLatestHeroState({
        serverSlides: bootHasCustomOrTimestamped ? bootSlides : [],
        serverConfig: boot?.config || null,
        remoteSlides: [],
        remoteConfig: null,
        cached,
      });
    }
    return null;
  }, []);

  const [slides, setSlides] = useState<HeroVideoSlide[]>(
    () => initialResolvedHero?.slides || []
  );
  const [heroReady, setHeroReady] = useState<boolean>(
    () => Boolean(initialResolvedHero?.slides?.length)
  );
  const [autoAdvanceSeconds, setAutoAdvanceSeconds] = useState<number>(
    () =>
      initialResolvedHero?.config?.autoAdvanceSeconds ??
      DEFAULT_HERO_CONFIG.autoAdvanceSeconds
  );
  const [mobileLayout, setMobileLayout] = useState<HeroMobileLayoutConfig>(() => ({
    ...DEFAULT_HERO_MOBILE_LAYOUT,
    ...(initialResolvedHero?.config?.mobileLayout || {}),
  }));
  const [activeIndex, setActiveIndex] = useState<number>(() => {
    const initSlides = initialResolvedHero?.slides;
    const activeId = initialResolvedHero?.config?.activeSlideId;
    if (initSlides && activeId) {
      const idx = initSlides.findIndex((s) => s.id === activeId);
      if (idx >= 0) return idx;
    }
    return 0;
  });
  const [videoFailed, setVideoFailed] = useState<Record<string, boolean>>({});
  const [posterFailed, setPosterFailed] = useState<Record<string, boolean>>({});
  const [activeVideoCanPlay, setActiveVideoCanPlay] = useState(false);
  const [preloadNextReady, setPreloadNextReady] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hasAppliedInitialSelectionRef = useRef<boolean>(
    Boolean(initialResolvedHero?.slides?.length)
  );
  const lastSyncedActiveIdRef = useRef<string>(
    initialResolvedHero?.config?.activeSlideId || ''
  );
  const lastSlidesJsonRef = useRef<string>(
    initialResolvedHero?.slides ? JSON.stringify(initialResolvedHero.slides) : ''
  );

  const applyResolvedHero = useCallback(
    (
      nextSlides: HeroVideoSlide[],
      activeConfig: HeroPlaybackConfig | null,
      forceSelectActiveId = false,
      persistCache = true
    ) => {
      const nextJson = JSON.stringify(nextSlides);
      const slidesChanged = nextJson !== lastSlidesJsonRef.current;
      if (slidesChanged) {
        lastSlidesJsonRef.current = nextJson;
        setSlides(nextSlides);
        setVideoFailed((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      }
      setHeroReady(true);

      const nextMobileLayout: HeroMobileLayoutConfig = activeConfig?.mobileLayout
        ? { ...DEFAULT_HERO_MOBILE_LAYOUT, ...activeConfig.mobileLayout }
        : DEFAULT_HERO_MOBILE_LAYOUT;
      setMobileLayout((prev) =>
        JSON.stringify(prev) === JSON.stringify(nextMobileLayout) ? prev : nextMobileLayout
      );

      const nextAutoAdvance =
        typeof activeConfig?.autoAdvanceSeconds === 'number' &&
        Number.isFinite(activeConfig.autoAdvanceSeconds)
          ? activeConfig.autoAdvanceSeconds
          : DEFAULT_HERO_CONFIG.autoAdvanceSeconds;
      setAutoAdvanceSeconds((prev) => (prev === nextAutoAdvance ? prev : nextAutoAdvance));

      const incomingActiveId = activeConfig?.activeSlideId || '';
      const activeIdChanged =
        Boolean(incomingActiveId) && incomingActiveId !== lastSyncedActiveIdRef.current;

      if (
        incomingActiveId &&
        (!hasAppliedInitialSelectionRef.current ||
          forceSelectActiveId ||
          activeIdChanged ||
          slidesChanged)
      ) {
        const matchIdx = nextSlides.findIndex((s) => s.id === incomingActiveId);
        if (matchIdx >= 0) {
          setActiveIndex(matchIdx);
        } else if (slidesChanged) {
          setActiveIndex(0);
        }
        lastSyncedActiveIdRef.current = incomingActiveId;
        hasAppliedInitialSelectionRef.current = true;
      } else if (slidesChanged && !hasAppliedInitialSelectionRef.current) {
        setActiveIndex(0);
        hasAppliedInitialSelectionRef.current = true;
      }

      if (persistCache) {
        saveCachedHeroState(nextSlides, {
          activeSlideId: incomingActiveId || nextSlides[0]?.id || '',
          autoAdvanceSeconds: nextAutoAdvance,
          mobileLayout: nextMobileLayout,
          updatedAtMs: activeConfig?.updatedAtMs,
        });
      }
    },
    []
  );

  const loadPersistedHeroSlides = useCallback(
    async (forceSelectActiveId = false) => {
      const cachedHero = loadCachedHeroState();

      const serverPromise = fetchWithTimeout('/api/hero-videos', { cache: 'no-store' }, 5000)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null) as Promise<{
        slides?: HeroVideoSlide[];
        config?: HeroPlaybackConfig | null;
      } | null>;

      const firestorePromise = withTimeout(
        Promise.all([
          fetchPublicHeroSlides().catch(() => [] as HeroVideoSlide[]),
          fetchPublicHeroConfig().catch(() => null as HeroPlaybackConfig | null),
        ]),
        6000,
        'Hero Firestore fetch'
      ).catch(() => [[], null] as [HeroVideoSlide[], HeroPlaybackConfig | null]);

      void serverPromise.then((serverRes) => {
        if (!serverRes) return;
        const earlyServerSlides = Array.isArray(serverRes.slides)
          ? serverRes.slides.filter((s) => s.active !== false)
          : [];
        if (earlyServerSlides.length === 0) return;
        const serverIsReal =
          !areUntouchedDefaultSlides(earlyServerSlides) ||
          getHeroCandidateTimestamp(earlyServerSlides, serverRes.config || null) > 0;
        if (!serverIsReal && !cachedHero?.slides?.length) return;
        const earlyResolved = resolveLatestHeroState({
          serverSlides: earlyServerSlides,
          serverConfig: serverRes.config || null,
          remoteSlides: [],
          remoteConfig: null,
          cached: cachedHero,
        });
        applyResolvedHero(earlyResolved.slides, earlyResolved.config, forceSelectActiveId, false);
      });

      try {
        const [serverRes, remoteResult] = await Promise.all([serverPromise, firestorePromise]);
        const currentServerSlides = Array.isArray(serverRes?.slides)
          ? serverRes.slides.filter((s) => s.active !== false)
          : [];
        const currentServerConfig = serverRes?.config || null;
        const [remoteSlides, remoteConfig] = remoteResult;

        const resolved = resolveLatestHeroState({
          serverSlides: currentServerSlides,
          serverConfig: currentServerConfig,
          remoteSlides,
          remoteConfig,
          cached: cachedHero,
        });
        applyResolvedHero(
          resolved.slides,
          resolved.config,
          forceSelectActiveId,
          resolved.source !== 'default'
        );
      } catch {
        setHeroReady((ready) => {
          if (!ready) {
            setSlides(cachedHero?.slides || DEFAULT_HERO_VIDEO_SLIDES);
          }
          return true;
        });
      }
    },
    [applyResolvedHero]
  );

  useEffect(() => {
    void loadPersistedHeroSlides(false);
    function handleRefresh() {
      void loadPersistedHeroSlides(true);
    }
    window.addEventListener('hero-videos-updated', handleRefresh);
    return () => window.removeEventListener('hero-videos-updated', handleRefresh);
  }, [loadPersistedHeroSlides]);

  const safeIndex = activeIndex < slides.length ? activeIndex : 0;
  const currentSlide = slides[safeIndex] || DEFAULT_HERO_VIDEO_SLIDES[0];
  const nextSlide =
    slides.length > 1 ? slides[(safeIndex + 1) % slides.length] : null;

  const matchedProduct = useMemo(() => {
    return (
      products.find((p) => p.id === currentSlide.featuredProductId) ||
      products.find(
        (p) =>
          currentSlide.categoryTarget !== 'All' &&
          p.category.toLowerCase() === currentSlide.categoryTarget.toLowerCase()
      ) ||
      products[0] ||
      null
    );
  }, [products, currentSlide]);

  const displayPrice = matchedProduct?.price ?? currentSlide.startingPrice;

  // Enforce DOM muted/playsInline attributes synchronously and trigger playback immediately
  useLayoutEffect(() => {
    const el = videoRef.current;
    if (!heroReady || videoFailed[currentSlide.id]) {
      setActiveVideoCanPlay(false);
      return;
    }
    setActiveVideoCanPlay(Boolean(el && el.readyState >= 2));
    forcePlayVideo(el);
  }, [heroReady, safeIndex, currentSlide.id, currentSlide.videoSrc, videoFailed]);

  useEffect(() => {
    function handleVisibility() {
      if (document.visibilityState === 'visible') {
        forcePlayVideo(videoRef.current);
      }
    }
    function handleFirstInteraction() {
      const el = videoRef.current;
      if (el && el.paused) {
        forcePlayVideo(el);
      }
    }
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pointerdown', handleFirstInteraction, { passive: true });
    window.addEventListener('touchstart', handleFirstInteraction, { passive: true });
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pointerdown', handleFirstInteraction);
      window.removeEventListener('touchstart', handleFirstInteraction);
    };
  }, []);

  // Auto-advance slides continuously
  useEffect(() => {
    if (slides.length <= 1) return;
    const intervalMs = Math.max(3, autoAdvanceSeconds) * 1000;
    const timer = window.setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % slides.length);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [slides.length, autoAdvanceSeconds]);

  // Delay next-slide video preload by 3s so product cards and thumbnails load without bandwidth contention
  useEffect(() => {
    if (!activeVideoCanPlay) {
      setPreloadNextReady(false);
      return;
    }
    const timer = window.setTimeout(() => setPreloadNextReady(true), 3000);
    return () => window.clearTimeout(timer);
  }, [activeVideoCanPlay, safeIndex]);

  function handlePrevSlide() {
    setActiveIndex((prev) => (prev - 1 + slides.length) % slides.length);
  }

  function handleNextSlide() {
    setActiveIndex((prev) => (prev + 1) % slides.length);
  }

  const mobileAlignClass =
    mobileLayout.position === 'bottom-left'
      ? 'items-end sm:items-center'
      : mobileLayout.position === 'top-left'
        ? 'items-start sm:items-center'
        : 'items-center';

  const mobilePaddingYClass =
    mobileLayout.position === 'bottom-left'
      ? 'pt-6 pb-8 sm:py-16'
      : mobileLayout.position === 'top-left'
        ? 'pt-6 pb-10 sm:py-16'
        : 'py-10 sm:py-16';

  const mobilePaddingXClass = mobileLayout.showArrows
    ? 'px-11 sm:px-14 lg:px-8'
    : 'px-5 sm:px-14 lg:px-8';

  const mobileHeadlineClass =
    mobileLayout.textSize === 'xs'
      ? 'text-[15px] leading-[1.2] sm:text-[clamp(2.25rem,4.4vw,3.35rem)] sm:leading-[1.08]'
      : mobileLayout.textSize === 'sm'
        ? 'text-lg leading-[1.18] sm:text-[clamp(2.25rem,4.4vw,3.35rem)] sm:leading-[1.08]'
        : 'text-xl leading-[1.15] sm:text-[clamp(2.25rem,4.4vw,3.35rem)] sm:leading-[1.08]';

  const showMobileCtaRow =
    mobileLayout.showExploreButton || (mobileLayout.showProductButton && Boolean(matchedProduct));

  const hasValidPoster =
    Boolean(currentSlide.posterSrc) && !posterFailed[currentSlide.id];

  return (
    <section
      aria-label="Featured Video Showcase Hero"
      className="relative w-full overflow-hidden bg-[#1B0204]"
    >
      {/* Full-Bleed Video Backdrop */}
      <div
        className={`relative w-full min-h-[250px] sm:min-h-[450px] lg:min-h-[520px] flex bg-[#1B0204] ${mobileAlignClass}`}
      >
        {!heroReady ? (
          <div
            aria-hidden="true"
            className="absolute inset-0 w-full h-full bg-[#1B0204]"
          />
        ) : videoFailed[currentSlide.id] || !currentSlide.videoSrc ? (
          hasValidPoster ? (
            <img
              src={currentSlide.posterSrc}
              alt={currentSlide.posterAlt || currentSlide.headline}
              referrerPolicy="no-referrer"
              onError={() =>
                setPosterFailed((prev) => ({ ...prev, [currentSlide.id]: true }))
              }
              className="absolute inset-0 w-full h-full object-cover object-center"
            />
          ) : (
            <div
              aria-hidden="true"
              className="absolute inset-0 w-full h-full bg-gradient-to-br from-[#2B0407] via-[#1B0204] to-[#0E0102]"
            />
          )
        ) : (
          <>
            {hasValidPoster && (
              <img
                src={currentSlide.posterSrc}
                alt={currentSlide.posterAlt || currentSlide.headline}
                referrerPolicy="no-referrer"
                onError={() =>
                  setPosterFailed((prev) => ({ ...prev, [currentSlide.id]: true }))
                }
                className="absolute inset-0 w-full h-full object-cover object-center"
              />
            )}
            <video
              key={currentSlide.videoSrc}
              ref={videoRef}
              src={currentSlide.videoSrc}
              poster={hasValidPoster ? currentSlide.posterSrc : undefined}
              autoPlay
              muted
              loop
              playsInline
              preload="auto"
              onLoadedMetadata={(e) => forcePlayVideo(e.currentTarget)}
              onLoadedData={(e) => {
                setActiveVideoCanPlay(true);
                forcePlayVideo(e.currentTarget);
              }}
              onCanPlay={(e) => {
                setActiveVideoCanPlay(true);
                forcePlayVideo(e.currentTarget);
              }}
              onPlaying={() => setActiveVideoCanPlay(true)}
              onError={() =>
                setVideoFailed((prev) => ({ ...prev, [currentSlide.id]: true }))
              }
              className={`absolute inset-0 w-full h-full object-cover object-center transition-opacity duration-300 ${
                !hasValidPoster || activeVideoCanPlay ? 'opacity-100' : 'opacity-0'
              }`}
            />
            {activeVideoCanPlay &&
              preloadNextReady &&
              nextSlide &&
              nextSlide.videoSrc &&
              nextSlide.videoSrc !== currentSlide.videoSrc && (
                <video
                  key={`preload-${nextSlide.videoSrc}`}
                  src={nextSlide.videoSrc}
                  preload="auto"
                  muted
                  playsInline
                  aria-hidden="true"
                  className="hidden"
                />
              )}
          </>
        )}

        {/* Mobile Contrast Scrim (light gradient at bottom for text legibility without darkening video) */}
        <div
          aria-hidden="true"
          className="sm:hidden pointer-events-none absolute inset-0 bg-gradient-to-t from-[#140203]/45 via-[#140203]/10 to-transparent"
        />

        {/* Desktop Editorial Contrast Scrim (subtle left-side gradient fading cleanly to transparent) */}
        <div
          aria-hidden="true"
          className="hidden sm:block pointer-events-none absolute inset-0 bg-gradient-to-r from-[#140203]/45 via-[#140203]/15 to-transparent"
        />

        {/* Foreground Content Aligned to Storefront Container */}
        {heroReady && (
          <div
            className={`relative z-10 w-full max-w-[1180px] mx-auto ${mobilePaddingXClass} ${mobilePaddingYClass}`}
          >
            <div className="max-w-xl">
              <p
                className={`${
                  mobileLayout.showKicker ? 'block' : 'hidden sm:block'
                } text-[10px] sm:text-xs font-medium uppercase tracking-[1.75px] text-[#F2E8D2]/95 drop-shadow-[0_1px_6px_rgba(0,0,0,0.45)]`}
              >
                {currentSlide.kicker}
              </p>

              <h1
                className={`${
                  mobileLayout.showKicker ? 'mt-1.5 sm:mt-3' : 'mt-0 sm:mt-3'
                } font-brand ${mobileHeadlineClass} font-semibold tracking-tight text-[#FBF6EA] text-balance max-w-[230px] sm:max-w-none drop-shadow-[0_2px_10px_rgba(0,0,0,0.45)]`}
              >
                <button
                  type="button"
                  onClick={() => onShopNow(currentSlide.categoryTarget || 'All')}
                  className="text-left hover:opacity-90 transition-opacity focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white rounded cursor-pointer"
                >
                  {currentSlide.headline}
                </button>
              </h1>

              <p
                className={`${
                  mobileLayout.showDescription ? 'block' : 'hidden sm:block'
                } mt-1.5 sm:mt-3.5 text-xs sm:text-[15px] font-normal leading-relaxed text-[#F2E8D2]/95 max-w-md drop-shadow-[0_1px_6px_rgba(0,0,0,0.45)]`}
              >
                {currentSlide.description}
              </p>

              <div
                className={`${
                  showMobileCtaRow ? 'flex' : 'hidden sm:flex'
                } mt-2.5 sm:mt-7 flex-wrap items-center gap-2 sm:gap-3`}
              >
                <button
                  type="button"
                  onClick={() => onShopNow(currentSlide.categoryTarget || 'All')}
                  className={`${
                    mobileLayout.showExploreButton
                      ? 'inline-flex'
                      : 'hidden sm:inline-flex'
                  } px-3.5 py-1.5 sm:px-6 sm:py-3 rounded-lg sm:rounded-xl bg-white/15 backdrop-blur-md border border-white/45 text-[#FBF6EA] text-[11px] sm:text-sm font-semibold items-center gap-1.5 sm:gap-2 hover:bg-[#F2E8D2] hover:text-[#650108] hover:border-[#F2E8D2] transition-all whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer`}
                >
                  <span>Explore</span>
                  <ArrowRight className="w-3 h-3 sm:w-4 sm:h-4 shrink-0" />
                </button>

                {matchedProduct && (
                  <button
                    type="button"
                    onClick={() => onInspectProduct(matchedProduct)}
                    className={`${
                      mobileLayout.showProductButton
                        ? 'inline-flex'
                        : 'hidden sm:inline-flex'
                    } px-3 py-1.5 sm:px-4 sm:py-3 rounded-lg sm:rounded-xl bg-[#650108]/80 backdrop-blur-sm border border-[#F2E8D2]/25 text-[#F2E8D2] text-[11px] sm:text-sm font-semibold items-center gap-1.5 sm:gap-2 hover:bg-[#650108] hover:border-[#F2E8D2]/55 transition-colors whitespace-nowrap shrink-0 cursor-pointer`}
                  >
                    <span className="max-w-[145px] sm:max-w-[175px] truncate">
                      {matchedProduct.title}
                    </span>
                    <span className="font-bold tabular-nums text-[#FBF6EA]">
                      {formatTaka(displayPrice)}
                    </span>
                    <ArrowUpRight className="w-3 h-3 sm:w-3.5 sm:h-3.5 shrink-0" />
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Subtle Left / Right Slide Chevrons */}
        {heroReady && slides.length > 1 && (
          <>
            <button
              type="button"
              onClick={handlePrevSlide}
              aria-label="Previous hero video"
              className={`${
                mobileLayout.showArrows ? 'flex left-2' : 'hidden sm:flex'
              } sm:left-5 top-1/2 -translate-y-1/2 absolute z-20 w-8 h-8 sm:w-10 sm:h-10 rounded-full text-white/80 hover:text-white hover:bg-black/30 items-center justify-center transition-colors cursor-pointer`}
            >
              <ChevronLeft className="w-5 h-5 sm:w-6 sm:h-6 stroke-[1.75]" />
            </button>

            <button
              type="button"
              onClick={handleNextSlide}
              aria-label="Next hero video"
              className={`${
                mobileLayout.showArrows ? 'flex right-2' : 'hidden sm:flex'
              } sm:right-5 top-1/2 -translate-y-1/2 absolute z-20 w-8 h-8 sm:w-10 sm:h-10 rounded-full text-white/80 hover:text-white hover:bg-black/30 items-center justify-center transition-colors cursor-pointer`}
            >
              <ChevronRight className="w-5 h-5 sm:w-6 sm:h-6 stroke-[1.75]" />
            </button>

            {/* Bottom Center Slide Bars */}
            <div
              className="absolute bottom-2.5 sm:bottom-5 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2"
              role="tablist"
              aria-label="Hero showcase videos"
            >
              {slides.map((slide, idx) => {
                const isActive = idx === safeIndex;
                return (
                  <button
                    key={slide.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-label={`Play ${slide.label} showcase video`}
                    onClick={() => setActiveIndex(idx)}
                    className={`h-1 rounded-full transition-all cursor-pointer ${
                      isActive
                        ? 'w-7 bg-white shadow-xs'
                        : 'w-3.5 bg-white/40 hover:bg-white/70'
                    }`}
                  />
                );
              })}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
