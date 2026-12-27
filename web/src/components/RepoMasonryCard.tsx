import { useEffect, useRef, useState } from 'react';
import { Star } from 'lucide-react';
import type { RepoItem } from '../types/gitwan';
import { formatCompactNumber, languageColor, rewriteImageUrl } from '../lib/constants';
import { isSafeHttpUrl } from '../lib/safeHtml';
import { useApp } from '../context/AppContext';
import { GeekPoster } from './GeekPoster';

export function RepoMasonryCard({
  repo,
  onOpen,
  onTopicClick,
}: {
  repo: RepoItem;
  onOpen: (repo: RepoItem) => void;
  onTopicClick?: (topic: string) => void;
}) {
  const { starredIds, toggleStar, settings } = useApp();
  const [loadedCoverUrl, setLoadedCoverUrl] = useState<string | null>(null);
  const [failedCoverUrl, setFailedCoverUrl] = useState<string | null>(null);
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);
  const coverImgRef = useRef<HTMLImageElement | null>(null);

  const isStarred = starredIds.has(repo.id);
  const isRealtimeRaw = Boolean(repo.isRealtimeSearch && !repo.aiEnriched);
  const rawCoverCandidate =
    repo.coverType !== 'poster' && repo.images && repo.images.length > 0
      ? rewriteImageUrl(repo.images[0], settings.imageProxyTemplate)
      : '';
  const validCoverCandidate = isSafeHttpUrl(rawCoverCandidate) ? rawCoverCandidate : '';
  const imgFailed = Boolean(validCoverCandidate && failedCoverUrl === validCoverCandidate);
  const imgLoaded = Boolean(validCoverCandidate && loadedCoverUrl === validCoverCandidate);
  const coverUrl = !imgFailed && validCoverCandidate ? validCoverCandidate : null;

  const rawAvatarCandidate = repo.avatarUrl
    ? rewriteImageUrl(repo.avatarUrl, settings.imageProxyTemplate)
    : '';
  const avatarFailed = Boolean(rawAvatarCandidate && failedAvatarUrl === rawAvatarCandidate);
  const avatarUrl = !avatarFailed && isSafeHttpUrl(rawAvatarCandidate) ? rawAvatarCandidate : '';

  // Handle browser-cached images that finish loading before React attaches/fires onLoad,
  // and fall back to GeekPoster if a blocked/503 external host stalls longer than 6 seconds.
  useEffect(() => {
    const img = coverImgRef.current;
    if (!coverUrl || imgLoaded) return;
    if (img && img.complete) {
      if (img.naturalWidth > 0) {
        setLoadedCoverUrl(coverUrl);
      } else {
        setFailedCoverUrl(coverUrl);
      }
      return;
    }
    const timer = window.setTimeout(() => {
      setFailedCoverUrl(coverUrl);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [coverUrl, imgLoaded]);

  const clampedAspect = isRealtimeRaw
    ? 1.18
    : Math.min(1.28, Math.max(0.78, repo.aspectHint || 1.05));

  const topicTags = Array.from(new Set((repo.topics ?? []).filter((t) => t && t !== '热度再起'))).slice(
    0,
    repo.reFeatured ? 1 : 2,
  );

  const displayTitle = isRealtimeRaw
    ? repo.desc || repo.id
    : repo.zhTitle || repo.desc || repo.id;

  return (
    <article
      role="button"
      tabIndex={0}
      onClick={() => onOpen(repo)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen(repo);
        }
      }}
      className="group cursor-pointer overflow-hidden rounded-[14px] border transition-all duration-200 hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gw-accent)]"
      style={{
        backgroundColor: 'var(--gw-card)',
        borderColor: 'var(--gw-border)',
        boxShadow: 'var(--gw-shadow)',
      }}
    >
      {/* Cover image or dynamic geek poster */}
      <div
        className="relative w-full overflow-hidden"
        style={{ aspectRatio: String(clampedAspect), backgroundColor: 'var(--gw-chip-bg)' }}
      >
        {coverUrl ? (
          <>
            {!imgLoaded && (
              <div
                aria-hidden="true"
                className="absolute inset-0 animate-pulse"
                style={{ backgroundColor: 'var(--gw-chip-bg)' }}
              />
            )}
            <img
              ref={coverImgRef}
              src={coverUrl}
              alt={repo.name}
              loading="lazy"
              decoding="async"
              onLoad={() => setLoadedCoverUrl(coverUrl)}
              onError={() => setFailedCoverUrl(coverUrl)}
              className={`h-full w-full object-cover transition-all duration-300 group-hover:scale-[1.03] ${
                imgLoaded ? 'opacity-100' : 'opacity-0'
              }`}
            />
          </>
        ) : (
          <GeekPoster repo={repo} compact />
        )}

        {/* Top badges row — flex prevents overlap on narrow 2-column mobile screens */}
        <div className="pointer-events-none absolute inset-x-2 top-2 flex items-start justify-between gap-1">
          {isRealtimeRaw || repo.starsDelta24h >= 50 ? (
            <div className="min-w-0 truncate rounded-lg bg-black/58 px-1.5 py-0.5 text-[10px] font-bold text-white backdrop-blur-md">
              {isRealtimeRaw ? '原仓' : `+${formatCompactNumber(repo.starsDelta24h)}/日`}
            </div>
          ) : (
            <span />
          )}

          {/* Top-right frosted glass pill: stars + language dot */}
          <div className="flex shrink-0 items-center gap-1 rounded-full border border-white/15 bg-black/60 px-2 py-0.5 text-[10.5px] font-bold text-white backdrop-blur-md">
            <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
            <span>{formatCompactNumber(repo.stars)}</span>
            {repo.language && (
              <span
                className="ml-0.5 inline-block h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: languageColor(repo.language) }}
                title={repo.language}
              />
            )}
          </div>
        </div>
      </div>

      {/* Bottom restrained geek typography */}
      <div className="p-2.5 sm:p-3">
        <h3
          className="line-clamp-2 text-[13.5px] font-bold leading-snug"
          style={{ color: 'var(--gw-ink-primary)' }}
        >
          {displayTitle}
        </h3>

        {repo.aiRecommendReason && (
          <p
            className="mt-1 line-clamp-2 text-[11.5px] leading-snug"
            style={{ color: 'var(--gw-accent)' }}
          >
            AI: {repo.aiRecommendReason}
          </p>
        )}

        {(repo.reFeatured || topicTags.length > 0) && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {repo.reFeatured && (
              <span
                className="max-w-full truncate rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold"
                style={{
                  backgroundColor: 'var(--gw-accent-soft)',
                  color: 'var(--gw-accent)',
                }}
              >
                🔥 热度再起
              </span>
            )}
            {topicTags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onTopicClick?.(tag);
                }}
                className="max-w-full truncate rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold transition-opacity hover:opacity-80"
                style={{
                  backgroundColor: 'var(--gw-chip-bg)',
                  color: 'var(--gw-ink-muted)',
                }}
              >
                #{tag}
              </button>
            ))}
          </div>
        )}

        <div className="mt-2.5 flex items-center gap-1.5">
          {avatarUrl ? (
            <img
              src={avatarUrl}
              alt={repo.owner}
              loading="lazy"
              decoding="async"
              onError={() => setFailedAvatarUrl(rawAvatarCandidate)}
              className="h-[18px] w-[18px] shrink-0 rounded-full object-cover"
            />
          ) : (
            <div
              className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[9px] font-bold"
              style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-muted)' }}
            >
              {(repo.owner || '?').slice(0, 1).toUpperCase()}
            </div>
          )}
          <span
            className="min-w-0 flex-1 truncate text-[11.5px] font-medium"
            style={{ color: 'var(--gw-ink-muted)' }}
          >
            {repo.owner}
          </span>
          <button
            type="button"
            aria-label={isStarred ? '取消标星' : '标星'}
            onClick={(e) => {
              e.stopPropagation();
              void toggleStar(repo);
            }}
            className="rounded-full p-1 transition-transform active:scale-90"
            style={{ color: isStarred ? '#F59E0B' : 'var(--gw-ink-muted)' }}
          >
            <Star className={`h-4 w-4 ${isStarred ? 'fill-amber-500 text-amber-500' : ''}`} />
          </button>
        </div>
      </div>
    </article>
  );
}
