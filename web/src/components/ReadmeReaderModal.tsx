import { useEffect, useMemo, useRef, useState } from 'react';
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import bash from 'highlight.js/lib/languages/bash';
import json from 'highlight.js/lib/languages/json';
import rust from 'highlight.js/lib/languages/rust';
import go from 'highlight.js/lib/languages/go';
import dart from 'highlight.js/lib/languages/dart';
import yaml from 'highlight.js/lib/languages/yaml';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import { Marked } from 'marked';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Languages,
  ListTree,
  Minus,
  Moon,
  Plus,
  RefreshCw,
  Sparkles,
  Sun,
  BookOpenText,
} from 'lucide-react';
import type { ThemeKind } from '../types/gitwan';
import { fetchReadmeWithChineseProbe, type ReadmeFetchBundle } from '../lib/githubApi';
import { processReadme, slugifyHeading } from '../lib/readmePreprocessor';
import { escapeHtmlAttr, isSafeHttpUrl, sanitizeRichHtml } from '../lib/safeHtml';
import { useApp } from '../context/AppContext';
import { AiCompanionDrawer } from './AiCompanionDrawer';

hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('js', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('ts', typescript);
hljs.registerLanguage('python', python);
hljs.registerLanguage('py', python);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('sh', bash);
hljs.registerLanguage('shell', bash);
hljs.registerLanguage('json', json);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('rs', rust);
hljs.registerLanguage('go', go);
hljs.registerLanguage('dart', dart);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('yml', yaml);
hljs.registerLanguage('html', xml);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('css', css);

function formatChineseFileLabel(rawPath?: string): string {
  const cleaned = (rawPath ?? '').trim();
  if (!cleaned) return 'README_zh.md';
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      const parts = parsed.pathname.split('/').filter(Boolean);
      const blobIdx = parts.findIndex((p) => p === 'blob' || p === 'raw');
      if (blobIdx >= 0 && parts.length > blobIdx + 2) {
        return parts.slice(blobIdx + 2).join('/');
      }
      return parts[parts.length - 1] || 'README_zh.md';
    } catch {
      return 'README_zh.md';
    }
  }
  return cleaned.replace(/^\.?\//, '');
}

