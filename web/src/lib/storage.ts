import type {
  AppSettings,
  CustomChannelRule,
  InterestEvidence,
  LocalCollection,
  OfflineReadmeCache,
  ReleaseRadarItem,
  RepoItem,
  ThemeKind,
} from '../types/gitwan';
import { DEFAULT_SETTINGS, getLocalDateKey } from './constants';
import { normalizeRepoTagsMap } from './backup';

export { getLocalDateKey };

const PREFIX = 'gitwan_web_v1_';
const MAX_REPO_CACHE = 320;
const MAX_OFFLINE_READMES = 20;
const MAX_OFFLINE_TOTAL_CHARS = 900_000; // ~1.8 MB UTF-16 budget so critical data never starves
const MAX_SINGLE_README_CHARS = 350_000;
const MAX_CACHED_RELEASES = 60;
const MAX_RELEASE_BODY_CHARS = 6000;
const SNAPSHOT_INDEX_KEY = 'gitwan_web_v1_feed_snap_index';
const SNAPSHOT_PREFIX = 'gitwan_web_v1_feed_snap_::';
const REPO_CACHE_KEY = 'repo_cache';
const REPO_CACHE_DEBOUNCE_MS = 250;

let repoCacheMem: Record<string, RepoItem> | null = null;
let repoCacheFlushTimer: ReturnType<typeof setTimeout> | null = null;
let repoCacheUnloadBound = false;

function readPersistedRepoCache(): Record<string, RepoItem> {
  const raw = readRecord<RepoItem>(REPO_CACHE_KEY, {});
  const clean: Record<string, RepoItem> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (isPlainObject(v) && typeof v.id === 'string') {
      clean[k.toLowerCase()] = v;
    }
  }
  return clean;
}

function buildBoundedRepoCache(
  map: Record<string, RepoItem>,
  maxTotal: number,
  protectedKeys: Set<string>,
): Record<string, RepoItem> {
  const entries = Object.entries(map);
  if (entries.length <= maxTotal) return map;
  const keptProtected: Array<[string, RepoItem]> = [];
  const others: Array<[string, RepoItem]> = [];
  for (const pair of entries) {
    if (protectedKeys.has(pair[0])) keptProtected.push(pair);
    else others.push(pair);
  }
  const remainingSlots = Math.max(0, maxTotal - keptProtected.length);
  const keptOthers = remainingSlots > 0 ? others.slice(-remainingSlots) : [];
  return Object.fromEntries([...keptProtected, ...keptOthers]);
}

export function flushRepoCacheNow(): void {
  if (repoCacheFlushTimer !== null) {
    clearTimeout(repoCacheFlushTimer);
    repoCacheFlushTimer = null;
  }
  if (!repoCacheMem) return;
  const protectedKeys = getProtectedRepoKeys();
  for (const cap of [MAX_REPO_CACHE, 200, 100, 50]) {
    const bounded = buildBoundedRepoCache(repoCacheMem, cap, protectedKeys);
    if (writeJson(REPO_CACHE_KEY, bounded)) {
      repoCacheMem = bounded;
      return;
    }
  }
}

function scheduleRepoCacheFlush(): void {
  if (typeof window === 'undefined') {
    flushRepoCacheNow();
    return;
  }
  if (!repoCacheUnloadBound) {
    repoCacheUnloadBound = true;
    window.addEventListener('pagehide', () => flushRepoCacheNow());
  }
  if (repoCacheFlushTimer !== null) {
    clearTimeout(repoCacheFlushTimer);
  }
  repoCacheFlushTimer = setTimeout(() => {
    repoCacheFlushTimer = null;
    flushRepoCacheNow();
  }, REPO_CACHE_DEBOUNCE_MS);
}

