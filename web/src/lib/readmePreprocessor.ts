import { rewriteImageUrl } from './constants';
import { escapeHtmlAttr, isSafeHttpUrl, isSafeImageDataUrl } from './urlSafety';

export interface TocHeading {
  level: number;
  title: string;
  anchor: string;
  sectionIndex: number;
}

export interface ReadmeSection {
  index: number;
  heading: string;
  level: number;
  markdown: string;
}

export interface ProcessedReadme {
  cleanedMarkdown: string;
  foldedBadges: string[];
  toc: TocHeading[];
  sections: ReadmeSection[];
}

const BADGE_HOST_PATTERN =
  /(shields\.io|badgen\.net|codecov\.io|travis-ci|circleci|sonarcloud|codacy|snyk\.io|coveralls\.io|badge\.fury\.io|komarev\.com|visitor-badge|hits\.seeyoufarm|skills\.sh\/b\/|deepwiki\.com\/badge|api\.producthunt\.com\/widgets\/embed-image|badge\.mcpx\.dev|smithery\.ai\/badge|glama\.ai\/mcp\/servers\/.+\/badge|dcbadge\.(limes\.pink|vercel\.app)|wakatime\.com\/badge|goreportcard\.com\/badge|codetime\.dev\/shield|vercel\.com\/button|github\.com\/[^/]+\/[^/]+\/actions\/workflows\/.+\/badge|github\.com\/[^/]+\/[^/]+\/workflows\/.+\/badge)/i;

const DANGEROUS_SCHEME_RE = /^(?:javascript|vbscript|file|blob):/i;

const BLOCK_PLACEHOLDER_PREFIX = '\uE000GITWAN_CB_';
const INLINE_PLACEHOLDER_PREFIX = '\uE000GITWAN_IC_';
const PLACEHOLDER_SUFFIX = '\uE001';

