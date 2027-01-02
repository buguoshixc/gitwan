import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  BookOpen,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  DownloadCloud,
  Flame,
  GitCompareArrows,
  Link2,
  Loader2,
  RefreshCw,
  Rss,
  Star,
} from 'lucide-react';
import type { DailyBriefing, FeedManifest, RepoItem } from '../types/gitwan';
import { formatCompactNumber, languageColor, rewriteImageUrl } from '../lib/constants';
import { fetchReadmeWithChineseProbe } from '../lib/githubApi';
import { buildShareUrl } from '../lib/router';
import { isSafeHttpUrl } from '../lib/urlSafety';
import { fetchDailyBriefing, fetchManifest } from '../lib/staticFeedApi';
import { buildDailyMarkdownDigest } from '../lib/exporters';
import { useApp } from '../context/AppContext';
import { GeekPoster } from '../components/GeekPoster';
import { CoverImage } from '../components/CoverImage';

const SLOW_LOADING_MS = 8000;

function dedupeRepos(items: RepoItem[]): RepoItem[] {
  const seen = new Set<string>();
  const out: RepoItem[] = [];
  for (const item of items) {
    if (!item?.id) continue;
    const key = item.id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function spaceCjkLatin(text: string): string {
  return text
    .replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2');
}

export function DailyPage() {
  const {
    activeTab,
    selectedDailyDate,
    setDailyDate,
    activeDetailRepo,
    activeReaderRepo,
    settings,
    githubToken,
    starredIds,
    toggleStar,
    isReadLater,
    toggleReadLater,
    isInCompare,
    toggleCompareRepo,
    isRepoRead,
    offlineReadmes,
    cacheRepos,
    saveOfflineReadme,
    openRepoDetail,
    openReadmeReader,
    showToast,
  } = useApp();

  const [manifest, setManifest] = useState<FeedManifest | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [briefing, setBriefing] = useState<DailyBriefing | null>(null);
  const [loading, setLoading] = useState(true);
  const [slowLoading, setSlowLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [cachingOffline, setCachingOffline] = useState(false);
  const [cachedProgress, setCachedProgress] = useState({ done: 0, total: 0 });
  const [failedImages, setFailedImages] = useState<Record<string, boolean>>({});

  const requestIdRef = useRef(0);
  const cacheSessionRef = useRef(0);
  const loadedBaseUrlRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      cacheSessionRef.current += 1;
    };
  }, []);

  useEffect(() => {
    setFailedImages({});
  }, [settings.imageProxyTemplate]);

  // Escalate the initial-load hint to a slow-network message after ~8s; the cleanup
  // clears the timer on unmount, load completion, or error.
  useEffect(() => {
    if (!loading || briefing) {
      setSlowLoading(false);
      return;
    }
    const timer = window.setTimeout(() => setSlowLoading(true), SLOW_LOADING_MS);
    return () => window.clearTimeout(timer);
  }, [loading, briefing]);

  const loadDaily = useCallback(
    async (date?: string, forceRefresh = false) => {
      const reqId = ++requestIdRef.current;
      // Cancel any in-flight offline README caching from the previous briefing
      cacheSessionRef.current += 1;
      setCachingOffline(false);
      setLoading(true);
      setError(null);
      setFailedImages({});

      try {
        const mf = await fetchManifest(settings.customDataBaseUrl, forceRefresh);
        if (requestIdRef.current !== reqId) return;

        const target = date || mf.latestDaily || mf.availableDailies?.[0] || '';
        if (!target) {
          throw new Error('暂无可用的每日早报数据');
        }

        const daily = await fetchDailyBriefing(target, settings.customDataBaseUrl, forceRefresh);
        if (requestIdRef.current !== reqId) return;

        const items = dedupeRepos(Array.isArray(daily.items) ? daily.items : []);
        const normalized: DailyBriefing = {
          ...daily,
          items,
        };

        setManifest(mf);
        setSelectedDate(target);
        setBriefing(normalized);
        loadedBaseUrlRef.current = settings.customDataBaseUrl;
        cacheRepos(items);
        if (date) {
          setDailyDate(target, true);
        } else {
          setDailyDate(target, false);
        }
      } catch (err) {
        if (requestIdRef.current !== reqId) return;
        setBriefing(null);
        setError(err instanceof Error ? err.message : '加载每日早报失败');
      } finally {
        if (requestIdRef.current === reqId) {
          setLoading(false);
        }
      }
    },
    [settings.customDataBaseUrl, cacheRepos, setDailyDate],
  );

  useEffect(() => {
    const baseUrlChanged = loadedBaseUrlRef.current !== settings.customDataBaseUrl;
    if (!baseUrlChanged && selectedDailyDate && selectedDailyDate === selectedDate && briefing) return;
    void loadDaily(baseUrlChanged ? undefined : (selectedDailyDate || undefined), baseUrlChanged);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDailyDate, settings.customDataBaseUrl]);

  const availableDates = manifest?.availableDailies ?? [];
  const currentIndex = availableDates.indexOf(selectedDate);
  const hasNewer = currentIndex > 0;
  const hasOlder = currentIndex !== -1 && currentIndex < availableDates.length - 1;
  const briefingItems = briefing?.items ?? [];
  const readCount = briefingItems.filter((r) => isRepoRead(r.id)).length;
  const readPct = briefingItems.length > 0 ? Math.round((readCount / briefingItems.length) * 100) : 0;

  // Keyboard ArrowLeft / ArrowRight date navigation on Daily page
  useEffect(() => {
    if (activeTab !== 'daily') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || loading) return;
      if (activeDetailRepo || activeReaderRepo) return;
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowLeft' && hasOlder) {
        e.preventDefault();
        void loadDaily(availableDates[currentIndex + 1]);
      } else if (e.key === 'ArrowRight' && hasNewer) {
        e.preventDefault();
        void loadDaily(availableDates[currentIndex - 1]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, activeDetailRepo, activeReaderRepo, loading, hasOlder, hasNewer, availableDates, currentIndex, loadDaily]);

  const handleCopyShareLink = async () => {
    const shareUrl = buildShareUrl(selectedDate ? `daily/${selectedDate}` : 'daily');
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('已复制本期早报分享链接', 'success');
    } catch {
      showToast(`分享链接：${shareUrl}`, 'info');
    }
  };

  const handleCopyDailyMarkdown = async () => {
    if (!briefing) return;
    const md = buildDailyMarkdownDigest(briefing, selectedDate || briefing.date);
    try {
      await navigator.clipboard.writeText(md);
      showToast('已复制本期早报 Markdown 简报', 'success');
    } catch {
      showToast('复制失败，请检查浏览器剪贴板权限', 'error');
    }
  };

  const handleOfflineCacheAll = async () => {
    if (briefingItems.length === 0 || cachingOffline || loading) return;
    const session = ++cacheSessionRef.current;
    setCachingOffline(true);
    setCachedProgress({ done: 0, total: briefingItems.length });
    let okCount = 0;
    let skippedCount = 0;
    let evictedCount = 0;
    let failedCount = 0;

    for (let i = 0; i < briefingItems.length; i++) {
      if (cacheSessionRef.current !== session || !mountedRef.current) return;
      const repo = briefingItems[i];
      if (offlineReadmes[repo.id.toLowerCase()]) {
        okCount++;
        skippedCount++;
        setCachedProgress({ done: i + 1, total: briefingItems.length });
        continue;
      }
      try {
        const res = await fetchReadmeWithChineseProbe({
          owner: repo.owner,
          repo: repo.name,
          defaultBranch: repo.defaultBranch || 'main',
          token: githubToken,
        });
        if (cacheSessionRef.current !== session || !mountedRef.current) return;
        const result = saveOfflineReadme({
          repoId: repo.id,
          originalMarkdown: res.originalMarkdown,
          chineseMarkdown: res.chineseMarkdown,
          chineseFilePath: res.chineseFilePath,
          cachedAt: Date.now(),
        });
        if (result.saved) {
          okCount++;
          evictedCount += result.evictedCount;
        } else {
          failedCount++;
        }
      } catch {
        // continue caching remaining items
      }
      if (cacheSessionRef.current !== session || !mountedRef.current) return;
      setCachedProgress({ done: i + 1, total: briefingItems.length });
    }

    if (cacheSessionRef.current !== session || !mountedRef.current) return;
    setCachingOffline(false);
    const tone =
      okCount === 0 ? 'error' : okCount < briefingItems.length ? 'info' : 'success';
    const newlyCached = okCount - skippedCount;
    const evictedText = evictedCount > 0 ? `；已自动淘汰 ${evictedCount} 篇最旧离线缓存` : '';
    const failedText = failedCount > 0 ? `，${failedCount} 篇保存失败` : '';
    showToast(
      okCount === 0
        ? '本期 README 缓存失败，请检查网络连接或配置 GitHub PAT 后重试'
        : skippedCount === briefingItems.length
          ? `本期 ${briefingItems.length} 篇 README 均已在本地离线缓存`
          : `已新缓存 ${newlyCached} 篇（共 ${okCount} / ${briefingItems.length} 篇可离线精读）${evictedText}${failedText}`,
      tone,
    );
  };

  return (
    <div className="mx-auto max-w-5xl px-3 pt-4 pb-24 sm:px-5 sm:pb-12">
      {/* Editorial Hero Header */}
      <section
        className="overflow-hidden rounded-2xl border p-5 sm:p-7"
        style={{
          backgroundColor: 'var(--gw-card)',
          borderColor: 'var(--gw-border)',
          boxShadow: 'var(--gw-shadow)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-2">
            <span
              className="rounded-lg px-2.5 py-1 text-xs font-extrabold uppercase tracking-wider"
              style={{ backgroundColor: 'var(--gw-accent-soft)', color: 'var(--gw-accent)' }}
            >
              DAILY BRIEFING
            </span>
            <span className="text-xs font-medium" style={{ color: 'var(--gw-ink-muted)' }}>
              14 天冷却去重 · Star 翻倍豁免
            </span>
          </div>

          {/* Date switcher */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!hasOlder || loading}
              onClick={() => hasOlder && void loadDaily(availableDates[currentIndex + 1])}
              className="rounded-lg border p-1.5 transition-opacity disabled:opacity-35"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
              title="前一期"
              aria-label="前一期早报"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>

            <div className="relative flex items-center">
              <Calendar
                className="pointer-events-none absolute left-2.5 h-3.5 w-3.5"
                style={{ color: 'var(--gw-accent)' }}
              />
              <select
                value={selectedDate}
                disabled={loading || availableDates.length === 0}
                onChange={(e) => void loadDaily(e.target.value)}
                aria-label="选择每日早报日期"
                className="rounded-lg border py-1.5 pr-3 pl-8 text-xs font-bold outline-none disabled:opacity-50"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-canvas)',
                  color: 'var(--gw-ink-primary)',
                }}
              >
                {availableDates.map((d, idx) => (
                  <option key={d} value={d}>
                    {d} {idx === 0 ? '(最新)' : ''}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              disabled={!hasNewer || loading}
              onClick={() => hasNewer && void loadDaily(availableDates[currentIndex - 1])}
              className="rounded-lg border p-1.5 transition-opacity disabled:opacity-35"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
              title="后一期"
              aria-label="后一期早报"
            >
              <ChevronRight className="h-4 w-4" />
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={() => void loadDaily(selectedDate || undefined, true)}
              className="rounded-lg border p-1.5 transition-opacity disabled:opacity-50"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
              title="强制刷新"
              aria-label="强制刷新早报"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => void handleCopyShareLink()}
              className="rounded-lg border p-1.5 transition-opacity hover:opacity-85"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
              title="复制本期早报分享链接"
              aria-label="复制本期早报分享链接"
            >
              <Link2 className="h-4 w-4" />
            </button>

            <button
              type="button"
              disabled={!briefing}
              onClick={() => void handleCopyDailyMarkdown()}
              className="inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-bold transition-opacity hover:opacity-85 disabled:opacity-40"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
              title="复制早报 Markdown"
              aria-label="复制早报 Markdown"
            >
              <Copy className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">复制早报 Markdown</span>
            </button>

            <a
              href="./feed.xml"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-bold transition-opacity hover:opacity-85"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-accent)' }}
              title="订阅每日早报 RSS 2.0"
            >
              <Rss className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">RSS</span>
            </a>
          </div>
        </div>

        {loading && !briefing ? (
          <div className="mt-5">
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2 text-xs font-semibold"
              style={{ color: slowLoading ? 'var(--gw-warning)' : 'var(--gw-ink-secondary)' }}
            >
              <Loader2
                className="h-4 w-4 shrink-0 animate-spin"
                style={{ color: 'var(--gw-accent)' }}
                aria-hidden="true"
              />
              <span>
                {slowLoading
                  ? '网络较慢，仍在努力加载… 可稍后点击刷新重试'
                  : '正在获取今日早报…'}
              </span>
            </div>
            <div className="mt-4 animate-pulse space-y-3" aria-hidden="true">
              <div className="h-7 w-3/4 rounded-lg" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
              <div className="h-4 w-full rounded" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
              <div className="h-4 w-5/6 rounded" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
              <div
                className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-3"
                style={{ borderColor: 'var(--gw-border)' }}
              >
                <div className="h-5 w-44 rounded-full" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                <div className="h-8 w-48 rounded-xl" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
              </div>
            </div>
          </div>
        ) : briefing ? (
          <>
            <h1 className="mt-4 text-xl font-extrabold leading-snug sm:text-2xl">
              {spaceCjkLatin(briefing.headline)}
            </h1>
            <p className="mt-2.5 text-sm leading-relaxed" style={{ color: 'var(--gw-ink-secondary)' }}>
              {spaceCjkLatin(briefing.summary)}
            </p>
            <div
              className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-3"
              style={{ borderColor: 'var(--gw-border)' }}
            >
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs font-semibold" style={{ color: 'var(--gw-ink-muted)' }}>
                  本期精选 {briefingItems.length} 个高潜力开源项目
                </span>
                {briefingItems.length > 0 && (
                  <span
                    className="inline-flex items-center gap-2 rounded-full border px-2.5 py-0.5 text-[11px] font-bold"
                    style={{
                      borderColor: 'var(--gw-border)',
                      backgroundColor: 'var(--gw-canvas)',
                      color: readCount === briefingItems.length ? 'var(--gw-success)' : 'var(--gw-ink-secondary)',
                    }}
                  >
                    <CheckCircle2 className="h-3 w-3" />
                    已读 {readCount} / {briefingItems.length}
                    <span
                      aria-hidden="true"
                      className="inline-block h-1.5 w-12 overflow-hidden rounded-full"
                      style={{ backgroundColor: 'var(--gw-chip-bg)' }}
                    >
                      <span
                        className="block h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${readPct}%`,
                          backgroundColor:
                            readCount === briefingItems.length ? 'var(--gw-success)' : 'var(--gw-accent)',
                        }}
                      />
                    </span>
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => void handleOfflineCacheAll()}
                disabled={cachingOffline || loading || briefingItems.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors hover:opacity-85 disabled:opacity-50"
                style={{
                  borderColor: 'var(--gw-accent)',
                  backgroundColor: 'var(--gw-accent-soft)',
                  color: 'var(--gw-accent)',
                }}
              >
                <DownloadCloud className="h-4 w-4" />
                {cachingOffline
                  ? `正在缓存 README (${cachedProgress.done}/${cachedProgress.total})…`
                  : '一键缓存本期全部 README'}
              </button>
            </div>
          </>
        ) : null}
      </section>

      {/* Loading skeleton cards */}
      {loading && !briefing && (
        <div className="mt-5 space-y-4" aria-hidden="true">
          {Array.from({ length: 5 }).map((_, idx) => (
            <div
              key={idx}
              className="grid overflow-hidden rounded-2xl border md:grid-cols-[290px_1fr]"
              style={{
                backgroundColor: 'var(--gw-card)',
                borderColor: 'var(--gw-border)',
                boxShadow: 'var(--gw-shadow)',
              }}
            >
              <div
                className="relative aspect-[16/10] w-full animate-pulse md:aspect-auto md:h-full md:min-h-[184px]"
                style={{ backgroundColor: 'var(--gw-chip-bg)' }}
              >
                <div
                  className="absolute top-3 left-3 h-6 w-12 rounded-lg"
                  style={{ backgroundColor: 'var(--gw-border)' }}
                />
              </div>
              <div className="flex flex-col justify-between p-4 sm:p-5">
                <div className="animate-pulse">
                  <div className="flex items-center justify-between gap-2">
                    <div className="h-3.5 w-28 rounded" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                    <div className="flex items-center gap-2">
                      <div className="h-3.5 w-12 rounded" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                      <div className="h-3.5 w-14 rounded" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                    </div>
                  </div>
                  <div className="mt-3 h-5 w-3/5 rounded-lg" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                  <div className="mt-2.5 h-3.5 w-full rounded" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                  <div className="mt-1.5 h-3.5 w-4/5 rounded" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    <div className="h-6 w-24 rounded-lg" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                    <div className="h-6 w-20 rounded-lg" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                    <div className="h-6 w-28 rounded-lg" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                  </div>
                </div>
                <div
                  className="mt-4 flex animate-pulse flex-wrap items-center justify-between gap-2 border-t pt-3"
                  style={{ borderColor: 'var(--gw-border)' }}
                >
                  <div className="flex items-center gap-1.5">
                    <div className="h-7 w-16 rounded-lg" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                    <div className="h-7 w-16 rounded-lg" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                    <div className="h-7 w-16 rounded-lg" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                  </div>
                  <div className="h-7 w-24 rounded-lg" style={{ backgroundColor: 'var(--gw-chip-bg)' }} />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Error */}
      {error && (
        <div
          className="mt-5 rounded-2xl border p-6 text-center text-sm"
          style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
        >
          <p className="font-medium" style={{ color: 'var(--gw-danger)' }}>
            {error}
          </p>
          <button
            type="button"
            onClick={() => void loadDaily(selectedDate || undefined, true)}
            className="mt-3 inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white"
            style={{ backgroundColor: 'var(--gw-accent-solid)' }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            重新加载
          </button>
        </div>
      )}

      {/* Empty state */}
      {!loading && !error && briefing && briefingItems.length === 0 && (
        <div
          className="mt-5 rounded-2xl border p-8 text-center text-sm"
          style={{
            backgroundColor: 'var(--gw-card)',
            borderColor: 'var(--gw-border)',
            color: 'var(--gw-ink-muted)',
          }}
        >
          本期早报暂未收录项目，请切换其他日期查看。
        </div>
      )}

      {/* Daily Feature Cards */}
      {briefing && briefingItems.length > 0 && (
        <div className="mt-5 space-y-4">
          {briefingItems.map((repo: RepoItem, idx: number) => {
            const isStarred = starredIds.has(repo.id);
            const inReadLater = isReadLater(repo.id);
            const inCompare = isInCompare(repo.id);
            const alreadyRead = isRepoRead(repo.id);
            const hasCover =
              !failedImages[repo.id] &&
              repo.coverType !== 'poster' &&
              repo.images &&
              repo.images.length > 0;
            const coverUrl = hasCover
              ? rewriteImageUrl(repo.images[0], settings.imageProxyTemplate)
              : null;

            return (
              <article
                key={repo.id}
                className="gw-card-interactive group relative grid overflow-hidden rounded-2xl border focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--gw-accent)] md:grid-cols-[290px_1fr]"
                style={{
                  backgroundColor: 'var(--gw-card)',
                  borderColor: 'var(--gw-border)',
                  boxShadow: 'var(--gw-shadow)',
                }}
              >
                <button
                  type="button"
                  onClick={() => openRepoDetail(repo)}
                  aria-label={`查看每日早报项目 #${idx + 1} ${repo.id}：${repo.zhTitle || repo.name}`}
                  className="absolute inset-0 z-0 cursor-pointer rounded-2xl focus:outline-none"
                />

                {/* Left cover */}
                <div
                  className="pointer-events-none relative z-[1] aspect-[16/10] w-full overflow-hidden md:aspect-auto md:h-full"
                  style={{ backgroundColor: 'var(--gw-chip-bg)' }}
                >
                  {coverUrl && isSafeHttpUrl(coverUrl) ? (
                    <CoverImage
                      src={coverUrl}
                      alt={repo.name}
                      fallback={<GeekPoster repo={repo} />}
                      onFail={() => setFailedImages((p) => ({ ...p, [repo.id]: true }))}
                    />
                  ) : (
                    <GeekPoster repo={repo} />
                  )}

                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 top-0 h-12 bg-gradient-to-b from-black/35 to-transparent"
                  />

                  <div className="absolute top-3 left-3 flex items-center gap-1.5">
                    <span className="rounded-lg bg-black/65 px-2 py-0.5 font-mono text-xs font-extrabold text-white backdrop-blur-md">
                      #{String(idx + 1).padStart(2, '0')}
                    </span>
                    {repo.reFeatured && (
                      <span className="inline-flex items-center gap-0.5 rounded-lg bg-amber-500/90 px-2 py-0.5 text-[11px] font-bold text-white">
                        <Flame className="h-3 w-3" /> 热度再起
                      </span>
                    )}
                    {alreadyRead && (
                      <span className="inline-flex items-center gap-0.5 rounded-lg bg-emerald-600/85 px-2 py-0.5 text-[11px] font-bold text-white backdrop-blur-md">
                        <CheckCircle2 className="h-3 w-3" /> 已读
                      </span>
                    )}
                  </div>
                </div>

                {/* Right editorial body */}
                <div className="pointer-events-none relative z-[1] flex flex-col justify-between p-4 sm:p-5">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold" style={{ color: 'var(--gw-ink-muted)' }}>
                        {repo.id}
                      </span>
                      <div className="flex items-center gap-2 text-xs font-bold">
                        <span className="inline-flex items-center gap-1" style={{ color: 'var(--gw-ink-primary)' }}>
                          <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                          {formatCompactNumber(repo.stars)}
                        </span>
                        {repo.starsDelta24h > 0 && (
                          <span style={{ color: 'var(--gw-success)' }}>
                            +{formatCompactNumber(repo.starsDelta24h)}/日
                          </span>
                        )}
                        {repo.language && (
                          <span className="inline-flex items-center gap-1" style={{ color: 'var(--gw-ink-secondary)' }}>
                            <span
                              className="h-2 w-2 rounded-full"
                              style={{ backgroundColor: languageColor(repo.language) }}
                            />
                            {repo.language}
                          </span>
                        )}
                      </div>
                    </div>

                    <h2 className="mt-2 text-lg font-extrabold leading-snug" style={{ color: 'var(--gw-ink-primary)' }}>
                      {repo.zhTitle || repo.name}
                    </h2>

                    {repo.painPoint && (
                      <p className="mt-1.5 text-sm leading-relaxed" style={{ color: 'var(--gw-ink-secondary)' }}>
                        {repo.painPoint}
                      </p>
                    )}

                    {repo.highlights && repo.highlights.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {repo.highlights.slice(0, 3).map((hl, hIdx) => (
                          <span
                            key={hIdx}
                            className="rounded-lg px-2.5 py-1 text-xs font-medium"
                            style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-primary)' }}
                          >
                            ✦ {hl}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Card Actions */}
                  <div
                    className="pointer-events-auto relative z-10 mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-3"
                    style={{ borderColor: 'var(--gw-border)' }}
                  >
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void toggleStar(repo)}
                        className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-bold"
                        style={{
                          borderColor: isStarred ? '#F59E0B' : 'var(--gw-border)',
                          color: isStarred ? '#F59E0B' : 'var(--gw-ink-secondary)',
                        }}
                      >
                        <Star className={`h-3.5 w-3.5 ${isStarred ? 'fill-amber-500' : ''}`} />
                        {isStarred ? '已 Star' : 'Star'}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleReadLater(repo)}
                        className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-bold"
                        style={{
                          borderColor: inReadLater ? 'var(--gw-accent)' : 'var(--gw-border)',
                          color: inReadLater ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                        }}
                      >
                        <Bookmark className={`h-3.5 w-3.5 ${inReadLater ? 'fill-current' : ''}`} />
                        稍后读
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleCompareRepo(repo)}
                        aria-pressed={inCompare}
                        className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-bold"
                        style={{
                          borderColor: inCompare ? 'var(--gw-accent)' : 'var(--gw-border)',
                          backgroundColor: inCompare ? 'var(--gw-accent-soft)' : 'transparent',
                          color: inCompare ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                        }}
                      >
                        <GitCompareArrows className="h-3.5 w-3.5" />
                        {inCompare ? '已选对比' : '对比'}
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => openReadmeReader(repo)}
                      className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold text-white"
                      style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                    >
                      <BookOpen className="h-3.5 w-3.5" />
                      精读 README
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
