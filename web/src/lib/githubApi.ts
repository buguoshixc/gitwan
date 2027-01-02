import type {
  CustomChannelRule,
  GitHubRateLimit,
  GitHubUserProfile,
  ReleaseRadarItem,
  RepoItem,
} from '../types/gitwan';
import { detectChineseReadmePath, resolveAssetUrl } from './readmePreprocessor';

export interface ReadmeFetchBundle {
  originalMarkdown: string;
  chineseMarkdown?: string;
  chineseFilePath?: string;
}

export class GitHubApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
  }
}

type RateLimitListener = (limit: GitHubRateLimit) => void;

let rateLimitListener: RateLimitListener | null = null;

const VALID_GITHUB_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
const DEFAULT_API_TIMEOUT_MS = 12_000;
const RAW_README_TIMEOUT_MS = 4_500;

export function setGitHubRateLimitListener(listener: RateLimitListener | null): void {
  rateLimitListener = listener;
}

function captureRateLimit(headers: Headers): void {
  const resource = (headers.get('x-ratelimit-resource') ?? '').toLowerCase();
  // Only report primary API buckets (core / graphql) so Search's 30/min bucket never overwrites 5000/hr quota
  if (resource && resource !== 'core' && resource !== 'graphql') return;

  const limitRaw = headers.get('x-ratelimit-limit');
  const remainingRaw = headers.get('x-ratelimit-remaining');
  const resetRaw = headers.get('x-ratelimit-reset');
  if (limitRaw === null || remainingRaw === null) return;

  const limit = Number(limitRaw);
  const remaining = Number(remainingRaw);
  const reset = resetRaw !== null ? Number(resetRaw) : NaN;
  if (Number.isFinite(limit) && Number.isFinite(remaining) && limit > 0) {
    rateLimitListener?.({
      limit,
      remaining,
      resetAt: Number.isFinite(reset) && reset > 0 ? reset * 1000 : undefined,
    });
  }
}

function buildAuthHeaders(token?: string, accept = 'application/vnd.github+json'): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const clean = (token ?? '').trim();
  if (clean) {
    headers.Authorization = `Bearer ${clean}`;
  }
  return headers;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_API_TIMEOUT_MS,
): Promise<Response> {
  const externalSignal = init.signal ?? undefined;
  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      throw new Error('GitHub 请求超时，请检查网络连接');
    }
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

function parseValidRepoId(repoId: string): { owner: string; name: string } | null {
  const trimmed = repoId.trim();
  const parts = trimmed.split('/');
  if (parts.length !== 2) return null;
  const [owner, name] = parts;
  if (!VALID_GITHUB_SEGMENT_RE.test(owner) || !VALID_GITHUB_SEGMENT_RE.test(name)) {
    return null;
  }
  if (owner === '.' || owner === '..' || name === '.' || name === '..') {
    return null;
  }
  return { owner, name };
}

function encodeBranchPath(branch: string): string {
  return branch
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function isSameRepoRawUrl(url: string, owner: string, repo: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.hostname.toLowerCase() !== 'raw.githubusercontent.com') return false;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length < 4) return false;
    return (
      segments[0].toLowerCase() === owner.toLowerCase() &&
      segments[1].toLowerCase() === repo.toLowerCase()
    );
  } catch {
    return false;
  }
}

interface RawGitHubRepo {
  full_name?: string;
  name?: string;
  owner?: { login?: string; avatar_url?: string; type?: string };
  default_branch?: string;
  stargazers_count?: number;
  forks_count?: number;
  open_issues_count?: number;
  language?: string | null;
  license?: { spdx_id?: string; name?: string } | null;
  topics?: string[];
  description?: string | null;
  homepage?: string | null;
  html_url?: string;
  created_at?: string;
  updated_at?: string;
  pushed_at?: string;
}