function extractAttr(tag: string, attr: string): string {
  const m = tag.match(
    new RegExp(`(?:^|[\\s<])${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'),
  );
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim();
}

function stripAttr(attrs: string, attr: string): string {
  return attrs.replace(
    new RegExp(`(^|\\s)${attr}\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s>]+)`, 'gi'),
    '$1',
  );
}

function isBadgeUrl(url: string, alt: string): boolean {
  if (BADGE_HOST_PATTERN.test(url)) return true;
  const lower = url.toLowerCase();
  if (lower.endsWith('.svg') && (lower.includes('badge') || lower.includes('status'))) return true;
  const altLower = alt.toLowerCase();
  return (
    lower.includes('.svg') &&
    (altLower.includes('license') ||
      altLower.includes('build') ||
      altLower.includes('version') ||
      altLower.includes('downloads') ||
      altLower.includes('stars'))
  );
}

function badgeFallbackLabel(url: string): string {
  const lower = url.toLowerCase();
  if (lower.includes('license')) return 'License';
  if (lower.includes('workflow') || lower.includes('actions')) return 'CI';
  if (lower.includes('release') || lower.includes('version')) return 'Version';
  if (lower.includes('stars')) return 'Stars';
  return 'Badge';
}

function isAllowedChineseReadmeHref(
  rawHref: string,
  repoCtx?: { owner: string; repo: string },
): string | null {
  let href = rawHref.trim();
  if (href.startsWith('<') && href.endsWith('>') && href.length > 2) {
    href = href.slice(1, -1).trim();
  }
  if (!href || href.startsWith('#') || DANGEROUS_SCHEME_RE.test(href) || /^data:/i.test(href) || /^mailto:/i.test(href)) {
    return null;
  }

  // Strip fragment for path validation
  const withoutHash = href.split('#')[0].trim();
  const pathPart = withoutHash.split('?')[0].trim();
  if (!pathPart.toLowerCase().endsWith('.md')) return null;

  if (withoutHash.startsWith('//')) {
    href = `https:${withoutHash}`;
  } else {
    href = withoutHash;
  }

  if (/^https?:\/\//i.test(href)) {
    try {
      const parsed = new URL(href);
      const host = parsed.hostname.toLowerCase();
      if (host !== 'github.com' && host !== 'raw.githubusercontent.com') {
        return null;
      }
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (segments.length < 4) return null;
      if (repoCtx) {
        if (
          segments[0].toLowerCase() !== repoCtx.owner.toLowerCase() ||
          segments[1].toLowerCase() !== repoCtx.repo.toLowerCase()
        ) {
          return null;
        }
      }
      return href;
    } catch {
      return null;
    }
  }

  // Reject other URL schemes (e.g. ftp:, custom:)
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return null;

  // Relative repo path: reject traversal outside repo root
  const normalized = pathPart.replace(/^\.?\//, '');
  if (!normalized || normalized.split('/').some((seg) => seg === '..')) {
    return null;
  }
  return normalized;
}

export function detectChineseReadmePath(
  markdown: string,
  repoCtx?: { owner: string; repo: string },
): string | null {
  // Ignore links inside fenced code blocks and inline code spans
  const codeBlocks: string[] = [];
  const inlineCodes: string[] = [];
  const stripped = extractInlineCodeSpans(
    extractFencedCodeBlocks(markdown.replace(/\r\n/g, '\n').replace(/\r/g, '\n'), codeBlocks),
    inlineCodes,
  );

  const mdLink = /\[([^\]]*(?:中文|简体|Chinese|zh[-_]?CN)[^\]]*)\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/gi;
  for (const m of stripped.matchAll(mdLink)) {
    const candidate = isAllowedChineseReadmeHref(m[2] ?? '', repoCtx);
    if (candidate) return candidate;
  }
  const htmlLink = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
  for (const hm of stripped.matchAll(htmlLink)) {
    const tag = hm[0];
    const href = extractAttr(tag, 'href');
    const label = (hm[1] ?? '').replace(/<[^>]+>/g, '');
    if (href && /(中文|简体|Chinese|zh[-_]?CN)/i.test(label)) {
      const candidate = isAllowedChineseReadmeHref(href, repoCtx);
      if (candidate) return candidate;
    }
  }
  return null;
}

export function encodeBranchPath(branch: string): string {
  return (branch || 'main')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function decodePathSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function stripBranchSegments(segments: string[], defaultBranch?: string): string[] {
  let rest = segments;
  if (rest[0] === 'refs' && rest[1] === 'heads') {
    rest = rest.slice(2);
  }
  const branch = (defaultBranch ?? '').trim();
  if (branch) {
    const branchSegs = branch.split('/').filter(Boolean);
    if (branchSegs.length > 0 && rest.length >= branchSegs.length) {
      const matches = branchSegs.every((b, i) => {
        const seg = rest[i] ?? '';
        return seg === b || decodePathSegment(seg) === b || decodePathSegment(seg) === decodePathSegment(b);
      });
      if (matches) {
        return rest.slice(branchSegs.length);
      }
    }
  }
  // Fallback for callers that don't know the branch: assume a single-segment branch name
  return rest.length > 1 ? rest.slice(1) : [];
}

export function extractReadmeBaseDir(filePath?: string, defaultBranch?: string): string {
  let clean = (filePath ?? '').trim();
  if (!clean) return '';
  if (/^https?:\/\//i.test(clean)) {
    try {
      const parsed = new URL(clean);
      const segments = parsed.pathname.split('/').filter(Boolean);
      const host = parsed.hostname.toLowerCase();
      if (host === 'github.com') {
        const modeIdx = segments.findIndex((s) => s === 'blob' || s === 'raw');
        if (modeIdx >= 2 && segments.length > modeIdx + 2) {
          const afterMode = segments.slice(modeIdx + 1);
          clean = stripBranchSegments(afterMode, defaultBranch).join('/');
        } else {
          return '';
        }
      } else if (host === 'raw.githubusercontent.com' && segments.length >= 4) {
        const afterRepo = segments.slice(2);
        clean = stripBranchSegments(afterRepo, defaultBranch).join('/');
      } else {
        return '';
      }
    } catch {
      return '';
    }
  }
  clean = clean.split('#')[0].split('?')[0].trim().replace(/^\/+/, '').replace(/^\.\//, '');
  if (clean.startsWith('refs/heads/')) {
    const rest = clean.slice('refs/heads/'.length).split('/').filter(Boolean);
    const branch = (defaultBranch ?? '').trim();
    const branchSegs = branch.split('/').filter(Boolean);
    if (
      branchSegs.length > 0 &&
      branchSegs.every((b, i) => {
        const seg = rest[i] ?? '';
        return seg === b || decodePathSegment(seg) === b || decodePathSegment(seg) === decodePathSegment(b);
      })
    ) {
      clean = rest.slice(branchSegs.length).join('/');
    } else {
      clean = rest.slice(1).join('/');
    }
  }
  const lastSlash = clean.lastIndexOf('/');
  return lastSlash > 0 ? clean.slice(0, lastSlash) : '';
}

export function resolveRelativeRepoPath(rawRel: string, baseDir?: string): string {
  const trimmed = rawRel.trim();
  if (!trimmed) return '';
  const rootAnchored = trimmed.startsWith('/');
  const combined = rootAnchored || !baseDir ? trimmed : `${baseDir.replace(/^\/+|\/+$/g, '')}/${trimmed}`;

  const qIdx = combined.indexOf('?');
  const hIdx = combined.indexOf('#');
  const splitIdx =
    qIdx >= 0 && hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx >= 0 ? qIdx : hIdx >= 0 ? hIdx : -1;
  const pathPart = splitIdx >= 0 ? combined.slice(0, splitIdx) : combined;
  const suffix = splitIdx >= 0 ? combined.slice(splitIdx) : '';

  const stack: string[] = [];
  for (const seg of pathPart.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(seg);
  }
  return `${stack.join('/')}${suffix}`;
}

export function resolveAssetUrl(
  rawUrl: string,
  opts: {
    owner: string;
    repo: string;
    defaultBranch: string;
    baseDir?: string;
    imageProxyTemplate?: string;
  },
): string {
  let url = rawUrl.trim();
  if (!url) return '';

  const titleIdx = url.search(/\s+["'(]/);
  if (titleIdx > 0 && !url.startsWith('<')) {
    url = url.slice(0, titleIdx).trim();
  }
  if (url.startsWith('<') && url.endsWith('>') && url.length > 2) {
    url = url.slice(1, -1).trim();
  }

  if (!url || DANGEROUS_SCHEME_RE.test(url)) {
    return '';
  }
  if (url.startsWith('#') || /^mailto:/i.test(url)) {
    return url;
  }
  if (/^data:/i.test(url)) {
    return isSafeImageDataUrl(url) ? url : '';
  }

  if (url.startsWith('//')) {
    url = `https:${url}`;
  } else if (/^https?:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      if (parsed.hostname.toLowerCase() === 'github.com') {
        const blobMatch = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+)\/(.+)$/i);
        if (blobMatch) {
          parsed.searchParams.delete('raw');
          const qs = parsed.searchParams.toString();
          url = `https://raw.githubusercontent.com/${blobMatch[1]}/${blobMatch[2]}/${blobMatch[3]}/${blobMatch[4]}${qs ? `?${qs}` : ''}`;
        }
      }
    } catch {
      return '';
    }
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    return '';
  } else {
    const cleanRel = resolveRelativeRepoPath(url, opts.baseDir);
    if (!cleanRel) return '';
    const safeBranch = encodeBranchPath(opts.defaultBranch);
    url = `https://raw.githubusercontent.com/${encodeURIComponent(opts.owner)}/${encodeURIComponent(opts.repo)}/${safeBranch}/${cleanRel}`;
  }

  url = url.replace(/ /g, '%20');
  if (!isSafeHttpUrl(url)) return '';
  return rewriteImageUrl(url, opts.imageProxyTemplate ?? '');
}

