import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import {
  BookOpenText,
  Command,
  Compass,
  Download,
  Github,
  Loader2,
  LogIn,
  Moon,
  Newspaper,
  Radar,
  Sun,
  User,
  WifiOff,
} from 'lucide-react';
import type { ActiveTab, ThemeKind } from './types/gitwan';
import { REPO_GITHUB_URL, REPO_RELEASES_URL, rewriteImageUrl } from './lib/constants';
import { isSafeHttpUrl } from './lib/urlSafety';
import { AppProvider, useApp } from './context/AppContext';
import { ToastProvider, useToastState } from './context/ToastContext';
import { AppLogo } from './components/AppLogo';
import { CompareTray } from './components/CompareTray';
import { ErrorBoundary } from './components/ErrorBoundary';
import { DiscoverPage } from './pages/DiscoverPage';

const DailyPage = lazy(() =>
  import('./pages/DailyPage').then((m) => ({ default: m.DailyPage })),
);
const SubscribePage = lazy(() =>
  import('./pages/SubscribePage').then((m) => ({ default: m.SubscribePage })),
);
const ProfilePage = lazy(() =>
  import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })),
);
const RepoDetailModal = lazy(() =>
  import('./components/RepoDetailModal').then((m) => ({ default: m.RepoDetailModal })),
);
const RepoCompareModal = lazy(() =>
  import('./components/RepoCompareModal').then((m) => ({ default: m.RepoCompareModal })),
);
const ReadmeReaderModal = lazy(() =>
  import('./components/ReadmeReaderModal').then((m) => ({ default: m.ReadmeReaderModal })),
);
const CommandPalette = lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette })),
);
const ShortcutsHelpModal = lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.ShortcutsHelpModal })),
);

function TabFallback() {
  return (
    <div className="flex min-h-[45vh] items-center justify-center">
      <div
        className="inline-flex items-center gap-2 rounded-2xl border px-4 py-2.5 text-xs font-semibold"
        style={{
          backgroundColor: 'var(--gw-card)',
          borderColor: 'var(--gw-border)',
          color: 'var(--gw-ink-muted)',
        }}
      >
        <Loader2 className="h-4 w-4 animate-spin" style={{ color: 'var(--gw-accent)' }} />
        正在加载页面…
      </div>
    </div>
  );
}

const NAV_ITEMS: Array<{ id: ActiveTab; label: string; icon: typeof Compass }> = [
  { id: 'discover', label: '发现', icon: Compass },
  { id: 'daily', label: '早报', icon: Newspaper },
  { id: 'subscribe', label: '订阅', icon: Radar },
  { id: 'profile', label: '我的', icon: User },
];

const THEME_CYCLE: ThemeKind[] = ['dark', 'light', 'sepia'];
const THEME_LABELS: Record<ThemeKind, string> = {
  dark: '深色',
  light: '浅色',
  sepia: '羊皮纸',
};

function getShortcutLabel(): string {
  if (typeof navigator === 'undefined') return 'Ctrl K';
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || nav.platform || '';
  return /mac|iphone|ipad|ipod/i.test(platform) ? '⌘K' : 'Ctrl K';
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(target.isContentEditable || target.closest('[contenteditable="true"]'));
}

function ToastViewport() {
  const toasts = useToastState();
  const { compareRepos, compareModalOpen, activeReaderRepo } = useApp();
  if (toasts.length === 0) return null;
  return (
    <div
      aria-live="polite"
      className={`pointer-events-none fixed right-4 left-4 z-[70] flex flex-col items-end gap-2 md:right-auto md:left-5 md:items-start ${
        compareRepos.length > 0 && !compareModalOpen && !activeReaderRepo
          ? 'bottom-36 md:bottom-20'
          : 'bottom-20 md:bottom-5'
      }`}
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className="w-full max-w-sm rounded-xl border px-3.5 py-2.5 text-xs font-semibold shadow-lg backdrop-blur-md sm:w-auto"
          style={{
            backgroundColor: 'var(--gw-card)',
            borderColor:
              t.tone === 'error'
                ? 'var(--gw-danger)'
                : t.tone === 'success'
                  ? 'var(--gw-success)'
                  : 'var(--gw-accent)',
            color: 'var(--gw-ink-primary)',
          }}
        >
          {t.message}
        </div>
      ))}
    </div>
  );
}

