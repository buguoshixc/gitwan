import { useEffect, useMemo, useRef, useState } from 'react';
import { Marked } from 'marked';
import {
  Bookmark,
  BookOpen,
  Bot,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  EyeOff,
  FolderPlus,
  GitCompareArrows,
  GitFork,
  Link2,
  Scale,
  Sparkles,
  Star,
  StickyNote,
  Tag,
  Terminal,
  UserCheck,
  UserPlus,
  X,
  ZoomIn,
} from 'lucide-react';
import type { RepoItem } from '../types/gitwan';
import {
  buildAgentInstallPrompt,
  formatCompactNumber,
  formatRelativeDate,
  languageColor,
  rewriteImageUrl,
} from '../lib/constants';
import { isSafeHttpUrl } from '../lib/urlSafety';
import { sanitizeRichHtml } from '../lib/safeHtml';
import { useFocusTrap } from '../lib/useFocusTrap';
import { aiComplete } from '../lib/aiClient';
import { fetchOwnerRepos } from '../lib/githubApi';
import { buildShareUrl } from '../lib/router';
import { getMaintenancePulse, isNewStarRepo } from '../lib/repoInsights';
import { useApp } from '../context/AppContext';
import { GeekPoster } from './GeekPoster';

const briefMarked = new Marked({ gfm: true, breaks: true });
const aiBriefCache = new Map<string, string>();

function normalizeComparableText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function getTitleSuffixes(title: string): string[] {
  const suffixes: string[] = [];
  for (const match of title.matchAll(/\s+[·—]\s+/g)) {
    if (match.index === undefined) continue;
    const suffix = normalizeComparableText(title.slice(match.index + match[0].length));
    if (suffix) suffixes.push(suffix.toLowerCase());
  }
  return suffixes;
}

function compactCountVariants(value: number): string[] {
  const rounded = Math.round(value);
  const variants = [String(rounded), formatCompactNumber(value)];
  try {
    variants.push(rounded.toLocaleString('en-US'));
  } catch {
    // ignore locale formatting failure and keep numeric/compact variants
  }
  for (const compact of [...variants]) {
    const trimmed = compact.replace(/\.0(k|m)$/i, '$1');
    if (trimmed !== compact) variants.push(trimmed);
  }
  return Array.from(new Set(variants.map((v) => v.toLowerCase().replace(/,/g, ''))));
}

function extractCountTokens(text: string): string[] {
  const tokens: string[] = [];
  for (const match of text.replace(/,/g, '').matchAll(/(\d+(?:\.\d+)?)\s*(k|m|w|万)?/gi)) {
    tokens.push(`${match[1]}${(match[2] ?? '').toLowerCase()}`);
  }
  return tokens;
}

