import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bookmark,
  BookOpen,
  BookOpenText,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Database,
  Download,
  ExternalLink,
  EyeOff,
  FileDown,
  Folder,
  Github,
  History,
  KeyRound,
  Loader2,
  LogOut,
  Moon,
  Pencil,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Star,
  StickyNote,
  Sun,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { RepoItem, ThemeKind } from '../types/gitwan';
import {
  AI_PROVIDER_PRESETS,
  REPO_GITHUB_URL,
  REPO_RELEASES_URL,
  formatCompactNumber,
  getLocalDateKey,
  rewriteImageUrl,
} from '../lib/constants';
import { aiComplete } from '../lib/aiClient';
import {
  exportLocalBackup,
  exportNotesAsMarkdown,
  parseAndValidateBackup,
  type GitWanBackupV1,
} from '../lib/backup';
import { storage } from '../lib/storage';
import {
  DEFAULT_GITHUB_OAUTH_CLIENT_ID,
  GITHUB_PAT_CREATE_URL,
  probeOAuthWorker,
  type OAuthWorkerHealth,
} from '../lib/githubOAuth';
import { decayedWeight } from '../lib/interestEngine';
import { isSafeHttpUrl } from '../lib/urlSafety';
import { clearStaticFeedCache, probeDataSources, type SourceProbeResult } from '../lib/staticFeedApi';
import { useFocusTrap } from '../lib/useFocusTrap';
import { useApp } from '../context/AppContext';

type ConfirmAction =
  | { type: 'logout' }
  | { type: 'clearInterest' }
  | { type: 'clearHistory' }
  | { type: 'clearHidden' }
  | { type: 'clearOffline' }
  | { type: 'deleteCollection'; id: string };

function isValidImageProxyTemplate(template: string): boolean {
  const trimmed = template.trim();
  if (!trimmed) return true;
  const sample = trimmed.includes('{url}')
    ? trimmed.replaceAll('{url}', encodeURIComponent('https://example.com/a.png'))
    : `${trimmed.replace(/\/+$/, '')}/https://example.com/a.png`;
  return isSafeHttpUrl(sample);
}

