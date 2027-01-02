import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildStaticSite,
  isValidIsoDate,
  loadExistingHistory,
  loadExistingRepoSnapshots,
  selectDailyItems,
  validateStaticBundle,
} from './build_static.js';
import {
  enrichCandidatesBatch,
  generateDailySummary,
  resolveLlmProvider,
} from './enrich_ai.js';
import { resolveCoverMedia } from './extract_media.js';
import { fetchGitHubCandidates } from './fetch_github.js';
import type { RepoCardItem, StackConfig } from './types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function parseCliArgs(argv: string[]) {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx > 2) {
        args[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
        continue;
      }
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args[key] = next;
        i++;
      } else {
        args[key] = 'true';
      }
    }
  }
  return args;
}

function getTodayUtc8(): string {
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  return now.toISOString().slice(0, 10);
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const date = (args.date || process.env.PIPELINE_DATE || getTodayUtc8()).trim();
  if (!isValidIsoDate(date)) {
    throw new Error(`Invalid target date "${date}" (expected valid YYYY-MM-DD calendar date).`);
  }
  const outDir = path.resolve(args['out-dir'] || process.env.PIPELINE_OUT_DIR || path.join(__dirname, '..', 'out'));
  const existingDir = args['existing-dir'] || process.env.PIPELINE_EXISTING_DIR;
  const siteUrl = args['site-url'] || process.env.PIPELINE_SITE_URL;
  const maxPerSearch = parsePositiveInt(args['max-per-search'] || process.env.PIPELINE_MAX_PER_SEARCH, 15);
  const maxTotal = parsePositiveInt(args['max-total'] || process.env.PIPELINE_MAX_TOTAL, 90);
  const skipSocialFetch = args['skip-social'] === 'true' || process.env.PIPELINE_SKIP_SOCIAL === '1';

  const stacksPath = path.resolve(__dirname, '..', 'config', 'stacks.json');
  const stacks = JSON.parse(fs.readFileSync(stacksPath, 'utf8')) as StackConfig[];

  console.log(`[pipeline] Starting GitWan daily pipeline for ${date}`);
  console.log(`[pipeline] Output dir: ${outDir}`);
  if (existingDir) {
    console.log(`[pipeline] Merging existing data from: ${existingDir}`);
  }

  const { enrichedCache, priorStarsById, priorSnapshotsById } =
    loadExistingRepoSnapshots(existingDir);

  // 1. Hybrid candidate fetching
  const candidates = await fetchGitHubCandidates(stacks, {
    maxPerSearch,
    maxTotalCandidates: maxTotal,
    referenceDate: date,
    priorStarsById,
    priorSnapshotsById,
  });

  if (candidates.length === 0) {
    throw new Error('Fetched 0 repository candidates from GitHub; aborting to avoid empty publish.');
  }

  // 2. Three-tier cover media extraction
  console.log(`[pipeline] Resolving 3-tier cover media for ${candidates.length} candidates...`);
  const mediaMap = new Map<
    string,
    { images: string[]; coverType: RepoCardItem['coverType']; aspectHint: number }
  >();

  // Process in bounded batches of 6
  for (let i = 0; i < candidates.length; i += 6) {
    const slice = candidates.slice(i, i + 6);
    await Promise.all(
      slice.map(async (cand) => {
        const media = await resolveCoverMedia(cand, { skipSocialFetch });
        mediaMap.set(cand.id.toLowerCase(), media);
      }),
    );
  }

  // 3. Zero-cost LLM batch enrichment (incremental cache + auto fallback if unavailable)
  const provider = resolveLlmProvider();
  console.log(`[pipeline] LLM Provider: ${provider.name}${provider.model ? ` (${provider.model})` : ''}`);
  if (provider.name === 'fallback') {
    console.warn(
      '[pipeline] Notice: LLM_API_KEY is not configured; using metadata fallback mode (configure LLM_API_KEY / LLM_BASE_URL / LLM_MODEL secrets for AI Chinese curation).',
    );
  }
  let llmCircuitBroken = false;
  const enrichedMap = await enrichCandidatesBatch(candidates, provider, 8, {
    existingCache: enrichedCache,
    onCircuitBreak: () => {
      llmCircuitBroken = true;
    },
  });

  // Assemble RepoCardItem list
  const allItems: RepoCardItem[] = candidates.map((c) => {
    const key = c.id.toLowerCase();
    const media = mediaMap.get(key) ?? {
      images: [],
      coverType: 'poster' as const,
      aspectHint: 1.0,
    };
    const enriched = enrichedMap.get(key)!;
    return {
      id: c.id,
      name: c.name,
      owner: c.owner,
      avatarUrl: c.avatarUrl,
      defaultBranch: c.defaultBranch,
      stars: c.stars,
      starsDelta24h: c.starsDelta24h,
      forks: c.forks,
      language: c.language,
      license: c.license,
      topics: c.topics,
      category: c.category,
      zhTitle: enriched.zhTitle,
      painPoint: enriched.painPoint,
      highlights: enriched.highlights,
      desc: c.desc,
      images: media.images,
      coverType: media.coverType,
      aspectHint: media.aspectHint,
      htmlUrl: c.htmlUrl,
      homepage: c.homepage,
      openIssues: c.openIssues,
      ownerType: c.ownerType,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      pushedAt: c.pushedAt,
      trendingSource: c.trendingSource,
      aiEnriched: enriched.aiEnriched,
    };
  });

  // 4. 14-day cooldown daily selection + Daily briefing synthesis
  const history = loadExistingHistory(existingDir);
  const dailyItems = selectDailyItems(allItems, history, date, {
    targetCount: Math.min(10, Math.max(8, allItems.length)),
    cooldownDays: 14,
  });

  const summaryProvider = llmCircuitBroken
    ? { name: 'fallback' as const, endpoint: '', apiKey: '', model: '' }
    : provider;
  const { headline, summary } = await generateDailySummary(date, dailyItems, stacks, summaryProvider);

  // 5. Build static JSON site + RSS feed + validate schema
  const manifest = buildStaticSite({
    date,
    outDir,
    existingDir,
    siteUrl,
    stacks,
    allItems,
    dailyItems,
    dailyHeadline: headline,
    dailySummary: summary,
    updatedHistory: history,
  });

  validateStaticBundle(outDir, date);

  const mediaStats = allItems.reduce(
    (acc, item) => {
      acc[item.coverType]++;
      return acc;
    },
    { readme: 0, social: 0, poster: 0 },
  );

  const aiEnrichedCount = allItems.filter((item) => item.aiEnriched).length;
  console.log(`[pipeline] Done! Manifest latestDaily=${manifest.latestDaily}`);
  console.log(
    `[pipeline] Daily items: ${dailyItems.length}, Total items: ${allItems.length}, AI enriched: ${aiEnrichedCount}/${allItems.length}`,
  );
  console.log(
    `[pipeline] Media breakdown: readme=${mediaStats.readme}, social=${mediaStats.social}, poster=${mediaStats.poster}`,
  );
  console.log(`[pipeline] Stacks:`, manifest.stacks.map((s) => `${s.id}:${s.count}`).join(', '));

  const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY?.trim();
  if (stepSummaryPath) {
    const lines = [
      `## GitWan Daily Pipeline (${manifest.latestDaily})`,
      `- **LLM Provider**: \`${provider.name}\`${provider.model ? ` (\`${provider.model}\`)` : ''}${llmCircuitBroken ? ' ⚠️ circuit-broken' : ''}`,
      `- **Candidates**: ${allItems.length} total · **AI Enriched**: ${aiEnrichedCount}/${allItems.length} · **Daily Picks**: ${dailyItems.length}`,
      `- **Media Breakdown**: README \`${mediaStats.readme}\` · Social \`${mediaStats.social}\` · Poster \`${mediaStats.poster}\``,
      `- **Stacks**: ${manifest.stacks.map((s) => `${s.id}: ${s.count}`).join(' | ')}`,
      '',
    ];
    fs.appendFileSync(stepSummaryPath, lines.join('\n'), 'utf8');
  }
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isEntrypoint) {
  main().catch((err) => {
    console.error('[pipeline] Fatal error:', err);
    process.exit(1);
  });
}
