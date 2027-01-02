import type {
  AppSettings,
  CustomChannelRule,
  LocalCollection,
  RepoItem,
  ThemeKind,
} from '../types/gitwan';
import { BUILT_IN_STACKS } from './constants';
import { isSafeHttpUrl } from './urlSafety';

export interface SafeBackupSettings {
  theme?: ThemeKind;
  readerFontSize?: number;
  readerTheme?: string;
  readerLineHeight?: number;
  preferChineseReadme?: boolean;
  followSyncToGithub?: boolean;
  customDataBaseUrl?: string;
  imageProxyTemplate?: string;
  oauthWorkerUrl?: string;
  oauthClientId?: string;
  privacyDisableInterestTracking?: boolean;
  aiPresetId?: string;
  aiBaseUrl?: string;
  aiModel?: string;
  aiDailyTokenBudget?: number;
}

export interface GitWanBackupV1 {
  version: 1;
  exportedAt: string;
  collections: LocalCollection[];
  readLaterIds: string[];
  notes: Record<string, { content: string; updatedAt: number }>;
  customChannels: CustomChannelRule[];
  subscribedStacks: string[];
  radarPinned: string[];
  radarMuted: string[];
  hiddenRepoIds: string[];
  blockedTopics: string[];
  followedLogins: string[];
  starredIds?: string[];
  repoTags?: Record<string, string[]>;
  settings: SafeBackupSettings;
}

export interface BackupExportInput {
  collections: LocalCollection[];
  readLaterIds: string[];
  notes: Record<string, { content: string; updatedAt: number }>;
  customChannels: CustomChannelRule[];
  subscribedStacks?: string[];
  radarPinned?: string[];
  radarMuted?: string[];
  hiddenRepoIds?: string[];
  blockedTopics?: string[];
  followedLogins?: string[];
  starredIds?: string[];
  repoTags?: Record<string, string[]>;
  settings: Partial<AppSettings>;
}

const VALID_THEMES = new Set<ThemeKind>(['light', 'dark', 'sepia']);
const KNOWN_STACK_IDS = new Set(BUILT_IN_STACKS.map((s) => s.id.toLowerCase()));
const KNOWN_LANGUAGES = new Set(
  [
    'rust',
    'python',
    'typescript',
    'javascript',
    'go',
    'java',
    'c',
    'c++',
    'c#',
    'kotlin',
    'swift',
    'dart',
    'ruby',
    'php',
    'shell',
    'bash',
    'zig',
    'lua',
    'scala',
    'elixir',
    'erlang',
    'haskell',
    'clojure',
    'objective-c',
    'r',
    'julia',
    'vue',
    'svelte',
    'html',
    'css',
    'sql',
    'dockerfile',
    'makefile',
    'perl',
    'powershell',
    'nim',
    'ocaml',
    'f#',
    'groovy',
    'matlab',
    'assembly',
    'solidity',
  ].map((l) => l.toLowerCase()),
);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeBlockedTopicKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  const prefixed = trimmed.match(/^(cat|lang|topic|stack):(.+)$/);
  if (prefixed) {
    const [, prefix, rest] = prefixed;
    const cleanRest = rest.trim();
    if (!cleanRest) return null;
    if (prefix === 'stack') return `cat:${cleanRest}`;
    return `${prefix}:${cleanRest}`;
  }
  if (KNOWN_STACK_IDS.has(trimmed)) return `cat:${trimmed}`;
  if (KNOWN_LANGUAGES.has(trimmed)) return `lang:${trimmed}`;
  return `topic:${trimmed}`;
}

