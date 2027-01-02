import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Code2,
  ExternalLink,
  EyeOff,
  Hash,
  Image as ImageIcon,
  Languages,
  Loader2,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import type { RepoItem } from '../types/gitwan';
import { BUILT_IN_STACKS, languageColor } from '../lib/constants';
import { aiBatchTranslateRepos, aiCurateExploreResults, aiExtractExploreQueries } from '../lib/aiClient';
import { buildCustomChannelQuery, fetchRepoDetail, parseGitHubRepoInput, searchRepositories } from '../lib/githubApi';
import { rankCustomChannelItems, rerankCandidates } from '../lib/interestEngine';
import { assessLicense } from '../lib/compare';
import { fetchChannelItems, fetchRollingCuratedPool } from '../lib/staticFeedApi';
import { storage } from '../lib/storage';
import { useApp } from '../context/AppContext';
import { MasonryGrid } from '../components/MasonryGrid';

const QUICK_SEARCH_PRESETS = ['topic:mcp', 'Rust CLI', 'local llm', 'self-hosted'];

const BATCH_SIZE = 24;
const MAX_GITHUB_SEARCH_PAGE = 40; // GitHub Search API caps total results at 1,000
const LIVE_SHUFFLE_MAX_PAGE = 5;
const SKELETON_ASPECTS = [1.05, 0.86, 1.18, 0.95, 1.24, 0.82, 1.1, 0.92, 1.28, 0.78];

interface LiveSearchContinuation {
  queries: string[];
  queryIndex: number;
  nextPage: number;
  sort: 'stars' | 'updated' | 'best-match';
  appendTarget: 'top' | 'realtime';
}

function isoDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(query).matches : true,
  );
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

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

function buildCuratedChannelLiveFallback(channel: string): LiveSearchContinuation {
  if (channel === 'trending') {
    return {
      queries: [
        `created:>=${isoDaysAgo(14)} stars:>50`,
        `created:>=${isoDaysAgo(45)} stars:>100`,
      ],
      queryIndex: 0,
      nextPage: 1,
      sort: 'stars',
      appendTarget: 'realtime',
    };
  }
  if (channel === 'recommend') {
    return {
      queries: [
        `pushed:>=${isoDaysAgo(30)} stars:>150`,
        `created:>=${isoDaysAgo(60)} stars:>60`,
      ],
      queryIndex: 0,
      nextPage: 1,
      sort: 'stars',
      appendTarget: 'realtime',
    };
  }
  const stack = BUILT_IN_STACKS.find((s) => s.id === channel);
  return {
    queries: stack?.fallbackQueries?.length ? [...stack.fallbackQueries] : [`topic:${channel} stars:>50`],
    queryIndex: 0,
    nextPage: 1,
    sort: 'stars',
    appendTarget: 'realtime',
  };
}

