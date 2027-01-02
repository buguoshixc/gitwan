import { memo, useState } from 'react';
import { GitCompareArrows, Star } from 'lucide-react';
import type { RepoItem } from '../types/gitwan';
import { formatCompactNumber, languageColor, rewriteImageUrl } from '../lib/constants';
import { isSafeHttpUrl } from '../lib/urlSafety';
import { GeekPoster } from './GeekPoster';
import { CoverImage } from './CoverImage';

export interface RepoMasonryCardProps {
  repo: RepoItem;
  isStarred: boolean;
  inCompare: boolean;
  imageProxyTemplate: string;
  onOpen: (repo: RepoItem) => void;
  onToggleStar: (repo: RepoItem) => void;
  onToggleCompare: (repo: RepoItem) => void;
  onTopicClick?: (topic: string) => void;
}

function RepoMasonryCardComponent({
  repo,
  isStarred,
  inCompare,
  imageProxyTemplate,
  onOpen,
  onToggleStar,
  onToggleCompare,
  onTopicClick,
}: RepoMasonryCardProps) {
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);

  const isRealtimeRaw = Boolean(repo.isRealtimeSearch && !repo.aiEnriched);
  const rawCoverCandidate =
    repo.coverType !== 'poster' && repo.images && repo.images.length > 0
      ? rewriteImageUrl(repo.images[0], imageProxyTemplate)
      : '';
  const coverUrl = isSafeHttpUrl(rawCoverCandidate) ? rawCoverCandidate : '';

  const rawAvatarCandidate = repo.avatarUrl
    ? rewriteImageUrl(repo.avatarUrl, imageProxyTemplate)
    : '';
  const avatarFailed = Boolean(rawAvatarCandidate && failedAvatarUrl === rawAvatarCandidate);
  const avatarUrl = !avatarFailed && isSafeHttpUrl(rawAvatarCandidate) ? rawAvatarCandidate : '';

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
      className="gw-card-interactive group relative overflow-hidden rounded-[14px] border focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--gw-accent)]"
      style={{
        backgroundColor: 'var(--gw-card)',
        borderColor: 'var(--gw-border)',
        boxShadow: 'var(--gw-shadow)',
      }}
    >
      {/* Stretched semantic button for opening repo detail (avoids nested interactive elements) */}
      <button
        type="button"
        onClick={() => onOpen(repo)}
        aria-label={`查看开源项目 ${repo.id}：${displayTitle}`}
        className="absolute inset-0 z-0 cursor-pointer rounded-[14px] focus:outline-none"
      />

      {/* Cover image or dynamic geek poster */}
      <div
        className="pointer-events-none relative z-[1] w-full overflow-hidden"
        style={{ aspectRatio: String(clampedAspect), backgroundColor: 'var(--gw-chip-bg)' }}
      >
        <CoverImage src={coverUrl} alt={repo.name} fallback={<GeekPoster repo={repo} compact />} />

        {/* Subtle top scrim keeps the stat pills legible over busy cover art */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-12 bg-gradient-to-b from-black/35 to-transparent"
        />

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
      <div className="pointer-events-none relative z-[1] p-2.5 sm:p-3">
        <h3
          className="line-clamp-2 text-[13.5px] font-bold leading-snug"
          style={{ color: 'var(--gw-ink-primary)' }}
          title={displayTitle}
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
                onClick={() => onTopicClick?.(tag)}
                className="pointer-events-auto relative z-10 max-w-full truncate rounded-md px-1.5 py-0.5 text-[10.5px] font-semibold transition-opacity hover:opacity-80"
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
            aria-label={inCompare ? `移出对比台：${repo.name}` : `加入对比台：${repo.name}`}
            aria-pressed={inCompare}
            title={inCompare ? '已加入对比台（点击移出）' : '加入项目对比台'}
            onClick={() => onToggleCompare(repo)}
            className="pointer-events-auto relative z-10 inline-flex min-h-[32px] min-w-[32px] items-center justify-center rounded-full p-1 transition-all active:scale-90"
            style={{
              backgroundColor: inCompare ? 'var(--gw-accent-soft)' : 'transparent',
              color: inCompare ? 'var(--gw-accent)' : 'var(--gw-ink-muted)',
            }}
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            aria-label={isStarred ? '取消标星' : '标星'}
            onClick={() => onToggleStar(repo)}
            className="pointer-events-auto relative z-10 inline-flex min-h-[32px] min-w-[32px] items-center justify-center rounded-full p-1 transition-transform active:scale-90"
            style={{ color: isStarred ? '#F59E0B' : 'var(--gw-ink-muted)' }}
          >
            <Star className={`h-4 w-4 ${isStarred ? 'fill-amber-500 text-amber-500' : ''}`} />
          </button>
        </div>
      </div>
    </article>
  );
}

export const RepoMasonryCard = memo(
  RepoMasonryCardComponent,
  (prev, next) =>
    prev.repo === next.repo &&
    prev.isStarred === next.isStarred &&
    prev.inCompare === next.inCompare &&
    prev.imageProxyTemplate === next.imageProxyTemplate &&
    prev.onOpen === next.onOpen &&
    prev.onToggleStar === next.onToggleStar &&
    prev.onToggleCompare === next.onToggleCompare &&
    prev.onTopicClick === next.onTopicClick,
);
