import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ActiveTab,
  AppSettings,
  CustomChannelRule,
  GitHubRateLimit,
  GitHubUserProfile,
  InterestEvidence,
  LocalCollection,
  OfflineReadmeCache,
  ReleaseRadarItem,
  RepoItem,
  ThemeKind,
} from '../types/gitwan';
import type { AiRuntimeConfig } from '../lib/aiClient';
import {
  mergeNotesByUpdatedAt,
  mergeSubscribedStacks,
  normalizeBlockedTopics,
  type GitWanBackupV1,
} from '../lib/backup';
import { MAX_COMPARE_REPOS } from '../lib/compare';
import { AI_PROVIDER_PRESETS, getLocalDateKey } from '../lib/constants';
import {
  GitHubApiError,
  fetchCurrentUser,
  fetchMyFollowingLogins,
  fetchMyStarredRepos,
  fetchRepoDetail,
  setGitHubFollow,
  setGitHubRateLimitListener,
  setGitHubStar,
} from '../lib/githubApi';
import {
  consumeOAuthCallbackFromLocation,
  exchangeOAuthCode,
  startOAuthRedirect,
} from '../lib/githubOAuth';
import { recordRepoInterest } from '../lib/interestEngine';
import { parseHashRoute } from '../lib/router';
import { clearStaticFeedCache } from '../lib/staticFeedApi';
import { storage } from '../lib/storage';
import { useToastActions } from './ToastContext';

export type { ToastItem } from './ToastContext';

class CaseInsensitiveSet extends Set<string> {
  private lower: Set<string>;
  constructor(values: Iterable<string>) {
    super(values);
    this.lower = new Set<string>();
    for (const v of this) {
      this.lower.add(v.toLowerCase());
    }
  }
  override has(value: string): boolean {
    return this.lower.has(value.toLowerCase());
  }
}

interface AppContextValue {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  selectedDailyDate: string | null;
  setDailyDate: (date: string | null, pushHistory?: boolean) => void;
  resolvingDeepLinkRepo: string | null;

  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => void;
  setTheme: (theme: ThemeKind) => void;
  githubToken: string;
  githubUser: GitHubUserProfile | null;
  githubScopes: string[];
  rateLimit: GitHubRateLimit | null;
  oauthAuthenticating: boolean;
  retryingGitHubAuth: boolean;
  effectiveOAuthWorkerUrl: string;
  effectiveOAuthClientId: string;
  startGitHubOAuth: (overrideWorkerUrl?: string, overrideClientId?: string) => Promise<void>;
  loginWithPat: (token: string) => Promise<void>;
  retryGitHubAuth: () => Promise<void>;
  syncGitHubLibrary: () => Promise<void>;
  syncingGitHubLibrary: boolean;
  logoutGitHub: () => void;
  aiApiKey: string;
  saveAiApiKey: (key: string) => void;
  getAiRuntimeConfig: () => AiRuntimeConfig;

  repoCache: Record<string, RepoItem>;
  cacheRepos: (repos: RepoItem[]) => void;

  starredIds: Set<string>;
  toggleStar: (repo: RepoItem) => Promise<void>;
  followedLogins: Set<string>;
  toggleFollow: (login: string) => Promise<void>;
  readLaterIds: string[];
  isReadLater: (repoId: string) => boolean;
  toggleReadLater: (repo: RepoItem) => void;
  readRepoIds: Set<string>;
  readRepoHistory: string[];
  isRepoRead: (repoId: string) => boolean;
  clearReadHistory: () => void;
  hiddenRepoIds: Set<string>;
  hiddenRepoList: string[];
  isRepoHidden: (repoId: string) => boolean;
  hideRepo: (repo: RepoItem) => void;
  unhideRepo: (repoId: string) => void;
  clearHiddenRepos: () => void;
  compareRepoIds: string[];
  compareRepos: RepoItem[];
  isInCompare: (repoId: string) => boolean;
  toggleCompareRepo: (repo: RepoItem) => void;
  clearCompareRepos: () => void;
  compareModalOpen: boolean;
  openCompareModal: () => void;
  closeCompareModal: () => void;
  readReleaseKeys: Set<string>;
  isReleaseRead: (repoId: string, tagName: string) => boolean;
  markReleaseRead: (repoId: string, tagName: string) => void;
  markAllReleasesRead: (items: ReleaseRadarItem[]) => void;
  collections: LocalCollection[];
  isRepoInCollection: (collectionId: string, repoId: string) => boolean;
  createCollection: (name: string) => LocalCollection;
  deleteCollection: (id: string) => void;
  renameCollection: (id: string, name: string) => void;
  toggleRepoInCollection: (collectionId: string, repo: RepoItem) => void;
  removeRepoFromCollection: (collectionId: string, repoId: string) => void;
  notes: Record<string, { content: string; updatedAt: number }>;
  getRepoNote: (repoId: string) => { content: string; updatedAt: number } | undefined;
  saveNote: (repo: RepoItem, content: string) => void;
  repoTags: Record<string, string[]>;
  getRepoTags: (repoId: string) => string[];
  addRepoTag: (repoId: string, rawTag: string) => void;
  removeRepoTag: (repoId: string, tag: string) => void;

  customChannels: CustomChannelRule[];
  addCustomChannel: (rule: Omit<CustomChannelRule, 'id' | 'createdAt'>) => CustomChannelRule;
  removeCustomChannel: (id: string) => void;
  toggleStackSubscription: (stackId: string) => void;

  interestEvidences: InterestEvidence[];
  trackInterest: (repo: RepoItem, strength: number) => void;
  toggleInterestBlock: (key: string) => void;
  clearInterestProfile: () => void;

  pinnedRadarRepos: string[];
  mutedRadarRepos: string[];
  togglePinRadarRepo: (repoId: string) => void;
  toggleMuteRadarRepo: (repoId: string) => void;
  cachedReleases: ReleaseRadarItem[];
  setCachedReleases: (items: ReleaseRadarItem[]) => void;

  offlineReadmes: Record<string, OfflineReadmeCache>;
  saveOfflineReadme: (entry: OfflineReadmeCache) => { saved: boolean; evictedCount: number };
  deleteOfflineReadme: (repoId: string) => void;
  clearOfflineReadmes: () => void;

  importBackupData: (backup: GitWanBackupV1, mode?: 'replace' | 'merge') => void;

  activeDetailRepo: RepoItem | null;
  openRepoDetail: (repo: RepoItem) => void;
  closeRepoDetail: () => void;

  activeReaderRepo: RepoItem | null;
  openReadmeReader: (repo: RepoItem) => void;
  closeReadmeReader: () => void;

  pendingTopicSearch: string | null;
  jumpToTopicSearch: (topic: string) => void;
  consumePendingTopicSearch: () => string | null;

  pendingDiscoverAction: { channel?: string; query?: string; aiExplore?: boolean } | null;
  jumpToDiscoverChannel: (channelId: string) => void;
  jumpToAiExplore: () => void;
  consumePendingDiscoverAction: () => { channel?: string; query?: string; aiExplore?: boolean } | null;
  pendingProfileAction: {
    tab?: 'starred' | 'readLater' | 'collections' | 'notes' | 'offline' | 'history' | 'tags';
    collectionId?: string;
  } | null;
  jumpToProfileAction: (action: {
    tab?: 'starred' | 'readLater' | 'collections' | 'notes' | 'offline' | 'history' | 'tags';
    collectionId?: string;
  }) => void;
  consumePendingProfileAction: () => {
    tab?: 'starred' | 'readLater' | 'collections' | 'notes' | 'offline' | 'history' | 'tags';
    collectionId?: string;
  } | null;

  showToast: (message: string, tone?: 'info' | 'success' | 'error') => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const initialRoute = useMemo(() => parseHashRoute(window.location.hash), []);

  const [activeTab, setActiveTabState] = useState<ActiveTab>(() => {
    if (initialRoute.kind === 'daily') return 'daily';
    if (initialRoute.kind === 'tab') return initialRoute.tab;
    return 'discover';
  });
  const [selectedDailyDate, setSelectedDailyDateState] = useState<string | null>(() =>
    initialRoute.kind === 'daily' && initialRoute.date ? initialRoute.date : null,
  );
  const [resolvingDeepLinkRepo, setResolvingDeepLinkRepo] = useState<string | null>(null);

  const [settings, setSettings] = useState<AppSettings>(() => storage.getSettings());
  const [githubToken, setGithubToken] = useState<string>(() => storage.getGitHubToken());
  const [githubUser, setGithubUser] = useState<GitHubUserProfile | null>(null);
  const [githubScopes, setGithubScopes] = useState<string[]>([]);
  const [rateLimit, setRateLimit] = useState<GitHubRateLimit | null>(null);
  const [aiApiKey, setAiApiKey] = useState<string>(() => storage.getAiApiKey());

