import { useState } from 'react';
import {
  BookOpenText,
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
} from 'lucide-react';
import type { ActiveTab, ThemeKind } from './types/gitwan';
import { REPO_GITHUB_URL, REPO_RELEASES_URL, rewriteImageUrl } from './lib/constants';
import { isSafeHttpUrl } from './lib/safeHtml';
import { AppProvider, useApp } from './context/AppContext';
import { AppLogo } from './components/AppLogo';
import { RepoDetailModal } from './components/RepoDetailModal';
import { ReadmeReaderModal } from './components/ReadmeReaderModal';
import { DiscoverPage } from './pages/DiscoverPage';
import { DailyPage } from './pages/DailyPage';
import { SubscribePage } from './pages/SubscribePage';
import { ProfilePage } from './pages/ProfilePage';

const NAV_ITEMS: Array<{ id: ActiveTab; label: string; icon: typeof Compass }> = [
  { id: 'discover', label: '发现', icon: Compass },
  { id: 'daily', label: '早报', icon: Newspaper },
  { id: 'subscribe', label: '订阅', icon: Radar },
  { id: 'profile', label: '我的', icon: User },
];

const THEME_CYCLE: ThemeKind[] = ['dark', 'light', 'sepia'];

function AppShell() {
  const {
    activeTab,
    setActiveTab,
    settings,
    setTheme,
    githubUser,
    oauthAuthenticating,
    effectiveOAuthWorkerUrl,
    startGitHubOAuth,
    showToast,
    toasts,
  } = useApp();
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);
  const [startingOAuth, setStartingOAuth] = useState(false);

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

  const cycleTheme = () => {
    const idx = THEME_CYCLE.indexOf(settings.theme);
    setTheme(THEME_CYCLE[(idx + 1) % THEME_CYCLE.length]);
  };

  const ThemeIcon = settings.theme === 'dark' ? Moon : settings.theme === 'sepia' ? BookOpenText : Sun;
  const themeLabel = settings.theme === 'dark' ? '深色' : settings.theme === 'sepia' ? '羊皮纸' : '浅色';

  return (
    <div className="min-h-screen flex flex-col">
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
          <nav className="hidden items-center gap-1 md:flex">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--gw-accent-soft)' : 'transparent',
                    color: active ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                  }}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Right Quick Actions */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={cycleTheme}
              className="inline-flex items-center gap-1 rounded-xl border px-2 py-1.5 text-xs font-semibold transition-colors hover:opacity-85 sm:px-2.5"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
              title="切换主题（深色 / 浅色 / 护眼羊皮纸）"
            >
              <ThemeIcon className="h-3.5 w-3.5" />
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

      {/* Main Content */}
      <main className="flex-1 pb-16 md:pb-0">
        {activeTab === 'discover' && <DiscoverPage />}
        {activeTab === 'daily' && <DailyPage />}
        {activeTab === 'subscribe' && <SubscribePage />}
        {activeTab === 'profile' && <ProfilePage />}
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
              <Icon className="h-5 w-5" strokeWidth={active ? 2.4 : 2} />
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* Modals */}
      <RepoDetailModal />
      <ReadmeReaderModal />

      {/* Toast Stack */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="pointer-events-none fixed right-4 bottom-20 left-4 z-[70] flex flex-col items-end gap-2 md:right-auto md:bottom-5 md:left-5 md:items-start"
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
      )}
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <AppShell />
    </AppProvider>
  );
}
