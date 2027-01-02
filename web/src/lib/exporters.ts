import type { DailyBriefing, RepoItem } from '../types/gitwan';
import { formatCompactNumber, getLocalDateKey } from './constants';
import { isSafeHttpUrl } from './urlSafety';

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function normalizeRepoIds(repoIds: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of repoIds) {
    if (typeof raw !== 'string') continue;
    const clean = raw
      .trim()
      .replace(/^\/+|\/+$/g, '')
      .replace(/\.git$/i, '');
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(clean);
  }
  return out;
}

/**
 * Builds a standard OPML 2.0 subscription list for GitHub Releases Atom feeds.
 */
export function buildSubscriptionsOpml(
  repoIds: string[],
  options: {
    repoCache?: Record<string, RepoItem>;
    title?: string;
    dateCreated?: Date;
  } = {},
): string {
  const ids = normalizeRepoIds(repoIds);
  const title = options.title?.trim() || 'GitWan Release 订阅源';
  const dateCreated = (options.dateCreated ?? new Date()).toUTCString();
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    `    <title>${escapeXmlAttr(title)}</title>`,
    `    <dateCreated>${escapeXmlAttr(dateCreated)}</dateCreated>`,
    '  </head>',
    '  <body>',
  ];
  for (const id of ids) {
    const cached = options.repoCache?.[id.toLowerCase()];
    const displayName = cached?.zhTitle && cached.zhTitle !== id ? cached.zhTitle : id;
    const xmlUrl = `https://github.com/${id}/releases.atom`;
    const htmlUrl = `https://github.com/${id}`;
    lines.push(
      `    <outline text="${escapeXmlAttr(displayName)}" title="${escapeXmlAttr(displayName)}" type="rss" xmlUrl="${escapeXmlAttr(xmlUrl)}" htmlUrl="${escapeXmlAttr(htmlUrl)}" />`,
    );
  }
  lines.push('  </body>', '</opml>', '');
  return lines.join('\n');
}

function escapeMdLine(text: string): string {
  return text.replace(/\r?\n/g, ' ').trim();
}

/**
 * Builds a clean newsletter-ready Markdown digest for a daily briefing.
 */
export function buildDailyMarkdownDigest(
  briefing: DailyBriefing,
  dateOrOptions?: string | { date?: string },
): string {
  const date =
    (typeof dateOrOptions === 'string' ? dateOrOptions : dateOrOptions?.date) ||
    briefing.date ||
    getLocalDateKey();
  const items = Array.isArray(briefing.items) ? briefing.items : [];
  const lines: string[] = [
    `# GitWan 每日开源早报 · ${date}`,
    '',
    `> ${escapeMdLine(briefing.headline || '今日开源精选')}`,
    '',
    escapeMdLine(briefing.summary || ''),
    '',
    `## 本期精选（${items.length}）`,
    '',
  ];
  items.forEach((repo, idx) => {
    const safeUrl = isSafeHttpUrl(repo.htmlUrl)
      ? repo.htmlUrl
      : `https://github.com/${repo.id}`;
    const title = repo.zhTitle && repo.zhTitle !== repo.id ? repo.zhTitle : repo.name || repo.id;
    lines.push(`### ${idx + 1}. [${repo.id}](${safeUrl}) — ${escapeMdLine(title)}`);
    const meta: string[] = [`⭐ ${formatCompactNumber(repo.stars)}`];
    if (repo.starsDelta24h > 0) meta.push(`+${formatCompactNumber(repo.starsDelta24h)}/日`);
    if (repo.language) meta.push(repo.language);
    if (repo.license) meta.push(repo.license);
    lines.push(`- ${meta.join(' · ')}`);
    if (repo.painPoint && repo.painPoint !== repo.zhTitle) {
      lines.push(`- 痛点：${escapeMdLine(repo.painPoint)}`);
    }
    if (repo.highlights && repo.highlights.length > 0) {
      lines.push(`- 亮点：${repo.highlights.map(escapeMdLine).join('；')}`);
    }
    if (repo.topics && repo.topics.length > 0) {
      lines.push(`- 标签：${repo.topics.slice(0, 6).map((t) => `#${t}`).join(' ')}`);
    }
    lines.push('');
  });
  lines.push('---');
  lines.push('> 由 GitWan（极玩开源）生成 · 开源项目发现与沉浸阅读');
  lines.push('');
  return lines.join('\n');
}
