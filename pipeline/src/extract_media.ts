import type { CoverType, RawRepoCandidate } from './types.js';

const BLOCKED_DOMAINS = [
  'shields.io',
  'img.shields.io',
  'badgen.net',
  'codecov.io',
  'travis-ci.org',
  'travis-ci.com',
  'circleci.com',
  'sonarcloud.io',
  'codacy.com',
  'snyk.io',
  'coveralls.io',
  'komarev.com',
  'visitor-badge',
  'hits.seeyoufarm.com',
  'star-history.com',
  'api.star-history.com',
  'trendshift.io',
  'contrib.rocks',
  'repobeats.axiom.co',
  'opencollective.com',
  'buymeacoffee.com',
  'ko-fi.com',
  'patreon.com',
  'avatars.githubusercontent.com',
  'gravatar.com',
  'opengraph.githubassets.com',
  'badge.fury.io',
  'david-dm.org',
  'github-readme-stats.vercel.app',
  'skillicons.dev',
  'forthebadge.com',
  'pepy.tech',
  'pypi.org',
  'crates.io',
  'pub.dev',
  'skills.sh',
  'api.producthunt.com',
  'badge.mcpx.dev',
  'smithery.ai',
  'glama.ai',
  'mseep.net',
  'deepwiki.com',
  'dcbadge.limes.pink',
  'dcbadge.vercel.app',
  'github-readme-streak-stats.herokuapp.com',
  'github-profile-trophy.vercel.app',
  'wakatime.com',
  'codetime.dev',
  'goreportcard.com',
  'pkg.go.dev',
  'jitpack.io',
  'vercel.com',
  'deploy.workers.cloudflare.com',
  'railway.app',
  'gitpod.io',
  'colab.research.google.com',
];