export function DiscoverPage() {
  const isWideScreen = useMediaQuery('(min-width: 640px)');
  const {
    settings,
    githubToken,
    customChannels,
    interestEvidences,
    followedLogins,
    hiddenRepoIds,
    repoCache,
    starredIds,
    compareRepoIds,
    compareRepos,
    compareModalOpen,
    activeReaderRepo,
    isRepoRead,
    toggleStar,
    toggleCompareRepo,
    cacheRepos,
    openRepoDetail,
    setActiveTab,
    getAiRuntimeConfig,
    pendingTopicSearch,
    consumePendingTopicSearch,
    pendingDiscoverAction,
    consumePendingDiscoverAction,
    showToast,
  } = useApp();

  const [selectedChannel, setSelectedChannel] = useState<string>('recommend');
  const [sortMode, setSortMode] = useState<'default' | 'delta' | 'stars'>('default');
  const [visualOnly, setVisualOnly] = useState(false);
  const [languageFilter, setLanguageFilter] = useState<string>('all');
  const [licenseFilter, setLicenseFilter] = useState<'all' | 'permissive' | 'copyleft'>('all');
  const [hideRead, setHideRead] = useState(false);
  const [topicFilter, setTopicFilter] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [searchHistory, setSearchHistory] = useState<string[]>(() => storage.getSearchHistory());
  const [showBackToTop, setShowBackToTop] = useState(false);
  const [activeSearchQuery, setActiveSearchQuery] = useState<string | null>(null);
  const [aiExploreMode, setAiExploreMode] = useState(false);
  const [openingDirectRepo, setOpeningDirectRepo] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchPageRef = useRef(1);

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [autoScrollPaused, setAutoScrollPaused] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const [topBatch, setTopBatch] = useState<RepoItem[]>([]);
  const [previousBatch, setPreviousBatch] = useState<RepoItem[]>([]);
  const [realtimeBatch, setRealtimeBatch] = useState<RepoItem[]>([]);
  const [aiExpandQueries, setAiExpandQueries] = useState<string[]>([]);

  const curatedPoolRef = useRef<RepoItem[]>([]);
  const curatedPoolBaseUrlRef = useRef<string | null>(null);
  const curatedQueueRef = useRef<RepoItem[]>([]);
  const curatedCursorRef = useRef(0);
  const liveContinuationRef = useRef<LiveSearchContinuation | null>(null);
  const topBatchRef = useRef<RepoItem[]>([]);
  const previousBatchRef = useRef<RepoItem[]>([]);
  const displayedIdsRef = useRef<Set<string>>(new Set());
  const seenRef = useRef<Set<string>>(new Set());
  const roundRef = useRef(0);
  const requestIdRef = useRef(0);
  const loadingMoreLockRef = useRef(false);
  const lastLiveLoadScrollYRef = useRef<number | null>(null);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    const onScroll = () => setShowBackToTop(window.scrollY > 720);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;
      window.removeEventListener('scroll', onScroll);
    };
  }, []);

  // Auto-fallback to 'recommend' if the currently active custom channel was deleted in SubscribePage
  useEffect(() => {
    if (!selectedChannel.startsWith('custom:')) return;
    const chId = selectedChannel.slice(7);
    if (!customChannels.some((c) => c.id === chId)) {
      setSelectedChannel('recommend');
    }
  }, [selectedChannel, customChannels]);

  useEffect(() => {
    topBatchRef.current = topBatch;
  }, [topBatch]);

  useEffect(() => {
    previousBatchRef.current = previousBatch;
  }, [previousBatch]);

  const computeHasMore = useCallback(() => {
    if (curatedCursorRef.current < curatedQueueRef.current.length) return true;
    const live = liveContinuationRef.current;
    return Boolean(live && live.queryIndex < live.queries.length);
  }, []);

  const resetFeedState = useCallback(() => {
    setTopBatch([]);
    setPreviousBatch([]);
    setRealtimeBatch([]);
    displayedIdsRef.current = new Set();
    curatedQueueRef.current = [];
    curatedCursorRef.current = 0;
    liveContinuationRef.current = null;
    lastLiveLoadScrollYRef.current = null;
    setHasMore(false);
    setAutoScrollPaused(false);
    setLanguageFilter('all');
    setLicenseFilter('all');
    setHideRead(false);
    setTopicFilter(null);
  }, []);

  const loadChannel = useCallback(
    async (channel: string, opts: { shuffle?: boolean; forceRefresh?: boolean } = {}) => {
      const { shuffle = false, forceRefresh = false } = opts;
      const reqId = ++requestIdRef.current;
      loadingMoreLockRef.current = false;
      lastLiveLoadScrollYRef.current = null;

      if (!shuffle) {
        resetFeedState();
      } else {
        setAutoScrollPaused(false);
      }

      setLoading(true);
      setLoadingMore(false);
      setError(null);
      setLoadMoreError(null);
      setStatusNotice(null);
      setAiExpandQueries([]);

      try {
        let items: RepoItem[] = [];
        let continuation: LiveSearchContinuation | null = null;
        let isDirectLiveMode = false;

        const liveShufflePage = shuffle ? (roundRef.current % LIVE_SHUFFLE_MAX_PAGE) + 1 : 1;

        if (channel.startsWith('custom:')) {
          const chId = channel.slice(7);
          const rule = customChannels.find((c) => c.id === chId);
          if (rule) {
            const q = buildCustomChannelQuery(rule);
            let fetched = await searchRepositories(q, {
              token: githubToken,
              sort: 'stars',
              perPage: BATCH_SIZE,
              page: liveShufflePage,
            });
            let activePage = liveShufflePage;
            if (fetched.length === 0 && liveShufflePage > 1) {
              activePage = 1;
              fetched = await searchRepositories(q, {
                token: githubToken,
                sort: 'stars',
                perPage: BATCH_SIZE,
                page: 1,
              });
            }
            items = rankCustomChannelItems(dedupeRepos(fetched), rule);
            isDirectLiveMode = true;
            if (fetched.length >= BATCH_SIZE && activePage < MAX_GITHUB_SEARCH_PAGE) {
              continuation = {
                queries: [q],
                queryIndex: 0,
                nextPage: activePage + 1,
                sort: 'stars',
                appendTarget: 'top',
              };
            }
            setStatusNotice(`自定义频道「${rule.name}」实时检索结果`);
          }
        } else if (channel === 'recommend' || channel === 'trending') {
          try {
            const baseUrlChanged = curatedPoolBaseUrlRef.current !== settings.customDataBaseUrl;
            if (curatedPoolRef.current.length === 0 || forceRefresh || baseUrlChanged) {
              const pool = await fetchRollingCuratedPool(
                settings.customDataBaseUrl,
                forceRefresh || baseUrlChanged,
              );
              if (requestIdRef.current !== reqId) return;
              curatedPoolRef.current = dedupeRepos(pool);
              curatedPoolBaseUrlRef.current = settings.customDataBaseUrl;
            }
            items = [...curatedPoolRef.current];
            if (channel === 'trending') {
              items.sort((a, b) => b.starsDelta24h * 20 + b.stars - (a.starsDelta24h * 20 + a.stars));
            } else {
              const seenOriginalCase = shuffle
                ? new Set(items.filter((r) => seenRef.current.has(r.id.toLowerCase())).map((r) => r.id))
                : undefined;
              items = rerankCandidates({
                candidates: items,
                evidences: interestEvidences,
                followedOwners: followedLogins,
                seenRepoIds: seenOriginalCase,
                round: roundRef.current,
              });
            }
            continuation = buildCuratedChannelLiveFallback(channel);
          } catch {
            if (requestIdRef.current !== reqId) return;
            const fallbackQueries = [
              `created:>=${isoDaysAgo(14)} stars:>50`,
              `pushed:>=${isoDaysAgo(30)} stars:>150`,
            ];
            let fetched = await searchRepositories(fallbackQueries[0], {
              token: githubToken,
              sort: 'stars',
              perPage: BATCH_SIZE,
              page: liveShufflePage,
            });
            let activePage = liveShufflePage;
            if (fetched.length === 0 && liveShufflePage > 1) {
              activePage = 1;
              fetched = await searchRepositories(fallbackQueries[0], {
                token: githubToken,
                sort: 'stars',
                perPage: BATCH_SIZE,
                page: 1,
              });
            }
            items = dedupeRepos(fetched);
            isDirectLiveMode = true;
            if (fetched.length >= BATCH_SIZE && activePage < MAX_GITHUB_SEARCH_PAGE) {
              continuation = {
                queries: fallbackQueries,
                queryIndex: 0,
                nextPage: activePage + 1,
                sort: 'stars',
                appendTarget: 'top',
              };
            } else {
              continuation = {
                queries: fallbackQueries,
                queryIndex: 1,
                nextPage: 1,
                sort: 'stars',
                appendTarget: 'top',
              };
            }
            setStatusNotice('静态数据池暂不可用，已自动回退到 GitHub 实时热门仓库');
          }
        } else {
          try {
            const rawItems = await fetchChannelItems(channel, settings.customDataBaseUrl, forceRefresh);
            if (requestIdRef.current !== reqId) return;
            items = dedupeRepos(rawItems);
            const seenOriginalCase = shuffle
              ? new Set(items.filter((r) => seenRef.current.has(r.id.toLowerCase())).map((r) => r.id))
              : undefined;
            items = rerankCandidates({
              candidates: items,
              evidences: interestEvidences,
              followedOwners: followedLogins,
              seenRepoIds: seenOriginalCase,
              round: roundRef.current,
            });
            continuation = buildCuratedChannelLiveFallback(channel);
          } catch {
            if (requestIdRef.current !== reqId) return;
            const fallback = buildCuratedChannelLiveFallback(channel);
            let fetched = await searchRepositories(fallback.queries[0], {
              token: githubToken,
              sort: 'stars',
              perPage: BATCH_SIZE,
              page: liveShufflePage,
            });
            let activePage = liveShufflePage;
            if (fetched.length === 0 && liveShufflePage > 1) {
              activePage = 1;
              fetched = await searchRepositories(fallback.queries[0], {
                token: githubToken,
                sort: 'stars',
                perPage: BATCH_SIZE,
                page: 1,
              });
            }
            items = dedupeRepos(fetched);
            isDirectLiveMode = true;
            if (fetched.length >= BATCH_SIZE && activePage < MAX_GITHUB_SEARCH_PAGE) {
              continuation = {
                ...fallback,
                nextPage: activePage + 1,
                appendTarget: 'top',
              };
            } else if (fallback.queries.length > 1) {
              continuation = {
                ...fallback,
                queryIndex: 1,
                nextPage: 1,
                appendTarget: 'top',
              };
            }
            setStatusNotice('以下结果来自 GitHub 实时搜索');
          }
        }

        if (requestIdRef.current !== reqId) return;

        cacheRepos(items);

        const prevTop = topBatchRef.current;
        const prevOld = previousBatchRef.current;

        if (shuffle && prevTop.length > 0) {
          const topIds = new Set(prevTop.map((r) => r.id.toLowerCase()));
          let fresh = items.filter((r) => !seenRef.current.has(r.id.toLowerCase())).slice(0, BATCH_SIZE);

          // If the entire pool has been cycled through, reset seen history except current top batch
          if (fresh.length === 0) {
            seenRef.current = new Set(topIds);
            fresh = items.filter((r) => !topIds.has(r.id.toLowerCase())).slice(0, BATCH_SIZE);
          }

          const nextTop = fresh.length > 0 ? fresh : items.slice(0, BATCH_SIZE);
          const nextTopIds = new Set(nextTop.map((r) => r.id.toLowerCase()));
          const mergedPrev: RepoItem[] = [];
          const prevSeen = new Set<string>(nextTopIds);
          for (const item of [...prevTop, ...prevOld]) {
            const key = item.id.toLowerCase();
            if (prevSeen.has(key)) continue;
            prevSeen.add(key);
            mergedPrev.push(item);
            if (mergedPrev.length >= 48) break;
          }

          setTopBatch(nextTop);
          setPreviousBatch(mergedPrev);
          setRealtimeBatch([]);
          nextTop.forEach((r) => seenRef.current.add(r.id.toLowerCase()));

          displayedIdsRef.current = new Set([
            ...nextTop.map((r) => r.id.toLowerCase()),
            ...mergedPrev.map((r) => r.id.toLowerCase()),
          ]);
          curatedQueueRef.current = isDirectLiveMode
            ? []
            : items.filter((r) => !displayedIdsRef.current.has(r.id.toLowerCase()));
          curatedCursorRef.current = 0;
        } else {
          const first = items.slice(0, BATCH_SIZE);
          setTopBatch(first);
          setPreviousBatch([]);
          setRealtimeBatch([]);
          seenRef.current = new Set(first.map((r) => r.id.toLowerCase()));

          displayedIdsRef.current = new Set(first.map((r) => r.id.toLowerCase()));
          curatedQueueRef.current = isDirectLiveMode ? [] : items;
          curatedCursorRef.current = isDirectLiveMode ? 0 : first.length;
        }

        liveContinuationRef.current = continuation;
        setHasMore(computeHasMore());
      } catch (err) {
        if (requestIdRef.current !== reqId) return;
        if (!shuffle) {
          resetFeedState();
        }
        setError(err instanceof Error ? err.message : '加载内容池失败');
        setHasMore(false);
      } finally {
        if (requestIdRef.current === reqId) {
          setLoading(false);
        }
      }
    },
    [
      customChannels,
      githubToken,
      settings.customDataBaseUrl,
      interestEvidences,
      followedLogins,
      cacheRepos,
      computeHasMore,
      resetFeedState,
    ],
  );

  const runSearch = useCallback(
    async (rawQuery: string, forceAi?: boolean, page = 1) => {
      const q = rawQuery.trim();
      if (!q) {
        setActiveSearchQuery(null);
        searchPageRef.current = 1;
        await loadChannel(selectedChannel);
        return;
      }

      const reqId = ++requestIdRef.current;
      loadingMoreLockRef.current = false;
      resetFeedState();

      const useAi = forceAi ?? aiExploreMode;
      setActiveSearchQuery(q);
      setSearchHistory((prev) => {
        const next = [q, ...prev.filter((item) => item.toLowerCase() !== q.toLowerCase())].slice(0, 8);
        storage.saveSearchHistory(next);
        return next;
      });
      setLoading(true);
      setLoadingMore(false);
      setError(null);
      setLoadMoreError(null);
      setStatusNotice(null);
      setAiExpandQueries([]);

      try {
        if (useAi) {
          searchPageRef.current = 1;
          const cfg = getAiRuntimeConfig();
          const queries = await aiExtractExploreQueries(cfg, q);
          if (requestIdRef.current !== reqId) return;

          const mergedMap = new Map<string, RepoItem>();
          for (const gq of queries) {
            const list = await searchRepositories(gq, {
              token: githubToken,
              sort: 'stars',
              perPage: 16,
              page: 1,
            });
            if (requestIdRef.current !== reqId) return;
            for (const item of list) mergedMap.set(item.id.toLowerCase(), item);
          }

          const candidates = Array.from(mergedMap.values());
          if (candidates.length === 0) {
            setTopBatch([]);
            setAiExpandQueries([]);
            setHasMore(false);
            setStatusNotice(`AI 检索未找到匹配项目（检索式：${queries.join(' | ')}）`);
            return;
          }

          const curated = dedupeRepos(await aiCurateExploreResults(cfg, q, candidates));
          if (requestIdRef.current !== reqId) return;

          cacheRepos(curated);
          setTopBatch(curated);
          displayedIdsRef.current = new Set(curated.map((r) => r.id.toLowerCase()));
          setAiExpandQueries(queries);
          setHasMore(false);
          setStatusNotice(`AI 自然语言探索已为你精选 ${curated.length} 个项目（检索式：${queries.join(' | ')}）`);
        } else {
          let activePage = Math.max(1, Math.min(page, MAX_GITHUB_SEARCH_PAGE));
          let rawItems = await searchRepositories(q, {
            token: githubToken,
            sort: 'stars',
            perPage: BATCH_SIZE,
            page: activePage,
          });
          if (requestIdRef.current !== reqId) return;

          if (rawItems.length === 0 && activePage > 1) {
            activePage = 1;
            rawItems = await searchRepositories(q, {
              token: githubToken,
              sort: 'stars',
              perPage: BATCH_SIZE,
              page: 1,
            });
            if (requestIdRef.current !== reqId) return;
          }

          searchPageRef.current = activePage;
          const items = dedupeRepos(rawItems);
          cacheRepos(items);
          setTopBatch(items);
          displayedIdsRef.current = new Set(items.map((r) => r.id.toLowerCase()));
          liveContinuationRef.current =
            rawItems.length >= BATCH_SIZE && activePage < MAX_GITHUB_SEARCH_PAGE
              ? {
                  queries: [q],
                  queryIndex: 0,
                  nextPage: activePage + 1,
                  sort: 'stars',
                  appendTarget: 'top',
                }
              : null;
          setHasMore(computeHasMore());
          setStatusNotice(
            activePage > 1
              ? `GitHub 实时检索「${q}」第 ${activePage} 页结果，下滑可继续加载更多`
              : `GitHub 实时检索「${q}」原仓结果，下滑可继续加载更多`,
          );
        }
      } catch (err) {
        if (requestIdRef.current !== reqId) return;
        resetFeedState();
        setError(err instanceof Error ? err.message : '检索失败');
        setHasMore(false);
      } finally {
        if (requestIdRef.current === reqId) {
          setLoading(false);
        }
      }
    },
    [
      aiExploreMode,
      selectedChannel,
      loadChannel,
      getAiRuntimeConfig,
      githubToken,
      cacheRepos,
      computeHasMore,
      resetFeedState,
    ],
  );

  const loadMore = useCallback(
    async (triggeredByAuto = false) => {
      if (loading || loadingMoreLockRef.current) return;
      if (!computeHasMore()) {
        setHasMore(false);
        return;
      }

      const reqId = requestIdRef.current;

      // Stage 1: Drain remaining items from the ranked static curated pool first (zero network cost)
      const nextCurated: RepoItem[] = [];
      const queue = curatedQueueRef.current;
      let cursor = curatedCursorRef.current;

      while (cursor < queue.length && nextCurated.length < BATCH_SIZE) {
        const candidate = queue[cursor++];
        const key = candidate.id.toLowerCase();
        if (!displayedIdsRef.current.has(key)) {
          displayedIdsRef.current.add(key);
          seenRef.current.add(key);
          nextCurated.push(candidate);
        }
      }
      curatedCursorRef.current = cursor;

      if (nextCurated.length > 0) {
        if (previousBatchRef.current.length > 0) {
          setPreviousBatch((prev) => [...prev, ...nextCurated]);
        } else {
          setTopBatch((prev) => [...prev, ...nextCurated]);
        }
        setAutoScrollPaused(false);
        setHasMore(computeHasMore());
        return;
      }

      // Stage 2: Seamlessly continue via GitHub Search API pagination
      const live = liveContinuationRef.current;
      if (!live || live.queryIndex >= live.queries.length) {
        setHasMore(false);
        return;
      }

      // Guard against runaway auto-triggering when sentinel stays in view without user scroll
      if (
        triggeredByAuto &&
        lastLiveLoadScrollYRef.current !== null &&
        Math.abs(window.scrollY - lastLiveLoadScrollYRef.current) < 80
      ) {
        setAutoScrollPaused(true);
        return;
      }

      loadingMoreLockRef.current = true;
      setLoadingMore(true);
      setLoadMoreError(null);
      if (!triggeredByAuto) {
        setAutoScrollPaused(false);
      }
      lastLiveLoadScrollYRef.current = window.scrollY;

      try {
        const freshItems: RepoItem[] = [];
        let attempts = 0;

        while (
          live.queryIndex < live.queries.length &&
          freshItems.length < BATCH_SIZE &&
          attempts < 3
        ) {
          const query = live.queries[live.queryIndex];
          const page = live.nextPage;
          attempts += 1;

          const fetched = await searchRepositories(query, {
            token: githubToken,
            sort: live.sort,
            perPage: BATCH_SIZE,
            page,
          });

          if (requestIdRef.current !== reqId) return;

          for (const item of fetched) {
            const key = item.id.toLowerCase();
            if (!displayedIdsRef.current.has(key)) {
              displayedIdsRef.current.add(key);
              freshItems.push(item);
            }
          }

          if (fetched.length < BATCH_SIZE || page >= MAX_GITHUB_SEARCH_PAGE) {
            live.queryIndex += 1;
            live.nextPage = 1;
          } else {
            live.nextPage = page + 1;
          }

          // Stop once we have enough cards to push the sentinel well below the viewport
          if (freshItems.length >= 12) break;
        }

        if (requestIdRef.current !== reqId) return;

        if (freshItems.length > 0) {
          cacheRepos(freshItems);
          if (live.appendTarget === 'realtime') {
            setRealtimeBatch((prev) => [...prev, ...freshItems]);
          } else {
            setTopBatch((prev) => [...prev, ...freshItems]);
          }
        } else if (computeHasMore()) {
          // Pause automatic scroll-fetching if all attempts returned duplicates so we don't spin-loop
          setAutoScrollPaused(true);
        }

        setHasMore(computeHasMore());
      } catch (err) {
        if (requestIdRef.current !== reqId) return;
        setLoadMoreError(err instanceof Error ? err.message : '加载更多失败');
      } finally {
        if (requestIdRef.current === reqId) {
          loadingMoreLockRef.current = false;
          setLoadingMore(false);
        }
      }
    },
    [loading, githubToken, cacheRepos, computeHasMore],
  );

  // Initial load & channel change
  useEffect(() => {
    if (activeSearchQuery || pendingTopicSearch) return;
    void loadChannel(selectedChannel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedChannel, settings.customDataBaseUrl]);

  // Handle cross-page topic click
  useEffect(() => {
    if (!pendingTopicSearch) return;
    const topic = consumePendingTopicSearch();
    if (!topic) return;
    const query = `topic:${topic}`;
    setSearchInput(query);
    setAiExploreMode(false);
    void runSearch(query, false, 1);
  }, [pendingTopicSearch, consumePendingTopicSearch, runSearch]);

  // Handle cross-page Command Palette discover actions
  useEffect(() => {
    if (!pendingDiscoverAction) return;
    const action = consumePendingDiscoverAction();
    if (!action) return;
    if (action.channel) {
      setActiveSearchQuery(null);
      setSearchInput('');
      setAiExploreMode(false);
      roundRef.current = 0;
      setSelectedChannel(action.channel);
    }
    if (action.query) {
      roundRef.current = 0;
      setSearchInput(action.query);
      setAiExploreMode(false);
      void runSearch(action.query, false, 1);
    }
    if (action.aiExplore) {
      setAiExploreMode(true);
      window.setTimeout(() => searchInputRef.current?.focus(), 40);
    }
  }, [pendingDiscoverAction, consumePendingDiscoverAction, runSearch]);

  // Focus search input when global '/' shortcut fires
  useEffect(() => {
    const onFocusSearch = () => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener('gitwan:focus-search', onFocusSearch);
    return () => window.removeEventListener('gitwan:focus-search', onFocusSearch);
  }, []);

  // Resume auto-scroll once the user actually scrolls further down
  useEffect(() => {
    if (!autoScrollPaused) return;
    const onScroll = () => {
      if (
        lastLiveLoadScrollYRef.current !== null &&
        window.scrollY - lastLiveLoadScrollYRef.current >= 120
      ) {
        setAutoScrollPaused(false);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [autoScrollPaused]);

  // Infinite scroll observer near page bottom
  const totalLoadedCount = topBatch.length + previousBatch.length + realtimeBatch.length;
  useEffect(() => {
    const sentinel = loadMoreSentinelRef.current;
    if (!sentinel || loading || loadingMore || !hasMore || loadMoreError || autoScrollPaused) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void loadMore(true);
        }
      },
      { rootMargin: '420px 0px' },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loading, loadingMore, hasMore, loadMoreError, autoScrollPaused, totalLoadedCount, loadMore]);

  const hasUntranslatedRealtime = useMemo(
    () =>
      topBatch.some((r) => r.isRealtimeSearch && !r.aiEnriched) ||
      previousBatch.some((r) => r.isRealtimeSearch && !r.aiEnriched) ||
      realtimeBatch.some((r) => r.isRealtimeSearch && !r.aiEnriched),
    [topBatch, previousBatch, realtimeBatch],
  );

  const handleBatchTranslate = async () => {
    if (translating) return;
    const targets = [...topBatch, ...previousBatch, ...realtimeBatch].filter(
      (r) => r.isRealtimeSearch && !r.aiEnriched,
    );
    if (targets.length === 0) return;

    const reqId = requestIdRef.current;
    setTranslating(true);
    try {
      const cfg = getAiRuntimeConfig();
      const map = await aiBatchTranslateRepos(cfg, targets);
      if (requestIdRef.current !== reqId || !mountedRef.current) return;

      const translatedCount = Object.keys(map).length;
      if (translatedCount === 0) {
        showToast('AI 未返回可应用的中文翻译，请稍后重试', 'info');
        return;
      }

      const translatedRepos: RepoItem[] = [];
      for (const r of targets) {
        const hit = map[r.id.toLowerCase()];
        if (hit) {
          translatedRepos.push({ ...r, zhTitle: hit.zhTitle, painPoint: hit.painPoint, aiEnriched: true });
        }
      }

      const applyTranslations = (list: RepoItem[]) =>
        list.map((r) => {
          const hit = map[r.id.toLowerCase()];
          if (!hit) return r;
          return { ...r, zhTitle: hit.zhTitle, painPoint: hit.painPoint, aiEnriched: true };
        });

      setTopBatch(applyTranslations);
      setPreviousBatch(applyTranslations);
      setRealtimeBatch(applyTranslations);
      if (translatedRepos.length > 0) {
        cacheRepos(translatedRepos);
      }
      showToast(`已为 ${translatedCount} 个项目生成中文极客卡片`, 'success');
    } catch (err) {
      if (requestIdRef.current !== reqId || !mountedRef.current) return;
      showToast(err instanceof Error ? err.message : 'AI 批量翻译失败', 'error');
    } finally {
      if (mountedRef.current) {
        setTranslating(false);
      }
    }
  };

  const handleExpandAiResults = () => {
    if (aiExpandQueries.length === 0) return;
    liveContinuationRef.current = {
      queries: [...aiExpandQueries],
      queryIndex: 0,
      nextPage: 1,
      sort: 'stars',
      appendTarget: 'realtime',
    };
    setAiExpandQueries([]);
    setAutoScrollPaused(false);
    setHasMore(true);
    void loadMore(false);
  };

  const handleShuffle = () => {
    roundRef.current += 1;
    if (activeSearchQuery) {
      const nextPage = aiExploreMode ? 1 : (searchPageRef.current % LIVE_SHUFFLE_MAX_PAGE) + 1;
      void runSearch(activeSearchQuery, undefined, nextPage);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    void loadChannel(selectedChannel, { shuffle: true });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const availableLanguages = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of [...topBatch, ...previousBatch, ...realtimeBatch]) {
      if (hiddenRepoIds.has(r.id)) continue;
      if (hideRead && isRepoRead(r.id)) continue;
      const lang = r.language?.trim();
      if (!lang) continue;
      counts.set(lang, (counts.get(lang) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8);
  }, [topBatch, previousBatch, realtimeBatch, hiddenRepoIds, hideRead, isRepoRead]);

  const availableTopics = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of [...topBatch, ...previousBatch, ...realtimeBatch]) {
      if (hiddenRepoIds.has(r.id)) continue;
      if (hideRead && isRepoRead(r.id)) continue;
      for (const raw of (r.topics ?? []).slice(0, 8)) {
        const topic = String(raw).trim();
        if (!topic || topic === '热度再起') continue;
        counts.set(topic, (counts.get(topic) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 10);
  }, [topBatch, previousBatch, realtimeBatch, hiddenRepoIds, hideRead, isRepoRead]);

  const applyViewSortAndFilter = useCallback(
    (list: RepoItem[]): RepoItem[] => {
      let out = list.filter((r) => !hiddenRepoIds.has(r.id));
      if (hideRead) {
        out = out.filter((r) => !isRepoRead(r.id));
      }
      if (languageFilter !== 'all') {
        const target = languageFilter.toLowerCase();
        out = out.filter((r) => (r.language ?? '').trim().toLowerCase() === target);
      }
      if (topicFilter) {
        const target = topicFilter.toLowerCase();
        out = out.filter((r) =>
          (r.topics ?? []).some((tag) => String(tag).trim().toLowerCase() === target),
        );
      }
      if (licenseFilter !== 'all') {
        out = out.filter((r) => {
          const tone = assessLicense(r.license).tone;
          if (licenseFilter === 'permissive') return tone === 'permissive';
          return tone === 'copyleft' || tone === 'weak-copyleft';
        });
      }
      if (visualOnly) {
        out = out.filter((r) => r.coverType !== 'poster' && r.images && r.images.length > 0);
      }
      if (sortMode === 'delta') {
        out = [...out].sort((a, b) => b.starsDelta24h - a.starsDelta24h || b.stars - a.stars);
      } else if (sortMode === 'stars') {
        out = [...out].sort((a, b) => b.stars - a.stars);
      }
      return out;
    },
    [
      hiddenRepoIds,
      hideRead,
      isRepoRead,
      languageFilter,
      topicFilter,
      licenseFilter,
      sortMode,
      visualOnly,
    ],
  );

  const visibleTopBatch = useMemo(() => applyViewSortAndFilter(topBatch), [topBatch, applyViewSortAndFilter]);
  const visiblePreviousBatch = useMemo(
    () => applyViewSortAndFilter(previousBatch),
    [previousBatch, applyViewSortAndFilter],
  );
  const visibleRealtimeBatch = useMemo(
    () => applyViewSortAndFilter(realtimeBatch),
    [realtimeBatch, applyViewSortAndFilter],
  );
  const visibleTotalCount =
    visibleTopBatch.length + visiblePreviousBatch.length + visibleRealtimeBatch.length;

  const handleTopicClick = useCallback(
    (tag: string) => {
      const q = `topic:${tag}`;
      setSearchInput(q);
      setAiExploreMode(false);
      void runSearch(q, false);
    },
    [runSearch],
  );

  const directRepoId = useMemo(() => parseGitHubRepoInput(searchInput), [searchInput]);
  const handleDirectOpen = useCallback(
    async (repoId: string) => {
      if (openingDirectRepo) return;
      const cached = repoCache[repoId.toLowerCase()];
      if (cached) {
        openRepoDetail(cached);
        return;
      }
      setOpeningDirectRepo(true);
      try {
        const fetched = await fetchRepoDetail(repoId, githubToken);
        cacheRepos([fetched]);
        openRepoDetail(fetched);
      } catch (err) {
        showToast(err instanceof Error ? err.message : `无法加载仓库 ${repoId}`, 'error');
      } finally {
        setOpeningDirectRepo(false);
      }
    },
    [openingDirectRepo, repoCache, githubToken, cacheRepos, openRepoDetail, showToast],
  );

  const compareSet = useMemo(
    () => new Set(compareRepoIds.map((id) => id.toLowerCase())),
    [compareRepoIds],
  );
  const compareTrayVisible = compareRepos.length > 0 && !compareModalOpen && !activeReaderRepo;
  const handleToggleStar = useCallback(
    (repo: RepoItem) => {
      void toggleStar(repo);
    },
    [toggleStar],
  );
  const handleToggleCompare = useCallback(
    (repo: RepoItem) => {
      toggleCompareRepo(repo);
    },
    [toggleCompareRepo],
  );

  return (
    <div className="mx-auto max-w-[1440px] px-3 pt-4 pb-24 sm:px-5 sm:pb-12">
      {/* Search + AI Explore bar */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (directRepoId && !aiExploreMode) {
              void handleDirectOpen(directRepoId);
              return;
            }
            void runSearch(searchInput);
          }}
          className="relative flex flex-1 items-center"
        >
          <Search
            className="pointer-events-none absolute left-3.5 h-4 w-4"
            style={{ color: aiExploreMode ? 'var(--gw-accent)' : 'var(--gw-ink-muted)' }}
          />
          <input
            ref={searchInputRef}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={
              aiExploreMode
                ? isWideScreen
                  ? '用自然语言描述需求（如：轻量级本地离线 PDF 知识库工具）…'
                  : '描述需求，如：离线 PDF 知识库'
                : isWideScreen
                  ? '搜索 GitHub 开源仓库、topic:rust 或语言关键字…'
                  : '搜索仓库 / topic:rust'
            }
            aria-label={aiExploreMode ? 'AI 自然语言探索' : '搜索 GitHub 开源仓库'}
            className="w-full min-w-0 rounded-xl border py-2.5 pr-24 pl-10 text-sm outline-none transition-colors"
            style={{
              backgroundColor: 'var(--gw-card)',
              borderColor: aiExploreMode ? 'var(--gw-accent)' : 'var(--gw-border)',
              color: 'var(--gw-ink-primary)',
            }}
          />
          {searchInput && (
            <button
              type="button"
              onClick={() => {
                setSearchInput('');
                if (activeSearchQuery) {
                  setActiveSearchQuery(null);
                  void loadChannel(selectedChannel);
                }
              }}
              className="absolute right-16 rounded-full p-1 hover:opacity-80"
              style={{ color: 'var(--gw-ink-muted)' }}
              aria-label="清空搜索"
            >
              <X className="h-4 w-4" />
            </button>
          )}
          <button
            type="submit"
            className="absolute right-1.5 rounded-lg px-3 py-1.5 text-xs font-bold text-white"
            style={{ backgroundColor: 'var(--gw-accent-solid)' }}
          >
            {aiExploreMode ? '探索' : '搜索'}
          </button>
        </form>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAiExploreMode((v) => !v)}
            className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border px-3.5 py-2.5 text-xs font-bold transition-colors sm:flex-none"
            style={{
              borderColor: aiExploreMode ? 'var(--gw-accent)' : 'var(--gw-border)',
              backgroundColor: aiExploreMode ? 'var(--gw-accent-soft)' : 'var(--gw-card)',
              color: aiExploreMode ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
            }}
          >
            <Sparkles className="h-3.5 w-3.5" />
            AI 自然语言探索
          </button>

          <button
            type="button"
            onClick={handleShuffle}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2.5 text-xs font-bold transition-colors hover:opacity-90 disabled:opacity-50"
            style={{
              borderColor: 'var(--gw-border)',
              backgroundColor: 'var(--gw-card)',
              color: 'var(--gw-ink-primary)',
            }}
          >
            <Shuffle className="h-3.5 w-3.5" style={{ color: 'var(--gw-accent)' }} />
            换一批
          </button>
        </div>
      </div>

      {/* Direct GitHub Repo / URL Inspector */}
      {directRepoId && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => void handleDirectOpen(directRepoId)}
            disabled={openingDirectRepo}
            className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-opacity hover:opacity-85 disabled:opacity-60"
            style={{
              borderColor: 'var(--gw-accent)',
              backgroundColor: 'var(--gw-accent-soft)',
              color: 'var(--gw-accent)',
            }}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            {openingDirectRepo ? `正在直达 ${directRepoId}…` : `直达仓库 ${directRepoId}`}
          </button>
          <span className="text-[11px]" style={{ color: 'var(--gw-ink-muted)' }}>
            检测到 GitHub 仓库地址，跳过搜索列表直接打开详情与 README
          </span>
        </div>
      )}

      {/* Search History & Quick Discovery Chips */}
      {!activeSearchQuery && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span style={{ color: 'var(--gw-ink-muted)' }}>
            {searchHistory.length > 0 ? '最近搜索：' : '快捷探索：'}
          </span>
          {(searchHistory.length > 0 ? searchHistory.slice(0, 5) : QUICK_SEARCH_PRESETS).map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => {
                setSearchInput(chip);
                void runSearch(chip, false, 1);
              }}
              className="rounded-lg border px-2 py-0.5 font-medium transition-opacity hover:opacity-85"
              style={{
                borderColor: 'var(--gw-border)',
                backgroundColor: 'var(--gw-card)',
                color: 'var(--gw-ink-secondary)',
              }}
            >
              {chip}
            </button>
          ))}
          {searchHistory.length > 0 && (
            <button
              type="button"
              onClick={() => {
                storage.saveSearchHistory([]);
                setSearchHistory([]);
              }}
              className="ml-1 text-[11px] hover:underline"
              style={{ color: 'var(--gw-ink-muted)' }}
            >
              清空记录
            </button>
          )}
        </div>
      )}

      {/* Channel pills */}
      <div
        role="tablist"
        aria-label="发现频道"
        className="no-scrollbar gw-scroll-fade mt-3.5 flex items-center gap-2 overflow-x-auto pb-1"
      >
        {[
          { id: 'recommend', label: '✨ 推荐' },
          { id: 'trending', label: '🔥 热榜' },
          ...BUILT_IN_STACKS.map((s) => ({ id: s.id, label: `${s.emoji} ${s.shortName}` })),
          ...customChannels.map((c) => ({ id: `custom:${c.id}`, label: `📌 ${c.name}` })),
        ].map((ch) => {
          const active = !activeSearchQuery && selectedChannel === ch.id;
          return (
            <button
              key={ch.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                const wasSearching = Boolean(activeSearchQuery);
                setActiveSearchQuery(null);
                setSearchInput('');
                if (selectedChannel === ch.id) {
                  if (wasSearching) {
                    roundRef.current = 0;
                    void loadChannel(ch.id);
                  }
                } else {
                  roundRef.current = 0;
                  setSelectedChannel(ch.id);
                }
              }}
              className="shrink-0 rounded-xl border px-3 py-1.5 text-xs font-bold transition-all"
              style={{
                borderColor: active ? 'var(--gw-accent)' : 'var(--gw-border)',
                backgroundColor: active ? 'var(--gw-accent-soft)' : 'var(--gw-card)',
                color: active ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
              }}
            >
              {ch.label}
            </button>
          );
        })}
      </div>

      {/* Quick Sort & Visual Filter Strip */}
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className="inline-flex items-center gap-1 text-[11px] font-semibold"
            style={{ color: 'var(--gw-ink-muted)' }}
          >
            <SlidersHorizontal className="h-3 w-3" />
            排序：
          </span>
          {(
            [
              { id: 'default', label: '智能推荐' },
              { id: 'delta', label: '24h 飙升' },
              { id: 'stars', label: 'Star 最高' },
            ] as const
          ).map((opt) => {
            const active = sortMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => setSortMode(opt.id)}
                className="rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-colors"
                style={{
                  borderColor: active ? 'var(--gw-accent)' : 'var(--gw-border)',
                  backgroundColor: active ? 'var(--gw-accent-soft)' : 'transparent',
                  color: active ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          aria-pressed={visualOnly}
          onClick={() => setVisualOnly((v) => !v)}
          className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-colors"
          style={{
            borderColor: visualOnly ? 'var(--gw-accent)' : 'var(--gw-border)',
            backgroundColor: visualOnly ? 'var(--gw-accent-soft)' : 'transparent',
            color: visualOnly ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
          }}
        >
          <ImageIcon className="h-3 w-3" />
          仅看实拍封面
        </button>
      </div>

      {/* Dynamic Language Quick-Filter Strip */}
      {availableLanguages.length > 1 && (
        <div className="mt-2 flex items-center gap-1.5">
          <span
            className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold"
            style={{ color: 'var(--gw-ink-muted)' }}
          >
            <Code2 className="h-3 w-3" />
            语言：
          </span>
          <div
            aria-label="按编程语言筛选"
            className="no-scrollbar gw-scroll-fade flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5"
          >
            <button
              type="button"
              aria-pressed={languageFilter === 'all'}
              onClick={() => setLanguageFilter('all')}
              className="shrink-0 rounded-lg border px-2 py-0.5 text-[11px] font-bold transition-colors"
              style={{
                borderColor: languageFilter === 'all' ? 'var(--gw-accent)' : 'var(--gw-border)',
                backgroundColor: languageFilter === 'all' ? 'var(--gw-accent-soft)' : 'transparent',
                color: languageFilter === 'all' ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
              }}
            >
              全部
            </button>
            {availableLanguages.map(([lang, count]) => {
              const active = languageFilter.toLowerCase() === lang.toLowerCase();
              return (
                <button
                  key={lang}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLanguageFilter(active ? 'all' : lang)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition-colors"
                  style={{
                    borderColor: active ? 'var(--gw-accent)' : 'var(--gw-border)',
                    backgroundColor: active ? 'var(--gw-accent-soft)' : 'transparent',
                    color: active ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                  }}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: languageColor(lang) }}
                  />
                  {lang}
                  <span
                    className="rounded px-1 text-[10px] font-bold tabular-nums"
                    style={{
                      backgroundColor: active ? 'var(--gw-card)' : 'var(--gw-chip-bg)',
                      color: active ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                    }}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* License Filter & Hide-Read Toggle */}
      <div className="mt-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span
            className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold"
            style={{ color: 'var(--gw-ink-muted)' }}
          >
            <Scale className="h-3 w-3" />
            协议：
          </span>
          <div
            aria-label="按开源协议筛选"
            className="no-scrollbar gw-scroll-fade flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5"
          >
            {(
              [
                { id: 'all', label: '全部协议' },
                { id: 'permissive', label: '宽松商用' },
                { id: 'copyleft', label: 'Copyleft' },
              ] as const
            ).map((opt) => {
              const active = licenseFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLicenseFilter(opt.id)}
                  className="shrink-0 rounded-lg border px-2 py-0.5 text-[11px] font-bold transition-colors"
                  style={{
                    borderColor: active ? 'var(--gw-accent)' : 'var(--gw-border)',
                    backgroundColor: active ? 'var(--gw-accent-soft)' : 'transparent',
                    color: active ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
        <button
          type="button"
          aria-pressed={hideRead}
          onClick={() => setHideRead((v) => !v)}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-colors"
          style={{
            borderColor: hideRead ? 'var(--gw-accent)' : 'var(--gw-border)',
            backgroundColor: hideRead ? 'var(--gw-accent-soft)' : 'transparent',
            color: hideRead ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
          }}
        >
          <EyeOff className="h-3 w-3" />
          {hideRead ? '已隐藏已读' : '隐藏已读'}
        </button>
      </div>

      {/* Dynamic Topic Quick-Chips aggregated from the current pool */}
      {availableTopics.length > 0 && (
        <div className="mt-2 flex items-center gap-1.5">
          <span
            className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold"
            style={{ color: 'var(--gw-ink-muted)' }}
          >
            <Hash className="h-3 w-3" />
            主题：
          </span>
          <div
            aria-label="热门主题快捷筛选"
            className="no-scrollbar gw-scroll-fade flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5"
          >
            <button
              type="button"
              aria-pressed={!topicFilter}
              onClick={() => setTopicFilter(null)}
              className="shrink-0 rounded-lg border px-2 py-0.5 text-[11px] font-bold transition-colors"
              style={{
                borderColor: !topicFilter ? 'var(--gw-accent)' : 'var(--gw-border)',
                backgroundColor: !topicFilter ? 'var(--gw-accent-soft)' : 'transparent',
                color: !topicFilter ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
              }}
            >
              全部
            </button>
            {availableTopics.map(([topic, count]) => {
              const active = topicFilter?.toLowerCase() === topic.toLowerCase();
              return (
                <button
                  key={topic}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTopicFilter(active ? null : topic)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition-colors"
                  style={{
                    borderColor: active ? 'var(--gw-accent)' : 'var(--gw-border)',
                    backgroundColor: active ? 'var(--gw-accent-soft)' : 'transparent',
                    color: active ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                  }}
                >
                  #{topic}
                  <span
                    className="rounded px-1 text-[10px] font-bold tabular-nums"
                    style={{
                      backgroundColor: active ? 'var(--gw-card)' : 'var(--gw-chip-bg)',
                      color: active ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                    }}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Status / Manual AI Batch Translate Banner */}
      {(statusNotice || hasUntranslatedRealtime) && (
        <div
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs"
          style={{
            backgroundColor: 'var(--gw-card)',
            borderColor: 'var(--gw-border)',
            color: 'var(--gw-ink-secondary)',
          }}
        >
          <span>{statusNotice || '当前包含实时英文搜索原仓卡片，按需手动触发 AI 翻译，绝不后台偷跑 Token'}</span>
          {hasUntranslatedRealtime && (
            <button
              type="button"
              onClick={() => void handleBatchTranslate()}
              disabled={translating}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold text-white disabled:opacity-60"
              style={{ backgroundColor: 'var(--gw-accent-solid)' }}
            >
              <Languages className="h-3.5 w-3.5" />
              {translating ? 'AI 翻译中…' : 'AI 批量翻中文'}
            </button>
          )}
        </div>
      )}

      {/* Error State */}
      {error && (
        <div
          className="mt-6 rounded-2xl border p-6 text-center"
          style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
        >
          <p className="text-sm font-medium" style={{ color: 'var(--gw-danger)' }}>
            {error}
          </p>
          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() =>
                activeSearchQuery
                  ? void runSearch(activeSearchQuery)
                  : void loadChannel(selectedChannel, { forceRefresh: true })
              }
              className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white"
              style={{ backgroundColor: 'var(--gw-accent-solid)' }}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新加载
            </button>
            {aiExploreMode && activeSearchQuery && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setAiExploreMode(false);
                    void runSearch(activeSearchQuery, false, 1);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold"
                  style={{
                    borderColor: 'var(--gw-border)',
                    backgroundColor: 'var(--gw-canvas)',
                    color: 'var(--gw-ink-primary)',
                  }}
                >
                  <Search className="h-3.5 w-3.5" />
                  改用普通 GitHub 搜索
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('profile')}
                  className="inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold"
                  style={{
                    borderColor: 'var(--gw-accent)',
                    backgroundColor: 'var(--gw-accent-soft)',
                    color: 'var(--gw-accent)',
                  }}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  去配置 AI 接口
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Loading Skeletons */}
      {loading && topBatch.length === 0 && (
        <div className="mt-4 grid grid-cols-2 items-start gap-3 sm:grid-cols-3 sm:gap-3.5 lg:grid-cols-4 xl:grid-cols-5">
          {Array.from({ length: 10 }).map((_, idx) => (
            <div
              key={idx}
              aria-hidden="true"
              className="animate-pulse overflow-hidden rounded-[14px] border"
              style={{
                backgroundColor: 'var(--gw-card)',
                borderColor: 'var(--gw-border)',
                boxShadow: 'var(--gw-shadow)',
              }}
            >
              <div
                className="w-full"
                style={{
                  aspectRatio: String(SKELETON_ASPECTS[idx % SKELETON_ASPECTS.length]),
                  backgroundColor: 'var(--gw-chip-bg)',
                }}
              />
              <div className="p-2.5 sm:p-3">
                <div className="space-y-1.5">
                  <div
                    className="h-3.5 w-11/12 rounded"
                    style={{ backgroundColor: 'var(--gw-chip-bg)' }}
                  />
                  <div
                    className="h-3.5 w-3/5 rounded"
                    style={{ backgroundColor: 'var(--gw-chip-bg)' }}
                  />
                </div>
                <div className="mt-1.5 flex gap-1">
                  <div
                    className="h-4 rounded-md"
                    style={{
                      width: idx % 2 === 0 ? 46 : 36,
                      backgroundColor: 'var(--gw-chip-bg)',
                    }}
                  />
                  <div
                    className="h-4 rounded-md"
                    style={{
                      width: idx % 3 === 0 ? 32 : 42,
                      backgroundColor: 'var(--gw-chip-bg)',
                    }}
                  />
                </div>
                <div className="mt-2.5 flex items-center gap-1.5">
                  <div
                    className="h-[18px] w-[18px] shrink-0 rounded-full"
                    style={{ backgroundColor: 'var(--gw-chip-bg)' }}
                  />
                  <div
                    className="h-3 min-w-0 flex-1 rounded"
                    style={{ backgroundColor: 'var(--gw-chip-bg)' }}
                  />
                  <div
                    className="h-7 w-7 shrink-0 rounded-full"
                    style={{ backgroundColor: 'var(--gw-chip-bg)' }}
                  />
                  <div
                    className="h-7 w-7 shrink-0 rounded-full"
                    style={{ backgroundColor: 'var(--gw-chip-bg)' }}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Empty State */}
      {!loading && !error && totalLoadedCount === 0 && (
        <div
          className="mt-6 rounded-2xl border p-8 text-center"
          style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
        >
          <p className="text-sm font-medium" style={{ color: 'var(--gw-ink-muted)' }}>
            暂无匹配的开源项目，换个频道或关键词试试吧
          </p>
        </div>
      )}

      {/* Filtered Empty State */}
      {!loading && !error && totalLoadedCount > 0 && visibleTotalCount === 0 && (
        <div
          className="mt-6 rounded-2xl border p-8 text-center"
          style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
        >
          <p className="text-sm font-medium" style={{ color: 'var(--gw-ink-secondary)' }}>
            当前筛选条件下暂无匹配项目（已加载 {totalLoadedCount} 个项目被筛选或隐藏）
          </p>
          <button
            type="button"
            onClick={() => {
              setVisualOnly(false);
              setLanguageFilter('all');
              setLicenseFilter('all');
              setTopicFilter(null);
              setHideRead(false);
              setSortMode('default');
            }}
            className="mt-3 inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white"
            style={{ backgroundColor: 'var(--gw-accent-solid)' }}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            重置筛选条件
          </button>
        </div>
      )}

      {/* Top Batch Masonry */}
      {visibleTopBatch.length > 0 && (
        <div className="mt-4">
          <MasonryGrid
            items={visibleTopBatch}
            starredIds={starredIds}
            compareIds={compareSet}
            imageProxyTemplate={settings.imageProxyTemplate}
            onOpen={openRepoDetail}
            onToggleStar={handleToggleStar}
            onToggleCompare={handleToggleCompare}
            onTopicClick={handleTopicClick}
          />
        </div>
      )}

      {/* 「上次看到这里」 divider + previous batch */}
      {visiblePreviousBatch.length > 0 && (
        <div className="mt-8">
          <div className="mb-5 flex items-center gap-3">
            <div className="h-px flex-1" style={{ backgroundColor: 'var(--gw-border)' }} />
            <span
              className="rounded-full border px-3.5 py-1 text-xs font-bold"
              style={{
                borderColor: 'var(--gw-border)',
                backgroundColor: 'var(--gw-card)',
                color: 'var(--gw-ink-muted)',
              }}
            >
              上次看到这里 · 以下为上一批次
            </span>
            <div className="h-px flex-1" style={{ backgroundColor: 'var(--gw-border)' }} />
          </div>
          <MasonryGrid
            items={visiblePreviousBatch}
            starredIds={starredIds}
            compareIds={compareSet}
            imageProxyTemplate={settings.imageProxyTemplate}
            onOpen={openRepoDetail}
            onToggleStar={handleToggleStar}
            onToggleCompare={handleToggleCompare}
            onTopicClick={handleTopicClick}
          />
        </div>
      )}

      {/* Curated Pool Exhausted -> Live GitHub Search Continuation */}
      {visibleRealtimeBatch.length > 0 && (
        <div className="mt-8">
          <div className="mb-5 flex flex-wrap items-center gap-3">
            <div className="h-px flex-1" style={{ backgroundColor: 'var(--gw-border)' }} />
            <div className="flex flex-wrap items-center justify-center gap-2">
              <span
                className="rounded-full border px-3.5 py-1 text-xs font-bold"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-card)',
                  color: 'var(--gw-ink-secondary)',
                }}
              >
                以下来自 GitHub 实时检索 · 持续无限探索
              </span>
              {visibleRealtimeBatch.some((r) => r.isRealtimeSearch && !r.aiEnriched) && (
                <button
                  type="button"
                  onClick={() => void handleBatchTranslate()}
                  disabled={translating}
                  className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-bold text-white disabled:opacity-60"
                  style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                >
                  <Languages className="h-3.5 w-3.5" />
                  {translating ? 'AI 翻译中…' : 'AI 批量翻中文'}
                </button>
              )}
            </div>
            <div className="h-px flex-1" style={{ backgroundColor: 'var(--gw-border)' }} />
          </div>
          <MasonryGrid
            items={visibleRealtimeBatch}
            starredIds={starredIds}
            compareIds={compareSet}
            imageProxyTemplate={settings.imageProxyTemplate}
            onOpen={openRepoDetail}
            onToggleStar={handleToggleStar}
            onToggleCompare={handleToggleCompare}
            onTopicClick={handleTopicClick}
          />
        </div>
      )}

      {/* Infinite Scroll Sentinel & Bottom Status Footer */}
      {!loading && totalLoadedCount > 0 && (
        <div ref={loadMoreSentinelRef} className="mt-8 flex flex-col items-center gap-3 py-4">
          {loadingMore && (
            <div
              className="inline-flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-semibold"
              style={{
                borderColor: 'var(--gw-border)',
                backgroundColor: 'var(--gw-card)',
                color: 'var(--gw-ink-secondary)',
              }}
            >
              <Loader2 className="h-3.5 w-3.5 animate-spin" style={{ color: 'var(--gw-accent)' }} />
              正在加载更多开源项目…
            </div>
          )}

          {!loadingMore && loadMoreError && (
            <div
              className="flex flex-wrap items-center justify-center gap-3 rounded-2xl border px-4 py-3 text-xs"
              style={{
                borderColor: 'var(--gw-border)',
                backgroundColor: 'var(--gw-card)',
                color: 'var(--gw-ink-secondary)',
              }}
            >
              <span style={{ color: 'var(--gw-danger)' }}>{loadMoreError}</span>
              <button
                type="button"
                onClick={() => void loadMore(false)}
                className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 font-bold text-white"
                style={{ backgroundColor: 'var(--gw-accent-solid)' }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                重试加载
              </button>
            </div>
          )}

          {!loadingMore && !loadMoreError && hasMore && (
            <button
              type="button"
              onClick={() => void loadMore(false)}
              className="inline-flex items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-bold transition-opacity hover:opacity-85"
              style={{
                borderColor: 'var(--gw-border)',
                backgroundColor: 'var(--gw-card)',
                color: 'var(--gw-ink-secondary)',
              }}
            >
              {autoScrollPaused
                ? `点击继续加载更多（已展示 ${totalLoadedCount} 个）`
                : `加载更多项目（已展示 ${totalLoadedCount} 个）`}
            </button>
          )}

          {!loadingMore && !loadMoreError && !hasMore && (
            <div className="flex flex-wrap items-center justify-center gap-2.5 text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
              <span>已展示全部 {totalLoadedCount} 个项目</span>
              {aiExpandQueries.length > 0 && (
                <button
                  type="button"
                  onClick={handleExpandAiResults}
                  className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 font-bold transition-opacity hover:opacity-85"
                  style={{
                    borderColor: 'var(--gw-accent)',
                    backgroundColor: 'var(--gw-accent-soft)',
                    color: 'var(--gw-accent)',
                  }}
                >
                  继续探索更多原仓结果
                </button>
              )}
              <button
                type="button"
                onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
                className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 font-semibold transition-opacity hover:opacity-85"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-card)',
                  color: 'var(--gw-ink-secondary)',
                }}
              >
                <ArrowUp className="h-3.5 w-3.5" />
                回到顶部
              </button>
            </div>
          )}
        </div>
      )}

      {/* Floating Back-to-Top Button (always reachable during infinite scroll) */}
      {showBackToTop && (
        <button
          type="button"
          onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          aria-label="回到顶部"
          title="回到顶部"
          className={`fixed right-4 z-30 inline-flex h-10 w-10 items-center justify-center rounded-full border transition-transform hover:scale-105 md:right-6 ${
            compareTrayVisible
              ? 'bottom-[calc(12rem+env(safe-area-inset-bottom))] md:bottom-24'
              : 'bottom-[calc(5.5rem+env(safe-area-inset-bottom))] md:bottom-6'
          }`}
          style={{
            backgroundColor: 'var(--gw-card)',
            borderColor: 'var(--gw-border)',
            color: 'var(--gw-ink-primary)',
            boxShadow: '0 10px 28px -8px rgba(0, 0, 0, 0.28), var(--gw-shadow)',
          }}
        >
          <ArrowUp className="h-4 w-4" />
        </button>
      )}
    </div>
  );
}