export function normalizeBlockedTopics(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const key = normalizeBlockedTopicKey(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

export function normalizeRepoTagsMap(raw: unknown): Record<string, string[]> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [rawId, rawTags] of Object.entries(raw)) {
    const id = rawId.trim().toLowerCase();
    if (!id || !Array.isArray(rawTags)) continue;
    const existing = out[id] ?? [];
    const seen = new Set(existing.map((t) => t.toLowerCase()));
    for (const tag of rawTags) {
      if (typeof tag !== 'string') continue;
      const clean = tag
        .trim()
        .replace(/^#+/, '')
        .trim()
        .slice(0, 24);
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      existing.push(clean);
      if (existing.length >= 8) break;
    }
    if (existing.length > 0) out[id] = existing.slice(0, 8);
  }
  return out;
}

export function mergeNotesByUpdatedAt(
  existing: Record<string, { content: string; updatedAt: number }>,
  incoming: Record<string, { content: string; updatedAt: number }>,
): Record<string, { content: string; updatedAt: number }> {
  const merged: Record<string, { content: string; updatedAt: number }> = {};
  for (const [k, v] of Object.entries(existing ?? {})) {
    if (!v || typeof v.content !== 'string') continue;
    const key = k.trim().toLowerCase();
    if (!key) continue;
    const updatedAt = Number.isFinite(v.updatedAt) ? v.updatedAt : 0;
    const prev = merged[key];
    if (!prev || updatedAt >= prev.updatedAt) {
      merged[key] = { content: v.content, updatedAt };
    }
  }
  for (const [k, v] of Object.entries(incoming ?? {})) {
    if (!v || typeof v.content !== 'string') continue;
    const key = k.trim().toLowerCase();
    if (!key) continue;
    const updatedAt = Number.isFinite(v.updatedAt) ? v.updatedAt : 0;
    const prev = merged[key];
    if (!prev) {
      merged[key] = { content: v.content, updatedAt: updatedAt || Date.now() };
    } else if (updatedAt > prev.updatedAt) {
      merged[key] = { content: v.content, updatedAt };
    }
  }
  return merged;
}

export function mergeSubscribedStacks(
  current: string[],
  incoming: string[],
  mode: 'merge' | 'replace',
): string[] {
  if (mode === 'replace') {
    return incoming.length > 0 ? dedupeStringsCI(incoming) : dedupeStringsCI(current);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const stack of [...current, ...incoming]) {
    const clean = String(stack ?? '').trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(clean);
  }
  return out;
}

function dedupeStringsCI(raw: unknown, lowercaseAll = false): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(lowercaseAll ? key : trimmed);
  }
  return out;
}

function sanitizeSafeSettings(raw: unknown): SafeBackupSettings {
  if (!isPlainObject(raw)) return {};
  const out: SafeBackupSettings = {};

  if (typeof raw.theme === 'string' && VALID_THEMES.has(raw.theme as ThemeKind)) {
    out.theme = raw.theme as ThemeKind;
  }
  if (typeof raw.readerFontSize === 'number' && Number.isFinite(raw.readerFontSize)) {
    out.readerFontSize = Math.min(24, Math.max(12, raw.readerFontSize));
  }
  if (typeof raw.readerTheme === 'string' && raw.readerTheme.trim()) {
    out.readerTheme = raw.readerTheme.trim().slice(0, 32);
  }
  if (typeof raw.readerLineHeight === 'number' && Number.isFinite(raw.readerLineHeight)) {
    out.readerLineHeight = Math.min(3, Math.max(1, raw.readerLineHeight));
  }
  if (typeof raw.preferChineseReadme === 'boolean') {
    out.preferChineseReadme = raw.preferChineseReadme;
  }
  if (typeof raw.followSyncToGithub === 'boolean') {
    out.followSyncToGithub = raw.followSyncToGithub;
  }
  if (typeof raw.customDataBaseUrl === 'string') {
    const val = raw.customDataBaseUrl.trim();
    if (!val || isSafeHttpUrl(val, { allowLocalHttp: true })) out.customDataBaseUrl = val;
  }
  if (typeof raw.imageProxyTemplate === 'string') {
    const val = raw.imageProxyTemplate.trim();
    if (!val) {
      out.imageProxyTemplate = '';
    } else {
      const sample = val.includes('{url}')
        ? val.replaceAll('{url}', encodeURIComponent('https://example.com/a.png'))
        : `${val.replace(/\/+$/, '')}/https://example.com/a.png`;
      if (isSafeHttpUrl(sample)) out.imageProxyTemplate = val;
    }
  }
  if (typeof raw.oauthWorkerUrl === 'string') {
    const val = raw.oauthWorkerUrl.trim().replace(/\/+$/, '');
    if (!val || isSafeHttpUrl(val, { allowLocalHttp: true })) out.oauthWorkerUrl = val;
  }
  if (typeof raw.oauthClientId === 'string') {
    out.oauthClientId = raw.oauthClientId.trim();
  }
  if (typeof raw.privacyDisableInterestTracking === 'boolean') {
    out.privacyDisableInterestTracking = raw.privacyDisableInterestTracking;
  }
  if (typeof raw.aiPresetId === 'string' && raw.aiPresetId.trim()) {
    out.aiPresetId = raw.aiPresetId.trim();
  }
  if (typeof raw.aiBaseUrl === 'string') {
    const val = raw.aiBaseUrl.trim();
    if (!val || isSafeHttpUrl(val, { allowLocalHttp: true })) out.aiBaseUrl = val;
  }
  if (typeof raw.aiModel === 'string') {
    out.aiModel = raw.aiModel.trim();
  }
  if (typeof raw.aiDailyTokenBudget === 'number' && Number.isFinite(raw.aiDailyTokenBudget) && raw.aiDailyTokenBudget >= 0) {
    out.aiDailyTokenBudget = Math.floor(raw.aiDailyTokenBudget);
  }

  // Strictly never copy githubToken, aiApiKey, or any other credential fields
  return out;
}

