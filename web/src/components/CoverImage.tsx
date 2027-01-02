import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Give up on a remote cover that has been near the viewport this long without loading.
 * Generous on purpose: image proxies can legitimately take several seconds on slow networks and
 * the poster fallback is already visible underneath while the cover is still loading.
 */
const STALL_TIMEOUT_MS = 15000;
/** Covers whose natural ratio differs from the frame by more than this are letterboxed with a blurred fill. */
const CONTAIN_RATIO_THRESHOLD = 1.35;
/** Hidden keep-alive tabs report clientWidth === 0; use conservative ratio bounds instead. */
const HIDDEN_WIDE_RATIO = 2.2;
const HIDDEN_TALL_RATIO = 0.5;

// Session-scoped memory of covers that already loaded, so a remounted card (e.g. after a masonry
// column reflow) paints its cover on the first frame instead of restarting at opacity-0.
const readyCoverSrcs = new Set<string>();
const containDecisionBySrc = new Map<string, boolean>();

// One shared IntersectionObserver for every cover card avoids creating dozens of native observers
const intersectionCallbacks = new Map<Element, () => void>();
let sharedIntersectionObserver: IntersectionObserver | null = null;

function observeShared(element: Element, callback: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    return () => undefined;
  }
  if (!sharedIntersectionObserver) {
    sharedIntersectionObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const cb = intersectionCallbacks.get(entry.target);
          if (!cb) continue;
          intersectionCallbacks.delete(entry.target);
          sharedIntersectionObserver?.unobserve(entry.target);
          cb();
        }
      },
      { rootMargin: '200px 0px' },
    );
  }
  intersectionCallbacks.set(element, callback);
  sharedIntersectionObserver.observe(element);
  return () => {
    intersectionCallbacks.delete(element);
    sharedIntersectionObserver?.unobserve(element);
  };
}

/**
 * Returns whether the image should be contained (letterboxed over a blurred fill) instead of
 * cropped. Modest ratio differences (<= 1.35x) are covered; bigger mismatches keep the artwork
 * uncropped. Returns null when natural dimensions are not available yet.
 */
function measureShouldContain(img: HTMLImageElement): boolean | null {
  if (img.naturalWidth === 0 || img.naturalHeight === 0) return null;
  const naturalRatio = img.naturalWidth / img.naturalHeight;
  const boxW = img.clientWidth;
  const boxH = img.clientHeight;
  if (boxW > 0 && boxH > 0) {
    const frameRatio = boxW / boxH;
    const mismatch =
      naturalRatio > frameRatio ? naturalRatio / frameRatio : frameRatio / naturalRatio;
    return mismatch > CONTAIN_RATIO_THRESHOLD;
  }
  // Fallback heuristic when loaded inside a hidden keep-alive tab (clientWidth === 0)
  return naturalRatio >= HIDDEN_WIDE_RATIO || naturalRatio <= HIDDEN_TALL_RATIO;
}

/**
 * Remote cover image with a graceful lifecycle:
 * - renders `fallback` (e.g. a GeekPoster) underneath while loading, then cross-fades the image in;
 * - permanently swaps to `fallback` on error or when a blocked host stalls (timer only starts once
 *   the image is near the viewport, so lazy off-screen covers aren't failed prematurely);
 * - covers whose ratio mismatches the frame by >1.35x are shown uncropped (object-contain) over a
 *   blurred, scaled copy of themselves plus a subtle themed overlay, so no flat empty bands show.
 *   Modest mismatches are simply cropped with object-cover.
 */
export function CoverImage({
  src,
  alt,
  fallback,
  onFail,
}: {
  src: string;
  alt: string;
  fallback: ReactNode;
  onFail?: () => void;
}) {
  const imgRef = useRef<HTMLImageElement | null>(null);
  // Restore already-resolved state synchronously on remount so the cover never flashes blank.
  const [loadedSrc, setLoadedSrc] = useState<string | null>(() =>
    src && readyCoverSrcs.has(src) ? src : null,
  );
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [containSrc, setContainSrc] = useState<string | null>(() =>
    src && containDecisionBySrc.get(src) ? src : null,
  );
  // Tracks whether the currently mounted <img> element has confirmed it has pixels. On a cached
  // remount the foreground image starts visible immediately, while the fallback stays underneath
  // until this DOM node reports ready (so a deferred lazy image can never show as a blank block).
  const [settledSrc, setSettledSrc] = useState<string | null>(null);

  const loaded = loadedSrc === src;
  const failed = !src || failedSrc === src;
  const contain = containSrc === src;
  const settled = settledSrc === src;

  const fail = () => {
    if (!src || failedSrc === src) return;
    setFailedSrc(src);
    onFail?.();
  };

  const markReady = (img: HTMLImageElement) => {
    if (img.naturalWidth === 0 || img.naturalHeight === 0) {
      fail();
      return;
    }
    if (src) {
      const shouldContain = measureShouldContain(img);
      if (shouldContain !== null) {
        containDecisionBySrc.set(src, shouldContain);
        setContainSrc(shouldContain ? src : null);
      }
      readyCoverSrcs.add(src);
    }
    setSettledSrc(src);
    setLoadedSrc(src);
  };

  // Layout effect so a browser-cached image that finished before effects run is revealed
  // synchronously, before the browser paints the opacity-0 state.
  useLayoutEffect(() => {
    const img = imgRef.current;
    if (!img || !src || failed) return;

    if (loaded) {
      // Same cover URL can appear in differently shaped frames (masonry card vs. daily card vs.
      // compare modal), so re-check the cached contain decision against the current box.
      if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
        markReady(img);
      }
      return;
    }

    // Browser-cached images can finish before React attaches onLoad.
    if (img.complete) {
      markReady(img);
      return;
    }

    let timer: number | undefined;
    const stopObserving = observeShared(img, () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        const current = imgRef.current;
        if (current && current.complete && current.naturalWidth > 0) {
          markReady(current);
          return;
        }
        fail();
      }, STALL_TIMEOUT_MS);
    });
    return () => {
      stopObserving();
      if (timer !== undefined) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, loaded, failed]);

  if (failed) return <>{fallback}</>;

  return (
    <div className="relative h-full w-full overflow-hidden">
      {!settled && (
        <div aria-hidden="true" className="absolute inset-0">
          {fallback}
        </div>
      )}
      {contain && loaded && (
        <div aria-hidden="true" className="absolute inset-0 overflow-hidden">
          <img
            src={src}
            alt=""
            draggable={false}
            className="absolute inset-0 h-full w-full object-cover opacity-70"
            style={{ filter: 'blur(20px) saturate(0.9)', transform: 'scale(1.15)' }}
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                'linear-gradient(180deg, color-mix(in srgb, var(--gw-card) 24%, transparent), color-mix(in srgb, var(--gw-code-bg) 32%, transparent))',
            }}
          />
        </div>
      )}
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        loading={loaded ? 'eager' : 'lazy'}
        decoding="async"
        onLoad={(e) => markReady(e.currentTarget)}
        onError={fail}
        className={`relative h-full w-full transition-[opacity,transform] duration-300 group-hover:scale-[1.03] ${
          contain ? 'object-contain' : 'object-cover'
        } ${loaded ? 'opacity-100' : 'opacity-0'}`}
      />
    </div>
  );
}