  const [repoCache, setRepoCache] = useState<Record<string, RepoItem>>(() => storage.getRepoCache());
  const [starredList, setStarredList] = useState<string[]>(() => storage.getStarredIds());
  const [followedList, setFollowedList] = useState<string[]>(() => storage.getFollowedLogins());
  const [readLaterIds, setReadLaterIds] = useState<string[]>(() => storage.getReadLaterIds());
  const [readRepoList, setReadRepoList] = useState<string[]>(() => storage.getReadRepoIds());
  const [hiddenRepoList, setHiddenRepoList] = useState<string[]>(() => storage.getHiddenRepoIds());
  const [compareRepoIds, setCompareRepoIds] = useState<string[]>(() => storage.getCompareRepoIds());
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [readReleaseList, setReadReleaseList] = useState<string[]>(() => storage.getReadReleaseKeys());
  const [collections, setCollections] = useState<LocalCollection[]>(() => storage.getCollections());
  const [notes, setNotes] = useState<Record<string, { content: string; updatedAt: number }>>(() =>
    storage.getNotes(),
  );
  const [repoTags, setRepoTagsState] = useState<Record<string, string[]>>(() => storage.getRepoTags());
  const [customChannels, setCustomChannels] = useState<CustomChannelRule[]>(() =>
    storage.getCustomChannels(),
  );
  const [interestEvidences, setInterestEvidences] = useState<InterestEvidence[]>(() =>
    storage.getInterestEvidences(),
  );
  const [pinnedRadarRepos, setPinnedRadarRepos] = useState<string[]>(() =>
    storage.getPinnedRadarRepos(),
  );
  const [mutedRadarRepos, setMutedRadarRepos] = useState<string[]>(() =>
    storage.getMutedRadarRepos(),
  );
  const [cachedReleases, setCachedReleasesState] = useState<ReleaseRadarItem[]>(() =>
    storage.getCachedReleases(),
  );
  const [offlineReadmes, setOfflineReadmes] = useState<Record<string, OfflineReadmeCache>>(() =>
    storage.getOfflineReadmes(),
  );

  const [activeDetailRepo, setActiveDetailRepo] = useState<RepoItem | null>(null);
  const [activeReaderRepo, setActiveReaderRepo] = useState<RepoItem | null>(null);
  const [pendingTopicSearch, setPendingTopicSearch] = useState<string | null>(null);
  const [pendingDiscoverAction, setPendingDiscoverAction] = useState<{
    channel?: string;
    query?: string;
    aiExplore?: boolean;
  } | null>(null);
  const [pendingProfileAction, setPendingProfileAction] = useState<{
    tab?: 'starred' | 'readLater' | 'collections' | 'notes' | 'offline' | 'history' | 'tags';
    collectionId?: string;
  } | null>(null);
  const [oauthAuthenticating, setOauthAuthenticating] = useState(false);
  const [retryingGitHubAuth, setRetryingGitHubAuth] = useState(false);
  const [syncingGitHubLibrary, setSyncingGitHubLibrary] = useState(false);

  const effectiveOAuthWorkerUrl = useMemo(
    () => (settings.oauthWorkerUrl || import.meta.env.VITE_OAUTH_WORKER_URL || '').trim().replace(/\/+$/, ''),
    [settings.oauthWorkerUrl],
  );
  const effectiveOAuthClientId = useMemo(
    () => (settings.oauthClientId || import.meta.env.VITE_GITHUB_OAUTH_CLIENT_ID || '').trim(),
    [settings.oauthClientId],
  );

  // Refs to prevent duplicate verification, double OAuth code exchange, concurrent toggle races & stale reads
  const oauthCallbackHandledRef = useRef(false);
  const verifiedTokenRef = useRef<string | null>(null);
  const starringInFlightRef = useRef<Set<string>>(new Set());
  const followingInFlightRef = useRef<Set<string>>(new Set());
  const skipScrollRestoreRef = useRef(false);
  const deepLinkReqIdRef = useRef(0);
  const lastSyncedHashRef = useRef<string>('');
  const lastBaseHashRef = useRef<string>(
    initialRoute.kind === 'daily'
      ? initialRoute.date
        ? `#/daily/${initialRoute.date}`
        : '#/daily'
      : initialRoute.kind === 'tab'
        ? `#/${initialRoute.tab}`
        : '#/discover',
  );

  const repoCacheRef = useRef(repoCache);
  repoCacheRef.current = repoCache;
  const githubTokenRef = useRef(githubToken);
  githubTokenRef.current = githubToken;
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const selectedDailyDateRef = useRef(selectedDailyDate);
  selectedDailyDateRef.current = selectedDailyDate;
  const activeDetailRepoRef = useRef(activeDetailRepo);
  activeDetailRepoRef.current = activeDetailRepo;
  const activeReaderRepoRef = useRef(activeReaderRepo);
  activeReaderRepoRef.current = activeReaderRepo;
  const starredListRef = useRef(starredList);
  starredListRef.current = starredList;
  const followedListRef = useRef(followedList);
  followedListRef.current = followedList;
  const readLaterIdsRef = useRef(readLaterIds);
  readLaterIdsRef.current = readLaterIds;

  const showToast = useToastActions();