export function exportLocalBackup(state: BackupExportInput): GitWanBackupV1 {
  const normalizedNotes: Record<string, { content: string; updatedAt: number }> = {};
  for (const [k, v] of Object.entries(state.notes ?? {})) {
    const key = k.trim().toLowerCase();
    if (!key || !v || typeof v.content !== 'string') continue;
    normalizedNotes[key] = {
      content: v.content,
      updatedAt: Number.isFinite(v.updatedAt) ? v.updatedAt : Date.now(),
    };
  }

  const subscribedStacks = Array.isArray(state.subscribedStacks)
    ? dedupeStringsCI(state.subscribedStacks)
    : dedupeStringsCI(state.settings?.subscribedStacks);

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    collections: (state.collections ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      repoIds: dedupeStringsCI(c.repoIds),
      createdAt: c.createdAt,
    })),
    readLaterIds: dedupeStringsCI(state.readLaterIds),
    notes: normalizedNotes,
    customChannels: (state.customChannels ?? []).map((ch) => ({
      id: ch.id,
      name: ch.name,
      query: ch.query,
      lang: ch.lang || undefined,
      days: Number.isFinite(ch.days) ? Math.min(3650, Math.max(0, Math.round(ch.days))) : 30,
      minStars: Number.isFinite(ch.minStars) ? Math.max(0, Math.round(ch.minStars)) : 0,
      popularityWeight: Number.isFinite(ch.popularityWeight)
        ? Math.min(1, Math.max(0, ch.popularityWeight))
        : 0.5,
      boostWords: dedupeStringsCI(ch.boostWords),
      createdAt: ch.createdAt,
    })),
    subscribedStacks,
    radarPinned: dedupeStringsCI(state.radarPinned),
    radarMuted: dedupeStringsCI(state.radarMuted, true),
    hiddenRepoIds: dedupeStringsCI(state.hiddenRepoIds, true),
    blockedTopics: normalizeBlockedTopics(state.blockedTopics),
    followedLogins: dedupeStringsCI(state.followedLogins, true),
    starredIds: dedupeStringsCI(state.starredIds, true),
    repoTags: normalizeRepoTagsMap(state.repoTags),
    settings: sanitizeSafeSettings(state.settings),
  };
}

