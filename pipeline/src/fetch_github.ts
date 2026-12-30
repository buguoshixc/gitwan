import * as cheerio from 'cheerio';
import type { RawRepoCandidate, StackConfig, TrendingSource } from './types.js';

interface GitHubSearchRepo {
  full_name: string;
  name: string;
  owner: { login: string; avatar_url: string };
  default_branch?: string;
  stargazers_count: number;
  forks_count?: number;
  language: string | null;
  license?: { spdx_id?: string | null; name?: string | null } | null;
  topics?: string[];
  description: string | null;
  html_url: string;
  created_at?: string;
  updated_at?: string;
  pushed_at?: string;
  homepage?: string | null;
  fork?: boolean;
  archived?: boolean;
}

export interface TrendingScrapedItem {
  id: string;
  owner: string;
  name: string;
  desc: string;
  language: string | null;
  stars: number;
  starsDelta24h: number;
  source: 'trending_daily' | 'trending_weekly';
}

function parseNumberText(text: string): number {
  const cleaned = text.replace(/,/g, '').match(/\d+/)?.[0];
  return cleaned ? Number.parseInt(cleaned, 10) : 0;
}

const MAX_TRENDING_HTML_BYTES = 2 * 1024 * 1024; // 2MB DoS/stack-overflow safety cap

const SOURCE_PRIORITY: Record<TrendingSource, number> = {
  trending_daily: 5,
  new_7d: 4,
  trending_weekly: 3,
  rising_30d: 2,
  stack: 1,
};