export function ProfilePage() {
  const {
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
    starredIds,
    followedLogins,
    readLaterIds,
    readRepoHistory,
    clearReadHistory,
    hiddenRepoList,
    unhideRepo,
    clearHiddenRepos,
    collections,
    createCollection,
    deleteCollection,
    renameCollection,
    removeRepoFromCollection,
    notes,
    repoTags,
    customChannels,
    interestEvidences,
    toggleInterestBlock,
    clearInterestProfile,
    pinnedRadarRepos,
    mutedRadarRepos,
    offlineReadmes,
    deleteOfflineReadme,
    clearOfflineReadmes,
    importBackupData,
    openRepoDetail,
    openReadmeReader,
    setActiveTab,
    pendingProfileAction,
    consumePendingProfileAction,
    showToast,
  } = useApp();

  const [libTab, setLibTab] = useState<
    'starred' | 'readLater' | 'collections' | 'notes' | 'tags' | 'offline' | 'history'
  >('starred');
  const [historyFilter, setHistoryFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [editingCollectionId, setEditingCollectionId] = useState<string | null>(null);
  const [editingCollectionName, setEditingCollectionName] = useState('');
  const [focusedCollectionId, setFocusedCollectionId] = useState<string | null>(null);
  const [pendingBackup, setPendingBackup] = useState<GitWanBackupV1 | null>(null);
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const backupModalRef = useRef<HTMLDivElement | null>(null);
  const [patInput, setPatInput] = useState('');
  const [loggingIn, setLoggingIn] = useState(false);

  const [oauthWorkerDraft, setOAuthWorkerDraft] = useState(settings.oauthWorkerUrl);
  const [oauthClientIdDraft, setOAuthClientIdDraft] = useState(settings.oauthClientId);
  const [showOAuthConfig, setShowOAuthConfig] = useState(false);
  const [startingOAuth, setStartingOAuth] = useState(false);
  const [probingOAuth, setProbingOAuth] = useState(false);
  const [oauthHealth, setOAuthHealth] = useState<OAuthWorkerHealth | null>(null);
  const oauthWorkerInputRef = useRef<HTMLInputElement | null>(null);

  const [dataUrlDraft, setDataUrlDraft] = useState(settings.customDataBaseUrl);
  const [proxyDraft, setProxyDraft] = useState(settings.imageProxyTemplate);
  const [probing, setProbing] = useState(false);
  const [probeResults, setProbeResults] = useState<SourceProbeResult[] | null>(null);

  const [aiBaseUrlDraft, setAiBaseUrlDraft] = useState(settings.aiBaseUrl);
  const [aiModelDraft, setAiModelDraft] = useState(settings.aiModel);
  const [aiBudgetDraft, setAiBudgetDraft] = useState(String(settings.aiDailyTokenBudget));
  const [aiKeyDraft, setAiKeyDraft] = useState(aiApiKey);
  const [testingAi, setTestingAi] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);

  const mountedRef = useRef(true);
  useFocusTrap(backupModalRef, Boolean(pendingBackup), true);

  useEffect(() => {
    if (!pendingBackup) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setPendingBackup(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingBackup]);

  useEffect(() => {
    if (!pendingProfileAction) return;
    const action = consumePendingProfileAction();
    if (!action) return;
    if (action.tab) setLibTab(action.tab);
    if (action.collectionId) {
      setFocusedCollectionId(action.collectionId);
      window.setTimeout(() => {
        const el = document.getElementById(`gw-collection-${action.collectionId}`);
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 60);
    }
  }, [pendingProfileAction, consumePendingProfileAction]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Keep local form drafts in sync if context settings / keys update externally
  useEffect(() => {
    setOAuthWorkerDraft(settings.oauthWorkerUrl);
  }, [settings.oauthWorkerUrl]);

  useEffect(() => {
    setOAuthClientIdDraft(settings.oauthClientId);
  }, [settings.oauthClientId]);

  useEffect(() => {
    setDataUrlDraft(settings.customDataBaseUrl);
  }, [settings.customDataBaseUrl]);

  useEffect(() => {
    setProxyDraft(settings.imageProxyTemplate);
  }, [settings.imageProxyTemplate]);

  useEffect(() => {
    setAiBaseUrlDraft(settings.aiBaseUrl);
  }, [settings.aiBaseUrl]);

  useEffect(() => {
    setAiModelDraft(settings.aiModel);
  }, [settings.aiModel]);

  useEffect(() => {
    setAiBudgetDraft(String(settings.aiDailyTokenBudget));
  }, [settings.aiDailyTokenBudget]);

  useEffect(() => {
    setAiKeyDraft(aiApiKey);
  }, [aiApiKey]);

  const resolveRepo = useCallback(
    (id: string): RepoItem => {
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
        aspectHint: 1.1,
        htmlUrl: `https://github.com/${id}`,
      };
    },
    [repoCache],
  );

  const starredRepos = useMemo(() => Array.from(starredIds).map(resolveRepo), [starredIds, resolveRepo]);
  const readLaterRepos = useMemo(() => readLaterIds.map(resolveRepo), [readLaterIds, resolveRepo]);
  const noteEntries = useMemo(
    () =>
      Object.entries(notes)
        .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
        .map(([id, entry]) => ({ repo: resolveRepo(id), ...entry })),
    [notes, resolveRepo],
  );
  const offlineEntries = useMemo(
    () =>
      Object.values(offlineReadmes)
        .sort((a, b) => b.cachedAt - a.cachedAt)
        .map((entry) => ({ repo: resolveRepo(entry.repoId), entry })),
    [offlineReadmes, resolveRepo],
  );
  const tagEntries = useMemo(
    () =>
      Object.entries(repoTags)
        .filter(([, tags]) => Array.isArray(tags) && tags.length > 0)
        .map(([id, tags]) => ({ repo: resolveRepo(id), tags }))
        .sort((a, b) => a.repo.id.localeCompare(b.repo.id)),
    [repoTags, resolveRepo],
  );
  const filteredTagEntries = useMemo(() => {
    const q = tagFilter.trim().toLowerCase().replace(/^#+/, '');
    if (!q) return tagEntries;
    return tagEntries.filter(
      ({ repo, tags }) =>
        repo.id.toLowerCase().includes(q) ||
        repo.zhTitle.toLowerCase().includes(q) ||
        repo.desc.toLowerCase().includes(q) ||
        tags.some((tag) => tag.toLowerCase().includes(q)),
    );
  }, [tagEntries, tagFilter]);
  const historyRepos = useMemo(() => {
    const q = historyFilter.trim().toLowerCase();
    const list = readRepoHistory.map(resolveRepo);
    if (!q) return list;
    return list.filter(
      (r) =>
        r.id.toLowerCase().includes(q) ||
        r.zhTitle.toLowerCase().includes(q) ||
        r.desc.toLowerCase().includes(q) ||
        (r.language ?? '').toLowerCase().includes(q),
    );
  }, [readRepoHistory, historyFilter, resolveRepo]);

  const handleOAuthLogin = async () => {
    if (oauthAuthenticating || startingOAuth) return;
    const candidateWorkerUrl = (oauthWorkerDraft.trim() || effectiveOAuthWorkerUrl).replace(/\/+$/, '');
    const candidateClientId = oauthClientIdDraft.trim() || effectiveOAuthClientId;

    if (!candidateWorkerUrl) {
      setShowOAuthConfig(true);
      showToast('请先配置 Cloudflare OAuth Worker 地址（部署指南见仓库 oauth-worker/ 目录）', 'info');
      window.setTimeout(() => oauthWorkerInputRef.current?.focus(), 60);
      return;
    }

    if (!isSafeHttpUrl(candidateWorkerUrl, { allowLocalHttp: true })) {
      setShowOAuthConfig(true);
      showToast('OAuth Worker 地址格式无效，请填写合法的 https:// 地址（本地开发允许 http://localhost）', 'error');
      window.setTimeout(() => oauthWorkerInputRef.current?.focus(), 60);
      return;
    }

    setStartingOAuth(true);
    try {
      await startGitHubOAuth(candidateWorkerUrl, candidateClientId || undefined);
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : '发起 GitHub OAuth 授权失败', 'error');
        setStartingOAuth(false);
      }
    }
  };

  const handleSaveOAuthConfig = () => {
    const cleanWorkerUrl = oauthWorkerDraft.trim().replace(/\/+$/, '');
    const cleanClientId = oauthClientIdDraft.trim();

    if (cleanWorkerUrl && !isSafeHttpUrl(cleanWorkerUrl, { allowLocalHttp: true })) {
      showToast('OAuth Worker 地址必须为合法的 https:// 地址（本地开发允许 http://localhost）', 'error');
      return;
    }

    updateSettings({
      oauthWorkerUrl: cleanWorkerUrl,
      oauthClientId: cleanClientId,
    });
    setOAuthHealth(null);
    showToast(cleanWorkerUrl ? 'OAuth Worker 配置已保存' : '已清除自定义 OAuth Worker 地址', 'success');
  };

  const handleProbeOAuthWorker = async () => {
    const targetUrl = (oauthWorkerDraft.trim() || effectiveOAuthWorkerUrl).replace(/\/+$/, '');
    if (!targetUrl) {
      showToast('请先填写 OAuth Worker 地址再测试连通性', 'error');
      return;
    }
    if (!isSafeHttpUrl(targetUrl, { allowLocalHttp: true })) {
      showToast('OAuth Worker 地址必须为合法的 https:// 地址（本地开发允许 http://localhost）', 'error');
      return;
    }
    if (probingOAuth) return;
    setProbingOAuth(true);
    try {
      const res = await probeOAuthWorker(targetUrl);
      if (mountedRef.current) {
        setOAuthHealth(res);
      }
    } catch (err) {
      if (mountedRef.current) {
        setOAuthHealth({
          ok: false,
          latencyMs: 0,
          error: err instanceof Error ? err.message : '连接 OAuth Worker 失败',
        });
      }
    } finally {
      if (mountedRef.current) {
        setProbingOAuth(false);
      }
    }
  };

  const handlePatLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = patInput.trim();
    if (!token) {
      showToast('请输入有效的 GitHub Personal Access Token', 'error');
      return;
    }
    if (loggingIn) return;
    setLoggingIn(true);
    try {
      await loginWithPat(token);
      if (mountedRef.current) {
        setPatInput('');
      }
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'GitHub PAT 验证失败', 'error');
      }
    } finally {
      if (mountedRef.current) {
        setLoggingIn(false);
      }
    }
  };

  const handleSaveDataSources = () => {
    const cleanDataUrl = dataUrlDraft.trim();
    const cleanProxy = proxyDraft.trim();

    if (cleanDataUrl && !isSafeHttpUrl(cleanDataUrl, { allowLocalHttp: true })) {
      showToast('自定义数据源地址必须为 https://（本地开发支持 http://localhost / 局域网地址）', 'error');
      return;
    }
    if (cleanProxy && !isValidImageProxyTemplate(cleanProxy)) {
      showToast('图片代理模板必须是合法的 http:// 或 https:// 地址', 'error');
      return;
    }

    clearStaticFeedCache();
    updateSettings({
      customDataBaseUrl: cleanDataUrl,
      imageProxyTemplate: cleanProxy,
    });
    showToast('数据源设置已保存并生效', 'success');
  };

  const handleProbeSources = async () => {
    const cleanDataUrl = dataUrlDraft.trim();
    if (cleanDataUrl && !isSafeHttpUrl(cleanDataUrl, { allowLocalHttp: true })) {
      showToast('自定义数据源地址格式无效，请以 https:// 开头（本地开发支持 http://localhost）', 'error');
      return;
    }
    setProbing(true);
    try {
      const results = await probeDataSources(cleanDataUrl);
      if (mountedRef.current) {
        setProbeResults(results);
      }
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : '多源测速失败', 'error');
      }
    } finally {
      if (mountedRef.current) {
        setProbing(false);
      }
    }
  };

  const parseAiDrafts = () => {
    const cleanBaseUrl = aiBaseUrlDraft.trim();
    const cleanModel = aiModelDraft.trim();
    const parsedBudget = Math.max(0, Math.floor(Number(aiBudgetDraft) || 0));

    if (!cleanBaseUrl || !isSafeHttpUrl(cleanBaseUrl, { allowLocalHttp: true })) {
      showToast('API Base URL 必须为合法的 https:// 地址（本地 Ollama 允许 http://localhost）', 'error');
      return null;
    }
    if (!cleanModel) {
      showToast('请填写 AI 模型名称', 'error');
      return null;
    }
    return {
      cleanBaseUrl,
      cleanModel,
      parsedBudget,
      cleanKey: aiKeyDraft.trim(),
    };
  };

  const handleSaveAiConfig = () => {
    const parsed = parseAiDrafts();
    if (!parsed) return;
    updateSettings({
      aiBaseUrl: parsed.cleanBaseUrl,
      aiModel: parsed.cleanModel,
      aiDailyTokenBudget: parsed.parsedBudget,
    });
    saveAiApiKey(parsed.cleanKey);
    showToast('AI 模型配置已保存', 'success');
  };

  const handleTestAi = async () => {
    const parsed = parseAiDrafts();
    if (!parsed || testingAi) return;

    setTestingAi(true);
    try {
      const cfg = {
        ...getAiRuntimeConfig(),
        baseUrl: parsed.cleanBaseUrl,
        model: parsed.cleanModel,
        apiKey: parsed.cleanKey,
      };
      const res = await aiComplete(cfg, {
        systemPrompt: '你是连接测试助手，只回复“GitWan AI 连接正常”。',
        userPrompt: 'ping',
      });
      if (!mountedRef.current) return;
      // Only persist drafts after verifying connectivity succeeds
      updateSettings({
        aiBaseUrl: parsed.cleanBaseUrl,
        aiModel: parsed.cleanModel,
        aiDailyTokenBudget: parsed.parsedBudget,
      });
      saveAiApiKey(parsed.cleanKey);
      showToast(`连接成功并已保存：${res.content.slice(0, 40)}`, 'success');
    } catch (err) {
      if (mountedRef.current) {
        showToast(err instanceof Error ? err.message : 'AI 测试失败', 'error');
      }
    } finally {
      if (mountedRef.current) {
        setTestingAi(false);
      }
    }
  };

  const themes: Array<{ id: ThemeKind; label: string; desc: string; icon: typeof Sun }> = [
    { id: 'light', label: '极客浅色', desc: '清爽高对比', icon: Sun },
    { id: 'dark', label: 'GitHub 深色', desc: '夜间护眼推荐', icon: Moon },
    { id: 'sepia', label: '护眼羊皮纸', desc: '长文沉浸精读', icon: BookOpenText },
  ];

  const today = getLocalDateKey();
  const usedTokensToday = settings.aiTokenDate === today ? settings.aiTokensUsedToday : 0;
  const tokenUsagePct =
    settings.aiDailyTokenBudget > 0
      ? Math.min(100, Math.round((usedTokensToday / settings.aiDailyTokenBudget) * 100))
      : 0;
  const hasTokenUsageData =
    settings.aiDailyTokenBudget > 0 && usedTokensToday > 0 && Number.isFinite(tokenUsagePct);

  const rawAvatarUrl = githubUser?.avatarUrl
    ? rewriteImageUrl(githubUser.avatarUrl, settings.imageProxyTemplate)
    : '';
  const safeAvatarUrl =
    rawAvatarUrl && failedAvatarUrl !== rawAvatarUrl && isSafeHttpUrl(rawAvatarUrl)
      ? rawAvatarUrl
      : '';

  const handleExportBackupJson = () => {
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
    a.download = `gitwan-backup-${getLocalDateKey()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出本地备份 JSON（已自动剔除 Token / AI Key）', 'success');
  };

  const handleImportBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      showToast('备份文件超过 5 MB 上限，请确认选择了正确的 GitWan 备份文件', 'error');
      return;
    }
    try {
      const text = await file.text();
      const parsed = parseAndValidateBackup(text);
      setPendingBackup(parsed);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '备份文件解析失败', 'error');
    }
  };

  const confirmImportBackup = (mode: 'merge' | 'replace') => {
    if (!pendingBackup) return;
    const parsed = pendingBackup;
    importBackupData(parsed, mode);
    setPendingBackup(null);
    showToast(
      `${mode === 'merge' ? '合并' : '覆盖'}导入成功：${parsed.collections.length} 个收藏夹、${Object.keys(parsed.notes).length} 篇笔记、${parsed.readLaterIds.length} 条稍后读`,
      'success',
    );
  };

  const handleExportNotesMarkdown = () => {
    const md = exportNotesAsMarkdown(notes, collections, repoCache, repoTags);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gitwan-notes-${getLocalDateKey()}.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出 Markdown 笔记与收藏夹（兼容 Obsidian / Notion）', 'success');
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5 px-3 pt-4 pb-24 sm:px-5 sm:pb-12">
      {/* 1. GitHub Identity & Quota Card */}
      <section
        className="rounded-2xl border p-5"
        style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-3.5">
            {safeAvatarUrl && githubUser ? (
              <img
                src={safeAvatarUrl}
                alt={githubUser.login}
                onError={() => setFailedAvatarUrl(rawAvatarUrl)}
                className="h-14 w-14 shrink-0 rounded-2xl border object-cover"
                style={{ borderColor: 'var(--gw-border)' }}
              />
            ) : githubUser ? (
              <div
                className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl text-xl font-extrabold"
                style={{ backgroundColor: 'var(--gw-accent-soft)', color: 'var(--gw-accent)' }}
              >
                {githubUser.login.slice(0, 1).toUpperCase()}
              </div>
            ) : (
              <div
                className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl"
                style={{ backgroundColor: 'var(--gw-accent-soft)', color: 'var(--gw-accent)' }}
              >
                <Github className="h-7 w-7" />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-lg font-extrabold">
                  {githubUser
                    ? githubUser.name || `@${githubUser.login}`
                    : githubToken
                      ? '已配置 GitHub Token（暂未验证/离线）'
                      : '游客模式（免登录完整浏览）'}
                </h2>
                {!githubUser && (
                  <span
                    className="shrink-0 rounded-lg px-2 py-0.5 text-[10.5px] font-bold"
                    style={{
                      backgroundColor: effectiveOAuthWorkerUrl ? 'var(--gw-accent-soft)' : 'var(--gw-chip-bg)',
                      color: effectiveOAuthWorkerUrl ? 'var(--gw-accent)' : 'var(--gw-ink-muted)',
                    }}
                  >
                    {effectiveOAuthWorkerUrl ? 'OAuth 已就绪' : '未配置 Worker'}
                  </span>
                )}
              </div>
              <p className="text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
                {githubUser
                  ? `@${githubUser.login} · ${githubUser.publicRepos} 公开仓 · ${githubUser.followers} 粉丝`
                  : githubToken
                    ? '检测到本地保存的 GitHub Token 当前无法完成验证（可能离线或网络异常），可重新授权、粘贴新 PAT 或清除旧 Token。'
                    : '通过标准 GitHub OAuth 一键登录或填写 PAT，同步真实 Star/关注，解锁 5,000 次/小时高配额与 GraphQL Release 雷达'}
              </p>
              {rateLimit && (
                <div
                  className="mt-1.5 inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-semibold"
                  style={{ color: 'var(--gw-accent)' }}
                >
                  <span className="inline-flex items-center gap-1">
                    <Activity className="h-3.5 w-3.5 shrink-0" />
                    GitHub API 配额：{rateLimit.remaining} / {rateLimit.limit}
                  </span>
                  {githubScopes.length > 0 && (
                    <span className="break-all" style={{ color: 'var(--gw-ink-muted)' }}>
                      · Scopes: {githubScopes.join(', ')}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          {githubUser ? (
            confirmAction?.type === 'logout' ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-semibold" style={{ color: 'var(--gw-danger)' }}>
                  确认退出并清除本地 Token？
                </span>
                <button
                  type="button"
                  onClick={() => {
                    logoutGitHub();
                    setConfirmAction(null);
                  }}
                  className="rounded-xl px-3 py-1.5 text-xs font-bold text-white"
                  style={{ backgroundColor: 'var(--gw-danger)' }}
                >
                  确认退出
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAction(null)}
                  className="rounded-xl border px-3 py-1.5 text-xs font-semibold"
                  style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                >
                  取消
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void syncGitHubLibrary()}
                  disabled={syncingGitHubLibrary}
                  className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold disabled:opacity-60"
                  style={{
                    borderColor: 'var(--gw-border)',
                    backgroundColor: 'var(--gw-canvas)',
                    color: 'var(--gw-ink-primary)',
                  }}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncingGitHubLibrary ? 'animate-spin' : ''}`} />
                  {syncingGitHubLibrary ? '同步中…' : '同步 Stars/关注'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmAction({ type: 'logout' })}
                  className="inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold"
                  style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-danger)' }}
                >
                  <LogOut className="h-3.5 w-3.5" />
                  退出登录
                </button>
              </div>
            )
          ) : (
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
              {githubToken && (
                <button
                  type="button"
                  onClick={() => void retryGitHubAuth()}
                  disabled={retryingGitHubAuth}
                  className="inline-flex w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-2.5 text-xs font-bold transition-colors hover:opacity-85 disabled:opacity-60 sm:w-auto"
                  style={{
                    borderColor: 'var(--gw-accent)',
                    backgroundColor: 'var(--gw-accent-soft)',
                    color: 'var(--gw-accent)',
                  }}
                >
                  <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${retryingGitHubAuth ? 'animate-spin' : ''}`} />
                  {retryingGitHubAuth ? '正在校验…' : '重试校验 Token'}
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleOAuthLogin()}
                disabled={oauthAuthenticating || startingOAuth}
                className="inline-flex w-full items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 py-2.5 text-xs font-bold text-white transition-opacity hover:opacity-92 disabled:opacity-65 sm:w-auto"
                style={{ backgroundColor: 'var(--gw-accent-solid)' }}
              >
                {oauthAuthenticating || startingOAuth ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                ) : (
                  <Github className="h-4 w-4 shrink-0" />
                )}
                {oauthAuthenticating
                  ? '正在完成 GitHub 授权…'
                  : startingOAuth
                    ? '正在跳转 GitHub…'
                    : '使用 GitHub 一键授权登录'}
              </button>
              <button
                type="button"
                onClick={() => setShowOAuthConfig((v) => !v)}
                className="inline-flex w-full items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-2.5 text-xs font-bold transition-colors hover:opacity-85 sm:w-auto"
                style={{
                  borderColor: showOAuthConfig ? 'var(--gw-accent)' : 'var(--gw-border)',
                  backgroundColor: showOAuthConfig ? 'var(--gw-accent-soft)' : 'var(--gw-canvas)',
                  color: showOAuthConfig ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                }}
              >
                <Settings2 className="h-3.5 w-3.5 shrink-0" />
                OAuth Worker 代理配置
                {showOAuthConfig ? (
                  <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                )}
              </button>
            </div>
          )}
        </div>

        {/* Collapsible OAuth Worker Config + PAT Fallback (Guest / Unverified) */}
        {!githubUser && (
          <div className="mt-4 space-y-3 border-t pt-4" style={{ borderColor: 'var(--gw-border)' }}>
            {showOAuthConfig && (
              <div
                className="space-y-2.5 rounded-xl border p-3.5"
                style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-extrabold">OAuth Worker 代理配置（Cloudflare Worker）</div>
                  <span
                    className="rounded-md px-2 py-0.5 text-[10.5px] font-bold"
                    style={{
                      backgroundColor: effectiveOAuthWorkerUrl ? 'var(--gw-accent-soft)' : 'var(--gw-chip-bg)',
                      color: effectiveOAuthWorkerUrl ? 'var(--gw-accent)' : 'var(--gw-ink-muted)',
                    }}
                  >
                    {effectiveOAuthWorkerUrl ? '已就绪' : '未配置 Worker'}
                  </span>
                </div>
                <p className="text-[11px] leading-relaxed" style={{ color: 'var(--gw-ink-muted)' }}>
                  GitHub 标准 Web OAuth 换取 Token 需要后端代理保存 Client Secret，可零成本部署仓库内{' '}
                  <code className="rounded px-1 py-0.5 font-mono" style={{ backgroundColor: 'var(--gw-chip-bg)' }}>
                    oauth-worker/
                  </code>{' '}
                  至 Cloudflare Workers 后填入地址。
                </p>
                {effectiveOAuthWorkerUrl && !settings.oauthWorkerUrl && (
                  <p className="break-all text-[11px]" style={{ color: 'var(--gw-ink-secondary)' }}>
                    当前生效的构建内置 Worker：
                    <span className="font-mono">{effectiveOAuthWorkerUrl}</span>
                  </p>
                )}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSaveOAuthConfig();
                  }}
                  className="space-y-2"
                >
                  <div className="grid gap-2 sm:grid-cols-2">
                    <input
                      ref={oauthWorkerInputRef}
                      value={oauthWorkerDraft}
                      onChange={(e) => setOAuthWorkerDraft(e.target.value)}
                      placeholder="https://gitwan-oauth.<your-subdomain>.workers.dev"
                      aria-label="OAuth Worker 地址"
                      className="w-full min-w-0 rounded-xl border px-3 py-2 text-xs outline-none"
                      style={{
                        borderColor: 'var(--gw-border)',
                        backgroundColor: 'var(--gw-card)',
                        color: 'var(--gw-ink-primary)',
                      }}
                    />
                    <input
                      value={oauthClientIdDraft}
                      onChange={(e) => setOAuthClientIdDraft(e.target.value)}
                      placeholder={`默认自动从 Worker 读取，或使用 ${DEFAULT_GITHUB_OAUTH_CLIENT_ID}`}
                      aria-label="GitHub OAuth Client ID（可选）"
                      className="w-full min-w-0 rounded-xl border px-3 py-2 text-xs outline-none"
                      style={{
                        borderColor: 'var(--gw-border)',
                        backgroundColor: 'var(--gw-card)',
                        color: 'var(--gw-ink-primary)',
                      }}
                    />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="submit"
                      className="rounded-xl px-3.5 py-2 text-xs font-bold text-white"
                      style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                    >
                      保存 OAuth 配置
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleProbeOAuthWorker()}
                      disabled={probingOAuth}
                      className="inline-flex items-center gap-1 rounded-xl border px-3.5 py-2 text-xs font-bold disabled:opacity-60"
                      style={{
                        borderColor: 'var(--gw-border)',
                        backgroundColor: 'var(--gw-card)',
                        color: 'var(--gw-ink-primary)',
                      }}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {probingOAuth ? '测试中…' : '测试连通'}
                    </button>
                  </div>
                </form>

                {oauthHealth && (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[11px]"
                    style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-card)' }}
                  >
                    <span
                      className="font-semibold"
                      style={{ color: oauthHealth.ok ? 'var(--gw-success)' : 'var(--gw-danger)' }}
                    >
                      {oauthHealth.ok
                        ? `连通正常 (${oauthHealth.latencyMs} ms)`
                        : `连通失败：${oauthHealth.error || '请检查 Worker 地址与 CORS 配置'}`}
                    </span>
                    {oauthHealth.ok && (
                      <span className="break-all" style={{ color: 'var(--gw-ink-muted)' }}>
                        Client ID: {oauthHealth.clientId ? '已配置' : '未配置'} · Secret:{' '}
                        {oauthHealth.secretConfigured ? '已配置' : '未配置'}
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Personal Access Token (PAT) Fallback */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold" style={{ color: 'var(--gw-ink-secondary)' }}>
                  Personal Access Token (PAT) 备用登录
                </span>
                <a
                  href={GITHUB_PAT_CREATE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] font-bold hover:underline"
                  style={{ color: 'var(--gw-accent)' }}
                >
                  前往 GitHub 一键生成 PAT
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
              <form onSubmit={handlePatLogin} autoComplete="off" className="flex w-full gap-2">
                <input
                  type="password"
                  autoComplete="off"
                  value={patInput}
                  onChange={(e) => setPatInput(e.target.value)}
                  placeholder="粘贴 GitHub PAT (ghp_... / github_pat_...)"
                  className="min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs outline-none"
                  style={{
                    borderColor: 'var(--gw-border)',
                    backgroundColor: 'var(--gw-canvas)',
                    color: 'var(--gw-ink-primary)',
                  }}
                />
                <button
                  type="submit"
                  disabled={loggingIn}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl border px-3.5 py-2 text-xs font-bold transition-colors hover:opacity-85 disabled:opacity-60"
                  style={{
                    borderColor: 'var(--gw-accent)',
                    backgroundColor: 'var(--gw-accent-soft)',
                    color: 'var(--gw-accent)',
                  }}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  {loggingIn ? '验证中…' : 'PAT 登录'}
                </button>
              </form>
              {githubToken && (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {confirmAction?.type === 'logout' ? (
                    <>
                      <span className="text-[11px] font-semibold" style={{ color: 'var(--gw-danger)' }}>
                        确认清除已保存的 Token？
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          logoutGitHub();
                          setConfirmAction(null);
                        }}
                        className="rounded-lg px-2.5 py-1 text-[11px] font-bold text-white"
                        style={{ backgroundColor: 'var(--gw-danger)' }}
                      >
                        确认清除
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="rounded-lg border px-2.5 py-1 text-[11px] font-semibold"
                        style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmAction({ type: 'logout' })}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold"
                      style={{ color: 'var(--gw-danger)' }}
                    >
                      <LogOut className="h-3 w-3" />
                      清除已保存的本地 Token
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        <div className="mt-3 flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--gw-ink-muted)' }}>
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--gw-success)' }} />
          零后端纯前端架构：你的 GitHub Token 与 AI Key 仅保存于当前浏览器本地存储，直接与官方 API 通信。
        </div>
      </section>

      {/* 2. Local Library */}
      <section
        className="rounded-2xl border p-5"
        style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
      >
        <div
          role="tablist"
          aria-label="本地资料库分类"
          className="flex flex-wrap items-center gap-2 border-b pb-3"
          style={{ borderColor: 'var(--gw-border)' }}
        >
          {[
            { id: 'starred', label: `Star 标星 (${starredRepos.length})`, icon: Star },
            { id: 'readLater', label: `稍后读 (${readLaterRepos.length})`, icon: Bookmark },
            { id: 'collections', label: `本地收藏夹 (${collections.length})`, icon: Folder },
            { id: 'notes', label: `私密笔记 (${noteEntries.length})`, icon: StickyNote },
            { id: 'tags', label: `自定义标签 (${tagEntries.length})`, icon: Tag },
            { id: 'offline', label: `离线 README (${offlineEntries.length})`, icon: BookOpen },
            { id: 'history', label: `浏览历史 (${readRepoHistory.length})`, icon: History },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = libTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setLibTab(tab.id as typeof libTab)}
                className="inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold transition-colors"
                style={{
                  backgroundColor: active ? 'var(--gw-accent-soft)' : 'transparent',
                  color: active ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                }}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="mt-4">
          {libTab === 'starred' && (
            <RepoCompactList
              items={starredRepos}
              emptyIcon={Star}
              emptyText="还没有标星仓库，去「发现」逛逛吧。"
              emptyActionLabel="去发现逛逛"
              onEmptyAction={() => setActiveTab('discover')}
              onOpen={openRepoDetail}
              onRead={openReadmeReader}
            />
          )}

          {libTab === 'readLater' && (
            <RepoCompactList
              items={readLaterRepos}
              emptyIcon={Bookmark}
              emptyText="稍后读列表为空，遇到硬核项目可以先加入稍后读。"
              emptyActionLabel="去发现逛逛"
              onEmptyAction={() => setActiveTab('discover')}
              onOpen={openRepoDetail}
              onRead={openReadmeReader}
            />
          )}

          {libTab === 'collections' && (
            <div className="space-y-3">
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = newColName.trim();
                  if (!name) {
                    showToast('请输入收藏夹名称', 'error');
                    return;
                  }
                  if (collections.some((c) => c.name.toLowerCase() === name.toLowerCase())) {
                    showToast(`收藏夹「${name}」已存在`, 'info');
                    return;
                  }
                  createCollection(name);
                  setNewColName('');
                  showToast(`已创建收藏夹「${name}」`, 'success');
                }}
              >
                <input
                  value={newColName}
                  onChange={(e) => setNewColName(e.target.value)}
                  placeholder="新建本地收藏夹（与 GitHub Star 分离）"
                  className="min-w-0 flex-1 rounded-xl border px-3 py-2 text-xs outline-none"
                  style={{
                    borderColor: 'var(--gw-border)',
                    backgroundColor: 'var(--gw-canvas)',
                    color: 'var(--gw-ink-primary)',
                  }}
                />
                <button
                  type="submit"
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl px-3.5 py-2 text-xs font-bold text-white"
                  style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  新建
                </button>
              </form>
              {collections.length === 0 ? (
                <EmptyState icon={Folder} text="暂无收藏夹分组。" compact />
              ) : (
                collections.map((col) => {
                  const confirming =
                    confirmAction?.type === 'deleteCollection' && confirmAction.id === col.id;
                  return (
                    <div
                      key={col.id}
                      id={`gw-collection-${col.id}`}
                      className="rounded-xl border p-3.5"
                      style={{
                        borderColor:
                          focusedCollectionId === col.id ? 'var(--gw-accent)' : 'var(--gw-border)',
                        backgroundColor: 'var(--gw-canvas)',
                      }}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        {editingCollectionId === col.id ? (
                          <form
                            className="flex min-w-0 flex-1 items-center gap-1.5"
                            onSubmit={(e) => {
                              e.preventDefault();
                              const name = editingCollectionName.trim();
                              if (!name) {
                                showToast('请输入收藏夹名称', 'error');
                                return;
                              }
                              renameCollection(col.id, name);
                              setEditingCollectionId(null);
                              setEditingCollectionName('');
                              showToast(`已重命名为「${name}」`, 'success');
                            }}
                          >
                            <input
                              autoFocus
                              value={editingCollectionName}
                              onChange={(e) => setEditingCollectionName(e.target.value)}
                              aria-label="收藏夹新名称"
                              className="min-w-0 flex-1 rounded-lg border px-2.5 py-1 text-xs outline-none"
                              style={{
                                borderColor: 'var(--gw-accent)',
                                backgroundColor: 'var(--gw-card)',
                                color: 'var(--gw-ink-primary)',
                              }}
                            />
                            <button
                              type="submit"
                              className="rounded-lg px-2.5 py-1 text-[11px] font-bold text-white"
                              style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                            >
                              保存
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCollectionId(null);
                                setEditingCollectionName('');
                              }}
                              className="rounded-lg border px-2 py-1 text-[11px] font-semibold"
                              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                            >
                              取消
                            </button>
                          </form>
                        ) : (
                          <span className="min-w-0 truncate text-sm font-bold">
                            📁 {col.name} ({col.repoIds.length})
                          </span>
                        )}
                        {editingCollectionId !== col.id && (confirming ? (
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                deleteCollection(col.id);
                                setConfirmAction(null);
                                showToast(`已删除收藏夹「${col.name}」`, 'info');
                              }}
                              className="rounded-lg px-2.5 py-1 text-[11px] font-bold text-white"
                              style={{ backgroundColor: 'var(--gw-danger)' }}
                            >
                              确认删除
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmAction(null)}
                              className="rounded-lg border px-2 py-1 text-[11px] font-semibold"
                              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCollectionId(col.id);
                                setEditingCollectionName(col.name);
                                setConfirmAction(null);
                              }}
                              className="rounded-md p-1 opacity-65 hover:opacity-100"
                              style={{ color: 'var(--gw-accent)' }}
                              title={`重命名收藏夹 ${col.name}`}
                              aria-label={`重命名收藏夹 ${col.name}`}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmAction({ type: 'deleteCollection', id: col.id })}
                              className="shrink-0 text-xs opacity-65 hover:opacity-100"
                              style={{ color: 'var(--gw-danger)' }}
                              title={`删除收藏夹 ${col.name}`}
                              aria-label={`删除收藏夹 ${col.name}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                      {col.repoIds.length > 0 ? (
                        <div className="mt-2.5 space-y-1.5">
                          {col.repoIds.map((rid) => {
                            const repo = resolveRepo(rid);
                            return (
                              <div
                                key={rid}
                                className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-2"
                                style={{
                                  borderColor: 'var(--gw-border)',
                                  backgroundColor: 'var(--gw-card)',
                                }}
                              >
                                <button
                                  type="button"
                                  onClick={() => openRepoDetail(repo)}
                                  className="min-w-0 flex-1 text-left"
                                >
                                  <div
                                    className="truncate font-mono text-xs font-bold"
                                    style={{ color: 'var(--gw-ink-primary)' }}
                                  >
                                    {repo.id}
                                  </div>
                                  <div
                                    className="truncate text-[11px]"
                                    style={{ color: 'var(--gw-ink-muted)' }}
                                  >
                                    {repo.zhTitle && repo.zhTitle !== repo.id
                                      ? repo.zhTitle
                                      : repo.desc || '点击查看详情'}
                                    {repo.language ? ` · ${repo.language}` : ''}
                                  </div>
                                </button>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  {repo.stars > 0 && (
                                    <span
                                      className="text-[11px] font-semibold"
                                      style={{ color: 'var(--gw-ink-secondary)' }}
                                    >
                                      ★ {formatCompactNumber(repo.stars)}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => removeRepoFromCollection(col.id, rid)}
                                    aria-label={`从收藏夹移除 ${rid}`}
                                    title="从收藏夹移除"
                                    className="rounded-md p-1 hover:opacity-80"
                                    style={{ color: 'var(--gw-ink-muted)' }}
                                  >
                                    <X className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <div className="mt-2">
                          <EmptyState
                            icon={Folder}
                            text="暂无项目，可在仓库详情页点击「收藏夹」加入。"
                            compact
                          />
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}

          {libTab === 'notes' && (
            <div className="space-y-2.5">
              {noteEntries.length === 0 ? (
                <EmptyState
                  icon={StickyNote}
                  text="暂无私密笔记，打开任意项目详情即可记录部署踩坑与灵感。"
                />
              ) : (
                noteEntries.map(({ repo, content }) => (
                  <div
                    key={repo.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => openRepoDetail(repo)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openRepoDetail(repo);
                      }
                    }}
                    className="cursor-pointer rounded-xl border p-3.5 transition-colors hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2"
                    style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
                  >
                    <div className="font-mono text-xs font-bold" style={{ color: 'var(--gw-accent)' }}>
                      {repo.id}
                    </div>
                    <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-xs" style={{ color: 'var(--gw-ink-secondary)' }}>
                      {content}
                    </p>
                  </div>
                ))
              )}
            </div>
          )}

          {libTab === 'tags' && (
            <div className="space-y-3">
              {tagEntries.length > 0 && (
                <input
                  value={tagFilter}
                  onChange={(e) => setTagFilter(e.target.value)}
                  placeholder="按仓库名、简介或 #标签 筛选…"
                  aria-label="筛选自定义标签"
                  className="w-full rounded-xl border px-3 py-2 text-xs outline-none"
                  style={{
                    borderColor: 'var(--gw-border)',
                    backgroundColor: 'var(--gw-canvas)',
                    color: 'var(--gw-ink-primary)',
                  }}
                />
              )}
              {tagEntries.length === 0 ? (
                <EmptyState
                  icon={Tag}
                  text="暂无自定义标签，在任意项目详情页底部即可添加 #标签（最多 8 个）。"
                />
              ) : filteredTagEntries.length === 0 ? (
                <EmptyState icon={Tag} text={`未找到匹配「${tagFilter}」的自定义标签。`} />
              ) : (
                <div className="space-y-2">
                  {filteredTagEntries.map(({ repo, tags }) => (
                    <div
                      key={repo.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3"
                      style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
                    >
                      <button
                        type="button"
                        onClick={() => openRepoDetail(repo)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="truncate font-mono text-xs font-bold" style={{ color: 'var(--gw-ink-primary)' }}>
                          {repo.id}
                        </div>
                        <div className="truncate text-[11px]" style={{ color: 'var(--gw-ink-muted)' }}>
                          {repo.zhTitle || repo.desc || '点击查看详情'}
                        </div>
                      </button>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-md px-2 py-0.5 text-[11px] font-semibold"
                            style={{
                              backgroundColor: 'var(--gw-accent-soft)',
                              color: 'var(--gw-accent)',
                            }}
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {libTab === 'offline' && (
            <div className="space-y-3">
              {(() => {
                const usage = storage.getStorageUsageSummary();
                return (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-[11px]"
                    style={{
                      borderColor: 'var(--gw-border)',
                      backgroundColor: 'var(--gw-canvas)',
                      color: 'var(--gw-ink-muted)',
                    }}
                  >
                    <span>
                      本地存储占用：总计 <strong style={{ color: 'var(--gw-ink-primary)' }}>{usage.totalKB} KB</strong>
                      （离线 README {usage.readmesKB} KB · 仓库缓存 {usage.cacheKB} KB · 快照 {usage.snapshotsKB} KB）
                    </span>
                    {offlineEntries.length > 0 &&
                      (confirmAction?.type === 'clearOffline' ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              clearOfflineReadmes();
                              setConfirmAction(null);
                            }}
                            className="rounded-lg px-2 py-1 text-[11px] font-bold text-white"
                            style={{ backgroundColor: 'var(--gw-danger)' }}
                          >
                            确认清空
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmAction(null)}
                            className="rounded-lg border px-2 py-1 text-[11px] font-semibold"
                            style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmAction({ type: 'clearOffline' })}
                          className="inline-flex items-center gap-1 font-semibold"
                          style={{ color: 'var(--gw-danger)' }}
                        >
                          <Trash2 className="h-3 w-3" />
                          清空全部离线文档
                        </button>
                      ))}
                  </div>
                );
              })()}
              {offlineEntries.length === 0 ? (
                <EmptyState
                  icon={BookOpen}
                  text="暂无已缓存的 README，前往「每日早报」可一键缓存整期文档。"
                />
              ) : (
                offlineEntries.map(({ repo, entry }) => (
                  <div
                    key={repo.id}
                    className="flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5"
                    style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-mono text-xs font-bold">{repo.id}</div>
                      <div className="text-[11px]" style={{ color: 'var(--gw-ink-muted)' }}>
                        {entry.chineseMarkdown ? '含官方中文 README · ' : ''}
                        约 {Math.max(1, Math.round(entry.originalMarkdown.length / 1024))} KB
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openReadmeReader(repo)}
                        className="rounded-lg px-3 py-1.5 text-xs font-bold text-white"
                        style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                      >
                        立即精读
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteOfflineReadme(repo.id)}
                        aria-label={`删除 ${repo.id} 离线缓存`}
                        title="删除此篇离线缓存"
                        className="rounded-lg border p-1.5 transition-opacity hover:opacity-80"
                        style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-danger)' }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {libTab === 'history' && (
            <div className="space-y-3">
              {readRepoHistory.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={historyFilter}
                    onChange={(e) => setHistoryFilter(e.target.value)}
                    placeholder="按仓库名、简介或语言筛选浏览记录…"
                    className="min-w-0 flex-1 rounded-xl border px-3 py-1.5 text-xs outline-none"
                    style={{
                      borderColor: 'var(--gw-border)',
                      backgroundColor: 'var(--gw-canvas)',
                      color: 'var(--gw-ink-primary)',
                    }}
                  />
                  {confirmAction?.type === 'clearHistory' ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          clearReadHistory();
                          setHistoryFilter('');
                          setConfirmAction(null);
                        }}
                        className="rounded-lg px-2.5 py-1.5 text-[11px] font-bold text-white"
                        style={{ backgroundColor: 'var(--gw-danger)' }}
                      >
                        确认清空
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="rounded-lg border px-2 py-1.5 text-[11px] font-semibold"
                        style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmAction({ type: 'clearHistory' })}
                      className="inline-flex shrink-0 items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-semibold"
                      style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-danger)' }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      清空历史
                    </button>
                  )}
                </div>
              )}
              <RepoCompactList
                items={historyRepos}
                emptyIcon={History}
                emptyText={
                  readRepoHistory.length > 0
                    ? `未找到匹配「${historyFilter}」的浏览记录。`
                    : '还没有浏览记录，打开任意开源项目详情或 README 后会自动记录在这里。'
                }
                emptyActionLabel={readRepoHistory.length === 0 ? '去发现逛逛' : undefined}
                onEmptyAction={readRepoHistory.length === 0 ? () => setActiveTab('discover') : undefined}
                onOpen={openRepoDetail}
                onRead={openReadmeReader}
              />
            </div>
          )}
        </div>
      </section>

      {/* 3. Explainable Local Interest Profile */}
      <section
        className="rounded-2xl border p-5"
        style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Brain className="h-4 w-4" style={{ color: 'var(--gw-accent)' }} />
            <h3 className="text-sm font-extrabold">本地可解释兴趣画像（7 天半衰期）</h3>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={settings.privacyDisableInterestTracking}
                onChange={(e) => updateSettings({ privacyDisableInterestTracking: e.target.checked })}
                className="h-4 w-4 shrink-0 cursor-pointer rounded accent-[var(--gw-accent)]"
              />
              暂停兴趣学习
            </label>
            {interestEvidences.length > 0 &&
              (confirmAction?.type === 'clearInterest' ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      clearInterestProfile();
                      setConfirmAction(null);
                    }}
                    className="rounded-lg px-2.5 py-1 text-[11px] font-bold text-white"
                    style={{ backgroundColor: 'var(--gw-danger)' }}
                  >
                    确认清空
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAction(null)}
                    className="rounded-lg border px-2 py-1 text-[11px] font-semibold"
                    style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmAction({ type: 'clearInterest' })}
                  className="font-semibold"
                  style={{ color: 'var(--gw-danger)' }}
                >
                  一键清空
                </button>
              ))}
          </div>
        </div>
        <p className="mt-1 text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
          所有推荐权重均在浏览器本地透明计算，点击任意标签可屏蔽或恢复该兴趣信号：
        </p>

        {interestEvidences.length === 0 ? (
          <div className="mt-3 text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
            浏览、标星或精读项目后，你的透明兴趣证据会出现在这里。
          </div>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            {interestEvidences.slice(0, 18).map((ev) => {
              const score = decayedWeight(ev);
              return (
                <button
                  key={ev.key}
                  type="button"
                  onClick={() => toggleInterestBlock(ev.key)}
                  className="inline-flex items-center gap-1.5 rounded-xl border px-2.5 py-1 text-xs font-semibold transition-opacity"
                  style={{
                    borderColor: ev.blocked ? 'var(--gw-border)' : 'var(--gw-accent)',
                    backgroundColor: ev.blocked ? 'var(--gw-chip-bg)' : 'var(--gw-accent-soft)',
                    color: ev.blocked ? 'var(--gw-ink-muted)' : 'var(--gw-accent)',
                    textDecoration: ev.blocked ? 'line-through' : 'none',
                  }}
                  title={`来源仓库数：${ev.sourceRepos.length}，点击${ev.blocked ? '恢复' : '屏蔽'}`}
                >
                  <span>{ev.label}</span>
                  <span className="font-mono text-[10px] opacity-80">{score.toFixed(1)}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Hidden Repositories Recovery */}
        {hiddenRepoList.length > 0 && (
          <div className="mt-4 border-t pt-3.5" style={{ borderColor: 'var(--gw-border)' }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center gap-1.5 text-xs font-bold" style={{ color: 'var(--gw-ink-secondary)' }}>
                <EyeOff className="h-3.5 w-3.5" />
                已隐藏的仓库 ({hiddenRepoList.length}) · 点击恢复展示
              </div>
              {confirmAction?.type === 'clearHidden' ? (
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      clearHiddenRepos();
                      setConfirmAction(null);
                    }}
                    className="rounded-lg px-2 py-0.5 text-[11px] font-bold text-white"
                    style={{ backgroundColor: 'var(--gw-danger)' }}
                  >
                    确认全部恢复
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAction(null)}
                    className="rounded-lg border px-2 py-0.5 text-[11px] font-semibold"
                    style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmAction({ type: 'clearHidden' })}
                  className="text-[11px] font-semibold hover:underline"
                  style={{ color: 'var(--gw-accent)' }}
                >
                  全部恢复
                </button>
              )}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {hiddenRepoList.map((rid) => (
                <button
                  key={rid}
                  type="button"
                  onClick={() => unhideRepo(rid)}
                  className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 font-mono text-[11px] font-semibold transition-opacity hover:opacity-80"
                  style={{
                    borderColor: 'var(--gw-border)',
                    backgroundColor: 'var(--gw-canvas)',
                    color: 'var(--gw-ink-secondary)',
                  }}
                  title={`点击取消隐藏 ${rid}`}
                >
                  {rid} ×
                </button>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 4. Settings: Theme + Data Source + AI Center */}
      <div className="grid gap-5 md:grid-cols-2">
        {/* Theme & Data Source */}
        <section
          className="space-y-4 rounded-2xl border p-5"
          style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
        >
          <div>
            <h3 className="text-sm font-extrabold">外观主题</h3>
            <div className="mt-2.5 grid grid-cols-3 gap-2">
              {themes.map((t) => {
                const Icon = t.icon;
                const active = settings.theme === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTheme(t.id)}
                    className="flex flex-col items-center gap-1 rounded-xl border p-2.5 text-center transition-all"
                    style={{
                      borderColor: active ? 'var(--gw-accent)' : 'var(--gw-border)',
                      backgroundColor: active ? 'var(--gw-accent-soft)' : 'var(--gw-canvas)',
                    }}
                  >
                    <Icon className="h-4 w-4" style={{ color: active ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)' }} />
                    <span className="text-xs font-bold">{t.label}</span>
                    <span className="text-[10px]" style={{ color: 'var(--gw-ink-muted)' }}>
                      {t.desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="border-t pt-4" style={{ borderColor: 'var(--gw-border)' }}>
            <div className="flex items-center gap-1.5 text-sm font-extrabold">
              <Database className="h-4 w-4" style={{ color: 'var(--gw-accent)' }} />
              静态数据源与图片加速
            </div>
            <p className="mt-1 text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
              默认优先使用同源 GitHub Pages，故障自动回退 jsDelivr CDN；Fork 自建用户可填入自己的源地址。
            </p>
            <div className="mt-2.5 space-y-2">
              <input
                value={dataUrlDraft}
                onChange={(e) => setDataUrlDraft(e.target.value)}
                placeholder="自定义静态源（留空则自动多源回退）"
                className="w-full min-w-0 rounded-xl border px-3 py-2 text-xs outline-none"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-canvas)',
                  color: 'var(--gw-ink-primary)',
                }}
              />
              <input
                value={proxyDraft}
                onChange={(e) => setProxyDraft(e.target.value)}
                placeholder="图片代理模板（可选，如 https://wsrv.nl/?url={url}）"
                className="w-full min-w-0 rounded-xl border px-3 py-2 text-xs outline-none"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-canvas)',
                  color: 'var(--gw-ink-primary)',
                }}
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleSaveDataSources}
                  className="rounded-xl px-3.5 py-2 text-xs font-bold text-white"
                  style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                >
                  保存数据源
                </button>
                <button
                  type="button"
                  onClick={() => void handleProbeSources()}
                  disabled={probing}
                  className="rounded-xl border px-3.5 py-2 text-xs font-bold"
                  style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-primary)' }}
                >
                  {probing ? '测速中…' : '多源测速'}
                </button>
              </div>
              {probeResults && (
                <div className="space-y-1.5 pt-1">
                  {probeResults.map((r) => (
                    <div
                      key={r.baseUrl}
                      className="flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px]"
                      style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
                    >
                      <span className="min-w-0 truncate font-semibold">{r.label}</span>
                      <span
                        className="min-w-0 max-w-[60%] truncate text-right"
                        style={{ color: r.ok ? 'var(--gw-success)' : 'var(--gw-danger)' }}
                        title={r.ok ? `${r.latencyMs} ms · ${r.latestDaily}` : r.error}
                      >
                        {r.ok ? `${r.latencyMs} ms · ${r.latestDaily}` : r.error}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* AI Model Center */}
        <section
          className="space-y-3 rounded-2xl border p-5"
          style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-sm font-extrabold">
              <Cpu className="h-4 w-4" style={{ color: 'var(--gw-accent)' }} />
              AI 模型中心（OpenAI 兼容）
            </div>
            <span className="text-[11px] font-semibold" style={{ color: 'var(--gw-ink-muted)' }}>
              今日 {formatCompactNumber(usedTokensToday)} / {formatCompactNumber(settings.aiDailyTokenBudget)} tokens
            </span>
          </div>

          {hasTokenUsageData ? (
            <div
              className="h-1.5 w-full overflow-hidden rounded-full"
              role="progressbar"
              aria-label="今日 AI Token 用量"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={tokenUsagePct}
              style={{ backgroundColor: 'var(--gw-chip-bg)' }}
            >
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${tokenUsagePct}%`,
                  backgroundColor: tokenUsagePct > 85 ? 'var(--gw-danger)' : 'var(--gw-accent)',
                }}
              />
            </div>
          ) : (
            <div className="text-[11px] font-medium" style={{ color: 'var(--gw-ink-muted)' }}>
              暂无数据
            </div>
          )}

          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {AI_PROVIDER_PRESETS.map((p) => {
              const active = settings.aiPresetId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    const nextBase = p.baseUrl || aiBaseUrlDraft;
                    const nextModel = p.defaultModel || aiModelDraft;
                    setAiBaseUrlDraft(nextBase);
                    setAiModelDraft(nextModel);
                    updateSettings({
                      aiPresetId: p.id,
                      aiBaseUrl: nextBase,
                      aiModel: nextModel,
                    });
                  }}
                  title={p.name}
                  className="flex h-full min-h-12 w-full items-center justify-center rounded-xl border px-2.5 py-1.5 text-center text-xs font-bold leading-snug transition-colors"
                  style={{
                    borderColor: active ? 'var(--gw-accent)' : 'var(--gw-border)',
                    backgroundColor: active ? 'var(--gw-accent-soft)' : 'var(--gw-canvas)',
                    color: active ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                  }}
                >
                  <span className="line-clamp-2 text-balance">{p.name}</span>
                </button>
              );
            })}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSaveAiConfig();
            }}
            className="space-y-2"
          >
            <input
              value={aiBaseUrlDraft}
              onChange={(e) => setAiBaseUrlDraft(e.target.value)}
              placeholder="API Base URL（如 https://api.deepseek.com/v1）"
              className="w-full min-w-0 rounded-xl border px-3 py-2 text-xs outline-none"
              style={{
                borderColor: 'var(--gw-border)',
                backgroundColor: 'var(--gw-canvas)',
                color: 'var(--gw-ink-primary)',
              }}
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                value={aiModelDraft}
                onChange={(e) => setAiModelDraft(e.target.value)}
                placeholder="模型名称"
                className="w-full min-w-0 rounded-xl border px-3 py-2 text-xs outline-none"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-canvas)',
                  color: 'var(--gw-ink-primary)',
                }}
              />
              <input
                type="number"
                min={0}
                value={aiBudgetDraft}
                onChange={(e) => setAiBudgetDraft(e.target.value)}
                placeholder="每日 Token 预算"
                className="w-full min-w-0 rounded-xl border px-3 py-2 text-xs outline-none"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-canvas)',
                  color: 'var(--gw-ink-primary)',
                }}
              />
            </div>
            <input
              type="password"
              autoComplete="off"
              value={aiKeyDraft}
              onChange={(e) => setAiKeyDraft(e.target.value)}
              placeholder="API Key（仅存本地浏览器，Ollama 可留空）"
              className="w-full min-w-0 rounded-xl border px-3 py-2 text-xs outline-none"
              style={{
                borderColor: 'var(--gw-border)',
                backgroundColor: 'var(--gw-canvas)',
                color: 'var(--gw-ink-primary)',
              }}
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                className="rounded-xl px-3.5 py-2 text-xs font-bold text-white"
                style={{ backgroundColor: 'var(--gw-accent-solid)' }}
              >
                保存配置
              </button>
              <button
                type="button"
                onClick={() => void handleTestAi()}
                disabled={testingAi}
                className="inline-flex items-center gap-1 rounded-xl border px-3.5 py-2 text-xs font-bold disabled:opacity-60"
                style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-primary)' }}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                {testingAi ? '测试中…' : '测试连通性'}
              </button>
            </div>
          </form>
        </section>
      </div>

      {/* 4.5 Local Data Backup & Knowledge Export */}
      <section
        className="rounded-2xl border p-5"
        style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-extrabold">本地数据备份与知识导出</h3>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
              跨设备迁移收藏夹、稍后读、私密笔记、自定义频道与雷达配置（备份 JSON 严格剔除 GitHub Token 与 AI Key）。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportBackupJson}
              className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition-colors hover:opacity-85"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-primary)' }}
            >
              <Download className="h-3.5 w-3.5" />
              导出备份 JSON
            </button>
            <button
              type="button"
              onClick={() => backupFileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition-colors hover:opacity-85"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-primary)' }}
            >
              <Upload className="h-3.5 w-3.5" />
              导入备份 JSON
            </button>
            <button
              type="button"
              onClick={handleExportNotesMarkdown}
              className="inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition-colors hover:opacity-85"
              style={{
                borderColor: 'var(--gw-accent)',
                backgroundColor: 'var(--gw-accent-soft)',
                color: 'var(--gw-accent)',
              }}
            >
              <FileDown className="h-3.5 w-3.5" />
              导出笔记 Markdown
            </button>
            <input
              ref={backupFileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleImportBackupFile(e)}
              className="hidden"
              aria-label="选择备份 JSON 文件"
            />
          </div>
        </div>
      </section>

      {/* 5. Android APK & Repo Footer */}
      <section
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border p-4"
        style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
      >
        <div>
          <div className="text-sm font-extrabold">GitWan（极玩开源）多端生态</div>
          <div className="text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
            Web 版与 Android 客户端共享同一套零成本云端早报与技术栈内容池，MIT 开源。
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href={REPO_RELEASES_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold text-white"
            style={{ backgroundColor: 'var(--gw-accent-solid)' }}
          >
            <Download className="h-3.5 w-3.5" />
            下载 Android APK
          </a>
          <a
            href={REPO_GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-bold"
            style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-primary)' }}
          >
            <ExternalLink className="h-3.5 w-3.5" />
            查看源码 / Fork 自建
          </a>
        </div>
      </section>

      {/* Backup Import Preview & Confirmation Modal */}
      {pendingBackup && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="确认导入 GitWan 备份"
          onClick={() => setPendingBackup(null)}
          className="fixed inset-0 z-[65] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
        >
          <div
            ref={backupModalRef}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border p-5 shadow-2xl"
            style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
          >
            <h3 className="text-base font-extrabold">确认导入备份文件</h3>
            <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--gw-ink-muted)' }}>
              已解析备份（导出时间：{pendingBackup.exportedAt.slice(0, 19).replace('T', ' ')}）：
            </p>
            <div
              className="mt-3 grid grid-cols-2 gap-2 rounded-xl border p-3 text-xs"
              style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
            >
              <div>收藏夹：<strong>{pendingBackup.collections.length}</strong> 个</div>
              <div>私密笔记：<strong>{Object.keys(pendingBackup.notes).length}</strong> 篇</div>
              <div>稍后读：<strong>{pendingBackup.readLaterIds.length}</strong> 条</div>
              <div>自定义频道：<strong>{pendingBackup.customChannels.length}</strong> 个</div>
              <div>雷达置顶：<strong>{pendingBackup.radarPinned.length}</strong> 仓</div>
              <div>隐藏仓库：<strong>{pendingBackup.hiddenRepoIds?.length ?? 0}</strong> 仓</div>
              <div>标星仓库：<strong>{pendingBackup.starredIds?.length ?? 0}</strong> 仓</div>
              <div>
                自定义标签：<strong>{Object.values(pendingBackup.repoTags ?? {}).reduce((n, tags) => n + tags.length, 0)}</strong> 个
              </div>
            </div>
            <p className="mt-2.5 text-[11px] leading-relaxed" style={{ color: 'var(--gw-ink-muted)' }}>
              「合并导入」保留本机现有数据并追加新条目；「覆盖导入」将使用备份文件完整替换本地收藏、笔记与频道。
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingBackup(null)}
                className="rounded-xl border px-3.5 py-2 text-xs font-semibold"
                style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => confirmImportBackup('replace')}
                className="rounded-xl border px-3.5 py-2 text-xs font-bold"
                style={{ borderColor: 'var(--gw-danger)', color: 'var(--gw-danger)' }}
              >
                覆盖导入
              </button>
              <button
                type="button"
                onClick={() => confirmImportBackup('merge')}
                className="rounded-xl px-4 py-2 text-xs font-bold text-white"
                style={{ backgroundColor: 'var(--gw-accent-solid)' }}
              >
                合并导入（推荐）
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function EmptyState({
  icon: Icon,
  text,
  actionLabel,
  onAction,
  compact = false,
}: {
  icon: LucideIcon;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  compact?: boolean;
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-2 text-center ${
        compact ? 'py-4' : 'py-6'
      }`}
    >
      <span
        aria-hidden="true"
        className={`flex items-center justify-center rounded-full ${
          compact ? 'h-8 w-8' : 'h-9 w-9'
        }`}
        style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-muted)' }}
      >
        <Icon className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
      </span>
      <p className="max-w-md text-xs leading-relaxed" style={{ color: 'var(--gw-ink-muted)' }}>
        {text}
      </p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-0.5 inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors hover:opacity-85"
          style={{
            borderColor: 'var(--gw-accent)',
            backgroundColor: 'var(--gw-accent-soft)',
            color: 'var(--gw-accent)',
          }}
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

function RepoCompactList({
  items,
  emptyText,
  emptyIcon,
  emptyActionLabel,
  onEmptyAction,
  onOpen,
  onRead,
}: {
  items: RepoItem[];
  emptyText: string;
  emptyIcon: LucideIcon;
  emptyActionLabel?: string;
  onEmptyAction?: () => void;
  onOpen: (repo: RepoItem) => void;
  onRead: (repo: RepoItem) => void;
}) {
  if (items.length === 0) {
    return (
      <EmptyState
        icon={emptyIcon}
        text={emptyText}
        actionLabel={emptyActionLabel}
        onAction={onEmptyAction}
      />
    );
  }
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {items.map((repo) => (
        <div
          key={repo.id}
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
          className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border p-3 transition-colors hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2"
          style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
        >
          <div className="min-w-0 flex-1">
            <div className="truncate font-mono text-xs font-bold">{repo.id}</div>
            <div className="mt-0.5 truncate text-[11px]" style={{ color: 'var(--gw-ink-muted)' }}>
              {repo.zhTitle || repo.desc || '点击查看详情'}
            </div>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRead(repo);
            }}
            className="shrink-0 rounded-lg border px-2.5 py-1 text-[11px] font-bold"
            style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-accent)' }}
          >
            README
          </button>
        </div>
      ))}
    </div>
  );
}
