import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  BookOpen,
  Compass,
  Download,
  ExternalLink,
  Folder,
  GitCompareArrows,
  Hash,
  Keyboard,
  Moon,
  Newspaper,
  Radar,
  Rss,
  Search,
  Sparkles,
  Star,
  StickyNote,
  Tag,
  User,
  X,
} from 'lucide-react';
import type { RepoItem, ThemeKind } from '../types/gitwan';
import { BUILT_IN_STACKS, formatCompactNumber } from '../lib/constants';
import { exportLocalBackup } from '../lib/backup';
import { fetchRepoDetail, parseGitHubRepoInput } from '../lib/githubApi';
import { useFocusTrap } from '../lib/useFocusTrap';
import { useApp } from '../context/AppContext';

interface PaletteCommand {
  id: string;
  group: '操作' | '直达' | '频道' | '仓库' | '收藏夹' | '笔记' | '标签' | '离线';
  title: string;
  subtitle?: string;
  keywords: string;
  badge?: string;
  icon: typeof Compass;
  run: () => void;
}

const THEME_CYCLE: ThemeKind[] = ['dark', 'light', 'sepia'];

function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || nav.platform || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

function getShortcutLabel(): string {
  return isApplePlatform() ? '⌘K' : 'Ctrl K';
}