export function sourcePriority(source: TrendingSource): number {
  return SOURCE_PRIORITY[source] ?? 0;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesKeyword(text: string, keyword: string): boolean {
  const kw = keyword.trim().toLowerCase();
  if (!kw) return false;
  if (/^[a-z0-9][a-z0-9 .+#-]*$/i.test(kw)) {
    const pattern = new RegExp(`(?<![a-z0-9])${escapeRegExp(kw)}(?![a-z0-9])`, 'i');
    return pattern.test(text);
  }
  return text.includes(kw);
}

export function mergeRepoCandidate(
  existing: RawRepoCandidate,
  incoming: RawRepoCandidate,
): RawRepoCandidate {
  const existingPrio = sourcePriority(existing.trendingSource);
  const incomingPrio = sourcePriority(incoming.trendingSource);
  const keepExistingSource = existingPrio >= incomingPrio;

  const topics = incoming.topics.length > 0 ? incoming.topics : existing.topics;
  const keepExistingCategory =
    existingPrio > incomingPrio &&
    existing.topics.length > 0 &&
    incoming.trendingSource === 'stack';

  return {
    ...existing,
    ...incoming,
    defaultBranch: incoming.defaultBranch || existing.defaultBranch || 'main',
    stars: Math.max(existing.stars, incoming.stars),
    starsDelta24h: Math.max(existing.starsDelta24h, incoming.starsDelta24h),
    forks: Math.max(existing.forks, incoming.forks),
    language: incoming.language ?? existing.language,
    license: incoming.license ?? existing.license,
    topics,
    category: keepExistingCategory ? existing.category : incoming.category,
    desc: incoming.desc || existing.desc,
    avatarUrl: incoming.avatarUrl || existing.avatarUrl,
    createdAt: incoming.createdAt ?? existing.createdAt,
    updatedAt: incoming.updatedAt ?? existing.updatedAt,
    pushedAt: incoming.pushedAt ?? existing.pushedAt,
    homepage: incoming.homepage ?? existing.homepage,
    trendingSource: keepExistingSource ? existing.trendingSource : incoming.trendingSource,
  };
}

export interface StackSearchJob {
  query: string;
  source: TrendingSource;
  hintStack?: string;
  perPage: number;
  minStars?: number;
}

const SPAM_TEXT_PATTERN =
  /\b(jailbreak|no[-_ ]?filter|nsfw|uncensored[-_ ]?nsfw|keygen|cracked|warez|pirated|free[-_ ]?nitro|crypto[-_ ]?drainer|wallet[-_ ]?stealer|airdrop[-_ ]?farm|bypass[-_ ]?paywall[-_ ]?crack|cheat[-_ ]?hack)\b/i;

export function isSuspiciousSpamRepo(
  repo: {
    name: string;
    desc?: string | null;
    topics?: string[];
    stars: number;
    forks: number;
    createdAt?: string;
  },
  referenceDateMs = Date.now(),
): boolean {
  const combined = `${repo.name} ${repo.desc ?? ''} ${(repo.topics ?? []).join(' ')}`;
  if (SPAM_TEXT_PATTERN.test(combined)) {
    return true;
  }
  // Reject young star-farmed repos with abnormally low fork ratio (< 2% forks on >= 300 stars within 30 days)
  if (repo.createdAt && repo.stars >= 300) {
    const createdMs = Date.parse(repo.createdAt);
    if (Number.isFinite(createdMs)) {
      const ageDays = Math.max(0, (referenceDateMs - createdMs) / 86400000);
      if (ageDays <= 30 && repo.forks / repo.stars < 0.02) {
        return true;
      }
    }
  }
  return false;
}

export function buildStackSearchJobs(
  stacks: StackConfig[],
  pushedSince: string,
  maxPerSearch: number,
  createdSince?: string,
): StackSearchJob[] {
  const jobs: StackSearchJob[] = [];
  for (const stack of stacks) {
    const queries =
      stack.queries.length > 0
        ? stack.queries
        : [`topic:${stack.id} stars:>${stack.minStars}`];
    const perPage = Math.min(queries.length > 1 ? 8 : 12, maxPerSearch);
    queries.forEach((q, idx) => {
      const trimmed = q.trim();
      if (!trimmed) return;
      // Avoid evergreen 200k-star dinosaur stagnation by bounding upper stars on stack discovery queries
      const bounded = trimmed.replace(/\bstars:>(\d+)\b/i, 'stars:$1..45000');
      const freshnessQualifier =
        idx === 1 && createdSince ? `created:>${createdSince}` : `pushed:>${pushedSince}`;
      jobs.push({
        query: `${bounded} ${freshnessQualifier}`,
        source: 'stack',
        hintStack: stack.id,
        perPage,
        minStars: stack.minStars,
      });
    });
  }
  return jobs;
}

export function parseTrendingHtml(
  html: string,
  source: 'trending_daily' | 'trending_weekly',
): TrendingScrapedItem[] {
  let safeHtml = html;
  if (safeHtml.length > MAX_TRENDING_HTML_BYTES) {
    console.warn(
      `[fetch_github] Trending HTML exceeded ${MAX_TRENDING_HTML_BYTES} bytes (${safeHtml.length}), truncating.`,
    );
    safeHtml = safeHtml.slice(0, MAX_TRENDING_HTML_BYTES);
  }
  const $ = cheerio.load(safeHtml);
  const items: TrendingScrapedItem[] = [];

  $('article.Box-row').each((_, el) => {
    const href = $(el).find('h2 a').attr('href')?.trim() ?? '';
    const parts = href.replace(/^\//, '').split('/').filter(Boolean);
    if (parts.length < 2) return;
    const owner = parts[0];
    const name = parts[1];
    const id = `${owner}/${name}`;

    const desc = $(el).find('p').first().text().replace(/\s+/g, ' ').trim();
    const language =
      $(el).find('[itemprop="programmingLanguage"]').first().text().trim() || null;

    const starLink = $(el).find(`a[href="/${owner}/${name}/stargazers"]`).first().text();
    const stars = parseNumberText(starLink);

    const deltaText = $(el).find('span.float-sm-right, span.d-inline-block.float-sm-right').text();
    let starsDelta24h = parseNumberText(deltaText);
    if (source === 'trending_weekly' && starsDelta24h > 0) {
      starsDelta24h = Math.max(1, Math.round(starsDelta24h / 7));
    }

    items.push({
      id,
      owner,
      name,
      desc,
      language,
      stars,
      starsDelta24h,
      source,
    });
  });

  return items;
}

export function classifyStack(
  repo: {
    name: string;
    desc: string;
    language: string | null;
    topics: string[];
  },
  stacks: StackConfig[],
  hintStackId?: string,
): string {
  if (stacks.length === 0) {
    return hintStackId ?? 'ai';
  }
  const lowerTopics = new Set(repo.topics.map((t) => t.toLowerCase()));
  const text = `${repo.name} ${repo.desc}`.toLowerCase();
  const lang = (repo.language ?? '').toLowerCase();

  const fallbackId =
    hintStackId && stacks.some((s) => s.id === hintStackId)
      ? hintStackId
      : stacks.find((s) => s.id === 'productivity')?.id ?? stacks[0].id;
  let bestId = fallbackId;
  let bestScore = 0;

  for (const stack of stacks) {
    let score = stack.id === hintStackId ? 2 : 0;

    for (const t of stack.topics) {
      if (lowerTopics.has(t.toLowerCase())) {
        score += 4;
      }
    }

    for (const kw of stack.keywords) {
      if (matchesKeyword(text, kw)) {
        score += 2;
      }
    }

    if (lang && stack.languages.some((l) => l.toLowerCase() === lang)) {
      score += 1.5;
    }

    if (score > bestScore) {
      bestScore = score;
      bestId = stack.id;
    }
  }

  return bestId;
}

function buildGitHubHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'GitWan-Pipeline/1.0 (+https://github.com/buguoshixc/gitwan)',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function parseRetryAfterMs(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(65000, Math.ceil(seconds * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    if (diff > 0) {
      return Math.min(65000, diff);
    }
  }
  return null;
}

async function fetchJsonWithRetry<T>(
  url: string,
  headers: Record<string, string>,
  retries = 2,
): Promise<T | null> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      if (res.status === 403 || res.status === 429) {
        const remaining = res.headers.get('x-ratelimit-remaining');
        const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
        if (remaining === '0') {
          const resetSec = Number(res.headers.get('x-ratelimit-reset'));
          const waitMs =
            Number.isFinite(resetSec) && resetSec > 0
              ? resetSec * 1000 - Date.now() + 500
              : null;
          if (waitMs !== null && waitMs > 0 && waitMs <= 65000 && attempt < retries) {
            console.warn(
              `[fetch_github] Rate limit exhausted for ${url}, waiting ${Math.ceil(waitMs / 1000)}s until reset.`,
            );
            await new Promise((r) => setTimeout(r, waitMs));
            continue;
          }
          console.warn(`[fetch_github] Rate limit reached for ${url} (HTTP ${res.status})`);
          return null;
        }
        if (attempt < retries) {
          const delay = retryAfterMs ?? 1500 * (attempt + 1);
          console.warn(
            `[fetch_github] Secondary rate limit HTTP ${res.status} for ${url}, retrying in ${delay}ms.`,
          );
          await new Promise((r) => setTimeout(r, delay));
          continue;
        }
        console.warn(`[fetch_github] Rate limit persisted (HTTP ${res.status}) for ${url}`);
        return null;
      }
      if (!res.ok) {
        if (attempt < retries && res.status >= 500) {
          console.warn(
            `[fetch_github] Server HTTP ${res.status} for ${url}, retrying (attempt ${attempt + 1}/${retries + 1}).`,
          );
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }
        console.warn(`[fetch_github] Request failed HTTP ${res.status} for ${url}`);
        return null;
      }
      return (await res.json()) as T;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[fetch_github] Network error for ${url} (attempt ${attempt + 1}/${retries + 1}): ${msg}`,
      );
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

function isoDateDaysAgo(days: number, referenceDate?: string): string {
  const baseMs =
    referenceDate && /^\d{4}-\d{2}-\d{2}$/.test(referenceDate)
      ? Date.parse(`${referenceDate}T00:00:00Z`)
      : Date.now();
  const d = new Date((Number.isFinite(baseMs) ? baseMs : Date.now()) - days * 86400 * 1000);
  return d.toISOString().slice(0, 10);
}

function estimateStarDelta24h(
  repo: GitHubSearchRepo,
  source: TrendingSource,
  explicitDelta: number,
  priorStarsById?: Map<string, number>,
  referenceDateMs = Date.now(),
): number {
  if (explicitDelta > 0) return explicitDelta;
  const priorStars = priorStarsById?.get(repo.full_name.toLowerCase());
  if (typeof priorStars === 'number' && repo.stargazers_count > priorStars) {
    return repo.stargazers_count - priorStars;
  }
  if ((source === 'new_7d' || source === 'rising_30d') && repo.created_at) {
    const createdMs = Date.parse(repo.created_at);
    if (Number.isFinite(createdMs)) {
      const ageDays = Math.max(1, Math.min(30, (referenceDateMs - createdMs) / 86400000));
      return Math.max(1, Math.round(repo.stargazers_count / ageDays));
    }
  }
  return 0;
}

function mapApiRepo(
  repo: GitHubSearchRepo,
  stacks: StackConfig[],
  trendingSource: TrendingSource,
  starsDelta24h = 0,
  hintStackId?: string,
): RawRepoCandidate {
  const topics = Array.isArray(repo.topics) ? repo.topics.slice(0, 8) : [];
  const desc = (repo.description ?? '').trim();
  const category = classifyStack(
    { name: repo.name, desc, language: repo.language, topics },
    stacks,
    hintStackId,
  );
  const license =
    repo.license?.spdx_id && repo.license.spdx_id !== 'NOASSERTION'
      ? repo.license.spdx_id
      : repo.license?.name ?? null;

  return {
    id: repo.full_name,
    name: repo.name,
    owner: repo.owner.login,
    avatarUrl: repo.owner.avatar_url,
    defaultBranch: repo.default_branch || 'main',
    stars: repo.stargazers_count,
    starsDelta24h,
    forks: repo.forks_count ?? 0,
    language: repo.language,
    license,
    topics,
    category,
    desc,
    htmlUrl: repo.html_url,
    createdAt: repo.created_at,
    updatedAt: repo.updated_at,
    pushedAt: repo.pushed_at,
    homepage: repo.homepage ?? undefined,
    trendingSource,
  };
}

async function fetchTrendingWithTolerance(
  since: 'daily' | 'weekly',
): Promise<TrendingScrapedItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(`https://github.com/trending?since=${since}`, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; GitWan-Pipeline/1.0)',
        Accept: 'text/html',
      },
    });
    if (!res.ok) {
      console.warn(`[fetch_github] Trending (${since}) HTTP ${res.status}, continuing gracefully.`);
      return [];
    }
    const html = await res.text();
    const parsed = parseTrendingHtml(
      html,
      since === 'daily' ? 'trending_daily' : 'trending_weekly',
    );
    console.log(`[fetch_github] Trending (${since}) scraped ${parsed.length} repos.`);
    return parsed;
  } catch (err) {
    console.warn(`[fetch_github] Trending (${since}) scrape failed gracefully:`, err);
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function fetchReadmeRaw(candidate: RawRepoCandidate, token?: string): Promise<string> {
  const branch = candidate.defaultBranch || 'main';
  const rawCandidates = [
    `https://raw.githubusercontent.com/${candidate.owner}/${candidate.name}/${branch}/README.md`,
    `https://raw.githubusercontent.com/${candidate.owner}/${candidate.name}/${branch}/readme.md`,
    `https://raw.githubusercontent.com/${candidate.owner}/${candidate.name}/${branch}/Readme.md`,
  ];

  for (const url of rawCandidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'GitWan-Pipeline/1.0' },
      });
      if (res.ok) {
        const text = await res.text();
        if (text.length > 20) return text.slice(0, 30000);
      }
    } catch {
      // try next
    } finally {
      clearTimeout(timer);
    }
  }

  // Fallback to GitHub API readme endpoint (handles non-standard names like README.rst)
  const apiData = await fetchJsonWithRetry<{ content?: string; encoding?: string }>(
    `https://api.github.com/repos/${candidate.owner}/${candidate.name}/readme`,
    buildGitHubHeaders(token),
    token ? 1 : 0,
  );
  if (apiData?.content && apiData.encoding === 'base64') {
    return Buffer.from(apiData.content.replace(/\n/g, ''), 'base64')
      .toString('utf8')
      .slice(0, 30000);
  }

  return '';
}

