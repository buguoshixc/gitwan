import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import java from 'highlight.js/lib/languages/java';
import kotlin from 'highlight.js/lib/languages/kotlin';
import swift from 'highlight.js/lib/languages/swift';
import sql from 'highlight.js/lib/languages/sql';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import diff from 'highlight.js/lib/languages/diff';
import markdownLang from 'highlight.js/lib/languages/markdown';
import ini from 'highlight.js/lib/languages/ini';
import { Marked } from 'marked';
import {
  ArrowLeft,
  Bookmark,
  BookOpenText,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  GitCompareArrows,
  Languages,
  ListTree,
  Minus,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Sun,
  Type,
  X,
} from 'lucide-react';
import type { ThemeKind } from '../types/gitwan';
import { fetchReadmeWithChineseProbe, type ReadmeFetchBundle } from '../lib/githubApi';
import {
  encodeBranchPath,
  extractReadmeBaseDir,
  processReadme,
  resolveRelativeRepoPath,
  slugifyHeading,
  type TocHeading,
} from '../lib/readmePreprocessor';
import { escapeHtmlAttr, isSafeHttpUrl, sanitizeRichHtml } from '../lib/safeHtml';
import { useFocusTrap } from '../lib/useFocusTrap';
import { useApp } from '../context/AppContext';
import { AiCompanionDrawer } from './AiCompanionDrawer';

hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('js', javascript);
hljs.registerLanguage('jsx', javascript);
hljs.registerLanguage('mjs', javascript);
hljs.registerLanguage('cjs', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('ts', typescript);
hljs.registerLanguage('tsx', typescript);
hljs.registerLanguage('python', python);
hljs.registerLanguage('py', python);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('sh', bash);
hljs.registerLanguage('shell', bash);
hljs.registerLanguage('zsh', bash);
hljs.registerLanguage('json', json);
hljs.registerLanguage('jsonc', json);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('rs', rust);
hljs.registerLanguage('go', go);
hljs.registerLanguage('golang', go);
hljs.registerLanguage('dart', dart);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('yml', yaml);
hljs.registerLanguage('html', xml);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('svg', xml);
hljs.registerLanguage('css', css);
hljs.registerLanguage('c', c);
hljs.registerLanguage('cpp', cpp);
hljs.registerLanguage('c++', cpp);
hljs.registerLanguage('cc', cpp);
hljs.registerLanguage('java', java);
hljs.registerLanguage('kotlin', kotlin);
hljs.registerLanguage('kt', kotlin);
hljs.registerLanguage('swift', swift);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('docker', dockerfile);
hljs.registerLanguage('diff', diff);
hljs.registerLanguage('patch', diff);
hljs.registerLanguage('markdown', markdownLang);
hljs.registerLanguage('md', markdownLang);
hljs.registerLanguage('toml', ini);
hljs.registerLanguage('ini', ini);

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

function estimateReadingMinutes(markdown: string): number {
  if (!markdown) return 1;
  const plain = markdown
    .replace(/```[\s\S]*?```/g, ' code ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  const cjkMatches = plain.match(/[\u4e00-\u9fff]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const latinWords = plain
    .replace(/[\u4e00-\u9fff]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, Math.round(cjkCount / 350 + latinWords / 220));
}

function renderHighlightedMarkdown(
  markdown: string,
  repoCtx: { owner: string; repo: string; defaultBranch: string; baseDir?: string },
  toc: TocHeading[],
): string {
  const slugCounts = new Map<string, number>();
  let tocCursor = 0;
  const safeBranch = encodeBranchPath(repoCtx.defaultBranch || 'main');

  const markedInstance = new Marked({
    gfm: true,
    breaks: false,
    renderer: {
      heading({ tokens, depth }) {
        const text = this.parser.parseInline(tokens);
        const plain = text.replace(/<[^>]+>/g, '').trim();
        const base = slugifyHeading(plain);
        const count = slugCounts.get(base) ?? 0;
        slugCounts.set(base, count + 1);
        let id = count === 0 ? base : `${base}-${count}`;

        // Match sequentially against processed.toc so raw HTML <h1>/<h2>/<h3> or blockquote headings never cause drift
        let headingIndexAttr = '';
        if (depth >= 1 && depth <= 3 && tocCursor < toc.length) {
          let matchedIdx = -1;
          for (let i = tocCursor; i < Math.min(toc.length, tocCursor + 4); i++) {
            if (toc[i].level === depth && slugifyHeading(toc[i].title) === base) {
              matchedIdx = i;
              break;
            }
          }
          if (matchedIdx !== -1) {
            id = toc[matchedIdx].anchor;
            headingIndexAttr = ` data-gw-heading-index="${matchedIdx}"`;
            tocCursor = matchedIdx + 1;
          }
        }

        return `<h${depth} id="${escapeHtmlAttr(id)}"${headingIndexAttr}>${text}</h${depth}>\n`;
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
          const cleanRel = resolveRelativeRepoPath(safeHref, repoCtx.baseDir);
          safeHref = `https://github.com/${encodeURIComponent(repoCtx.owner)}/${encodeURIComponent(repoCtx.repo)}/blob/${safeBranch}/${cleanRel}`;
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
  return stripLeadingEmptyBlockNodes(sanitizeRichHtml(rawHtml));
}

// Folded badge rows often leave leading <hr> / empty wrappers at the very top of the article,
// which render as a stray horizontal rule above the first real heading or paragraph.
function stripLeadingEmptyBlockNodes(html: string): string {
  if (!html || typeof document === 'undefined') return html;
  const template = document.createElement('template');
  template.innerHTML = html;
  const container = template.content;
  const isMeaningful = (node: Node): boolean => {
    if (node.nodeType === 3) return Boolean(node.textContent?.trim());
    if (node.nodeType !== 1) return false;
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === 'hr') return false;
    if (tag === 'img' || tag === 'svg' || tag === 'video' || tag === 'iframe' || tag === 'picture') {
      return true;
    }
    if (el.textContent && el.textContent.trim()) return true;
    return Boolean(el.querySelector('img, svg, video, iframe, picture'));
  };
  let first = container.firstChild;
  while (first && !isMeaningful(first)) {
    const next = first.nextSibling;
    container.removeChild(first);
    first = next;
  }
  return template.innerHTML;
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
    starredIds,
    toggleStar,
    isReadLater,
    toggleReadLater,
    isInCompare,
    toggleCompareRepo,
    showToast,
  } = useApp();

  const [bundleState, setBundleState] = useState<{ repoId: string; data: ReadmeFetchBundle } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryState, setRetryState] = useState<{ repoId: string; count: number }>({ repoId: '', count: 0 });
  const [useChinese, setUseChinese] = useState(false);
  const [badgesExpanded, setBadgesExpanded] = useState(false);
  const [showTocMobile, setShowTocMobile] = useState(false);
  const [showTypographyMobile, setShowTypographyMobile] = useState(false);
  const [showAiDrawer, setShowAiDrawer] = useState(false);
  const [showSearchBar, setShowSearchBar] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [scrollProgress, setScrollProgress] = useState(0);
  const [activeTocIdx, setActiveTocIdx] = useState<number>(0);
  const [lightboxImg, setLightboxImg] = useState<{ src: string; alt: string } | null>(null);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const lightboxRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const contentRef = useRef<HTMLElement | null>(null);
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const rafScrollRef = useRef<number | null>(null);

  const repo = activeReaderRepo;
  const bundle = repo && bundleState?.repoId === repo.id ? bundleState.data : null;

  // Keep focus trapped inside the fullscreen reader dialog even when AI drawer is open
  useFocusTrap(dialogRef, Boolean(repo && !lightboxImg), false);
  useFocusTrap(lightboxRef, Boolean(repo && lightboxImg), true);

  useEffect(() => {
    if (!repo) {
      setBundleState(null);
      setLoading(false);
      setError(null);
      setUseChinese(false);
      setBadgesExpanded(false);
      setShowTocMobile(false);
      setShowTypographyMobile(false);
      setShowAiDrawer(false);
      setShowSearchBar(false);
      setSearchQuery('');
      setScrollProgress(0);
      setActiveTocIdx(0);
      return;
    }

    let cancelled = false;
    const abortController = new AbortController();
    setError(null);
    setBadgesExpanded(false);
    setShowAiDrawer(false);
    setShowTocMobile(false);
    setShowTypographyMobile(false);
    setShowSearchBar(false);
    setSearchQuery('');
    setLightboxImg(null);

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

    setLoading(true);
    if (!isForceRetry) {
      setBundleState(null);
    }

    fetchReadmeWithChineseProbe({
      owner: repo.owner,
      repo: repo.name,
      defaultBranch: repo.defaultBranch || 'main',
      token: githubToken,
      signal: abortController.signal,
      forceRefresh: isForceRetry,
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
        if (isForceRetry) {
          showToast('已刷新最新 README 文档', 'success');
        }
      })
      .catch((err) => {
        if (cancelled || (err as Error).name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'README 加载失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [repo?.id, retryState.repoId, retryState.count]);

  // Reset scroll & progress when switching repos or toggling English/Chinese
  useEffect(() => {
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
    setScrollProgress(0);
    setActiveTocIdx(0);
  }, [repo?.id, useChinese]);

  // Handle Escape, / in-README section search (preserving native Ctrl/Cmd+F), and +/- font size shortcuts
  useEffect(() => {
    if (!repo) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (lightboxImg) setLightboxImg(null);
        else if (showAiDrawer) setShowAiDrawer(false);
        else if (showSearchBar) {
          setShowSearchBar(false);
          setSearchQuery('');
        } else if (showTypographyMobile) setShowTypographyMobile(false);
        else if (showTocMobile) setShowTocMobile(false);
        else closeReadmeReader();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (e.key === '/') {
        e.preventDefault();
        setShowSearchBar(true);
        window.setTimeout(() => searchInputRef.current?.focus(), 20);
        return;
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        updateSettings({ readerFontSize: Math.min(20, settings.readerFontSize + 1) });
      } else if (e.key === '-') {
        e.preventDefault();
        updateSettings({ readerFontSize: Math.max(13.5, settings.readerFontSize - 1) });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    repo,
    lightboxImg,
    showAiDrawer,
    showSearchBar,
    showTypographyMobile,
    showTocMobile,
    closeReadmeReader,
    settings.readerFontSize,
    updateSettings,
  ]);

  const activeMarkdown = useMemo(() => {
    if (!bundle) return '';
    return useChinese && bundle.chineseMarkdown ? bundle.chineseMarkdown : bundle.originalMarkdown;
  }, [bundle, useChinese]);

  const activeBaseDir = useMemo(() => {
    if (useChinese && bundle?.chineseMarkdown) {
      return extractReadmeBaseDir(bundle.chineseFilePath, repo?.defaultBranch || 'main');
    }
    return '';
  }, [useChinese, bundle?.chineseMarkdown, bundle?.chineseFilePath, repo?.defaultBranch]);

  const readingMinutes = useMemo(() => estimateReadingMinutes(activeMarkdown), [activeMarkdown]);

  const processed = useMemo(() => {
    if (!repo || !activeMarkdown) return null;
    return processReadme({
      rawMarkdown: activeMarkdown,
      owner: repo.owner,
      repo: repo.name,
      defaultBranch: repo.defaultBranch || 'main',
      baseDir: activeBaseDir,
      isDark: settings.theme === 'dark',
      imageProxyTemplate: settings.imageProxyTemplate,
    });
  }, [repo, activeMarkdown, activeBaseDir, settings.theme, settings.imageProxyTemplate]);

  const renderedHtml = useMemo(() => {
    if (!processed || !repo) return '';
    return renderHighlightedMarkdown(
      processed.cleanedMarkdown,
      {
        owner: repo.owner,
        repo: repo.name,
        defaultBranch: repo.defaultBranch || 'main',
        baseDir: activeBaseDir,
      },
      processed.toc,
    );
  }, [processed, repo, activeBaseDir]);

  // Reading progress bar + active TOC scroll-spy
  const updateScrollTracking = useCallback(() => {
    const scrollEl = mainScrollRef.current;
    if (!scrollEl) return;
    const maxScroll = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight);
    const pct = maxScroll > 0 ? Math.min(100, Math.max(0, (scrollEl.scrollTop / maxScroll) * 100)) : 0;
    setScrollProgress(pct);

    const articleEl = contentRef.current;
    if (!articleEl) return;
    const stampedHeadings = Array.from(
      articleEl.querySelectorAll<HTMLElement>('[data-gw-heading-index]'),
    );
    if (stampedHeadings.length === 0) return;

    const scrollTopEdge = scrollEl.getBoundingClientRect().top + 96;
    let currentIdx = Number(stampedHeadings[0].dataset.gwHeadingIndex ?? 0);
    for (const h of stampedHeadings) {
      if (h.getBoundingClientRect().top <= scrollTopEdge) {
        currentIdx = Number(h.dataset.gwHeadingIndex ?? currentIdx);
      } else {
        break;
      }
    }
    setActiveTocIdx(currentIdx);
  }, []);

  const handleMainScroll = useCallback(() => {
    if (rafScrollRef.current !== null) return;
    rafScrollRef.current = window.requestAnimationFrame(() => {
      rafScrollRef.current = null;
      updateScrollTracking();
    });
  }, [updateScrollTracking]);

  useEffect(() => {
    return () => {
      if (rafScrollRef.current !== null) {
        window.cancelAnimationFrame(rafScrollRef.current);
      }
    };
  }, []);

  // Post-sanitization DOM enhancement: wrap <pre> blocks with non-spoofable WeakSet-tracked copy buttons,
  // support click-to-zoom on README diagrams, and intercept internal #anchor links locally.
  useEffect(() => {
    const el = contentRef.current;
    if (!el || !renderedHtml) return;

    const timers: number[] = [];
    const trustedCopyButtons = new WeakSet<HTMLButtonElement>();
    const pres = Array.from(el.querySelectorAll('pre'));
    for (const pre of pres) {
      if (pre.parentElement?.dataset.gwTrustedCodeWrap === '1') continue;
      const wrap = document.createElement('div');
      wrap.className = 'gw-code-wrap';
      wrap.dataset.gwTrustedCodeWrap = '1';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gw-code-copy-btn';
      btn.textContent = '复制';
      btn.setAttribute('aria-label', '复制代码');
      btn.title = '复制代码';
      trustedCopyButtons.add(btn);
      pre.parentNode?.insertBefore(wrap, pre);
      wrap.appendChild(btn);
      wrap.appendChild(pre);
    }

    const onClick = async (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      const copyBtn = target.closest('button.gw-code-copy-btn') as HTMLButtonElement | null;
      if (copyBtn && trustedCopyButtons.has(copyBtn) && el.contains(copyBtn)) {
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

      // Click-to-zoom non-linked README images (architecture diagrams / screenshots)
      if (target instanceof HTMLImageElement && el.contains(target) && !target.closest('a')) {
        const imgSrc = target.getAttribute('src') ?? '';
        if (imgSrc && target.naturalWidth >= 140 && !target.classList.contains('gw-img-broken')) {
          e.preventDefault();
          setLightboxImg({ src: imgSrc, alt: target.alt || 'README 图片预览' });
          return;
        }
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

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q || !processed) return [];
    const results: Array<{
      sectionIndex: number;
      tocIndex: number;
      heading: string;
      anchor: string;
      snippet: string;
    }> = [];
    for (const sec of processed.sections) {
      const hay = `${sec.heading}\n${sec.markdown}`;
      const idx = hay.toLowerCase().indexOf(q);
      if (idx === -1) continue;
      const start = Math.max(0, idx - 36);
      const end = Math.min(hay.length, idx + q.length + 64);
      const snippet = hay.slice(start, end).replace(/\s+/g, ' ').trim();
      const tocIdx = processed.toc.findIndex((t) => t.sectionIndex === sec.index);
      const tocEntry = tocIdx >= 0 ? processed.toc[tocIdx] : null;
      results.push({
        sectionIndex: sec.index,
        tocIndex: tocIdx,
        heading: sec.heading || '文档开头',
        anchor: tocEntry?.anchor ?? '',
        snippet,
      });
      if (results.length >= 16) break;
    }
    return results;
  }, [searchQuery, processed]);

  if (!repo) return null;

  const safeRepoUrl = isSafeHttpUrl(repo.htmlUrl) ? repo.htmlUrl : null;

  const handleForceRefresh = () => {
    if (loading) return;
    setRetryState((prev) => ({
      repoId: repo.id,
      count: prev.repoId === repo.id ? prev.count + 1 : 1,
    }));
  };

  const scrollToHeading = (tocIndex: number, anchor: string, title: string) => {
    const container = contentRef.current;
    if (!container) return;
    const byStamped = container.querySelector<HTMLElement>(`[data-gw-heading-index="${tocIndex}"]`);
    const byId = container.querySelector<HTMLElement>(`#${CSS.escape(anchor)}`);
    const targetSlug = slugifyHeading(title);
    const headings = Array.from(container.querySelectorAll<HTMLElement>('h1, h2, h3'));
    const match =
      byStamped ??
      byId ??
      headings.find((h) => slugifyHeading(h.textContent ?? '') === targetSlug) ??
      headings.find((h) => h.textContent?.trim() === title.trim());
    if (match) {
      match.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setActiveTocIdx(tocIndex);
      setShowTocMobile(false);
    }
  };

  const themes: Array<{ id: ThemeKind; label: string; icon: typeof Sun }> = [
    { id: 'light', label: '浅色主题', icon: Sun },
    { id: 'dark', label: '深色主题', icon: Moon },
    { id: 'sepia', label: '护眼羊皮纸主题', icon: BookOpenText },
  ];

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={`${repo.id} README 阅读器`}
      className="fixed inset-0 z-[55] flex flex-col overscroll-contain"
      style={{ backgroundColor: 'var(--gw-canvas)', color: 'var(--gw-ink-primary)' }}
    >
      {/* Top reader toolbar */}
      <header
        className="relative flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2.5 sm:px-5"
        style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={closeReadmeReader}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2.5 text-xs font-bold transition-colors hover:opacity-80"
            style={{ backgroundColor: 'var(--gw-chip-bg)', color: 'var(--gw-ink-primary)' }}
          >
            <ArrowLeft className="h-4 w-4" />
            返回
          </button>
          <div className="min-w-0">
            <div className="truncate font-mono text-xs font-bold sm:text-sm">{repo.id}</div>
            <div
              className="hidden items-center gap-2 truncate text-[11px] sm:flex"
              style={{ color: 'var(--gw-ink-muted)' }}
            >
              <span className="truncate">
                {bundle?.chineseMarkdown
                  ? `已探测官方中文文档 (${formatChineseFileLabel(bundle.chineseFilePath)})`
                  : '沉浸式原生 README 阅读器'}
              </span>
              {activeMarkdown && (
                <span className="inline-flex shrink-0 items-center gap-1 font-semibold">
                  · <Clock className="h-3 w-3" /> 约 {readingMinutes} 分钟
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Official Chinese README toggle */}
          {bundle?.chineseMarkdown && (
            <button
              type="button"
              onClick={() => setUseChinese((v) => !v)}
              aria-pressed={useChinese}
              className="inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-bold"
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

          {/* Quick Star / Read Later / Compare directly inside Reader */}
          <button
            type="button"
            onClick={() => void toggleStar(repo)}
            aria-label={starredIds.has(repo.id) ? '取消 Star' : 'Star 仓库'}
            title={starredIds.has(repo.id) ? '已标星（点击取消）' : 'Star 仓库'}
            aria-pressed={starredIds.has(repo.id)}
            className="hidden h-8 w-8 items-center justify-center rounded-lg border transition-opacity hover:opacity-85 sm:inline-flex"
            style={{
              borderColor: starredIds.has(repo.id) ? 'var(--gw-accent)' : 'var(--gw-border)',
              backgroundColor: starredIds.has(repo.id) ? 'var(--gw-accent-soft)' : 'transparent',
              color: starredIds.has(repo.id) ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
              boxShadow: starredIds.has(repo.id) ? 'inset 0 0 0 1px var(--gw-accent)' : undefined,
            }}
          >
            <Star className={`h-3.5 w-3.5 ${starredIds.has(repo.id) ? 'fill-current' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => toggleReadLater(repo)}
            aria-label={isReadLater(repo.id) ? '移出稍后读' : '加入稍后读'}
            title={isReadLater(repo.id) ? '已加入稍后读（点击移出）' : '加入稍后读'}
            aria-pressed={isReadLater(repo.id)}
            className="hidden h-8 w-8 items-center justify-center rounded-lg border transition-opacity hover:opacity-85 sm:inline-flex"
            style={{
              borderColor: isReadLater(repo.id) ? 'var(--gw-accent)' : 'var(--gw-border)',
              backgroundColor: isReadLater(repo.id) ? 'var(--gw-accent-soft)' : 'transparent',
              color: isReadLater(repo.id) ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
              boxShadow: isReadLater(repo.id) ? 'inset 0 0 0 1px var(--gw-accent)' : undefined,
            }}
          >
            <Bookmark className={`h-3.5 w-3.5 ${isReadLater(repo.id) ? 'fill-current' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => toggleCompareRepo(repo)}
            aria-label={isInCompare(repo.id) ? '移出对比台' : '加入对比台'}
            title={isInCompare(repo.id) ? '已在对比台' : '加入项目对比台'}
            aria-pressed={isInCompare(repo.id)}
            className="hidden h-8 w-8 items-center justify-center rounded-lg border transition-opacity hover:opacity-85 md:inline-flex"
            style={{
              borderColor: isInCompare(repo.id) ? 'var(--gw-accent)' : 'var(--gw-border)',
              backgroundColor: isInCompare(repo.id) ? 'var(--gw-accent-soft)' : 'transparent',
              color: isInCompare(repo.id) ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
              boxShadow: isInCompare(repo.id) ? 'inset 0 0 0 1px var(--gw-accent)' : undefined,
            }}
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
          </button>

          {/* In-README Quick Search */}
          <button
            type="button"
            onClick={() => {
              setShowSearchBar((v) => {
                const next = !v;
                if (next) window.setTimeout(() => searchInputRef.current?.focus(), 20);
                else setSearchQuery('');
                return next;
              });
            }}
            aria-label="在文档中查找"
            aria-expanded={showSearchBar}
            title="在 README 中快速查找章节与关键词 (快捷键 /)"
            className="inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg border px-2 text-xs font-semibold transition-opacity hover:opacity-85 xl:px-2.5"
            style={{
              borderColor: showSearchBar ? 'var(--gw-accent)' : 'var(--gw-border)',
              backgroundColor: showSearchBar ? 'var(--gw-accent-soft)' : 'transparent',
              color: showSearchBar ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
            }}
          >
            <Search className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">查找</span>
          </button>

          {/* Force Refresh README */}
          <button
            type="button"
            onClick={handleForceRefresh}
            disabled={loading}
            aria-label="刷新 README"
            title="强制重新拉取最新 README（跳过本地离线缓存）"
            className="inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-lg border px-2 text-xs font-semibold transition-opacity hover:opacity-85 disabled:opacity-50 xl:px-2.5"
            style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span className="hidden xl:inline">刷新 README</span>
          </button>

          {/* Desktop Theme quick buttons */}
          <div
            className="hidden items-center rounded-lg border p-0.5 md:flex"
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
                  aria-label={t.label}
                  aria-pressed={active}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md text-xs font-semibold transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--gw-accent-soft)' : 'transparent',
                    color: active ? 'var(--gw-accent)' : 'var(--gw-ink-muted)',
                    boxShadow: active ? 'inset 0 0 0 1px var(--gw-accent)' : undefined,
                  }}
                >
                  <Icon className="h-3.5 w-3.5" />
                </button>
              );
            })}
          </div>

          {/* Desktop Font size controls */}
          <div
            className="hidden items-center gap-0.5 rounded-lg border p-0.5 md:flex"
            style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
          >
            <button
              type="button"
              onClick={() =>
                updateSettings({ readerFontSize: Math.max(13.5, settings.readerFontSize - 1) })
              }
              className="inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:opacity-80"
              title="缩小字号"
              aria-label="缩小字号"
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
              className="inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:opacity-80"
              title="放大字号"
              aria-label="放大字号"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Mobile Typography Popover Toggle */}
          <button
            type="button"
            onClick={() => {
              setShowTypographyMobile((v) => !v);
              setShowTocMobile(false);
            }}
            aria-label="排版设置"
            aria-expanded={showTypographyMobile}
            title="排版与字号设置"
            className="inline-flex h-8 items-center gap-1 rounded-lg border px-2 text-xs font-semibold md:hidden"
            style={{
              borderColor: showTypographyMobile ? 'var(--gw-accent)' : 'var(--gw-border)',
              backgroundColor: showTypographyMobile ? 'var(--gw-accent-soft)' : 'transparent',
              color: showTypographyMobile ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
            }}
          >
            <Type className="h-3.5 w-3.5" />
            排版
          </button>

          {/* Mobile TOC toggle */}
          {processed && processed.toc.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setShowTocMobile((v) => !v);
                setShowTypographyMobile(false);
              }}
              aria-expanded={showTocMobile}
              title="文档目录"
              className="inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold lg:hidden"
              style={{
                borderColor: showTocMobile ? 'var(--gw-accent)' : 'var(--gw-border)',
                color: showTocMobile ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
              }}
            >
              <ListTree className="h-3.5 w-3.5" />
              目录
            </button>
          )}

          {/* AI Companion Drawer */}
          <button
            type="button"
            onClick={() => setShowAiDrawer((v) => !v)}
            aria-expanded={showAiDrawer}
            className="inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-xs font-bold text-white"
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
              className="hidden h-8 items-center gap-1 rounded-lg border px-2.5 text-xs font-semibold sm:inline-flex"
              style={{ borderColor: 'var(--gw-border)', color: 'var(--gw-ink-secondary)' }}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              原文
            </a>
          )}
        </div>

        {/* Thin Reading Progress Bar */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2.5px] overflow-hidden"
          style={{ backgroundColor: 'transparent' }}
        >
          <div
            className="h-full transition-[width] duration-75"
            style={{
              width: `${scrollProgress}%`,
              backgroundColor: 'var(--gw-accent)',
            }}
          />
        </div>
      </header>

      {/* In-README Quick Search Bar */}
      {showSearchBar && (
        <div
          className="border-b px-3 py-2.5 sm:px-5"
          style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
        >
          <div className="mx-auto flex max-w-3xl items-center gap-2">
            <Search className="h-4 w-4 shrink-0" style={{ color: 'var(--gw-accent)' }} />
            <input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="在当前 README 章节中检索关键词（回车或点击跳转）…"
              aria-label="在 README 中检索"
              className="min-w-0 flex-1 bg-transparent text-xs outline-none sm:text-sm"
              style={{ color: 'var(--gw-ink-primary)' }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && searchMatches.length > 0) {
                  e.preventDefault();
                  const first = searchMatches[0];
                  if (first.tocIndex >= 0) {
                    scrollToHeading(first.tocIndex, first.anchor, first.heading);
                  } else {
                    mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
                  }
                }
              }}
            />
            {searchQuery && (
              <span className="shrink-0 text-[11px] font-bold" style={{ color: 'var(--gw-ink-muted)' }}>
                {searchMatches.length} 处匹配
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                setShowSearchBar(false);
                setSearchQuery('');
              }}
              aria-label="关闭文档查找"
              title="关闭文档查找"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg hover:opacity-80"
              style={{ color: 'var(--gw-ink-muted)' }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {searchQuery.trim() && (
            <div className="mx-auto mt-2 max-h-44 max-w-3xl space-y-1 overflow-y-auto">
              {searchMatches.length === 0 ? (
                <div className="py-2 text-xs" style={{ color: 'var(--gw-ink-muted)' }}>
                  未在当前文档中找到「{searchQuery}」
                </div>
              ) : (
                searchMatches.map((m) => (
                  <button
                    key={`${m.sectionIndex}-${m.heading}`}
                    type="button"
                    onClick={() => {
                      if (m.tocIndex >= 0) {
                        scrollToHeading(m.tocIndex, m.anchor, m.heading);
                      } else {
                        mainScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
                      }
                    }}
                    className="block w-full rounded-lg border px-2.5 py-1.5 text-left transition-colors hover:opacity-85"
                    style={{
                      borderColor: 'var(--gw-border)',
                      backgroundColor: 'var(--gw-canvas)',
                    }}
                  >
                    <div className="truncate text-xs font-bold" style={{ color: 'var(--gw-accent)' }}>
                      § {m.heading}
                    </div>
                    <div className="mt-0.5 truncate text-[11px]" style={{ color: 'var(--gw-ink-muted)' }}>
                      {m.snippet}
                    </div>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Main reader layout */}
      <div className="relative flex min-h-0 flex-1">
        {/* Mobile Typography Popover */}
        {showTypographyMobile && (
          <div
            className="absolute inset-x-0 top-0 z-20 border-b p-3.5 shadow-lg md:hidden"
            style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold" style={{ color: 'var(--gw-ink-muted)' }}>
                  主题
                </span>
                <div
                  className="flex items-center rounded-lg border p-0.5"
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
                        aria-label={t.label}
                        aria-pressed={active}
                        title={t.label}
                        className="inline-flex h-8 items-center gap-1 rounded-md px-2.5 text-xs font-semibold"
                        style={{
                          backgroundColor: active ? 'var(--gw-accent-soft)' : 'transparent',
                          color: active ? 'var(--gw-accent)' : 'var(--gw-ink-secondary)',
                          boxShadow: active ? 'inset 0 0 0 1px var(--gw-accent)' : undefined,
                        }}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        <span>{t.id === 'dark' ? '深色' : t.id === 'sepia' ? '羊皮纸' : '浅色'}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold" style={{ color: 'var(--gw-ink-muted)' }}>
                  字号
                </span>
                <div
                  className="flex items-center gap-1 rounded-lg border px-1.5 py-1"
                  style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-canvas)' }}
                >
                  <button
                    type="button"
                    onClick={() =>
                      updateSettings({ readerFontSize: Math.max(13.5, settings.readerFontSize - 1) })
                    }
                    className="inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:opacity-80"
                    aria-label="缩小字号"
                    title="缩小字号"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-8 text-center text-xs font-bold">
                    {Math.round(settings.readerFontSize)}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      updateSettings({ readerFontSize: Math.min(20, settings.readerFontSize + 1) })
                    }
                    className="inline-flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:opacity-80"
                    aria-label="放大字号"
                    title="放大字号"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
            {activeMarkdown && (
              <div className="mt-2 text-[11px]" style={{ color: 'var(--gw-ink-muted)' }}>
                预计阅读时长：约 {readingMinutes} 分钟 · 当前进度 {Math.round(scrollProgress)}%
              </div>
            )}
          </div>
        )}

        {/* Desktop TOC Sidebar */}
        {processed && processed.toc.length > 0 && (
          <aside
            className="hidden w-64 shrink-0 overflow-y-auto border-r p-4 lg:block"
            style={{ borderColor: 'var(--gw-border)', backgroundColor: 'var(--gw-card)' }}
          >
            <div
              className="mb-3 flex items-center justify-between text-xs font-bold uppercase tracking-wider"
              style={{ color: 'var(--gw-ink-muted)' }}
            >
              <span className="inline-flex items-center gap-1.5">
                <ListTree className="h-3.5 w-3.5" />
                文档目录
              </span>
              <span className="font-mono text-[10.5px]">{Math.round(scrollProgress)}%</span>
            </div>
            <nav className="space-y-0.5" aria-label="文档目录">
              {processed.toc.map((h, idx) => {
                const isActive = idx === activeTocIdx;
                return (
                  <button
                    key={h.anchor}
                    type="button"
                    onClick={() => scrollToHeading(idx, h.anchor, h.title)}
                    aria-current={isActive ? 'location' : undefined}
                    title={h.title}
                    className="line-clamp-2 w-full break-words rounded-md border-l-2 py-1 pr-2 text-left text-xs transition-colors hover:opacity-85"
                    style={{
                      paddingLeft: `${(h.level - 1) * 12 + 8}px`,
                      borderLeftColor: isActive ? 'var(--gw-accent)' : 'transparent',
                      backgroundColor: isActive ? 'var(--gw-accent-soft)' : 'transparent',
                      color: isActive
                        ? 'var(--gw-accent)'
                        : h.level === 1
                          ? 'var(--gw-ink-primary)'
                          : 'var(--gw-ink-secondary)',
                      fontWeight: isActive || h.level === 1 ? 700 : 500,
                    }}
                  >
                    {h.title}
                  </button>
                );
              })}
            </nav>
          </aside>
        )}

        {/* Mobile TOC overlay */}
        {showTocMobile && processed && (
          <div
            className="absolute inset-x-0 top-0 z-20 max-h-72 overflow-y-auto border-b p-3 shadow-lg lg:hidden"
            style={{ backgroundColor: 'var(--gw-card)', borderColor: 'var(--gw-border)' }}
          >
            <div className="mb-2 flex items-center justify-between text-xs font-bold" style={{ color: 'var(--gw-ink-muted)' }}>
              <span>跳转到章节</span>
              <span>约 {readingMinutes} 分钟</span>
            </div>
            <div className="space-y-1">
              {processed.toc.map((h, idx) => {
                const isActive = idx === activeTocIdx;
                return (
                  <button
                    key={h.anchor}
                    type="button"
                    onClick={() => scrollToHeading(idx, h.anchor, h.title)}
                    title={h.title}
                    className="line-clamp-2 w-full break-words rounded-md py-1.5 pr-2 text-left text-xs"
                    style={{
                      paddingLeft: `${(h.level - 1) * 12 + 8}px`,
                      backgroundColor: isActive ? 'var(--gw-accent-soft)' : 'transparent',
                      color: isActive ? 'var(--gw-accent)' : 'var(--gw-ink-primary)',
                      fontWeight: isActive ? 700 : 500,
                    }}
                  >
                    {h.title}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Markdown Article */}
        <main
          ref={mainScrollRef}
          onScroll={handleMainScroll}
          className="min-w-0 flex-1 overflow-y-auto overscroll-contain px-4 py-6 sm:px-8"
        >
          <div className="mx-auto max-w-3xl">
            {loading && !processed && (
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
                    onClick={handleForceRefresh}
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
                      aria-expanded={badgesExpanded}
                      title={badgesExpanded ? '收起状态徽章' : '展开状态徽章'}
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

      {/* Inline README Image Lightbox */}
      {lightboxImg && (
        <div
          ref={lightboxRef}
          role="dialog"
          aria-modal="true"
          aria-label="README 图片放大预览"
          onClick={() => setLightboxImg(null)}
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
        >
          <button
            type="button"
            onClick={() => setLightboxImg(null)}
            aria-label="关闭预览"
            title="关闭预览"
            className="absolute top-4 right-4 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={lightboxImg.src}
            alt={lightboxImg.alt}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] max-w-[94vw] rounded-xl object-contain shadow-2xl"
          />
        </div>
      )}
    </div>
  );
}
