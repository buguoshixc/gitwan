import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Marked } from 'marked';
import {
  BellOff,
  BookOpen,
  Check,
  CheckCheck,
  Download,
  ExternalLink,
  Loader2,
  Pin,
  Plus,
  Radar,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { ReleaseRadarItem, RepoItem } from '../types/gitwan';
import {
  BUILT_IN_STACKS,
  GUEST_RADAR_SEEDS,
  formatRelativeDate,
  getLocalDateKey,
} from '../lib/constants';
import { aiGenerateCustomChannel, aiSummarizeRelease } from '../lib/aiClient';
import { buildSubscriptionsOpml } from '../lib/exporters';
import { fetchBatchReleases } from '../lib/githubApi';
import { isSafeHttpUrl, sanitizeRichHtml } from '../lib/safeHtml';
import { fetchChannelItems } from '../lib/staticFeedApi';
import { useApp } from '../context/AppContext';
import { MasonryGrid } from '../components/MasonryGrid';

const REPO_ID_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const releaseMarked = new Marked({ gfm: true, breaks: true });

function normalizeRepoId(raw: string): string | null {
  let cleaned = raw.trim();
  if (!cleaned) return null;

  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      const host = parsed.hostname.toLowerCase();
      if (host !== 'github.com' && host !== 'www.github.com') return null;
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (segments.length < 2) return null;
      cleaned = `${segments[0]}/${segments[1].replace(/\.git$/i, '')}`;
    } catch {
      return null;
    }
  } else {
    cleaned = cleaned.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  }

  return REPO_ID_REGEX.test(cleaned) ? cleaned : null;
}

function createRadarStubRepo(repoId: string, desc = ''): RepoItem {
  const [owner = 'github', name = repoId] = repoId.split('/');
  return {
    id: repoId,
    owner,
    name,
    avatarUrl: '',
    defaultBranch: 'main',
    stars: 0,
    starsDelta24h: 0,
    language: null,
    topics: [],
    category: 'radar',
    zhTitle: repoId,
    painPoint: desc,
    highlights: [],
    desc,
    images: [],
    coverType: 'poster',
    aspectHint: 1.05,
    htmlUrl: `https://github.com/${repoId}`,
  };
}

function ReleaseBodyMarkdown({ body }: { body: string }) {
  const [expanded, setExpanded] = useState(false);

  const safeHtml = useMemo(() => {
    const rawHtml = releaseMarked.parse(body) as string;
    return sanitizeRichHtml(rawHtml);
  }, [body]);

  const isLong = body.length > 360 || body.split('\n').length > 6;

  return (
    <div className="mt-3">
      <div
        className={`gw-markdown gw-markdown-compact text-xs ${
          !expanded && isLong ? 'max-h-44 overflow-hidden' : ''
        }`}
        style={{ color: 'var(--gw-ink-secondary)' }}
        dangerouslySetInnerHTML={{ __html: safeHtml }}
      />
      {isLong && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-1.5 text-[11px] font-bold transition-opacity hover:opacity-80"
          style={{ color: 'var(--gw-accent)' }}
        >
          {expanded ? '收起更新日志' : '展开完整更新日志'}
        </button>
      )}
    </div>
  );
}