function updateFenceState(
  line: string,
  activeChar: string | null,
  activeLen: number,
): [string | null, number] {
  const trimmed = line.trimStart();
  if (activeChar === null) {
    const open = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (open) {
      const fence = open[1];
      const info = open[2] ?? '';
      if (fence.startsWith('`') && info.includes('`')) {
        return [null, 0];
      }
      return [fence[0], fence.length];
    }
    return [null, 0];
  }
  const escaped = activeChar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`^${escaped}{${activeLen},}\\s*$`).test(trimmed)) {
    return [null, 0];
  }
  return [activeChar, activeLen];
}

function extractFencedCodeBlocks(input: string, storage: string[]): string {
  const lines = input.split('\n');
  const out: string[] = [];
  let activeChar: string | null = null;
  let activeLen = 0;
  let blockLines: string[] | null = null;

  for (const line of lines) {
    if (activeChar === null) {
      const [nextChar, nextLen] = updateFenceState(line, null, 0);
      if (nextChar !== null) {
        activeChar = nextChar;
        activeLen = nextLen;
        blockLines = [line];
      } else {
        out.push(line);
      }
    } else {
      blockLines!.push(line);
      const [nextChar] = updateFenceState(line, activeChar, activeLen);
      if (nextChar === null) {
        const id = storage.length;
        storage.push(blockLines!.join('\n'));
        out.push(`${BLOCK_PLACEHOLDER_PREFIX}${id}${PLACEHOLDER_SUFFIX}`);
        activeChar = null;
        activeLen = 0;
        blockLines = null;
      }
    }
  }

  if (blockLines) {
    blockLines.push(activeChar!.repeat(activeLen));
    const id = storage.length;
    storage.push(blockLines.join('\n'));
    out.push(`${BLOCK_PLACEHOLDER_PREFIX}${id}${PLACEHOLDER_SUFFIX}`);
  }

  return out.join('\n');
}