function ensureRepoCacheMem(): Record<string, RepoItem> {
  if (!repoCacheMem) {
    repoCacheMem = readPersistedRepoCache();
  }
  return repoCacheMem;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeGetItem(fullKey: string): string | null {
  try {
    return localStorage.getItem(fullKey);
  } catch {
    return null;
  }
}

function safeSetItem(fullKey: string, value: string): boolean {
  try {
    localStorage.setItem(fullKey, value);
    return true;
  } catch {
    return false;
  }
}

function safeRemoveItem(fullKey: string): void {
  try {
    localStorage.removeItem(fullKey);
  } catch {
    // Ignore storage access errors in restricted/private environments
  }
}

function readArray<T>(key: string, fallback: T[]): T[] {
  try {
    const raw = safeGetItem(PREFIX + key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

function readRecord<T>(key: string, fallback: Record<string, T>): Record<string, T> {
  try {
    const raw = safeGetItem(PREFIX + key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? (parsed as Record<string, T>) : fallback;
  } catch {
    return fallback;
  }
}

function reclaimNonCriticalStorage(): void {
  try {
    // 1. Clear offline feed snapshots first (can be re-fetched from network/SW)
    const rawIdx = safeGetItem(SNAPSHOT_INDEX_KEY);
    if (rawIdx) {
      try {
        const parsed = JSON.parse(rawIdx);
        if (Array.isArray(parsed)) {
          for (const k of parsed) {
            if (typeof k === 'string') safeRemoveItem(SNAPSHOT_PREFIX + k);
          }
        }
      } catch {
        // Ignore corrupted snapshot index
      }
      safeRemoveItem(SNAPSHOT_INDEX_KEY);
    }
    // 1.5 Sweep orphaned snapshot payloads not referenced by the index
    const orphanSnapshotKeys: string[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(SNAPSHOT_PREFIX)) orphanSnapshotKeys.push(k);
      }
    } catch {
      // ignore iteration errors
    }
    for (const k of orphanSnapshotKeys) safeRemoveItem(k);
    // 2. Halve offline READMEs if still needed
    const rawReadmes = safeGetItem(PREFIX + 'offline_readmes');
    if (rawReadmes) {
      const parsed = JSON.parse(rawReadmes);
      if (isPlainObject(parsed)) {
        const entries = Object.values(parsed as Record<string, OfflineReadmeCache>).sort(
          (a, b) => (b.cachedAt ?? 0) - (a.cachedAt ?? 0),
        );
        const keep = entries.slice(0, Math.max(0, Math.floor(entries.length / 2)));
        const next: Record<string, OfflineReadmeCache> = {};
        for (const item of keep) {
          if (item?.repoId) next[item.repoId.toLowerCase()] = item;
        }
        safeSetItem(PREFIX + 'offline_readmes', JSON.stringify(next));
      }
    }
  } catch {
    // Best-effort reclaim
  }
}

function writeJson(key: string, value: unknown, critical = false): boolean {
  try {
    const serialized = JSON.stringify(value);
    if (safeSetItem(PREFIX + key, serialized)) return true;
    if (critical) {
      reclaimNonCriticalStorage();
      return safeSetItem(PREFIX + key, serialized);
    }
    return false;
  } catch {
    return false;
  }
}

function dedupeCaseInsensitive(ids: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    if (typeof raw !== 'string') continue;
    const clean = raw.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(clean);
  }
  return out;
}

function isValidTheme(val: unknown): val is ThemeKind {
  return val === 'light' || val === 'dark' || val === 'sepia';
}

function getProtectedRepoKeys(): Set<string> {
  const protectedKeys = new Set<string>();
  for (const id of readArray<string>('starred_ids', [])) {
    if (typeof id === 'string') protectedKeys.add(id.toLowerCase());
  }
  for (const id of readArray<string>('read_later_ids', [])) {
    if (typeof id === 'string') protectedKeys.add(id.toLowerCase());
  }
  for (const col of readArray<LocalCollection>('collections', [])) {
    if (isPlainObject(col) && Array.isArray(col.repoIds)) {
      for (const id of col.repoIds) {
        if (typeof id === 'string') protectedKeys.add(id.toLowerCase());
      }
    }
  }
  for (const id of Object.keys(readRecord<{ content: string; updatedAt: number }>('notes', {}))) {
    protectedKeys.add(id.toLowerCase());
  }
  for (const id of readArray<string>('compare_repo_ids', [])) {
    if (typeof id === 'string') protectedKeys.add(id.toLowerCase());
  }
  const repoTags = readRecord<unknown>('repo_tags', {});
  for (const id of Object.keys(repoTags)) {
    protectedKeys.add(id.toLowerCase());
  }
  return protectedKeys;
}

function entryCharSize(entry: OfflineReadmeCache): number {
  return (entry.originalMarkdown?.length ?? 0) + (entry.chineseMarkdown?.length ?? 0) + 128;
}

export const storage = {
  getSettings(): AppSettings {
    const saved = readRecord<unknown>('settings', {});
    const today = getLocalDateKey();

    const fontSize = Number(saved.readerFontSize);
    const budget = Number(saved.aiDailyTokenBudget);
    const usedToday = Number(saved.aiTokensUsedToday);
    const tokenDate = typeof saved.aiTokenDate === 'string' && saved.aiTokenDate ? saved.aiTokenDate : today;
    const subscribedStacks = Array.isArray(saved.subscribedStacks)
      ? saved.subscribedStacks.filter((s): s is string => typeof s === 'string')
      : [...DEFAULT_SETTINGS.subscribedStacks];
    const readerLineHeight = Number(saved.readerLineHeight);

    const merged: AppSettings = {
      theme: isValidTheme(saved.theme) ? saved.theme : DEFAULT_SETTINGS.theme,
      readerFontSize: Number.isFinite(fontSize)
        ? Math.min(24, Math.max(12, fontSize))
        : DEFAULT_SETTINGS.readerFontSize,
      ...(typeof saved.readerTheme === 'string' && saved.readerTheme.trim()
        ? { readerTheme: saved.readerTheme.trim().slice(0, 32) }
        : {}),
      ...(Number.isFinite(readerLineHeight) && saved.readerLineHeight !== undefined
        ? { readerLineHeight: Math.min(3, Math.max(1, readerLineHeight)) }
        : {}),
      ...(typeof saved.preferChineseReadme === 'boolean'
        ? { preferChineseReadme: saved.preferChineseReadme }
        : {}),
      ...(typeof saved.followSyncToGithub === 'boolean'
        ? { followSyncToGithub: saved.followSyncToGithub }
        : {}),
      customDataBaseUrl:
        typeof saved.customDataBaseUrl === 'string'
          ? saved.customDataBaseUrl
          : DEFAULT_SETTINGS.customDataBaseUrl,
      imageProxyTemplate:
        typeof saved.imageProxyTemplate === 'string'
          ? saved.imageProxyTemplate
          : DEFAULT_SETTINGS.imageProxyTemplate,
      oauthWorkerUrl:
        typeof saved.oauthWorkerUrl === 'string'
          ? saved.oauthWorkerUrl
          : DEFAULT_SETTINGS.oauthWorkerUrl,
      oauthClientId:
        typeof saved.oauthClientId === 'string'
          ? saved.oauthClientId
          : DEFAULT_SETTINGS.oauthClientId,
      subscribedStacks,
      privacyDisableInterestTracking:
        typeof saved.privacyDisableInterestTracking === 'boolean'
          ? saved.privacyDisableInterestTracking
          : DEFAULT_SETTINGS.privacyDisableInterestTracking,
      aiPresetId:
        typeof saved.aiPresetId === 'string' && saved.aiPresetId
          ? saved.aiPresetId
          : DEFAULT_SETTINGS.aiPresetId,
      aiBaseUrl:
        typeof saved.aiBaseUrl === 'string' ? saved.aiBaseUrl : DEFAULT_SETTINGS.aiBaseUrl,
      aiModel: typeof saved.aiModel === 'string' ? saved.aiModel : DEFAULT_SETTINGS.aiModel,
      aiDailyTokenBudget:
        Number.isFinite(budget) && budget >= 0 ? budget : DEFAULT_SETTINGS.aiDailyTokenBudget,
      aiTokensUsedToday:
        tokenDate === today && Number.isFinite(usedToday) && usedToday >= 0 ? usedToday : 0,
      aiTokenDate: today,
    };
    return merged;
  },
  saveSettings(settings: AppSettings): boolean {
    return writeJson('settings', settings, true);
  },

  getGitHubToken(): string {
    return safeGetItem(PREFIX + 'github_token') ?? '';
  },
  setGitHubToken(token: string): void {
    const clean = token.trim();
    if (!clean) {
      safeRemoveItem(PREFIX + 'github_token');
    } else {
      safeSetItem(PREFIX + 'github_token', clean);
    }
  },

  getAiApiKey(): string {
    return safeGetItem(PREFIX + 'ai_api_key') ?? '';
  },
  setAiApiKey(key: string): void {
    const clean = key.trim();
    if (!clean) {
      safeRemoveItem(PREFIX + 'ai_api_key');
    } else {
      safeSetItem(PREFIX + 'ai_api_key', clean);
    }
  },

  getRepoCache(): Record<string, RepoItem> {
    return { ...ensureRepoCacheMem() };
  },
  upsertRepos(repos: RepoItem[]): Record<string, RepoItem> {
    const map = ensureRepoCacheMem();
    for (const r of repos) {
      if (!r?.id) continue;
      const key = r.id.toLowerCase();
      // Delete before re-inserting to maintain LRU insertion order
      delete map[key];
      map[key] = r;
    }

    const protectedKeys = getProtectedRepoKeys();
    let bounded = buildBoundedRepoCache(map, MAX_REPO_CACHE, protectedKeys);
    // Defensive cap if protected entries alone exceed the budget
    if (Object.keys(bounded).length > MAX_REPO_CACHE * 2) {
      bounded = buildBoundedRepoCache(bounded, MAX_REPO_CACHE, new Set());
    }
    repoCacheMem = bounded;
    scheduleRepoCacheFlush();
    return { ...bounded };
  },
  flushRepoCache(): void {
    flushRepoCacheNow();
  },

  getStarredIds(): string[] {
    return dedupeCaseInsensitive(readArray<string>('starred_ids', []));
  },
  saveStarredIds(ids: string[]): boolean {
    return writeJson('starred_ids', dedupeCaseInsensitive(ids), true);
  },

  getFollowedLogins(): string[] {
    return Array.from(
      new Set(
        readArray<string>('followed_logins', [])
          .filter((l): l is string => typeof l === 'string' && l.trim().length > 0)
          .map((l) => l.trim().toLowerCase()),
      ),
    );
  },
  saveFollowedLogins(logins: string[]): void {
    writeJson(
      'followed_logins',
      Array.from(new Set(logins.map((l) => l.trim().toLowerCase()).filter(Boolean))),
    );
  },

  getReadLaterIds(): string[] {
    return dedupeCaseInsensitive(readArray<string>('read_later_ids', []));
  },
  saveReadLaterIds(ids: string[]): boolean {
    return writeJson('read_later_ids', dedupeCaseInsensitive(ids), true);
  },

  getReadRepoIds(): string[] {
    return Array.from(
      new Set(
        readArray<string>('read_repo_ids', [])
          .filter((i): i is string => typeof i === 'string' && i.trim().length > 0)
          .map((i) => i.trim().toLowerCase()),
      ),
    ).slice(-500);
  },
  markRepoRead(repoId: string): string[] {
    const clean = repoId.trim().toLowerCase();
    if (!clean) return this.getReadRepoIds();
    const cur = this.getReadRepoIds().filter((id) => id !== clean);
    const next = [...cur, clean].slice(-500);
    writeJson('read_repo_ids', next);
    return next;
  },
  clearReadRepoIds(): void {
    writeJson('read_repo_ids', []);
  },

  getHiddenRepoIds(): string[] {
    return Array.from(
      new Set(
        readArray<string>('hidden_repo_ids', [])
          .filter((i): i is string => typeof i === 'string' && i.trim().length > 0)
          .map((i) => i.trim().toLowerCase()),
      ),
    );
  },
  saveHiddenRepoIds(ids: string[]): void {
    writeJson(
      'hidden_repo_ids',
      Array.from(new Set(ids.map((i) => i.trim().toLowerCase()).filter(Boolean))),
    );
  },

  getCompareRepoIds(): string[] {
    return dedupeCaseInsensitive(readArray<string>('compare_repo_ids', [])).slice(0, 4);
  },
  saveCompareRepoIds(ids: string[]): void {
    writeJson('compare_repo_ids', dedupeCaseInsensitive(ids).slice(0, 4));
  },

  getReadReleaseKeys(): string[] {
    return Array.from(
      new Set(
        readArray<string>('read_release_keys', [])
          .filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
          .map((k) => k.trim().toLowerCase()),
      ),
    ).slice(-300);
  },
  saveReadReleaseKeys(keys: string[]): void {
    writeJson(
      'read_release_keys',
      Array.from(new Set(keys.map((k) => k.trim().toLowerCase()).filter(Boolean))).slice(-300),
    );
  },

  getCollections(): LocalCollection[] {
    return readArray<LocalCollection>('collections', [])
      .filter(
        (c) =>
          isPlainObject(c) &&
          typeof c.id === 'string' &&
          typeof c.name === 'string' &&
          Array.isArray(c.repoIds),
      )
      .map((c) => ({
        ...c,
        repoIds: dedupeCaseInsensitive(c.repoIds),
      }));
  },
  saveCollections(cols: LocalCollection[]): boolean {
    return writeJson(
      'collections',
      cols.map((c) => ({
        ...c,
        repoIds: dedupeCaseInsensitive(c.repoIds),
      })),
      true,
    );
  },

  getNotes(): Record<string, { content: string; updatedAt: number }> {
    const raw = readRecord<{ content: string; updatedAt: number }>('notes', {});
    const clean: Record<string, { content: string; updatedAt: number }> = {};
    let needsMigration = false;
    for (const [k, v] of Object.entries(raw)) {
      if (isPlainObject(v) && typeof v.content === 'string') {
        const normalizedKey = k.trim().toLowerCase();
        if (!normalizedKey) continue;
        if (normalizedKey !== k) needsMigration = true;
        const updatedAt = Number.isFinite(v.updatedAt) ? v.updatedAt : Date.now();
        const existing = clean[normalizedKey];
        if (!existing || updatedAt >= existing.updatedAt) {
          clean[normalizedKey] = {
            content: v.content,
            updatedAt,
          };
        }
      }
    }
    if (needsMigration) {
      writeJson('notes', clean);
    }
    return clean;
  },
  saveNotes(notes: Record<string, { content: string; updatedAt: number }>): boolean {
    const normalized: Record<string, { content: string; updatedAt: number }> = {};
    for (const [k, v] of Object.entries(notes)) {
      const key = k.trim().toLowerCase();
      if (!key || !v || typeof v.content !== 'string') continue;
      const updatedAt = Number.isFinite(v.updatedAt) ? v.updatedAt : Date.now();
      const existing = normalized[key];
      if (!existing || updatedAt >= existing.updatedAt) {
        normalized[key] = { content: v.content, updatedAt };
      }
    }
    return writeJson('notes', normalized, true);
  },

  getCustomChannels(): CustomChannelRule[] {
    return readArray<CustomChannelRule>('custom_channels', []).filter(
      (c) => isPlainObject(c) && typeof c.id === 'string' && typeof c.name === 'string' && typeof c.query === 'string',
    );
  },
  saveCustomChannels(channels: CustomChannelRule[]): void {
    writeJson('custom_channels', channels);
  },

  getInterestEvidences(): InterestEvidence[] {
    return readArray<InterestEvidence>('interest_evidences', []).filter(
      (e) =>
        isPlainObject(e) &&
        typeof e.key === 'string' &&
        typeof e.label === 'string' &&
        typeof e.weight === 'number' &&
        Array.isArray(e.sourceRepos),
    );
  },
  saveInterestEvidences(evidences: InterestEvidence[]): void {
    writeJson('interest_evidences', evidences);
  },

  getPinnedRadarRepos(): string[] {
    return dedupeCaseInsensitive(readArray<string>('radar_pinned', []));
  },
  savePinnedRadarRepos(ids: string[]): void {
    writeJson('radar_pinned', dedupeCaseInsensitive(ids));
  },

  getMutedRadarRepos(): string[] {
    return Array.from(
      new Set(
        readArray<string>('radar_muted', [])
          .filter((i): i is string => typeof i === 'string' && i.trim().length > 0)
          .map((i) => i.trim().toLowerCase()),
      ),
    );
  },
  saveMutedRadarRepos(ids: string[]): void {
    writeJson(
      'radar_muted',
      Array.from(new Set(ids.map((i) => i.trim().toLowerCase()).filter(Boolean))),
    );
  },

  getCachedReleases(): ReleaseRadarItem[] {
    return readArray<ReleaseRadarItem>('radar_releases', [])
      .filter((r) => isPlainObject(r) && typeof r.repoId === 'string' && typeof r.tagName === 'string')
      .slice(0, MAX_CACHED_RELEASES);
  },
  saveCachedReleases(items: ReleaseRadarItem[]): void {
    const pinned = new Set(this.getPinnedRadarRepos().map((id) => id.toLowerCase()));
    const pinnedItems: ReleaseRadarItem[] = [];
    const restItems: ReleaseRadarItem[] = [];
    const seenKeys = new Set<string>();
    for (const item of items) {
      if (!item || typeof item.repoId !== 'string' || typeof item.tagName !== 'string') continue;
      const dedupeKey = `${item.repoId.toLowerCase()}@${item.tagName.toLowerCase()}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      const normalizedItem: ReleaseRadarItem = {
        ...item,
        body:
          typeof item.body === 'string' && item.body.length > MAX_RELEASE_BODY_CHARS
            ? `${item.body.slice(0, MAX_RELEASE_BODY_CHARS)}\n\n…（内容过长已截断）`
            : item.body ?? '',
      };
      if (pinned.has(item.repoId.toLowerCase())) pinnedItems.push(normalizedItem);
      else restItems.push(normalizedItem);
    }
    const fullCap = Math.max(MAX_CACHED_RELEASES, pinnedItems.length);
    const combined = [
      ...pinnedItems.slice(0, fullCap),
      ...restItems.slice(0, Math.max(0, fullCap - Math.min(pinnedItems.length, fullCap))),
    ];
    const caps = Array.from(new Set([fullCap, MAX_CACHED_RELEASES, 40, 20, 10]));
    for (const cap of caps) {
      const pinnedSlice = pinnedItems.slice(0, Math.min(pinnedItems.length, cap));
      const restSlice = restItems.slice(0, Math.max(0, cap - pinnedSlice.length));
      if (writeJson('radar_releases', [...pinnedSlice, ...restSlice])) {
        return;
      }
    }
  },

  getOfflineReadmes(): Record<string, OfflineReadmeCache> {
    const raw = readRecord<OfflineReadmeCache>('offline_readmes', {});
    const clean: Record<string, OfflineReadmeCache> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (isPlainObject(v) && typeof v.repoId === 'string' && typeof v.originalMarkdown === 'string') {
        clean[k.toLowerCase()] = v;
      }
    }
    return clean;
  },
  saveOfflineReadme(entry: OfflineReadmeCache): { saved: boolean; evictedCount: number } {
    const map = this.getOfflineReadmes();
    const beforeKeys = new Set(Object.keys(map));
    const entryKey = entry.repoId.trim().toLowerCase();
    const trimmedEntry: OfflineReadmeCache = {
      ...entry,
      originalMarkdown: entry.originalMarkdown.slice(0, MAX_SINGLE_README_CHARS),
      chineseMarkdown: entry.chineseMarkdown?.slice(0, MAX_SINGLE_README_CHARS),
    };
    map[entryKey] = trimmedEntry;

    // Sort newest-first and trim to count + total character budget
    const sorted = Object.values(map)
      .sort((a, b) => b.cachedAt - a.cachedAt)
      .slice(0, MAX_OFFLINE_READMES);

    const budgeted: OfflineReadmeCache[] = [];
    let totalChars = 0;
    for (const item of sorted) {
      const size = entryCharSize(item);
      if (budgeted.length > 0 && totalChars + size > MAX_OFFLINE_TOTAL_CHARS) {
        continue;
      }
      budgeted.push(item);
      totalChars += size;
    }

    // Progressively evict oldest entries if QuotaExceededError still occurs
    while (budgeted.length > 0) {
      const next: Record<string, OfflineReadmeCache> = {};
      for (const item of budgeted) {
        next[item.repoId.toLowerCase()] = item;
      }
      if (writeJson('offline_readmes', next)) {
        const evictedCount = Array.from(beforeKeys).filter((k) => !(k in next)).length;
        return { saved: Boolean(next[entryKey]), evictedCount };
      }
      budgeted.pop();
    }
    return { saved: false, evictedCount: 0 };
  },
  getRepoTags(): Record<string, string[]> {
    return normalizeRepoTagsMap(readRecord<unknown>('repo_tags', {}));
  },
  saveRepoTags(tags: Record<string, string[]>): boolean {
    return writeJson('repo_tags', normalizeRepoTagsMap(tags), true);
  },
  removeOfflineReadme(repoId: string): Record<string, OfflineReadmeCache> {
    const map = this.getOfflineReadmes();
    delete map[repoId.trim().toLowerCase()];
    writeJson('offline_readmes', map);
    return map;
  },
  clearOfflineReadmes(): void {
    safeRemoveItem(PREFIX + 'offline_readmes');
  },
  getSearchHistory(): string[] {
    return readArray<string>('search_history', [])
      .filter((q): q is string => typeof q === 'string' && q.trim().length > 0)
      .slice(0, 10);
  },
  saveSearchHistory(items: string[]): void {
    const deduped = Array.from(
      new Set(items.map((s) => s.trim()).filter(Boolean)),
    ).slice(0, 10);
    writeJson('search_history', deduped);
  },
  getStorageUsageSummary(): { totalKB: number; readmesKB: number; cacheKB: number; snapshotsKB: number } {
    flushRepoCacheNow();
    let totalBytes = 0;
    let readmesBytes = 0;
    let cacheBytes = 0;
    let snapshotsBytes = 0;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(PREFIX)) continue;
        const v = localStorage.getItem(k) ?? '';
        const bytes = (k.length + v.length) * 2;
        totalBytes += bytes;
        if (k === PREFIX + 'offline_readmes') readmesBytes += bytes;
        else if (k === PREFIX + 'repo_cache' || k === PREFIX + 'radar_releases') cacheBytes += bytes;
        else if (k.startsWith(SNAPSHOT_PREFIX) || k === SNAPSHOT_INDEX_KEY) snapshotsBytes += bytes;
      }
    } catch {
      // ignore
    }
    const toKB = (b: number) => Math.round((b / 1024) * 10) / 10;
    return {
      totalKB: toKB(totalBytes),
      readmesKB: toKB(readmesBytes),
      cacheKB: toKB(cacheBytes),
      snapshotsKB: toKB(snapshotsBytes),
    };
  },
};
