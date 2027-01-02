import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildRssFeedXml,
  buildSitemapXml,
  buildStaticSite,
  computeFeedRankScore,
  escapeXml,
  getIsoWeek,
  isValidIsoDate,
  loadExistingRepoSnapshots,
  mergeRepoLists,
  selectDailyItems,
  validateStaticBundle,
} from '../src/build_static.js';
import {
  buildFallbackEnrichment,
  chunkArray,
  enrichCandidatesBatch,
  extractJsonObject,
  generateDailySummary,
  resolveLlmProvider,
  stripMarkdownForExcerpt,
} from '../src/enrich_ai.js';
import {
  computeAspectHint,
  extractCustomSocialPreview,
  extractReadmeImages,
  isFilteredMediaUrl,
  normalizeGitHubBlobImage,
  parseDimensionAttr,
  resetSocialPreviewCircuitBreaker,
  resolveCoverMedia,
  resolveGitHubAssetUrl,
} from '../src/extract_media.js';
import {
  buildStackSearchJobs,
  classifyStack,
  estimateStarDelta24h,
  fetchGitHubCandidates,
  isSuspiciousSpamRepo,
  mergeRepoCandidate,
  parseTrendingHtml,
  sliceUtf16Safe,
} from '../src/fetch_github.js';
import { parseCliArgs } from '../src/index.js';
import type {
  DailyJson,
  FeedPoolJson,
  HistoryIndexJson,
  RawRepoCandidate,
  RepoCardItem,
  StackConfig,
} from '../src/types.js';

const stacks: StackConfig[] = JSON.parse(
  fs.readFileSync(path.resolve('config/stacks.json'), 'utf8'),
);

test('extractReadmeImages resolves relative/blob URLs and filters badges, svgs, logos, and tiny icons', () => {
  const readme = `
# CoolProject
![Build](https://img.shields.io/badge/build-passing-brightgreen)
![Logo](./assets/logo.png)
![Banner](https://example.com/icon.svg)
<img src="assets/tiny.png" width="32" height="32" />
<img src="assets/divider.png" width="900" height="4" />
![App Screenshot](./docs/demo.webp)
![Blob Shot](https://github.com/acme/cool/blob/main/media/ui.png)
![Dark Variant](./docs/demo-dark.png#gh-dark-mode-only)
<img src="https://cdn.example.com/preview.gif" width="800" height="480" alt="Interactive demo" />
`;

  const images = extractReadmeImages(readme, 'acme', 'cool', 'main');
  assert.deepEqual(images, [
    'https://raw.githubusercontent.com/acme/cool/main/docs/demo.webp',
    'https://raw.githubusercontent.com/acme/cool/main/media/ui.png',
    'https://cdn.example.com/preview.gif',
  ]);
});

test('extractCustomSocialPreview accepts repository-images and rejects opengraph.githubassets.com', () => {
  const autoOgHtml = `
    <html><head>
      <meta property="og:image" content="https://opengraph.githubassets.com/abc123/acme/cool" />
    </head></html>
  `;
  assert.equal(extractCustomSocialPreview(autoOgHtml), null);

  const customOgHtml = `
    <html><head>
      <meta property="og:image" content="https://repository-images.githubusercontent.com/9999/custom-card" />
    </head></html>
  `;
  assert.equal(
    extractCustomSocialPreview(customOgHtml),
    'https://repository-images.githubusercontent.com/9999/custom-card',
  );
});

test('resolveCoverMedia falls back to poster when no valid media exists', async () => {
  const cand: RawRepoCandidate = {
    id: 'acme/no-media',
    name: 'no-media',
    owner: 'acme',
    avatarUrl: 'https://avatars.githubusercontent.com/u/1',
    defaultBranch: 'main',
    stars: 500,
    starsDelta24h: 20,
    forks: 10,
    language: 'Rust',
    license: 'MIT',
    topics: ['rust'],
    category: 'rust-sys',
    desc: 'Fast CLI utility',
    htmlUrl: 'https://github.com/acme/no-media',
    trendingSource: 'new_7d',
    readmeRaw: '![badge](https://img.shields.io/badge/a-b-red)',
  };

  const media = await resolveCoverMedia(cand, { skipSocialFetch: true });
  assert.equal(media.coverType, 'poster');
  assert.deepEqual(media.images, []);
  assert.ok(media.aspectHint >= 0.78 && media.aspectHint <= 1.25);
});

test('parseTrendingHtml extracts repos and daily star deltas', () => {
  const html = `
    <article class="Box-row">
      <h2><a href="/deepseek-ai/DeepSeek-V3">deepseek-ai / DeepSeek-V3</a></h2>
      <p>Open-source MoE language model</p>
      <span itemprop="programmingLanguage">Python</span>
      <a href="/deepseek-ai/DeepSeek-V3/stargazers">42,150</a>
      <span class="d-inline-block float-sm-right">1,280 stars today</span>
    </article>
  `;
  const parsed = parseTrendingHtml(html, 'trending_daily');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, 'deepseek-ai/DeepSeek-V3');
  assert.equal(parsed[0].stars, 42150);
  assert.equal(parsed[0].starsDelta24h, 1280);
  assert.equal(parsed[0].language, 'Python');
});

test('classifyStack maps repos to the 8 built-in stacks', () => {
  assert.equal(
    classifyStack({ name: 'mini-llm', desc: 'Edge LLM inference engine', language: 'Python', topics: ['llm', 'agent'] }, stacks),
    'ai',
  );
  assert.equal(
    classifyStack({ name: 'flutter-ui', desc: 'Cross-platform mobile kit', language: 'Dart', topics: ['flutter'] }, stacks),
    'cross-platform',
  );
  assert.equal(
    classifyStack({ name: 'esp-bot', desc: 'ESP32 robotics firmware', language: 'C', topics: ['esp32', 'robotics'] }, stacks),
    'hardware',
  );
});

test('resolveLlmProvider follows custom > explicit GITHUB_MODELS_ENDPOINT > fallback priority', () => {
  const custom = resolveLlmProvider({
    LLM_API_KEY: 'sk-test',
    LLM_BASE_URL: 'https://api.deepseek.com/v1',
    LLM_MODEL: 'deepseek-chat',
    GITHUB_TOKEN: 'ghs_x',
    GITHUB_MODELS_ENDPOINT: 'https://models.example.internal/chat/completions',
  });
  assert.equal(custom.name, 'custom');
  assert.equal(custom.endpoint, 'https://api.deepseek.com/v1/chat/completions');
  assert.equal(custom.model, 'deepseek-chat');

  const customFullPath = resolveLlmProvider({
    LLM_API_KEY: 'sk-test',
    LLM_BASE_URL: 'https://api.example.com/v1/chat/completions/',
  });
  assert.equal(customFullPath.endpoint, 'https://api.example.com/v1/chat/completions');
  assert.equal(customFullPath.model, 'gpt-4o-mini');

  // Retired GitHub Models: GITHUB_TOKEN alone MUST resolve to fallback
  const tokenOnly = resolveLlmProvider({ GITHUB_TOKEN: 'ghs_token' });
  assert.equal(tokenOnly.name, 'fallback');
  assert.equal(tokenOnly.endpoint, '');

  // Explicit GITHUB_MODELS_ENDPOINT + GITHUB_TOKEN opts in
  const ghModels = resolveLlmProvider({
    GITHUB_TOKEN: 'ghs_token',
    GITHUB_MODELS_ENDPOINT: 'https://custom-models.example.com/chat/completions',
  });
  assert.equal(ghModels.name, 'github-models');
  assert.equal(ghModels.endpoint, 'https://custom-models.example.com/chat/completions');
  assert.equal(ghModels.model, 'openai/gpt-4o-mini');

  // SKIP_GITHUB_MODELS=1 disables github-models even when endpoint is configured
  const skipped = resolveLlmProvider({
    GITHUB_TOKEN: 'ghs_token',
    GITHUB_MODELS_ENDPOINT: 'https://custom-models.example.com/chat/completions',
    SKIP_GITHUB_MODELS: '1',
  });
  assert.equal(skipped.name, 'fallback');

  const fallback = resolveLlmProvider({});
  assert.equal(fallback.name, 'fallback');
  assert.equal(chunkArray([1, 2, 3, 4, 5], 2).length, 3);
});

test('buildFallbackEnrichment cleans markdown/HTML/URLs, trims at word boundaries, and builds highlights', () => {
  const baseCand: RawRepoCandidate = {
    id: 'acme/super-engine',
    name: 'super-engine',
    owner: 'acme',
    avatarUrl: 'https://avatars.githubusercontent.com/u/1',
    defaultBranch: 'main',
    stars: 4200,
    starsDelta24h: 185,
    forks: 90,
    language: 'Rust',
    license: 'Apache-2.0',
    topics: ['rust', 'engine', 'ai'],
    category: 'rust-sys',
    desc: 'A **blazingly fast** <em>distributed</em> runtime https://example.com/docs for [cloud-native](https://cloud.example.com) `workloads` and edge orchestration',
    htmlUrl: 'https://github.com/acme/super-engine',
    trendingSource: 'trending_daily',
  };

  const enriched = buildFallbackEnrichment(baseCand);
  assert.equal(enriched.aiEnriched, false);
  assert.ok(enriched.zhTitle.startsWith('super-engine · '));
  assert.ok(enriched.zhTitle.length <= 64);
  assert.ok(enriched.zhTitle.endsWith('…'));
  assert.ok(!enriched.zhTitle.includes('**'));
  assert.ok(!enriched.zhTitle.includes('<em>'));
  assert.ok(!enriched.zhTitle.includes('https://'));
  assert.ok(!enriched.painPoint.includes('https://'));
  assert.ok(!enriched.painPoint.includes('<em>'));
  assert.ok(enriched.painPoint.includes('blazingly fast'));
  assert.ok(enriched.painPoint.includes('cloud-native'));
  assert.deepEqual(enriched.highlights, ['今日 +185 ★', 'Rust', 'Apache-2.0 协议']);

  // Fallback with empty description and no delta -> language + topic highlights
  const emptyDesc = buildFallbackEnrichment({
    ...baseCand,
    name: 'tiny-kit',
    desc: '   https://only-a-url.example.com   ',
    starsDelta24h: 0,
    language: 'Go',
    license: null,
    topics: ['cli', 'devtools'],
  });
  assert.equal(emptyDesc.aiEnriched, false);
  assert.equal(emptyDesc.zhTitle, 'tiny-kit · Go 开源项目');
  assert.deepEqual(emptyDesc.highlights, ['Go', '#cli', '#devtools']);

  // Fallback with no language/license/topics/delta -> default highlight
  const bare = buildFallbackEnrichment({
    ...baseCand,
    name: 'mystery',
    desc: '',
    starsDelta24h: 0,
    language: null,
    license: null,
    topics: [],
  });
  assert.equal(bare.zhTitle, 'mystery · Open Source 开源项目');
  assert.deepEqual(bare.highlights, ['GitHub 热门开源项目']);
});