function extractInlineCodeSpans(input: string, storage: string[]): string {
  let out = '';
  let i = 0;
  const len = input.length;

  while (i < len) {
    if (input[i] !== '`') {
      out += input[i];
      i += 1;
      continue;
    }

    // Count opening backtick run
    let openEnd = i;
    while (openEnd < len && input[openEnd] === '`') {
      openEnd += 1;
    }
    const tickLen = openEnd - i;

    // Scan forward for an exact matching run of `tickLen` backticks within the same paragraph
    let j = openEnd;
    let closeStart = -1;
    while (j < len) {
      if (input[j] === '\n' && input[j + 1] === '\n') {
        break;
      }
      if (input[j] === '`') {
        let runEnd = j;
        while (runEnd < len && input[runEnd] === '`') {
          runEnd += 1;
        }
        if (runEnd - j === tickLen) {
          closeStart = j;
          break;
        }
        j = runEnd;
        continue;
      }
      j += 1;
    }

    if (closeStart > openEnd) {
      const whole = input.slice(i, closeStart + tickLen);
      const id = storage.length;
      storage.push(whole);
      out += `${INLINE_PLACEHOLDER_PREFIX}${id}${PLACEHOLDER_SUFFIX}`;
      i = closeStart + tickLen;
    } else {
      out += input.slice(i, openEnd);
      i = openEnd;
    }
  }

  return out;
}

function restorePlaceholders(input: string, storage: string[], prefix: string): string {
  if (storage.length === 0) return input;
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedSuffix = PLACEHOLDER_SUFFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return input.replace(new RegExp(`${escapedPrefix}(\\d+)${escapedSuffix}`, 'g'), (whole, numStr: string) => {
    const idx = Number(numStr);
    return Number.isInteger(idx) && idx >= 0 && idx < storage.length ? storage[idx] : whole;
  });
}

function resolvePictureTagsToHtml(
  markdown: string,
  opts: {
    owner: string;
    repo: string;
    defaultBranch: string;
    baseDir?: string;
    isDark: boolean;
    imageProxyTemplate?: string;
  },
  foldedBadges: string[],
): string {
  return markdown.replace(/<picture\b[^>]*>([\s\S]*?)<\/picture>/gi, (_, inner: string) => {
    let chosenSrc = '';
    for (const match of inner.matchAll(/<source\b[^>]*>/gi)) {
      const tag = match[0];
      const media = extractAttr(tag, 'media');
      const srcset = extractAttr(tag, 'srcset');
      if (!srcset) continue;
      if (opts.isDark && /prefers-color-scheme\s*:\s*dark/i.test(media)) {
        chosenSrc = srcset.split(',')[0].trim().split(/\s+/)[0];
        break;
      }
      if (!opts.isDark && /prefers-color-scheme\s*:\s*light/i.test(media)) {
        chosenSrc = srcset.split(',')[0].trim().split(/\s+/)[0];
        break;
      }
    }
    const imgMatch = inner.match(/<img\b[^>]*>/i);
    const imgTag = imgMatch?.[0] ?? '';
    const alt = imgTag ? extractAttr(imgTag, 'alt') : '';
    const width = imgTag ? extractAttr(imgTag, 'width') : '';
    const height = imgTag ? extractAttr(imgTag, 'height') : '';
    const align = imgTag ? extractAttr(imgTag, 'align') : '';
    if (!chosenSrc && imgTag) {
      chosenSrc = extractAttr(imgTag, 'src');
    }
    if (!chosenSrc) return '';
    if (isBadgeUrl(chosenSrc, alt)) {
      foldedBadges.push(alt || badgeFallbackLabel(chosenSrc));
      return '';
    }
    const resolved = resolveAssetUrl(chosenSrc, opts);
    if (!resolved) return '';
    const wAttr = width ? ` width="${escapeHtmlAttr(width)}"` : '';
    const hAttr = height ? ` height="${escapeHtmlAttr(height)}"` : '';
    const alignAttr = /^(?:left|center|right)$/i.test(align) ? ` align="${escapeHtmlAttr(align.toLowerCase())}"` : '';
    return `<img src="${escapeHtmlAttr(resolved)}" alt="${escapeHtmlAttr(alt)}"${wAttr}${hAttr}${alignAttr} loading="lazy" />`;
  });
}