function extractReadmeTitle(markdown?: string): string {
  if (!markdown) return '';
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const heading = line.match(/^#{1,3}\s+(.+)$/);
    if (heading) {
      return heading[1].replace(/[*_`~[\]()]/g, '').trim().slice(0, 80);
    }
    if (line.startsWith('<!--') || line.startsWith('<')) continue;
    return line.replace(/[#*_`>]/g, '').trim().slice(0, 80);
  }
  return '';
}

function fuzzyScore(query: string, target: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const hay = target.toLowerCase();
  if (hay === q) return 100;
  if (hay.startsWith(q)) return 80;
  const idx = hay.indexOf(q);
  if (idx >= 0) return 60 - Math.min(idx, 30);

  // Ordered subsequence match
  let qi = 0;
  let gapPenalty = 0;
  for (let i = 0; i < hay.length && qi < q.length; i++) {
    if (hay[i] === q[qi]) {
      qi += 1;
    } else if (qi > 0) {
      gapPenalty += 1;
    }
  }
  if (qi === q.length) {
    return Math.max(5, 35 - Math.floor(gapPenalty / 2));
  }
  return 0;
}

export function CommandPalette({
  open,
  onClose,
  onOpenShortcuts,
}: {
  open: boolean;
  onClose: () => void;
  onOpenShortcuts: () => void;
}) {
  const {
    settings,
    setTheme,
    setActiveTab,
    setDailyDate,
    repoCache,
    starredIds,
    githubToken,
    cacheRepos,
    readLaterIds,
    isReadLater,
    collections,
    notes,
    repoTags,
    customChannels,
    pinnedRadarRepos,
    mutedRadarRepos,
    hiddenRepoList,
    compareRepoIds,
    openCompareModal,
    openReadmeReader,
    offlineReadmes,
    followedLogins,
    interestEvidences,
    openRepoDetail,
    jumpToDiscoverChannel,
    jumpToAiExplore,
    jumpToProfileAction,
    showToast,
  } = useApp();

  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useFocusTrap(dialogRef, open, false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIndex(0);
    window.setTimeout(() => inputRef.current?.focus(), 20);
  }, [open]);

  const commands = useMemo<PaletteCommand[]>(() => {
    const actions: PaletteCommand[] = [
      {
        id: 'act:discover',
        group: '操作',
        title: '切换到「发现」页',
        subtitle: '浏览推荐瀑布流与实时检索',
        keywords: 'discover 发现 首页 1',
        badge: '1',
        icon: Compass,
        run: () => setActiveTab('discover'),
      },
      {
        id: 'act:daily-today',
        group: '操作',
        title: '跳转到今日开源早报',
        subtitle: '查看最新一期每日精选早报',
        keywords: 'daily 今日 早报 2 today',
        badge: '2',
        icon: Newspaper,
        run: () => {
          setDailyDate(null, false);
          setActiveTab('daily');
        },
      },
      {
        id: 'act:subscribe',
        group: '操作',
        title: '切换到「订阅与 Release 雷达」',
        subtitle: '管理技术栈订阅与版本追踪',
        keywords: 'subscribe 订阅 雷达 release 3',
        badge: '3',
        icon: Radar,
        run: () => setActiveTab('subscribe'),
      },
      {
        id: 'act:profile',
        group: '操作',
        title: '切换到「我的与设置」',
        subtitle: '查看收藏、私密笔记、AI 模型与备份',
        keywords: 'profile 我的 设置 收藏 笔记 4',
        badge: '4',
        icon: User,
        run: () => setActiveTab('profile'),
      },
      {
        id: 'act:ai-explore',
        group: '操作',
        title: '开启 AI 自然语言探索',
        subtitle: '用一句话描述需求，让 AI 帮你在 GitHub 淘金',
        keywords: 'ai explore 自然语言 探索 搜索',
        icon: Sparkles,
        run: () => jumpToAiExplore(),
      },
      ...(compareRepoIds.length > 0
        ? [
            {
              id: 'act:compare',
              group: '操作' as const,
              title: `打开项目对比台 (${compareRepoIds.length} 个候选)`,
              subtitle: '并排对比 Stars、协议、标签差异并导出 Markdown 选型表',
              keywords: 'compare 对比 选型 矩阵 diff',
              badge: `${compareRepoIds.length}`,
              icon: GitCompareArrows,
              run: () => openCompareModal(),
            },
          ]
        : []),
      {
        id: 'act:theme',
        group: '操作',
        title: '切换外观主题（深色 / 浅色 / 羊皮纸）',
        subtitle: `当前：${settings.theme === 'dark' ? '深色' : settings.theme === 'sepia' ? '羊皮纸' : '浅色'}`,
        keywords: 'theme 主题 深色 浅色 羊皮纸 dark light sepia t',
        badge: 'T',
        icon: Moon,
        run: () => {
          const idx = THEME_CYCLE.indexOf(settings.theme);
          const next = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length];
          setTheme(next);
          showToast(
            `已切换主题：${next === 'dark' ? 'GitHub 深色' : next === 'sepia' ? '护眼羊皮纸' : '极客浅色'}`,
            'info',
          );
        },
      },
      {
        id: 'act:export-backup',
        group: '操作',
        title: '导出本地数据备份 JSON',
        subtitle: '含收藏夹、稍后读、笔记与频道（自动剔除 Token / API Key）',
        keywords: 'export backup 导出 备份 json',
        icon: Download,
        run: () => {
          const backup = exportLocalBackup({
            collections,
            readLaterIds,
            notes,
            customChannels,
            subscribedStacks: settings.subscribedStacks,
            radarPinned: pinnedRadarRepos,
            radarMuted: mutedRadarRepos,
            hiddenRepoIds: hiddenRepoList,
            blockedTopics: interestEvidences.filter((e) => e.blocked).map((e) => e.key),
            followedLogins: Array.from(followedLogins),
            starredIds: Array.from(starredIds),
            repoTags,
            settings,
          });
          const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `gitwan-backup-${new Date().toISOString().slice(0, 10)}.json`;
          a.click();
          URL.revokeObjectURL(url);
          showToast('已导出本地备份 JSON（不含密钥与 Token）', 'success');
        },
      },
      {
        id: 'act:rss',
        group: '操作',
        title: '打开每日早报 RSS 订阅源',
        subtitle: './feed.xml',
        keywords: 'rss feed xml 订阅源',
        icon: Rss,
        run: () => {
          window.open('./feed.xml', '_blank', 'noopener,noreferrer');
        },
      },
      {
        id: 'act:shortcuts',
        group: '操作',
        title: '查看键盘快捷键速查表',
        subtitle: '按 ? 随时打开快捷键帮助',
        keywords: 'shortcuts keyboard help 快捷键 帮助 ?',
        badge: '?',
        icon: Keyboard,
        run: () => onOpenShortcuts(),
      },
    ];

    const channelCmds: PaletteCommand[] = [
      ...BUILT_IN_STACKS.map((stack) => ({
        id: `ch:${stack.id}`,
        group: '频道' as const,
        title: `${stack.emoji} ${stack.name}`,
        subtitle: stack.description,
        keywords: `${stack.id} ${stack.name} ${stack.description} 频道 技术栈`,
        icon: Hash,
        run: () => jumpToDiscoverChannel(stack.id),
      })),
      ...customChannels.map((ch) => ({
        id: `ch:custom:${ch.id}`,
        group: '频道' as const,
        title: `📌 ${ch.name}`,
        subtitle: `自定义频道 · ${ch.query}`,
        keywords: `${ch.name} ${ch.query} ${ch.lang ?? ''} 自定义 频道`,
        icon: Hash,
        run: () => jumpToDiscoverChannel(`custom:${ch.id}`),
      })),
    ];

    // Collect cached, starred, read-later, collection, note, tagged and offline repos
    const repoMap = new Map<string, RepoItem>();
    for (const r of Object.values(repoCache)) {
      if (r?.id) repoMap.set(r.id.toLowerCase(), r);
    }
    const ensurePlaceholder = (id: string) => {
      const lower = id.toLowerCase();
      if (repoMap.has(lower)) return;
      const [owner = 'github', name = id] = id.split('/');
      repoMap.set(lower, {
        id,
        owner,
        name,
        avatarUrl: '',
        defaultBranch: 'main',
        stars: 0,
        starsDelta24h: 0,
        language: null,
        topics: [],
        category: 'local',
        zhTitle: id,
        painPoint: '',
        highlights: [],
        desc: '',
        images: [],
        coverType: 'poster',
        aspectHint: 1.1,
        htmlUrl: `https://github.com/${id}`,
      });
    };
    for (const id of starredIds) ensurePlaceholder(id);
    for (const id of readLaterIds) ensurePlaceholder(id);
    for (const col of collections) {
      for (const id of col.repoIds) ensurePlaceholder(id);
    }
    for (const id of Object.keys(notes)) ensurePlaceholder(id);
    for (const id of Object.keys(repoTags)) ensurePlaceholder(id);
    for (const entry of Object.values(offlineReadmes ?? {})) {
      if (entry?.repoId) ensurePlaceholder(entry.repoId);
    }

    const sortedRepos = Array.from(repoMap.values()).sort((a, b) => {
      const aScore = (starredIds.has(a.id) ? 2 : 0) + (isReadLater(a.id) ? 1 : 0);
      const bScore = (starredIds.has(b.id) ? 2 : 0) + (isReadLater(b.id) ? 1 : 0);
      if (aScore !== bScore) return bScore - aScore;
      return b.stars - a.stars;
    });

    const repoCmds: PaletteCommand[] = sortedRepos.map((repo) => {
      const starred = starredIds.has(repo.id);
      const later = isReadLater(repo.id);
      return {
        id: `repo:${repo.id.toLowerCase()}`,
        group: '仓库' as const,
        title: repo.id,
        subtitle: repo.zhTitle && repo.zhTitle !== repo.id ? repo.zhTitle : repo.desc || '打开项目详情',
        keywords: `${repo.id} ${repo.name} ${repo.owner} ${repo.zhTitle} ${repo.desc} ${repo.language ?? ''} ${(repo.topics ?? []).join(' ')}`,
        badge: repo.stars > 0 ? `★ ${formatCompactNumber(repo.stars)}` : starred ? 'Star' : later ? '稍后读' : undefined,
        icon: starred ? Star : later ? Bookmark : BookOpen,
        run: () => openRepoDetail(repo),
      };
    });

    const collectionCmds: PaletteCommand[] = collections.map((col) => ({
      id: `col:${col.id}`,
      group: '收藏夹' as const,
      title: `📁 ${col.name} (${col.repoIds.length})`,
      subtitle: col.repoIds.length > 0 ? col.repoIds.slice(0, 4).join(' · ') : '空收藏夹',
      keywords: `collection 收藏夹 ${col.name} ${col.repoIds.join(' ')}`,
      badge: `${col.repoIds.length}`,
      icon: Folder,
      run: () => jumpToProfileAction({ tab: 'collections', collectionId: col.id }),
    }));

    const noteCmds: PaletteCommand[] = Object.entries(notes).map(([rawId, entry]) => {
      const repo = repoMap.get(rawId.toLowerCase());
      const snippet = (entry?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
      return {
        id: `note:${rawId.toLowerCase()}`,
        group: '笔记' as const,
        title: `笔记：${repo?.id || rawId}`,
        subtitle: snippet || '查看私密笔记',
        keywords: `note 笔记 ${rawId} ${repo?.zhTitle ?? ''} ${entry?.content ?? ''}`,
        icon: StickyNote,
        run: () => {
          if (repo) openRepoDetail(repo);
        },
      };
    });

    const tagCmds: PaletteCommand[] = [];
    for (const [rawId, tags] of Object.entries(repoTags)) {
      const repo = repoMap.get(rawId.toLowerCase());
      for (const tag of tags) {
        if (tagCmds.length >= 60) break;
        tagCmds.push({
          id: `tag:${rawId.toLowerCase()}:${tag.toLowerCase()}`,
          group: '标签' as const,
          title: `#${tag} · ${repo?.id || rawId}`,
          subtitle: '自定义标签 · 打开仓库详情',
          keywords: `tag 标签 #${tag} ${rawId} ${repo?.zhTitle ?? ''} ${repo?.desc ?? ''}`,
          badge: '#',
          icon: Tag,
          run: () => {
            if (repo) openRepoDetail(repo);
          },
        });
      }
    }

    const offlineCmds: PaletteCommand[] = Object.values(offlineReadmes ?? {}).map((entry) => {
      const repo = repoMap.get(entry.repoId.toLowerCase());
      const zhTitle = extractReadmeTitle(entry.chineseMarkdown);
      const enTitle = extractReadmeTitle(entry.originalMarkdown);
      const readmeTitle = zhTitle || enTitle || repo?.zhTitle || entry.repoId;
      return {
        id: `offline:${entry.repoId.toLowerCase()}`,
        group: '离线' as const,
        title: `离线 README：${readmeTitle}`,
        subtitle: `${entry.repoId}${entry.chineseMarkdown ? ' · 含官方中文 README' : ''}`,
        keywords: `offline 离线 readme ${entry.repoId} ${zhTitle} ${enTitle} ${repo?.zhTitle ?? ''}`,
        badge: '离线',
        icon: BookOpen,
        run: () => {
          if (repo) openReadmeReader(repo);
        },
      };
    });

    return [
      ...actions,
      ...channelCmds,
      ...collectionCmds,
      ...noteCmds,
      ...tagCmds,
      ...offlineCmds,
      ...repoCmds,
    ];
  }, [
    settings,
    setTheme,
    setActiveTab,
    setDailyDate,
    repoCache,
    starredIds,
    githubToken,
    cacheRepos,
    readLaterIds,
    isReadLater,
    collections,
    notes,
    repoTags,
    customChannels,
    pinnedRadarRepos,
    mutedRadarRepos,
    hiddenRepoList,
    compareRepoIds,
    openCompareModal,
    openReadmeReader,
    offlineReadmes,
    followedLogins,
    interestEvidences,
    openRepoDetail,
    jumpToDiscoverChannel,
    jumpToAiExplore,
    jumpToProfileAction,
    showToast,
    onOpenShortcuts,
  ]);

  const directRepoId = useMemo(() => parseGitHubRepoInput(query), [query]);
  const directCommand = useMemo<PaletteCommand | null>(() => {
    if (!directRepoId) return null;
    return {
      id: `direct:${directRepoId.toLowerCase()}`,
      group: '直达',
      title: `直达仓库 ${directRepoId}`,
      subtitle: '立即拉取实时元数据并打开项目详情与 README 入口',
      keywords: `${directRepoId} github direct 直达 仓库`,
      badge: 'LIVE',
      icon: ExternalLink,
      run: () => {
        const cached = repoCache[directRepoId.toLowerCase()];
        if (cached) {
          openRepoDetail(cached);
          return;
        }
        void fetchRepoDetail(directRepoId, githubToken)
          .then((fetched) => {
            cacheRepos([fetched]);
            openRepoDetail(fetched);
          })
          .catch((err) => {
            showToast(err instanceof Error ? err.message : `无法加载仓库 ${directRepoId}`, 'error');
          });
      },
    };
  }, [directRepoId, repoCache, githubToken, cacheRepos, openRepoDetail, showToast]);

  const filtered = useMemo(() => {
    const q = query.trim();
    if (!q) {
      // Show actions + top channels + top 8 repos by default
      const actions = commands.filter((c) => c.group === '操作');
      const channels = commands.filter((c) => c.group === '频道').slice(0, 6);
      const repos = commands.filter((c) => c.group === '仓库').slice(0, 8);
      return [...actions, ...channels, ...repos];
    }
    const scored = commands
      .map((cmd) => ({
        cmd,
        score: Math.max(
          fuzzyScore(q, cmd.title) * 1.25,
          fuzzyScore(q, cmd.subtitle ?? ''),
          fuzzyScore(q, cmd.keywords),
        ),
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 32)
      .map((x) => x.cmd);
    if (directCommand) {
      return [directCommand, ...scored.filter((c) => c.id !== directCommand.id)].slice(0, 32);
    }
    return scored;
  }, [commands, query, directCommand]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector(`[data-palette-idx="${selectedIndex}"]`);
    if (activeEl instanceof HTMLElement) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex, open]);

  if (!open) return null;

  const shortcutLabel = getShortcutLabel();
  const executeItem = (cmd: PaletteCommand | undefined) => {
    if (!cmd) return;
    onClose();
    cmd.run();
  };

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="极客命令面板"
      className="fixed inset-0 z-[65] flex items-start justify-center bg-black/55 px-3 pt-[10vh] backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[75vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border shadow-2xl"
        style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
      >
        {/* Search Input */}
        <div className="px-3 pt-3 pb-1.5">
          <div
            className="gw-search-box flex items-center gap-2.5 rounded-xl border px-3 py-2.5"
            style={{ backgroundColor: 'var(--gw-canvas)' }}
          >
            <Search className="h-4 w-4 shrink-0" style={{ color: 'var(--gw-accent)' }} />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  onClose();
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSelectedIndex((i) => (filtered.length > 0 ? (i + 1) % filtered.length : 0));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSelectedIndex((i) =>
                    filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0,
                  );
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  executeItem(filtered[selectedIndex]);
                }
              }}
              placeholder="搜索已缓存/收藏仓库、技术栈频道或快捷操作…"
              aria-label="命令面板搜索"
              className="gw-focus-wrapper-input min-w-0 flex-1 bg-transparent text-sm outline-none"
              style={{ color: 'var(--gw-ink-primary)' }}
            />
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭命令面板"
              className="rounded-lg p-1 hover:opacity-80"
              style={{ color: 'var(--gw-ink-muted)' }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Results */}
        <div ref={listRef} className="flex-1 overflow-y-auto p-2">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
              未找到匹配「{query}」的仓库、频道或命令
            </div>
          ) : (
            <div className="space-y-0.5">
              {filtered.map((cmd, idx) => {
                const Icon = cmd.icon;
                const active = idx === selectedIndex;
                const prevGroup = idx > 0 ? filtered[idx - 1].group : null;
                const showHeader = cmd.group !== prevGroup;
                return (
                  <div key={cmd.id}>
                    {showHeader && (
                      <div
                        className="px-2.5 pt-2 pb-1 text-[10.5px] font-extrabold uppercase tracking-wider"
                        style={{ color: 'var(--gw-ink-muted)' }}
                      >
                        {cmd.group}
                      </div>
                    )}
                    <button
                      type="button"
                      data-palette-idx={idx}
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => executeItem(cmd)}
                      className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--gw-accent-soft)' : 'transparent',
                        color: active ? 'var(--gw-accent)' : 'var(--gw-ink-primary)',
                      }}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-bold">{cmd.title}</div>
                        {cmd.subtitle && (
                          <div
                            className="truncate text-[11px]"
                            style={{ color: 'var(--gw-ink-muted)' }}
                          >
                            {cmd.subtitle}
                          </div>
                        )}
                      </div>
                      {cmd.badge && (
                        <span
                          className="shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-bold"
                          style={{
                            borderColor: 'var(--gw-border)',
                            backgroundColor: 'var(--gw-canvas)',
                            color: 'var(--gw-ink-secondary)',
                          }}
                        >
                          {cmd.badge}
                        </span>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer hints */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2 text-[11px]"
          style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-muted)' }}
        >
          <div className="flex items-center gap-3">
            <span>↑↓ 选择</span>
            <span>Enter 执行</span>
            <span>Esc 关闭</span>
          </div>
          <span>{shortcutLabel}</span>
        </div>
      </div>
    </div>
  );
}

