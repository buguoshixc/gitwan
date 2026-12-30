import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildRssFeedXml,
  buildSitemapXml,
  buildStaticSite,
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
} from '../src/enrich_ai.js';
import {
  extractCustomSocialPreview,
  extractReadmeImages,
  parseDimensionAttr,
  resolveCoverMedia,
  resolveGitHubAssetUrl,
} from '../src/extract_media.js';
import {
  buildStackSearchJobs,
  classifyStack,
  fetchGitHubCandidates,
  isSuspiciousSpamRepo,
  mergeRepoCandidate,
  parseTrendingHtml,
} from '../src/fetch_github.js';
import { parseCliArgs } from '../src/index.js';
import type { HistoryIndexJson, RawRepoCandidate, RepoCardItem, StackConfig } from '../src/types.js';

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
