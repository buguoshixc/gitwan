import type { ChannelData, DailyBriefing, FeedManifest, FeedWeekData, RepoItem } from '../types/gitwan';
import { DEFAULT_JSDELIVR_DATA_URL, DEFAULT_PAGES_DATA_URL } from './constants';
import { isSafeHttpUrl } from './urlSafety';

export interface SourceProbeResult {
  label: string;
  baseUrl: string;
  ok: boolean;
  latencyMs: number;
  latestDaily?: string;
  error?: string;
}

const memoryCache = new Map<string, { data: unknown; ts: number }>();
const inFlightRequests = new Map<string, Promise<unknown>>();
const preferredBaseByCustom = new Map<string, string>();
const CACHE_TTL_MS = 5 * 60 * 1000;
const SNAPSHOT_INDEX_KEY = 'gitwan_web_v1_feed_snap_index';
const SNAPSHOT_PREFIX = 'gitwan_web_v1_feed_snap_::';
const MAX_PERSISTED_SNAPSHOTS = 14;

function isPersistableFeedPath(relPath: string): boolean {
  return (
    relPath === 'manifest.json' ||
    relPath === 'feed/pool.json' ||
    relPath === 'feed/latest.json' ||
    relPath.startsWith('daily/') ||
    relPath.startsWith('feed/weeks/')
  );
}

function isManifestCacheKey(cacheKey: string): boolean {
  return cacheKey.endsWith('manifest.json');
}

function saveOfflineSnapshot(cacheKey: string, relPath: string, data: unknown): void {
  if (!isPersistableFeedPath(relPath) || typeof localStorage === 'undefined') return;
  try {
    const serialized = JSON.stringify({ data, savedAt: Date.now() });
    if (serialized.length > 180_000) return;
    localStorage.setItem(SNAPSHOT_PREFIX + cacheKey, serialized);
    const rawIdx = localStorage.getItem(SNAPSHOT_INDEX_KEY);
    const parsedIdx = rawIdx ? (JSON.parse(rawIdx) as unknown) : [];
    const list = Array.isArray(parsedIdx)
      ? parsedIdx.filter((k): k is string => typeof k === 'string' && k !== cacheKey)
      : [];
    list.push(cacheKey);
    while (list.length > MAX_PERSISTED_SNAPSHOTS) {
      // Never evict manifest.json snapshots: without them offline boot cannot resolve any route
      const evictIdx = list.findIndex((k) => !isManifestCacheKey(k));
      if (evictIdx === -1) break;
      const [evicted] = list.splice(evictIdx, 1);
      if (evicted) localStorage.removeItem(SNAPSHOT_PREFIX + evicted);
    }
    localStorage.setItem(SNAPSHOT_INDEX_KEY, JSON.stringify(list));
  } catch {
    // Best-effort offline cache; never break primary flow on quota limits
  }
}

function loadOfflineSnapshot<T>(cacheKey: string): T | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(SNAPSHOT_PREFIX + cacheKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { data?: unknown };
    return parsed && parsed.data !== undefined ? (parsed.data as T) : null;
  } catch {
    return null;
  }
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function normalizeCustomKey(customBaseUrl?: string): string {
  return trimSlash((customBaseUrl ?? '').trim());
}

