import fs from 'node:fs';
import path from 'node:path';
import type {
  ChannelJson,
  DailyJson,
  FeedWeekJson,
  HistoryIndexJson,
  ManifestJson,
  RepoCardItem,
  StackConfig,
} from './types.js';

export const DEFAULT_SITE_URL = 'https://buguoshixc.github.io/gitwan';

export function isValidIsoDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const parsed = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === dateStr;
}

export function getIsoWeek(dateStr: string): string {
  const date = new Date(`${dateStr}T00:00:00Z`);
  const dayNum = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function daysBetween(earlierDate: string, laterDate: string): number {
  const a = new Date(`${earlierDate}T00:00:00Z`).getTime();
  const b = new Date(`${laterDate}T00:00:00Z`).getTime();
  return Math.floor((b - a) / 86400000);
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface RssFeedParams {
  date: string;
  updatedAt: string;
  siteUrl?: string;
  dailyHeadline: string;
  dailySummary: string;
  dailyItems: RepoCardItem[];
  recentDailies?: DailyJson[];
  stacks?: StackConfig[];
  maxItems?: number;
}

function inferImageMimeType(url: string): string | null {
  const clean = url.split('?')[0].split('#')[0].toLowerCase();
  if (clean.endsWith('.png')) return 'image/png';
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.gif')) return 'image/gif';
  return null;
}

export function buildRssFeedXml(params: RssFeedParams): string {
  const {
    date,
    updatedAt,
    dailyHeadline,
    dailySummary,
    dailyItems,
    recentDailies,
    stacks = [],
    maxItems = 30,
  } = params;
  const baseUrl = (params.siteUrl?.trim() || DEFAULT_SITE_URL).replace(/\/+$/, '');
  const stackNameMap = new Map(stacks.map((s) => [s.id, s.name]));

  const lastBuildDateObj = new Date(updatedAt);
  const lastBuildMs = Number.isNaN(lastBuildDateObj.getTime())
    ? new Date(`${date}T00:00:00Z`).getTime()
    : lastBuildDateObj.getTime();
  const lastBuildDate = new Date(lastBuildMs).toUTCString();

  const channelDesc = `${dailyHeadline} — ${dailySummary}`;

  const feedEntries: Array<{ entryDate: string; item: RepoCardItem }> = [];
  const seenIds = new Set<string>();
  const sourceDailies: Array<{ date: string; items: RepoCardItem[] }> =
    recentDailies && recentDailies.length > 0
      ? recentDailies
      : [{ date, items: dailyItems }];

  for (const daily of sourceDailies) {
    for (const item of daily.items ?? []) {
      if (feedEntries.length >= maxItems) break;
      const dedupeKey = item.id.toLowerCase();
      if (seenIds.has(dedupeKey)) continue;
      seenIds.add(dedupeKey);
      feedEntries.push({ entryDate: daily.date || date, item });
    }
    if (feedEntries.length >= maxItems) break;
  }

  const itemXmls = feedEntries.map(({ entryDate, item }) => {
    const rawPubMs = new Date(`${entryDate}T00:00:00Z`).getTime();
    // Clamp pubDate so UTC+8 early morning runs never emit a future pubDate relative to lastBuildDate
    const pubDate = new Date(Math.min(rawPubMs, lastBuildMs)).toUTCString();
    const categoryLabel = stackNameMap.get(item.category) ?? item.category;
    const summaryText = (item.painPoint || item.desc || item.zhTitle).trim();
    const starText =
      item.starsDelta24h > 0
        ? `★ ${item.stars} (+${item.starsDelta24h}/24h)`
        : `★ ${item.stars}`;
    const metaParts = [starText];
    if (item.language) metaParts.push(item.language);
    if (item.highlights.length > 0) metaParts.push(item.highlights.join(' · '));
    const webReaderUrl = `${baseUrl}/#/repo/${item.id}`;
    const fullDescription = [
      `${item.id}: ${summaryText}`,
      metaParts.join(' | '),
      `GitWan Web 阅读: ${webReaderUrl}`,
    ].join('\n');

    const coverUrl = item.coverType !== 'poster' ? item.images?.[0] : undefined;
    const isSafeCover = Boolean(coverUrl && /^https:\/\//i.test(coverUrl));
    const coverMime = isSafeCover && coverUrl ? inferImageMimeType(coverUrl) : null;
    const mediaLines: string[] = [];
    if (isSafeCover && coverUrl) {
      mediaLines.push(`      <media:content url="${escapeXml(coverUrl)}" medium="image" />`);
      if (coverMime) {
        mediaLines.push(`      <enclosure url="${escapeXml(coverUrl)}" length="0" type="${coverMime}" />`);
      }
    }

    return [
      '    <item>',
      `      <title>${escapeXml(item.zhTitle)}</title>`,
      `      <link>${escapeXml(item.htmlUrl)}</link>`,
      `      <guid isPermaLink="false">${escapeXml(`gitwan:${entryDate}:${item.id}`)}</guid>`,
      `      <pubDate>${escapeXml(pubDate)}</pubDate>`,
      `      <category>${escapeXml(categoryLabel)}</category>`,
      `      <description>${escapeXml(fullDescription)}</description>`,
      ...mediaLines,
      '    </item>',
    ].join('\n');
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">',
    '  <channel>',
    '    <title>GitWan（极玩开源）每日开源早报</title>',
    `    <link>${escapeXml(baseUrl)}/</link>`,
    `    <description>${escapeXml(channelDesc)}</description>`,
    '    <language>zh-CN</language>',
    `    <lastBuildDate>${escapeXml(lastBuildDate)}</lastBuildDate>`,
    `    <atom:link href="${escapeXml(baseUrl)}/feed.xml" rel="self" type="application/rss+xml" />`,
    ...itemXmls,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}

export function buildSitemapXml(params: {
  siteUrl?: string;
  updatedAt: string;
  availableDailies: string[];
}): string {
  const baseUrl = (params.siteUrl?.trim() || DEFAULT_SITE_URL).replace(/\/+$/, '');
  const lastmod = params.updatedAt.slice(0, 10);
  const urls: Array<{ loc: string; lastmod: string; changefreq: string; priority: string }> = [
    { loc: `${baseUrl}/`, lastmod, changefreq: 'daily', priority: '1.0' },
    { loc: `${baseUrl}/feed.xml`, lastmod, changefreq: 'daily', priority: '0.8' },
  ];
  for (const d of params.availableDailies.slice(0, 14)) {
    urls.push({
      loc: `${baseUrl}/daily/${d}.json`,
      lastmod: d,
      changefreq: 'never',
      priority: '0.5',
    });
  }
  const body = urls
    .map((u) =>
      [
        '  <url>',
        `    <loc>${escapeXml(u.loc)}</loc>`,
        `    <lastmod>${escapeXml(u.lastmod)}</lastmod>`,
        `    <changefreq>${u.changefreq}</changefreq>`,
        `    <priority>${u.priority}</priority>`,
        '  </url>',
      ].join('\n'),
    )
    .join('\n');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    body,
    '</urlset>',
    '',
  ].join('\n');
}

export function pruneHistoryIndex(
  history: HistoryIndexJson,
  currentDate: string,
  retainDays = 30,
): HistoryIndexJson {
  const entries: HistoryIndexJson['entries'] = {};
  for (const [key, entry] of Object.entries(history.entries)) {
    const age = daysBetween(entry.lastFeaturedAt, currentDate);
    if (age <= retainDays) {
      entries[key] = entry;
    }
  }
  return {
    updatedAt: new Date().toISOString(),
    entries,
  };
}

export function selectDailyItems(
  pool: RepoCardItem[],
  history: HistoryIndexJson,
  currentDate: string,
  options: { targetCount?: number; cooldownDays?: number } = {},
): RepoCardItem[] {
  const targetCount = options.targetCount ?? 10;
  const cooldownDays = options.cooldownDays ?? 14;

  const eligible: Array<{ item: RepoCardItem; score: number }> = [];
  const cooledFallback: Array<{ item: RepoCardItem; age: number; score: number }> = [];

  for (const rawItem of pool) {
    const key = rawItem.id.toLowerCase();
    const prev = history.entries[key];
    let reFeatured = false;
    let cooledAge: number | null = null;

    if (prev) {
      const age = daysBetween(prev.lastFeaturedAt, currentDate);
      // age === 0 means re-running the same date; do not self-cooldown today's picks
      if (age > 0 && age < cooldownDays) {
        // Cooldown exemption: stars doubled (>= 2x) -> "热度再起"
        if (prev.starsAtFeatured > 0 && rawItem.stars >= prev.starsAtFeatured * 2) {
          reFeatured = true;
        } else {
          cooledAge = age;
        }
      }
    }

    const sourceBonus =
      rawItem.trendingSource === 'trending_daily'
        ? 30
        : rawItem.trendingSource === 'new_7d'
          ? 24
          : rawItem.trendingSource === 'trending_weekly'
            ? 18
            : rawItem.trendingSource === 'rising_30d'
              ? 14
              : 10;
    const deltaBonus = Math.min(25, Math.log10(1 + Math.max(0, rawItem.starsDelta24h)) * 9);
    const starBonus = Math.min(18, Math.log10(1 + Math.max(0, rawItem.stars)) * 3.5);
    const mediaBonus = rawItem.coverType === 'readme' ? 8 : rawItem.coverType === 'social' ? 5 : 0;
    const reFeatureBonus = reFeatured ? 10 : 0;
    const score = sourceBonus + deltaBonus + starBonus + mediaBonus + reFeatureBonus;

    if (cooledAge !== null) {
      cooledFallback.push({ item: rawItem, age: cooledAge, score });
      continue;
    }

    eligible.push({
      item: reFeatured ? { ...rawItem, reFeatured: true } : rawItem,
      score,
    });
  }

  eligible.sort((a, b) => b.score - a.score);

  // Pick with category diversity (at most 3 items per category & at most 1 awesome/link-list repo in first pass)
  const selected: RepoCardItem[] = [];
  const catCount = new Map<string, number>();
  let awesomeCount = 0;
  const isAwesomeList = (item: RepoCardItem) =>
    /^awesome[-_]/i.test(item.name) ||
    (!item.language && /\b(curated list|awesome list|resources list)\b/i.test(item.desc));

  for (const entry of eligible) {
    if (selected.length >= targetCount) break;
    const count = catCount.get(entry.item.category) ?? 0;
    if (count >= 3) continue;
    if (isAwesomeList(entry.item) && awesomeCount >= 1) continue;
    selected.push(entry.item);
    catCount.set(entry.item.category, count + 1);
    if (isAwesomeList(entry.item)) awesomeCount++;
  }

  // Second pass if fewer than targetCount (e.g. narrow candidate set)
  if (selected.length < targetCount) {
    const chosenIds = new Set(selected.map((i) => i.id.toLowerCase()));
    for (const entry of eligible) {
      if (selected.length >= targetCount) break;
      if (chosenIds.has(entry.item.id.toLowerCase())) continue;
      selected.push(entry.item);
      chosenIds.add(entry.item.id.toLowerCase());
    }
  }

  // Third pass fallback: prevent an empty daily (selected === 0) or an under-filled daily on a full-sized pool
  const minHealthyFloor =
    selected.length === 0
      ? Math.min(targetCount, pool.length)
      : pool.length >= 8
        ? Math.min(targetCount, 8)
        : 0;
  if (selected.length < minHealthyFloor && cooledFallback.length > 0) {
    const chosenIds = new Set(selected.map((i) => i.id.toLowerCase()));
    cooledFallback.sort((a, b) => (b.age !== a.age ? b.age - a.age : b.score - a.score));
    for (const entry of cooledFallback) {
      if (selected.length >= minHealthyFloor) break;
      if (chosenIds.has(entry.item.id.toLowerCase())) continue;
      selected.push(entry.item);
      chosenIds.add(entry.item.id.toLowerCase());
    }
  }

  return selected;
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function computeFeedRankScore(item: RepoCardItem): number {
  const velocityScore = Math.min(240, Math.sqrt(Math.max(0, item.starsDelta24h)) * 18);
  const starScore = Math.log10(1 + Math.max(0, item.stars)) * 65;
  const mediaBonus = item.coverType === 'readme' ? 45 : item.coverType === 'social' ? 28 : 0;
  const sourceBonus =
    item.trendingSource === 'trending_daily'
      ? 55
      : item.trendingSource === 'new_7d'
        ? 48
        : item.trendingSource === 'rising_30d'
          ? 36
          : item.trendingSource === 'trending_weekly'
            ? 30
            : 0;
  let freshnessBonus = 0;
  if (item.createdAt) {
    const createdMs = Date.parse(item.createdAt);
    if (Number.isFinite(createdMs)) {
      const ageDays = Math.max(0, (Date.now() - createdMs) / 86400000);
      if (ageDays <= 30) freshnessBonus = 32;
      else if (ageDays <= 120) freshnessBonus = 18;
    }
  }
  return velocityScore + starScore + mediaBonus + sourceBonus + freshnessBonus;
}

export function mergeRepoLists(
  incoming: RepoCardItem[],
  existing: RepoCardItem[],
  maxItems: number,
  options: { decayExistingDelta?: boolean; preferExistingOnConflict?: boolean } = {},
): RepoCardItem[] {
  const decayExistingDelta = options.decayExistingDelta ?? true;
  const preferExistingOnConflict = options.preferExistingOnConflict ?? false;
  const byId = new Map<string, RepoCardItem>();

  // Existing first (decay historical 24h delta so old trending spikes don't stay pinned forever)
  for (const item of existing) {
    const decayedDelta = decayExistingDelta
      ? Math.floor(Math.max(0, item.starsDelta24h) * 0.5)
      : item.starsDelta24h;
    byId.set(item.id.toLowerCase(), {
      ...item,
      starsDelta24h: decayedDelta,
    });
  }

  // Incoming overwrites with fresher stats while preserving valid prior AI enrichment and cover media
  for (const item of incoming) {
    const key = item.id.toLowerCase();
    const prev = byId.get(key);
    if (prev && preferExistingOnConflict) {
      continue;
    }
    let merged: RepoCardItem = item;

    if (prev?.aiEnriched && !merged.aiEnriched) {
      merged = {
        ...merged,
        zhTitle: prev.zhTitle,
        painPoint: prev.painPoint,
        highlights: prev.highlights,
        aiEnriched: true,
      };
    }

    if (
      prev &&
      merged.coverType === 'poster' &&
      prev.coverType !== 'poster' &&
      prev.images.length > 0
    ) {
      merged = {
        ...merged,
        images: prev.images,
        coverType: prev.coverType,
        aspectHint: prev.aspectHint,
      };
    }

    byId.set(key, merged);
  }

  return Array.from(byId.values())
    .sort((a, b) => computeFeedRankScore(b) - computeFeedRankScore(a))
    .slice(0, maxItems);
}

export interface BuildStaticParams {
  date: string;
  outDir: string;
  existingDir?: string;
  siteUrl?: string;
  stacks: StackConfig[];
  allItems: RepoCardItem[];
  dailyItems: RepoCardItem[];
  dailyHeadline: string;
  dailySummary: string;
  updatedHistory: HistoryIndexJson;
}

export function loadExistingHistory(existingDir?: string): HistoryIndexJson {
  if (existingDir) {
    const existing = readJsonSafe<HistoryIndexJson>(path.join(existingDir, 'history_index.json'));
    if (existing && existing.entries) {
      return existing;
    }
  }
  return { updatedAt: new Date().toISOString(), entries: {} };
}

export function loadExistingRepoSnapshots(existingDir?: string): {
  enrichedCache: Map<string, { zhTitle: string; painPoint: string; highlights: string[]; desc: string }>;
  priorStarsById: Map<string, number>;
} {
  const enrichedCache = new Map<
    string,
    { zhTitle: string; painPoint: string; highlights: string[]; desc: string }
  >();
  const priorStarsById = new Map<string, number>();
  if (!existingDir) return { enrichedCache, priorStarsById };

  const ingest = (items?: RepoCardItem[]) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item?.id) continue;
      const key = item.id.toLowerCase();
      if (typeof item.stars === 'number') {
        priorStarsById.set(key, Math.max(priorStarsById.get(key) ?? 0, item.stars));
      }
      if (item.aiEnriched && item.zhTitle?.trim()) {
        enrichedCache.set(key, {
          zhTitle: item.zhTitle,
          painPoint: item.painPoint || '',
          highlights: Array.isArray(item.highlights) ? item.highlights : [],
          desc: item.desc || '',
        });
      }
    }
  };

  const weeksDir = path.join(existingDir, 'feed', 'weeks');
  if (fs.existsSync(weeksDir)) {
    const weekFiles = fs
      .readdirSync(weeksDir)
      .filter((f) => /^\d{4}-W\d{2}\.json$/.test(f))
      .sort(); // oldest first so newest wins
    for (const f of weekFiles) {
      ingest(readJsonSafe<FeedWeekJson>(path.join(weeksDir, f))?.items);
    }
  }
  ingest(readJsonSafe<{ items?: RepoCardItem[] }>(path.join(existingDir, 'feed', 'latest.json'))?.items);
  return { enrichedCache, priorStarsById };
}

export function buildStaticSite(params: BuildStaticParams): ManifestJson {
  const {
    date,
    outDir,
    existingDir,
    siteUrl,
    stacks,
    allItems,
    dailyItems,
    dailyHeadline,
    dailySummary,
    updatedHistory,
  } = params;

  if (!isValidIsoDate(date)) {
    throw new Error(`Invalid pipeline date (expected valid YYYY-MM-DD): ${date}`);
  }

  const nowIso = new Date().toISOString();
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(path.join(outDir, 'daily'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'channels'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'feed', 'weeks'), { recursive: true });

  const existingManifest = existingDir
    ? readJsonSafe<ManifestJson>(path.join(existingDir, 'manifest.json'))
    : null;
  const existingLatestDaily = existingManifest?.latestDaily;
  const isBackfill = Boolean(
    existingLatestDaily && isValidIsoDate(existingLatestDaily) && daysBetween(date, existingLatestDaily) > 0,
  );
  const isSameDayRerun = Boolean(existingLatestDaily && existingLatestDaily === date);

  // 1. Copy previous daily/*.json (retain up to 90 days)
  const availableDailySet = new Set<string>([date]);
  if (existingDir && fs.existsSync(path.join(existingDir, 'daily'))) {
    for (const file of fs.readdirSync(path.join(existingDir, 'daily'))) {
      const match = file.match(/^(\d{4}-\d{2}-\d{2})\.json$/);
      if (!match) continue;
      const d = match[1];
      const anchorDate = isBackfill && existingLatestDaily ? existingLatestDaily : date;
      if (d !== date && daysBetween(d, anchorDate) <= 90) {
        fs.copyFileSync(path.join(existingDir, 'daily', file), path.join(outDir, 'daily', file));
        availableDailySet.add(d);
      }
    }
  }

  // Write today's daily briefing
  const dailyDoc: DailyJson = {
    date,
    headline: dailyHeadline,
    summary: dailySummary,
    items: dailyItems,
  };
  writeJson(path.join(outDir, 'daily', `${date}.json`), dailyDoc);

  // 2. Write history_index.json (30-day rolling index); protect newer entries during historical backfill
  const historyAnchorDate = isBackfill && existingLatestDaily ? existingLatestDaily : date;
  const nextHistory = pruneHistoryIndex(updatedHistory, historyAnchorDate, 30);
  if (!isBackfill) {
    for (const [key, entry] of Object.entries(nextHistory.entries)) {
      if (entry.lastFeaturedAt === date) {
        delete nextHistory.entries[key];
      }
    }
  }
  for (const item of dailyItems) {
    const key = item.id.toLowerCase();
    const existingEntry = nextHistory.entries[key];
    // During historical backfill, never overwrite a newer featured record with older stats
    if (isBackfill && existingEntry && daysBetween(date, existingEntry.lastFeaturedAt) > 0) {
      continue;
    }
    nextHistory.entries[key] = {
      id: item.id,
      lastFeaturedAt: date,
      starsAtFeatured: item.stars,
    };
  }
  writeJson(path.join(outDir, 'history_index.json'), nextHistory);

  // 3. Build channels/{stack}.json for all configured stacks
  const manifestStacks: ManifestJson['stacks'] = [];
  for (const stack of stacks) {
    const prevChannel = existingDir
      ? readJsonSafe<ChannelJson>(path.join(existingDir, 'channels', `${stack.id}.json`))
      : null;
    const incomingForStack = allItems.filter((i) => i.category === stack.id);
    const merged = mergeRepoLists(incomingForStack, prevChannel?.items ?? [], 60, {
      decayExistingDelta: !isSameDayRerun && !isBackfill,
      preferExistingOnConflict: isBackfill,
    });

    const channelDoc: ChannelJson = {
      id: stack.id,
      name: stack.name,
      updatedAt: nowIso,
      items: merged,
    };
    writeJson(path.join(outDir, 'channels', `${stack.id}.json`), channelDoc);
    manifestStacks.push({ id: stack.id, name: stack.name, count: merged.length });
  }

  // 4. Build 60-day rolling weekly shards: feed/weeks/YYYY-Www.json (retain latest 9 weeks)
  const currentWeek = getIsoWeek(date);
  const weekFiles = new Map<string, FeedWeekJson>();

  if (existingDir && fs.existsSync(path.join(existingDir, 'feed', 'weeks'))) {
    for (const file of fs.readdirSync(path.join(existingDir, 'feed', 'weeks'))) {
      const match = file.match(/^(\d{4}-W\d{2})\.json$/);
      if (!match) continue;
      const doc = readJsonSafe<FeedWeekJson>(path.join(existingDir, 'feed', 'weeks', file));
      if (doc && Array.isArray(doc.items)) {
        weekFiles.set(match[1], doc);
      }
    }
  }

  const prevCurrentWeek = weekFiles.get(currentWeek);
  const mergedWeekItems = mergeRepoLists(allItems, prevCurrentWeek?.items ?? [], 220, {
    decayExistingDelta: !isSameDayRerun && !isBackfill,
    preferExistingOnConflict: isBackfill,
  });
  weekFiles.set(currentWeek, {
    week: currentWeek,
    updatedAt: nowIso,
    items: mergedWeekItems,
  });

  // Sort weeks descending and keep latest 9 weeks (~60 days)
  const sortedWeeks = Array.from(weekFiles.keys()).sort().reverse().slice(0, 9);
  const selectedWeeksForLatest: FeedWeekJson[] = [];
  let collectedCount = 0;
  for (const weekKey of sortedWeeks) {
    const doc = weekFiles.get(weekKey)!;
    writeJson(path.join(outDir, 'feed', 'weeks', `${weekKey}.json`), doc);
    if (collectedCount < 100) {
      selectedWeeksForLatest.push(doc);
      collectedCount += doc.items.length;
    }
  }

  // Feed older weeks first, newest week last so fresher stats overwrite older shards
  const latestPool: RepoCardItem[] = [];
  for (const doc of selectedWeeksForLatest.reverse()) {
    latestPool.push(...doc.items);
  }

  // Convenience feed/latest.json snapshot
  const latestUnique = mergeRepoLists(latestPool, [], 80, { decayExistingDelta: false });
  writeJson(path.join(outDir, 'feed', 'latest.json'), {
    updatedAt: nowIso,
    count: latestUnique.length,
    items: latestUnique,
  });

  // 5. Write manifest.json (latestDaily always reflects the newest available date)
  const availableDailies = Array.from(availableDailySet).sort().reverse();
  const latestDaily = availableDailies[0] ?? date;
  const latestWeek = sortedWeeks[0] ?? currentWeek;
  const manifest: ManifestJson = {
    schemaVersion: 1,
    updatedAt: nowIso,
    latestDaily,
    availableDailies,
    feedWeeks: sortedWeeks,
    stacks: manifestStacks,
  };
  writeJson(path.join(outDir, 'manifest.json'), manifest);

  // 6. Write static RSS 2.0 feed (feed.xml) aggregating up to the latest 3 daily briefings
  const recentDailies: DailyJson[] = [];
  for (const d of availableDailies.slice(0, 3)) {
    const doc =
      d === date
        ? dailyDoc
        : readJsonSafe<DailyJson>(path.join(outDir, 'daily', `${d}.json`));
    if (doc && Array.isArray(doc.items) && doc.items.length > 0) {
      recentDailies.push(doc);
    }
  }
  const rssDailyDoc = recentDailies[0] ?? dailyDoc;
  const rssXml = buildRssFeedXml({
    date: rssDailyDoc.date,
    updatedAt: nowIso,
    siteUrl,
    dailyHeadline: rssDailyDoc.headline,
    dailySummary: rssDailyDoc.summary,
    dailyItems: rssDailyDoc.items,
    recentDailies,
    stacks,
  });
  fs.writeFileSync(path.join(outDir, 'feed.xml'), rssXml, 'utf8');

  // 6b. Write sitemap.xml for search engine discovery
  const sitemapXml = buildSitemapXml({
    siteUrl,
    updatedAt: nowIso,
    availableDailies,
  });
  fs.writeFileSync(path.join(outDir, 'sitemap.xml'), sitemapXml, 'utf8');

  // 7. GitHub Pages helper files
  fs.writeFileSync(path.join(outDir, '.nojekyll'), '', 'utf8');
  fs.writeFileSync(
    path.join(outDir, 'index.html'),
    `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>GitWan Data Feed</title>
  <style>
    body{font-family:system-ui,-apple-system,sans-serif;max-width:680px;margin:48px auto;padding:0 20px;background:#0d1117;color:#e6edf3;line-height:1.6}
    a{color:#58a6ff}code{background:#161b22;padding:2px 6px;border-radius:4px}
    .card{background:#161b22;border:1px solid #30363d;border-radius:12px;padding:20px;margin-top:20px}
  </style>
</head>
<body>
  <h1>GitWan（极玩开源）静态内容源</h1>
  <p>本站点由 GitHub Actions 自动生成并发布至 orphan <code>data</code> 分支，为 GitWan App 提供零服务器静态 JSON 数据。</p>
  <div class="card">
    <p>最新日报：<strong>${latestDaily}</strong></p>
    <p>更新时间：<code>${nowIso}</code></p>
    <ul>
      <li><a href="./manifest.json">manifest.json</a></li>
      <li><a href="./feed.xml">feed.xml (RSS)</a></li>
      <li><a href="./daily/${latestDaily}.json">daily/${latestDaily}.json</a></li>
      <li><a href="./feed/latest.json">feed/latest.json</a></li>
      <li><a href="./feed/weeks/${latestWeek}.json">feed/weeks/${latestWeek}.json</a></li>
    </ul>
  </div>
</body>
</html>
`,
    'utf8',
  );

  return manifest;
}

function validateRepoCardItem(item: RepoCardItem, context: string): void {
  if (!item.id || !item.owner || !item.name || !item.zhTitle?.trim() || !item.category) {
    throw new Error(`Invalid repo item in ${context}: ${JSON.stringify(item)}`);
  }
  if (!['readme', 'social', 'poster'].includes(item.coverType)) {
    throw new Error(`Invalid coverType in ${context} (${item.id}): ${item.coverType}`);
  }
  if (!Array.isArray(item.images)) {
    throw new Error(`Invalid images array in ${context} (${item.id})`);
  }
  if (item.images.some((img) => img.includes('opengraph.githubassets.com'))) {
    throw new Error(`Forbidden opengraph.githubassets.com image leaked in ${context} (${item.id})`);
  }
}

export function validateStaticBundle(outDir: string): void {
  const manifest = readJsonSafe<ManifestJson>(path.join(outDir, 'manifest.json'));
  if (!manifest) throw new Error('Missing or invalid manifest.json');
  if (manifest.schemaVersion !== 1) throw new Error(`Invalid schemaVersion: ${manifest.schemaVersion}`);
  if (!isValidIsoDate(manifest.latestDaily)) {
    throw new Error(`Invalid latestDaily: ${manifest.latestDaily}`);
  }
  if (!Array.isArray(manifest.availableDailies) || manifest.availableDailies.length === 0) {
    throw new Error('availableDailies must be non-empty');
  }
  if (!Array.isArray(manifest.feedWeeks) || manifest.feedWeeks.length === 0) {
    throw new Error('feedWeeks must be non-empty');
  }
  if (!Array.isArray(manifest.stacks) || manifest.stacks.length === 0) {
    throw new Error(`Expected at least 1 stack in manifest, got ${manifest.stacks?.length}`);
  }

  const daily = readJsonSafe<DailyJson>(path.join(outDir, 'daily', `${manifest.latestDaily}.json`));
  if (!daily) throw new Error(`Missing daily/${manifest.latestDaily}.json`);
  if (!daily.headline?.trim() || !daily.summary?.trim() || !Array.isArray(daily.items) || daily.items.length === 0) {
    throw new Error('Invalid or empty daily JSON structure');
  }
  for (const item of daily.items) {
    validateRepoCardItem(item, `daily/${manifest.latestDaily}.json`);
  }

  for (const stack of manifest.stacks) {
    const ch = readJsonSafe<ChannelJson>(path.join(outDir, 'channels', `${stack.id}.json`));
    if (!ch || ch.id !== stack.id || !Array.isArray(ch.items)) {
      throw new Error(`Invalid channel JSON for ${stack.id}`);
    }
    for (const item of ch.items) {
      validateRepoCardItem(item, `channels/${stack.id}.json`);
    }
  }

  for (const week of manifest.feedWeeks) {
    const wk = readJsonSafe<FeedWeekJson>(path.join(outDir, 'feed', 'weeks', `${week}.json`));
    if (!wk || wk.week !== week || !Array.isArray(wk.items)) {
      throw new Error(`Invalid feed week JSON for ${week}`);
    }
    for (const item of wk.items) {
      validateRepoCardItem(item, `feed/weeks/${week}.json`);
    }
  }

  const history = readJsonSafe<HistoryIndexJson>(path.join(outDir, 'history_index.json'));
  if (!history || typeof history.entries !== 'object') {
    throw new Error('Invalid history_index.json');
  }

  const latestFeed = readJsonSafe<{ count?: number; items?: RepoCardItem[] }>(
    path.join(outDir, 'feed', 'latest.json'),
  );
  if (!latestFeed || !Array.isArray(latestFeed.items)) {
    throw new Error('Invalid or missing feed/latest.json');
  }
  for (const item of latestFeed.items) {
    validateRepoCardItem(item, 'feed/latest.json');
  }

  const feedXmlPath = path.join(outDir, 'feed.xml');
  if (!fs.existsSync(feedXmlPath)) {
    throw new Error('Missing feed.xml');
  }
  const feedXml = fs.readFileSync(feedXmlPath, 'utf8').trim();
  if (!feedXml.startsWith('<?xml') || !feedXml.includes('<rss') || !feedXml.includes('<channel>')) {
    throw new Error('Invalid feed.xml: missing RSS 2.0 XML prolog, <rss>, or <channel>');
  }

  const sitemapPath = path.join(outDir, 'sitemap.xml');
  if (!fs.existsSync(sitemapPath)) {
    throw new Error('Missing sitemap.xml');
  }
  const sitemapXml = fs.readFileSync(sitemapPath, 'utf8').trim();
  if (!sitemapXml.startsWith('<?xml') || !sitemapXml.includes('<urlset')) {
    throw new Error('Invalid sitemap.xml: missing XML prolog or <urlset>');
  }
}