async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let idx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx++];
      await worker(current);
    }
  });
  await Promise.all(runners);
}

export interface FetchOptions {
  token?: string;
  maxPerSearch?: number;
  maxTrendingHydrate?: number;
  maxTotalCandidates?: number;
  skipTrending?: boolean;
  referenceDate?: string;
  priorStarsById?: Map<string, number>;
}

export async function fetchGitHubCandidates(
  stacks: StackConfig[],
  options: FetchOptions = {},
): Promise<RawRepoCandidate[]> {
  const token = options.token ?? process.env.GITHUB_TOKEN;
  const headers = buildGitHubHeaders(token);
  const maxPerSearch = options.maxPerSearch ?? 15;
  const maxTrendingHydrate = options.maxTrendingHydrate ?? 24;
  const maxTotalCandidates = options.maxTotalCandidates ?? 120;
  const referenceDate = options.referenceDate;
  const referenceDateMs =
    referenceDate && /^\d{4}-\d{2}-\d{2}$/.test(referenceDate)
      ? Date.parse(`${referenceDate}T23:59:59Z`)
      : Date.now();

  const byId = new Map<string, RawRepoCandidate>();

  const upsert = (candidate: RawRepoCandidate) => {
    const key = candidate.id.toLowerCase();
    const existing = byId.get(key);
    if (!existing) {
      byId.set(key, candidate);
      return;
    }
    byId.set(key, mergeRepoCandidate(existing, candidate));
  };

  // Source A: Fault-tolerant GitHub Trending HTML (daily + weekly, reserving slots for both)
  if (!options.skipTrending) {
    const [dailyTrending, weeklyTrending] = await Promise.all([
      fetchTrendingWithTolerance('daily'),
      fetchTrendingWithTolerance('weekly'),
    ]);

    const dailyQuota = Math.ceil(maxTrendingHydrate * 0.65);
    const weeklyQuota = Math.max(0, maxTrendingHydrate - dailyQuota);
    const mergedTrending = new Map<string, TrendingScrapedItem>();

    for (const item of dailyTrending.slice(0, dailyQuota)) {
      mergedTrending.set(item.id.toLowerCase(), item);
    }
    let weeklyAdded = 0;
    for (const item of weeklyTrending) {
      if (weeklyAdded >= weeklyQuota) break;
      const key = item.id.toLowerCase();
      if (!mergedTrending.has(key)) {
        mergedTrending.set(key, item);
        weeklyAdded++;
      }
    }
    // Fill any remaining hydration capacity from leftover daily then weekly items
    for (const item of [...dailyTrending, ...weeklyTrending]) {
      if (mergedTrending.size >= maxTrendingHydrate) break;
      const key = item.id.toLowerCase();
      if (!mergedTrending.has(key)) {
        mergedTrending.set(key, item);
      }
    }

    const trendingList = Array.from(mergedTrending.values()).slice(0, maxTrendingHydrate);
    await runPool(trendingList, 4, async (item) => {
      const hydrated = await fetchJsonWithRetry<GitHubSearchRepo>(
        `https://api.github.com/repos/${item.owner}/${item.name}`,
        headers,
        1,
      );
      if (hydrated) {
        if (hydrated.archived || hydrated.fork) return;
        if (
          isSuspiciousSpamRepo(
            {
              name: hydrated.name,
              desc: hydrated.description,
              topics: hydrated.topics,
              stars: hydrated.stargazers_count,
              forks: hydrated.forks_count ?? 0,
              createdAt: hydrated.created_at,
            },
            referenceDateMs,
          )
        ) {
          return;
        }
        upsert(mapApiRepo(hydrated, stacks, item.source, item.starsDelta24h));
      } else {
        if (isSuspiciousSpamRepo({ name: item.name, desc: item.desc, stars: item.stars, forks: 0 }, referenceDateMs)) {
          return;
        }
        upsert({
          id: item.id,
          name: item.name,
          owner: item.owner,
          avatarUrl: `https://github.com/${item.owner}.png?size=96`,
          defaultBranch: 'main',
          stars: item.stars,
          starsDelta24h: item.starsDelta24h,
          forks: 0,
          language: item.language,
          license: null,
          topics: [],
          category: classifyStack(
            { name: item.name, desc: item.desc, language: item.language, topics: [] },
            stacks,
          ),
          desc: item.desc,
          htmlUrl: `https://github.com/${item.owner}/${item.name}`,
          trendingSource: item.source,
        });
      }
    });
  }

  // Source B1: Official Search API — 7-day & 30-day high-velocity new repos
  const searchJobs: StackSearchJob[] = [
    {
      query: `created:>${isoDateDaysAgo(7, referenceDate)} stars:>30`,
      source: 'new_7d',
      perPage: maxPerSearch,
    },
    {
      query: `created:>${isoDateDaysAgo(30, referenceDate)} stars:>150`,
      source: 'rising_30d',
      perPage: maxPerSearch,
    },
  ];

  // Source B2: All configured queries across built-in tech stack channels (fresh + active windows)
  const pushedSince = isoDateDaysAgo(21, referenceDate);
  const createdSince = isoDateDaysAgo(180, referenceDate);
  searchJobs.push(...buildStackSearchJobs(stacks, pushedSince, maxPerSearch, createdSince));

  for (const job of searchJobs) {
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(
      job.query,
    )}&sort=stars&order=desc&per_page=${job.perPage}`;
    const data = await fetchJsonWithRetry<{ items?: GitHubSearchRepo[] }>(url, headers, 1);
    if (data?.items) {
      for (const repo of data.items) {
        if (repo.archived || repo.fork) continue;
        if (typeof job.minStars === 'number' && repo.stargazers_count < job.minStars) continue;
        if (!repo.description && repo.stargazers_count < 100) continue;
        if (
          isSuspiciousSpamRepo(
            {
              name: repo.name,
              desc: repo.description,
              topics: repo.topics,
              stars: repo.stargazers_count,
              forks: repo.forks_count ?? 0,
              createdAt: repo.created_at,
            },
            referenceDateMs,
          )
        ) {
          continue;
        }
        const delta = estimateStarDelta24h(
          repo,
          job.source,
          0,
          options.priorStarsById,
          referenceDateMs,
        );
        upsert(mapApiRepo(repo, stacks, job.source, delta, job.hintStack));
      }
    }
    // Respect GitHub Search API rate limits (10 req/min unauthenticated, 30 req/min authenticated)
    await new Promise((r) => setTimeout(r, token ? 300 : 6500));
  }

  const allSorted = Array.from(byId.values()).sort((a, b) => {
    const diff = sourcePriority(b.trendingSource) - sourcePriority(a.trendingSource);
    if (diff !== 0) return diff;
    const scoreA = Math.sqrt(Math.max(0, a.starsDelta24h)) * 20 + Math.log10(1 + a.stars) * 25;
    const scoreB = Math.sqrt(Math.max(0, b.starsDelta24h)) * 20 + Math.log10(1 + b.stars) * 25;
    return scoreB - scoreA;
  });

  // Guarantee balanced representation across all stacks with both minPerStack floor and maxPerStack cap
  const minPerStack = Math.max(4, Math.floor(maxTotalCandidates / Math.max(1, stacks.length * 2)));
  const maxPerStack = Math.max(minPerStack + 4, Math.ceil((maxTotalCandidates / Math.max(1, stacks.length)) * 1.75));
  const selectedIds = new Set<string>();
  const stackCounts = new Map<string, number>();
  const candidates: RawRepoCandidate[] = [];

  const pushCandidate = (cand: RawRepoCandidate): boolean => {
    const key = cand.id.toLowerCase();
    if (selectedIds.has(key)) return false;
    selectedIds.add(key);
    candidates.push(cand);
    stackCounts.set(cand.category, (stackCounts.get(cand.category) ?? 0) + 1);
    return true;
  };

  for (const stack of stacks) {
    let added = 0;
    for (const cand of allSorted) {
      if (added >= minPerStack || candidates.length >= maxTotalCandidates) break;
      if (cand.category === stack.id && pushCandidate(cand)) {
        added++;
      }
    }
  }

  // Second pass respects per-stack cap so one dominant stack cannot starve the feed
  for (const cand of allSorted) {
    if (candidates.length >= maxTotalCandidates) break;
    if ((stackCounts.get(cand.category) ?? 0) >= maxPerStack) continue;
    pushCandidate(cand);
  }

  // Final backfill if total is still below maxTotalCandidates
  for (const cand of allSorted) {
    if (candidates.length >= maxTotalCandidates) break;
    pushCandidate(cand);
  }

  console.log(`[fetch_github] Fetching READMEs for ${candidates.length} candidates...`);
  await runPool(candidates, 6, async (cand) => {
    cand.readmeRaw = await fetchReadmeRaw(cand, token);
  });

  return candidates;
}