export function buildCandidateBaseUrls(customBaseUrl?: string): Array<{ label: string; baseUrl: string }> {
  const list: Array<{ label: string; baseUrl: string }> = [];
  const custom = normalizeCustomKey(customBaseUrl);
  if (custom && isSafeHttpUrl(custom, { allowLocalHttp: true })) {
    list.push({ label: '自定义数据源', baseUrl: custom });
  }
  // When deployed on GitHub Pages alongside data JSONs, same-origin './' is zero-CORS and fastest.
  if (typeof window !== 'undefined' && window.location.protocol.startsWith('http')) {
    const rawPath = window.location.pathname || '/';
    // Strip only explicit *.html filename, preserving directory subpaths like /gitwan (with or without trailing slash)
    const dirPath = /\/[^/]*\.html?$/i.test(rawPath)
      ? rawPath.replace(/\/[^/]*\.html?$/i, '/')
      : rawPath;
    const sameOriginBase = trimSlash(`${window.location.origin}${dirPath}`);
    const host = window.location.hostname.toLowerCase();
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '[::1]' && host !== '::1') {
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

function orderedCandidates(customBaseUrl?: string): Array<{ label: string; baseUrl: string }> {
  const candidates = buildCandidateBaseUrls(customBaseUrl);
  const preferred = preferredBaseByCustom.get(normalizeCustomKey(customBaseUrl));
  if (!preferred) return candidates;
  const idx = candidates.findIndex((c) => c.baseUrl === preferred);
  if (idx <= 0) return candidates;
  return [candidates[idx], ...candidates.slice(0, idx), ...candidates.slice(idx + 1)];
}

async function fetchJsonWithFallback<T>(
  relPath: string,
  customBaseUrl?: string,
  forceRefresh = false,
  firstCandidateOnly = false,
): Promise<T> {
  const customKey = normalizeCustomKey(customBaseUrl);
  const cacheKey = `${customKey}::${relPath}`;
  if (!forceRefresh) {
    const cached = memoryCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.data as T;
    }
    const existing = inFlightRequests.get(cacheKey);
    if (existing) {
      return existing as Promise<T>;
    }
  }

  const run = (async (): Promise<T> => {
    const allCandidates = orderedCandidates(customBaseUrl);
    const candidates = firstCandidateOnly ? allCandidates.slice(0, 1) : allCandidates;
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
        const head = text.trimStart().slice(0, 32).toLowerCase();
        if (head.startsWith('<!doctype') || head.startsWith('<html')) {
          throw new Error(`Received HTML instead of JSON from ${url}`);
        }
        const data = JSON.parse(text) as T;
        memoryCache.set(cacheKey, { data, ts: Date.now() });
        preferredBaseByCustom.set(customKey, baseUrl);
        saveOfflineSnapshot(cacheKey, relPath, data);
        return data;
      } catch (err) {
        lastError = err;
      } finally {
        window.clearTimeout(timer);
      }
    }

    // Offline resilience: fall back to last persisted snapshot if all network sources fail
    const offlineSnap = loadOfflineSnapshot<T>(cacheKey);
    if (offlineSnap !== null) {
      memoryCache.set(cacheKey, { data: offlineSnap, ts: Date.now() });
      return offlineSnap;
    }

    throw lastError instanceof Error ? lastError : new Error('所有静态数据源均不可用');
  })();

  if (!forceRefresh) {
    inFlightRequests.set(cacheKey, run);
  }
  try {
    return await run;
  } finally {
    if (inFlightRequests.get(cacheKey) === run) {
      inFlightRequests.delete(cacheKey);
    }
  }
}

export function clearStaticFeedCache(): void {
  memoryCache.clear();
  inFlightRequests.clear();
  preferredBaseByCustom.clear();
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
  const byId = new Map<string, RepoItem>();
  for (const item of doc?.items ?? []) {
    if (!item?.id) continue;
    const key = item.id.toLowerCase();
    if (!byId.has(key)) byId.set(key, item);
  }
  return Array.from(byId.values());
}

export async function fetchRollingCuratedPool(
  customBaseUrl?: string,
  forceRefresh = false,
): Promise<RepoItem[]> {
  const manifest = await fetchManifest(customBaseUrl, forceRefresh);
  const byId = new Map<string, RepoItem>();

  // Fast path: compact deduplicated feed/pool.json (1 request instead of up to 8 week files)
  const poolPath = (manifest.poolPath || 'feed/pool.json').trim();
  if (poolPath) {
    try {
      const pool = await fetchJsonWithFallback<{ items?: RepoItem[] }>(
        poolPath,
        customBaseUrl,
        forceRefresh,
        true,
      );
      if (pool && Array.isArray(pool.items) && pool.items.length > 0) {
        for (const item of pool.items) {
          if (!item?.id) continue;
          const key = item.id.toLowerCase();
          if (!byId.has(key)) byId.set(key, item);
        }
        if (byId.size > 0) return Array.from(byId.values());
      }
    } catch {
      // Older data branches may not ship feed/pool.json — fall back seamlessly to week files
    }
  }

  const weeks = (manifest.feedWeeks ?? []).slice(0, 8);
  const settled = await Promise.allSettled(
    weeks.map((week) =>
      fetchJsonWithFallback<FeedWeekData>(`feed/weeks/${week}.json`, customBaseUrl, forceRefresh),
    ),
  );

  for (const res of settled) {
    if (res.status !== 'fulfilled' || !res.value) continue;
    for (const item of res.value.items ?? []) {
      if (!item?.id) continue;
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
    for (const item of latest?.items ?? []) {
      if (!item?.id) continue;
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
        const ok = Boolean(data?.latestDaily);
        return {
          label,
          baseUrl,
          ok,
          latencyMs,
          latestDaily: data?.latestDaily,
          error: ok ? undefined : 'manifest.json 格式无效',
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