export function SubscribePage() {
  const {
    settings,
    githubToken,
    starredIds,
    toggleStar,
    compareRepoIds,
    toggleCompareRepo,
    customChannels,
    addCustomChannel,
    removeCustomChannel,
    toggleStackSubscription,
    pinnedRadarRepos,
    mutedRadarRepos,
    togglePinRadarRepo,
    toggleMuteRadarRepo,
    cachedReleases,
    setCachedReleases,
    isReleaseRead,
    markReleaseRead,
    markAllReleasesRead,
    repoCache,
    cacheRepos,
    openRepoDetail,
    jumpToTopicSearch,
    getAiRuntimeConfig,
    showToast,
  } = useApp();

  const [segment, setSegment] = useState<'stacks' | 'radar'>('stacks');

  // Track 1: Stack Discovery
  const [stackFeed, setStackFeed] = useState<RepoItem[]>([]);
  const [loadingStacks, setLoadingStacks] = useState(true);
  const [stackError, setStackError] = useState<string | null>(null);
  const [showChannelBuilder, setShowChannelBuilder] = useState(false);
  const [aiChannelPrompt, setAiChannelPrompt] = useState('');
  const [generatingChannel, setGeneratingChannel] = useState(false);
  const [manualName, setManualName] = useState('');
  const [manualQuery, setManualQuery] = useState('');
  const [manualLang, setManualLang] = useState('');
  const [confirmDeleteChannelId, setConfirmDeleteChannelId] = useState<string | null>(null);

  // Track 2: Release Radar
  const [loadingRadar, setLoadingRadar] = useState(false);
  const [includePrerelease, setIncludePrerelease] = useState(false);
  const [showMuted, setShowMuted] = useState(false);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [summarizingMap, setSummarizingMap] = useState<Record<string, boolean>>({});

  const mountedRef = useRef(true);
  const stackReqIdRef = useRef(0);
  const radarReqIdRef = useRef(0);
  const radarAbortRef = useRef<AbortController | null>(null);
  const loadingRadarLockRef = useRef(false);
  const radarAutoScannedRef = useRef(false);
  const cachedReleasesRef = useRef<ReleaseRadarItem[]>(cachedReleases);

  useEffect(() => {
    cachedReleasesRef.current = cachedReleases;
  }, [cachedReleases]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stackReqIdRef.current += 1;
      radarReqIdRef.current += 1;
      radarAbortRef.current?.abort();
      radarAbortRef.current = null;
    };
  }, []);

  const loadStackFeed = useCallback(async () => {
    const reqId = ++stackReqIdRef.current;

    if (settings.subscribedStacks.length === 0) {
      setStackFeed([]);
      setStackError(null);
      setLoadingStacks(false);
      return;
    }

    setLoadingStacks(true);
    setStackError(null);

    try {
      const seen = new Set<string>();
      const merged: RepoItem[] = [];
      const settled = await Promise.allSettled(
        settings.subscribedStacks.map((id) => fetchChannelItems(id, settings.customDataBaseUrl)),
      );
      if (stackReqIdRef.current !== reqId) return;

      let fulfilledCount = 0;
      for (const s of settled) {
        if (s.status !== 'fulfilled') continue;
        fulfilledCount += 1;
        for (const r of s.value.slice(0, 10)) {
          if (!r?.id) continue;
          const key = r.id.toLowerCase();
          if (!seen.has(key)) {
            seen.add(key);
            merged.push(r);
          }
        }
      }

      if (fulfilledCount === 0) {
        setStackFeed([]);
        setStackError('加载订阅技术栈失败，请检查网络连接或数据源设置');
        return;
      }

      merged.sort((a, b) => b.starsDelta24h * 20 + b.stars - (a.starsDelta24h * 20 + a.stars));
      cacheRepos(merged);
      setStackFeed(merged);
    } catch (err) {
      if (stackReqIdRef.current !== reqId) return;
      setStackFeed([]);
      setStackError(err instanceof Error ? err.message : '加载订阅技术栈失败');
    } finally {
      if (stackReqIdRef.current === reqId) {
        setLoadingStacks(false);
      }
    }
  }, [settings.subscribedStacks, settings.customDataBaseUrl, cacheRepos]);

  useEffect(() => {
    void loadStackFeed();
  }, [loadStackFeed]);

  const refreshRadar = useCallback(async (includePrereleaseOverride?: boolean) => {
    if (loadingRadarLockRef.current) return;
    loadingRadarLockRef.current = true;
    const reqId = ++radarReqIdRef.current;
    radarAbortRef.current?.abort();
    const controller = new AbortController();
    radarAbortRef.current = controller;
    setLoadingRadar(true);
    const includePrereleaseTarget = includePrereleaseOverride ?? includePrerelease;

    try {
      const mutedSet = new Set(mutedRadarRepos.map((m) => m.toLowerCase()));
      const poolMap = new Map<string, string>();
      for (const rawId of [...pinnedRadarRepos, ...Array.from(starredIds).slice(0, 60)]) {
        const lower = rawId.toLowerCase();
        if (mutedSet.has(lower) || poolMap.has(lower)) continue;
        poolMap.set(lower, rawId);
      }
      const pool = Array.from(poolMap.values());

      const targets = pool.length > 0 ? pool : GUEST_RADAR_SEEDS.filter((id) => !mutedSet.has(id.toLowerCase()));
      const fetched = await fetchBatchReleases(targets, {
        token: githubToken,
        includePrerelease: includePrereleaseTarget,
        signal: controller.signal,
      });
      if (radarReqIdRef.current !== reqId || !mountedRef.current) return;

      const prevSummaryByKey = new Map(
        cachedReleasesRef.current
          .filter((r) => r.aiSummary)
          .map((r) => [`${r.repoId.toLowerCase()}@${r.tagName}`, r.aiSummary]),
      );

      const seenReleaseKeys = new Set<string>();
      const enriched: ReleaseRadarItem[] = [];
      for (const r of fetched) {
        const dedupeKey = `${r.repoId.toLowerCase()}@${r.tagName}`;
        if (seenReleaseKeys.has(dedupeKey)) continue;
        seenReleaseKeys.add(dedupeKey);
        enriched.push({
          ...r,
          isPinned: pinnedRadarRepos.some((p) => p.toLowerCase() === r.repoId.toLowerCase()),
          isMuted: mutedSet.has(r.repoId.toLowerCase()),
          aiSummary: prevSummaryByKey.get(dedupeKey),
        });
      }

      setCachedReleases(enriched);
      showToast(
        githubToken
          ? `GraphQL 批量扫描完成，发现 ${enriched.length} 个版本发布`
          : `游客模式已扫描 ${enriched.length} 个示例/标星仓库发布（配置 PAT 可支持 60 仓 GraphQL 批量追踪）`,
        enriched.length > 0 ? 'success' : 'info',
      );
    } catch (err) {
      if (radarReqIdRef.current !== reqId || !mountedRef.current) return;
      if ((err as Error).name !== 'AbortError') {
        showToast(err instanceof Error ? err.message : 'Release 雷达刷新失败', 'error');
      }
    } finally {
      if (radarAbortRef.current === controller) {
        radarAbortRef.current = null;
      }
      if (radarReqIdRef.current === reqId) {
        loadingRadarLockRef.current = false;
        if (mountedRef.current) {
          setLoadingRadar(false);
        }
      }
    }
  }, [
    pinnedRadarRepos,
    mutedRadarRepos,
    starredIds,
    githubToken,
    includePrerelease,
    setCachedReleases,
    showToast,
  ]);

  // Auto-scan at most once per mount when entering Release Radar with an empty cache
  useEffect(() => {
    if (segment === 'radar' && !radarAutoScannedRef.current && cachedReleases.length === 0 && !loadingRadar) {
      radarAutoScannedRef.current = true;
      void refreshRadar();
    }
  }, [segment, cachedReleases.length, loadingRadar, refreshRadar]);

  const handleAiGenerateChannel = async () => {
    if (!aiChannelPrompt.trim() || generatingChannel) return;
    setGeneratingChannel(true);
    try {
      const cfg = getAiRuntimeConfig();
      const rule = await aiGenerateCustomChannel(cfg, aiChannelPrompt.trim());
      if (!mountedRef.current) return;
      addCustomChannel(rule);
      setAiChannelPrompt('');
      setShowChannelBuilder(false);
    } catch (err) {
      if (!mountedRef.current) return;
      showToast(err instanceof Error ? err.message : 'AI 生成频道规则失败', 'error');
    } finally {
      if (mountedRef.current) {
        setGeneratingChannel(false);
      }
    }
  };

  const handleManualCreateChannel = (e: React.FormEvent) => {
    e.preventDefault();
    const name = manualName.trim();
    const query = manualQuery.trim();
    const lang = manualLang.trim() || undefined;
    if (!name || !query) {
      showToast('请填写频道名称和 GitHub 检索词', 'error');
      return;
    }
    const isDuplicate = customChannels.some(
      (c) =>
        c.name.toLowerCase() === name.toLowerCase() ||
        (c.query.toLowerCase() === query.toLowerCase() && (c.lang ?? '').toLowerCase() === (lang ?? '').toLowerCase()),
    );
    if (isDuplicate) {
      showToast('已存在同名或相同规则的自定义频道', 'info');
      return;
    }
    addCustomChannel({
      name,
      query,
      lang,
      days: 30,
      minStars: 50,
      popularityWeight: 0.5,
      boostWords: [],
    });
    setManualName('');
    setManualQuery('');
    setManualLang('');
    setShowChannelBuilder(false);
  };

  const handleSummarizeRelease = async (rel: ReleaseRadarItem) => {
    const key = `${rel.repoId.toLowerCase()}@${rel.tagName}`;
    if (summarizingMap[key]) return;
    setSummarizingMap((p) => ({ ...p, [key]: true }));
    try {
      const cfg = getAiRuntimeConfig();
      const summary = await aiSummarizeRelease(cfg, {
        repoId: rel.repoId,
        tagName: rel.tagName,
        changelog: rel.body || rel.releaseName,
      });
      if (!mountedRef.current) return;
      const latest = cachedReleasesRef.current;
      const targetExists = latest.some(
        (item) => item.repoId.toLowerCase() === rel.repoId.toLowerCase() && item.tagName === rel.tagName,
      );
      if (targetExists) {
        setCachedReleases(
          latest.map((item) =>
            item.repoId.toLowerCase() === rel.repoId.toLowerCase() && item.tagName === rel.tagName
              ? { ...item, aiSummary: summary }
              : item,
          ),
        );
      }
    } catch (err) {
      if (!mountedRef.current) return;
      showToast(err instanceof Error ? err.message : 'AI 提炼升级亮点失败', 'error');
    } finally {
      if (mountedRef.current) {
        setSummarizingMap((p) => ({ ...p, [key]: false }));
      }
    }
  };

  const unmutedReleases = useMemo(() => {
    const mutedSet = new Set(mutedRadarRepos.map((m) => m.toLowerCase()));
    return cachedReleases.filter((r) => !mutedSet.has(r.repoId.toLowerCase()));
  }, [cachedReleases, mutedRadarRepos]);

  const unreadCount = useMemo(
    () => unmutedReleases.filter((r) => !isReleaseRead(r.repoId, r.tagName)).length,
    [unmutedReleases, isReleaseRead],
  );

  const visibleReleases = useMemo(() => {
    const mutedSet = new Set(mutedRadarRepos.map((m) => m.toLowerCase()));
    const pinnedLower = new Set(pinnedRadarRepos.map((p) => p.toLowerCase()));
    return cachedReleases
      .filter((r) => {
        if (!includePrerelease && r.isPrerelease) return false;
        if (!showMuted && mutedSet.has(r.repoId.toLowerCase())) return false;
        if (unreadOnly && isReleaseRead(r.repoId, r.tagName)) return false;
        return true;
      })
      .sort((a, b) => {
        const aPinned = pinnedLower.has(a.repoId.toLowerCase()) ? 1 : 0;
        const bPinned = pinnedLower.has(b.repoId.toLowerCase()) ? 1 : 0;
        if (aPinned !== bPinned) return bPinned - aPinned;
        return (b.publishedAt || '').localeCompare(a.publishedAt || '');
      });
  }, [
    cachedReleases,
    mutedRadarRepos,
    showMuted,
    unreadOnly,
    isReleaseRead,
    includePrerelease,
    pinnedRadarRepos,
  ]);

  const zeroReleasePinned = useMemo(() => {
    const withVisibleRelease = new Set(
      cachedReleases
        .filter((r) => !r.isDraft && (includePrerelease || !r.isPrerelease))
        .map((r) => r.repoId.toLowerCase()),
    );
    return pinnedRadarRepos.filter((id) => !withVisibleRelease.has(id.toLowerCase()));
  }, [pinnedRadarRepos, cachedReleases, includePrerelease]);

  const openReleaseRepoDetail = useCallback(
    (rel: ReleaseRadarItem) => {
      markReleaseRead(rel.repoId, rel.tagName);
      const cached = repoCache[rel.repoId.toLowerCase()];
      if (cached) {
        openRepoDetail(cached);
        return;
      }
      openRepoDetail(createRadarStubRepo(rel.repoId, rel.releaseName));
    },
    [markReleaseRead, repoCache, openRepoDetail],
  );

  const openPinnedRepoDetail = useCallback(
    (repoId: string) => {
      const cached = repoCache[repoId.toLowerCase()];
      if (cached) {
        openRepoDetail(cached);
        return;
      }
      openRepoDetail(createRadarStubRepo(repoId));
    },
    [repoCache, openRepoDetail],
  );

  const handleExportOpml = () => {
    const repoIds = [...pinnedRadarRepos, ...Array.from(starredIds)];
    const uniqueCount = new Set(repoIds.map((id) => id.toLowerCase())).size;
    if (uniqueCount === 0) {
      showToast('暂无可导出的置顶或标星仓库，请先置顶监控或标星仓库', 'info');
      return;
    }
    const opml = buildSubscriptionsOpml(repoIds, {
      repoCache,
      title: 'GitWan Release 雷达订阅源',
    });
    const blob = new Blob([opml], { type: 'text/x-opml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gitwan-releases-${getLocalDateKey()}.opml`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已导出 OPML 订阅源（${uniqueCount} 个仓库 Releases Atom）`, 'success');
  };

  const compareSet = useMemo(
    () => new Set(compareRepoIds.map((id) => id.toLowerCase())),
    [compareRepoIds],
  );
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
      {/* Segment Switch */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="订阅视图切换"
          className="inline-flex rounded-xl border p-1"
          style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={segment === 'stacks'}
            onClick={() => setSegment('stacks')}
            className="rounded-lg px-4 py-1.5 text-xs font-bold transition-colors"
            style={{
              backgroundColor: segment === 'stacks' ? 'var(--gw-accent-solid)' : 'transparent',
              color: segment === 'stacks' ? '#fff' : 'var(--gw-ink-secondary)',
            }}
          >
            技术栈订阅 ({settings.subscribedStacks.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={segment === 'radar'}
            onClick={() => setSegment('radar')}
            className="inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-xs font-bold transition-colors"
            style={{
              backgroundColor: segment === 'radar' ? 'var(--gw-accent-solid)' : 'transparent',
              color: segment === 'radar' ? '#fff' : 'var(--gw-ink-secondary)',
            }}
          >
            <Radar className="h-3.5 w-3.5" />
            Release 雷达
            {unreadCount > 0 && (
              <span
                className="rounded-full px-1.5 py-0.5 text-[10px] font-extrabold leading-none"
                style={{
                  backgroundColor: segment === 'radar' ? 'rgba(255,255,255,0.22)' : 'var(--gw-accent-soft)',
                  color: segment === 'radar' ? '#fff' : 'var(--gw-accent)',
                }}
              >
                {unreadCount}
              </span>
            )}
          </button>
        </div>

        {segment === 'stacks' ? (
          <button
            type="button"
            onClick={() => setShowChannelBuilder((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white"
            style={{ backgroundColor: 'var(--gw-accent-solid)' }}
          >
            <Plus className="h-3.5 w-3.5" />
            新建自定义 / AI 频道
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void refreshRadar()}
            disabled={loadingRadar}
            className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white disabled:opacity-60"
            style={{ backgroundColor: 'var(--gw-accent-solid)' }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingRadar ? 'animate-spin' : ''}`} />
            {loadingRadar ? '正在扫描新版本…' : '立即扫描新版本'}
          </button>
        )}
      </div>

      {segment === 'stacks' ? (
        <div className="mt-4 space-y-5">
          {/* Custom / AI Channel Builder */}
          {showChannelBuilder && (
            <div
              className="grid gap-4 rounded-2xl border p-4 sm:grid-cols-2 sm:p-5"
              style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
            >
              <div>
                <div className="flex items-center gap-1.5 text-sm font-bold" style={{ color: 'var(--gw-accent)' }}>
                  <Sparkles className="h-4 w-4" /> AI 一键生成频道规则
                </div>
                <p className="mt-1 text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
                  用自然语言描述你想追踪的细分赛道，AI 自动生成永久本地生效的 GitHub 检索频道。
                </p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAiGenerateChannel();
                  }}
                  className="mt-3 flex gap-2"
                >
                  <input
                    value={aiChannelPrompt}
                    onChange={(e) => setAiChannelPrompt(e.target.value)}
                    placeholder="例：Rust 写的轻量级终端工具或数据库"
                    className="min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs outline-none"
                    style={{
                      borderColor: 'var(--gw-border)',
                      backgroundColor: 'var(--gw-canvas)',
                      color: 'var(--gw-ink-primary)',
                    }}
                  />
                  <button
                    type="submit"
                    disabled={generatingChannel}
                    className="shrink-0 rounded-xl px-3.5 py-2 text-xs font-bold text-white disabled:opacity-60"
                    style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                  >
                    {generatingChannel ? '生成中…' : 'AI 生成'}
                  </button>
                </form>
              </div>

              <form
                onSubmit={handleManualCreateChannel}
                className="space-y-2 border-t pt-3 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-4"
                style={{ borderColor: 'var(--gw-border)' }}
              >
                <div className="text-sm font-bold">手动创建频道</div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    placeholder="频道名（如：MCP 工具）"
                    className="w-full min-w-0 rounded-xl border px-3 py-2 text-xs outline-none"
                    style={{
                      borderColor: 'var(--gw-border)',
                      backgroundColor: 'var(--gw-canvas)',
                      color: 'var(--gw-ink-primary)',
                    }}
                  />
                  <input
                    value={manualLang}
                    onChange={(e) => setManualLang(e.target.value)}
                    placeholder="限定语言（可选，如 Rust）"
                    className="w-full min-w-0 rounded-xl border px-3 py-2 text-xs outline-none"
                    style={{
                      borderColor: 'var(--gw-border)',
                      backgroundColor: 'var(--gw-canvas)',
                      color: 'var(--gw-ink-primary)',
                    }}
                  />
                </div>
                <div className="flex gap-2">
                  <input
                    value={manualQuery}
                    onChange={(e) => setManualQuery(e.target.value)}
                    placeholder="GitHub 检索词（如 topic:mcp）"
                    className="min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs outline-none"
                    style={{
                      borderColor: 'var(--gw-border)',
                      backgroundColor: 'var(--gw-canvas)',
                      color: 'var(--gw-ink-primary)',
                    }}
                  />
                  <button
                    type="submit"
                    className="shrink-0 rounded-xl border px-3.5 py-2 text-xs font-bold"
                    style={{ borderColor: 'var(--gw-accent)', color: 'var(--gw-accent)' }}
                  >
                    保存
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* 8 Built-in Stacks subscription selector */}
          <div
            className="rounded-2xl border p-4"
            style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
          >
            <div className="mb-3 text-xs font-bold" style={{ color: 'var(--gw-ink-muted)' }}>
              点击开关订阅内置 8 大高活跃技术栈（自动聚合下方动态流）：
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {BUILT_IN_STACKS.map((stack) => {
                const active = settings.subscribedStacks.includes(stack.id);
                return (
                  <button
                    key={stack.id}
                    type="button"
                    onClick={() => toggleStackSubscription(stack.id)}
                    aria-pressed={active}
                    className="flex items-start justify-between gap-2 rounded-xl border p-3 text-left transition-all"
                    style={{
                      borderColor: active ? 'var(--gw-accent)' : 'var(--gw-border)',
                      backgroundColor: active ? 'var(--gw-accent-soft)' : 'var(--gw-canvas)',
                      boxShadow: active ? 'inset 0 0 0 1px var(--gw-accent)' : undefined,
                    }}
                  >
                    <div className="min-w-0">
                      <div
                        className="text-xs font-bold"
                        style={{ color: active ? 'var(--gw-accent)' : 'var(--gw-ink-primary)' }}
                      >
                        {stack.emoji} {stack.name}
                      </div>
                      <div
                        className="mt-0.5 line-clamp-1 text-[11px]"
                        style={{ color: active ? 'var(--gw-ink-secondary)' : 'var(--gw-ink-muted)' }}
                      >
                        {stack.description}
                      </div>
                    </div>
                    <span
                      aria-hidden="true"
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors"
                      style={{
                        borderColor: active ? 'var(--gw-accent)' : 'var(--gw-border)',
                        backgroundColor: active ? 'var(--gw-accent-solid)' : 'transparent',
                        color: active ? '#fff' : 'transparent',
                      }}
                    >
                      <Check className="h-3 w-3" strokeWidth={3} />
                    </span>
                  </button>
                );
              })}
            </div>

            {customChannels.length > 0 && (
              <div className="mt-4 border-t pt-3" style={{ borderColor: 'var(--gw-border)' }}>
                <div className="mb-2 text-xs font-bold" style={{ color: 'var(--gw-ink-muted)' }}>
                  我的自定义频道（在「发现」顶栏也可一键切换）
                </div>
                <div className="flex flex-wrap gap-2">
                  {customChannels.map((c) => {
                    const confirming = confirmDeleteChannelId === c.id;
                    return (
                      <span
                        key={c.id}
                        className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold"
                        style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
                      >
                        📌 {c.name}
                        <span className="font-mono text-[10px]" style={{ color: 'var(--gw-ink-muted)' }}>
                          ({c.query})
                        </span>
                        {confirming ? (
                          <span className="ml-1 inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                removeCustomChannel(c.id);
                                setConfirmDeleteChannelId(null);
                                showToast(`已删除频道「${c.name}」`, 'info');
                              }}
                              className="rounded px-1.5 py-0.5 text-[10px] font-bold text-white"
                              style={{ backgroundColor: 'var(--gw-danger)' }}
                            >
                              确认删
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteChannelId(null)}
                              className="text-[10px]"
                              style={{ color: 'var(--gw-ink-muted)' }}
                            >
                              取消
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteChannelId(c.id)}
                            className="ml-1 opacity-60 hover:opacity-100"
                            title="删除频道"
                            aria-label={`删除频道 ${c.name}`}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        )}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Merged Stack Feed */}
          {loadingStacks ? (
            <div className="py-10 text-center text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
              正在聚合已订阅技术栈热门仓库…
            </div>
          ) : stackError ? (
            <div
              className="rounded-2xl border p-6 text-center"
              style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
            >
              <p className="text-sm font-medium" style={{ color: 'var(--gw-danger)' }}>
                {stackError}
              </p>
              <button
                type="button"
                onClick={() => void loadStackFeed()}
                className="mt-3 inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white"
                style={{ backgroundColor: 'var(--gw-accent-solid)' }}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                重试加载
              </button>
            </div>
          ) : stackFeed.length > 0 ? (
            <section className="space-y-3" aria-label="订阅技术栈聚合热门项目">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3
                  className="flex items-center gap-1.5 text-sm font-extrabold"
                  style={{ color: 'var(--gw-ink-primary)' }}
                >
                  <BookOpen className="h-4 w-4" style={{ color: 'var(--gw-accent)' }} />
                  技术栈聚合热门项目
                  <span
                    className="rounded-lg px-2 py-0.5 text-[11px] font-bold"
                    style={{ backgroundColor: 'var(--gw-accent-soft)', color: 'var(--gw-accent)' }}
                  >
                    共 {stackFeed.length} 个
                  </span>
                </h3>
              </div>
              <MasonryGrid
                items={stackFeed}
                starredIds={starredIds}
                compareIds={compareSet}
                imageProxyTemplate={settings.imageProxyTemplate}
                onOpen={openRepoDetail}
                onToggleStar={handleToggleStar}
                onToggleCompare={handleToggleCompare}
                onTopicClick={jumpToTopicSearch}
              />
            </section>
          ) : (
            <div
              className="rounded-2xl border p-8 text-center text-sm"
              style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)', color: 'var(--gw-ink-muted)' }}
            >
              {settings.subscribedStacks.length === 0
                ? '请至少勾选 1 个技术栈来聚合你的专属开源动态流。'
                : '当前已订阅技术栈暂无可展示的仓库，请稍后刷新。'}
            </div>
          )}
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {/* Radar Controls */}
          <div
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4"
            style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
          >
            <form
              className="flex min-w-[240px] flex-1 gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const normalized = normalizeRepoId(pinInput);
                if (!normalized) {
                  showToast('请输入有效的 owner/repo 格式或 GitHub 仓库链接，如 oven-sh/bun', 'error');
                  return;
                }
                const alreadyPinned = pinnedRadarRepos.some(
                  (p) => p.toLowerCase() === normalized.toLowerCase(),
                );
                if (alreadyPinned) {
                  showToast(`${normalized} 已在置顶监控列表中`, 'info');
                  setPinInput('');
                  return;
                }
                togglePinRadarRepo(normalized);
                setPinInput('');
                showToast(`已置顶监控 ${normalized}，点击「立即扫描新版本」生效`, 'success');
              }}
            >
              <input
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="置顶核心监控仓库（如 oven-sh/bun 或粘贴 GitHub 链接）"
                className="min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs outline-none"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-canvas)',
                  color: 'var(--gw-ink-primary)',
                }}
              />
              <button
                type="submit"
                className="inline-flex shrink-0 items-center gap-1 rounded-xl border px-3 py-2 text-xs font-bold"
                style={{ borderColor: 'var(--gw-accent)', color: 'var(--gw-accent)' }}
              >
                <Pin className="h-3.5 w-3.5" />
                置顶追踪
              </button>
            </form>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={unreadOnly}
                  onChange={(e) => setUnreadOnly(e.target.checked)}
                />
                仅看未读 ({unreadCount})
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={includePrerelease}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setIncludePrerelease(next);
                    if (next) {
                      void refreshRadar(true);
                    }
                  }}
                />
                包含预发布 (Prerelease)
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={showMuted}
                  onChange={(e) => setShowMuted(e.target.checked)}
                />
                显示已静默 ({mutedRadarRepos.length})
              </label>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => markAllReleasesRead(unmutedReleases)}
                  className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-opacity hover:opacity-85"
                  style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-accent)' }}
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  全部已读
                </button>
              )}
            </div>
          </div>

          {/* Site feeds & OPML export quick links */}
          <div
            className="flex flex-wrap items-center gap-2 rounded-2xl border px-4 py-2.5 text-[11px]"
            style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
          >
            <span className="font-semibold" style={{ color: 'var(--gw-ink-muted)' }}>
              站点订阅源：
            </span>
            <a
              href="./feed.xml"
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg border px-2 py-0.5 font-mono font-semibold hover:opacity-80"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-accent)' }}
            >
              feed.xml (RSS)
            </a>
            <a
              href="./feed.json"
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg border px-2 py-0.5 font-mono font-semibold hover:opacity-80"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-accent)' }}
            >
              feed.json (JSON Feed)
            </a>
            <a
              href="./feeds.opml"
              target="_blank"
              rel="noopener noreferrer"
              className="rounded-lg border px-2 py-0.5 font-mono font-semibold hover:opacity-80"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-accent)' }}
            >
              feeds.opml (OPML)
            </a>
            <button
              type="button"
              onClick={handleExportOpml}
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition-opacity hover:opacity-85"
              style={{
                borderColor: 'var(--gw-accent)',
                backgroundColor: 'var(--gw-accent-soft)',
                color: 'var(--gw-accent)',
              }}
            >
              <Download className="h-3.5 w-3.5" />
              导出 OPML 订阅源
            </button>
          </div>

          {pinnedRadarRepos.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span style={{ color: 'var(--gw-ink-muted)' }}>置顶监控：</span>
              {pinnedRadarRepos.map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => togglePinRadarRepo(id)}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 font-mono text-[11px] font-semibold"
                  style={{ backgroundColor: 'var(--gw-accent-soft)', color: 'var(--gw-accent)' }}
                  title="点击取消置顶"
                >
                  📌 {id} ×
                </button>
              ))}
            </div>
          )}

          {/* Muted repos recovery bar (always accessible via showMuted even after rescans) */}
          {showMuted && mutedRadarRepos.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span style={{ color: 'var(--gw-ink-muted)' }}>已静默仓库（点击恢复）：</span>
              {mutedRadarRepos.map((id) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    toggleMuteRadarRepo(id);
                    showToast(`已取消静默 ${id}，重新扫描后将恢复展示`, 'info');
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-mono text-[11px] font-semibold"
                  style={{
                    borderColor: 'var(--gw-border)',
                    backgroundColor: 'var(--gw-chip-bg)',
                    color: 'var(--gw-ink-secondary)',
                  }}
                  title="点击取消静默"
                >
                  <BellOff className="h-3 w-3" />
                  {id} ×
                </button>
              ))}
            </div>
          )}

          {/* Release Timeline */}
          {loadingRadar && visibleReleases.length === 0 && zeroReleasePinned.length === 0 ? (
            <div
              className="flex items-center justify-center gap-2 rounded-2xl border py-12 text-xs font-semibold"
              style={{
                backgroundColor: 'var(--gw-card)',
                borderColor: 'var(--gw-border)',
                color: 'var(--gw-ink-muted)',
              }}
            >
              <Loader2 className="h-4 w-4 animate-spin" style={{ color: 'var(--gw-accent)' }} />
              正在扫描关注与标星仓库的最新 Release…
            </div>
          ) : visibleReleases.length === 0 && zeroReleasePinned.length === 0 ? (
            <div
              className="rounded-2xl border p-8 text-center text-sm"
              style={{
                backgroundColor: 'var(--gw-card)',
                borderColor: 'var(--gw-border)',
                color: 'var(--gw-ink-muted)',
              }}
            >
              {cachedReleases.length > 0
                ? unreadOnly
                  ? '太棒了，当前没有未读的 Release 更新！取消勾选「仅看未读」可查看历史版本。'
                  : '当前列表中的仓库已全部静默，勾选「显示已静默」可查看并恢复。'
                : '暂未发现新版本发布，可置顶监控仓库或点击右上角「立即扫描新版本」。'}
            </div>
          ) : (
            <div className="space-y-3">
              {zeroReleasePinned.map((repoId) => (
                <article
                  key={`pinned-zero-${repoId.toLowerCase()}`}
                  className="rounded-2xl border p-4 sm:p-5"
                  style={{
                    backgroundColor: 'var(--gw-card)',
                    borderColor: 'var(--gw-border)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Pin className="h-3.5 w-3.5" style={{ color: 'var(--gw-accent)' }} />
                      <button
                        type="button"
                        onClick={() => openPinnedRepoDetail(repoId)}
                        className="font-mono text-sm font-extrabold hover:underline"
                      >
                        {repoId}
                      </button>
                      <span
                        className="rounded-lg px-2 py-0.5 text-[11px] font-bold"
                        style={{
                          backgroundColor: 'var(--gw-accent-soft)',
                          color: 'var(--gw-accent)',
                        }}
                      >
                        已置顶监控 · 暂无正式 Release
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openPinnedRepoDetail(repoId)}
                        className="inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold"
                        style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                      >
                        <BookOpen className="h-3.5 w-3.5" />
                        详情
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          togglePinRadarRepo(repoId);
                          showToast(`已取消置顶 ${repoId}`, 'info');
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-bold"
                        style={{ borderColor: 'var(--gw-accent)', color: 'var(--gw-accent)' }}
                      >
                        <Pin className="h-3.5 w-3.5" />
                        取消置顶
                      </button>
                    </div>
                  </div>
                  <p className="mt-1.5 text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
                    该仓库仍处于置顶监控列表，发布正式 Release 后将自动出现在这里。
                  </p>
                </article>
              ))}
              {visibleReleases.map((rel) => {
                const key = `${rel.repoId.toLowerCase()}@${rel.tagName}`;
                const summarizing = Boolean(summarizingMap[key]);
                const isMuted = mutedRadarRepos.includes(rel.repoId.toLowerCase());
                const isPinned = pinnedRadarRepos.some((p) => p.toLowerCase() === rel.repoId.toLowerCase());
                const isUnread = !isReleaseRead(rel.repoId, rel.tagName);
                const safeReleaseUrl = isSafeHttpUrl(rel.htmlUrl)
                  ? rel.htmlUrl
                  : `https://github.com/${rel.repoId}/releases`;

                return (
                  <article
                    key={key}
                    className="rounded-2xl border p-4 sm:p-5"
                    style={{
                      backgroundColor: 'var(--gw-card)',
                      borderColor: isUnread ? 'var(--gw-accent)' : 'var(--gw-border)',
                    }}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          {isUnread && (
                            <span
                              className="inline-block h-2 w-2 shrink-0 rounded-full"
                              style={{ backgroundColor: 'var(--gw-accent)' }}
                              title="未读新版本"
                            />
                          )}
                          <button
                            type="button"
                            onClick={() => openReleaseRepoDetail(rel)}
                            className="font-mono text-sm font-extrabold hover:underline"
                          >
                            {rel.repoId}
                          </button>
                          <span
                            className="rounded-lg px-2 py-0.5 font-mono text-xs font-bold"
                            style={{ backgroundColor: 'var(--gw-accent-soft)', color: 'var(--gw-accent)' }}
                          >
                            {rel.tagName}
                          </span>
                          {rel.isPrerelease && (
                            <span
                              className="rounded-md px-1.5 py-0.5 text-[10px] font-bold"
                              style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-warning)' }}
                            >
                              Pre-release
                            </span>
                          )}
                        </div>
                        <div className="mt-1 text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
                          {rel.releaseName} · 发布于 {formatRelativeDate(rel.publishedAt)}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {isUnread && (
                          <button
                            type="button"
                            onClick={() => markReleaseRead(rel.repoId, rel.tagName)}
                            className="inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-bold"
                            style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-success)' }}
                            title="标记此版本为已读"
                          >
                            <Check className="h-3.5 w-3.5" />
                            已读
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openReleaseRepoDetail(rel)}
                          className="inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-[11px] font-semibold"
                          style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                          title="在 GitWan 打开项目详情与 README"
                        >
                          <BookOpen className="h-3.5 w-3.5" />
                          详情
                        </button>
                        <button
                          type="button"
                          onClick={() => togglePinRadarRepo(rel.repoId)}
                          className="rounded-lg border p-1.5"
                          style={{
                            borderColor: isPinned ? 'var(--gw-accent)' : 'var(--gw-border)',
                            color: isPinned ? 'var(--gw-accent)' : 'var(--gw-ink-muted)',
                          }}
                          title={isPinned ? '取消置顶' : '置顶监控'}
                          aria-label={isPinned ? `取消置顶 ${rel.repoId}` : `置顶监控 ${rel.repoId}`}
                        >
                          <Pin className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleMuteRadarRepo(rel.repoId)}
                          className="rounded-lg border p-1.5"
                          style={{
                            borderColor: isMuted ? 'var(--gw-danger)' : 'var(--gw-border)',
                            color: isMuted ? 'var(--gw-danger)' : 'var(--gw-ink-muted)',
                          }}
                          title={isMuted ? '取消静默' : '静默该仓库'}
                          aria-label={isMuted ? `取消静默 ${rel.repoId}` : `静默 ${rel.repoId}`}
                        >
                          <BellOff className="h-3.5 w-3.5" />
                        </button>
                        <a
                          href={safeReleaseUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={() => markReleaseRead(rel.repoId, rel.tagName)}
                          className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold"
                          style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Release
                        </a>
                      </div>
                    </div>

                    {/* AI Release Summary */}
                    {rel.aiSummary ? (
                      <div
                        className="mt-3 grid gap-2.5 rounded-xl border p-3.5 text-xs sm:grid-cols-3"
                        style={{ backgroundColor: 'var(--gw-canvas)', borderColor: 'var(--gw-accent)' }}
                      >
                        <div>
                          <div className="mb-1 font-bold" style={{ color: 'var(--gw-success)' }}>
                            ✨ 新增特性
                          </div>
                          <ul className="space-y-1">
                            {(rel.aiSummary.newFeatures.length > 0 ? rel.aiSummary.newFeatures : ['常规优化']).map(
                              (f, idx) => (
                                <li key={idx}>• {f}</li>
                              ),
                            )}
                          </ul>
                        </div>
                        <div>
                          <div className="mb-1 font-bold" style={{ color: 'var(--gw-danger)' }}>
                            ⚠️ 破坏性变更
                          </div>
                          <ul className="space-y-1">
                            {(rel.aiSummary.breakingChanges.length > 0
                              ? rel.aiSummary.breakingChanges
                              : ['未发现明显破坏性变更']
                            ).map((b, idx) => (
                              <li key={idx}>• {b}</li>
                            ))}
                          </ul>
                        </div>
                        <div>
                          <div className="mb-1 font-bold" style={{ color: 'var(--gw-accent)' }}>
                            💡 升级建议
                          </div>
                          <p className="leading-relaxed">{rel.aiSummary.upgradeAdvice}</p>
                        </div>
                      </div>
                    ) : (
                      <>
                        {rel.body && <ReleaseBodyMarkdown body={rel.body} />}
                        <div className="mt-3">
                          <button
                            type="button"
                            onClick={() => void handleSummarizeRelease(rel)}
                            disabled={summarizing}
                            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold disabled:opacity-60"
                            style={{
                              borderColor: 'var(--gw-accent)',
                              backgroundColor: 'var(--gw-accent-soft)',
                              color: 'var(--gw-accent)',
                            }}
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                            {summarizing ? 'AI 提炼升级亮点中…' : 'AI 提炼升级亮点'}
                          </button>
                        </div>
                      </>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