function isChipDuplicateHighlight(rawHighlight: string, repo: RepoItem): boolean {
  const highlight = normalizeComparableText(rawHighlight);
  if (!highlight) return true;
  const lower = highlight.toLowerCase();

  if (repo.language) {
    const lang = normalizeComparableText(repo.language).toLowerCase();
    if (lower === lang) return true;
    const labeled =
      highlight.match(/^(?:主要)?(?:开发)?语言\s*[:：]?\s*(.+)$/) ??
      highlight.match(/^(.+?)\s*语言$/);
    if (labeled && normalizeComparableText(labeled[1]).toLowerCase() === lang) return true;
  }

  if (repo.license) {
    const license = normalizeComparableText(repo.license).toLowerCase();
    const core = lower
      .replace(/^(?:开源)?(?:协议|许可证|license)\s*[:：]?\s*/i, '')
      .replace(/\s*(?:开源)?(?:协议|许可证|license)$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (lower === license || core === license) return true;
  }

  const tokens = extractCountTokens(highlight);
  if (tokens.length === 0) return false;
  const hasStarWord = /(★|⭐|\bstars?\b|星标|星)/i.test(highlight);

  const delta = repo.starsDelta24h ?? 0;
  if (delta > 0 && hasStarWord) {
    const deltaVariants = compactCountVariants(delta);
    const deltaHint = /(今日|今天|当天|24\s*h|24\s*小时|单日|每日|日增|新增|增长|\/\s*(?:日|天))/i.test(highlight);
    const pureCount = /^[+＋]?\s*[\d.,]+\s*(?:k|m|w|万)?\s*(?:\bstars?\b|★|⭐|星标|星)?$/i.test(highlight);
    if ((deltaHint || pureCount) && tokens.some((t) => deltaVariants.includes(t))) return true;
  }

  const stars = repo.stars ?? 0;
  if (stars > 0 && hasStarWord) {
    const starVariants = compactCountVariants(stars);
    const starCore = highlight.replace(
      /(今日|今天|24\s*h|24\s*小时|\/\s*(?:日|天)|每日|日增|新增|增长|总共|累计|已有|拥有|约|超过|超|破|达|\bstars?\b|★|⭐|星标|星|\s|[+＋:：,，])/gi,
      '',
    );
    if (
      starCore &&
      /^\d+(?:\.\d+)?(?:k|m|w|万)?$/i.test(starCore) &&
      tokens.some((t) => starVariants.includes(t))
    ) {
      return true;
    }
  }

  if (typeof repo.forks === 'number' && repo.forks > 0 && /(?:forks?|分叉)/i.test(highlight)) {
    const forkVariants = compactCountVariants(repo.forks);
    const forkCore = highlight.replace(
      /(?:forks?|分叉|约|超过|超|破|达|已有|拥有|总共|累计|\s|[+＋:：,，])/gi,
      '',
    );
    if (
      forkCore &&
      /^\d+(?:\.\d+)?(?:k|m|w|万)?$/i.test(forkCore) &&
      tokens.some((t) => forkVariants.includes(t))
    ) {
      return true;
    }
  }

  return false;
}

export function RepoDetailModal() {
  const {
    activeDetailRepo,
    activeReaderRepo,
    closeRepoDetail,
    openRepoDetail,
    openReadmeReader,
    starredIds,
    toggleStar,
    followedLogins,
    toggleFollow,
    isReadLater,
    toggleReadLater,
    isInCompare,
    toggleCompareRepo,
    isRepoHidden,
    hideRepo,
    unhideRepo,
    collections,
    isRepoInCollection,
    createCollection,
    toggleRepoInCollection,
    getRepoNote,
    saveNote,
    getRepoTags,
    addRepoTag,
    removeRepoTag,
    settings,
    githubToken,
    getAiRuntimeConfig,
    jumpToTopicSearch,
    showToast,
  } = useApp();

  const [imgIndex, setImgIndex] = useState(0);
  const [failedImages, setFailedImages] = useState<string[]>([]);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [aiBriefState, setAiBriefState] = useState<{ repoId: string; content: string } | null>(null);
  const [loadingBrief, setLoadingBrief] = useState(false);
  const [showNoteEditor, setShowNoteEditor] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [showCollectionPicker, setShowCollectionPicker] = useState(false);
  const [newColName, setNewColName] = useState('');
  const [tagDraft, setTagDraft] = useState('');
  const [ownerReposState, setOwnerReposState] = useState<{ repoId: string; items: RepoItem[] } | null>(null);
  const [loadingOwnerRepos, setLoadingOwnerRepos] = useState(false);

  const activeRepoIdRef = useRef<string | null>(null);
  const briefReqIdRef = useRef(0);
  const briefAbortRef = useRef<AbortController | null>(null);
  const ownerReposReqIdRef = useRef(0);
  const ownerReposAbortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const lightboxRef = useRef<HTMLDivElement | null>(null);

  const repo = activeDetailRepo;
  activeRepoIdRef.current = repo?.id ?? null;

  useFocusTrap(dialogRef, Boolean(repo && !activeReaderRepo && !lightboxOpen), true);
  useFocusTrap(lightboxRef, Boolean(repo && lightboxOpen), true);

  const allImages = useMemo(() => {
    if (!repo) return [];
    return (repo.images ?? [])
      .map((u) => rewriteImageUrl(u, settings.imageProxyTemplate))
      .filter((u) => isSafeHttpUrl(u));
  }, [repo, settings.imageProxyTemplate]);

  const validImages = useMemo(() => {
    if (failedImages.length === 0) return allImages;
    const failedSet = new Set(failedImages);
    return allImages.filter((u) => !failedSet.has(u));
  }, [allImages, failedImages]);

  useEffect(() => {
    briefReqIdRef.current += 1;
    briefAbortRef.current?.abort();
    briefAbortRef.current = null;
    ownerReposReqIdRef.current += 1;
    ownerReposAbortRef.current?.abort();
    ownerReposAbortRef.current = null;
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    setImgIndex(0);
    setFailedImages([]);
    setAvatarFailed(false);
    setLightboxOpen(false);
    setCopiedPrompt(false);
    const cachedBrief = repo ? aiBriefCache.get(repo.id.toLowerCase()) : undefined;
    setAiBriefState(repo && cachedBrief ? { repoId: repo.id, content: cachedBrief } : null);
    setLoadingBrief(false);
    setShowNoteEditor(false);
    setShowCollectionPicker(false);
    setNewColName('');
    setTagDraft('');
    setOwnerReposState(null);
    setLoadingOwnerRepos(false);
    setNoteDraft(repo ? (getRepoNote(repo.id)?.content ?? '') : '');
    if (bodyScrollRef.current) {
      bodyScrollRef.current.scrollTop = 0;
    }
  }, [repo?.id]);

  useEffect(() => {
    setFailedImages([]);
    setAvatarFailed(false);
    setImgIndex(0);
  }, [settings.imageProxyTemplate]);

  useEffect(() => {
    if (validImages.length === 0 && lightboxOpen) {
      setLightboxOpen(false);
    } else if (imgIndex >= validImages.length && validImages.length > 0) {
      setImgIndex(0);
    }
  }, [validImages.length, imgIndex, lightboxOpen]);

  useEffect(() => {
    return () => {
      briefAbortRef.current?.abort();
      briefAbortRef.current = null;
      ownerReposAbortRef.current?.abort();
      ownerReposAbortRef.current = null;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!repo || activeReaderRepo) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (lightboxOpen) setLightboxOpen(false);
        else closeRepoDetail();
      } else if (lightboxOpen && validImages.length > 1) {
        if (e.key === 'ArrowLeft') {
          setImgIndex((i) => (i - 1 + validImages.length) % validImages.length);
        } else if (e.key === 'ArrowRight') {
          setImgIndex((i) => (i + 1) % validImages.length);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [repo, activeReaderRepo, lightboxOpen, validImages.length, closeRepoDetail]);

  if (!repo) return null;

  const isStarred = starredIds.has(repo.id);
  const isFollowed = followedLogins.has(repo.owner.toLowerCase());
  const inReadLater = isReadLater(repo.id);
  const inCompare = isInCompare(repo.id);
  const isHidden = isRepoHidden(repo.id);
  const existingNote = getRepoNote(repo.id)?.content ?? '';
  const safeImgIndex = validImages.length > 0 ? Math.min(imgIndex, validImages.length - 1) : 0;
  const currentImage = validImages[safeImgIndex] ?? null;

  const rawAvatarUrl = repo.avatarUrl
    ? rewriteImageUrl(repo.avatarUrl, settings.imageProxyTemplate)
    : '';
  const avatarUrl = !avatarFailed && isSafeHttpUrl(rawAvatarUrl) ? rawAvatarUrl : '';
  const safeRepoUrl = isSafeHttpUrl(repo.htmlUrl) ? repo.htmlUrl : null;
  const safeHomepageUrl = repo.homepage && isSafeHttpUrl(repo.homepage) ? repo.homepage : null;
  const maintenancePulse = getMaintenancePulse(repo.pushedAt);
  const risingStar = isNewStarRepo(repo.createdAt);
  const repoTags = getRepoTags(repo.id);
  const aiBrief = aiBriefState?.repoId === repo.id ? aiBriefState.content : null;
  const ownerRepos = ownerReposState?.repoId === repo.id ? ownerReposState.items : null;
  const repoTitle = repo.zhTitle || repo.name;
  const normalizedTitle = normalizeComparableText(repoTitle).toLowerCase();
  const titleSuffixes = getTitleSuffixes(repoTitle);
  const isDuplicateOfTitle = (text?: string | null) => {
    if (!text) return false;
    const normalized = normalizeComparableText(text).toLowerCase();
    if (!normalized) return false;
    if (normalized === normalizedTitle) return true;
    return titleSuffixes.some((suffix) => suffix.length >= 2 && normalized === suffix);
  };
  const showPainPoint = Boolean(
    repo.painPoint && repo.painPoint !== repo.zhTitle && !isDuplicateOfTitle(repo.painPoint),
  );
  const showDesc = Boolean(repo.desc && repo.desc !== repo.painPoint && !isDuplicateOfTitle(repo.desc));
  const highlightItems = (repo.highlights ?? []).filter((h) => !isChipDuplicateHighlight(h, repo));

  const markImageFailed = (url: string) => {
    setFailedImages((prev) => (prev.includes(url) ? prev : [...prev, url]));
  };

  const handleCopyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(buildShareUrl(`repo/${repo.id}`));
      showToast('已复制项目分享链接', 'success');
    } catch {
      showToast('复制链接失败，请检查浏览器剪贴板权限', 'error');
    }
  };

  const handleCopyAgentPrompt = async () => {
    try {
      await navigator.clipboard.writeText(buildAgentInstallPrompt(repo));
      setCopiedPrompt(true);
      showToast('已复制 Agent 安装提示词，可直接粘贴给 AI 编程助手', 'success');
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedPrompt(false);
        copyTimerRef.current = null;
      }, 2000);
    } catch {
      showToast('复制失败，请检查浏览器剪贴板权限', 'error');
    }
  };

  const handleAiBrief = async () => {
    const reqId = ++briefReqIdRef.current;
    briefAbortRef.current?.abort();
    const controller = new AbortController();
    briefAbortRef.current = controller;
    const targetRepoId = repo.id;
    setLoadingBrief(true);
    try {
      const cfg = getAiRuntimeConfig();
      const res = await aiComplete(cfg, {
        systemPrompt:
          '你是开源项目速览专家。用 3 条简洁中文要点介绍这个项目的核心用途、适用场景与上手门槛，总字数不超过 160 字。',
        userPrompt: `Repo: ${repo.id}\nLanguage: ${repo.language ?? '未知'}\nTopics: ${repo.topics.join(', ')}\nDescription: ${repo.desc}`,
        signal: controller.signal,
      });
      if (briefReqIdRef.current !== reqId || activeRepoIdRef.current !== targetRepoId) return;
      aiBriefCache.set(targetRepoId.toLowerCase(), res.content);
      setAiBriefState({ repoId: targetRepoId, content: res.content });
    } catch (err) {
      if (briefReqIdRef.current !== reqId || activeRepoIdRef.current !== targetRepoId) return;
      if ((err as Error).name !== 'AbortError') {
        showToast(err instanceof Error ? err.message : 'AI 快速解读失败', 'error');
      }
    } finally {
      if (briefAbortRef.current === controller) {
        briefAbortRef.current = null;
      }
      if (briefReqIdRef.current === reqId) {
        setLoadingBrief(false);
      }
    }
  };

  const handleCopyCloneCmd = async () => {
    const cloneUrl = `https://github.com/${repo.owner}/${repo.name}.git`;
    const cmd = `git clone ${cloneUrl}`;
    try {
      await navigator.clipboard.writeText(cmd);
      showToast(`已复制：${cmd}`, 'success');
    } catch {
      showToast('复制失败，请检查剪贴板权限', 'error');
    }
  };

  const handleLoadOwnerRepos = async () => {
    if (ownerRepos) {
      setOwnerReposState(null);
      return;
    }
    const reqId = ++ownerReposReqIdRef.current;
    ownerReposAbortRef.current?.abort();
    const controller = new AbortController();
    ownerReposAbortRef.current = controller;
    const targetRepoId = repo.id;
    setLoadingOwnerRepos(true);
    try {
      const list = await fetchOwnerRepos(repo.owner, githubToken, 12, controller.signal);
      if (ownerReposReqIdRef.current !== reqId || activeRepoIdRef.current !== targetRepoId) return;
      setOwnerReposState({ repoId: targetRepoId, items: list });
    } catch (err) {
      if (ownerReposReqIdRef.current !== reqId || activeRepoIdRef.current !== targetRepoId) return;
      if ((err as Error).name !== 'AbortError') {
        showToast(err instanceof Error ? err.message : '加载作者仓库失败', 'error');
      }
    } finally {
      if (ownerReposAbortRef.current === controller) {
        ownerReposAbortRef.current = null;
      }
      if (ownerReposReqIdRef.current === reqId) {
        setLoadingOwnerRepos(false);
      }
    }
  };

  return (
    <>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={repo.id}
        className="fixed inset-0 z-50 flex items-center justify-center overscroll-contain bg-black/60 p-0 backdrop-blur-sm sm:p-5"
        onClick={closeRepoDetail}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="relative flex h-full w-full max-w-3xl flex-col overflow-hidden sm:max-h-[90vh] sm:rounded-2xl sm:border"
          style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
        >
          {/* Top bar */}
          <div
            className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-3"
            style={{ borderColor: 'var(--gw-border)' }}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              {avatarUrl ? (
                <img
                  src={avatarUrl}
                  alt={repo.owner}
                  onError={() => setAvatarFailed(true)}
                  className="h-7 w-7 shrink-0 rounded-full object-cover"
                />
              ) : (
                <div
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold"
                  style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-muted)' }}
                >
                  {(repo.owner || '?').slice(0, 1).toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <div className="truncate font-mono text-xs font-semibold" style={{ color: 'var(--gw-ink-muted)' }}>
                  {repo.id}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => toggleCompareRepo(repo)}
                aria-pressed={inCompare}
                aria-label={inCompare ? '移出项目对比台' : '加入项目对比台'}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors hover:opacity-85"
                style={{
                  borderColor: inCompare ? 'var(--gw-accent)' : 'var(--gw-border)',
                  backgroundColor: inCompare ? 'var(--gw-accent-soft)' : 'transparent',
                  color: inCompare ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                }}
                title={inCompare ? '移出项目对比台' : '加入项目对比台'}
              >
                <GitCompareArrows className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{inCompare ? '已选对比' : '对比'}</span>
              </button>
              <button
                type="button"
                onClick={() => (isHidden ? unhideRepo(repo.id) : hideRepo(repo))}
                className="inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-semibold transition-colors hover:opacity-85"
                style={{
                  borderColor: isHidden ? 'var(--gw-danger)' : 'var(--gw-border)',
                  color: isHidden ? 'var(--gw-danger)' : 'var(--gw-ink-muted)',
                }}
                title={
                  isHidden
                    ? '取消隐藏此仓库，使其重新出现在发现流'
                    : '不感兴趣（在发现流隐藏此仓库）'
                }
                aria-label={isHidden ? '取消隐藏此仓库' : '隐藏此仓库（不感兴趣）'}
              >
                <EyeOff className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleCopyShareLink()}
                aria-label="复制项目分享链接"
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors hover:opacity-85"
                style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                title="复制项目分享链接"
              >
                <Link2 className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">复制分享链接</span>
              </button>
              {safeRepoUrl && (
                <a
                  href={safeRepoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors hover:opacity-85"
                  style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  GitHub
                </a>
              )}
              <button
                type="button"
                onClick={closeRepoDetail}
                className="rounded-lg p-1.5 transition-colors hover:opacity-80"
                style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-secondary)' }}
                aria-label="关闭"
                title="关闭"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Scrollable body */}
          <div ref={bodyScrollRef} className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">
            {/* Multi-image carousel or Geek Poster */}
            <div
              className="relative overflow-hidden rounded-xl border"
              style={{
                aspectRatio: '16 / 9',
                borderColor: 'var(--gw-border)',
                backgroundColor: currentImage ? 'var(--gw-code-bg)' : 'var(--gw-chip-bg)',
              }}
            >
              {currentImage ? (
                <>
                  <img
                    src={currentImage}
                    alt={`${repo.name} preview ${safeImgIndex + 1}`}
                    onClick={() => setLightboxOpen(true)}
                    onError={() => markImageFailed(currentImage)}
                    className="h-full w-full cursor-zoom-in object-contain"
                  />
                  <button
                    type="button"
                    onClick={() => setLightboxOpen(true)}
                    className="absolute right-3 bottom-3 inline-flex items-center gap-1 rounded-full bg-black/65 px-2.5 py-1 text-xs font-semibold text-white backdrop-blur-md"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                    放大预览
                  </button>
                  {validImages.length > 1 && (
                    <>
                      <button
                        type="button"
                        aria-label="上一张预览图"
                        title="上一张预览图"
                        onClick={() =>
                          setImgIndex((i) => (i - 1 + validImages.length) % validImages.length)
                        }
                        className="absolute top-1/2 left-2.5 -translate-y-1/2 rounded-full bg-black/55 p-1.5 text-white backdrop-blur-md hover:bg-black/75"
                      >
                        <ChevronLeft className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label="下一张预览图"
                        title="下一张预览图"
                        onClick={() => setImgIndex((i) => (i + 1) % validImages.length)}
                        className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-full bg-black/55 p-1.5 text-white backdrop-blur-md hover:bg-black/75"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                      <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 gap-1.5 rounded-full bg-black/50 px-2.5 py-1">
                        {validImages.map((_, idx) => (
                          <button
                            key={idx}
                            type="button"
                            aria-label={`切换到第 ${idx + 1} 张预览图`}
                            title={`切换到第 ${idx + 1} 张预览图`}
                            onClick={() => setImgIndex(idx)}
                            className={`h-1.5 rounded-full transition-all ${
                              idx === safeImgIndex ? 'w-4 bg-white' : 'w-1.5 bg-white/45'
                            }`}
                          />
                        ))}
                      </div>
                    </>
                  )}
                </>
              ) : (
                <GeekPoster repo={repo} />
              )}
            </div>

          {/* Title & Pain Point */}
          <div className="mt-4">
            <h2
              className="line-clamp-3 break-words text-xl font-extrabold leading-snug sm:text-2xl"
              style={{ color: 'var(--gw-ink-primary)' }}
              title={repoTitle}
            >
              {repoTitle}
            </h2>
            {showPainPoint && (
              <p className="mt-2 text-sm leading-relaxed" style={{ color: 'var(--gw-ink-secondary)' }}>
                {repo.painPoint}
              </p>
            )}
            {showDesc && (
              <p className="mt-1.5 text-xs leading-relaxed" style={{ color: 'var(--gw-ink-muted)' }}>
                原仓简介：{repo.desc}
              </p>
            )}
          </div>

          {/* Stats pills */}
          <div className="mt-4 flex flex-wrap items-center gap-2 text-xs font-semibold">
            <span
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1"
              style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-primary)' }}
            >
              <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
              {formatCompactNumber(repo.stars)} Stars
              {repo.starsDelta24h > 0 && (
                <span style={{ color: 'var(--gw-success)' }}>+{formatCompactNumber(repo.starsDelta24h)}/日</span>
              )}
            </span>
            {typeof repo.forks === 'number' && repo.forks > 0 && (
              <span
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1"
                style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-secondary)' }}
              >
                <GitFork className="h-3.5 w-3.5" />
                {formatCompactNumber(repo.forks)} Forks
              </span>
            )}
            {repo.language && (
              <span
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1"
                style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-secondary)' }}
              >
                <span
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: languageColor(repo.language) }}
                />
                {repo.language}
              </span>
            )}
            {repo.license && (
              <span
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1"
                style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-secondary)' }}
              >
                <Scale className="h-3.5 w-3.5" />
                {repo.license}
              </span>
            )}
            {repo.pushedAt && (
              <span
                className="rounded-lg px-2.5 py-1"
                style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-muted)' }}
              >
                更新于 {formatRelativeDate(repo.pushedAt)}
              </span>
            )}
            {maintenancePulse.level !== 'unknown' && (
              <span
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1"
                style={{
                  backgroundColor: 'var(--gw-chip-bg)',
                  color:
                    maintenancePulse.level === 'active'
                      ? 'var(--gw-success)'
                      : maintenancePulse.level === 'maintained'
                        ? 'var(--gw-warning, #D97706)'
                        : 'var(--gw-ink-muted)',
                }}
                title={
                  maintenancePulse.days !== null
                    ? `最近一次推送在 ${maintenancePulse.days} 天前`
                    : undefined
                }
              >
                {maintenancePulse.emoji} {maintenancePulse.label}
              </span>
            )}
            {risingStar && (
              <span
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1"
                style={{
                  backgroundColor: 'rgba(245, 158, 11, 0.16)',
                  color: '#D97706',
                }}
              >
                🌟 新星项目
              </span>
            )}
            {typeof repo.openIssues === 'number' && (
              <span
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1"
                style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-secondary)' }}
              >
                {formatCompactNumber(repo.openIssues)} Open Issues
              </span>
            )}
            {safeHomepageUrl && (
              <a
                href={safeHomepageUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1 transition-opacity hover:opacity-80"
                style={{
                  backgroundColor: 'var(--gw-accent-soft)',
                  color: 'var(--gw-accent)',
                }}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                官网 / 演示
              </a>
            )}
          </div>

          {/* Highlights */}
          {highlightItems.length > 0 && (
            <div
              className="mt-4 rounded-xl border p-3.5"
              style={{ backgroundColor: 'var(--gw-canvas)', borderColor: 'var(--gw-border)' }}
            >
              <div className="mb-2 text-xs font-bold" style={{ color: 'var(--gw-ink-muted)' }}>
                核心亮点
              </div>
              <ul className="space-y-1.5 text-sm" style={{ color: 'var(--gw-ink-primary)' }}>
                {highlightItems.map((h, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: 'var(--gw-accent)' }} />
                    <span>{h}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Topics */}
          {repo.topics && repo.topics.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-1.5">
              {repo.topics.slice(0, 8).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => jumpToTopicSearch(t)}
                  className="rounded-lg px-2.5 py-1 text-xs font-semibold transition-opacity hover:opacity-80"
                  style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-accent)' }}
                >
                  #{t}
                </button>
              ))}
            </div>
          )}

          {/* Per-repo Custom Tags */}
          <div className="mt-4">
            <div
              className="mb-1.5 flex items-center gap-1.5 text-xs font-bold"
              style={{ color: 'var(--gw-ink-muted)' }}
            >
              <Tag className="h-3.5 w-3.5" />
              自定义标签（最多 8 个，支持备份与 Markdown 导出）
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {repoTags.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold"
                  style={{
                    backgroundColor: 'var(--gw-accent-soft)',
                    color: 'var(--gw-accent)',
                  }}
                >
                  #{tag}
                  <button
                    type="button"
                    onClick={() => removeRepoTag(repo.id, tag)}
                    aria-label={`移除标签 ${tag}`}
                    title={`移除标签 #${tag}`}
                    className="rounded p-0.5 hover:opacity-70"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              <form
                className="inline-flex items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!tagDraft.trim()) return;
                  addRepoTag(repo.id, tagDraft);
                  setTagDraft('');
                }}
              >
                <input
                  value={tagDraft}
                  onChange={(e) => setTagDraft(e.target.value)}
                  maxLength={24}
                  placeholder="添加 #标签"
                  aria-label="添加自定义标签"
                  className="h-9 w-36 rounded-lg border px-3 text-xs outline-none"
                  style={{
                    borderColor: 'var(--gw-border)',
                    backgroundColor: 'var(--gw-canvas)',
                    color: 'var(--gw-ink-primary)',
                  }}
                />
                <button
                  type="submit"
                  className="inline-flex h-9 items-center justify-center rounded-lg border px-3.5 text-xs font-bold transition-colors hover:opacity-85"
                  style={{
                    borderColor: 'var(--gw-accent)',
                    backgroundColor: 'var(--gw-accent-soft)',
                    color: 'var(--gw-accent)',
                  }}
                >
                  添加
                </button>
              </form>
            </div>
          </div>

          {/* Action Toolbar + contextual editors */}
          <div className="mt-5 space-y-3 border-t pt-5" style={{ borderColor: 'var(--gw-border)' }}>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <button
                type="button"
                onClick={() => void toggleStar(repo)}
                className="flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition-colors"
                style={{
                  borderColor: isStarred ? '#F59E0B' : 'var(--gw-border)',
                  backgroundColor: isStarred ? 'rgba(245, 158, 11, 0.12)' : 'var(--gw-canvas)',
                  color: isStarred ? '#F59E0B' : 'var(--gw-ink-primary)',
                }}
              >
                <Star className={`h-4 w-4 ${isStarred ? 'fill-amber-500' : ''}`} />
                {isStarred ? '已 Star' : 'Star 仓库'}
              </button>

              <button
                type="button"
                onClick={() => toggleReadLater(repo)}
                className="flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition-colors"
                style={{
                  borderColor: inReadLater ? 'var(--gw-accent)' : 'var(--gw-border)',
                  backgroundColor: inReadLater ? 'var(--gw-accent-soft)' : 'var(--gw-canvas)',
                  color: inReadLater ? 'var(--gw-accent)' : 'var(--gw-ink-primary)',
                }}
              >
                <Bookmark className={`h-4 w-4 ${inReadLater ? 'fill-current' : ''}`} />
                {inReadLater ? '已在稍后读' : '稍后读'}
              </button>

              <button
                type="button"
                onClick={() => setShowCollectionPicker((v) => !v)}
                className="flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition-colors"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-canvas)',
                  color: 'var(--gw-ink-primary)',
                }}
              >
                <FolderPlus className="h-4 w-4" />
                收藏夹
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowNoteEditor((v) => {
                    const next = !v;
                    if (next) setNoteDraft(existingNote);
                    return next;
                  });
                }}
                className="flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition-colors"
                style={{
                  borderColor: existingNote ? 'var(--gw-success)' : 'var(--gw-border)',
                  backgroundColor: 'var(--gw-canvas)',
                  color: existingNote ? 'var(--gw-success)' : 'var(--gw-ink-primary)',
                }}
              >
                <StickyNote className="h-4 w-4" />
                {existingNote ? '编辑笔记' : '私密笔记'}
              </button>
            </div>

            {/* Collection Picker */}
            {showCollectionPicker && (
              <div
                className="rounded-xl border p-3.5"
                style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
              >
                <div className="mb-2 text-xs font-bold" style={{ color: 'var(--gw-ink-primary)' }}>
                  加入本地收藏夹（与 GitHub Star 独立存储）
                </div>
                <div className="flex flex-wrap gap-2">
                  {collections.map((c) => {
                    const included = isRepoInCollection(c.id, repo.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => toggleRepoInCollection(c.id, repo)}
                        className="rounded-lg border px-2.5 py-1 text-xs font-semibold"
                        style={{
                          borderColor: included ? 'var(--gw-accent)' : 'var(--gw-border)',
                          backgroundColor: included ? 'var(--gw-accent-soft)' : 'var(--gw-card)',
                          color: included ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                        }}
                      >
                        {included ? '✓ ' : '+ '}
                        {c.name} ({c.repoIds.length})
                      </button>
                    );
                  })}
                </div>
                <form
                  className="mt-2.5 flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newColName.trim()) return;
                    const created = createCollection(newColName.trim());
                    toggleRepoInCollection(created.id, repo);
                    setNewColName('');
                  }}
                >
                  <input
                    value={newColName}
                    onChange={(e) => setNewColName(e.target.value)}
                    placeholder="新建分组名（如：周末折腾）"
                    className="flex-1 rounded-lg border px-3 py-1.5 text-xs outline-none"
                    style={{
                      borderColor: 'var(--gw-border)',
                      backgroundColor: 'var(--gw-card)',
                      color: 'var(--gw-ink-primary)',
                    }}
                  />
                  <button
                    type="submit"
                    className="rounded-lg px-3 py-1.5 text-xs font-bold text-white"
                    style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                  >
                    新建并加入
                  </button>
                </form>
              </div>
            )}

            {/* Note Editor */}
            {showNoteEditor && (
              <div
                className="rounded-xl border p-3.5"
                style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
              >
                <div className="mb-2 text-xs font-bold" style={{ color: 'var(--gw-ink-primary)' }}>
                  本地私密笔记（仅存于本机浏览器，支持 Markdown）
                </div>
                <textarea
                  rows={4}
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder="记录使用灵感、部署踩坑或二次改造想法…"
                  className="w-full rounded-lg border p-2.5 text-xs outline-none"
                  style={{
                    borderColor: 'var(--gw-border)',
                    backgroundColor: 'var(--gw-card)',
                    color: 'var(--gw-ink-primary)',
                  }}
                />
                <div className="mt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowNoteEditor(false)}
                    className="rounded-lg px-3 py-1.5 text-xs font-semibold"
                    style={{ color: 'var(--gw-ink-muted)' }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      saveNote(repo, noteDraft);
                      setShowNoteEditor(false);
                    }}
                    className="rounded-lg px-3.5 py-1.5 text-xs font-bold text-white"
                    style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                  >
                    保存笔记
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Author bar + owner repos */}
          <div className="mt-4">
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3"
              style={{ backgroundColor: 'var(--gw-canvas)', borderColor: 'var(--gw-border)' }}
            >
              <div className="flex items-center gap-2.5">
                {avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt={repo.owner}
                    onError={() => setAvatarFailed(true)}
                    className="h-8 w-8 rounded-full object-cover"
                  />
                ) : (
                  <div
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold"
                    style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-muted)' }}
                  >
                    {(repo.owner || '?').slice(0, 1).toUpperCase()}
                  </div>
                )}
                <div>
                  <div className="text-sm font-bold" style={{ color: 'var(--gw-ink-primary)' }}>
                    @{repo.owner}
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--gw-ink-muted)' }}>
                    查看作者更多开源作品或同步关注
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleLoadOwnerRepos}
                  className="rounded-lg border px-2.5 py-1.5 text-xs font-semibold"
                  style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
                >
                  {loadingOwnerRepos ? '加载中…' : ownerRepos ? '收起仓库' : 'Ta 的仓库'}
                </button>
                <button
                  type="button"
                  onClick={() => void toggleFollow(repo.owner)}
                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                  style={{
                    backgroundColor: isFollowed ? 'var(--gw-chip-bg)' : 'var(--gw-accent-soft)',
                    color: isFollowed ? 'var(--gw-ink-secondary)' : 'var(--gw-accent)',
                  }}
                >
                  {isFollowed ? <UserCheck className="h-3.5 w-3.5" /> : <UserPlus className="h-3.5 w-3.5" />}
                  {isFollowed ? '已关注' : '关注'}
                </button>
              </div>
            </div>

            {/* Owner repos expansion */}
            {ownerRepos && (
              <div
                className="mt-2.5 max-h-52 space-y-1.5 overflow-y-auto rounded-xl border p-2.5"
                style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
              >
                {ownerRepos.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => openRepoDetail(item)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-2 text-left transition-colors hover:opacity-85"
                    style={{ backgroundColor: 'var(--gw-card)' }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-bold" style={{ color: 'var(--gw-ink-primary)' }}>
                        {item.name}
                      </div>
                      <div className="truncate text-[11px]" style={{ color: 'var(--gw-ink-muted)' }}>
                        {item.desc || '暂无简介'}
                      </div>
                    </div>
                    <span className="shrink-0 text-xs font-semibold" style={{ color: 'var(--gw-ink-secondary)' }}>
                      ★ {formatCompactNumber(item.stars)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Agent Prompt + AI Quick Brief + developer quick actions */}
          <div className="mt-4 space-y-3 border-t pt-4" style={{ borderColor: 'var(--gw-border)' }}>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={handleCopyAgentPrompt}
                className="flex items-center justify-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-bold transition-colors hover:opacity-90"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-canvas)',
                  color: 'var(--gw-ink-primary)',
                }}
              >
                {copiedPrompt ? (
                  <Check className="h-4 w-4" style={{ color: 'var(--gw-success)' }} />
                ) : (
                  <Bot className="h-4 w-4" style={{ color: 'var(--gw-accent)' }} />
                )}
                <span>{copiedPrompt ? '已复制 Agent 安装提示词' : '复制「Agent 安装提示词」'}</span>
                <Copy className="h-3.5 w-3.5 opacity-60" />
              </button>

              <button
                type="button"
                onClick={handleAiBrief}
                disabled={loadingBrief}
                className="flex items-center justify-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-bold transition-colors hover:opacity-90 disabled:opacity-60"
                style={{
                  borderColor: 'var(--gw-accent)',
                  backgroundColor: 'var(--gw-accent-soft)',
                  color: 'var(--gw-accent)',
                }}
              >
                <Sparkles className="h-4 w-4" />
                <span>{loadingBrief ? 'AI 速览生成中…' : 'AI 快速解读（3 点速览）'}</span>
              </button>
            </div>

            {/* Developer Quick Actions: git clone / github.dev / DeepWiki */}
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <button
                type="button"
                onClick={() => void handleCopyCloneCmd()}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 font-mono font-semibold transition-opacity hover:opacity-85"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-canvas)',
                  color: 'var(--gw-ink-secondary)',
                }}
              >
                <Terminal className="h-3.5 w-3.5" style={{ color: 'var(--gw-accent)' }} />
                复制 git clone
              </button>
              <a
                href={`https://github.dev/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 font-semibold transition-opacity hover:opacity-85"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-canvas)',
                  color: 'var(--gw-ink-secondary)',
                }}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                github.dev 源码
              </a>
              <a
                href={`https://deepwiki.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 font-semibold transition-opacity hover:opacity-85"
                style={{
                  borderColor: 'var(--gw-border)',
                  backgroundColor: 'var(--gw-canvas)',
                  color: 'var(--gw-ink-secondary)',
                }}
              >
                <ExternalLink className="h-3.5 w-3.5" />
                DeepWiki 架构图
              </a>
            </div>

            {aiBrief && (
              <div
                className="rounded-xl border p-3.5 text-xs leading-relaxed"
                style={{
                  borderColor: 'var(--gw-accent)',
                  backgroundColor: 'var(--gw-accent-soft)',
                  color: 'var(--gw-ink-primary)',
                }}
              >
                <div className="mb-1.5 flex items-center gap-1 font-bold" style={{ color: 'var(--gw-accent)' }}>
                  <Sparkles className="h-3.5 w-3.5" /> AI 速览
                </div>
                <div
                  className="gw-markdown gw-markdown-compact"
                  dangerouslySetInnerHTML={{
                    __html: sanitizeRichHtml(briefMarked.parse(aiBrief) as string),
                  }}
                />
              </div>
            )}
          </div>
        </div>

        {/* Sticky bottom CTA */}
        <div
          className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-3 sm:px-6"
          style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-card)' }}
        >
          <div className="hidden text-xs sm:block" style={{ color: 'var(--gw-ink-muted)' }}>
            自动探测官方中文 README · 支持双主题图与 AI 伴读
          </div>
          <button
            type="button"
            onClick={() => openReadmeReader(repo)}
            className="flex w-full items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold text-white shadow-sm transition-opacity hover:opacity-92 sm:w-auto"
            style={{ backgroundColor: 'var(--gw-accent-solid)' }}
          >
            <BookOpen className="h-4 w-4" />
            沉浸阅读 README
          </button>
        </div>
      </div>
    </div>

      {/* Lightbox preview (sibling outside backdrop so clicks never dismiss RepoDetailModal) */}
      {lightboxOpen && currentImage && (
        <div
          ref={lightboxRef}
          role="dialog"
          aria-modal="true"
          aria-label="图片放大预览"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90 p-4"
          onClick={() => setLightboxOpen(false)}
        >
          <img
            src={currentImage}
            alt={repo.name}
            onClick={(e) => e.stopPropagation()}
            onError={() => markImageFailed(currentImage)}
            className="max-h-[90vh] max-w-[94vw] rounded-lg object-contain"
          />
          {validImages.length > 1 && (
            <>
              <button
                type="button"
                aria-label="上一张预览图"
                title="上一张预览图"
                onClick={(e) => {
                  e.stopPropagation();
                  setImgIndex((i) => (i - 1 + validImages.length) % validImages.length);
                }}
                className="absolute top-1/2 left-4 -translate-y-1/2 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="下一张预览图"
                title="下一张预览图"
                onClick={(e) => {
                  e.stopPropagation();
                  setImgIndex((i) => (i + 1) % validImages.length);
                }}
                className="absolute top-1/2 right-4 -translate-y-1/2 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            </>
          )}
          <button
            type="button"
            aria-label="关闭放大预览"
            title="关闭放大预览"
            onClick={(e) => {
              e.stopPropagation();
              setLightboxOpen(false);
            }}
            className="absolute top-4 right-4 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      )}
    </>
  );
}