  // Apply theme to <html data-theme="...">
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute(
        'content',
        settings.theme === 'dark' ? '#0D1117' : settings.theme === 'sepia' ? '#F5EFE6' : '#F6F7F9',
      );
    }
  }, [settings.theme]);

  // Listen to GitHub rate limit headers
  useEffect(() => {
    setGitHubRateLimitListener((limit) => setRateLimit(limit));
    return () => setGitHubRateLimitListener(null);
  }, []);

  // Lock background page scrolling while detail modal or fullscreen README reader is open.
  // Using position: fixed + saved scrollY prevents wheel/touch scroll bleed across Chromium & iOS.
  // Depend on boolean `hasModal` so transitioning between Detail -> Reader doesn't flicker or jump.
  const hasModal = Boolean(activeDetailRepo || activeReaderRepo || compareModalOpen);
  useEffect(() => {
    if (!hasModal) return;
    const scrollY = window.scrollY;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevHtmlOverscroll = document.documentElement.style.overscrollBehavior;
    const prevBodyOverflow = document.body.style.overflow;
    const prevBodyPosition = document.body.style.position;
    const prevBodyTop = document.body.style.top;
    const prevBodyLeft = document.body.style.left;
    const prevBodyRight = document.body.style.right;
    const prevBodyWidth = document.body.style.width;
    const prevBodyPaddingRight = document.body.style.paddingRight;

    document.documentElement.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'none';
    document.body.style.overflow = 'hidden';
    document.body.style.position = 'fixed';
    document.body.style.top = `-${scrollY}px`;
    document.body.style.left = '0';
    document.body.style.right = '0';
    document.body.style.width = '100%';
    if (scrollbarWidth > 0) {
      document.body.style.paddingRight = `${scrollbarWidth}px`;
    }

    return () => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.documentElement.style.overscrollBehavior = prevHtmlOverscroll;
      document.body.style.overflow = prevBodyOverflow;
      document.body.style.position = prevBodyPosition;
      document.body.style.top = prevBodyTop;
      document.body.style.left = prevBodyLeft;
      document.body.style.right = prevBodyRight;
      document.body.style.width = prevBodyWidth;
      document.body.style.paddingRight = prevBodyPaddingRight;
      if (skipScrollRestoreRef.current) {
        skipScrollRestoreRef.current = false;
        window.scrollTo(0, 0);
      } else {
        window.scrollTo(0, scrollY);
      }
    };
  }, [hasModal]);

  const cacheRepos = useCallback((repos: RepoItem[]) => {
    if (repos.length === 0) return;
    const merged = storage.upsertRepos(repos);
    repoCacheRef.current = merged;
    setRepoCache(merged);
  }, []);

  // Dynamic document.title per route & active modal
  useEffect(() => {
    if (activeReaderRepo) {
      document.title = `${activeReaderRepo.id} README — GitWan`;
    } else if (activeDetailRepo) {
      document.title = `${activeDetailRepo.id} — GitWan`;
    } else if (compareModalOpen) {
      document.title = '项目对比台 — GitWan';
    } else if (activeTab === 'daily') {
      document.title = selectedDailyDate
        ? `${selectedDailyDate} 开源早报 — GitWan`
        : '每日开源早报 — GitWan';
    } else if (activeTab === 'subscribe') {
      document.title = '技术栈与 Release 雷达 — GitWan';
    } else if (activeTab === 'profile') {
      document.title = '我的收藏与设置 — GitWan';
    } else {
      document.title = 'GitWan · 极玩开源 — 开源发现与沉浸阅读';
    }
  }, [activeTab, selectedDailyDate, activeDetailRepo, activeReaderRepo, compareModalOpen]);

  // Cross-tab localStorage sync so theme/stars/collections/notes stay fresh across tabs
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (!e.key || !e.key.startsWith('gitwan_web_v1_')) return;
      const suffix = e.key.slice('gitwan_web_v1_'.length);
      if (suffix === 'settings') setSettings(storage.getSettings());
      else if (suffix === 'github_token') setGithubToken(storage.getGitHubToken());
      else if (suffix === 'ai_api_key') setAiApiKey(storage.getAiApiKey());
      else if (suffix === 'starred_ids') setStarredList(storage.getStarredIds());
      else if (suffix === 'followed_logins') setFollowedList(storage.getFollowedLogins());
      else if (suffix === 'read_later_ids') setReadLaterIds(storage.getReadLaterIds());
      else if (suffix === 'read_repo_ids') setReadRepoList(storage.getReadRepoIds());
      else if (suffix === 'collections') setCollections(storage.getCollections());
      else if (suffix === 'notes') setNotes(storage.getNotes());
      else if (suffix === 'repo_tags') setRepoTagsState(storage.getRepoTags());
      else if (suffix === 'hidden_repo_ids') setHiddenRepoList(storage.getHiddenRepoIds());
      else if (suffix === 'compare_repo_ids') setCompareRepoIds(storage.getCompareRepoIds());
      else if (suffix === 'offline_readmes') setOfflineReadmes(storage.getOfflineReadmes());
      else if (suffix === 'read_release_keys') setReadReleaseList(storage.getReadReleaseKeys());
      else if (suffix === 'custom_channels') setCustomChannels(storage.getCustomChannels());
      else if (suffix === 'interest_evidences') setInterestEvidences(storage.getInterestEvidences());
      else if (suffix === 'radar_pinned') setPinnedRadarRepos(storage.getPinnedRadarRepos());
      else if (suffix === 'radar_muted') setMutedRadarRepos(storage.getMutedRadarRepos());
      else if (suffix === 'radar_releases') setCachedReleasesState(storage.getCachedReleases());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Resolve a hash route into app state (tabs, daily dates, and on-demand repo deep links)
  const syncFromLocationHash = useCallback((force = false) => {
    const currentHash = window.location.hash || '#/discover';
    if (!force && lastSyncedHashRef.current === currentHash) {
      return;
    }
    lastSyncedHashRef.current = currentHash;

    const route = parseHashRoute(window.location.hash);

    if (route.kind === 'tab') {
      deepLinkReqIdRef.current += 1;
      setResolvingDeepLinkRepo(null);
      setActiveDetailRepo(null);
      setActiveReaderRepo(null);
      setCompareModalOpen(false);
      setActiveTabState(route.tab);
      lastBaseHashRef.current = `#/${route.tab}`;
      if (route.tab === 'discover' && (route.channel || route.query)) {
        setPendingDiscoverAction({
          ...(route.channel ? { channel: route.channel } : {}),
          ...(route.query ? { query: route.query } : {}),
        });
      }
      return;
    }

    if (route.kind === 'daily') {
      deepLinkReqIdRef.current += 1;
      setResolvingDeepLinkRepo(null);
      setActiveDetailRepo(null);
      setActiveReaderRepo(null);
      setCompareModalOpen(false);
      setActiveTabState('daily');
      if (route.date) {
        setSelectedDailyDateState(route.date);
        lastBaseHashRef.current = `#/daily/${route.date}`;
      } else {
        lastBaseHashRef.current = '#/daily';
      }
      return;
    }

    if (route.kind === 'compare') {
      setActiveDetailRepo(null);
      setActiveReaderRepo(null);
      setResolvingDeepLinkRepo(null);
      const reqId = ++deepLinkReqIdRef.current;
      lastBaseHashRef.current = '#/discover';
      void (async () => {
        const ids = route.repoIds;
        const resolved = new Map<string, RepoItem>();
        const missing: string[] = [];
        for (const id of ids) {
          const cached = repoCacheRef.current[id.toLowerCase()];
          if (cached) resolved.set(id.toLowerCase(), cached);
          else missing.push(id);
        }
        if (missing.length > 0) {
          setResolvingDeepLinkRepo(missing.join(', '));
          const results = await Promise.allSettled(
            missing.map((id) => fetchRepoDetail(id, githubTokenRef.current)),
          );
          if (deepLinkReqIdRef.current !== reqId) return;
          setResolvingDeepLinkRepo(null);
          const fetched: RepoItem[] = [];
          results.forEach((res, idx) => {
            if (res.status === 'fulfilled') {
              fetched.push(res.value);
              resolved.set(missing[idx].toLowerCase(), res.value);
            }
          });
          if (fetched.length > 0) cacheRepos(fetched);
          if (fetched.length === 0 && resolved.size === 0) {
            showToast('无法加载对比仓库，请检查网络或仓库标识', 'error');
            const base = lastBaseHashRef.current || '#/discover';
            lastSyncedHashRef.current = base;
            try {
              window.history.replaceState(null, '', base);
            } catch {
              // ignore
            }
            return;
          }
        }
        const resolvedIds = ids
          .map((id) => resolved.get(id.toLowerCase()))
          .filter((r): r is RepoItem => Boolean(r))
          .map((r) => r.id);
        if (resolvedIds.length > 0 && deepLinkReqIdRef.current === reqId) {
          storage.saveCompareRepoIds(resolvedIds);
          setCompareRepoIds(resolvedIds);
          setCompareModalOpen(true);
        }
      })();
      return;
    }

    // route.kind === 'repo'
    setCompareModalOpen(false);
    const lower = route.repoId.toLowerCase();
    const cached = repoCacheRef.current[lower];
    if (cached) {
      deepLinkReqIdRef.current += 1;
      setResolvingDeepLinkRepo(null);
      if (route.mode === 'readme') {
        setActiveReaderRepo(cached);
      } else {
        setActiveReaderRepo(null);
        setActiveDetailRepo(cached);
      }
      return;
    }

    const reqId = ++deepLinkReqIdRef.current;
    setResolvingDeepLinkRepo(route.repoId);
    void fetchRepoDetail(route.repoId, githubTokenRef.current)
      .then((fetched) => {
        if (deepLinkReqIdRef.current !== reqId) return;
        cacheRepos([fetched]);
        if (route.mode === 'readme') {
          setActiveReaderRepo(fetched);
        } else {
          setActiveReaderRepo(null);
          setActiveDetailRepo(fetched);
        }
      })
      .catch((err) => {
        if (deepLinkReqIdRef.current !== reqId) return;
        showToast(err instanceof Error ? err.message : `无法加载仓库 ${route.repoId}`, 'error');
        const fallback = lastBaseHashRef.current || '#/discover';
        lastSyncedHashRef.current = fallback;
        try {
          window.history.replaceState(null, '', fallback);
        } catch {
          // ignore
        }
      })
      .finally(() => {
        if (deepLinkReqIdRef.current === reqId) {
          setResolvingDeepLinkRepo(null);
        }
      });
  }, [cacheRepos, showToast]);

  // Initial deep link resolution & browser Back/Forward + hashchange listener
  useEffect(() => {
    const needsInitialSync =
      initialRoute.kind === 'repo' ||
      initialRoute.kind === 'compare' ||
      (initialRoute.kind === 'tab' && Boolean(initialRoute.channel || initialRoute.query));
    if (needsInitialSync) {
      syncFromLocationHash(true);
    } else {
      lastSyncedHashRef.current = window.location.hash || '#/discover';
    }
    const onNav = () => syncFromLocationHash(false);
    window.addEventListener('popstate', onNav);
    window.addEventListener('hashchange', onNav);
    return () => {
      window.removeEventListener('popstate', onNav);
      window.removeEventListener('hashchange', onNav);
    };
  }, [initialRoute, syncFromLocationHash]);

  // Switch tab with pushState so browser Back/Forward works naturally
  const setActiveTab = useCallback((tab: ActiveTab) => {
    deepLinkReqIdRef.current += 1;
    setResolvingDeepLinkRepo(null);
    setActiveDetailRepo(null);
    setActiveReaderRepo(null);
    setCompareModalOpen(false);
    setActiveTabState(tab);

    const nextHash =
      tab === 'daily' && selectedDailyDateRef.current
        ? `#/daily/${selectedDailyDateRef.current}`
        : `#/${tab}`;
    lastBaseHashRef.current = nextHash;
    lastSyncedHashRef.current = nextHash;

    if (window.location.hash !== nextHash) {
      try {
        window.history.pushState({ gwTab: tab }, '', nextHash);
      } catch {
        // ignore history errors
      }
    }
  }, []);

  const setDailyDate = useCallback((date: string | null, pushHistory = true) => {
    setSelectedDailyDateState(date);
    const nextHash = date ? `#/daily/${date}` : '#/daily';
    if (activeTabRef.current === 'daily') {
      lastBaseHashRef.current = nextHash;
      if (!activeDetailRepoRef.current && !activeReaderRepoRef.current && window.location.hash !== nextHash) {
        try {
          if (pushHistory) {
            window.history.pushState({ gwTab: 'daily', date }, '', nextHash);
          } else {
            window.history.replaceState(window.history.state, '', nextHash);
          }
        } catch {
          // ignore
        }
      }
    }
  }, []);

  // Auto-restore GitHub session when PAT exists
  useEffect(() => {
    if (!githubToken) {
      verifiedTokenRef.current = null;
      setGithubUser(null);
      setGithubScopes([]);
      return;
    }
    if (verifiedTokenRef.current === githubToken) {
      return;
    }
    const controller = new AbortController();
    fetchCurrentUser(githubToken, controller.signal)
      .then(({ user, scopes }) => {
        if (!controller.signal.aborted) {
          verifiedTokenRef.current = githubToken;
          setGithubUser(user);
          setGithubScopes(scopes);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (err instanceof GitHubApiError && err.status === 401) {
          verifiedTokenRef.current = null;
          storage.setGitHubToken('');
          setGithubToken('');
          setGithubUser(null);
          setGithubScopes([]);
          showToast('GitHub PAT 已失效或过期，已自动清除，请重新登录', 'error');
        } else {
          setGithubUser(null);
          setGithubScopes([]);
        }
      });
    return () => {
      controller.abort();
    };
  }, [githubToken, showToast]);

  const retryGitHubAuth = useCallback(async () => {
    const token = githubTokenRef.current.trim();
    if (!token || retryingGitHubAuth) return;
    setRetryingGitHubAuth(true);
    try {
      const { user, scopes } = await fetchCurrentUser(token);
      verifiedTokenRef.current = token;
      setGithubUser(user);
      setGithubScopes(scopes);
      showToast(`GitHub 身份校验成功：@${user.login}`, 'success');
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 401) {
        verifiedTokenRef.current = null;
        storage.setGitHubToken('');
        setGithubToken('');
        setGithubUser(null);
        setGithubScopes([]);
        showToast('GitHub Token 已失效或过期，已自动清除，请重新登录', 'error');
      } else {
        showToast(err instanceof Error ? err.message : 'GitHub 校验失败，请检查网络连接', 'error');
      }
    } finally {
      setRetryingGitHubAuth(false);
    }
  }, [retryingGitHubAuth, showToast]);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      storage.saveSettings(next);
      return next;
    });
  }, []);

  const setTheme = useCallback(
    (theme: ThemeKind) => updateSettings({ theme }),
    [updateSettings],
  );

  const loginWithPat = useCallback(
    async (rawToken: string) => {
      const token = rawToken.trim();
      const { user, scopes } = await fetchCurrentUser(token);
      verifiedTokenRef.current = token;
      storage.setGitHubToken(token);
      setGithubToken(token);
      setGithubUser(user);
      setGithubScopes(scopes);

      const [starsRes, followingRes] = await Promise.allSettled([
        fetchMyStarredRepos(token, 100, undefined, 3),
        fetchMyFollowingLogins(token, 100),
      ]);

      if (starsRes.status === 'fulfilled') {
        const starredRepos = starsRes.value;
        cacheRepos(starredRepos);
        const existingLocal = storage.getStarredIds();
        const seen = new Set<string>();
        const mergedStars: string[] = [];
        for (const id of [...starredRepos.map((r) => r.id), ...existingLocal]) {
          const lower = id.toLowerCase();
          if (seen.has(lower)) continue;
          seen.add(lower);
          mergedStars.push(id);
        }
        storage.saveStarredIds(mergedStars);
        setStarredList(mergedStars);
      }

      if (followingRes.status === 'fulfilled') {
        const mergedFollowing = Array.from(
          new Set([...followingRes.value, ...storage.getFollowedLogins()]),
        );
        storage.saveFollowedLogins(mergedFollowing);
        setFollowedList(mergedFollowing);
      }

      showToast(`已登录 GitHub：@${user.login}`, 'success');
    },
    [cacheRepos, showToast],
  );

  const startGitHubOAuth = useCallback(
    async (overrideWorkerUrl?: string, overrideClientId?: string) => {
      const workerBaseUrl = (overrideWorkerUrl ?? effectiveOAuthWorkerUrl).trim().replace(/\/+$/, '');
      const clientId = (overrideClientId ?? effectiveOAuthClientId).trim();
      await startOAuthRedirect({
        workerBaseUrl,
        clientId: clientId || undefined,
        returnHash: window.location.hash || `#/${activeTab}`,
      });
    },
    [effectiveOAuthWorkerUrl, effectiveOAuthClientId, activeTab],
  );

  // Handle GitHub Web OAuth callback once on mount (guarded against React StrictMode double-mount)
  useEffect(() => {
    if (oauthCallbackHandledRef.current) return;
    oauthCallbackHandledRef.current = true;

    const result = consumeOAuthCallbackFromLocation();
    if (result.status === 'none') return;

    syncFromLocationHash();

    if (result.status === 'error') {
      showToast(result.message, 'error');
      return;
    }

    setOauthAuthenticating(true);
    void (async () => {
      try {
        const { accessToken } = await exchangeOAuthCode({
          workerBaseUrl: result.workerBaseUrl,
          code: result.code,
          redirectUri: result.redirectUri,
          codeVerifier: result.codeVerifier,
        });
        await loginWithPat(accessToken);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'GitHub OAuth 授权登录失败', 'error');
      } finally {
        setOauthAuthenticating(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const syncGitHubLibrary = useCallback(async () => {
    const token = githubTokenRef.current.trim();
    if (!token || syncingGitHubLibrary) return;
    setSyncingGitHubLibrary(true);
    try {
      const [starsRes, followingRes] = await Promise.allSettled([
        fetchMyStarredRepos(token, 100, undefined, 3),
        fetchMyFollowingLogins(token, 100),
      ]);
      let syncedStars = 0;
      let syncedFollowing = 0;
      if (starsRes.status === 'fulfilled') {
        const starredRepos = starsRes.value;
        syncedStars = starredRepos.length;
        cacheRepos(starredRepos);
        const existingLocal = storage.getStarredIds();
        const seen = new Set<string>();
        const mergedStars: string[] = [];
        for (const id of [...starredRepos.map((r) => r.id), ...existingLocal]) {
          const lower = id.toLowerCase();
          if (seen.has(lower)) continue;
          seen.add(lower);
          mergedStars.push(id);
        }
        storage.saveStarredIds(mergedStars);
        setStarredList(mergedStars);
      }
      if (followingRes.status === 'fulfilled') {
        syncedFollowing = followingRes.value.length;
        const mergedFollowing = Array.from(
          new Set([...followingRes.value, ...storage.getFollowedLogins()]),
        );
        storage.saveFollowedLogins(mergedFollowing);
        setFollowedList(mergedFollowing);
      }
      if (starsRes.status === 'rejected' && followingRes.status === 'rejected') {
        throw starsRes.reason instanceof Error ? starsRes.reason : new Error('同步 GitHub 数据失败');
      }
      showToast(`已同步 ${syncedStars} 个 Star 与 ${syncedFollowing} 位关注作者`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '同步 GitHub 数据失败', 'error');
    } finally {
      setSyncingGitHubLibrary(false);
    }
  }, [syncingGitHubLibrary, cacheRepos, showToast]);

  const logoutGitHub = useCallback(() => {
    verifiedTokenRef.current = null;
    storage.setGitHubToken('');
    setGithubToken('');
    setGithubUser(null);
    setGithubScopes([]);
    setRateLimit(null);
    showToast('已退出 GitHub 登录（本地收藏与笔记已保留）', 'info');
  }, [showToast]);

  const saveAiApiKey = useCallback((key: string) => {
    storage.setAiApiKey(key);
    setAiApiKey(key.trim());
  }, []);

  const getAiRuntimeConfig = useCallback((): AiRuntimeConfig => {
    const preset = AI_PROVIDER_PRESETS.find((p) => p.id === settings.aiPresetId);
    const today = getLocalDateKey();
    const usedToday = settings.aiTokenDate === today ? settings.aiTokensUsedToday : 0;
    const cfg: AiRuntimeConfig = {
      baseUrl: settings.aiBaseUrl,
      model: settings.aiModel,
      apiKey: aiApiKey,
      requiresKey: preset ? preset.requiresKey : true,
      usedTokens: usedToday,
      dailyBudget: settings.aiDailyTokenBudget,
      tokenDate: today,
      onTokensUsed: (delta: number) => {
        const safeDelta = Number.isFinite(delta) ? Math.max(0, Math.round(delta)) : 0;
        if (safeDelta <= 0) return;
        setSettings((prev) => {
          const curToday = getLocalDateKey();
          const base = prev.aiTokenDate === curToday ? prev.aiTokensUsedToday : 0;
          const next = { ...prev, aiTokenDate: curToday, aiTokensUsedToday: base + safeDelta };
          storage.saveSettings(next);
          return next;
        });
      },
    };
    return cfg;
  }, [settings, aiApiKey]);

  const trackInterest = useCallback(
    (repo: RepoItem, strength: number) => {
      if (settings.privacyDisableInterestTracking) return;
      setInterestEvidences((prev) => {
        const next = recordRepoInterest(prev, repo, strength);
        storage.saveInterestEvidences(next);
        return next;
      });
    },
    [settings.privacyDisableInterestTracking],
  );

  const starredIds = useMemo<Set<string>>(() => new CaseInsensitiveSet(starredList), [starredList]);
  const followedLogins = useMemo<Set<string>>(() => new CaseInsensitiveSet(followedList), [followedList]);
  const readLaterSet = useMemo<Set<string>>(() => new CaseInsensitiveSet(readLaterIds), [readLaterIds]);
  const readRepoIds = useMemo<Set<string>>(() => new CaseInsensitiveSet(readRepoList), [readRepoList]);
  const readRepoHistory = useMemo<string[]>(() => [...readRepoList].reverse(), [readRepoList]);
  const hiddenRepoIds = useMemo<Set<string>>(() => new CaseInsensitiveSet(hiddenRepoList), [hiddenRepoList]);
  const compareRepoSet = useMemo<Set<string>>(() => new CaseInsensitiveSet(compareRepoIds), [compareRepoIds]);
  const readReleaseKeys = useMemo<Set<string>>(() => new Set(readReleaseList), [readReleaseList]);

  const compareRepos = useMemo<RepoItem[]>(() => {
    return compareRepoIds.map((id) => {
      const cached = repoCache[id.toLowerCase()];
      if (cached) return cached;
      const [owner = 'github', name = id] = id.split('/');
      return {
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
        aspectHint: 1.05,
        htmlUrl: `https://github.com/${id}`,
      };
    });
  }, [compareRepoIds, repoCache]);

  const isReadLater = useCallback((repoId: string) => readLaterSet.has(repoId), [readLaterSet]);
  const isRepoRead = useCallback((repoId: string) => readRepoIds.has(repoId), [readRepoIds]);
  const isRepoHidden = useCallback((repoId: string) => hiddenRepoIds.has(repoId), [hiddenRepoIds]);
  const isInCompare = useCallback((repoId: string) => compareRepoSet.has(repoId), [compareRepoSet]);
  const isReleaseRead = useCallback(
    (repoId: string, tagName: string) => readReleaseKeys.has(`${repoId.toLowerCase()}@${tagName.toLowerCase()}`),
    [readReleaseKeys],
  );

  const clearReadHistory = useCallback(() => {
    storage.clearReadRepoIds();
    setReadRepoList([]);
    showToast('已清空本地浏览历史', 'info');
  }, [showToast]);

  const hideRepo = useCallback(
    (repo: RepoItem) => {
      cacheRepos([repo]);
      const lower = repo.id.toLowerCase();
      setHiddenRepoList((prev) => {
        if (prev.includes(lower)) return prev;
        const next = [lower, ...prev];
        storage.saveHiddenRepoIds(next);
        return next;
      });
      setActiveDetailRepo((cur) => (cur?.id.toLowerCase() === lower ? null : cur));
      showToast(`已隐藏 ${repo.id}，可在「我的 → 隐私与隐藏」随时恢复`, 'info');
    },
    [cacheRepos, showToast],
  );

  const unhideRepo = useCallback(
    (repoId: string) => {
      const lower = repoId.toLowerCase();
      setHiddenRepoList((prev) => {
        const next = prev.filter((id) => id !== lower);
        storage.saveHiddenRepoIds(next);
        return next;
      });
      showToast(`已恢复展示 ${repoId}`, 'success');
    },
    [showToast],
  );

  const clearHiddenRepos = useCallback(() => {
    storage.saveHiddenRepoIds([]);
    setHiddenRepoList([]);
    showToast('已清空全部隐藏仓库记录', 'info');
  }, [showToast]);

  const toggleCompareRepo = useCallback(
    (repo: RepoItem) => {
      cacheRepos([repo]);
      const lower = repo.id.toLowerCase();
      setCompareRepoIds((prev) => {
        const exists = prev.some((id) => id.toLowerCase() === lower);
        if (exists) {
          const next = prev.filter((id) => id.toLowerCase() !== lower);
          storage.saveCompareRepoIds(next);
          return next;
        }
        if (prev.length >= MAX_COMPARE_REPOS) {
          showToast(`对比台最多同时对比 ${MAX_COMPARE_REPOS} 个仓库，请先移除一个`, 'info');
          return prev;
        }
        const next = [...prev, repo.id];
        storage.saveCompareRepoIds(next);
        showToast(
          next.length >= 2
            ? `已加入对比台 (${next.length}/${MAX_COMPARE_REPOS})，点击底部「开始对比」查看矩阵`
            : `已加入对比台 (${next.length}/${MAX_COMPARE_REPOS})，再选 1 个即可对比`,
          'success',
        );
        return next;
      });
    },
    [cacheRepos, showToast],
  );

  const clearCompareRepos = useCallback(() => {
    storage.saveCompareRepoIds([]);
    setCompareRepoIds([]);
    setCompareModalOpen(false);
  }, []);

  const openCompareModal = useCallback(() => {
    const hadRepoRoute = parseHashRoute(window.location.hash).kind === 'repo';
    setActiveDetailRepo(null);
    setActiveReaderRepo(null);
    setCompareModalOpen(true);
    if (hadRepoRoute) {
      const base = lastBaseHashRef.current || '#/discover';
      lastSyncedHashRef.current = base;
      try {
        window.history.replaceState(null, '', base);
      } catch {
        // ignore
      }
    }
  }, []);

  const closeCompareModal = useCallback(() => {
    setCompareModalOpen(false);
    const route = parseHashRoute(window.location.hash);
    if (route.kind === 'compare') {
      const base = lastBaseHashRef.current || '#/discover';
      lastSyncedHashRef.current = base;
      try {
        window.history.replaceState(null, '', base);
      } catch {
        // ignore
      }
    }
  }, []);

  const markReleaseRead = useCallback((repoId: string, tagName: string) => {
    const key = `${repoId.toLowerCase()}@${tagName.toLowerCase()}`;
    setReadReleaseList((prev) => {
      if (prev.includes(key)) return prev;
      const next = [...prev, key].slice(-300);
      storage.saveReadReleaseKeys(next);
      return next;
    });
  }, []);

  const markAllReleasesRead = useCallback(
    (items: ReleaseRadarItem[]) => {
      if (items.length === 0) return;
      setReadReleaseList((prev) => {
        const merged = new Set(prev);
        for (const r of items) {
          merged.add(`${r.repoId.toLowerCase()}@${r.tagName.toLowerCase()}`);
        }
        const next = Array.from(merged).slice(-300);
        storage.saveReadReleaseKeys(next);
        return next;
      });
      showToast('已将当前 Release 动态全部标记为已读', 'success');
    },
    [showToast],
  );

  const isRepoInCollection = useCallback(
    (collectionId: string, repoId: string) => {
      const col = collections.find((c) => c.id === collectionId);
      if (!col) return false;
      const lower = repoId.toLowerCase();
      return col.repoIds.some((id) => id.toLowerCase() === lower);
    },
    [collections],
  );

  const getRepoNote = useCallback(
    (repoId: string) => {
      const lower = repoId.toLowerCase();
      return notes[lower] ?? notes[repoId];
    },
    [notes],
  );

  const toggleStar = useCallback(
    async (repo: RepoItem) => {
      const lower = repo.id.toLowerCase();
      if (starringInFlightRef.current.has(lower)) return;
      starringInFlightRef.current.add(lower);

      try {
        const willStar = !starredListRef.current.some((id) => id.toLowerCase() === lower);
        cacheRepos([repo]);

        setStarredList((prev) => {
          const filtered = prev.filter((id) => id.toLowerCase() !== lower);
          const next = willStar ? [repo.id, ...filtered] : filtered;
          storage.saveStarredIds(next);
          return next;
        });

        if (willStar) trackInterest(repo, 3.0);

        if (githubToken) {
          try {
            await setGitHubStar(repo.id, willStar, githubToken);
            showToast(willStar ? `已在 GitHub Star ${repo.id}` : `已取消 Star ${repo.id}`, 'success');
          } catch (err) {
            setStarredList((prev) => {
              const filtered = prev.filter((id) => id.toLowerCase() !== lower);
              const rolledBack = willStar ? filtered : [repo.id, ...filtered];
              storage.saveStarredIds(rolledBack);
              return rolledBack;
            });
            showToast(err instanceof Error ? err.message : 'GitHub Star 同步失败', 'error');
          }
        } else {
          showToast(
            willStar ? `已本地标星 ${repo.name}（登录 PAT 可同步 GitHub）` : `已取消标星 ${repo.name}`,
            'info',
          );
        }
      } finally {
        starringInFlightRef.current.delete(lower);
      }
    },
    [githubToken, cacheRepos, trackInterest, showToast],
  );

  const toggleFollow = useCallback(
    async (login: string) => {
      const lower = login.trim().toLowerCase();
      if (!lower || followingInFlightRef.current.has(lower)) return;
      followingInFlightRef.current.add(lower);

      try {
        const willFollow = !followedListRef.current.some((l) => l.toLowerCase() === lower);

        setFollowedList((prev) => {
          const filtered = prev.filter((l) => l.toLowerCase() !== lower);
          const next = willFollow ? [lower, ...filtered] : filtered;
          storage.saveFollowedLogins(next);
          return next;
        });

        if (githubToken) {
          try {
            await setGitHubFollow(login, willFollow, githubToken);
            showToast(willFollow ? `已关注 @${login}` : `已取消关注 @${login}`, 'success');
          } catch (err) {
            setFollowedList((prev) => {
              const filtered = prev.filter((l) => l.toLowerCase() !== lower);
              const rolledBack = willFollow ? filtered : [lower, ...filtered];
              storage.saveFollowedLogins(rolledBack);
              return rolledBack;
            });
            showToast(err instanceof Error ? err.message : 'GitHub Follow 同步失败', 'error');
          }
        } else {
          showToast(willFollow ? `已本地关注 @${login}` : `已取消关注 @${login}`, 'info');
        }
      } finally {
        followingInFlightRef.current.delete(lower);
      }
    },
    [githubToken, showToast],
  );

  const toggleReadLater = useCallback(
    (repo: RepoItem) => {
      cacheRepos([repo]);
      const lower = repo.id.toLowerCase();
      const existed = readLaterIdsRef.current.some((id) => id.toLowerCase() === lower);
      setReadLaterIds((prev) => {
        const filtered = prev.filter((id) => id.toLowerCase() !== lower);
        const next = existed ? filtered : [repo.id, ...filtered];
        storage.saveReadLaterIds(next);
        return next;
      });
      if (!existed) trackInterest(repo, 2.5);
      showToast(existed ? `已从稍后读移除 ${repo.name}` : `已加入稍后读：${repo.name}`, 'info');
    },
    [cacheRepos, trackInterest, showToast],
  );

  const createCollection = useCallback((name: string): LocalCollection => {
    const col: LocalCollection = {
      id: `col_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: name.trim(),
      repoIds: [],
      createdAt: new Date().toISOString(),
    };
    setCollections((prev) => {
      const next = [col, ...prev];
      storage.saveCollections(next);
      return next;
    });
    return col;
  }, []);

  const deleteCollection = useCallback((id: string) => {
    setCollections((prev) => {
      const next = prev.filter((c) => c.id !== id);
      storage.saveCollections(next);
      return next;
    });
  }, []);

  const renameCollection = useCallback((id: string, name: string) => {
    const clean = name.trim();
    if (!clean) return;
    setCollections((prev) => {
      const next = prev.map((c) => (c.id === id ? { ...c, name: clean } : c));
      storage.saveCollections(next);
      return next;
    });
  }, []);

  const toggleRepoInCollection = useCallback(
    (collectionId: string, repo: RepoItem) => {
      cacheRepos([repo]);
      const lower = repo.id.toLowerCase();
      setCollections((prev) => {
        const next = prev.map((c) => {
          if (c.id !== collectionId) return c;
          const exists = c.repoIds.some((id) => id.toLowerCase() === lower);
          return {
            ...c,
            repoIds: exists
              ? c.repoIds.filter((id) => id.toLowerCase() !== lower)
              : [repo.id, ...c.repoIds],
          };
        });
        storage.saveCollections(next);
        return next;
      });
    },
    [cacheRepos],
  );

  const removeRepoFromCollection = useCallback((collectionId: string, repoId: string) => {
    const lower = repoId.trim().toLowerCase();
    if (!lower) return;
    setCollections((prev) => {
      const next = prev.map((c) =>
        c.id === collectionId
          ? { ...c, repoIds: c.repoIds.filter((rid) => rid.toLowerCase() !== lower) }
          : c,
      );
      storage.saveCollections(next);
      return next;
    });
  }, []);

  const saveNote = useCallback(
    (repo: RepoItem, content: string) => {
      cacheRepos([repo]);
      const key = repo.id.toLowerCase();
      let persisted = true;
      setNotes((prev) => {
        const next: Record<string, { content: string; updatedAt: number }> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (k.toLowerCase() !== key) {
            next[k.toLowerCase()] = v;
          }
        }
        if (content.trim()) {
          next[key] = { content, updatedAt: Date.now() };
        }
        persisted = storage.saveNotes(next);
        return next;
      });
      if (persisted) {
        showToast('本地私密笔记已保存', 'success');
      } else {
        showToast('浏览器本地存储空间不足，笔记未能持久化，请先清理离线 README 缓存', 'error');
      }
    },
    [cacheRepos, showToast],
  );

  const getRepoTags = useCallback(
    (repoId: string) => {
      const key = repoId.trim().toLowerCase();
      return repoTags[key] ?? [];
    },
    [repoTags],
  );

  const addRepoTag = useCallback(
    (repoId: string, rawTag: string) => {
      const key = repoId.trim().toLowerCase();
      const clean = rawTag.trim().replace(/^#+/, '').trim().slice(0, 24);
      if (!key || !clean) return;
      const cur = repoTags[key] ?? [];
      if (cur.some((t) => t.toLowerCase() === clean.toLowerCase())) {
        showToast(`标签 #${clean} 已存在`, 'info');
        return;
      }
      if (cur.length >= 8) {
        showToast('每个仓库最多添加 8 个自定义标签', 'info');
        return;
      }
      const next = { ...repoTags, [key]: [...cur, clean] };
      const saved = storage.saveRepoTags(next);
      setRepoTagsState(saved ? storage.getRepoTags() : next);
    },
    [repoTags, showToast],
  );

  const removeRepoTag = useCallback(
    (repoId: string, tag: string) => {
      const key = repoId.trim().toLowerCase();
      const lowerTag = tag.trim().toLowerCase();
      if (!key || !lowerTag) return;
      const cur = repoTags[key];
      if (!cur) return;
      const nextTags = cur.filter((t) => t.toLowerCase() !== lowerTag);
      if (nextTags.length === 0) {
        const next = { ...repoTags };
        delete next[key];
        storage.saveRepoTags(next);
        setRepoTagsState(storage.getRepoTags());
      } else {
        const next = { ...repoTags, [key]: nextTags };
        storage.saveRepoTags(next);
        setRepoTagsState(storage.getRepoTags());
      }
    },
    [repoTags],
  );

  const addCustomChannel = useCallback(
    (rule: Omit<CustomChannelRule, 'id' | 'createdAt'>): CustomChannelRule => {
      const item: CustomChannelRule = {
        ...rule,
        id: `ch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        createdAt: new Date().toISOString(),
      };
      setCustomChannels((prev) => {
        const next = [item, ...prev];
        storage.saveCustomChannels(next);
        return next;
      });
      showToast(`已创建频道「${item.name}」`, 'success');
      return item;
    },
    [showToast],
  );

  const removeCustomChannel = useCallback((id: string) => {
    setCustomChannels((prev) => {
      const next = prev.filter((c) => c.id !== id);
      storage.saveCustomChannels(next);
      return next;
    });
  }, []);

  const toggleStackSubscription = useCallback((stackId: string) => {
    setSettings((prev) => {
      const cur = prev.subscribedStacks;
      const exists = cur.includes(stackId);
      const nextStacks = exists ? cur.filter((s) => s !== stackId) : [...cur, stackId];
      const next = { ...prev, subscribedStacks: nextStacks };
      storage.saveSettings(next);
      return next;
    });
  }, []);

  const toggleInterestBlock = useCallback((key: string) => {
    setInterestEvidences((prev) => {
      const next = prev.map((e) => (e.key === key ? { ...e, blocked: !e.blocked } : e));
      storage.saveInterestEvidences(next);
      return next;
    });
  }, []);

  const clearInterestProfile = useCallback(() => {
    setInterestEvidences([]);
    storage.saveInterestEvidences([]);
    showToast('已彻底清空本地兴趣画像', 'info');
  }, [showToast]);

  const togglePinRadarRepo = useCallback((repoId: string) => {
    setPinnedRadarRepos((prev) => {
      const exists = prev.some((id) => id.toLowerCase() === repoId.toLowerCase());
      const next = exists
        ? prev.filter((id) => id.toLowerCase() !== repoId.toLowerCase())
        : [repoId, ...prev];
      storage.savePinnedRadarRepos(next);
      return next;
    });
  }, []);

  const toggleMuteRadarRepo = useCallback((repoId: string) => {
    const lower = repoId.toLowerCase();
    setMutedRadarRepos((prev) => {
      const exists = prev.includes(lower);
      const next = exists ? prev.filter((id) => id !== lower) : [lower, ...prev];
      storage.saveMutedRadarRepos(next);
      return next;
    });
  }, []);

  const setCachedReleases = useCallback((items: ReleaseRadarItem[]) => {
    storage.saveCachedReleases(items);
    setCachedReleasesState(storage.getCachedReleases());
  }, []);

  const saveOfflineReadme = useCallback((entry: OfflineReadmeCache) => {
    const result = storage.saveOfflineReadme(entry);
    setOfflineReadmes(storage.getOfflineReadmes());
    return result;
  }, []);

  const deleteOfflineReadme = useCallback(
    (repoId: string) => {
      const next = storage.removeOfflineReadme(repoId);
      setOfflineReadmes(next);
      showToast(`已删除 ${repoId} 离线缓存`, 'info');
    },
    [showToast],
  );

  const clearOfflineReadmes = useCallback(() => {
    storage.clearOfflineReadmes();
    setOfflineReadmes({});
    showToast('已清空全部离线 README 缓存', 'info');
  }, [showToast]);

  const importBackupData = useCallback(
    (backup: GitWanBackupV1, mode: 'replace' | 'merge' = 'replace') => {
      const mergeIdsCI = (a: string[], b: string[]): string[] => {
        const seen = new Set<string>();
        const out: string[] = [];
        for (const id of [...a, ...b]) {
          if (typeof id !== 'string') continue;
          const clean = id.trim();
          if (!clean) continue;
          const lower = clean.toLowerCase();
          if (seen.has(lower)) continue;
          seen.add(lower);
          out.push(clean);
        }
        return out;
      };

      if (mode === 'merge') {
        const curCols = storage.getCollections();
        const byName = new Map(curCols.map((c) => [c.name.toLowerCase(), { ...c, repoIds: [...c.repoIds] }]));
        for (const incoming of backup.collections) {
          const existing = byName.get(incoming.name.toLowerCase());
          if (existing) {
            existing.repoIds = mergeIdsCI(existing.repoIds, incoming.repoIds);
          } else {
            byName.set(incoming.name.toLowerCase(), incoming);
          }
        }
        storage.saveCollections(Array.from(byName.values()));
        setCollections(storage.getCollections());

        storage.saveReadLaterIds([...backup.readLaterIds, ...storage.getReadLaterIds()]);
        setReadLaterIds(storage.getReadLaterIds());

        // Notes collide by repo id: always keep whichever side has the newer updatedAt
        const mergedNotes = mergeNotesByUpdatedAt(storage.getNotes(), backup.notes ?? {});
        storage.saveNotes(mergedNotes);
        setNotes(storage.getNotes());

        const curChannels = storage.getCustomChannels();
        const seenCh = new Set(curChannels.map((c) => c.name.toLowerCase()));
        const mergedChannels = [
          ...curChannels,
          ...backup.customChannels.filter((c) => !seenCh.has(c.name.toLowerCase())),
        ];
        storage.saveCustomChannels(mergedChannels);
        setCustomChannels(storage.getCustomChannels());

        storage.savePinnedRadarRepos([...backup.radarPinned, ...storage.getPinnedRadarRepos()]);
        setPinnedRadarRepos(storage.getPinnedRadarRepos());

        storage.saveMutedRadarRepos([...backup.radarMuted, ...storage.getMutedRadarRepos()]);
        setMutedRadarRepos(storage.getMutedRadarRepos());

        storage.saveFollowedLogins([...backup.followedLogins, ...storage.getFollowedLogins()]);
        setFollowedList(storage.getFollowedLogins());

        storage.saveHiddenRepoIds([...(backup.hiddenRepoIds ?? []), ...storage.getHiddenRepoIds()]);
        setHiddenRepoList(storage.getHiddenRepoIds());

        if (Array.isArray(backup.starredIds)) {
          const mergedStars = mergeIdsCI(storage.getStarredIds(), backup.starredIds);
          storage.saveStarredIds(mergedStars);
          setStarredList(storage.getStarredIds());
        }

        if (backup.repoTags !== undefined) {
          const mergedTags: Record<string, string[]> = { ...storage.getRepoTags() };
          for (const [rawKey, tags] of Object.entries(backup.repoTags ?? {})) {
            const key = rawKey.trim().toLowerCase();
            if (!key || !Array.isArray(tags)) continue;
            mergedTags[key] = [...(mergedTags[key] ?? []), ...tags];
          }
          storage.saveRepoTags(mergedTags);
          setRepoTagsState(storage.getRepoTags());
        }
      } else {
        storage.saveCollections(backup.collections);
        setCollections(storage.getCollections());

        storage.saveReadLaterIds(backup.readLaterIds);
        setReadLaterIds(storage.getReadLaterIds());

        storage.saveNotes(backup.notes);
        setNotes(storage.getNotes());

        storage.saveCustomChannels(backup.customChannels);
        setCustomChannels(storage.getCustomChannels());

        storage.savePinnedRadarRepos(backup.radarPinned);
        setPinnedRadarRepos(storage.getPinnedRadarRepos());

        storage.saveMutedRadarRepos(backup.radarMuted);
        setMutedRadarRepos(storage.getMutedRadarRepos());

        storage.saveFollowedLogins(backup.followedLogins);
        setFollowedList(storage.getFollowedLogins());

        storage.saveHiddenRepoIds(backup.hiddenRepoIds ?? []);
        setHiddenRepoList(storage.getHiddenRepoIds());

        if (Array.isArray(backup.starredIds)) {
          storage.saveStarredIds(backup.starredIds);
          setStarredList(storage.getStarredIds());
        }

        if (backup.repoTags !== undefined) {
          storage.saveRepoTags(backup.repoTags);
          setRepoTagsState(storage.getRepoTags());
        }
      }

      setInterestEvidences((prev) => {
        const incomingList = normalizeBlockedTopics(backup.blockedTopics);
        const incomingBlocks = new Set(incomingList);
        const byKey = new Map<string, InterestEvidence>();
        for (const e of prev) {
          const lower = e.key.toLowerCase();
          byKey.set(lower, {
            ...e,
            key: lower,
            blocked: mode === 'replace' ? incomingBlocks.has(lower) : Boolean(e.blocked),
          });
        }
        for (const key of incomingList) {
          const existing = byKey.get(key);
          if (existing) {
            existing.blocked = true;
          } else {
            byKey.set(key, {
              key,
              label: key.replace(/^(topic|lang|cat):/i, ''),
              weight: 1,
              sourceRepos: [],
              updatedAt: Date.now(),
              blocked: true,
            });
          }
        }
        const next = Array.from(byKey.values());
        storage.saveInterestEvidences(next);
        return next;
      });

      const currentSettings = storage.getSettings();
      const nextSubscribedStacks = mergeSubscribedStacks(
        currentSettings.subscribedStacks,
        backup.subscribedStacks,
        mode,
      );

      setSettings((prev) => {
        const next: AppSettings = {
          ...prev,
          ...(backup.settings as Partial<AppSettings>),
          subscribedStacks: nextSubscribedStacks,
        };
        if (next.customDataBaseUrl !== prev.customDataBaseUrl) {
          clearStaticFeedCache();
        }
        storage.saveSettings(next);
        return next;
      });
    },
    [],
  );

  const isStubRepo = (repo: RepoItem): boolean =>
    (repo.category === 'local' || repo.category === 'radar') &&
    repo.stars === 0 &&
    !repo.desc &&
    !repo.pushedAt;

  const hydrateIfStub = useCallback(
    (repo: RepoItem, target: 'detail' | 'reader') => {
      if (!isStubRepo(repo)) return;
      void fetchRepoDetail(repo.id, githubTokenRef.current)
        .then((fetched) => {
          cacheRepos([fetched]);
          if (target === 'detail') {
            setActiveDetailRepo((cur) => (cur?.id.toLowerCase() === fetched.id.toLowerCase() ? fetched : cur));
          } else {
            setActiveReaderRepo((cur) => (cur?.id.toLowerCase() === fetched.id.toLowerCase() ? fetched : cur));
          }
        })
        .catch(() => {
          // Keep stub gracefully if offline / rate-limited
        });
    },
    [cacheRepos],
  );

  const openRepoDetail = useCallback(
    (repo: RepoItem) => {
      const stub = isStubRepo(repo);
      const hadOpenModal = Boolean(activeDetailRepoRef.current || activeReaderRepoRef.current);
      if (!stub) {
        cacheRepos([repo]);
        trackInterest(repo, 1.0);
      }
      setReadRepoList(storage.markRepoRead(repo.id));
      setActiveReaderRepo(null);
      setActiveDetailRepo(repo);
      if (stub) hydrateIfStub(repo, 'detail');

      const nextHash = `#/repo/${repo.id}`;
      lastSyncedHashRef.current = nextHash;
      if (window.location.hash !== nextHash || hadOpenModal) {
        try {
          const existingState = window.history.state as
            | { gwModal?: string; baseHash?: string }
            | null;
          const hasUnderlyingBase =
            !hadOpenModal ||
            existingState?.gwModal === 'detail' ||
            existingState?.gwModal === 'readme';
          const baseHash = existingState?.baseHash || lastBaseHashRef.current;
          if (hadOpenModal) {
            window.history.replaceState(
              hasUnderlyingBase ? { gwModal: 'detail', baseHash } : null,
              '',
              nextHash,
            );
          } else {
            window.history.pushState({ gwModal: 'detail', baseHash }, '', nextHash);
          }
        } catch {
          // ignore
        }
      }
    },
    [cacheRepos, trackInterest, hydrateIfStub],
  );

  const closeRepoDetail = useCallback(() => {
    setActiveDetailRepo(null);
    const route = parseHashRoute(window.location.hash);
    if (route.kind === 'repo' && route.mode === 'detail') {
      const state = window.history.state as { gwModal?: string } | null;
      if (state?.gwModal === 'detail') {
        window.history.back();
      } else {
        const base = lastBaseHashRef.current || '#/discover';
        lastSyncedHashRef.current = base;
        try {
          window.history.replaceState(null, '', base);
        } catch {
          // ignore
        }
      }
    }
  }, []);

  const openReadmeReader = useCallback(
    (repo: RepoItem) => {
      const stub = isStubRepo(repo);
      const hadReaderOpen = Boolean(activeReaderRepoRef.current);
      if (!stub) {
        cacheRepos([repo]);
        trackInterest(repo, 2.5);
      }
      setReadRepoList(storage.markRepoRead(repo.id));
      setActiveReaderRepo(repo);
      if (stub) hydrateIfStub(repo, 'reader');

      const nextHash = `#/repo/${repo.id}/readme`;
      lastSyncedHashRef.current = nextHash;
      if (window.location.hash !== nextHash || hadReaderOpen) {
        try {
          const existingState = window.history.state as
            | { gwModal?: string; baseHash?: string }
            | null;
          const hasUnderlyingBase =
            !hadReaderOpen ||
            existingState?.gwModal === 'detail' ||
            existingState?.gwModal === 'readme';
          const baseHash = existingState?.baseHash || lastBaseHashRef.current;
          if (hadReaderOpen) {
            window.history.replaceState(
              hasUnderlyingBase ? { gwModal: 'readme', baseHash } : null,
              '',
              nextHash,
            );
          } else {
            window.history.pushState({ gwModal: 'readme', baseHash }, '', nextHash);
          }
        } catch {
          // ignore
        }
      }
    },
    [cacheRepos, trackInterest, hydrateIfStub],
  );

  const closeReadmeReader = useCallback(() => {
    setActiveReaderRepo(null);
    const route = parseHashRoute(window.location.hash);
    if (route.kind === 'repo' && route.mode === 'readme') {
      const state = window.history.state as { gwModal?: string } | null;
      if (state?.gwModal === 'readme') {
        window.history.back();
      } else if (activeDetailRepoRef.current) {
        const detailHash = `#/repo/${activeDetailRepoRef.current.id}`;
        lastSyncedHashRef.current = detailHash;
        try {
          window.history.replaceState(null, '', detailHash);
        } catch {
          // ignore
        }
      } else {
        const base = lastBaseHashRef.current || '#/discover';
        lastSyncedHashRef.current = base;
        try {
          window.history.replaceState(null, '', base);
        } catch {
          // ignore
        }
      }
    }
  }, []);

  const jumpToTopicSearch = useCallback(
    (topic: string) => {
      if (activeDetailRepoRef.current || activeReaderRepoRef.current) {
        skipScrollRestoreRef.current = true;
      }
      setActiveDetailRepo(null);
      setActiveReaderRepo(null);
      setPendingTopicSearch(topic);
      setActiveTabState('discover');
      lastBaseHashRef.current = '#/discover';
      if (window.location.hash !== '#/discover') {
        try {
          window.history.pushState({ gwTab: 'discover' }, '', '#/discover');
        } catch {
          // ignore
        }
      }
      if (!activeDetailRepoRef.current && !activeReaderRepoRef.current) {
        window.scrollTo(0, 0);
      }
    },
    [],
  );

  const consumePendingTopicSearch = useCallback(() => {
    const val = pendingTopicSearch;
    setPendingTopicSearch(null);
    return val;
  }, [pendingTopicSearch]);

  const jumpToDiscoverChannel = useCallback(
    (channelId: string) => {
      if (activeDetailRepoRef.current || activeReaderRepoRef.current) {
        skipScrollRestoreRef.current = true;
      }
      setActiveDetailRepo(null);
      setActiveReaderRepo(null);
      setPendingDiscoverAction({ channel: channelId });
      setActiveTab('discover');
    },
    [setActiveTab],
  );

  const jumpToAiExplore = useCallback(() => {
    if (activeDetailRepoRef.current || activeReaderRepoRef.current) {
      skipScrollRestoreRef.current = true;
    }
    setActiveDetailRepo(null);
    setActiveReaderRepo(null);
    setPendingDiscoverAction({ aiExplore: true });
    setActiveTab('discover');
  }, [setActiveTab]);

  const consumePendingDiscoverAction = useCallback(() => {
    const val = pendingDiscoverAction;
    setPendingDiscoverAction(null);
    return val;
  }, [pendingDiscoverAction]);

  const jumpToProfileAction = useCallback(
    (action: {
      tab?: 'starred' | 'readLater' | 'collections' | 'notes' | 'offline' | 'history' | 'tags';
      collectionId?: string;
    }) => {
      setPendingProfileAction(action);
      setActiveTab('profile');
    },
    [setActiveTab],
  );

  const consumePendingProfileAction = useCallback(() => {
    const val = pendingProfileAction;
    setPendingProfileAction(null);
    return val;
  }, [pendingProfileAction]);

  const value = useMemo<AppContextValue>(
    () => ({
      activeTab,
      setActiveTab,
      selectedDailyDate,
      setDailyDate,
      resolvingDeepLinkRepo,
      settings,
      updateSettings,
      setTheme,
      githubToken,
      githubUser,
      githubScopes,
      rateLimit,
      oauthAuthenticating,
      retryingGitHubAuth,
      effectiveOAuthWorkerUrl,
      effectiveOAuthClientId,
      startGitHubOAuth,
      loginWithPat,
      retryGitHubAuth,
      syncGitHubLibrary,
      syncingGitHubLibrary,
      logoutGitHub,
      aiApiKey,
      saveAiApiKey,
      getAiRuntimeConfig,
      repoCache,
      cacheRepos,
      starredIds,
      toggleStar,
      followedLogins,
      toggleFollow,
      readLaterIds,
      isReadLater,
      toggleReadLater,
      readRepoIds,
      readRepoHistory,
      isRepoRead,
      clearReadHistory,
      hiddenRepoIds,
      hiddenRepoList,
      isRepoHidden,
      hideRepo,
      unhideRepo,
      clearHiddenRepos,
      compareRepoIds,
      compareRepos,
      isInCompare,
      toggleCompareRepo,
      clearCompareRepos,
      compareModalOpen,
      openCompareModal,
      closeCompareModal,
      readReleaseKeys,
      isReleaseRead,
      markReleaseRead,
      markAllReleasesRead,
      collections,
      isRepoInCollection,
      createCollection,
      deleteCollection,
      renameCollection,
      toggleRepoInCollection,
      removeRepoFromCollection,
      notes,
      getRepoNote,
      saveNote,
      repoTags,
      getRepoTags,
      addRepoTag,
      removeRepoTag,
      customChannels,
      addCustomChannel,
      removeCustomChannel,
      toggleStackSubscription,
      interestEvidences,
      trackInterest,
      toggleInterestBlock,
      clearInterestProfile,
      pinnedRadarRepos,
      mutedRadarRepos,
      togglePinRadarRepo,
      toggleMuteRadarRepo,
      cachedReleases,
      setCachedReleases,
      offlineReadmes,
      saveOfflineReadme,
      deleteOfflineReadme,
      clearOfflineReadmes,
      importBackupData,
      activeDetailRepo,
      openRepoDetail,
      closeRepoDetail,
      activeReaderRepo,
      openReadmeReader,
      closeReadmeReader,
      pendingTopicSearch,
      jumpToTopicSearch,
      consumePendingTopicSearch,
      pendingDiscoverAction,
      jumpToDiscoverChannel,
      jumpToAiExplore,
      consumePendingDiscoverAction,
      pendingProfileAction,
      jumpToProfileAction,
      consumePendingProfileAction,
      showToast,
    }),
    [
      activeTab,
      setActiveTab,
      selectedDailyDate,
      setDailyDate,
      resolvingDeepLinkRepo,
      settings,
      updateSettings,
      setTheme,
      githubToken,
      githubUser,
      githubScopes,
      rateLimit,
      oauthAuthenticating,
      retryingGitHubAuth,
      effectiveOAuthWorkerUrl,
      effectiveOAuthClientId,
      startGitHubOAuth,
      loginWithPat,
      retryGitHubAuth,
      syncGitHubLibrary,
      syncingGitHubLibrary,
      logoutGitHub,
      aiApiKey,
      saveAiApiKey,
      getAiRuntimeConfig,
      repoCache,
      cacheRepos,
      starredIds,
      toggleStar,
      followedLogins,
      toggleFollow,
      readLaterIds,
      isReadLater,
      toggleReadLater,
      readRepoIds,
      readRepoHistory,
      isRepoRead,
      clearReadHistory,
      hiddenRepoIds,
      hiddenRepoList,
      isRepoHidden,
      hideRepo,
      unhideRepo,
      clearHiddenRepos,
      compareRepoIds,
      compareRepos,
      isInCompare,
      toggleCompareRepo,
      clearCompareRepos,
      compareModalOpen,
      openCompareModal,
      closeCompareModal,
      readReleaseKeys,
      isReleaseRead,
      markReleaseRead,
      markAllReleasesRead,
      collections,
      isRepoInCollection,
      createCollection,
      deleteCollection,
      renameCollection,
      toggleRepoInCollection,
      removeRepoFromCollection,
      notes,
      getRepoNote,
      saveNote,
      repoTags,
      getRepoTags,
      addRepoTag,
      removeRepoTag,
      customChannels,
      addCustomChannel,
      removeCustomChannel,
      toggleStackSubscription,
      interestEvidences,
      trackInterest,
      toggleInterestBlock,
      clearInterestProfile,
      pinnedRadarRepos,
      mutedRadarRepos,
      togglePinRadarRepo,
      toggleMuteRadarRepo,
      cachedReleases,
      setCachedReleases,
      offlineReadmes,
      saveOfflineReadme,
      deleteOfflineReadme,
      clearOfflineReadmes,
      importBackupData,
      activeDetailRepo,
      openRepoDetail,
      closeRepoDetail,
      activeReaderRepo,
      openReadmeReader,
      closeReadmeReader,
      pendingTopicSearch,
      jumpToTopicSearch,
      consumePendingTopicSearch,
      pendingDiscoverAction,
      jumpToDiscoverChannel,
      jumpToAiExplore,
      consumePendingDiscoverAction,
      pendingProfileAction,
      jumpToProfileAction,
      consumePendingProfileAction,
      showToast,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