test('selectDailyItems enforces 14-day cooldown and exempts 2x star surge', () => {
  const mkItem = (id: string, stars: number, category: string): RepoCardItem => ({
    id,
    name: id.split('/')[1],
    owner: id.split('/')[0],
    avatarUrl: 'https://avatars.githubusercontent.com/u/1',
    defaultBranch: 'main',
    stars,
    starsDelta24h: 100,
    language: 'Rust',
    topics: ['rust'],
    category,
    zhTitle: `Title ${id}`,
    painPoint: 'Pain point',
    highlights: ['Fast'],
    desc: 'Desc',
    images: [],
    coverType: 'poster',
    aspectHint: 1.0,
    htmlUrl: `https://github.com/${id}`,
    trendingSource: 'trending_daily',
  });

  const history: HistoryIndexJson = {
    updatedAt: '2026-12-20T00:00:00Z',
    entries: {
      'acme/cooled': { id: 'acme/cooled', lastFeaturedAt: '2026-12-20', starsAtFeatured: 1000 },
      'acme/surged': { id: 'acme/surged', lastFeaturedAt: '2026-12-20', starsAtFeatured: 1000 },
      'acme/expired': { id: 'acme/expired', lastFeaturedAt: '2026-12-01', starsAtFeatured: 1000 },
    },
  };

  const pool = [
    mkItem('acme/cooled', 1500, 'ai'), // within 14d & < 2x -> blocked
    mkItem('acme/surged', 2200, 'ai'), // within 14d & >= 2x -> exempt + reFeatured
    mkItem('acme/expired', 1200, 'web'), // > 14d -> allowed
    mkItem('acme/fresh', 800, 'rust-sys'), // never featured -> allowed
  ];

  const selected = selectDailyItems(pool, history, '2026-12-26', { targetCount: 10, cooldownDays: 14 });
  const ids = selected.map((i) => i.id);

  assert.ok(!ids.includes('acme/cooled'));
  assert.ok(ids.includes('acme/surged'));
  assert.equal(selected.find((i) => i.id === 'acme/surged')?.reFeatured, true);
  assert.ok(ids.includes('acme/expired'));
  assert.ok(ids.includes('acme/fresh'));
});

