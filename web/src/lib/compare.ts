import type { RepoItem } from '../types/gitwan';
import { formatCompactNumber, formatRelativeDate } from './constants';
import { isSafeHttpUrl } from './urlSafety';

export const MAX_COMPARE_REPOS = 4;

export interface LicenseAssessment {
  label: string;
  tone: 'permissive' | 'copyleft' | 'weak-copyleft' | 'unknown';
  hint: string;
}

export interface ComparisonAnalysis {
  mostStarsId: string | null;
  fastestDeltaId: string | null;
  mostForksId: string | null;
  freshestPushId: string | null;
  sharedTopics: string[];
  uniqueTopicsById: Record<string, string[]>;
  licenseById: Record<string, LicenseAssessment>;
}

export function assessLicense(license?: string | null): LicenseAssessment {
  const raw = (license ?? '').trim();
  if (!raw || raw.toUpperCase() === 'NOASSERTION') {
    return { label: '未标明', tone: 'unknown', hint: '请查看仓库 LICENSE 文件确认授权' };
  }
  const upper = raw.toUpperCase();
  if (
    upper.includes('MIT') ||
    upper.includes('APACHE') ||
    upper.includes('BSD') ||
    upper.includes('ISC') ||
    upper.includes('UNLICENSE') ||
    upper.includes('CC0') ||
    upper.includes('ZLIB') ||
    upper.includes('BSL')
  ) {
    return { label: raw, tone: 'permissive', hint: '宽松协议 · 商用友好' };
  }
  if (upper.includes('AGPL') || (upper.includes('GPL') && !upper.includes('LGPL'))) {
    return { label: raw, tone: 'copyleft', hint: '强传染协议 · 商用需注意开源义务' };
  }
  if (upper.includes('LGPL') || upper.includes('MPL') || upper.includes('EPL') || upper.includes('CDDL')) {
    return { label: raw, tone: 'weak-copyleft', hint: '弱传染协议 · 修改本库需开源' };
  }
  return { label: raw, tone: 'unknown', hint: '自定义或特殊协议 · 请核对条款' };
}

export function analyzeRepoComparison(repos: RepoItem[]): ComparisonAnalysis {
  if (repos.length === 0) {
    return {
      mostStarsId: null,
      fastestDeltaId: null,
      mostForksId: null,
      freshestPushId: null,
      sharedTopics: [],
      uniqueTopicsById: {},
      licenseById: {},
    };
  }

  let mostStarsId: string | null = null;
  let maxStars = -1;
  let fastestDeltaId: string | null = null;
  let maxDelta = 0;
  let mostForksId: string | null = null;
  let maxForks = 0;
  let freshestPushId: string | null = null;
  let maxPushMs = 0;

  const topicFreq = new Map<string, number>();
  const licenseById: Record<string, LicenseAssessment> = {};

  for (const repo of repos) {
    if (repo.stars > maxStars) {
      maxStars = repo.stars;
      mostStarsId = repo.id;
    }
    if (repo.starsDelta24h > maxDelta) {
      maxDelta = repo.starsDelta24h;
      fastestDeltaId = repo.id;
    }
    const forks = repo.forks ?? 0;
    if (forks > maxForks) {
      maxForks = forks;
      mostForksId = repo.id;
    }
    if (repo.pushedAt) {
      const ms = Date.parse(repo.pushedAt);
      if (Number.isFinite(ms) && ms > maxPushMs) {
        maxPushMs = ms;
        freshestPushId = repo.id;
      }
    }

    const seenInRepo = new Set<string>();
    for (const rawTopic of repo.topics ?? []) {
      const t = rawTopic.trim().toLowerCase();
      if (!t || seenInRepo.has(t)) continue;
      seenInRepo.add(t);
      topicFreq.set(t, (topicFreq.get(t) ?? 0) + 1);
    }

    licenseById[repo.id] = assessLicense(repo.license);
  }

  const sharedSet = new Set<string>();
  const sharedTopics: string[] = [];
  for (const [topic, count] of topicFreq.entries()) {
    if (count >= 2) {
      sharedSet.add(topic);
      sharedTopics.push(topic);
    }
  }
  sharedTopics.sort();

  const uniqueTopicsById: Record<string, string[]> = {};
  for (const repo of repos) {
    const uniq: string[] = [];
    const seen = new Set<string>();
    for (const rawTopic of repo.topics ?? []) {
      const t = rawTopic.trim().toLowerCase();
      if (!t || seen.has(t) || sharedSet.has(t)) continue;
      seen.add(t);
      uniq.push(t);
    }
    uniqueTopicsById[repo.id] = uniq.slice(0, 6);
  }

  return {
    mostStarsId: repos.length > 1 && maxStars > 0 ? mostStarsId : null,
    fastestDeltaId: repos.length > 1 && maxDelta > 0 ? fastestDeltaId : null,
    mostForksId: repos.length > 1 && maxForks > 0 ? mostForksId : null,
    freshestPushId: repos.length > 1 && maxPushMs > 0 ? freshestPushId : null,
    sharedTopics,
    uniqueTopicsById,
    licenseById,
  };
}

function escapeMdCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim() || '—';
}

export function buildComparisonMarkdown(repos: RepoItem[]): string {
  if (repos.length === 0) return '';
  const analysis = analyzeRepoComparison(repos);
  const headers = [
    '维度',
    ...repos.map((r) => {
      const safeUrl = isSafeHttpUrl(r.htmlUrl) ? r.htmlUrl : `https://github.com/${r.id}`;
      return `[${r.id}](${safeUrl})`;
    }),
  ];
  const sep = ['---', ...repos.map(() => '---')];

  const rows: string[][] = [
    [
      'Stars',
      ...repos.map((r) => {
        const starText = `★ ${formatCompactNumber(r.stars)}`;
        const delta = r.starsDelta24h > 0 ? ` (+${formatCompactNumber(r.starsDelta24h)}/日)` : '';
        return `${starText}${delta}`;
      }),
    ],
    ['Forks', ...repos.map((r) => (r.forks ? formatCompactNumber(r.forks) : '—'))],
    ['主语言', ...repos.map((r) => r.language || '—')],
    [
      '开源协议',
      ...repos.map((r) => {
        const lic = analysis.licenseById[r.id];
        return lic ? `${lic.label} (${lic.hint})` : '—';
      }),
    ],
    ['最近活跃', ...repos.map((r) => (r.pushedAt ? formatRelativeDate(r.pushedAt) : '—'))],
    ['定位概要', ...repos.map((r) => r.zhTitle || r.desc || r.id)],
    ['解决痛点', ...repos.map((r) => r.painPoint || r.desc || '—')],
    [
      '核心亮点',
      ...repos.map((r) => (r.highlights && r.highlights.length > 0 ? r.highlights.join('；') : '—')),
    ],
    [
      '标签',
      ...repos.map((r) =>
        r.topics && r.topics.length > 0 ? r.topics.slice(0, 5).map((t) => `#${t}`).join(' ') : '—',
      ),
    ],
  ];

  const lines = [
    `# GitWan 开源项目对比矩阵 (${new Date().toISOString().slice(0, 10)})`,
    '',
    `| ${headers.map(escapeMdCell).join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(escapeMdCell).join(' | ')} |`),
    '',
    analysis.sharedTopics.length > 0
      ? `> 共同领域标签：${analysis.sharedTopics.map((t) => `#${t}`).join(' ')}`
      : '> 由 GitWan（极玩开源）对比台生成',
    '',
  ];
  return lines.join('\n');
}