function AppShell() {
  const {
    activeTab,
    setActiveTab,
    resolvingDeepLinkRepo,
    settings,
    setTheme,
    githubUser,
    oauthAuthenticating,
    effectiveOAuthWorkerUrl,
    startGitHubOAuth,
    activeDetailRepo,
    activeReaderRepo,
    compareModalOpen,
    cachedReleases,
    mutedRadarRepos,
    isReleaseRead,
    showToast,
  } = useApp();

  const unreadRadarCount = cachedReleases.reduce((count, rel) => {
    if (mutedRadarRepos.includes(rel.repoId.toLowerCase())) return count;
    return isReleaseRead(rel.repoId, rel.tagName) ? count : count + 1;
  }, 0);
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);
  const [startingOAuth, setStartingOAuth] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [isOffline, setIsOffline] = useState(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false,
  );
  const [visitedTabs, setVisitedTabs] = useState<Record<ActiveTab, boolean>>(() => ({
    discover: activeTab === 'discover',
    daily: activeTab === 'daily',
    subscribe: activeTab === 'subscribe',
    profile: activeTab === 'profile',
  }));

  useEffect(() => {
    setVisitedTabs((prev) => (prev[activeTab] ? prev : { ...prev, [activeTab]: true }));
  }, [activeTab]);

  useEffect(() => {
    const onOffline = () => setIsOffline(true);
    const onOnline = () => {
      setIsOffline(false);
      showToast('网络已恢复连接', 'success');
    };
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, [showToast]);

  const cycleTheme = useCallback(() => {
    const idx = THEME_CYCLE.indexOf(settings.theme);
    const next = THEME_CYCLE[(idx + 1) % THEME_CYCLE.length];
    setTheme(next);
  }, [settings.theme, setTheme]);

  // Global keyboard shortcuts (Cmd/Ctrl+K, /, 1-4, t, ?)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Cmd/Ctrl+K works even when an input is focused
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShortcutsOpen(false);
        setPaletteOpen((v) => !v);
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableElement(e.target)) return;
      if (paletteOpen || shortcutsOpen || activeDetailRepo || activeReaderRepo || compareModalOpen) return;

      if (e.key === '/') {
        e.preventDefault();
        setActiveTab('discover');
        window.setTimeout(() => {
          window.dispatchEvent(new CustomEvent('gitwan:focus-search'));
        }, 20);
        return;
      }

      if (e.key === '1') {
        e.preventDefault();
        setActiveTab('discover');
      } else if (e.key === '2') {
        e.preventDefault();
        setActiveTab('daily');
      } else if (e.key === '3') {
        e.preventDefault();
        setActiveTab('subscribe');
      } else if (e.key === '4') {
        e.preventDefault();
        setActiveTab('profile');
      } else if (e.key.toLowerCase() === 't') {
        e.preventDefault();
        cycleTheme();
      } else if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paletteOpen, shortcutsOpen, activeDetailRepo, activeReaderRepo, compareModalOpen, setActiveTab, cycleTheme]);

  const rawAvatarUrl = githubUser?.avatarUrl
    ? rewriteImageUrl(githubUser.avatarUrl, settings.imageProxyTemplate)
    : '';
  const avatarFailed = Boolean(rawAvatarUrl && failedAvatarUrl === rawAvatarUrl);
  const safeAvatarUrl = !avatarFailed && isSafeHttpUrl(rawAvatarUrl) ? rawAvatarUrl : '';

  const handleQuickGitHubLogin = async () => {
    if (oauthAuthenticating || startingOAuth) return;
    if (!effectiveOAuthWorkerUrl) {
      setActiveTab('profile');
      return;
    }
    setStartingOAuth(true);
    try {
      await startGitHubOAuth();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '发起 GitHub OAuth 授权失败', 'error');
      setStartingOAuth(false);
    }
  };

  const ThemeIcon = settings.theme === 'dark' ? Moon : settings.theme === 'sepia' ? BookOpenText : Sun;
  const themeLabel = THEME_LABELS[settings.theme];
  const nextTheme =
    THEME_CYCLE[(THEME_CYCLE.indexOf(settings.theme) + 1) % THEME_CYCLE.length] ?? 'dark';
  const themeSwitchLabel = `切换主题（当前：${themeLabel} → 下一个：${THEME_LABELS[nextTheme]}）`;
  const shortcutLabel = getShortcutLabel();

  return (
    <div className="flex min-h-screen flex-col">
      {/* Skip to main content link for keyboard & screen reader users */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[90] focus:rounded-xl focus:px-3.5 focus:py-2 focus:text-xs focus:font-bold focus:text-white focus:shadow-lg"
        style={{ backgroundColor: 'var(--gw-accent-solid)' }}
      >
        跳至主内容
      </a>

      {/* Sticky Top Header */}
      <header
        className="sticky top-0 z-40 border-b backdrop-blur-md"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--gw-card) 86%, transparent)',
          borderColor: 'var(--gw-border)',
        }}
      >
        <div className="mx-auto flex h-14 max-w-[1440px] items-center justify-between gap-2 px-3 sm:gap-3 sm:px-5">
          {/* Brand */}
          <button
            type="button"
            onClick={() => setActiveTab('discover')}
            className="flex min-w-0 items-center gap-2 text-left sm:gap-2.5"
            aria-label="GitWan 首页 — 发现"
          >
            <AppLogo size={32} />
            <div>
              <div className="flex items-center gap-1.5">
                <span className="text-[15px] font-extrabold tracking-tight">GitWan</span>
                <span
                  className="rounded-md px-1.5 py-0.5 text-[10px] font-bold"
                  style={{ backgroundColor: 'var(--gw-accent-soft)', color: 'var(--gw-accent)' }}
                >
                  WEB
                </span>
              </div>
              <div className="hidden text-[10.5px] sm:block" style={{ color: 'var(--gw-ink-muted)' }}>
                极玩开源 · 每日早报与沉浸阅读
              </div>
            </div>
          </button>

          {/* Desktop Navigation */}
          <nav aria-label="主导航" className="hidden items-center gap-1 md:flex">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              const showBadge = item.id === 'subscribe' && unreadRadarCount > 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className="relative inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--gw-accent-soft)' : 'transparent',
                    color: active ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                  }}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                  {showBadge && (
                    <span
                      className="rounded-full px-1.5 py-0.5 text-[10px] font-extrabold leading-none text-white"
                      style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                      aria-label={`${unreadRadarCount} 条未读 Release`}
                    >
                      {unreadRadarCount > 99 ? '99+' : unreadRadarCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Right Quick Actions */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="inline-flex items-center gap-1 rounded-xl border px-2 py-1.5 text-xs font-semibold transition-colors hover:opacity-85 sm:px-2.5"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
              title={`打开极客命令面板（${shortcutLabel}）`}
              aria-label="打开极客命令面板"
            >
              <Command className="h-3.5 w-3.5 sm:hidden" aria-hidden="true" />
              <span className="hidden font-mono text-[11px] sm:inline">{shortcutLabel}</span>
            </button>

            <button
              type="button"
              onClick={cycleTheme}
              className="inline-flex items-center gap-1 rounded-xl border px-2 py-1.5 text-xs font-semibold transition-colors hover:opacity-85 sm:px-2.5"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
              title={themeSwitchLabel}
              aria-label={themeSwitchLabel}
            >
              <ThemeIcon className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{themeLabel}</span>
            </button>

            <a
              href={REPO_RELEASES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition-colors hover:opacity-85 lg:inline-flex"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
              title="下载 Android 客户端"
            >
              <Download className="h-3.5 w-3.5" />
              Android App
            </a>

            <a
              href={REPO_GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center rounded-xl border p-1.5 transition-colors hover:opacity-85"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
              title="GitHub 仓库"
              aria-label="GitHub 仓库"
            >
              <Github className="h-4 w-4" />
            </a>

            {oauthAuthenticating || startingOAuth ? (
              <span
                role="status"
                aria-live="polite"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-semibold opacity-80"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-chip-bg)',
                  color: 'var(--gw-ink-secondary)',
                }}
              >
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>授权中…</span>
              </span>
            ) : githubUser ? (
              <button
                type="button"
                onClick={() => setActiveTab('profile')}
                className="ml-0.5 shrink-0 overflow-hidden rounded-full border"
                style={{ borderColor: 'var(--gw-accent)' }}
                title={`已登录 @${githubUser.login}`}
                aria-label={`已登录 @${githubUser.login}`}
              >
                {safeAvatarUrl ? (
                  <img
                    src={safeAvatarUrl}
                    alt={githubUser.login}
                    onError={() => setFailedAvatarUrl(rawAvatarUrl)}
                    className="h-7 w-7 object-cover"
                  />
                ) : (
                  <span
                    className="flex h-7 w-7 items-center justify-center text-xs font-bold"
                    style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-primary)' }}
                  >
                    {githubUser.login.slice(0, 1).toUpperCase()}
                  </span>
                )}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void handleQuickGitHubLogin()}
                className="inline-flex shrink-0 items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-bold text-white transition-opacity hover:opacity-90"
                style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                title={
                  effectiveOAuthWorkerUrl
                    ? '使用 GitHub OAuth 一键登录'
                    : '前往「我的」配置并登录 GitHub'
                }
              >
                <LogIn className="h-3.5 w-3.5" />
                <span className="sm:hidden">登录</span>
                <span className="hidden sm:inline">GitHub 登录</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Offline Status Banner */}
      {isOffline && (
        <div
          role="status"
          aria-live="polite"
          className="border-b px-4 py-2 text-center text-xs font-semibold"
          style={{
            backgroundColor: 'rgba(245, 158, 11, 0.14)',
            borderColor: 'var(--gw-border)',
            color: 'var(--gw-ink-primary)',
          }}
        >
          <span className="inline-flex items-center gap-1.5">
            <WifiOff className="h-3.5 w-3.5 text-amber-500" />
            当前处于离线状态 — 仍可前往「我的 → 离线 README / 本地收藏」阅读已缓存文档
          </span>
        </div>
      )}

      {/* Deep-Link Loading Indicator */}
      {resolvingDeepLinkRepo && (
        <div
          role="status"
          aria-live="polite"
          className="border-b px-4 py-2 text-center text-xs font-semibold"
          style={{
            backgroundColor: 'var(--gw-accent-soft)',
            borderColor: 'var(--gw-border)',
            color: 'var(--gw-accent)',
          }}
        >
          <span className="inline-flex items-center gap-1.5">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            正在直达开源仓库 {resolvingDeepLinkRepo}…
          </span>
        </div>
      )}

      {/* Main Content (Keep-Alive visited tabs so Discover scroll/feed state is preserved) */}
      <main id="main-content" className="flex-1 pb-16 md:pb-0">
        {visitedTabs.discover && (
          <div className={activeTab === 'discover' ? undefined : 'hidden'} aria-hidden={activeTab !== 'discover'}>
            <DiscoverPage />
          </div>
        )}
        {visitedTabs.daily && (
          <div className={activeTab === 'daily' ? undefined : 'hidden'} aria-hidden={activeTab !== 'daily'}>
            <Suspense fallback={<TabFallback />}>
              <DailyPage />
            </Suspense>
          </div>
        )}
        {visitedTabs.subscribe && (
          <div className={activeTab === 'subscribe' ? undefined : 'hidden'} aria-hidden={activeTab !== 'subscribe'}>
            <Suspense fallback={<TabFallback />}>
              <SubscribePage />
            </Suspense>
          </div>
        )}
        {visitedTabs.profile && (
          <div className={activeTab === 'profile' ? undefined : 'hidden'} aria-hidden={activeTab !== 'profile'}>
            <Suspense fallback={<TabFallback />}>
              <ProfilePage />
            </Suspense>
          </div>
        )}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="主导航"
        className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--gw-card) 92%, transparent)',
          borderColor: 'var(--gw-border)',
        }}
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              aria-current={active ? 'page' : undefined}
              className="relative flex flex-col items-center justify-center gap-0.5 rounded-lg py-2 text-[11px] font-bold transition-colors focus-visible:outline-offset-[-3px]"
              style={{ color: active ? 'var(--gw-accent)' : 'var(--gw-ink-muted)' }}
            >
              <span
                aria-hidden="true"
                className="absolute top-0 left-1/2 h-[3px] w-8 -translate-x-1/2 rounded-b-full transition-opacity"
                style={{ backgroundColor: 'var(--gw-accent)', opacity: active ? 1 : 0 }}
              />
              <span className="relative">
                <Icon className="h-5 w-5" strokeWidth={active ? 2.4 : 2} />
                {item.id === 'subscribe' && unreadRadarCount > 0 && (
                  <span
                    className="absolute -top-1 -right-2 min-w-[15px] rounded-full px-1 text-center text-[9px] font-extrabold leading-[15px] text-white"
                    style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                  >
                    {unreadRadarCount > 9 ? '9+' : unreadRadarCount}
                  </span>
                )}
              </span>
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* Floating Compare Tray & Lazy-Loaded Modals */}
      <CompareTray />
      {activeDetailRepo && (
        <Suspense fallback={null}>
          <RepoDetailModal />
        </Suspense>
      )}
      {compareModalOpen && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-[58] flex items-center justify-center bg-black/55 backdrop-blur-sm">
              <div
                className="inline-flex items-center gap-2 rounded-2xl border px-4 py-3 text-xs font-bold shadow-xl"
                style={{
                  backgroundColor: 'var(--gw-card)',
                  borderColor: 'var(--gw-border)',
                  color: 'var(--gw-ink-primary)',
                }}
              >
                <Loader2 className="h-4 w-4 animate-spin" style={{ color: 'var(--gw-accent)' }} />
                正在打开项目对比台…
              </div>
            </div>
          }
        >
          <RepoCompareModal />
        </Suspense>
      )}
      {activeReaderRepo && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 backdrop-blur-sm">
              <div
                className="inline-flex items-center gap-2 rounded-2xl border px-4 py-3 text-xs font-bold shadow-xl"
                style={{
                  backgroundColor: 'var(--gw-card)',
                  borderColor: 'var(--gw-border)',
                  color: 'var(--gw-ink-primary)',
                }}
              >
                <Loader2 className="h-4 w-4 animate-spin" style={{ color: 'var(--gw-accent)' }} />
                正在加载沉浸阅读器…
              </div>
            </div>
          }
        >
          <ReadmeReaderModal />
        </Suspense>
      )}
      {paletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            open={paletteOpen}
            onClose={() => setPaletteOpen(false)}
            onOpenShortcuts={() => setShortcutsOpen(true)}
          />
        </Suspense>
      )}
      {shortcutsOpen && (
        <Suspense fallback={null}>
          <ShortcutsHelpModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        </Suspense>
      )}

      {/* Toast Stack (isolated so transient toasts never re-render AppShell/pages) */}
      <ToastViewport />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <AppProvider>
          <AppShell />
        </AppProvider>
      </ToastProvider>
    </ErrorBoundary>
  );
}