function getShortcutItems(): Array<{ keys: string[]; label: string }> {
  const modifier = isApplePlatform() ? '⌘' : 'Ctrl';
  return [
    { keys: [modifier, 'K'], label: '打开 / 关闭极客命令面板' },
    { keys: ['/'], label: '跳转至发现页并聚焦搜索框' },
    { keys: ['1', '2', '3', '4'], label: '快速切换 发现 / 早报 / 订阅 / 我的' },
    { keys: ['T'], label: '循环切换外观主题（深色 / 浅色 / 羊皮纸）' },
    { keys: ['←', '→'], label: '在每日早报页切换前一期 / 后一期' },
    { keys: ['?'], label: '打开 / 关闭快捷键速查面板' },
    { keys: ['Esc'], label: '关闭当前弹窗、抽屉或命令面板' },
  ];
}

export function ShortcutsHelpModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useFocusTrap(dialogRef, open, true);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const shortcutItems = getShortcutItems();
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="键盘快捷键速查"
      className="fixed inset-0 z-[66] flex items-center justify-center bg-black/55 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md overflow-hidden rounded-2xl border shadow-2xl"
        style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
      >
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: 'var(--gw-border)' }}
        >
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4" style={{ color: 'var(--gw-accent)' }} />
            <h2 className="text-sm font-extrabold">键盘快捷键</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭快捷键面板"
            className="rounded-lg p-1 hover:opacity-80"
            style={{ color: 'var(--gw-ink-muted)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="divide-y px-5 py-2" style={{ borderColor: 'var(--gw-border)' }}>
          {shortcutItems.map((item) => (
            <div
              key={item.label}
              className="flex items-center justify-between gap-3 py-2.5 text-xs"
              style={{ borderColor: 'var(--gw-border)' }}
            >
              <span style={{ color: 'var(--gw-ink-secondary)' }}>{item.label}</span>
              <div className="flex shrink-0 items-center gap-1">
                {item.keys.map((k) => (
                  <kbd
                    key={k}
                    className="rounded-md border px-1.5 py-0.5 font-mono text-[11px] font-bold"
                    style={{
                      borderColor: 'var(--gw-border)',
                      backgroundColor: 'var(--gw-canvas)',
                      color: 'var(--gw-ink-primary)',
                    }}
                  >
                    {k}
                  </kbd>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
