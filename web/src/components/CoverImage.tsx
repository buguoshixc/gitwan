import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Give up on a remote cover that has been near the viewport this long without loading. */
const STALL_TIMEOUT_MS = 6000;
/** Images this much wider than their frame are letterboxed instead of cropped. */
const WIDE_RATIO_THRESHOLD = 1.45;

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
 * Remote cover image with a graceful lifecycle:
 * - renders `fallback` (e.g. a GeekPoster) underneath while loading, then cross-fades the image in;
 * - permanently swaps to `fallback` on error or when a blocked host stalls (timer only starts once
 *   the image is near the viewport, so lazy off-screen covers aren't failed prematurely);
 * - very wide banners are shown uncropped (object-contain) over a lightweight themed letterbox
 *   backdrop (avoids costly GPU blur-2xl compositing across large masonry grids).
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
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [containSrc, setContainSrc] = useState<string | null>(null);

  const loaded = loadedSrc === src;
  const failed = !src || failedSrc === src;
  const contain = containSrc === src;

  const fail = () => {
    setFailedSrc(src);
    onFail?.();
  };

  const evaluateAspect = (img: HTMLImageElement) => {
    if (img.naturalWidth === 0 || img.naturalHeight === 0) return;
    const boxW = img.clientWidth;
    const boxH = img.clientHeight;
    if (boxW > 0 && boxH > 0) {
      const naturalRatio = img.naturalWidth / img.naturalHeight;
      if (naturalRatio > (boxW / boxH) * WIDE_RATIO_THRESHOLD) {
        setContainSrc(src);
      }
    } else if (img.naturalWidth / img.naturalHeight >= 2.2) {
      // Fallback heuristic when loaded inside a hidden keep-alive tab (clientWidth === 0)
      setContainSrc(src);
    }
  };

  const markReady = (img: HTMLImageElement) => {
    if (img.naturalWidth === 0 || img.naturalHeight === 0) {
      fail();
      return;
    }
    evaluateAspect(img);
    setLoadedSrc(src);
  };

  useEffect(() => {
    const img = imgRef.current;
    if (!img || !src || loaded || failed) return;

    // Browser-cached images can finish before React attaches onLoad.
    if (img.complete) {
      markReady(img);
      return;
    }

    let timer: number | undefined;
    const stopObserving = observeShared(img, () => {
      if (timer === undefined) {
        timer = window.setTimeout(fail, STALL_TIMEOUT_MS);
      }
    });
    return () => {
      stopObserving();
      if (timer !== undefined) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, loaded, failed]);

  if (failed) return <>{fallback}</>;

  return (
    <div
      className="relative h-full w-full overflow-hidden"
      style={
        contain
          ? {
              background:
                'radial-gradient(circle at 50% 45%, color-mix(in srgb, var(--gw-accent) 14%, var(--gw-code-bg)), var(--gw-code-bg))',
            }
          : undefined
      }
    >
      {!loaded && (
        <div aria-hidden="true" className="absolute inset-0">
          {fallback}
        </div>
      )}
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        onLoad={(e) => markReady(e.currentTarget)}
        onError={fail}
        className={`relative h-full w-full transition-[opacity,transform] duration-300 group-hover:scale-[1.03] ${
          contain ? 'object-contain p-1.5' : 'object-cover'
        } ${loaded ? 'opacity-100' : 'opacity-0'}`}
      />
    </div>
  );
}
