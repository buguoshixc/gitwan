import fs from 'node:fs';
import path from 'node:path';
import type {
  ChannelJson,
  DailyJson,
  FeedPoolJson,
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
  channelTitle?: string;
  channelDescription?: string;
  selfPath?: string;
}

function inferImageMimeType(url: string): string | null {
  const clean = url.split('?')[0].split('#')[0].toLowerCase();
  if (clean.endsWith('.png')) return 'image/png';
  if (clean.endsWith('.jpg') || clean.endsWith('.jpeg')) return 'image/jpeg';
  if (clean.endsWith('.webp')) return 'image/webp';
  if (clean.endsWith('.gif')) return 'image/gif';
  return null;
}

function escapeCdata(value: string): string {
  return value.replace(/]]>/g, ']]]]><![CDATA[>');
}

function getSafeCoverUrl(item: RepoCardItem): string | undefined {
  const coverUrl = item.coverType !== 'poster' ? item.images?.[0] : undefined;
  return coverUrl && /^https:\/\//i.test(coverUrl) ? coverUrl : undefined;
}

function renderItemContentHtml(
  item: RepoCardItem,
  baseUrl: string,
  stackNameMap: Map<string, string>,
): string {
  const parts: string[] = [];
  const coverUrl = getSafeCoverUrl(item);
  if (coverUrl) {
    parts.push(
      `<p><img src="${escapeXml(coverUrl)}" alt="${escapeXml(item.zhTitle)}" /></p>`,
    );
  }
  parts.push(`<h3>${escapeXml(item.zhTitle)}</h3>`);
  if (item.painPoint?.trim()) {
    parts.push(`<p>${escapeXml(item.painPoint.trim())}</p>`);
  }
  if (Array.isArray(item.highlights) && item.highlights.length > 0) {
    const listItems = item.highlights
      .filter((h) => typeof h === 'string' && h.trim().length > 0)
      .map((h) => `<li>${escapeXml(h.trim())}</li>`)
      .join('');
    if (listItems) parts.push(`<ul>${listItems}</ul>`);
  }
  const starText =
    item.starsDelta24h > 0
      ? `★ ${item.stars} (+${item.starsDelta24h}/24h)`
      : `★ ${item.stars}`;
  const metaParts = [starText];
  if (item.language) metaParts.push(item.language);
  if (item.license) metaParts.push(item.license);
  if (item.category) metaParts.push(stackNameMap.get(item.category) ?? item.category);
  parts.push(`<p>${escapeXml(metaParts.join(' · '))}</p>`);
  const webReaderUrl = `${baseUrl}/#/repo/${item.id}`;
  parts.push(
    `<p><a href="${escapeXml(item.htmlUrl)}">GitHub 仓库</a> · <a href="${escapeXml(webReaderUrl)}">GitWan Web 阅读</a></p>`,
  );
  return parts.join('\n');
}

function renderItemContentText(
  item: RepoCardItem,
  baseUrl: string,
  stackNameMap: Map<string, string>,
): string {
  const starText =
    item.starsDelta24h > 0
      ? `★ ${item.stars} (+${item.starsDelta24h}/24h)`
      : `★ ${item.stars}`;
  const metaParts = [starText];
  if (item.language) metaParts.push(item.language);
  if (item.license) metaParts.push(item.license);
  if (item.category) metaParts.push(stackNameMap.get(item.category) ?? item.category);
  const lines = [
    item.zhTitle,
    (item.painPoint || item.desc || '').trim(),
    ...(Array.isArray(item.highlights) ? item.highlights.map((h) => `• ${h}`) : []),
    metaParts.join(' · '),
    `GitHub: ${item.htmlUrl}`,
    `GitWan Web: ${baseUrl}/#/repo/${item.id}`,
  ].filter((line) => line.trim().length > 0);
  return lines.join('\n');
}

function collectFeedEntries(
  params: Pick<RssFeedParams, 'date' | 'dailyItems' | 'recentDailies' | 'maxItems'>,
): Array<{ entryDate: string; item: RepoCardItem }> {
  const { date, dailyItems, recentDailies } = params;
  const maxItems = params.maxItems ?? 30;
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
  return feedEntries;
}