function renderHighlightedMarkdown(
  markdown: string,
  repoCtx: { owner: string; repo: string; defaultBranch: string },
): string {
  const slugCounts = new Map<string, number>();
  const markedInstance = new Marked({
    gfm: true,
    breaks: false,
    renderer: {
      heading({ tokens, depth }) {
        const text = this.parser.parseInline(tokens);
        const plain = text.replace(/<[^>]+>/g, '');
        const base = slugifyHeading(plain);
        const count = slugCounts.get(base) ?? 0;
        slugCounts.set(base, count + 1);
        const id = count === 0 ? base : `${base}-${count}`;
        return `<h${depth} id="${escapeHtmlAttr(id)}">${text}</h${depth}>\n`;
      },
      code({ text, lang }) {
        const rawLang = (lang ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
        const safeLang = rawLang.replace(/[^a-z0-9_+-]/g, '');
        let highlighted = '';
        if (safeLang && hljs.getLanguage(safeLang)) {
          highlighted = hljs.highlight(text, { language: safeLang }).value;
        } else {
          highlighted = text
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
        }
        const langClass = safeLang ? ` language-${escapeHtmlAttr(safeLang)}` : '';
        return `<pre><code class="hljs${langClass}">${highlighted}</code></pre>\n`;
      },
      link({ href, title, tokens }) {
        const text = this.parser.parseInline(tokens);
        let safeHref = (href ?? '').trim();
        if (!safeHref) return text;
        const lower = safeHref.toLowerCase();
        if (lower.startsWith('javascript:') || lower.startsWith('vbscript:') || lower.startsWith('data:')) {
          return text;
        }
        const isAnchor = safeHref.startsWith('#');
        if (safeHref.startsWith('//')) {
          safeHref = `https:${safeHref}`;
        } else if (!isAnchor && !/^https?:\/\//i.test(safeHref)) {
          if (/^[a-z][a-z0-9+.-]*:/i.test(safeHref)) {
            return text;
          }
          const cleanRel = safeHref.replace(/^\.?\//, '');
          safeHref = `https://github.com/${encodeURIComponent(repoCtx.owner)}/${encodeURIComponent(repoCtx.repo)}/blob/${encodeURIComponent(repoCtx.defaultBranch)}/${cleanRel}`;
        }
        const isExternal = isSafeHttpUrl(safeHref);
        if (!isAnchor && !isExternal) return text;
        const titleAttr = title ? ` title="${escapeHtmlAttr(title)}"` : '';
        const targetAttr = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
        return `<a href="${escapeHtmlAttr(safeHref)}"${titleAttr}${targetAttr}>${text}</a>`;
      },
    },
  });

  const rawHtml = markedInstance.parse(markdown) as string;
  return sanitizeRichHtml(rawHtml);
}

export function ReadmeReaderModal() {
  const {
    activeReaderRepo,
    closeReadmeReader,
    settings,
    setTheme,
    updateSettings,
    githubToken,
    offlineReadmes,
    saveOfflineReadme,
    showToast,
  } = useApp();

  const [bundleState, setBundleState] = useState<{ repoId: string; data: ReadmeFetchBundle } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryState, setRetryState] = useState<{ repoId: string; count: number }>({ repoId: '', count: 0 });
  const [useChinese, setUseChinese] = useState(false);
  const [badgesExpanded, setBadgesExpanded] = useState(false);
  const [showTocMobile, setShowTocMobile] = useState(false);
  const [showAiDrawer, setShowAiDrawer] = useState(false);
  const contentRef = useRef<HTMLElement | null>(null);
  const mainScrollRef = useRef<HTMLElement | null>(null);

  const repo = activeReaderRepo;
  const bundle = repo && bundleState?.repoId === repo.id ? bundleState.data : null;

  useEffect(() => {
    if (!repo) {
      setBundleState(null);
      setLoading(false);
      setError(null);
      setUseChinese(false);
      setBadgesExpanded(false);
      setShowTocMobile(false);
      setShowAiDrawer(false);
      return;
    }

    let cancelled = false;
    setError(null);
    setBadgesExpanded(false);
    setShowAiDrawer(false);
    setShowTocMobile(false);

    const isForceRetry = retryState.repoId === repo.id && retryState.count > 0;
    const cached = offlineReadmes[repo.id.toLowerCase()];
    if (cached && !isForceRetry) {
      setBundleState({
        repoId: repo.id,
        data: {
          originalMarkdown: cached.originalMarkdown,
          chineseMarkdown: cached.chineseMarkdown,
          chineseFilePath: cached.chineseFilePath,
        },
      });
      setUseChinese(Boolean(cached.chineseMarkdown));
      setLoading(false);
      return;
    }

    setBundleState(null);
    setLoading(true);
    fetchReadmeWithChineseProbe({
      owner: repo.owner,
      repo: repo.name,
      defaultBranch: repo.defaultBranch || 'main',
      token: githubToken,
    })
      .then((res) => {
        if (cancelled) return;
        setBundleState({ repoId: repo.id, data: res });
        setUseChinese(Boolean(res.chineseMarkdown));
        saveOfflineReadme({
          repoId: repo.id,
          originalMarkdown: res.originalMarkdown,
          chineseMarkdown: res.chineseMarkdown,
          chineseFilePath: res.chineseFilePath,
          cachedAt: Date.now(),
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'README 加载失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [repo?.id, retryState.repoId, retryState.count]);

  // Reset scroll to top when switching repos or toggling English/Chinese
  useEffect(() => {
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
  }, [repo?.id, useChinese]);

  // Handle Escape key cleanly (AI drawer -> mobile TOC -> close reader)
  useEffect(() => {
    if (!repo) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showAiDrawer) setShowAiDrawer(false);
      else if (showTocMobile) setShowTocMobile(false);
      else closeReadmeReader();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [repo, showAiDrawer, showTocMobile, closeReadmeReader]);

  const activeMarkdown = useMemo(() => {
    if (!bundle) return '';
    return useChinese && bundle.chineseMarkdown ? bundle.chineseMarkdown : bundle.originalMarkdown;
  }, [bundle, useChinese]);

  const processed = useMemo(() => {
    if (!repo || !activeMarkdown) return null;
    return processReadme({
      rawMarkdown: activeMarkdown,
      owner: repo.owner,
      repo: repo.name,
      defaultBranch: repo.defaultBranch || 'main',
      isDark: settings.theme === 'dark',
      imageProxyTemplate: settings.imageProxyTemplate,
    });
  }, [repo, activeMarkdown, settings.theme, settings.imageProxyTemplate]);

  const renderedHtml = useMemo(() => {
    if (!processed || !repo) return '';
    return renderHighlightedMarkdown(processed.cleanedMarkdown, {
      owner: repo.owner,
      repo: repo.name,
      defaultBranch: repo.defaultBranch || 'main',
    });
  }, [processed, repo]);

  // Post-sanitization DOM enhancement: wrap <pre> blocks with non-spoofable copy buttons
  // and intercept internal #anchor links so they scroll locally without clobbering SPA hash.
  useEffect(() => {
    const el = contentRef.current;
    if (!el || !renderedHtml) return;

    const timers: number[] = [];
    const pres = Array.from(el.querySelectorAll('pre'));
    for (const pre of pres) {
      if (pre.parentElement?.classList.contains('gw-code-wrap')) continue;
      const wrap = document.createElement('div');
      wrap.className = 'gw-code-wrap';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gw-code-copy-btn';
      btn.textContent = '复制';
      btn.setAttribute('aria-label', '复制代码');
      pre.parentNode?.insertBefore(wrap, pre);
      wrap.appendChild(btn);
      wrap.appendChild(pre);
    }

    const onClick = async (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const copyBtn = target.closest('.gw-code-wrap > button.gw-code-copy-btn') as HTMLButtonElement | null;
      if (copyBtn && el.contains(copyBtn)) {
        const code = copyBtn.parentElement?.querySelector('pre code')?.textContent ?? '';
        try {
          await navigator.clipboard.writeText(code);
          copyBtn.textContent = '已复制 ✓';
          const timerId = window.setTimeout(() => {
            copyBtn.textContent = '复制';
          }, 1600);
          timers.push(timerId);
        } catch {
          showToast('复制失败', 'error');
        }
        return;
      }

      const anchor = target.closest('a[href^="#"]') as HTMLAnchorElement | null;
      if (anchor && el.contains(anchor)) {
        const rawHash = anchor.getAttribute('href')?.slice(1) ?? '';
        if (!rawHash) return;
        e.preventDefault();
        let decoded = rawHash;
        try {
          decoded = decodeURIComponent(rawHash);
        } catch {
          // keep rawHash
        }
        const normalizedSlug = slugifyHeading(decoded);
        const headings = Array.from(el.querySelectorAll('h1, h2, h3, h4, h5, h6'));
        const targetHeading =
          headings.find((h) => h.id === decoded || h.id === rawHash) ??
          headings.find((h) => h.id === normalizedSlug) ??
          headings.find((h) => slugifyHeading(h.textContent ?? '') === normalizedSlug);
        if (targetHeading) {
          targetHeading.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
    };

    // Hide images that fail to load (blocked/404 hosts) instead of showing broken-image icons.
    // `error` doesn't bubble, so listen in the capture phase; also sweep already-failed images.
    const onImgError = (e: Event) => {
      const target = e.target;
      if (target instanceof HTMLImageElement) target.classList.add('gw-img-broken');
    };
    el.addEventListener('error', onImgError, true);
    for (const img of Array.from(el.querySelectorAll('img'))) {
      if (img.complete && img.naturalWidth === 0 && img.getAttribute('src')) {
        img.classList.add('gw-img-broken');
      }
    }

    el.addEventListener('click', onClick);
    return () => {
      el.removeEventListener('click', onClick);
      el.removeEventListener('error', onImgError, true);
      for (const id of timers) window.clearTimeout(id);
    };
  }, [renderedHtml, repo?.id, showToast]);

  if (!repo) return null;

  const safeRepoUrl = isSafeHttpUrl(repo.htmlUrl) ? repo.htmlUrl : null;

  const scrollToHeading = (tocIndex: number, title: string) => {
    const container = contentRef.current;
    if (!container) return;
    const headings = Array.from(container.querySelectorAll('h1, h2, h3'));
    const targetSlug = slugifyHeading(title);
    const byIndex = headings[tocIndex];
    const match =
      (byIndex && slugifyHeading(byIndex.textContent ?? '') === targetSlug ? byIndex : null) ??
      byIndex ??
      headings.find((h) => h.id === targetSlug || slugifyHeading(h.textContent ?? '') === targetSlug) ??
      headings.find((h) => h.textContent?.trim() === title.trim());
    if (match) {
      match.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setShowTocMobile(false);
    }
  };

  const themes: Array<{ id: ThemeKind; label: string; icon: typeof Sun }> = [
    { id: 'light', label: '浅色', icon: Sun },
    { id: 'dark', label: '深色', icon: Moon },
    { id: 'sepia', label: '羊皮纸', icon: BookOpenText },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${repo.id} README 阅读器`}
      className="fixed inset-0 z-[55] flex flex-col overscroll-contain"
      style={{ backgroundColor: 'var(--gw-canvas)', color: 'var(--gw-ink-primary)' }}
    >
      {/* Top reader toolbar */}
      <header
        className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2.5 sm:px-5"
        style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={closeReadmeReader}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold transition-colors hover:opacity-80"
            style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-primary)' }}
          >
            <ArrowLeft className="h-4 w-4" />
            返回
          </button>
          <div className="min-w-0">
            <div className="truncate font-mono text-xs font-bold sm:text-sm">{repo.id}</div>
            <div className="hidden truncate text-[11px] sm:block" style={{ color: 'var(--gw-ink-muted)' }}>
              {bundle?.chineseMarkdown
                ? `已探测官方中文文档 (${formatChineseFileLabel(bundle.chineseFilePath)})`
                : '沉浸式原生 README 阅读器'}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Official Chinese README toggle */}
          {bundle?.chineseMarkdown && (
            <button
              type="button"
              onClick={() => setUseChinese((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-bold"
              style={{
                borderColor: useChinese ? 'var(--gw-accent)' : 'var(--gw-border)',
                backgroundColor: useChinese ? 'var(--gw-accent-soft)' : 'var(--gw-canvas)',
                color: useChinese ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
              }}
            >
              <Languages className="h-3.5 w-3.5" />
              {useChinese ? '官方中文' : '切回中文'}
            </button>
          )}

          {/* Theme quick buttons */}
          <div
            className="hidden items-center rounded-lg border p-0.5 sm:flex"
            style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
          >
            {themes.map((t) => {
              const Icon = t.icon;
              const active = settings.theme === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTheme(t.id)}
                  title={t.label}
                  className="rounded-md px-2 py-1 text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--gw-accent-soft)' : 'transparent',
                    color: active ? 'var(--gw-accent)' : 'var(--gw-ink-muted)',
                  }}
                >
                  <Icon className="h-3.5 w-3.5" />
                </button>
              );
            })}
          </div>

          {/* Font size controls */}
          <div
            className="hidden items-center gap-1 rounded-lg border px-1.5 py-1 md:flex"
            style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
          >
            <button
              type="button"
              onClick={() =>
                updateSettings({ readerFontSize: Math.max(13.5, settings.readerFontSize - 1) })
              }
              className="p-0.5"
              title="缩小字号"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="w-7 text-center text-[11px] font-bold">
              {Math.round(settings.readerFontSize)}
            </span>
            <button
              type="button"
              onClick={() =>
                updateSettings({ readerFontSize: Math.min(20, settings.readerFontSize + 1) })
              }
              className="p-0.5"
              title="放大字号"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Mobile TOC toggle */}
          {processed && processed.toc.length > 0 && (
            <button
              type="button"
              onClick={() => setShowTocMobile((v) => !v)}
              className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold lg:hidden"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
            >
              <ListTree className="h-3.5 w-3.5" />
              目录
            </button>
          )}

          {/* AI Companion Drawer */}
          <button
            type="button"
            onClick={() => setShowAiDrawer((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-bold text-white"
            style={{ backgroundColor: 'var(--gw-accent-solid)' }}
          >
            <Sparkles className="h-3.5 w-3.5" />
            AI 伴读
          </button>

          {safeRepoUrl && (
            <a
              href={safeRepoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold sm:inline-flex"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              原文
            </a>
          )}
        </div>
      </header>

      {/* Main reader layout */}
      <div className="relative flex min-h-0 flex-1">
        {/* Desktop TOC Sidebar */}
        {processed && processed.toc.length > 0 && (
          <aside
            className="hidden w-64 shrink-0 overflow-y-auto border-r p-4 lg:block"
            style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-card)' }}
          >
            <div
              className="mb-3 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider"
              style={{ color: 'var(--gw-ink-muted)' }}
            >
              <ListTree className="h-3.5 w-3.5" />
              文档目录
            </div>
            <nav className="space-y-1">
              {processed.toc.map((h, idx) => (
                <button
                  key={h.anchor}
                  type="button"
                  onClick={() => scrollToHeading(idx, h.title)}
                  className="block w-full truncate rounded-md py-1 text-left text-xs transition-colors hover:opacity-80"
                  style={{
                    paddingLeft: `${(h.level - 1) * 12 + 8}px`,
                    color: h.level === 1 ? 'var(--gw-ink-primary)' : 'var(--gw-ink-secondary)',
                    fontWeight: h.level === 1 ? 700 : 500,
                  }}
                >
                  {h.title}
                </button>
              ))}
            </nav>
          </aside>
        )}

        {/* Mobile TOC overlay */}
        {showTocMobile && processed && (
          <div
            className="absolute inset-x-0 top-0 z-20 max-h-72 overflow-y-auto border-b p-3 shadow-lg lg:hidden"
            style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
          >
            <div className="mb-2 text-xs font-bold" style={{ color: 'var(--gw-ink-muted)' }}>
              跳转到章节
            </div>
            <div className="space-y-1">
              {processed.toc.map((h, idx) => (
                <button
                  key={h.anchor}
                  type="button"
                  onClick={() => scrollToHeading(idx, h.title)}
                  className="block w-full truncate rounded-md py-1.5 text-left text-xs"
                  style={{
                    paddingLeft: `${(h.level - 1) * 12 + 8}px`,
                    color: 'var(--gw-ink-primary)',
                  }}
                >
                  {h.title}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Markdown Article */}
        <main
          ref={mainScrollRef}
          className="min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 py-6 sm:px-8"
        >
          <div className="mx-auto max-w-3xl">
            {loading && (
              <div className="space-y-3 py-12 text-center">
                <div
                  className="mx-auto h-7 w-7 animate-spin rounded-full border-2 border-t-transparent"
                  style={{ borderColor: 'var(--gw-accent)', borderTopColor: 'transparent' }}
                />
                <div className="text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
                  正在拉取 README 并自动探测官方中文文档…
                </div>
              </div>
            )}

            {error && (
              <div
                className="rounded-xl border p-5 text-center text-sm"
                style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-card)' }}
              >
                <p style={{ color: 'var(--gw-danger)' }}>{error}</p>
                <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setRetryState((prev) => ({
                        repoId: repo.id,
                        count: prev.repoId === repo.id ? prev.count + 1 : 1,
                      }))
                    }
                    className="inline-flex items-center gap-1 rounded-lg border px-4 py-2 text-xs font-bold"
                    style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-primary)' }}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    重试加载
                  </button>
                  {safeRepoUrl && (
                    <a
                      href={safeRepoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg px-4 py-2 text-xs font-bold text-white"
                      style={{ backgroundColor: 'var(--gw-accent-solid)' }}
                    >
                      前往 GitHub 原页面阅读
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>
              </div>
            )}

            {processed && (
              <>
                {/* Folded Shields Badges Pill */}
                {processed.foldedBadges.length > 0 && (
                  <div
                    className="mb-5 rounded-xl border px-3.5 py-2.5"
                    style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
                  >
                    <button
                      type="button"
                      onClick={() => setBadgesExpanded((v) => !v)}
                      className="flex w-full items-center justify-between text-xs font-semibold"
                      style={{ color: 'var(--gw-ink-secondary)' }}
                    >
                      <span>已自动折叠 {processed.foldedBadges.length} 个状态徽章（保持阅读清爽）</span>
                      {badgesExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </button>
                    {badgesExpanded && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {processed.foldedBadges.map((b, i) => (
                          <span
                            key={i}
                            className="rounded-md px-2 py-0.5 text-[11px]"
                            style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-muted)' }}
                          >
                            {b}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <article
                  ref={contentRef}
                  className="gw-markdown rounded-2xl border p-5 sm:p-8"
                  style={{
                    fontSize: `${settings.readerFontSize}px`,
                    backgroundColor: 'var(--gw-card)',
                    borderColor: 'var(--gw-border)',
                  }}
                  dangerouslySetInnerHTML={{ __html: renderedHtml }}
                />
              </>
            )}
          </div>
        </main>

        {/* AI Companion Side Drawer — slide-over overlay below xl so README stays readable */}
        {showAiDrawer && processed && (
          <>
            <div
              aria-hidden="true"
              onClick={() => setShowAiDrawer(false)}
              className="fixed inset-0 z-20 bg-black/40 backdrop-blur-[1px] xl:hidden"
            />
            <div className="fixed inset-y-0 right-0 z-30 flex w-full max-w-[390px] shadow-2xl xl:static xl:z-auto xl:w-[390px] xl:shrink-0 xl:shadow-none">
              <AiCompanionDrawer
                key={repo.id}
                repo={repo}
                markdown={activeMarkdown}
                sections={processed.sections}
                onClose={() => setShowAiDrawer(false)}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