export function parseAndValidateBackup(rawJson: string): GitWanBackupV1 {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    throw new Error('备份文件内容为空');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('备份文件不是合法的 JSON 格式');
  }

  if (!isPlainObject(parsed)) {
    throw new Error('备份文件根节点必须是 JSON 对象');
  }

  if (parsed.version !== 1) {
    throw new Error(`不支持的备份版本：${String(parsed.version ?? '未知')}（当前仅支持 version: 1）`);
  }

  const collections: LocalCollection[] = [];
  if (parsed.collections !== undefined) {
    if (!Array.isArray(parsed.collections)) {
      throw new Error('备份格式错误：collections 必须是数组');
    }
    const seenColIds = new Set<string>();
    for (const rawCol of parsed.collections) {
      if (
        !isPlainObject(rawCol) ||
        typeof rawCol.id !== 'string' ||
        !rawCol.id.trim() ||
        typeof rawCol.name !== 'string' ||
        !rawCol.name.trim() ||
        !Array.isArray(rawCol.repoIds)
      ) {
        throw new Error('备份格式错误：collections 中包含无效的收藏夹条目');
      }
      if (seenColIds.has(rawCol.id)) continue;
      seenColIds.add(rawCol.id);
      collections.push({
        id: rawCol.id.trim(),
        name: rawCol.name.trim(),
        repoIds: dedupeStringsCI(rawCol.repoIds),
        createdAt: typeof rawCol.createdAt === 'string' ? rawCol.createdAt : new Date().toISOString(),
      });
    }
  }

  if (parsed.readLaterIds !== undefined && !Array.isArray(parsed.readLaterIds)) {
    throw new Error('备份格式错误：readLaterIds 必须是数组');
  }

  const notes: Record<string, { content: string; updatedAt: number }> = {};
  if (parsed.notes !== undefined) {
    if (!isPlainObject(parsed.notes)) {
      throw new Error('备份格式错误：notes 必须是对象');
    }
    for (const [k, v] of Object.entries(parsed.notes)) {
      const key = k.trim().toLowerCase();
      if (!key) continue;
      if (!isPlainObject(v) || typeof v.content !== 'string') {
        throw new Error(`备份格式错误：notes["${k}"] 结构无效`);
      }
      const updatedAt = typeof v.updatedAt === 'number' && Number.isFinite(v.updatedAt) ? v.updatedAt : Date.now();
      const existing = notes[key];
      if (!existing || updatedAt >= existing.updatedAt) {
        notes[key] = { content: v.content, updatedAt };
      }
    }
  }

  const customChannels: CustomChannelRule[] = [];
  if (parsed.customChannels !== undefined) {
    if (!Array.isArray(parsed.customChannels)) {
      throw new Error('备份格式错误：customChannels 必须是数组');
    }
    const seenChIds = new Set<string>();
    for (const rawCh of parsed.customChannels) {
      if (
        !isPlainObject(rawCh) ||
        typeof rawCh.id !== 'string' ||
        !rawCh.id.trim() ||
        typeof rawCh.name !== 'string' ||
        !rawCh.name.trim() ||
        typeof rawCh.query !== 'string' ||
        !rawCh.query.trim()
      ) {
        throw new Error('备份格式错误：customChannels 中包含无效的频道规则');
      }
      if (seenChIds.has(rawCh.id)) continue;
      seenChIds.add(rawCh.id);
      const days = Number(rawCh.days);
      const minStars = Number(rawCh.minStars);
      const popularityWeight = Number(rawCh.popularityWeight);
      customChannels.push({
        id: rawCh.id.trim(),
        name: rawCh.name.trim(),
        query: rawCh.query.trim(),
        lang: typeof rawCh.lang === 'string' && rawCh.lang.trim() ? rawCh.lang.trim() : undefined,
        days: Number.isFinite(days) ? Math.min(3650, Math.max(0, Math.round(days))) : 30,
        minStars: Number.isFinite(minStars) ? Math.max(0, Math.round(minStars)) : 50,
        popularityWeight: Number.isFinite(popularityWeight) ? Math.min(1, Math.max(0, popularityWeight)) : 0.5,
        boostWords: dedupeStringsCI(rawCh.boostWords),
        createdAt: typeof rawCh.createdAt === 'string' ? rawCh.createdAt : new Date().toISOString(),
      });
    }
  }

  if (parsed.settings !== undefined && !isPlainObject(parsed.settings)) {
    throw new Error('备份格式错误：settings 必须是对象');
  }
  if (parsed.starredIds !== undefined && !Array.isArray(parsed.starredIds)) {
    throw new Error('备份格式错误：starredIds 必须是数组');
  }
  if (parsed.repoTags !== undefined && !isPlainObject(parsed.repoTags)) {
    throw new Error('备份格式错误：repoTags 必须是对象');
  }

  return {
    version: 1,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
    collections,
    readLaterIds: dedupeStringsCI(parsed.readLaterIds),
    notes,
    customChannels,
    subscribedStacks: dedupeStringsCI(parsed.subscribedStacks),
    radarPinned: dedupeStringsCI(parsed.radarPinned),
    radarMuted: dedupeStringsCI(parsed.radarMuted, true),
    hiddenRepoIds: dedupeStringsCI(parsed.hiddenRepoIds, true),
    blockedTopics: normalizeBlockedTopics(parsed.blockedTopics),
    followedLogins: dedupeStringsCI(parsed.followedLogins, true),
    starredIds: parsed.starredIds !== undefined ? dedupeStringsCI(parsed.starredIds, true) : undefined,
    repoTags: parsed.repoTags !== undefined ? normalizeRepoTagsMap(parsed.repoTags) : undefined,
    settings: sanitizeSafeSettings(parsed.settings),
  };
}