export function buildRssFeedXml(params: RssFeedParams): string {
  const {
    date,
    updatedAt,
    dailyHeadline,
    dailySummary,
    stacks = [],
    maxItems = 30,
    channelTitle,
    channelDescription,
    selfPath = 'feed.xml',
  } = params;
  const baseUrl = (params.siteUrl?.trim() || DEFAULT_SITE_URL).replace(/\/+$/, '');
  const stackNameMap = new Map(stacks.map((s) => [s.id, s.name]));

  const lastBuildDateObj = new Date(updatedAt);
  const lastBuildMs = Number.isNaN(lastBuildDateObj.getTime())
    ? new Date(`${date}T00:00:00Z`).getTime()
    : lastBuildDateObj.getTime();
  const lastBuildDate = new Date(lastBuildMs).toUTCString();

  const channelDesc = `${dailyHeadline} — ${dailySummary}`;
  const feedEntries = collectFeedEntries({ ...params, maxItems });
  const normalizedSelfPath = selfPath.replace(/^\/+/, '');

  const itemXmls = feedEntries.map(({ entryDate, item }) => {
    const desiredPubMs = Date.parse(`${entryDate}T06:30:00+08:00`);
    const fallbackPubMs = Date.parse(`${entryDate}T00:00:00Z`);
    const targetPubMs = Number.isFinite(desiredPubMs) ? desiredPubMs : fallbackPubMs;
    // Deterministic UTC+8 morning timestamp, clamped only if it would be in the future relative to lastBuildDate
    const pubDate = new Date(Math.min(targetPubMs, lastBuildMs)).toUTCString();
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
      `      <content:encoded><![CDATA[${escapeCdata(renderItemContentHtml(item, baseUrl, stackNameMap))}]]></content:encoded>`,
      ...mediaLines,
      '    </item>',
    ].join('\n');
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/" xmlns:content="http://purl.org/rss/1.0/modules/content/">',
    '  <channel>',
    `    <title>${escapeXml(channelTitle ?? 'GitWan（极玩开源）每日开源早报')}</title>`,
    `    <link>${escapeXml(baseUrl)}/</link>`,
    `    <description>${escapeXml(channelDescription ?? channelDesc)}</description>`,
    '    <language>zh-CN</language>',
    `    <lastBuildDate>${escapeXml(lastBuildDate)}</lastBuildDate>`,
    `    <atom:link href="${escapeXml(baseUrl)}/${normalizedSelfPath}" rel="self" type="application/rss+xml" />`,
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
  latestDaily?: string;
}): string {
  const baseUrl = (params.siteUrl?.trim() || DEFAULT_SITE_URL).replace(/\/+$/, '');
  const updatedDate = params.updatedAt.slice(0, 10);
  const latestDaily =
    params.latestDaily && isValidIsoDate(params.latestDaily)
      ? params.latestDaily
      : undefined;
  const lastmod = latestDaily && latestDaily > updatedDate ? latestDaily : updatedDate;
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

export interface JsonFeedParams {
  date: string;
  siteUrl?: string;
  dailyHeadline: string;
  dailySummary: string;
  dailyItems: RepoCardItem[];
  recentDailies?: DailyJson[];
  stacks?: StackConfig[];
  maxItems?: number;
}

export function buildJsonFeed(params: JsonFeedParams): {
  version: string;
  title: string;
  home_page_url: string;
  feed_url: string;
  description: string;
  language: string;
  items: Array<Record<string, unknown>>;
} {
  const baseUrl = (params.siteUrl?.trim() || DEFAULT_SITE_URL).replace(/\/+$/, '');
  const stacks = params.stacks ?? [];
  const stackNameMap = new Map(stacks.map((s) => [s.id, s.name]));
  const maxItems = params.maxItems ?? 60;

  const entries: Array<{ entryDate: string; item: RepoCardItem }> = [];
  const sourceDailies: Array<{ date: string; items: RepoCardItem[] }> =
    params.recentDailies && params.recentDailies.length > 0
      ? params.recentDailies
      : [{ date: params.date, items: params.dailyItems }];
  for (const daily of sourceDailies) {
    for (const item of daily.items ?? []) {
      if (entries.length >= maxItems) break;
      entries.push({ entryDate: daily.date || params.date, item });
    }
    if (entries.length >= maxItems) break;
  }

  const items = entries.map(({ entryDate, item }) => {
    const webReaderUrl = `${baseUrl}/#/repo/${item.id}`;
    const tags = Array.from(
      new Set(
        [item.category, ...(Array.isArray(item.topics) ? item.topics : [])].filter(
          (tag): tag is string => typeof tag === 'string' && tag.trim().length > 0,
        ),
      ),
    );
    const image = Array.isArray(item.images) && item.images.length > 0 ? item.images[0] : undefined;
    const entry: Record<string, unknown> = {
      id: `gitwan:${entryDate}:${item.id}`,
      url: webReaderUrl,
      external_url: item.htmlUrl,
      title: item.zhTitle,
      content_html: renderItemContentHtml(item, baseUrl, stackNameMap),
      content_text: renderItemContentText(item, baseUrl, stackNameMap),
      date_published: `${entryDate}T06:30:00+08:00`,
      tags,
      authors: [{ name: item.owner }],
      _gitwan: {
        repoId: item.id,
        stars: item.stars,
        starsDelta24h: item.starsDelta24h,
        language: item.language,
        category: item.category,
      },
    };
    if (image) entry.image = image;
    return entry;
  });

  return {
    version: 'https://jsonfeed.org/version/1.1',
    title: 'GitWan（极玩开源）每日开源早报',
    home_page_url: `${baseUrl}/`,
    feed_url: `${baseUrl}/feed.json`,
    description: `${params.dailyHeadline} — ${params.dailySummary}`,
    language: 'zh-CN',
    items,
  };
}

export function buildOpmlXml(params: {
  siteUrl?: string;
  updatedAt: string;
  stacks: StackConfig[];
}): string {
  const baseUrl = (params.siteUrl?.trim() || DEFAULT_SITE_URL).replace(/\/+$/, '');
  const dateModified = (() => {
    const parsed = new Date(params.updatedAt);
    return Number.isFinite(parsed.getTime())
      ? parsed.toUTCString()
      : new Date(`${params.updatedAt.slice(0, 10)}T00:00:00Z`).toUTCString();
  })();
  const lines = [
    `    <outline text="GitWan（极玩开源）每日开源早报" title="GitWan（极玩开源）每日开源早报" type="rss" xmlUrl="${escapeXml(`${baseUrl}/feed.xml`)}" htmlUrl="${escapeXml(`${baseUrl}/`)}" />`,
    ...params.stacks.map(
      (stack) =>
        `    <outline text="${escapeXml(stack.name)}" title="${escapeXml(stack.name)}" type="rss" xmlUrl="${escapeXml(`${baseUrl}/channels/${stack.id}.xml`)}" htmlUrl="${escapeXml(`${baseUrl}/#/channel/${stack.id}`)}" />`,
    ),
  ];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    '    <title>GitWan（极玩开源）订阅源</title>',
    `    <dateModified>${escapeXml(dateModified)}</dateModified>`,
    '  </head>',
    '  <body>',
    ...lines,
    '  </body>',
    '</opml>',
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

function resolveReferenceMs(referenceDate?: string | number): number {
  if (typeof referenceDate === 'number' && Number.isFinite(referenceDate)) {
    return referenceDate;
  }
  if (typeof referenceDate === 'string') {
    if (isValidIsoDate(referenceDate)) {
      return Date.parse(`${referenceDate}T00:00:00Z`);
    }
    const parsed = Date.parse(referenceDate);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

export function computeFeedRankScore(
  item: RepoCardItem,
  referenceDate: string | number = Date.now(),
): number {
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
      const referenceMs = resolveReferenceMs(referenceDate);
      const ageDays = Math.max(0, (referenceMs - createdMs) / 86400000);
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
  options: {
    decayExistingDelta?: boolean;
    preferExistingOnConflict?: boolean;
    isSameDayRerun?: boolean;
    referenceDate?: string;
    date?: string;
  } = {},
): RepoCardItem[] {
  const isSameDayRerun = options.isSameDayRerun ?? false;
  const decayExistingDelta = isSameDayRerun ? false : (options.decayExistingDelta ?? true);
  const preferExistingOnConflict = options.preferExistingOnConflict ?? false;
  const referenceDate = options.referenceDate ?? options.date;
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

    if (
      prev &&
      isSameDayRerun &&
      merged.starsDelta24h === 0 &&
      prev.starsDelta24h > 0
    ) {
      merged = { ...merged, starsDelta24h: prev.starsDelta24h };
    }

    if (prev) {
      const metadataPatch: Partial<RepoCardItem> = {};
      if (merged.homepage === undefined && prev.homepage !== undefined) {
        metadataPatch.homepage = prev.homepage;
      }
      if (merged.openIssues === undefined && prev.openIssues !== undefined) {
        metadataPatch.openIssues = prev.openIssues;
      }
      if (merged.ownerType === undefined && prev.ownerType !== undefined) {
        metadataPatch.ownerType = prev.ownerType;
      }
      if (Object.keys(metadataPatch).length > 0) {
        merged = { ...merged, ...metadataPatch };
      }
    }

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
    .sort((a, b) => {
      const scoreDiff = computeFeedRankScore(b, referenceDate) - computeFeedRankScore(a, referenceDate);
      return scoreDiff !== 0 ? scoreDiff : a.id.localeCompare(b.id);
    })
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

export interface PriorRepoSnapshot {
  stars: number;
  updatedAt: string;
  starsDelta24h: number;
}

export function loadExistingRepoSnapshots(existingDir?: string): {
  enrichedCache: Map<string, { zhTitle: string; painPoint: string; highlights: string[]; desc: string }>;
  priorStarsById: Map<string, number>;
  priorSnapshotsById: Map<string, PriorRepoSnapshot>;
} {
  const enrichedCache = new Map<
    string,
    { zhTitle: string; painPoint: string; highlights: string[]; desc: string }
  >();
  const priorStarsById = new Map<string, number>();
  const priorSnapshotsById = new Map<string, PriorRepoSnapshot>();
  if (!existingDir) return { enrichedCache, priorStarsById, priorSnapshotsById };

  const ingest = (items: RepoCardItem[] | undefined, snapshotUpdatedAt: string) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item?.id) continue;
      const key = item.id.toLowerCase();
      if (typeof item.stars === 'number') {
        priorStarsById.set(key, Math.max(priorStarsById.get(key) ?? 0, item.stars));
        const snapshot: PriorRepoSnapshot = {
          stars: item.stars,
          updatedAt: snapshotUpdatedAt,
          starsDelta24h: Math.max(0, item.starsDelta24h ?? 0),
        };
        const prevSnapshot = priorSnapshotsById.get(key);
        if (!prevSnapshot) {
          priorSnapshotsById.set(key, snapshot);
        } else {
          const prevMs = Date.parse(prevSnapshot.updatedAt);
          const nextMs = Date.parse(snapshot.updatedAt);
          const nextIsNewer =
            Number.isFinite(nextMs) &&
            (!Number.isFinite(prevMs) ||
              nextMs > prevMs ||
              (nextMs === prevMs &&
                (snapshot.stars > prevSnapshot.stars ||
                  (snapshot.stars === prevSnapshot.stars &&
                    snapshot.starsDelta24h > prevSnapshot.starsDelta24h))));
          if (nextIsNewer) {
            priorSnapshotsById.set(key, snapshot);
          }
        }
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

  const sources: Array<{ updatedAt: string; items?: RepoCardItem[] }> = [];

  const weeksDir = path.join(existingDir, 'feed', 'weeks');
  if (fs.existsSync(weeksDir)) {
    const weekFiles = fs
      .readdirSync(weeksDir)
      .filter((f) => /^\d{4}-W\d{2}\.json$/.test(f))
      .sort(); // oldest first so newest wins
    for (const f of weekFiles) {
      const doc = readJsonSafe<FeedWeekJson>(path.join(weeksDir, f));
      if (doc) {
        sources.push({ updatedAt: doc.updatedAt ?? '', items: doc.items });
      }
    }
  }

  const latestFeed = readJsonSafe<{ updatedAt?: string; items?: RepoCardItem[] }>(
    path.join(existingDir, 'feed', 'latest.json'),
  );
  if (latestFeed) {
    sources.push({ updatedAt: latestFeed.updatedAt ?? '', items: latestFeed.items });
  }

  const channelsDir = path.join(existingDir, 'channels');
  if (fs.existsSync(channelsDir)) {
    const channelFiles = fs
      .readdirSync(channelsDir)
      .filter((f) => f.endsWith('.json'))
      .sort();
    for (const f of channelFiles) {
      const doc = readJsonSafe<ChannelJson>(path.join(channelsDir, f));
      if (doc) {
        sources.push({ updatedAt: doc.updatedAt ?? '', items: doc.items });
      }
    }
  }

  const dailyDir = path.join(existingDir, 'daily');
  if (fs.existsSync(dailyDir)) {
    const dailyFiles = fs
      .readdirSync(dailyDir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort()
      .reverse()
      .slice(0, 30);
    for (const f of dailyFiles) {
      const date = f.slice(0, 10);
      const doc = readJsonSafe<DailyJson>(path.join(dailyDir, f));
      if (doc) {
        sources.push({ updatedAt: `${date}T06:30:00+08:00`, items: doc.items });
      }
    }
  }

  sources.sort((a, b) => {
    const aMs = Date.parse(a.updatedAt);
    const bMs = Date.parse(b.updatedAt);
    if (Number.isFinite(aMs) && Number.isFinite(bMs)) return aMs - bMs;
    if (Number.isFinite(aMs)) return 1;
    if (Number.isFinite(bMs)) return -1;
    return 0;
  });
  for (const source of sources) {
    ingest(source.items, source.updatedAt);
  }

  return { enrichedCache, priorStarsById, priorSnapshotsById };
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
  const channelDocs = new Map<string, ChannelJson>();
  for (const stack of stacks) {
    const prevChannel = existingDir
      ? readJsonSafe<ChannelJson>(path.join(existingDir, 'channels', `${stack.id}.json`))
      : null;
    const incomingForStack = allItems.filter((i) => i.category === stack.id);
    const merged = mergeRepoLists(incomingForStack, prevChannel?.items ?? [], 60, {
      decayExistingDelta: !isSameDayRerun && !isBackfill,
      preferExistingOnConflict: isBackfill,
      isSameDayRerun,
      referenceDate: date,
    });

    const channelDoc: ChannelJson = {
      id: stack.id,
      name: stack.name,
      updatedAt: nowIso,
      items: merged,
    };
    writeJson(path.join(outDir, 'channels', `${stack.id}.json`), channelDoc);
    channelDocs.set(stack.id, channelDoc);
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
    isSameDayRerun,
    referenceDate: date,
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
  const latestUnique = mergeRepoLists(latestPool, [], 80, {
    decayExistingDelta: false,
    referenceDate: date,
  });
  writeJson(path.join(outDir, 'feed', 'latest.json'), {
    updatedAt: nowIso,
    count: latestUnique.length,
    items: latestUnique,
  });

  // 4b. Single-request compact rolling pool across all active weekly shards (newest shard + AI enrichment preferred)
  const poolById = new Map<string, RepoCardItem>();
  for (const weekKey of [...sortedWeeks].reverse()) {
    const doc = weekFiles.get(weekKey);
    if (!doc) continue;
    for (const item of doc.items) {
      const key = item.id.toLowerCase();
      const prev = poolById.get(key);
      if (!prev) {
        poolById.set(key, item);
        continue;
      }
      let merged: RepoCardItem = item;
      if (prev.aiEnriched && !merged.aiEnriched) {
        merged = {
          ...merged,
          zhTitle: prev.zhTitle,
          painPoint: prev.painPoint,
          highlights: prev.highlights,
          aiEnriched: true,
        };
      }
      if (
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
      const metadataPatch: Partial<RepoCardItem> = {};
      if (merged.homepage === undefined && prev.homepage !== undefined) {
        metadataPatch.homepage = prev.homepage;
      }
      if (merged.openIssues === undefined && prev.openIssues !== undefined) {
        metadataPatch.openIssues = prev.openIssues;
      }
      if (merged.ownerType === undefined && prev.ownerType !== undefined) {
        metadataPatch.ownerType = prev.ownerType;
      }
      if (Object.keys(metadataPatch).length > 0) {
        merged = { ...merged, ...metadataPatch };
      }
      poolById.set(key, merged);
    }
  }
  const poolItems = Array.from(poolById.values())
    .sort((a, b) => {
      const scoreDiff = computeFeedRankScore(b, date) - computeFeedRankScore(a, date);
      return scoreDiff !== 0 ? scoreDiff : a.id.localeCompare(b.id);
    })
    .slice(0, 600);
  const poolDoc: FeedPoolJson = {
    schemaVersion: 1,
    updatedAt: nowIso,
    count: poolItems.length,
    items: poolItems,
  };
  writeJson(path.join(outDir, 'feed', 'pool.json'), poolDoc);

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
    poolPath: 'feed/pool.json',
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

  // 6a. Write JSON Feed 1.1 (feed.json) containing recent 3 days of featured items
  const jsonFeed = buildJsonFeed({
    date: rssDailyDoc.date,
    siteUrl,
    dailyHeadline: rssDailyDoc.headline,
    dailySummary: rssDailyDoc.summary,
    dailyItems: rssDailyDoc.items,
    recentDailies,
    stacks,
  });
  writeJson(path.join(outDir, 'feed.json'), jsonFeed);

  // 6b. Write per-stack RSS 2.0 feeds (channels/{stack.id}.xml, top 25 items per stack)
  for (const stack of stacks) {
    const channelDoc = channelDocs.get(stack.id);
    if (!channelDoc) continue;
    const stackFeedXml = buildRssFeedXml({
      date: latestDaily,
      updatedAt: nowIso,
      siteUrl,
      dailyHeadline: `${stack.name} · 精选开源项目`,
      dailySummary: stack.description || `${stack.name} 技术栈每日精选`,
      dailyItems: channelDoc.items.slice(0, 25),
      stacks,
      maxItems: 25,
      channelTitle: `GitWan（极玩开源）${stack.name}频道`,
      channelDescription: `${stack.name} 技术栈每日精选开源项目（${latestDaily}）`,
      selfPath: `channels/${stack.id}.xml`,
    });
    fs.writeFileSync(path.join(outDir, 'channels', `${stack.id}.xml`), stackFeedXml, 'utf8');
  }

  // 6c. Write OPML 2.0 subscription list (feeds.opml) for main feed + all stack feeds
  const opmlXml = buildOpmlXml({ siteUrl, updatedAt: nowIso, stacks });
  fs.writeFileSync(path.join(outDir, 'feeds.opml'), opmlXml, 'utf8');

  // 6b. Write sitemap.xml for search engine discovery
  const sitemapXml = buildSitemapXml({
    siteUrl,
    updatedAt: nowIso,
    availableDailies,
    latestDaily,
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
      <li><a href="./feed.json">feed.json (JSON Feed 1.1)</a></li>
      <li><a href="./feeds.opml">feeds.opml (OPML)</a></li>
      <li><a href="./feed/pool.json">feed/pool.json</a></li>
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
  if (typeof item.htmlUrl !== 'string' || !/^https:\/\//i.test(item.htmlUrl)) {
    throw new Error(`Invalid htmlUrl (must be https://) in ${context} (${item.id})`);
  }
  if (!['readme', 'social', 'poster'].includes(item.coverType)) {
    throw new Error(`Invalid coverType in ${context} (${item.id}): ${item.coverType}`);
  }
  if (!Array.isArray(item.images)) {
    throw new Error(`Invalid images array in ${context} (${item.id})`);
  }
  for (const img of item.images) {
    if (typeof img !== 'string' || !/^https:\/\//i.test(img)) {
      throw new Error(`Invalid image URL (must be https://) in ${context} (${item.id}): ${String(img)}`);
    }
  }
  if (item.images.some((img) => img.includes('opengraph.githubassets.com'))) {
    throw new Error(`Forbidden opengraph.githubassets.com image leaked in ${context} (${item.id})`);
  }
  if (item.coverType !== 'poster' && item.images.length === 0) {
    throw new Error(`Missing images for non-poster coverType in ${context} (${item.id})`);
  }
}

export function validateStaticBundle(outDir: string, targetDate?: string): void {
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

  const dailiesToValidate = new Set<string>();
  for (const d of manifest.availableDailies) {
    if (isValidIsoDate(d)) dailiesToValidate.add(d);
  }
  dailiesToValidate.add(manifest.latestDaily);
  if (targetDate && isValidIsoDate(targetDate)) dailiesToValidate.add(targetDate);
  for (const d of dailiesToValidate) {
    const daily = readJsonSafe<DailyJson>(path.join(outDir, 'daily', `${d}.json`));
    if (!daily) throw new Error(`Missing daily/${d}.json`);
    if (
      !daily.headline?.trim() ||
      !daily.summary?.trim() ||
      !Array.isArray(daily.items) ||
      daily.items.length === 0
    ) {
      throw new Error(`Invalid or empty daily JSON structure (${d})`);
    }
    for (const item of daily.items) {
      validateRepoCardItem(item, `daily/${d}.json`);
    }
  }

  for (const stack of manifest.stacks) {
    const ch = readJsonSafe<ChannelJson>(path.join(outDir, 'channels', `${stack.id}.json`));
    if (!ch || ch.id !== stack.id || !Array.isArray(ch.items)) {
      throw new Error(`Invalid channel JSON for ${stack.id}`);
    }
    for (const item of ch.items) {
      validateRepoCardItem(item, `channels/${stack.id}.json`);
    }
    const stackFeedPath = path.join(outDir, 'channels', `${stack.id}.xml`);
    if (!fs.existsSync(stackFeedPath)) {
      throw new Error(`Missing channels/${stack.id}.xml`);
    }
    const stackFeedXml = fs.readFileSync(stackFeedPath, 'utf8').trim();
    if (
      !stackFeedXml.startsWith('<?xml') ||
      !stackFeedXml.includes('<rss') ||
      !stackFeedXml.includes('<channel>')
    ) {
      throw new Error(`Invalid channels/${stack.id}.xml: missing RSS 2.0 structure`);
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

  const poolPath = manifest.poolPath ?? 'feed/pool.json';
  const poolDoc = readJsonSafe<FeedPoolJson>(path.join(outDir, poolPath));
  if (
    !poolDoc ||
    poolDoc.schemaVersion !== 1 ||
    !Array.isArray(poolDoc.items) ||
    typeof poolDoc.count !== 'number' ||
    poolDoc.count !== poolDoc.items.length
  ) {
    throw new Error('Invalid or missing feed/pool.json');
  }
  for (const item of poolDoc.items) {
    validateRepoCardItem(item, poolPath);
  }

  const feedXmlPath = path.join(outDir, 'feed.xml');
  if (!fs.existsSync(feedXmlPath)) {
    throw new Error('Missing feed.xml');
  }
  const feedXml = fs.readFileSync(feedXmlPath, 'utf8').trim();
  if (!feedXml.startsWith('<?xml') || !feedXml.includes('<rss') || !feedXml.includes('<channel>')) {
    throw new Error('Invalid feed.xml: missing RSS 2.0 XML prolog, <rss>, or <channel>');
  }

  const jsonFeed = readJsonSafe<{
    version?: string;
    title?: string;
    items?: Array<Record<string, unknown>>;
  }>(path.join(outDir, 'feed.json'));
  if (
    !jsonFeed ||
    jsonFeed.version !== 'https://jsonfeed.org/version/1.1' ||
    !jsonFeed.title?.trim() ||
    !Array.isArray(jsonFeed.items)
  ) {
    throw new Error('Invalid or missing feed.json (JSON Feed 1.1)');
  }
  if (jsonFeed.items.length === 0) {
    throw new Error('Invalid feed.json: items must be non-empty');
  }
  for (const entry of jsonFeed.items) {
    if (
      !entry ||
      typeof entry.id !== 'string' ||
      !entry.id.trim() ||
      typeof entry.url !== 'string' ||
      !/^https:\/\//i.test(entry.url) ||
      typeof entry.title !== 'string' ||
      !entry.title.trim() ||
      typeof entry.content_html !== 'string' ||
      !entry.content_html.trim() ||
      typeof entry.date_published !== 'string' ||
      !entry.date_published.trim()
    ) {
      throw new Error('Invalid item in feed.json');
    }
    if (
      entry.external_url !== undefined &&
      (typeof entry.external_url !== 'string' || !/^https:\/\//i.test(entry.external_url))
    ) {
      throw new Error('Invalid external_url in feed.json');
    }
    if (
      entry.image !== undefined &&
      (typeof entry.image !== 'string' || !/^https:\/\//i.test(entry.image))
    ) {
      throw new Error('Invalid image in feed.json');
    }
  }

  const opmlPath = path.join(outDir, 'feeds.opml');
  if (!fs.existsSync(opmlPath)) {
    throw new Error('Missing feeds.opml');
  }
  const opmlXml = fs.readFileSync(opmlPath, 'utf8').trim();
  if (
    !opmlXml.startsWith('<?xml') ||
    !opmlXml.includes('<opml') ||
    !opmlXml.includes('</opml>') ||
    !opmlXml.includes('<outline')
  ) {
    throw new Error('Invalid feeds.opml: missing OPML 2.0 XML structure');
  }
  const outlineCount = (opmlXml.match(/<outline\b/g) ?? []).length;
  if (outlineCount < 1 + manifest.stacks.length) {
    throw new Error('Invalid feeds.opml: missing feed outlines');
  }
  if (!opmlXml.includes('/feed.xml')) {
    throw new Error('Invalid feeds.opml: missing main feed.xml outline');
  }
  for (const stack of manifest.stacks) {
    if (!opmlXml.includes(`/channels/${stack.id}.xml`)) {
      throw new Error(`Invalid feeds.opml: missing channel outline for ${stack.id}`);
    }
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