export function mapGitHubApiRepo(raw: RawGitHubRepo, isRealtimeSearch = true): RepoItem {
  const owner = raw.owner?.login ?? 'unknown';
  const name = raw.name ?? 'repo';
  const id = raw.full_name ?? `${owner}/${name}`;
  const desc = (raw.description ?? '').trim();
  const license =
    raw.license?.spdx_id && raw.license.spdx_id !== 'NOASSERTION'
      ? raw.license.spdx_id
      : raw.license?.name ?? null;

  return {
    id,
    name,
    owner,
    avatarUrl: raw.owner?.avatar_url ?? '',
    defaultBranch: raw.default_branch ?? 'main',
    stars: raw.stargazers_count ?? 0,
    starsDelta24h: 0,
    forks: raw.forks_count ?? 0,
    language: raw.language ?? null,
    license,
    topics: Array.isArray(raw.topics) ? raw.topics : [],
    category: 'search',
    zhTitle: desc || id,
    painPoint: desc,
    highlights: [],
    desc,
    images: [],
    coverType: 'poster',
    aspectHint: 1.16,
    htmlUrl: raw.html_url ?? `https://github.com/${id}`,
    homepage:
      typeof raw.homepage === 'string' && raw.homepage.trim() ? raw.homepage.trim() : undefined,
    openIssues:
      typeof raw.open_issues_count === 'number' && Number.isFinite(raw.open_issues_count)
        ? raw.open_issues_count
        : undefined,
    ownerType:
      typeof raw.owner?.type === 'string'
        ? raw.owner.type.toLowerCase() === 'organization'
          ? 'Organization'
          : 'User'
        : undefined,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
    pushedAt: raw.pushed_at,
    aiEnriched: false,
    isRealtimeSearch,
  };
}

const RESERVED_GITHUB_ROUTES = new Set([
  'orgs',
  'settings',
  'marketplace',
  'explore',
  'topics',
  'trending',
  'login',
  'search',
  'notifications',
  'sponsors',
  'features',
  'pricing',
]);

/**
 * Parses a pasted GitHub repo URL or raw "owner/repo" shorthand into a canonical repo id.
 */
export function parseGitHubRepoInput(raw: string): string | null {
  let cleaned = (raw ?? '').trim();
  if (!cleaned) return null;
  if (/^github\.com\//i.test(cleaned)) {
    cleaned = `https://${cleaned}`;
  }
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      const host = parsed.hostname.toLowerCase();
      if (host !== 'github.com' && host !== 'www.github.com') return null;
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (segments.length < 2) return null;
      cleaned = `${segments[0]}/${segments[1].replace(/\.git$/i, '')}`;
    } catch {
      return null;
    }
  } else {
    if (/\s/.test(cleaned)) return null;
    cleaned = cleaned.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  }
  const parsed = parseValidRepoId(cleaned);
  if (!parsed) return null;
  if (RESERVED_GITHUB_ROUTES.has(parsed.owner.toLowerCase())) return null;
  return `${parsed.owner}/${parsed.name}`;
}

export function buildCustomChannelQuery(rule: CustomChannelRule): string {
  const baseQuery = rule.query.trim();
  const parts: string[] = [];
  if (baseQuery) parts.push(baseQuery);

  const lang = rule.lang?.trim();
  if (lang && !/\blanguage:/i.test(baseQuery)) {
    const formattedLang = /\s/.test(lang) ? `"${lang.replace(/"/g, '')}"` : lang;
    parts.push(`language:${formattedLang}`);
  }

  const minStars = Number.isFinite(rule.minStars) ? Math.max(0, Math.round(rule.minStars)) : 0;
  if (minStars > 0 && !/\bstars:/i.test(baseQuery)) {
    parts.push(`stars:>=${minStars}`);
  }

  const days = Number.isFinite(rule.days) ? Math.min(3650, Math.max(0, Math.round(rule.days))) : 0;
  if (days > 0 && !/\bpushed:/i.test(baseQuery)) {
    const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
    parts.push(`pushed:>=${since}`);
  }
  return parts.join(' ').trim() || 'stars:>100';
}