export function exportNotesAsMarkdown(
  notes: Record<string, { content: string; updatedAt: number }>,
  collections: LocalCollection[],
  repoCache: Record<string, RepoItem>,
  repoTags?: Record<string, string[]>,
): string {
  const lines: string[] = [];
  const nowStr = new Date().toISOString().slice(0, 10);
  const normalizedTags = normalizeRepoTagsMap(repoTags ?? {});
  lines.push('# GitWan 开源笔记与收藏夹');
  lines.push('');
  lines.push(`> 导出日期：${nowStr} · 由 GitWan（极玩开源）Web 版生成`);
  lines.push('');

  const noteEntries = Object.entries(notes)
    .filter(([, entry]) => entry && typeof entry.content === 'string' && entry.content.trim().length > 0)
    .sort((a, b) => b[1].updatedAt - a[1].updatedAt);

  lines.push(`## 私密笔记 (${noteEntries.length})`);
  lines.push('');
  if (noteEntries.length === 0) {
    lines.push('_暂无私密笔记。_');
    lines.push('');
  } else {
    for (const [rawId, entry] of noteEntries) {
      const repo = repoCache[rawId.toLowerCase()];
      const displayId = repo?.id || rawId;
      const url = repo?.htmlUrl && isSafeHttpUrl(repo.htmlUrl) ? repo.htmlUrl : `https://github.com/${displayId}`;
      const updated = new Date(entry.updatedAt).toISOString().slice(0, 10);
      lines.push(`### [${displayId}](${url})`);
      const metaParts: string[] = [`更新于 ${updated}`];
      if (repo?.language) metaParts.push(repo.language);
      if (repo && repo.stars > 0) metaParts.push(`★ ${repo.stars}`);
      if (repo?.zhTitle && repo.zhTitle !== displayId) metaParts.push(repo.zhTitle);
      lines.push(`- ${metaParts.join(' · ')}`);
      const tags = normalizedTags[rawId.toLowerCase()];
      if (tags && tags.length > 0) {
        lines.push(`- 自定义标签：${tags.map((t) => `#${t}`).join(' ')}`);
      }
      lines.push('');
      lines.push(entry.content.trim());
      lines.push('');
    }
  }

  lines.push(`## 本地收藏夹 (${collections.length})`);
  lines.push('');
  if (collections.length === 0) {
    lines.push('_暂无本地收藏夹。_');
    lines.push('');
  } else {
    for (const col of collections) {
      lines.push(`### ${col.name} (${col.repoIds.length})`);
      lines.push('');
      if (col.repoIds.length === 0) {
        lines.push('- _空分组_');
      } else {
        for (const rid of col.repoIds) {
          const repo = repoCache[rid.toLowerCase()];
          const displayId = repo?.id || rid;
          const url = repo?.htmlUrl && isSafeHttpUrl(repo.htmlUrl) ? repo.htmlUrl : `https://github.com/${displayId}`;
          const summary = repo?.zhTitle && repo.zhTitle !== displayId ? ` — ${repo.zhTitle}` : repo?.desc ? ` — ${repo.desc}` : '';
          const tags = normalizedTags[rid.toLowerCase()];
          const tagStr = tags && tags.length > 0 ? ` ${tags.map((t) => `#${t}`).join(' ')}` : '';
          lines.push(`- [${displayId}](${url})${summary}${tagStr}`);
        }
      }
      lines.push('');
    }
  }

  const tagEntries = Object.entries(normalizedTags).filter(([, tags]) => tags.length > 0);
  lines.push(`## 自定义标签 (${tagEntries.length})`);
  lines.push('');
  if (tagEntries.length === 0) {
    lines.push('_暂无自定义标签。_');
    lines.push('');
  } else {
    for (const [rid, tags] of tagEntries) {
      const repo = repoCache[rid];
      const displayId = repo?.id || rid;
      const url = repo?.htmlUrl && isSafeHttpUrl(repo.htmlUrl) ? repo.htmlUrl : `https://github.com/${displayId}`;
      lines.push(`- [${displayId}](${url}) — ${tags.map((t) => `#${t}`).join(' ')}`);
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}
