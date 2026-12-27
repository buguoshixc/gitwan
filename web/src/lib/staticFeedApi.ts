import type { ChannelData, DailyBriefing, FeedManifest, FeedWeekData, RepoItem } from '../types/gitwan';
import { DEFAULT_JSDELIVR_DATA_URL, DEFAULT_PAGES_DATA_URL } from './constants';

export interface SourceProbeResult {
  label: string;
  baseUrl: string;
  ok: boolean;
  latencyMs: number;
  latestDaily?: string;
  error?: string;
}

const memoryCache = new Map<string, { data: unknown; ts: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

export function buildCandidateBaseUrls(customBaseUrl?: string): Array<{ label: string; baseUrl: string }> {
  const list: Array<{ label: string; baseUrl: string }> = [];
  const custom = (customBaseUrl ?? '').trim();
  if (custom) {
    list.push({ label: '自定义数据源', baseUrl: trimSlash(custom) });
  }
  // When deployed on GitHub Pages alongside data JSONs, same-origin './' is zero-CORS and fastest.
  if (typeof window !== 'undefined' && window.location.protocol.startsWith('http')) {
    const pathname = window.location.pathname.endsWith('/')
      ? window.location.pathname
      : window.location.pathname.replace(/\/[^/]*$/, '/');
    const sameOriginBase = trimSlash(`${window.location.origin}${pathname}`);
    if (!sameOriginBase.includes('localhost') && !sameOriginBase.includes('127.0.0.1')) {
      list.push({ label: '同源 Pages 数据', baseUrl: sameOriginBase });
    }
  }
  list.push({ label: 'GitHub Pages 官方源', baseUrl: DEFAULT_PAGES_DATA_URL });
  list.push({ label: 'jsDelivr CDN 镜像', baseUrl: DEFAULT_JSDELIVR_DATA_URL });

  const deduped: Array<{ label: string; baseUrl: string }> = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (seen.has(item.baseUrl)) continue;
    seen.add(item.baseUrl);
    deduped.push(item);
  }
  return deduped;
}

async function fetchJsonWithFallback<T>(
  relPath: string,
  customBaseUrl?: string,
  forceRefresh = false,
): Promise<T> {
  const cacheKey = `${customBaseUrl ?? ''}::${relPath}`;
  if (!forceRefresh) {
    const cached = memoryCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.data as T;
    }
  }

  const candidates = buildCandidateBaseUrls(customBaseUrl);
  let lastError: unknown;

  for (const { baseUrl } of candidates) {
    const url = `${baseUrl}/${relPath.replace(/^\/+/, '')}`;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        cache: forceRefresh ? 'no-cache' : 'default',
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} (${url})`);
      }
      const text = await res.text();
      if (text.trimStart().startsWith('<!doctype') || text.trimStart().startsWith('<html')) {
        throw new Error(`Received HTML instead of JSON from ${url}`);
      }
      const data = JSON.parse(text) as T;
      memoryCache.set(cacheKey, { data, ts: Date.now() });
      return data;
    } catch (err) {
      lastError = err;
    } finally {
      window.clearTimeout(timer);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('所有静态数据源均不可用');
}

export function clearStaticFeedCache(): void {
  memoryCache.clear();
}

export async function fetchManifest(customBaseUrl?: string, forceRefresh = false): Promise<FeedManifest> {
  return fetchJsonWithFallback<FeedManifest>('manifest.json', customBaseUrl, forceRefresh);
}

export async function fetchDailyBriefing(
  date: string,
  customBaseUrl?: string,
  forceRefresh = false,
): Promise<DailyBriefing> {
  return fetchJsonWithFallback<DailyBriefing>(`daily/${date}.json`, customBaseUrl, forceRefresh);
}

export async function fetchChannelItems(
  stackId: string,
  customBaseUrl?: string,
  forceRefresh = false,
): Promise<RepoItem[]> {
  const doc = await fetchJsonWithFallback<ChannelData>(`channels/${stackId}.json`, customBaseUrl, forceRefresh);
  return doc.items ?? [];
}

export async function fetchRollingCuratedPool(
  customBaseUrl?: string,
  forceRefresh = false,
): Promise<RepoItem[]> {
  const manifest = await fetchManifest(customBaseUrl, forceRefresh);
  const weeks = (manifest.feedWeeks ?? []).slice(0, 8);
  const byId = new Map<string, RepoItem>();

  const settled = await Promise.allSettled(
    weeks.map((week) =>
      fetchJsonWithFallback<FeedWeekData>(`feed/weeks/${week}.json`, customBaseUrl, forceRefresh),
    ),
  );

  for (const res of settled) {
    if (res.status !== 'fulfilled') continue;
    for (const item of res.value.items ?? []) {
      const key = item.id.toLowerCase();
      if (!byId.has(key)) {
        byId.set(key, item);
      }
    }
  }

  if (byId.size === 0) {
    // Fallback to feed/latest.json
    const latest = await fetchJsonWithFallback<{ items: RepoItem[] }>(
      'feed/latest.json',
      customBaseUrl,
      forceRefresh,
    );
    for (const item of latest.items ?? []) {
      byId.set(item.id.toLowerCase(), item);
    }
  }

  return Array.from(byId.values());
}

export async function probeDataSources(customBaseUrl?: string): Promise<SourceProbeResult[]> {
  const candidates = buildCandidateBaseUrls(customBaseUrl);
  return Promise.all(
    candidates.map(async ({ label, baseUrl }) => {
      const started = performance.now();
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 7000);
      try {
        const res = await fetch(`${baseUrl}/manifest.json`, {
          signal: controller.signal,
          cache: 'no-cache',
        });
        const latencyMs = Math.round(performance.now() - started);
        if (!res.ok) {
          return { label, baseUrl, ok: false, latencyMs, error: `HTTP ${res.status}` };
        }
        const data = (await res.json()) as FeedManifest;
        return {
          label,
          baseUrl,
          ok: Boolean(data?.latestDaily),
          latencyMs,
          latestDaily: data?.latestDaily,
        };
      } catch (err) {
        return {
          label,
          baseUrl,
          ok: false,
          latencyMs: Math.round(performance.now() - started),
          error: err instanceof Error ? err.message : '请求失败',
        };
      } finally {
        window.clearTimeout(timer);
      }
    }),
  );
}