function resolveHtmlImgTags(
  markdown: string,
  opts: {
    owner: string;
    repo: string;
    defaultBranch: string;
    baseDir?: string;
    isDark: boolean;
    imageProxyTemplate?: string;
  },
  foldedBadges: string[],
): string {
  return markdown.replace(/<img\b[^>]*>/gi, (tag) => {
    const rawSrc = extractAttr(tag, 'src');
    if (!rawSrc) return '';
    const alt = extractAttr(tag, 'alt');
    let src = rawSrc;
    const lower = src.toLowerCase();
    if (lower.includes('#gh-dark-mode-only')) {
      if (!opts.isDark) return '';
      src = src.replace(/#gh-dark-mode-only/gi, '');
    } else if (lower.includes('#gh-light-mode-only')) {
      if (opts.isDark) return '';
      src = src.replace(/#gh-light-mode-only/gi, '');
    }
    if (isBadgeUrl(src, alt)) {
      foldedBadges.push(alt || badgeFallbackLabel(src));
      return '';
    }
    const resolved = resolveAssetUrl(src, opts);
    if (!resolved) return '';
    const width = extractAttr(tag, 'width');
    const height = extractAttr(tag, 'height');
    const align = extractAttr(tag, 'align');
    const wAttr = width ? ` width="${escapeHtmlAttr(width)}"` : '';
    const hAttr = height ? ` height="${escapeHtmlAttr(height)}"` : '';
    const alignAttr = /^(?:left|center|right)$/i.test(align) ? ` align="${escapeHtmlAttr(align.toLowerCase())}"` : '';
    return `<img src="${escapeHtmlAttr(resolved)}" alt="${escapeHtmlAttr(alt)}"${wAttr}${hAttr}${alignAttr} loading="lazy" />`;
  });
}

function rewriteHtmlLinks(
  markdown: string,
  opts: { owner: string; repo: string; defaultBranch: string; baseDir?: string },
): string {
  // Remove empty links left behind after folding badge images inside <a>...</a>
  let out = markdown.replace(/<a\b[^>]*>\s*<\/a>/gi, '');

  // Normalize & secure href attributes inside HTML <a> tags
  out = out.replace(/<a\b([^>]*)>/gi, (tag, attrs: string) => {
    const href = extractAttr(tag, 'href');
    if (!href) return tag;

    if (href.startsWith('#')) {
      const cleaned = stripAttr(stripAttr(attrs, 'target'), 'rel');
      return `<a${cleaned}>`;
    }

    if (DANGEROUS_SCHEME_RE.test(href) || /^data:/i.test(href)) {
      const cleaned = stripAttr(stripAttr(stripAttr(attrs, 'href'), 'target'), 'rel');
      return `<a${cleaned}>`;
    }

    let resolved: string;
    if (href.startsWith('//')) {
      resolved = `https:${href}`;
    } else if (/^https?:\/\//i.test(href)) {
      resolved = href;
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      // Non-http(s) scheme (e.g. mailto: or unknown): strip unsafe or leave without target
      const cleaned = stripAttr(stripAttr(stripAttr(attrs, 'href'), 'target'), 'rel');
      return `<a${cleaned}>`;
    } else {
      const cleanRel = resolveRelativeRepoPath(href, opts.baseDir);
      const safeBranch = encodeBranchPath(opts.defaultBranch);
      resolved = `https://github.com/${encodeURIComponent(opts.owner)}/${encodeURIComponent(opts.repo)}/blob/${safeBranch}/${cleanRel}`;
    }

    if (!isSafeHttpUrl(resolved)) {
      const cleaned = stripAttr(stripAttr(stripAttr(attrs, 'href'), 'target'), 'rel');
      return `<a${cleaned}>`;
    }

    const baseAttrs = stripAttr(stripAttr(attrs, 'target'), 'rel');
    const updatedAttrs = baseAttrs.replace(
      /(^|\s)href\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/i,
      `$1href="${escapeHtmlAttr(resolved)}" target="_blank" rel="noopener noreferrer"`,
    );
    return `<a${updatedAttrs}>`;
  });

  return out;
}

function normalizeGitHubAlerts(markdown: string): string {
  const labels: Record<string, string> = {
    NOTE: 'ℹ️ Note',
    TIP: '💡 Tip',
    IMPORTANT: '📌 Important',
    WARNING: '⚠️ Warning',
    CAUTION: '🚨 Caution',
  };
  return markdown.replace(
    /^(\s*>\s*)\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/gim,
    (_, prefix: string, kind: string) => `${prefix}**${labels[kind.toUpperCase()] ?? kind.toUpperCase()}**  `,
  );
}

export function slugifyHeading(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/['’`]/g, '')
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .trim()
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '') || 'section'
  );
}

export function splitReadmeSections(markdown: string): ReadmeSection[] {
  const lines = markdown.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const sections: ReadmeSection[] = [];
  let currentHeading = '简介';
  let currentLevel = 0;
  let buffer: string[] = [];
  let activeFenceChar: string | null = null;
  let activeFenceLen = 0;

  const flush = () => {
    const content = buffer.join('\n').trim();
    if (content || sections.length === 0) {
      sections.push({
        index: sections.length,
        heading: currentHeading,
        level: currentLevel,
        markdown: content,
      });
    }
    buffer = [];
  };

  for (const line of lines) {
    [activeFenceChar, activeFenceLen] = updateFenceState(line, activeFenceChar, activeFenceLen);
    const hm = activeFenceChar === null ? line.match(/^\s{0,3}(#{1,3})\s+(.+?)\s*#*$/) : null;
    if (hm) {
      if (buffer.length > 0) flush();
      currentLevel = hm[1].length;
      currentHeading = hm[2]
        .replace(/<[^>]+>/g, '')
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[*_`~]/g, '')
        .trim();
      buffer.push(line);
    } else {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

export function processReadme(params: {
  rawMarkdown: string;
  owner: string;
  repo: string;
  defaultBranch: string;
  baseDir?: string;
  isDark: boolean;
  imageProxyTemplate?: string;
}): ProcessedReadme {
  const { rawMarkdown, owner, repo, defaultBranch, baseDir, isDark, imageProxyTemplate } = params;
  const opts = { owner, repo, defaultBranch, baseDir, isDark, imageProxyTemplate };

  let text = rawMarkdown.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  // 1. Protect fenced code blocks & inline code spans so code examples stay untouched
  const codeBlocks: string[] = [];
  const inlineCodes: string[] = [];
  text = extractFencedCodeBlocks(text, codeBlocks);
  text = extractInlineCodeSpans(text, inlineCodes);

  const foldedBadges: string[] = [];

  // 2. Resolve HTML <picture> and <img> tags in-place as clean HTML <img>
  //    (Never emit Markdown ![...](...) inside HTML blocks like <div>/<table>/<a>!)
  text = resolvePictureTagsToHtml(text, opts, foldedBadges);
  text = resolveHtmlImgTags(text, opts, foldedBadges);
  text = rewriteHtmlLinks(text, opts);

  // 3. Resolve Markdown dual-mode images & fold badge images
  // Supports single-level balanced parentheses in image URLs, e.g. ./docs/arch_(v2).png
  text = text.replace(
    /\[!\[([^\]]*)\]\(((?:[^()\n]+|\([^()\n]*\)?)+)\)\]\(((?:[^()\n]+|\([^()\n]*\)?)+)\)/g,
    (_, alt: string, imgUrl: string, href: string) => {
    const cleanAlt = alt.trim();
    let cleanImg = imgUrl.trim();
    const lower = cleanImg.toLowerCase();
    if (lower.includes('#gh-dark-mode-only')) {
      if (!isDark) return '';
      cleanImg = cleanImg.replace(/#gh-dark-mode-only/gi, '');
    } else if (lower.includes('#gh-light-mode-only')) {
      if (isDark) return '';
      cleanImg = cleanImg.replace(/#gh-light-mode-only/gi, '');
    }
    if (isBadgeUrl(cleanImg, cleanAlt)) {
      foldedBadges.push(cleanAlt || badgeFallbackLabel(cleanImg));
      return '';
    }
    const resolved = resolveAssetUrl(cleanImg, opts);
    if (!resolved) return '';
    const cleanHref = href.trim();
    if (DANGEROUS_SCHEME_RE.test(cleanHref) || /^data:/i.test(cleanHref)) {
      return `![${cleanAlt}](${resolved})`;
    }
    return `[![${cleanAlt}](${resolved})](${cleanHref})`;
    },
  );

  text = text.replace(
    /!\[([^\]]*)\]\(((?:[^()\n]+|\([^()\n]*\)?)+)\)/g,
    (_, alt: string, imgUrl: string) => {
    const cleanAlt = alt.trim();
    let cleanImg = imgUrl.trim();
    const lower = cleanImg.toLowerCase();
    if (lower.includes('#gh-dark-mode-only')) {
      if (!isDark) return '';
      cleanImg = cleanImg.replace(/#gh-dark-mode-only/gi, '');
    } else if (lower.includes('#gh-light-mode-only')) {
      if (isDark) return '';
      cleanImg = cleanImg.replace(/#gh-light-mode-only/gi, '');
    }
    if (isBadgeUrl(cleanImg, cleanAlt)) {
      foldedBadges.push(cleanAlt || badgeFallbackLabel(cleanImg));
      return '';
    }
    const resolved = resolveAssetUrl(cleanImg, opts);
    if (!resolved) return '';
    return `![${cleanAlt}](${resolved})`;
    },
  );

  // 4. Normalize GitHub Alerts (> [!NOTE], > [!TIP], ...)
  text = normalizeGitHubAlerts(text);

  // 5. Restore inline code & fenced code blocks
  text = restorePlaceholders(text, inlineCodes, INLINE_PLACEHOLDER_PREFIX);
  text = restorePlaceholders(text, codeBlocks, BLOCK_PLACEHOLDER_PREFIX);

  text = text.replace(/\n{3,}/g, '\n\n').trim();

  const sections = splitReadmeSections(text);
  const toc: TocHeading[] = sections
    .filter((s) => s.heading && s.level >= 1 && s.level <= 3)
    .map((s) => ({
      level: s.level,
      title: s.heading,
      anchor: `${slugifyHeading(s.heading)}-${s.index}`,
      sectionIndex: s.index,
    }));

  return { cleanedMarkdown: text, foldedBadges, toc, sections };
}

export function buildAiContextSlice(markdown: string, maxChars = 7200): string {
  if (markdown.length <= maxChars) return markdown;
  const sections = splitReadmeSections(markdown);
  const skipPattern = /(changelog|contributors|acknowledg|star history|sponsors|backers|license|release notes)/i;
  const priorityPattern =
    /(intro|overview|feature|install|quick ?start|usage|getting started|architecture|简介|特性|安装|快速开始|使用)/i;

  const prioritized: ReadmeSection[] = [];
  const regular: ReadmeSection[] = [];

  sections.forEach((s, i) => {
    if (i > 0 && skipPattern.test(s.heading)) return;
    if (i === 0 || priorityPattern.test(s.heading)) prioritized.push(s);
    else regular.push(s);
  });

  let out = '';
  for (const sec of [...prioritized, ...regular]) {
    if (out.length >= maxChars) break;
    const remaining = maxChars - out.length;
    out += (sec.markdown.length <= remaining ? sec.markdown : sec.markdown.slice(0, remaining)) + '\n\n';
  }
  return out.trim();
}