test('buildStaticSite and validateStaticBundle emit blueprint-compliant JSON files and RSS feed.xml', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitwan-pipeline-test-'));
  try {
    const candidates: RawRepoCandidate[] = stacks.map((s, idx) => ({
      id: `org/repo-${s.id}`,
      name: `repo-${s.id}`,
      owner: 'org',
      avatarUrl: 'https://avatars.githubusercontent.com/u/1',
      defaultBranch: 'main',
      stars: 1000 + idx * 300,
      starsDelta24h: 80 + idx * 10,
      forks: 40,
      language: s.languages[0] ?? 'TypeScript',
      license: 'MIT',
      topics: s.topics.slice(0, 3),
      category: s.id,
      desc: `Sample open-source tool for ${s.name}`,
      htmlUrl: `https://github.com/org/repo-${s.id}`,
      trendingSource: 'trending_daily',
    }));

    const enriched = await enrichCandidatesBatch(candidates, resolveLlmProvider({}));
    const items: RepoCardItem[] = candidates.map((c) => {
      const e = enriched.get(c.id.toLowerCase())!;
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
        zhTitle: e.zhTitle,
        painPoint: e.painPoint,
        highlights: e.highlights,
        desc: c.desc,
        images: [],
        coverType: 'poster',
        aspectHint: 1.0,
        htmlUrl: c.htmlUrl,
        trendingSource: c.trendingSource,
        aiEnriched: e.aiEnriched,
      };
    });

    const summary = await generateDailySummary('2026-12-26', items, stacks, resolveLlmProvider({}));
    const manifest = buildStaticSite({
      date: '2026-12-26',
      outDir: tmpDir,
      stacks,
      allItems: items,
      dailyItems: items,
      dailyHeadline: summary.headline,
      dailySummary: summary.summary,
      updatedHistory: { updatedAt: '2026-12-26T00:00:00Z', entries: {} },
    });

    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.latestDaily, '2026-12-26');
    assert.equal(manifest.feedWeeks[0], getIsoWeek('2026-12-26'));
    assert.equal(manifest.stacks.length, 8);

    const feedXml = fs.readFileSync(path.join(tmpDir, 'feed.xml'), 'utf8');
    assert.ok(feedXml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(feedXml.includes('xmlns:atom="http://www.w3.org/2005/Atom"'));
    assert.ok(feedXml.includes('<atom:link href="https://buguoshixc.github.io/gitwan/feed.xml" rel="self" type="application/rss+xml" />'));
    assert.ok(feedXml.includes('<title>GitWan（极玩开源）每日开源早报</title>'));
    assert.ok(feedXml.includes('<guid isPermaLink="false">gitwan:2026-12-26:org/repo-ai</guid>'));
    assert.ok(feedXml.includes('https://buguoshixc.github.io/gitwan/#/repo/org/repo-ai'));

    const indexHtml = fs.readFileSync(path.join(tmpDir, 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('<a href="./feed.xml">feed.xml (RSS)</a>'));

    validateStaticBundle(tmpDir);

    // Corrupting feed.xml should fail validateStaticBundle
    fs.writeFileSync(path.join(tmpDir, 'feed.xml'), '<html>not rss</html>', 'utf8');
    assert.throws(() => validateStaticBundle(tmpDir), /Invalid feed\.xml/);

    fs.unlinkSync(path.join(tmpDir, 'feed.xml'));
    assert.throws(() => validateStaticBundle(tmpDir), /Missing feed\.xml/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildRssFeedXml properly escapes XML special characters and supports custom siteUrl', () => {
  assert.equal(escapeXml(`A & B <C> "D" 'E'`), 'A &amp; B &lt;C&gt; &quot;D&quot; &apos;E&apos;');

  const xml = buildRssFeedXml({
    date: '2026-12-28',
    updatedAt: '2026-12-28T06:30:00Z',
    siteUrl: 'https://gitwan.example.com/',
    dailyHeadline: 'AI & Rust <2026>',
    dailySummary: 'Fast "safe" & \'modern\' tools',
    stacks,
    dailyItems: [
      {
        id: 'acme/fast&safe',
        name: 'fast&safe',
        owner: 'acme',
        avatarUrl: 'https://avatars.githubusercontent.com/u/1',
        defaultBranch: 'main',
        stars: 1234,
        starsDelta24h: 99,
        language: 'C++',
        topics: ['cpp'],
        category: 'rust-sys',
        zhTitle: 'Fast <C++> & "Rust" Engine',
        painPoint: 'Solves A < B & C > D latency',
        highlights: ['<1ms', 'Zero & Copy'],
        desc: 'Raw desc',
        images: [],
        coverType: 'poster',
        aspectHint: 1.0,
        htmlUrl: 'https://github.com/acme/fast&safe',
      },
    ],
  });

  assert.ok(xml.includes('<link>https://gitwan.example.com/</link>'));
  assert.ok(xml.includes('<atom:link href="https://gitwan.example.com/feed.xml" rel="self" type="application/rss+xml" />'));
  assert.ok(xml.includes('<title>Fast &lt;C++&gt; &amp; &quot;Rust&quot; Engine</title>'));
  assert.ok(xml.includes('Solves A &lt; B &amp; C &gt; D latency'));
  assert.ok(xml.includes('&lt;1ms · Zero &amp; Copy'));
  assert.ok(xml.includes('<guid isPermaLink="false">gitwan:2026-12-28:acme/fast&amp;safe</guid>'));
  assert.ok(xml.includes('https://gitwan.example.com/#/repo/acme/fast&amp;safe'));
  assert.ok(!xml.includes('<C++>'));
});

test('extractReadmeImages keeps percentage widths, strips code/comments, encodes paths, and handles icon-named repos', () => {
  assert.equal(parseDimensionAttr('<img src="a.png" width="100%" />', 'width'), undefined);
  assert.equal(parseDimensionAttr('<img src="a.png" width="80%" />', 'width'), undefined);
  assert.equal(parseDimensionAttr('<img src="a.png" width="32px" />', 'width'), 32);

  const readme = `
\`\`\`markdown
![Fake In Code](https://cdn.example.com/fake-code.png)
\`\`\`
<!-- <img src="https://cdn.example.com/commented.png" width="800" /> -->
<img src="./docs/hero.png" width="100%" alt="Full width hero" />
![Paren Shot](./docs/ui(v2).png)
![Space Shot](./docs/My Screenshot.png)
![Ref Shot][demo-ref]
![Unsafe HTTP](http://example.com/cleartext.png)
![Unsafe JS](javascript:alert(1))
![Unsafe Data](DATA:image/png;base64,AAAA)
![Video](https://cdn.example.com/clip.mp4)

[demo-ref]: ./media/ref-shot.webp
`;

  // Repo owned by `lucide-icons` must NOT be falsely filtered by BLOCKED_PATH_PATTERNS
  // Document order is preserved: hero.png appears before markdown images in the README
  const images = extractReadmeImages(readme, 'lucide-icons', 'lucide', 'main');
  assert.deepEqual(images, [
    'https://raw.githubusercontent.com/lucide-icons/lucide/main/docs/hero.png',
    'https://raw.githubusercontent.com/lucide-icons/lucide/main/docs/ui(v2).png',
    'https://raw.githubusercontent.com/lucide-icons/lucide/main/docs/My%20Screenshot.png',
    'https://raw.githubusercontent.com/lucide-icons/lucide/main/media/ref-shot.webp',
  ]);
});

test('extractCustomSocialPreview strictly validates https hostname and rejects spoofed URLs', () => {
  const spoofed = `<meta property="og:image" content="https://evil.com/repository-images.githubusercontent.com/x.png" />`;
  assert.equal(extractCustomSocialPreview(spoofed), null);

  const httpOnly = `<meta property="og:image" content="http://repository-images.githubusercontent.com/1/2" />`;
  assert.equal(extractCustomSocialPreview(httpOnly), null);

  const valid = `<meta property="og:image" content="https://repository-images.githubusercontent.com/42/card?a=1&amp;b=2" />`;
  assert.equal(
    extractCustomSocialPreview(valid),
    'https://repository-images.githubusercontent.com/42/card?a=1&b=2',
  );
});

test('classifyStack uses word boundaries and mergeRepoCandidate preserves higher source priority', () => {
  // "client" / "click" must not trigger productivity's "cli"; "storage" must not trigger ai's "rag"
  assert.equal(
    classifyStack(
      {
        name: 'fast-http-client',
        desc: 'High performance distributed storage server with click metrics',
        language: 'Go',
        topics: ['database'],
      },
      stacks,
    ),
    'backend',
  );

  const new7d: RawRepoCandidate = {
    id: 'acme/rocket',
    name: 'rocket',
    owner: 'acme',
    avatarUrl: 'https://avatars.githubusercontent.com/u/1',
    defaultBranch: 'main',
    stars: 300,
    starsDelta24h: 120,
    forks: 25,
    language: 'Rust',
    license: 'MIT',
    topics: ['rust', 'compiler'],
    category: 'rust-sys',
    desc: 'Fast compiler',
    htmlUrl: 'https://github.com/acme/rocket',
    trendingSource: 'new_7d',
  };
  const stackHit: RawRepoCandidate = {
    ...new7d,
    stars: 310,
    starsDelta24h: 0,
    forks: 0,
    license: null,
    category: 'ai',
    trendingSource: 'stack',
  };

  const merged = mergeRepoCandidate(new7d, stackHit);
  assert.equal(merged.trendingSource, 'new_7d');
  assert.equal(merged.stars, 310);
  assert.equal(merged.starsDelta24h, 120);
  assert.equal(merged.forks, 25);
  assert.equal(merged.license, 'MIT');
  assert.equal(merged.category, 'rust-sys');

  const jobs = buildStackSearchJobs(stacks, '2026-12-01', 15);
  assert.equal(jobs.length, stacks.reduce((sum, s) => sum + s.queries.length, 0));
  assert.ok(jobs.some((j) => j.query.includes('topic:ai-agent')));
  assert.ok(jobs.some((j) => j.query.includes('language:Zig')));
});

test('fetchGitHubCandidates excludes hydrated archived/fork trending repos instead of falling back', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('github.com/trending?since=daily')) {
      return new Response(
        `<article class="Box-row">
          <h2><a href="/acme/archived-repo">acme / archived-repo</a></h2>
          <p>Old archived project</p>
          <a href="/acme/archived-repo/stargazers">500</a>
          <span class="float-sm-right">50 stars today</span>
        </article>
        <article class="Box-row">
          <h2><a href="/acme/live-repo">acme / live-repo</a></h2>
          <p>Active Rust compiler</p>
          <a href="/acme/live-repo/stargazers">900</a>
          <span class="float-sm-right">90 stars today</span>
        </article>`,
        { status: 200 },
      );
    }
    if (url.includes('github.com/trending?since=weekly')) {
      return new Response('', { status: 200 });
    }
    if (url.endsWith('/repos/acme/archived-repo')) {
      return new Response(
        JSON.stringify({
          full_name: 'acme/archived-repo',
          name: 'archived-repo',
          owner: { login: 'acme', avatar_url: 'https://avatars.githubusercontent.com/u/1' },
          stargazers_count: 500,
          language: 'Rust',
          description: 'Old archived project',
          html_url: 'https://github.com/acme/archived-repo',
          archived: true,
          fork: false,
        }),
        { status: 200 },
      );
    }
    if (url.endsWith('/repos/acme/live-repo')) {
      return new Response(
        JSON.stringify({
          full_name: 'acme/live-repo',
          name: 'live-repo',
          owner: { login: 'acme', avatar_url: 'https://avatars.githubusercontent.com/u/1' },
          stargazers_count: 900,
          language: 'Rust',
          description: 'Active Rust compiler',
          html_url: 'https://github.com/acme/live-repo',
          archived: false,
          fork: false,
        }),
        { status: 200 },
      );
    }
    if (url.includes('/search/repositories')) {
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const candidates = await fetchGitHubCandidates(stacks.slice(0, 1), {
      token: 'test-token',
      maxPerSearch: 5,
      maxTotalCandidates: 10,
    });
    const ids = candidates.map((c) => c.id);
    assert.ok(!ids.includes('acme/archived-repo'));
    assert.ok(ids.includes('acme/live-repo'));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('v1.3 media extraction handles picture/srcset, nested alt, fenced variants, refs branch, slashed branches, path normalization, deferred banners, real aspectHint, and 429 breaker', async () => {
  assert.equal(
    normalizeGitHubBlobImage(
      'https://github.com/acme/app/blob/refs/heads/main/docs/ui.png',
      'main',
    ),
    'https://raw.githubusercontent.com/acme/app/main/docs/ui.png',
  );
  assert.equal(
    resolveGitHubAssetUrl(
      'https://github.com/acme/app/blob/refs/heads/main/docs/ui.png',
      'acme',
      'app',
      'main',
    ),
    'https://raw.githubusercontent.com/acme/app/main/docs/ui.png',
  );
  assert.equal(
    resolveGitHubAssetUrl('./docs/../assets/./ui.png', 'acme', 'app', 'main'),
    'https://raw.githubusercontent.com/acme/app/main/assets/ui.png',
  );
  assert.equal(
    resolveGitHubAssetUrl('./docs/ui.png', 'acme', 'app', 'feature#1%'),
    'https://raw.githubusercontent.com/acme/app/feature%231%25/docs/ui.png',
  );
  assert.equal(
    resolveGitHubAssetUrl('./docs/ui.png', 'acme', 'app', 'feat/icon-fix'),
    'https://raw.githubusercontent.com/acme/app/feat/icon-fix/docs/ui.png',
  );
  assert.equal(
    resolveGitHubAssetUrl(
      'https://github.com/acme/app/blob/feat/icon-fix/docs/ui.png',
      'acme',
      'app',
      'feat/icon-fix',
    ),
    'https://raw.githubusercontent.com/acme/app/feat/icon-fix/docs/ui.png',
  );
  assert.equal(
    isFilteredMediaUrl(
      'https://raw.githubusercontent.com/acme/app/feat/icon-fix/docs/ui.png',
      '',
      800,
      600,
      'feat/icon-fix',
    ),
    false,
  );

  const pictureReadme = [
    '````markdown',
    '![Fake In Four Backticks](./docs/fake4.png)',
    '````',
    '~~~',
    '![Fake In Tilde Fence](./docs/fake-tilde.png)',
    '~~~',
    'Inline `![Inline Fake](./docs/fake-inline.png)` code.',
    '<picture>',
    '  <source media="(prefers-color-scheme: dark)" srcset="./docs/dark.png#gh-dark-mode-only" />',
    '  <source media="(prefers-color-scheme: light)" srcset="./docs/light.webp 1x, ./docs/light@2x.webp 2x" />',
    '  <img src="./docs/light.webp" width="800" height="600" alt="Light screenshot" />',
    '</picture>',
    '![Feature [beta] shot](./docs/ui.png)',
  ].join('\n');
  assert.deepEqual(extractReadmeImages(pictureReadme, 'acme', 'app', 'main'), [
    'https://raw.githubusercontent.com/acme/app/main/docs/light.webp',
    'https://raw.githubusercontent.com/acme/app/main/docs/ui.png',
  ]);

  const media = await resolveCoverMedia(
    mkRaw('acme/app', {
      defaultBranch: 'feat/icon-fix',
      readmeRaw: '<img src="./docs/shot.png" width="800" height="600" alt="App dashboard" />',
    }),
    { skipSocialFetch: true },
  );
  assert.equal(media.coverType, 'readme');
  assert.deepEqual(media.images, [
    'https://raw.githubusercontent.com/acme/app/feat/icon-fix/docs/shot.png',
  ]);
  assert.equal(media.aspectHint, 1.25);

  const squareMedia = await resolveCoverMedia(
    mkRaw('acme/square', {
      readmeRaw: '<img src="./docs/shot.png" width="600" height="600" alt="App dashboard" />',
    }),
    { skipSocialFetch: true },
  );
  assert.equal(squareMedia.aspectHint, 1);

  const pictureMedia = await resolveCoverMedia(
    mkRaw('acme/picture-aspect', {
      readmeRaw:
        '<picture><source srcset="./docs/light.webp" type="image/webp" /><img src="./docs/fallback.png" width="800" height="600" alt="App dashboard" /></picture>',
    }),
    { skipSocialFetch: true },
  );
  assert.equal(pictureMedia.aspectHint, 1.25);
  assert.ok(pictureMedia.images[0].endsWith('/docs/light.webp'));

  const fallbackMedia = await resolveCoverMedia(
    mkRaw('acme/tiny-dims', {
      readmeRaw: '<img src="./docs/shot.png" width="150" height="100" alt="App preview" />',
    }),
    { skipSocialFetch: true },
  );
  assert.equal(fallbackMedia.aspectHint, computeAspectHint('acme/tiny-dims', 'readme'));

  const bannerReadme = [
    ...Array.from(
      { length: 14 },
      (_, i) => `![Header Banner ${i}](./assets/banner-${i}.png)`,
    ),
    '![App Dashboard Screenshot](./docs/dashboard.png)',
  ].join('\n');
  const bannerImages = extractReadmeImages(bannerReadme, 'acme', 'app', 'main', 5);
  assert.equal(
    bannerImages[0],
    'https://raw.githubusercontent.com/acme/app/main/docs/dashboard.png',
  );
  assert.equal(bannerImages.length, 5);

  resetSocialPreviewCircuitBreaker();
  const originalFetch = globalThis.fetch;
  let socialCalls = 0;
  globalThis.fetch = (async () => {
    socialCalls++;
    return new Response('Too Many Requests', { status: 429 });
  }) as typeof fetch;
  try {
    const firstMedia = await resolveCoverMedia(
      mkRaw('acme/social-one', {
        readmeRaw: '',
        htmlUrl: 'https://github.com/acme/social-one',
      }),
    );
    const secondMedia = await resolveCoverMedia(
      mkRaw('acme/social-two', {
        readmeRaw: '',
        htmlUrl: 'https://github.com/acme/social-two',
      }),
    );
    assert.equal(firstMedia.coverType, 'poster');
    assert.equal(secondMedia.coverType, 'poster');
    assert.equal(socialCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
    resetSocialPreviewCircuitBreaker();
  }

  assert.equal(sliceUtf16Safe('a'.repeat(29999) + '😀' + 'tail', 30000).length, 29999);
  assert.ok(!/[\uD800-\uDBFF]$/.test(sliceUtf16Safe('a'.repeat(29999) + '😀' + 'tail', 30000)));
});

test('v1.3 buildStaticSite emits feed/pool.json, feed.json, feeds.opml, channel RSS feeds, content:encoded, deterministic sitemap/RSS, and validates them', () => {
  const tmpDirs: string[] = [];
  const makeTmp = (prefix: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tmpDirs.push(dir);
    return dir;
  };
  try {
    const day1Item = makeCardItem('acme/shared', {
      stars: 1000,
      starsDelta24h: 100,
      category: 'ai',
      topics: ['ai', 'llm'],
      license: 'MIT',
      language: 'TypeScript',
      coverType: 'readme',
      images: ['https://cdn.example.com/shared.webp'],
      zhTitle: 'AI 精选标题',
      painPoint: '解决痛点',
      highlights: ['亮点一', '亮点二'],
      aiEnriched: true,
      createdAt: '2026-12-01T00:00:00Z',
      homepage: 'https://example.com/shared',
      openIssues: 12,
      ownerType: 'Organization',
    });
    const day2Item = makeCardItem('acme/day2', {
      category: 'web',
      topics: ['web'],
      starsDelta24h: 80,
    });
    const day3Primary = makeCardItem('acme/day3', {
      category: 'backend',
      topics: ['backend', 'go'],
      stars: 1500,
      starsDelta24h: 120,
      license: 'Apache-2.0',
      language: 'Go',
      coverType: 'readme',
      images: ['https://cdn.example.com/day3.png'],
    });
    const sharedIncoming = makeCardItem('acme/shared', {
      stars: 1400,
      starsDelta24h: 150,
      category: 'ai',
      topics: ['ai', 'llm'],
      zhTitle: 'Fallback Title',
      aiEnriched: false,
      coverType: 'poster',
      images: [],
      createdAt: '2026-12-01T00:00:00Z',
    });
    const bulkAiItems = Array.from({ length: 30 }, (_, i) =>
      makeCardItem(`bulk/ai-${i}`, {
        category: 'ai',
        stars: 500 + i * 10,
        starsDelta24h: 30 + i,
        topics: ['ai'],
      }),
    );

    const dir1 = makeTmp('gitwan-v13-d1-');
    const manifest1 = buildStaticSite({
      date: '2026-12-20',
      outDir: dir1,
      stacks,
      allItems: [day1Item],
      dailyItems: [day1Item],
      dailyHeadline: 'Day 1 Headline',
      dailySummary: 'Day 1 Summary',
      updatedHistory: { updatedAt: '2026-12-20T00:00:00Z', entries: {} },
    });
    assert.equal(manifest1.poolPath, 'feed/pool.json');
    validateStaticBundle(dir1, '2026-12-20');

    const dir2 = makeTmp('gitwan-v13-d2-');
    buildStaticSite({
      date: '2026-12-29',
      outDir: dir2,
      existingDir: dir1,
      stacks,
      allItems: [day2Item, sharedIncoming],
      dailyItems: [day2Item],
      dailyHeadline: 'Day 2 Headline',
      dailySummary: 'Day 2 Summary',
      updatedHistory: { updatedAt: '2026-12-29T00:00:00Z', entries: {} },
    });

    const dir3 = makeTmp('gitwan-v13-d3-');
    const manifest = buildStaticSite({
      date: '2026-12-30',
      outDir: dir3,
      existingDir: dir2,
      siteUrl: 'https://gitwan.example.com/',
      stacks,
      allItems: [day3Primary, sharedIncoming, ...bulkAiItems],
      dailyItems: [day3Primary],
      dailyHeadline: 'Day 3 Headline',
      dailySummary: 'Day 3 Summary',
      updatedHistory: { updatedAt: '2026-12-30T00:00:00Z', entries: {} },
    });
    assert.equal(manifest.poolPath, 'feed/pool.json');
    assert.equal(manifest.latestDaily, '2026-12-30');

    const pool = JSON.parse(
      fs.readFileSync(path.join(dir3, 'feed', 'pool.json'), 'utf8'),
    ) as FeedPoolJson;
    assert.equal(pool.schemaVersion, 1);
    assert.equal(pool.count, pool.items.length);
    assert.ok(pool.items.length >= 30);
    assert.equal(new Set(pool.items.map((i) => i.id.toLowerCase())).size, pool.items.length);
    const pooledShared = pool.items.find((i) => i.id === 'acme/shared');
    assert.equal(pooledShared?.stars, 1400);
    assert.equal(pooledShared?.starsDelta24h, 150);
    assert.equal(pooledShared?.aiEnriched, true);
    assert.equal(pooledShared?.zhTitle, 'AI 精选标题');
    assert.equal(pooledShared?.coverType, 'readme');
    assert.equal(pooledShared?.homepage, 'https://example.com/shared');
    assert.equal(pooledShared?.openIssues, 12);
    assert.equal(pooledShared?.ownerType, 'Organization');
    const poolScores = pool.items.map((i) => computeFeedRankScore(i, '2026-12-30'));
    for (let i = 1; i < poolScores.length; i++) {
      assert.ok(poolScores[i - 1] >= poolScores[i]);
    }

    const feedXml = fs.readFileSync(path.join(dir3, 'feed.xml'), 'utf8');
    assert.ok(feedXml.includes('xmlns:content="http://purl.org/rss/1.0/modules/content/"'));
    assert.ok(feedXml.includes('<content:encoded><![CDATA['));
    assert.ok(feedXml.includes('<pubDate>Tue, 29 Dec 2026 22:30:00 GMT</pubDate>'));
    assert.ok(feedXml.includes('<img src="https://cdn.example.com/day3.png"'));
    assert.ok(feedXml.includes('<h3>Title acme/day3</h3>'));
    assert.ok(feedXml.includes('<li>Fast</li>'));
    assert.ok(feedXml.includes('★ 1500 (+120/24h)'));
    assert.ok(feedXml.includes('Apache-2.0'));
    assert.ok(feedXml.includes('https://github.com/acme/day3'));
    assert.ok(feedXml.includes('https://gitwan.example.com/#/repo/acme/day3'));

    const jsonFeed = JSON.parse(fs.readFileSync(path.join(dir3, 'feed.json'), 'utf8')) as {
      version: string;
      title: string;
      items: Array<Record<string, any>>;
    };
    assert.equal(jsonFeed.version, 'https://jsonfeed.org/version/1.1');
    assert.ok(jsonFeed.title.length > 0);
    assert.ok(jsonFeed.items.length >= 3);
    const jsonDay3 = jsonFeed.items.find((i) => i._gitwan?.repoId === 'acme/day3');
    assert.ok(jsonDay3);
    assert.equal(jsonDay3.url, 'https://gitwan.example.com/#/repo/acme/day3');
    assert.equal(jsonDay3.external_url, 'https://github.com/acme/day3');
    assert.equal(jsonDay3.image, 'https://cdn.example.com/day3.png');
    assert.deepEqual(jsonDay3.authors, [{ name: 'acme' }]);
    assert.deepEqual(jsonDay3._gitwan, {
      repoId: 'acme/day3',
      stars: 1500,
      starsDelta24h: 120,
      language: 'Go',
      category: 'backend',
    });
    assert.equal(jsonDay3.date_published, '2026-12-30T06:30:00+08:00');
    assert.ok(Array.isArray(jsonDay3.tags) && jsonDay3.tags.includes('backend'));
    assert.ok(
      typeof jsonDay3.content_html === 'string' &&
        jsonDay3.content_html.includes('https://cdn.example.com/day3.png'),
    );
    assert.ok(
      typeof jsonDay3.content_text === 'string' && !jsonDay3.content_text.includes('<h3>'),
    );
    assert.ok(jsonFeed.items.some((i) => i._gitwan?.repoId === 'acme/day2'));
    assert.ok(jsonFeed.items.some((i) => i._gitwan?.repoId === 'acme/shared'));

    for (const stack of stacks) {
      const stackPath = path.join(dir3, 'channels', `${stack.id}.xml`);
      assert.ok(fs.existsSync(stackPath));
      const stackXml = fs.readFileSync(stackPath, 'utf8');
      assert.ok(stackXml.startsWith('<?xml'));
      assert.ok(stackXml.includes('<rss version="2.0"'));
      assert.ok(stackXml.includes(`https://gitwan.example.com/channels/${stack.id}.xml`));
      assert.ok(stackXml.includes(escapeXml(stack.name)));
    }
    const aiXml = fs.readFileSync(path.join(dir3, 'channels', 'ai.xml'), 'utf8');
    assert.equal((aiXml.match(/<item>/g) ?? []).length, 25);

    const opml = fs.readFileSync(path.join(dir3, 'feeds.opml'), 'utf8');
    assert.ok(opml.startsWith('<?xml'));
    assert.ok(opml.includes('<opml version="2.0">'));
    assert.ok(opml.includes('xmlUrl="https://gitwan.example.com/feed.xml"'));
    for (const stack of stacks) {
      assert.ok(opml.includes(`xmlUrl="https://gitwan.example.com/channels/${stack.id}.xml"`));
    }
    assert.equal((opml.match(/<outline\b/g) ?? []).length, 1 + stacks.length);
    validateStaticBundle(dir3, '2026-12-30');

    const latestDailyPath = path.join(dir3, 'daily', '2026-12-30.json');
    const latestDailyOriginal = fs.readFileSync(latestDailyPath, 'utf8');
    const latestDaily = JSON.parse(latestDailyOriginal) as DailyJson;
    fs.writeFileSync(
      latestDailyPath,
      JSON.stringify({
        ...latestDaily,
        items: [{ ...latestDaily.items[0], htmlUrl: 'http://insecure.example.com/repo' }],
      }),
    );
    assert.throws(() => validateStaticBundle(dir3), /htmlUrl/);
    fs.writeFileSync(
      latestDailyPath,
      JSON.stringify({
        ...latestDaily,
        items: [{ ...latestDaily.items[0], coverType: 'readme', images: [] }],
      }),
    );
    assert.throws(() => validateStaticBundle(dir3), /Missing images/);
    fs.writeFileSync(
      latestDailyPath,
      JSON.stringify({
        ...latestDaily,
        items: [
          { ...latestDaily.items[0], coverType: 'readme', images: ['http://cdn.example.com/a.png'] },
        ],
      }),
    );
    assert.throws(() => validateStaticBundle(dir3), /image URL/);
    fs.writeFileSync(latestDailyPath, latestDailyOriginal);

    const oldDailyPath = path.join(dir3, 'daily', '2026-12-20.json');
    const oldDailyOriginal = fs.readFileSync(oldDailyPath, 'utf8');
    fs.writeFileSync(oldDailyPath, JSON.stringify({ ...JSON.parse(oldDailyOriginal), headline: '' }));
    assert.throws(() => validateStaticBundle(dir3), /Invalid or empty daily/);
    fs.writeFileSync(oldDailyPath, oldDailyOriginal);

    const poolPath = path.join(dir3, 'feed', 'pool.json');
    const poolOriginal = fs.readFileSync(poolPath, 'utf8');
    fs.writeFileSync(poolPath, JSON.stringify({ ...JSON.parse(poolOriginal), count: 9999 }));
    assert.throws(() => validateStaticBundle(dir3), /feed\/pool\.json/);
    fs.writeFileSync(poolPath, poolOriginal);

    const jsonFeedPath = path.join(dir3, 'feed.json');
    const jsonFeedOriginal = fs.readFileSync(jsonFeedPath, 'utf8');
    fs.writeFileSync(
      jsonFeedPath,
      JSON.stringify({ ...JSON.parse(jsonFeedOriginal), version: 'https://jsonfeed.org/version/1' }),
    );
    assert.throws(() => validateStaticBundle(dir3), /feed\.json/);
    fs.writeFileSync(jsonFeedPath, jsonFeedOriginal);

    const opmlPath = path.join(dir3, 'feeds.opml');
    fs.writeFileSync(opmlPath, '<rss></rss>');
    assert.throws(() => validateStaticBundle(dir3), /feeds\.opml/);
  } finally {
    for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('enrichCandidatesBatch sanitizes fields, retries 400 without response_format, and circuit-breaks on 401/404/non-JSON/ENOTFOUND', async () => {
  const originalFetch = globalThis.fetch;
  const cands: RawRepoCandidate[] = [
    {
      id: 'acme/one',
      name: 'one',
      owner: 'acme',
      avatarUrl: 'https://avatars.githubusercontent.com/u/1',
      defaultBranch: 'main',
      stars: 200,
      starsDelta24h: 10,
      forks: 5,
      language: 'Rust',
      license: 'MIT',
      topics: ['rust'],
      category: 'rust-sys',
      desc: 'First tool',
      htmlUrl: 'https://github.com/acme/one',
      trendingSource: 'new_7d',
    },
    {
      id: 'acme/two',
      name: 'two',
      owner: 'acme',
      avatarUrl: 'https://avatars.githubusercontent.com/u/1',
      defaultBranch: 'main',
      stars: 250,
      starsDelta24h: 20,
      forks: 8,
      language: 'Go',
      license: 'MIT',
      topics: ['golang'],
      category: 'backend',
      desc: 'Second tool',
      htmlUrl: 'https://github.com/acme/two',
      trendingSource: 'new_7d',
    },
  ];

  // Case 1: 400 with response_format retries without response_format + whitespace/non-string safety
  let callCount = 0;
  globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    callCount++;
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (body.response_format) {
      return new Response('response_format not supported', { status: 400 });
    }
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                items: [
                  { id: 'acme/one', zhTitle: '   ', painPoint: 12345 },
                  { id: 'acme/two', zhTitle: '高性能 Go 网关', painPoint: { bad: true }, highlights: ['低延迟', '  '] },
                ],
              }),
            },
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const provider = resolveLlmProvider({
      LLM_API_KEY: 'sk-test',
      LLM_BASE_URL: 'https://api.example.com/v1',
      LLM_MODEL: 'custom-model',
    });
    const enriched = await enrichCandidatesBatch(cands, provider, 12, { batchDelayMs: 0 });
    assert.equal(callCount, 2);
    // Blank zhTitle falls back instead of becoming ""
    assert.equal(enriched.get('acme/one')?.aiEnriched, false);
    assert.ok((enriched.get('acme/one')?.zhTitle.trim().length ?? 0) > 0);
    // Valid zhTitle kept, non-string painPoint safely falls back
    assert.equal(enriched.get('acme/two')?.aiEnriched, true);
    assert.equal(enriched.get('acme/two')?.zhTitle, '高性能 Go 网关');
    assert.equal(enriched.get('acme/two')?.painPoint, 'Second tool');
    assert.deepEqual(enriched.get('acme/two')?.highlights, ['低延迟']);

    // Case 2: 401 circuit breaker stops remaining batches
    let authCalls = 0;
    globalThis.fetch = (async () => {
      authCalls++;
      return new Response('Unauthorized', { status: 401 });
    }) as typeof fetch;
    await enrichCandidatesBatch(cands, provider, 1, { batchDelayMs: 0 });
    assert.equal(authCalls, 1);

    // Case 3: 404 circuit breaker stops remaining batches immediately
    let notFoundCalls = 0;
    globalThis.fetch = (async () => {
      notFoundCalls++;
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;
    await enrichCandidatesBatch(cands, provider, 1, { batchDelayMs: 0 });
    assert.equal(notFoundCalls, 1);

    // Case 4: Non-JSON 200 response (e.g. HTML retirement page) stops remaining batches immediately
    let htmlCalls = 0;
    globalThis.fetch = (async () => {
      htmlCalls++;
      return new Response('<!doctype html><html><body>Retired</body></html>', { status: 200 });
    }) as typeof fetch;
    await enrichCandidatesBatch(cands, provider, 1, { batchDelayMs: 0 });
    assert.equal(htmlCalls, 1);

    // Case 5: DNS ENOTFOUND error aborts immediately without retrying remaining batches
    let dnsCalls = 0;
    globalThis.fetch = (async () => {
      dnsCalls++;
      const cause = Object.assign(new Error('getaddrinfo ENOTFOUND models.github.ai'), {
        code: 'ENOTFOUND',
      });
      throw new TypeError('fetch failed', { cause });
    }) as typeof fetch;
    await enrichCandidatesBatch(cands, provider, 1, { batchDelayMs: 0 });
    assert.equal(dnsCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('selectDailyItems handles same-day rerun & all-cooled fallback; buildStaticSite preserves latestDaily, newer week stats, and media', () => {
  assert.equal(isValidIsoDate('2026-12-26'), true);
  assert.equal(isValidIsoDate('2026-02-30'), false);
  assert.equal(isValidIsoDate('../../evil'), false);

  const mkItem = (id: string, stars: number, delta: number, category: string, coverType: 'readme' | 'poster' = 'poster'): RepoCardItem => ({
    id,
    name: id.split('/')[1],
    owner: id.split('/')[0],
    avatarUrl: 'https://avatars.githubusercontent.com/u/1',
    defaultBranch: 'main',
    stars,
    starsDelta24h: delta,
    language: 'Rust',
    topics: ['rust'],
    category,
    zhTitle: `Title ${id}`,
    painPoint: 'Pain point',
    highlights: ['Fast'],
    desc: 'Desc',
    images: coverType === 'readme' ? ['https://raw.githubusercontent.com/acme/a/main/shot.png'] : [],
    coverType,
    aspectHint: 1.0,
    htmlUrl: `https://github.com/${id}`,
    trendingSource: 'trending_daily',
    aiEnriched: true,
  });

  // Same-day rerun (age === 0) must NOT self-cooldown
  const sameDayHistory: HistoryIndexJson = {
    updatedAt: '2026-12-26T00:00:00Z',
    entries: {
      'acme/today': { id: 'acme/today', lastFeaturedAt: '2026-12-26', starsAtFeatured: 1000 },
    },
  };
  const sameDaySelected = selectDailyItems([mkItem('acme/today', 1000, 100, 'ai')], sameDayHistory, '2026-12-26', {
    targetCount: 5,
    cooldownDays: 14,
  });
  assert.deepEqual(sameDaySelected.map((i) => i.id), ['acme/today']);

  // All-cooled pool falls back to oldest-featured instead of returning []
  const allCooledHistory: HistoryIndexJson = {
    updatedAt: '2026-12-25T00:00:00Z',
    entries: {
      'acme/older': { id: 'acme/older', lastFeaturedAt: '2026-12-16', starsAtFeatured: 1000 },
      'acme/recent': { id: 'acme/recent', lastFeaturedAt: '2026-12-25', starsAtFeatured: 1000 },
    },
  };
  const relaxed = selectDailyItems(
    [mkItem('acme/recent', 1200, 100, 'ai'), mkItem('acme/older', 1100, 80, 'web')],
    allCooledHistory,
    '2026-12-26',
    { targetCount: 1, cooldownDays: 14 },
  );
  assert.deepEqual(relaxed.map((i) => i.id), ['acme/older']);

  // mergeRepoLists decays historical starsDelta24h and preserves prior cover image if incoming degrades to poster
  const mergedList = mergeRepoLists(
    [mkItem('acme/media', 1500, 0, 'ai', 'poster')],
    [mkItem('acme/media', 1400, 400, 'ai', 'readme'), mkItem('acme/old-spike', 1000, 1000, 'ai', 'poster')],
    10,
  );
  assert.equal(mergedList.find((i) => i.id === 'acme/media')?.coverType, 'readme');
  assert.equal(mergedList.find((i) => i.id === 'acme/old-spike')?.starsDelta24h, 500);

  // Historical backfill must keep manifest.latestDaily at newest date, and feed/latest.json must prefer newer week stats
  const existingDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitwan-existing-'));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitwan-out-'));
  try {
    buildStaticSite({
      date: '2026-12-26',
      outDir: existingDir,
      stacks,
      allItems: [mkItem('acme/shared', 5000, 200, 'ai', 'readme')],
      dailyItems: [mkItem('acme/shared', 5000, 200, 'ai', 'readme')],
      dailyHeadline: 'Headline 26',
      dailySummary: 'Summary 26',
      updatedHistory: { updatedAt: '2026-12-26T00:00:00Z', entries: {} },
    });

    const manifest = buildStaticSite({
      date: '2026-12-18', // older week & older date backfill
      outDir,
      existingDir,
      stacks,
      allItems: [mkItem('acme/shared', 1200, 10, 'ai', 'poster')],
      dailyItems: [mkItem('acme/shared', 1200, 10, 'ai', 'poster')],
      dailyHeadline: 'Headline 18',
      dailySummary: 'Summary 18',
      updatedHistory: { updatedAt: '2026-12-26T00:00:00Z', entries: {} },
    });

    assert.equal(manifest.latestDaily, '2026-12-26');
    const latestJson = JSON.parse(fs.readFileSync(path.join(outDir, 'feed', 'latest.json'), 'utf8')) as {
      items: RepoCardItem[];
    };
    assert.equal(latestJson.items.find((i) => i.id === 'acme/shared')?.stars, 5000);
    const rssXml = fs.readFileSync(path.join(outDir, 'feed.xml'), 'utf8');
    assert.ok(rssXml.includes('Headline 26'));
    validateStaticBundle(outDir);
  } finally {
    fs.rmSync(existingDir, { recursive: true, force: true });
    fs.rmSync(outDir, { recursive: true, force: true });
  }
});

test('extractReadmeImages blocks modern badge/widget hosts and prioritizes demo screenshots over generic banners', () => {
  const readme = `
![Skills Badge](https://skills.sh/b/mattpocock/skills)
![ProductHunt](https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=123)
![DeepWiki](https://deepwiki.com/badge.svg)
![Glama](https://glama.ai/mcp/servers/demo/badge)
![Deploy](https://vercel.com/button)
![Top Banner](./assets/banner.png)
![Header](./docs/header.png)
![Live Demo](./docs/dashboard-screenshot.png)
![Terminal GIF](https://cdn.example.com/walkthrough.gif)
`;

  const images = extractReadmeImages(readme, 'acme', 'demo', 'main');
  assert.deepEqual(images, [
    'https://raw.githubusercontent.com/acme/demo/main/docs/dashboard-screenshot.png',
    'https://cdn.example.com/walkthrough.gif',
    'https://raw.githubusercontent.com/acme/demo/main/assets/banner.png',
    'https://raw.githubusercontent.com/acme/demo/main/docs/header.png',
  ]);
});

test('buildRssFeedXml aggregates multi-day briefings with deduplication and cover enclosures', () => {
  const mkItem = (id: string, img?: string): RepoCardItem => ({
    id,
    name: id.split('/')[1],
    owner: id.split('/')[0],
    avatarUrl: 'https://avatars.githubusercontent.com/u/1',
    defaultBranch: 'main',
    stars: 1000,
    starsDelta24h: 120,
    language: 'Rust',
    topics: ['rust'],
    category: 'rust-sys',
    zhTitle: `项目 ${id}`,
    painPoint: '解决性能瓶颈',
    highlights: ['高性能'],
    desc: 'Fast tool',
    images: img ? [img] : [],
    coverType: img ? 'readme' : 'poster',
    aspectHint: 1.0,
    htmlUrl: `https://github.com/${id}`,
  });

  const xml = buildRssFeedXml({
    date: '2026-12-30',
    updatedAt: '2026-12-30T03:00:00Z',
    dailyHeadline: 'Day 30 Headline',
    dailySummary: 'Day 30 Summary',
    dailyItems: [mkItem('acme/day30', 'https://cdn.example.com/shot.webp')],
    recentDailies: [
      {
        date: '2026-12-30',
        headline: 'Day 30 Headline',
        summary: 'Day 30 Summary',
        items: [mkItem('acme/day30', 'https://cdn.example.com/shot.webp')],
      },
      {
        date: '2026-12-29',
        headline: 'Day 29 Headline',
        summary: 'Day 29 Summary',
        items: [
          mkItem('acme/day30', 'https://cdn.example.com/old.png'), // duplicate id skipped
          mkItem('acme/day29'),
        ],
      },
    ],
    stacks,
  });

  assert.ok(xml.includes('<guid isPermaLink="false">gitwan:2026-12-30:acme/day30</guid>'));
  assert.ok(xml.includes('<guid isPermaLink="false">gitwan:2026-12-29:acme/day29</guid>'));
  assert.ok(!xml.includes('gitwan:2026-12-29:acme/day30'));
  assert.ok(xml.includes('<enclosure url="https://cdn.example.com/shot.webp" length="0" type="image/webp" />'));
  assert.ok(xml.includes('<media:content url="https://cdn.example.com/shot.webp" medium="image" />'));
});

test('v1.2 media extraction decodes &amp;, filters CSS tiny icons & QR codes, and preserves parens in filenames', () => {
  assert.equal(
    resolveGitHubAssetUrl('./docs/My (v2) Screenshot.png', 'acme', 'app', 'main'),
    'https://raw.githubusercontent.com/acme/app/main/docs/My%20(v2)%20Screenshot.png',
  );
  assert.equal(
    resolveGitHubAssetUrl('./docs/shot.png "Nice title"', 'acme', 'app', 'main'),
    'https://raw.githubusercontent.com/acme/app/main/docs/shot.png',
  );
  assert.equal(parseDimensionAttr('<img src="a.png" style="width: 24px; height: 24px" />', 'width'), 24);

  const readme = `
<img src="https://cdn.example.com/signed.png?w=800&amp;token=abc" width="800" alt="Hero preview" />
<img src="https://cdn.example.com/tiny-css.png" style="width:24px" alt="Icon" />
<img src="./docs/wxpay_qrcode.png" alt="微信赞赏" />
![Bottom Shot](./docs/bottom.png)
`;
  const images = extractReadmeImages(readme, 'acme', 'app', 'main');
  assert.deepEqual(images, [
    'https://cdn.example.com/signed.png?w=800&token=abc',
    'https://raw.githubusercontent.com/acme/app/main/docs/bottom.png',
  ]);
});

test('v1.2 anti-spam gate, incremental AI cache, <think> stripping, and circuit-break propagation', async () => {
  const refMs = Date.parse('2026-12-30T00:00:00Z');
  assert.equal(
    isSuspiciousSpamRepo(
      { name: 'codex-jailbreak', desc: 'no-filter generator', stars: 1200, forks: 10, createdAt: '2026-12-25T00:00:00Z' },
      refMs,
    ),
    true,
  );
  assert.equal(
    isSuspiciousSpamRepo(
      { name: 'star-farm-demo', desc: 'normal desc', stars: 1500, forks: 5, createdAt: '2026-12-26T00:00:00Z' },
      refMs,
    ),
    true,
  );
  assert.equal(
    isSuspiciousSpamRepo(
      { name: 'legit-tool', desc: 'Fast CLI built in Rust', stars: 800, forks: 45, createdAt: '2026-12-26T00:00:00Z' },
      refMs,
    ),
    false,
  );

  // <think> block stripping with braces inside thoughts
  const extracted = extractJsonObject('<think>Consider {invalid: json} first.</think>\n```json\n{"headline":"今日热点","summary":"趋势总结"}\n```') as Record<string, string>;
  assert.equal(extracted.headline, '今日热点');

  // Incremental cache skips unchanged repos & normalizes full GitHub URL IDs
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls++;
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: '<think>planning {x}</think>{"items":[{"id":"https://github.com/acme/new-one","zhTitle":"全新极客工具","painPoint":"高效构建","highlights":["快"]}]}',
            },
          },
        ],
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  try {
    const cands: RawRepoCandidate[] = [
      {
        id: 'acme/cached-one',
        name: 'cached-one',
        owner: 'acme',
        avatarUrl: 'https://avatars.githubusercontent.com/u/1',
        defaultBranch: 'main',
        stars: 500,
        starsDelta24h: 10,
        forks: 20,
        language: 'Rust',
        license: 'MIT',
        topics: ['rust'],
        category: 'rust-sys',
        desc: 'Unchanged desc',
        htmlUrl: 'https://github.com/acme/cached-one',
        trendingSource: 'stack',
      },
      {
        id: 'acme/new-one',
        name: 'new-one',
        owner: 'acme',
        avatarUrl: 'https://avatars.githubusercontent.com/u/1',
        defaultBranch: 'main',
        stars: 300,
        starsDelta24h: 50,
        forks: 20,
        language: 'Go',
        license: 'MIT',
        topics: ['golang'],
        category: 'backend',
        desc: 'Brand new repo',
        htmlUrl: 'https://github.com/acme/new-one',
        trendingSource: 'new_7d',
      },
    ];
    const existingCache = new Map([
      [
        'acme/cached-one',
        { zhTitle: '已缓存标题', painPoint: '复用历史洗稿', highlights: ['缓存命中'], desc: 'Unchanged desc' },
      ],
    ]);
    const provider = resolveLlmProvider({
      LLM_API_KEY: 'sk-test',
      LLM_BASE_URL: 'https://api.example.com/v1',
      LLM_MODEL: 'deepseek-reasoner',
    });
    const out = await enrichCandidatesBatch(cands, provider, 12, { batchDelayMs: 0, existingCache });
    assert.equal(fetchCalls, 1);
    assert.equal(out.get('acme/cached-one')?.zhTitle, '已缓存标题');
    assert.equal(out.get('acme/new-one')?.zhTitle, '全新极客工具');
    assert.equal(out.get('acme/new-one')?.aiEnriched, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('v1.2 partial cooldown relaxation, MRSS extensionless covers, sitemap.xml, backfill safety, and CLI --key=value', () => {
  const args = parseCliArgs(['--date=2026-12-30', '--out-dir', './out', '--skip-social']);
  assert.equal(args.date, '2026-12-30');
  assert.equal(args['out-dir'], './out');
  assert.equal(args['skip-social'], 'true');

  const mkItem = (id: string, stars: number, category: string, img?: string): RepoCardItem => ({
    id,
    name: id.split('/')[1],
    owner: id.split('/')[0],
    avatarUrl: 'https://avatars.githubusercontent.com/u/1',
    defaultBranch: 'main',
    stars,
    starsDelta24h: 100,
    language: 'Rust',
    topics: ['rust'],
    category,
    zhTitle: `Title ${id}`,
    painPoint: 'Pain point',
    highlights: ['Fast'],
    desc: 'Desc',
    images: img ? [img] : [],
    coverType: img ? 'social' : 'poster',
    aspectHint: 1.0,
    htmlUrl: `https://github.com/${id}`,
    trendingSource: 'trending_daily',
    aiEnriched: true,
  });

  // Partial cooldown: 1 eligible + 8 cooled should relax to fill floor (8) instead of returning only 1 item
  const pool: RepoCardItem[] = [mkItem('acme/fresh', 900, 'ai')];
  const entries: HistoryIndexJson['entries'] = {};
  for (let i = 1; i <= 8; i++) {
    const id = `acme/cooled-${i}`;
    pool.push(mkItem(id, 1000 + i * 10, stacks[i % stacks.length].id));
    entries[id] = { id, lastFeaturedAt: `2026-12-${String(15 + i).padStart(2, '0')}`, starsAtFeatured: 1000 };
  }
  const picked = selectDailyItems(pool, { updatedAt: '2026-12-26T00:00:00Z', entries }, '2026-12-26', {
    targetCount: 10,
    cooldownDays: 14,
  });
  assert.equal(picked.length, 8);
  assert.equal(picked[0].id, 'acme/fresh');

  // Extensionless repository-images cover gets MRSS <media:content> and pubDate is clamped <= lastBuildDate
  const rss = buildRssFeedXml({
    date: '2026-12-30',
    updatedAt: '2026-12-29T22:30:00Z',
    dailyHeadline: 'Early UTC+8 Run',
    dailySummary: 'Summary',
    dailyItems: [mkItem('acme/social', 500, 'ai', 'https://repository-images.githubusercontent.com/12345/card')],
    stacks,
  });
  assert.ok(rss.includes('xmlns:media="http://search.yahoo.com/mrss/"'));
  assert.ok(rss.includes('<media:content url="https://repository-images.githubusercontent.com/12345/card" medium="image" />'));
  assert.ok(rss.includes('<pubDate>Tue, 29 Dec 2026 22:30:00 GMT</pubDate>'));

  const sitemap = buildSitemapXml({
    siteUrl: 'https://fork.github.io/gitwan',
    updatedAt: '2026-12-30T00:00:00Z',
    availableDailies: ['2026-12-30', '2026-12-29'],
  });
  assert.ok(sitemap.includes('<loc>https://fork.github.io/gitwan/</loc>'));
  assert.ok(sitemap.includes('<loc>https://fork.github.io/gitwan/feed.xml</loc>'));

  // Backfill must not overwrite newer history_index entries or channel stats, and custom stack counts validate cleanly
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'gitwan-bf-1-'));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'gitwan-bf-2-'));
  try {
    const customStacks = stacks.slice(0, 3);
    buildStaticSite({
      date: '2026-12-26',
      outDir: dir1,
      stacks: customStacks,
      allItems: [mkItem('acme/shared', 5000, 'ai')],
      dailyItems: [mkItem('acme/shared', 5000, 'ai')],
      dailyHeadline: 'H26',
      dailySummary: 'S26',
      updatedHistory: { updatedAt: '2026-12-26T00:00:00Z', entries: {} },
    });
    const snap = loadExistingRepoSnapshots(dir1);
    assert.equal(snap.priorStarsById.get('acme/shared'), 5000);
    assert.equal(snap.enrichedCache.get('acme/shared')?.zhTitle, 'Title acme/shared');

    const prevHistory = JSON.parse(fs.readFileSync(path.join(dir1, 'history_index.json'), 'utf8')) as HistoryIndexJson;
    buildStaticSite({
      date: '2026-12-20',
      outDir: dir2,
      existingDir: dir1,
      stacks: customStacks,
      allItems: [mkItem('acme/shared', 1200, 'ai')],
      dailyItems: [mkItem('acme/shared', 1200, 'ai')],
      dailyHeadline: 'H20',
      dailySummary: 'S20',
      updatedHistory: prevHistory,
    });
    const afterHistory = JSON.parse(fs.readFileSync(path.join(dir2, 'history_index.json'), 'utf8')) as HistoryIndexJson;
    assert.equal(afterHistory.entries['acme/shared'].lastFeaturedAt, '2026-12-26');
    assert.equal(afterHistory.entries['acme/shared'].starsAtFeatured, 5000);
    const chAi = JSON.parse(fs.readFileSync(path.join(dir2, 'channels', 'ai.json'), 'utf8')) as { items: RepoCardItem[] };
    assert.equal(chAi.items[0].stars, 5000);
    validateStaticBundle(dir2);
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

function mkRaw(id: string, overrides: Partial<RawRepoCandidate> = {}): RawRepoCandidate {
  return {
    id,
    name: id.split('/')[1],
    owner: id.split('/')[0],
    avatarUrl: 'https://avatars.githubusercontent.com/u/1',
    defaultBranch: 'main',
    stars: 1000,
    starsDelta24h: 50,
    forks: 40,
    language: 'Rust',
    license: 'MIT',
    topics: ['rust'],
    category: 'rust-sys',
    desc: 'Test repository',
    htmlUrl: `https://github.com/${id}`,
    trendingSource: 'stack',
    ...overrides,
  };
}

function makeCardItem(id: string, overrides: Partial<RepoCardItem> = {}): RepoCardItem {
  return {
    id,
    name: id.split('/')[1],
    owner: id.split('/')[0],
    avatarUrl: 'https://avatars.githubusercontent.com/u/1',
    defaultBranch: 'main',
    stars: 1000,
    starsDelta24h: 100,
    language: 'Rust',
    license: 'MIT',
    topics: ['rust'],
    category: 'rust-sys',
    zhTitle: `Title ${id}`,
    painPoint: 'Pain point',
    highlights: ['Fast'],
    desc: 'Desc',
    images: [],
    coverType: 'poster',
    aspectHint: 1.0,
    htmlUrl: `https://github.com/${id}`,
    trendingSource: 'new_7d',
    ...overrides,
  };
}

test('v1.3 starsDelta24h normalizes multi-day growth, preserves same-day delta, and loads channel/daily snapshots', () => {
  const repo = { full_name: 'acme/x', stargazers_count: 1250 };
  assert.equal(
    estimateStarDelta24h(repo, 'stack', 250, '2026-12-30', {
      stars: 1000,
      updatedAt: '2026-12-28T06:30:00+08:00',
      starsDelta24h: 50,
    }),
    250,
  );
  assert.equal(
    estimateStarDelta24h(repo, 'stack', 0, '2026-12-30', {
      stars: 1000,
      updatedAt: '2026-12-28T06:30:00+08:00',
      starsDelta24h: 50,
    }),
    125,
  );
  // Reversed argument order works as well
  assert.equal(
    estimateStarDelta24h(
      repo,
      'stack',
      0,
      { stars: 1000, updatedAt: '2026-12-28T06:30:00+08:00', starsDelta24h: 50 },
      '2026-12-30',
    ),
    125,
  );
  const sameDaySnapshot = {
    stars: 1000,
    updatedAt: '2026-12-30T06:30:00+08:00',
    starsDelta24h: 88,
  };
  assert.equal(
    estimateStarDelta24h(
      { full_name: 'acme/x', stargazers_count: 1000 },
      'stack',
      0,
      '2026-12-30',
      sameDaySnapshot,
    ),
    88,
  );
  assert.equal(
    estimateStarDelta24h(
      { full_name: 'acme/x', stargazers_count: 990 },
      'stack',
      0,
      '2026-12-30',
      sameDaySnapshot,
    ),
    88,
  );
  assert.equal(
    estimateStarDelta24h(
      { full_name: 'acme/x', stargazers_count: 1010 },
      'stack',
      0,
      '2026-12-30',
      sameDaySnapshot,
    ),
    88,
  );
  // Snapshots older than 10 days must not treat cumulative multi-week growth as a 24h delta
  const staleDelta = estimateStarDelta24h(
    { full_name: 'acme/x', stargazers_count: 4000 },
    'stack',
    0,
    '2026-12-30',
    { stars: 1000, updatedAt: '2026-11-30T06:30:00+08:00', starsDelta24h: 100 },
  );
  assert.equal(staleDelta, 80);

  const prev = makeCardItem('acme/keep', { stars: 1000, starsDelta24h: 240 });
  const incoming = makeCardItem('acme/keep', { stars: 1000, starsDelta24h: 0 });
  const sameDayMerged = mergeRepoLists([incoming], [prev], 5, {
    isSameDayRerun: true,
    referenceDate: '2026-12-30',
  });
  assert.equal(sameDayMerged.find((i) => i.id === 'acme/keep')?.starsDelta24h, 240);
  const nextDayMerged = mergeRepoLists([incoming], [prev], 5, {
    isSameDayRerun: false,
    referenceDate: '2026-12-31',
  });
  assert.equal(nextDayMerged.find((i) => i.id === 'acme/keep')?.starsDelta24h, 0);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitwan-snap-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'channels'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'daily'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'feed', 'weeks'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'feed', 'weeks', '2026-W50.json'),
      JSON.stringify({
        week: '2026-W50',
        updatedAt: '2026-12-10T00:00:00Z',
        items: [
          makeCardItem('acme/channel-item', {
            stars: 2500,
            starsDelta24h: 120,
            aiEnriched: true,
            zhTitle: '旧周缓存',
          }),
        ],
      }),
    );
    fs.writeFileSync(
      path.join(tmpDir, 'channels', 'ai.json'),
      JSON.stringify({
        id: 'ai',
        name: 'AI & Agent',
        updatedAt: '2026-12-20T06:30:00Z',
        items: [
          makeCardItem('acme/channel-item', {
            stars: 3000,
            starsDelta24h: 77,
            aiEnriched: true,
            zhTitle: '渠道缓存',
          }),
        ],
      }),
    );
    fs.writeFileSync(
      path.join(tmpDir, 'daily', '2026-12-19.json'),
      JSON.stringify({
        date: '2026-12-19',
        headline: 'H',
        summary: 'S',
        items: [
          makeCardItem('acme/daily-only', {
            stars: 500,
            starsDelta24h: 9,
            aiEnriched: true,
            zhTitle: '日报缓存',
          }),
        ],
      }),
    );
    const snap = loadExistingRepoSnapshots(tmpDir);
    assert.equal(snap.enrichedCache.get('acme/channel-item')?.zhTitle, '渠道缓存');
    assert.equal(snap.enrichedCache.get('acme/daily-only')?.zhTitle, '日报缓存');
    assert.deepEqual(snap.priorSnapshotsById.get('acme/channel-item'), {
      stars: 3000,
      updatedAt: '2026-12-20T06:30:00Z',
      starsDelta24h: 77,
    });
    assert.equal(
      snap.priorSnapshotsById.get('acme/daily-only')?.updatedAt,
      '2026-12-19T06:30:00+08:00',
    );
    assert.equal(snap.priorStarsById.get('acme/channel-item'), 3000);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v1.3 fetchGitHubCandidates forwards health metadata, filters disabled repos, uses pushed qualifier, and reads encoded-branch surrogate-safe READMEs', async () => {
  const jobs = buildStackSearchJobs(stacks, '2026-12-01', 15, '2026-06-01');
  assert.ok(jobs.every((j) => j.query.includes('pushed:>2026-12-01')));
  assert.ok(
    jobs.some(
      (j) =>
        j.query.includes('topic:ai-agent') &&
        j.query.includes('created:>2026-06-01') &&
        j.query.includes('pushed:>2026-12-01'),
    ),
  );
  assert.ok(
    jobs.some(
      (j) =>
        j.query.includes('topic:llm') &&
        !j.query.includes('created:>2026-06-01') &&
        j.query.includes('pushed:>2026-12-01'),
    ),
  );

  const originalFetch = globalThis.fetch;
  const searchUrls: string[] = [];
  const rawUrls: string[] = [];
  const longReadme = 'a'.repeat(29999) + '😀' + 'tail-data';
  const searchItem = (fullName: string, overrides: Record<string, unknown> = {}) => {
    const [owner, name] = fullName.split('/');
    return {
      full_name: fullName,
      name,
      owner: {
        login: owner,
        avatar_url: 'https://avatars.githubusercontent.com/u/1',
        type: 'Organization',
      },
      default_branch: 'main',
      stargazers_count: 800,
      forks_count: 40,
      language: 'TypeScript',
      license: { spdx_id: 'MIT' },
      topics: ['llm', 'agent'],
      description: 'Valid AI developer tool',
      html_url: `https://github.com/${fullName}`,
      homepage: `https://example.com/${name}`,
      open_issues_count: 7,
      ...overrides,
    };
  };
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('raw.githubusercontent.com')) {
      rawUrls.push(url);
      return new Response(longReadme, { status: 200 });
    }
    if (url.includes('/search/repositories')) {
      searchUrls.push(url);
      return new Response(
        JSON.stringify({
          items: [
            searchItem('acme/disabled', { disabled: true, stargazers_count: 999 }),
            searchItem('acme/meta', {
              default_branch: 'feat/icon#1',
              stargazers_count: 1200,
              homepage: 'https://example.com/meta',
              open_issues_count: 42,
            }),
            searchItem('acme/self', {
              homepage: 'https://github.com/acme/self/',
              open_issues_count: 0,
              stargazers_count: 900,
              owner: {
                login: 'acme',
                avatar_url: 'https://avatars.githubusercontent.com/u/1',
                type: 'User',
              },
            }),
            searchItem('acme/unsafe', {
              homepage: 'javascript:alert(1)',
              open_issues_count: 3,
              stargazers_count: 850,
            }),
          ],
        }),
        { status: 200 },
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;

  try {
    const candidates = await fetchGitHubCandidates(stacks.slice(0, 1), {
      token: 'test-token',
      maxPerSearch: 5,
      maxTotalCandidates: 10,
      skipTrending: true,
      referenceDate: '2026-12-30',
      priorSnapshotsById: new Map([
        [
          'acme/meta',
          { stars: 1000, updatedAt: '2026-12-28T06:30:00+08:00', starsDelta24h: 50 },
        ],
      ]),
    });
    const ids = candidates.map((c) => c.id);
    assert.ok(!ids.includes('acme/disabled'));

    const meta = candidates.find((c) => c.id === 'acme/meta');
    assert.ok(meta);
    assert.equal(meta.starsDelta24h, 100);
    assert.equal(meta.homepage, 'https://example.com/meta');
    assert.equal(meta.openIssues, 42);
    assert.equal(meta.ownerType, 'Organization');
    assert.equal(meta.defaultBranch, 'feat/icon#1');

    const self = candidates.find((c) => c.id === 'acme/self');
    assert.equal(self?.homepage, undefined);
    assert.equal(self?.openIssues, 0);
    assert.equal(self?.ownerType, 'User');

    const unsafe = candidates.find((c) => c.id === 'acme/unsafe');
    assert.equal(unsafe?.homepage, undefined);

    assert.ok(
      rawUrls.some((u) =>
        u.startsWith('https://raw.githubusercontent.com/acme/meta/feat/icon%231/README.md'),
      ),
    );
    assert.ok(meta.readmeRaw && meta.readmeRaw.length <= 30000);
    assert.ok(meta.readmeRaw && !/[\uD800-\uDBFF]$/.test(meta.readmeRaw));

    const decodedQueries = searchUrls.map(
      (u) => new URL(u).searchParams.get('q') ?? '',
    );
    assert.ok(
      decodedQueries.some(
        (q) => q.includes('topic:ai-agent') && q.includes('created:>') && q.includes('pushed:>'),
      ),
    );
    assert.ok(
      decodedQueries.some(
        (q) => q.includes('topic:llm') && q.includes('pushed:>') && !q.includes('created:>'),
      ),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('v1.3 enrich resilience: excerpt cleanup, prefix/trailing think tags, max_completion_tokens, 402/model_not_found, batch size 8 & 2-way concurrency', async () => {
  const rawMd = [
    '<!-- hidden comment -->',
    '[![Build](https://img.shields.io/badge/build-passing-green)](https://github.com/acme/x/actions)',
    '<p align="center">',
    '  <a href="https://github.com/acme/x"><img src="https://img.shields.io/badge/a-b-red" alt="badge"></a>',
    '</p>',
    '[English](./README.md) | [简体中文](./README.zh-CN.md) | [日本語](./README.ja.md)',
    '',
    '# Cool Tool',
    'A **fast** CLI that turns `<img src="x">` into clean output.',
    '```js',
    'console.log("hidden");',
    '```',
  ].join('\n');
  const excerpt = stripMarkdownForExcerpt(rawMd, 400);
  assert.ok(!excerpt.includes('shields.io'));
  assert.ok(!excerpt.includes('English'));
  assert.ok(!excerpt.includes('简体中文'));
  assert.ok(!excerpt.includes('hidden comment'));
  assert.ok(!excerpt.includes('console.log'));
  assert.ok(!excerpt.includes('<img'));
  assert.ok(excerpt.includes('Cool Tool'));
  assert.ok(excerpt.includes('fast'));
  assert.ok(excerpt.includes('clean output'));

  const surrogateExcerpt = stripMarkdownForExcerpt('a'.repeat(399) + '😀' + 'zzz', 400);
  assert.ok(surrogateExcerpt.length <= 400);
  assert.ok(!/[\uD800-\uDBFF]$/.test(surrogateExcerpt));

  const prefixThought = extractJsonObject(
    'Let me reason {bad} first. \x3c/think\x3e\n{"headline":"前缀思考","summary":"ok"}',
  ) as Record<string, string>;
  assert.equal(prefixThought.headline, '前缀思考');
  const trailingThought = extractJsonObject(
    '{"headline":"尾随思考","summary":"ok"} \x3cthink\x3e unfinished {bad}',
  ) as Record<string, string>;
  assert.equal(trailingThought.headline, '尾随思考');

  const provider = resolveLlmProvider({
    LLM_API_KEY: 'sk-test',
    LLM_BASE_URL: 'https://api.example.com/v1',
    LLM_MODEL: 'o4-mini',
  });
  const originalFetch = globalThis.fetch;
  try {
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      bodies.push(body);
      if (body.max_tokens !== undefined) {
        return new Response(
          "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
          { status: 400 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  items: [
                    {
                      id: 'acme/tok',
                      zhTitle: '令牌兼容工具',
                      painPoint: '解决参数兼容',
                      highlights: ['低成本'],
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const out = await enrichCandidatesBatch([mkRaw('acme/tok')], provider, 8, {
      batchDelayMs: 0,
    });
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].max_tokens, 4096);
    assert.equal(bodies[1].max_completion_tokens, 4096);
    assert.equal(bodies[1].max_tokens, undefined);
    assert.equal(out.get('acme/tok')?.aiEnriched, true);

    let calls402 = 0;
    globalThis.fetch = (async () => {
      calls402++;
      return new Response('Payment Required', { status: 402 });
    }) as typeof fetch;
    await enrichCandidatesBatch([mkRaw('acme/a'), mkRaw('acme/b')], provider, 1, {
      batchDelayMs: 0,
    });
    assert.equal(calls402, 1);

    let modelCalls = 0;
    globalThis.fetch = (async () => {
      modelCalls++;
      return new Response(
        JSON.stringify({ error: { code: 'model_not_found', message: 'The model does not exist' } }),
        { status: 400 },
      );
    }) as typeof fetch;
    await enrichCandidatesBatch([mkRaw('acme/a'), mkRaw('acme/b')], provider, 1, {
      batchDelayMs: 0,
    });
    assert.equal(modelCalls, 1);

    const batchSizes: number[] = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role?: string; content?: string }>;
      };
      const userPrompt = body.messages?.find((m) => m.role === 'user')?.content ?? '{}';
      const parsedPrompt = JSON.parse(userPrompt) as { repos?: unknown[] };
      batchSizes.push(Array.isArray(parsedPrompt.repos) ? parsedPrompt.repos.length : -1);
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"items":[]}' } }] }),
        { status: 200 },
      );
    }) as typeof fetch;
    const nine = Array.from({ length: 9 }, (_, i) => mkRaw(`acme/many-${i}`));
    await enrichCandidatesBatch(nine, provider, undefined, { batchDelayMs: 0 });
    assert.deepEqual([...batchSizes].sort((a, b) => b - a), [8, 1]);

    let active = 0;
    let maxActive = 0;
    globalThis.fetch = (async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 25));
      active--;
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"items":[]}' } }] }),
        { status: 200 },
      );
    }) as typeof fetch;
    const four = Array.from({ length: 4 }, (_, i) => mkRaw(`acme/conc-${i}`));
    await enrichCandidatesBatch(four, provider, 1, { batchDelayMs: 0 });
    assert.equal(maxActive, 2);

    let fatalCalls = 0;
    globalThis.fetch = (async () => {
      fatalCalls++;
      await new Promise((resolve) => setTimeout(resolve, 15));
      return new Response('Unauthorized', { status: 401 });
    }) as typeof fetch;
    await enrichCandidatesBatch(four, provider, 1, { batchDelayMs: 0 });
    assert.ok(fatalCalls >= 1 && fatalCalls <= 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('v1.3 determinism: computeFeedRankScore anchored to date, sitemap lastmod follows latestDaily, RSS pubDate stable and HTML escaped', () => {
  const item = makeCardItem('acme/det', { createdAt: '2026-12-01T00:00:00Z' });
  const recent = computeFeedRankScore(item, '2026-12-20');
  const ancient = computeFeedRankScore(item, '2027-06-01');
  assert.equal(recent - ancient, 32);
  assert.equal(computeFeedRankScore(item, '2026-12-20'), recent);

  const sitemap = buildSitemapXml({
    siteUrl: 'https://fork.github.io/gitwan',
    updatedAt: '2026-12-20T00:00:00Z',
    availableDailies: ['2026-12-26', '2026-12-25'],
    latestDaily: '2026-12-26',
  });
  assert.ok(
    sitemap.includes(
      '<loc>https://fork.github.io/gitwan/</loc>\n    <lastmod>2026-12-26</lastmod>',
    ),
  );
  assert.ok(
    sitemap.includes(
      '<loc>https://fork.github.io/gitwan/feed.xml</loc>\n    <lastmod>2026-12-26</lastmod>',
    ),
  );

  const xml = buildRssFeedXml({
    date: '2026-12-30',
    updatedAt: '2026-12-31T12:00:00Z',
    siteUrl: 'https://gitwan.example.com',
    dailyHeadline: 'H',
    dailySummary: 'S',
    stacks,
    dailyItems: [
      makeCardItem('acme/edge', {
        zhTitle: 'Edge <script>alert(1)</script>',
        painPoint: 'Fast & safe',
        highlights: ['<b>fast</b>'],
        license: 'MIT',
        language: 'Go',
        coverType: 'readme',
        images: ['https://cdn.example.com/edge.png?a=1&b=2'],
      }),
    ],
  });
  assert.ok(xml.includes('<pubDate>Tue, 29 Dec 2026 22:30:00 GMT</pubDate>'));
  assert.ok(xml.includes('<content:encoded><![CDATA['));
  assert.ok(!xml.includes('<script>'));
  assert.ok(xml.includes('&lt;script&gt;'));
  assert.ok(xml.includes('src="https://cdn.example.com/edge.png?a=1&amp;b=2"'));
});