const BLOCKED_PATH_PATTERNS = [
  /\/workflows\/.*\/badge/i,
  /\/actions\/workflows\//i,
  /\.(svg|ico)(\?|#|$)/i,
  /(^|[\/_\-.])(badge|badges|logo|logos|icon|icons|favicon|avatar|avatars|sponsor|sponsors|donate|patreon|paypal|divider|spacer|pixel|1x1|qrcode|qr[-_]?code|wxpay|wechat[-_]?pay|alipay|zanshang|reward|dashang)([\/_\-.]|$)/i,
  /buy[-_]?me[-_]?a[-_]?coffee/i,
  /star[-_]?history/i,
  /contributors?[-_]?graph/i,
  /deepwiki[-_]?badge/i,
  /\/widgets\/embed-image/i,
  /\/deploy[-_]?to[-_]/i,
  /\/(button|shield|shields)\.(png|webp|gif)(\?|#|$)/i,
];

const BLOCKED_ALT_PATTERNS = [
  /\b(badge|build status|license|coverage|npm version|pypi|downloads|stars|forks|ci|workflow|sponsor|donate|logo|icon|avatar|discord|twitter|wechat|qrcode|qr code|alipay)\b/i,
  /(赞赏|打赏|微信群|公众号|二维码|赞助)/,
];

const NON_IMAGE_EXT_PATTERN =
  /\.(mp4|webm|mov|avi|mkv|m4v|ogv|mp3|wav|ogg|pdf|zip|tar|gz|7z|md|markdown|html?|txt|json|xml)(\?|#|$)/i;

function safeParseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function encodePathSegments(relPath: string): string {
  return relPath
    .split('/')
    .map((seg) => {
      if (!seg) return seg;
      try {
        return encodeURIComponent(decodeURIComponent(seg));
      } catch {
        return encodeURIComponent(seg);
      }
    })
    .join('/');
}

export function resolveGitHubAssetUrl(
  rawUrl: string,
  owner: string,
  repo: string,
  defaultBranch: string,
): string | null {
  let url = rawUrl.trim();
  if (!url) return null;

  // Strip surrounding < > from markdown angle-bracket URLs
  if (url.startsWith('<') && url.endsWith('>')) {
    url = url.slice(1, -1).trim();
  }

  // Strip optional trailing markdown title: url "title" / url 'title' / url (title)
  // Preserve filenames that legitimately contain spaces before parentheses like ./docs/My (v2) Screenshot.png
  url = url.replace(/\s+(?:"[^"]*"|'[^']*'|\([^)]*\))$/, '').trim();

  if (!url || url.startsWith('#')) {
    return null;
  }

  // Handle protocol-relative URLs
  if (url.startsWith('//')) {
    url = `https:${url}`;
  }

  // Reject any explicit URI scheme other than https: (blocks http:, data:, javascript:, file:, mailto:, etc.)
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    if (!/^https:\/\//i.test(url)) {
      return null;
    }
    const parsed = safeParseUrl(url);
    if (!parsed || parsed.protocol !== 'https:') return null;

    // Convert github.com/owner/repo/(blob|raw)/branch/path -> raw.githubusercontent.com
    if (parsed.hostname.toLowerCase() === 'github.com') {
      const blobMatch = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+)\/(.+)$/i);
      if (blobMatch) {
        const [, uOwner, uRepo, uBranch, uPath] = blobMatch;
        const params = new URLSearchParams(parsed.search);
        params.delete('raw');
        const qs = params.toString();
        return `https://raw.githubusercontent.com/${uOwner}/${uRepo}/${uBranch}/${uPath}${qs ? `?${qs}` : ''}${parsed.hash}`;
      }
    }
    return parsed.toString();
  }

  // Relative path resolution: separate query/hash and URL-encode each path segment
  let hash = '';
  const hashIdx = url.indexOf('#');
  if (hashIdx >= 0) {
    hash = url.slice(hashIdx);
    url = url.slice(0, hashIdx);
  }
  let query = '';
  const queryIdx = url.indexOf('?');
  if (queryIdx >= 0) {
    query = url.slice(queryIdx);
    url = url.slice(0, queryIdx);
  }

  const cleanRel = url
    .replace(/^\.?\//, '')
    .replace(/^(\.\.\/)+/, '');
  if (!cleanRel) return null;

  const encodedPath = encodePathSegments(cleanRel);
  return `https://raw.githubusercontent.com/${owner}/${repo}/${defaultBranch}/${encodedPath}${query}${hash}`;
}

function getInspectableAssetPath(parsed: URL): string {
  const host = parsed.hostname.toLowerCase();
  let pathname = parsed.pathname;
  if (host === 'raw.githubusercontent.com') {
    // Strip /{owner}/{repo}/{branch}/ so repo names like lucide-icons/lucide don't false-match
    const segments = pathname.split('/').filter(Boolean);
    if (segments.length >= 4) {
      pathname = `/${segments.slice(3).join('/')}`;
    }
  }
  return `${pathname}${parsed.search}`;
}

export function isFilteredMediaUrl(url: string, altText = '', width?: number, height?: number): boolean {
  const parsed = safeParseUrl(url);
  if (!parsed || parsed.protocol !== 'https:') return true;

  const host = parsed.hostname.toLowerCase();
  for (const domain of BLOCKED_DOMAINS) {
    const d = domain.toLowerCase();
    if (
      host === d ||
      host.endsWith(`.${d}`) ||
      (d === 'visitor-badge' && host.includes('visitor-badge'))
    ) {
      return true;
    }
  }

  if (NON_IMAGE_EXT_PATTERN.test(parsed.pathname)) {
    return true;
  }

  // Check path patterns only against the asset path (excluding owner/repo segments on raw.githubusercontent.com)
  const assetPath = getInspectableAssetPath(parsed);
  for (const pattern of BLOCKED_PATH_PATTERNS) {
    if (pattern.test(assetPath)) return true;
  }

  if (altText && BLOCKED_ALT_PATTERNS.some((p) => p.test(altText))) {
    return true;
  }

  if (typeof width === 'number' && !Number.isNaN(width) && width > 0 && width < 120) {
    return true;
  }
  if (typeof height === 'number' && !Number.isNaN(height) && height > 0 && height < 60) {
    return true;
  }
  if (
    typeof width === 'number' &&
    typeof height === 'number' &&
    width > 0 &&
    height > 0 &&
    width / height > 5
  ) {
    return true;
  }

  return false;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function parseAttr(tag: string, attr: string): string {
  const match = tag.match(new RegExp(`\\b${attr}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return decodeHtmlEntities((match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim());
}

export function parseDimensionAttr(tag: string, attr: 'width' | 'height'): number | undefined {
  const raw = parseAttr(tag, attr);
  if (raw) {
    // Ignore relative CSS units such as %, em, rem, vw, vh (e.g. width="100%")
    const pxMatch = raw.match(/^(\d+)(?:\.\d+)?(?:px)?$/i);
    if (pxMatch) return Number.parseInt(pxMatch[1], 10);
  }
  const style = parseAttr(tag, 'style');
  if (style) {
    const cssMatch = style.match(new RegExp(`(?:^|;)\\s*${attr}\\s*:\\s*(\\d+)(?:\\.\\d+)?px\\b`, 'i'));
    if (cssMatch) return Number.parseInt(cssMatch[1], 10);
  }
  return undefined;
}

function stripCodeBlocksAndHtmlComments(readme: string): string {
  return readme
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
    .replace(/<!--[\s\S]*?-->/g, '');
}

const LOW_SIGNAL_BANNER_PATTERN =
  /(^|[\/_\-.\s])(banner|header|wordmark|title[-_]?card|hero[-_]?banner|social[-_]?banner|masthead)([\/_\-.\s]|$)/i;
const HIGH_SIGNAL_DEMO_PATTERN =
  /(^|[\/_\-.\s])(screenshot|screenshots|demo|preview|ui|dashboard|terminal|screen|app|interface|showcase|walkthrough)([\/_\-.\s]|$)|\.(gif)(\?|#|$)/i;

function isLowSignalBanner(url: string, alt: string): boolean {
  const parsed = safeParseUrl(url);
  const assetPath = parsed ? getInspectableAssetPath(parsed) : url;
  const combined = `${assetPath} ${alt}`;
  if (HIGH_SIGNAL_DEMO_PATTERN.test(combined)) return false;
  return LOW_SIGNAL_BANNER_PATTERN.test(combined);
}

export function extractReadmeImages(
  readme: string,
  owner: string,
  repo: string,
  defaultBranch: string,
  maxImages = 5,
): string[] {
  if (!readme) return [];

  const sanitized = stripCodeBlocksAndHtmlComments(readme);
  const seen = new Set<string>();
  const preferred: string[] = [];
  const deferred: string[] = [];
  const collectLimit = Math.max(maxImages * 2, 10);

  interface ExtractedCandidate {
    index: number;
    rawUrl: string;
    alt: string;
    width?: number;
    height?: number;
  }

  const rawCandidates: ExtractedCandidate[] = [];

  // 1. Inline Markdown images: ![alt](url) (supports single-level parentheses in URLs)
  const mdImgRegex = /!\[([^\]]*)\]\(([^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = mdImgRegex.exec(sanitized)) !== null) {
    rawCandidates.push({ index: match.index, rawUrl: match[2], alt: match[1] });
  }

  // 2. Reference-style Markdown images: ![alt][ref] with [ref]: url
  const refDefs = new Map<string, string>();
  const refDefRegex = /^[ \t]{0,3}\[([^\]]+)\]:[ \t]*(\S+)(?:[ \t]+["'(][^\n]*)?$/gm;
  while ((match = refDefRegex.exec(sanitized)) !== null) {
    refDefs.set(match[1].trim().toLowerCase(), match[2].trim());
  }
  if (refDefs.size > 0) {
    const mdRefImgRegex = /!\[([^\]]*)\]\[([^\]]*)\]/g;
    while ((match = mdRefImgRegex.exec(sanitized)) !== null) {
      const refKey = (match[2] || match[1]).trim().toLowerCase();
      const targetUrl = refDefs.get(refKey);
      if (targetUrl) {
        rawCandidates.push({ index: match.index, rawUrl: targetUrl, alt: match[1] });
      }
    }
  }

  // 3. HTML <img> tags
  const htmlImgRegex = /<img\b[^>]*>/gi;
  while ((match = htmlImgRegex.exec(sanitized)) !== null) {
    const tag = match[0];
    const src = parseAttr(tag, 'src');
    if (!src) continue;
    const alt = parseAttr(tag, 'alt');
    const width = parseDimensionAttr(tag, 'width');
    const height = parseDimensionAttr(tag, 'height');
    rawCandidates.push({ index: match.index, rawUrl: src, alt, width, height });
  }

  // Preserve true document order so hero HTML <img> tags at the top of a README aren't starved
  rawCandidates.sort((a, b) => a.index - b.index);

  for (const cand of rawCandidates) {
    if (preferred.length + deferred.length >= collectLimit) break;
    // Skip dark-only duplicate if we're extracting default preview; keep neutral or light
    if (/#gh-dark-mode-only\b/i.test(cand.rawUrl)) continue;

    const resolved = resolveGitHubAssetUrl(cand.rawUrl, owner, repo, defaultBranch);
    if (!resolved) continue;

    const cleanUrl = resolved.replace(/#gh-(light|dark)-mode-only$/i, '');
    if (isFilteredMediaUrl(cleanUrl, cand.alt, cand.width, cand.height)) continue;

    const dedupKey = cleanUrl.split('?')[0].toLowerCase();
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    if (isLowSignalBanner(cleanUrl, cand.alt)) {
      deferred.push(cleanUrl);
    } else {
      preferred.push(cleanUrl);
    }
  }

  return [...preferred, ...deferred].slice(0, maxImages);
}

export function extractCustomSocialPreview(html: string): string | null {
  if (!html) return null;

  const metaRegex = /<meta\b[^>]*(?:property|name)\s*=\s*["'](?:og:image|twitter:image:src)["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRegex.exec(html)) !== null) {
    const rawContent = parseAttr(match[0], 'content').replace(/&amp;/g, '&');
    if (!rawContent) continue;
    const parsed = safeParseUrl(rawContent);
    if (!parsed || parsed.protocol !== 'https:') continue;
    const host = parsed.hostname.toLowerCase();
    // Explicitly reject auto-generated GitHub OpenGraph text cards
    if (host === 'opengraph.githubassets.com') {
      continue;
    }
    // Strictly accept only author-uploaded custom Social Previews on exact host
    if (host === 'repository-images.githubusercontent.com') {
      return parsed.toString();
    }
  }
  return null;
}

export function computeAspectHint(id: string, coverType: CoverType): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  const normalized = (hash % 100) / 100; // 0.00 .. 0.99
  if (coverType === 'poster') {
    return Number((0.86 + normalized * 0.24).toFixed(2)); // 0.86 ~ 1.10
  }
  if (coverType === 'social') {
    return 1.22; // Wide social preview clamped within [0.78, 1.25]
  }
  return Number((0.84 + normalized * 0.36).toFixed(2)); // 0.84 ~ 1.20
}

export async function fetchCustomSocialPreview(htmlUrl: string, timeoutMs = 5000): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(htmlUrl, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'GitWan-Pipeline/1.0 (+https://github.com/buguoshixc/gitwan)',
        Accept: 'text/html',
      },
    });
    if (!res.ok) return null;

    // Stream only up to </head> or 64KB instead of buffering entire 500KB repo HTML
    let html = '';
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let totalBytes = 0;
      const MAX_HEAD_BYTES = 65536;
      try {
        while (totalBytes < MAX_HEAD_BYTES) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            totalBytes += value.byteLength;
            html += decoder.decode(value, { stream: true });
            if (/<\/head>/i.test(html)) break;
          }
        }
        html += decoder.decode();
      } finally {
        reader.cancel().catch(() => {});
      }
    } else {
      html = (await res.text()).slice(0, 65536);
    }
    return extractCustomSocialPreview(html);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveCoverMedia(
  candidate: RawRepoCandidate,
  options: { skipSocialFetch?: boolean } = {},
): Promise<{ images: string[]; coverType: CoverType; aspectHint: number }> {
  // Tier 1: README demo screenshots / GIFs
  const readmeImages = extractReadmeImages(
    candidate.readmeRaw ?? '',
    candidate.owner,
    candidate.name,
    candidate.defaultBranch || 'main',
  );
  if (readmeImages.length > 0) {
    return {
      images: readmeImages,
      coverType: 'readme',
      aspectHint: computeAspectHint(candidate.id, 'readme'),
    };
  }

  // Tier 2: Author custom Social Preview (repository-images.githubusercontent.com ONLY)
  if (!options.skipSocialFetch && candidate.htmlUrl) {
    const socialUrl = await fetchCustomSocialPreview(candidate.htmlUrl);
    if (socialUrl) {
      return {
        images: [socialUrl],
        coverType: 'social',
        aspectHint: computeAspectHint(candidate.id, 'social'),
      };
    }
  }

  // Tier 3: Client dynamic geek poster fallback
  return {
    images: [],
    coverType: 'poster',
    aspectHint: computeAspectHint(candidate.id, 'poster'),
  };
}