export async function fetchCurrentUser(
  token: string,
  signal?: AbortSignal,
): Promise<{ user: GitHubUserProfile; scopes: string[] }> {
  const res = await fetchWithTimeout('https://api.github.com/user', {
    headers: buildAuthHeaders(token),
    signal,
  });
  captureRateLimit(res.headers);
  if (!res.ok) {
    throw new GitHubApiError(`GitHub 鉴权失败 (HTTP ${res.status})，请检查 PAT 是否有效`, res.status);
  }
  const d = await res.json();
  const scopes = (res.headers.get('x-oauth-scopes') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    user: {
      login: d.login,
      name: d.name ?? null,
      avatarUrl: d.avatar_url ?? '',
      bio: d.bio ?? null,
      publicRepos: d.public_repos ?? 0,
      followers: d.followers ?? 0,
      following: d.following ?? 0,
      htmlUrl: d.html_url ?? `https://github.com/${d.login}`,
    },
    scopes,
  };
}

export async function searchRepositories(
  query: string,
  options: {
    token?: string;
    sort?: 'stars' | 'updated' | 'best-match';
    perPage?: number;
    page?: number;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {},
): Promise<RepoItem[]> {
  const params = new URLSearchParams({
    q: query,
    per_page: String(options.perPage ?? 24),
    page: String(options.page ?? 1),
  });
  if (options.sort && options.sort !== 'best-match') {
    params.set('sort', options.sort);
    params.set('order', 'desc');
  }
  const res = await fetchWithTimeout(
    `https://api.github.com/search/repositories?${params.toString()}`,
    {
      headers: buildAuthHeaders(options.token),
      signal: options.signal,
    },
    options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS,
  );
  captureRateLimit(res.headers);
  if (!res.ok) {
    if (res.status === 401) {
      throw new GitHubApiError('GitHub Token 已失效，请重新登录或清除 PAT', 401);
    }
    if (res.status === 403 || res.status === 429) {
      const hasToken = Boolean(options.token?.trim());
      throw new GitHubApiError(
        hasToken
          ? 'GitHub 搜索触发速率限制（每分钟限 30 次），请稍候片刻重试'
          : 'GitHub 搜索配额受限（未登录每分钟限 10 次），可在「我的」配置 PAT 提升配额',
        res.status,
      );
    }
    if (res.status === 422) {
      throw new GitHubApiError('检索语法无效或已达 GitHub 1,000 条结果上限', 422);
    }
    throw new GitHubApiError(`GitHub 搜索失败 (HTTP ${res.status})`, res.status);
  }
  const data = await res.json();
  return ((data.items as RawGitHubRepo[]) ?? []).map((item) => mapGitHubApiRepo(item, true));
}

export async function fetchRepoDetail(
  repoId: string,
  token?: string,
  signal?: AbortSignal,
): Promise<RepoItem> {
  const parsed = parseValidRepoId(repoId);
  if (!parsed) throw new GitHubApiError(`无效的仓库标识: ${repoId}`, 400);
  const res = await fetchWithTimeout(
    `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.name)}`,
    { headers: buildAuthHeaders(token), signal },
  );
  captureRateLimit(res.headers);
  if (!res.ok) throw new GitHubApiError(`获取仓库信息失败 (HTTP ${res.status})`, res.status);
  return mapGitHubApiRepo((await res.json()) as RawGitHubRepo, false);
}

export async function fetchOwnerRepos(
  login: string,
  token?: string,
  perPage = 16,
  signal?: AbortSignal,
): Promise<RepoItem[]> {
  const res = await fetchWithTimeout(
    `https://api.github.com/users/${encodeURIComponent(login)}/repos?sort=updated&per_page=${perPage}`,
    { headers: buildAuthHeaders(token), signal },
  );
  captureRateLimit(res.headers);
  if (!res.ok) throw new GitHubApiError(`加载 @${login} 仓库失败 (HTTP ${res.status})`, res.status);
  const items = (await res.json()) as RawGitHubRepo[];
  return items.map((r) => mapGitHubApiRepo(r, false));
}

export async function fetchMyStarredRepos(
  token: string,
  perPage = 60,
  signal?: AbortSignal,
  maxPages = 1,
): Promise<RepoItem[]> {
  const safePerPage = Math.min(100, Math.max(1, perPage));
  const safePages = Math.min(5, Math.max(1, maxPages));
  const collected: RepoItem[] = [];
  const seen = new Set<string>();

  for (let page = 1; page <= safePages; page++) {
    const res = await fetchWithTimeout(
      `https://api.github.com/user/starred?sort=created&direction=desc&per_page=${safePerPage}&page=${page}`,
      { headers: buildAuthHeaders(token), signal },
    );
    captureRateLimit(res.headers);
    if (!res.ok) {
      if (page === 1) {
        throw new GitHubApiError(`同步 Star 列表失败 (HTTP ${res.status})`, res.status);
      }
      break;
    }
    const items = (await res.json()) as RawGitHubRepo[];
    for (const raw of items) {
      const mapped = mapGitHubApiRepo(raw, false);
      const key = mapped.id.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      collected.push(mapped);
    }
    if (items.length < safePerPage) break;
  }
  return collected;
}

export async function setGitHubStar(
  repoId: string,
  star: boolean,
  token: string,
  signal?: AbortSignal,
): Promise<void> {
  const parsed = parseValidRepoId(repoId);
  if (!parsed) throw new GitHubApiError(`无效的仓库标识: ${repoId}`, 400);
  const res = await fetchWithTimeout(
    `https://api.github.com/user/starred/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.name)}`,
    {
      method: star ? 'PUT' : 'DELETE',
      headers: buildAuthHeaders(token),
      signal,
    },
  );
  captureRateLimit(res.headers);
  if (!res.ok && res.status !== 204) {
    throw new GitHubApiError(`GitHub Star 同步失败 (HTTP ${res.status})`, res.status);
  }
}

export async function fetchMyFollowingLogins(
  token: string,
  perPage = 100,
  signal?: AbortSignal,
): Promise<string[]> {
  const res = await fetchWithTimeout(
    `https://api.github.com/user/following?per_page=${perPage}`,
    { headers: buildAuthHeaders(token), signal },
  );
  captureRateLimit(res.headers);
  if (!res.ok) {
    throw new GitHubApiError(`同步关注列表失败 (HTTP ${res.status})`, res.status);
  }
  const items = (await res.json()) as Array<{ login?: string }>;
  return items.map((i) => (i.login ?? '').toLowerCase()).filter(Boolean);
}

export async function setGitHubFollow(
  login: string,
  follow: boolean,
  token: string,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetchWithTimeout(
    `https://api.github.com/user/following/${encodeURIComponent(login)}`,
    {
      method: follow ? 'PUT' : 'DELETE',
      headers: buildAuthHeaders(token),
      signal,
    },
  );
  captureRateLimit(res.headers);
  if (!res.ok && res.status !== 204) {
    throw new GitHubApiError(`GitHub Follow 同步失败 (HTTP ${res.status})`, res.status);
  }
}

function isMarkdownText(txt: string, minLen = 1): boolean {
  const trimmed = txt.trim();
  if (trimmed.length < minLen) return false;
  const head = trimmed.slice(0, 32).toLowerCase();
  return !head.startsWith('<!doctype') && !head.startsWith('<html');
}

export async function fetchReadmeWithChineseProbe(params: {
  owner: string;
  repo: string;
  defaultBranch: string;
  token?: string;
  signal?: AbortSignal;
  forceRefresh?: boolean;
}, options?: {
  forceRefresh?: boolean;
}): Promise<ReadmeFetchBundle> {
  const { owner, repo, defaultBranch, token, signal } = params;
  const forceRefresh = Boolean(options?.forceRefresh ?? params.forceRefresh);
  const fetchCache: RequestCache | undefined = forceRefresh ? 'no-cache' : undefined;
  const parsed = parseValidRepoId(`${owner}/${repo}`);
  if (!parsed) {
    throw new GitHubApiError(`无效的仓库路径: ${owner}/${repo}`, 400);
  }

  const safeOwner = encodeURIComponent(parsed.owner);
  const safeRepo = encodeURIComponent(parsed.name);
  const safeBranch = encodeBranchPath(defaultBranch || 'main');
  let original = '';

  // Try raw README.md / readme.md in parallel with a short timeout to avoid multi-minute hangs
  const rawCandidates = [
    `https://raw.githubusercontent.com/${safeOwner}/${safeRepo}/${safeBranch}/README.md`,
    `https://raw.githubusercontent.com/${safeOwner}/${safeRepo}/${safeBranch}/readme.md`,
  ];

  const rawResults = await Promise.allSettled(
    rawCandidates.map(async (url) => {
      const res = await fetchWithTimeout(
        url,
        fetchCache ? { signal, cache: fetchCache } : { signal },
        RAW_README_TIMEOUT_MS,
      );
      if (!res.ok) return null;
      const txt = await res.text();
      return isMarkdownText(txt, 1) ? txt : null;
    }),
  );

  for (const r of rawResults) {
    if (r.status === 'fulfilled' && r.value) {
      original = r.value;
      break;
    }
  }

  // Fallback to GitHub Contents API with raw media type (supports private repos & files > 1 MB)
  if (!original) {
    const rawApiRes = await fetchWithTimeout(
      `https://api.github.com/repos/${safeOwner}/${safeRepo}/readme`,
      {
        headers: buildAuthHeaders(token, 'application/vnd.github.raw+json'),
        signal,
        ...(fetchCache ? { cache: fetchCache } : {}),
      },
      DEFAULT_API_TIMEOUT_MS,
    );
    captureRateLimit(rawApiRes.headers);
    if (rawApiRes.ok) {
      const txt = await rawApiRes.text();
      if (isMarkdownText(txt, 1)) {
        original = txt;
      }
    } else if (rawApiRes.status === 401) {
      throw new GitHubApiError('GitHub Token 已失效，请重新登录或清除 PAT', 401);
    }
  }

  if (!original) {
    throw new Error(`无法加载 ${parsed.owner}/${parsed.name} 的 README 文档`);
  }

  // Detect same-repo Chinese README link & probe candidates in parallel with short timeout
  const detectedLink = detectChineseReadmePath(original, { owner: parsed.owner, repo: parsed.name });
  const probeCandidate = async (
    candidate: string,
  ): Promise<{ candidate: string; markdown: string } | null> => {
    const url = resolveAssetUrl(candidate, {
      owner: parsed.owner,
      repo: parsed.name,
      defaultBranch: defaultBranch || 'main',
    });
    // Enforce strict same-repo raw.githubusercontent.com boundary (prevents SSRF / spoofed docs)
    if (!url || !isSameRepoRawUrl(url, parsed.owner, parsed.name)) {
      return null;
    }
    try {
      const res = await fetchWithTimeout(
        url,
        fetchCache ? { signal, cache: fetchCache } : { signal },
        RAW_README_TIMEOUT_MS,
      );
      if (!res.ok) return null;
      const txt = await res.text();
      if (isMarkdownText(txt, 60)) {
        return { candidate, markdown: txt };
      }
      return null;
    } catch {
      return null;
    }
  };

  // Fast path: probe the detected Chinese README link FIRST and return immediately on success
  if (detectedLink) {
    const detectedResult = await probeCandidate(detectedLink);
    if (detectedResult) {
      return {
        originalMarkdown: original,
        chineseMarkdown: detectedResult.markdown,
        chineseFilePath: detectedResult.candidate,
      };
    }
  }

  const zhCandidates = Array.from(
    new Set(
      [
        'README_zh.md',
        'README_CN.md',
        'README.zh-CN.md',
        'README-zh.md',
        'README_zh-CN.md',
      ].filter((x): x is string => Boolean(x) && x !== detectedLink),
    ),
  );

  const probeTasks = zhCandidates.map((candidate) => probeCandidate(candidate));

  const probeSettled = await Promise.allSettled(probeTasks);
  let chineseMarkdown: string | undefined;
  let chineseFilePath: string | undefined;

  for (const s of probeSettled) {
    if (s.status === 'fulfilled' && s.value) {
      chineseMarkdown = s.value.markdown;
      chineseFilePath = s.value.candidate;
      break;
    }
  }

  return { originalMarkdown: original, chineseMarkdown, chineseFilePath };
}

function buildBatchReleasesGraphQLQuery(
  repoIds: string[],
  includePrerelease: boolean,
): { query: string; count: number } {
  const lines = ['query GitWanReleaseRadar {'];
  let count = 0;
  repoIds.forEach((repoId, i) => {
    const parsed = parseValidRepoId(repoId);
    if (!parsed) return;
    count++;
    // Query latestRelease directly when excluding prereleases so nightly-heavy repos never vanish
    const releaseSelection = includePrerelease
      ? `releases(first: 5, orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes {
        tagName
        name
        description
        publishedAt
        url
        isPrerelease
        isDraft
      }
    }`
      : `latestRelease {
      tagName
      name
      description
      publishedAt
      url
      isPrerelease
      isDraft
    }
    releases(first: 5, orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes {
        tagName
        name
        description
        publishedAt
        url
        isPrerelease
        isDraft
      }
    }`;
    lines.push(`
  r${i}: repository(owner: ${JSON.stringify(parsed.owner)}, name: ${JSON.stringify(parsed.name)}) {
    nameWithOwner
    ${releaseSelection}
  }`);
  });
  lines.push('}');
  return { query: lines.join('\n'), count };
}

export async function fetchBatchReleases(
  repoIds: string[],
  options: { token?: string; includePrerelease?: boolean; batchSize?: number; signal?: AbortSignal } = {},
): Promise<ReleaseRadarItem[]> {
  const { token, includePrerelease = false, batchSize = 45, signal } = options;
  const validRepoIds = repoIds.filter((id) => Boolean(parseValidRepoId(id)));
  if (validRepoIds.length === 0) return [];

  if (token && token.trim().length > 0) {
    const results: ReleaseRadarItem[] = [];
    let succeededChunks = 0;
    let lastError: Error | null = null;

    for (let i = 0; i < validRepoIds.length; i += batchSize) {
      const chunk = validRepoIds.slice(i, i + batchSize);
      const { query, count } = buildBatchReleasesGraphQLQuery(chunk, includePrerelease);
      if (count === 0) continue;

      try {
        const res = await fetchWithTimeout('https://api.github.com/graphql', {
          method: 'POST',
          headers: {
            ...buildAuthHeaders(token),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ query }),
          signal,
        });
        captureRateLimit(res.headers);
        if (!res.ok) {
          lastError = new GitHubApiError(
            res.status === 401
              ? 'GitHub Token 已失效，请重新登录'
              : res.status === 403 || res.status === 429
                ? 'GitHub GraphQL 触发速率限制，请稍后再试'
                : `GitHub GraphQL 查询失败 (HTTP ${res.status})`,
            res.status,
          );
          if (res.status === 401) throw lastError;
          continue;
        }
        const json = (await res.json()) as {
          data?: Record<
            string,
            {
              nameWithOwner?: string;
              latestRelease?: {
                tagName?: string;
                name?: string;
                description?: string;
                publishedAt?: string;
                url?: string;
                isPrerelease?: boolean;
                isDraft?: boolean;
              } | null;
              releases?: {
                nodes?: Array<{
                  tagName?: string;
                  name?: string;
                  description?: string;
                  publishedAt?: string;
                  url?: string;
                  isPrerelease?: boolean;
                  isDraft?: boolean;
                }>;
              };
            } | null
          > | null;
          errors?: Array<{ type?: string; message?: string }>;
        };

        const rawErrors = Array.isArray(json?.errors) ? json.errors : [];
        const dataEntries = json?.data ? Object.values(json.data).filter(Boolean) : [];
        if (dataEntries.length === 0 && rawErrors.length > 0) {
          const isRateLimit = rawErrors.some(
            (e) =>
              e?.type === 'RATE_LIMITED' ||
              (typeof e?.message === 'string' && /rate limit/i.test(e.message)),
          );
          lastError = new GitHubApiError(
            isRateLimit
              ? 'GitHub GraphQL 触发速率限制，请稍后再试'
              : rawErrors[0]?.message || 'GitHub GraphQL 返回错误',
            isRateLimit ? 403 : 502,
          );
          continue;
        }

        succeededChunks++;
        for (const repoObj of dataEntries) {
          if (!repoObj?.nameWithOwner) continue;
          const latest = !includePrerelease ? repoObj.latestRelease : null;
          if (latest && !latest.isDraft && !latest.isPrerelease && latest.tagName) {
            results.push({
              repoId: repoObj.nameWithOwner,
              tagName: latest.tagName,
              releaseName: latest.name || latest.tagName,
              body: latest.description ?? '',
              publishedAt: latest.publishedAt ?? '',
              htmlUrl: latest.url ?? `https://github.com/${repoObj.nameWithOwner}/releases`,
              isPrerelease: Boolean(latest.isPrerelease),
              isDraft: Boolean(latest.isDraft),
            });
            continue;
          }

          const nodes = repoObj.releases?.nodes ?? [];
          for (const node of nodes) {
            if (node.isDraft) continue;
            if (!includePrerelease && node.isPrerelease) continue;
            results.push({
              repoId: repoObj.nameWithOwner,
              tagName: node.tagName ?? '',
              releaseName: node.name || node.tagName || '',
              body: node.description ?? '',
              publishedAt: node.publishedAt ?? '',
              htmlUrl: node.url ?? `https://github.com/${repoObj.nameWithOwner}/releases`,
              isPrerelease: Boolean(node.isPrerelease),
              isDraft: Boolean(node.isDraft),
            });
            break;
          }
        }
      } catch (err) {
        if (err instanceof GitHubApiError && err.status === 401) throw err;
        lastError = err instanceof Error ? err : new Error('GraphQL 请求失败');
      }
    }

    if (succeededChunks === 0 && lastError) {
      throw lastError;
    }

    results.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
    return results;
  }

  // Guest fallback via REST (top 8 repos to protect unauthenticated 60/hr rate limit)
  type RestProbeResult =
    | { kind: 'ok'; item: ReleaseRadarItem | null }
    | { kind: 'error'; error: Error };

  const settled = await Promise.all(
    validRepoIds.slice(0, 8).map(async (repoId): Promise<RestProbeResult> => {
      const parsed = parseValidRepoId(repoId);
      if (!parsed) return { kind: 'ok', item: null };
      const endpoint = includePrerelease
        ? `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.name)}/releases?per_page=5`
        : `https://api.github.com/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.name)}/releases/latest`;
      try {
        const res = await fetchWithTimeout(endpoint, {
          headers: buildAuthHeaders(),
          signal,
        });
        captureRateLimit(res.headers);
        if (res.status === 404) {
          return { kind: 'ok', item: null };
        }
        if (!res.ok) {
          return {
            kind: 'error',
            error: new GitHubApiError(
              res.status === 403 || res.status === 429
                ? 'GitHub 游客 API 配额受限（60 次/小时），配置 PAT 可启用 5,000 次/小时 GraphQL 批量雷达'
                : `加载 Release 失败 (HTTP ${res.status})`,
              res.status,
            ),
          };
        }
        const raw = await res.json();
        const candidates = Array.isArray(raw) ? raw : [raw];
        for (const d of candidates) {
          if (!d || typeof d !== 'object') continue;
          if (d.draft || (!includePrerelease && d.prerelease)) continue;
          return {
            kind: 'ok',
            item: {
              repoId,
              tagName: String(d.tag_name ?? ''),
              releaseName: String(d.name || d.tag_name || ''),
              body: String(d.body ?? ''),
              publishedAt: String(d.published_at ?? ''),
              htmlUrl: String(d.html_url ?? `https://github.com/${repoId}/releases`),
              isPrerelease: Boolean(d.prerelease),
              isDraft: Boolean(d.draft),
            },
          };
        }
        return { kind: 'ok', item: null };
      } catch (err) {
        return {
          kind: 'error',
          error: err instanceof Error ? err : new Error('加载 Release 失败'),
        };
      }
    }),
  );

  const out: ReleaseRadarItem[] = [];
  let okCount = 0;
  let firstError: Error | null = null;
  for (const s of settled) {
    if (s.kind === 'ok') {
      okCount++;
      if (s.item) out.push(s.item);
    } else if (!firstError) {
      firstError = s.error;
    }
  }
  if (okCount === 0 && firstError) {
    throw firstError;
  }
  out.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  return out;
}
