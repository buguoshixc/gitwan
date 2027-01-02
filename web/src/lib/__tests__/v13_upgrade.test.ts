import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearStaticFeedCache,
  fetchDailyBriefing,
  fetchManifest,
  fetchRollingCuratedPool,
} from '../staticFeedApi';
import { isSafeHttpUrl } from '../urlSafety';
import { buildComparisonMarkdown } from '../compare';
import {
  exportLocalBackup,
  exportNotesAsMarkdown,
  mergeNotesByUpdatedAt,
  mergeSubscribedStacks,
  parseAndValidateBackup,
} from '../backup';
import { rankCustomChannelItems, rerankCandidates } from '../interestEngine';
import { extractReadmeBaseDir, processReadme, resolveAssetUrl } from '../readmePreprocessor';
import {
  computeCodeChallengeS256,
  consumeOAuthCallbackFromLocation,
  createPkcePair,
  exchangeOAuthCode,
} from '../githubOAuth';
import { parseHashRoute } from '../router';
import {
  aiBatchTranslateRepos,
  aiComplete,
  aiStreamChat,
  extractJsonObject,
  type AiRuntimeConfig,
} from '../aiClient';
import { fetchReadmeWithChineseProbe, parseGitHubRepoInput } from '../githubApi';
import { buildDailyMarkdownDigest, buildSubscriptionsOpml } from '../exporters';
import { getMaintenancePulse, isNewStarRepo } from '../repoInsights';
import { storage } from '../storage';
import swSource from '../../../public/sw.js?raw';
import type { AppSettings, DailyBriefing, InterestEvidence, RepoItem } from '../../types/gitwan';

function makeRepo(id: string, overrides: Partial<RepoItem> = {}): RepoItem {
  const [owner, name] = id.split('/');
  return {
    id,
    owner,
    name,
    avatarUrl: '',
    defaultBranch: 'main',
    stars: 300,
    starsDelta24h: 20,
    language: 'Rust',
    topics: ['cli'],
    category: 'rust-sys',
    zhTitle: `${name} 中文标题`,
    painPoint: '痛点',
    highlights: ['快'],
    desc: 'Fast tool',
    images: [],
    coverType: 'poster',
    aspectHint: 1,
    htmlUrl: `https://github.com/${id}`,
    ...overrides,
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('fetchRollingCuratedPool fast path, fallback & snapshot pinning', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
    clearStaticFeedCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearStaticFeedCache();
  });

  it('uses feed/pool.json single-request fast path and deduplicates items', async () => {
    const urls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/manifest.json')) {
        return jsonResponse({
          schemaVersion: 1,
          updatedAt: '2026-12-28T00:00:00Z',
          latestDaily: '2026-12-28',
          availableDailies: ['2026-12-28'],
          feedWeeks: ['2026-W51', '2026-W52', '2026-W53'],
          stacks: [],
          poolPath: 'feed/pool.json',
        });
      }
      if (url.endsWith('/feed/pool.json')) {
        return jsonResponse({
          items: [
            makeRepo('acme/alpha'),
            makeRepo('ACME/ALPHA', { zhTitle: 'duplicate' }),
            makeRepo('acme/beta'),
          ],
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const items = await fetchRollingCuratedPool('https://data.example.com', true);
    expect(items.map((i) => i.id)).toEqual(['acme/alpha', 'acme/beta']);
    expect(urls.filter((u) => u.endsWith('/manifest.json'))).toHaveLength(1);
    expect(urls.filter((u) => u.endsWith('/feed/pool.json'))).toHaveLength(1);
    expect(urls.some((u) => u.includes('/feed/weeks/'))).toBe(false);
  });

  it('falls back seamlessly to feed/weeks/*.json when pool.json is missing', async () => {
    const urls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/manifest.json')) {
        return jsonResponse({
          schemaVersion: 1,
          updatedAt: '2026-12-28T00:00:00Z',
          latestDaily: '2026-12-28',
          availableDailies: ['2026-12-28'],
          feedWeeks: ['2026-W52', '2026-W53'],
          stacks: [],
        });
      }
      if (url.endsWith('/feed/pool.json')) {
        return new Response('Not Found', { status: 404 });
      }
      if (url.endsWith('/feed/weeks/2026-W52.json')) {
        return jsonResponse({ week: '2026-W52', updatedAt: '2026-12-28', items: [makeRepo('acme/old')] });
      }
      if (url.endsWith('/feed/weeks/2026-W53.json')) {
        return jsonResponse({
          week: '2026-W53',
          updatedAt: '2026-12-28',
          items: [makeRepo('acme/new'), makeRepo('ACME/OLD')],
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const items = await fetchRollingCuratedPool('https://legacy.example.com', true);
    expect(items.map((i) => i.id)).toEqual(['acme/old', 'acme/new']);
    expect(urls.some((u) => u.endsWith('/feed/weeks/2026-W52.json'))).toBe(true);
    expect(urls.some((u) => u.endsWith('/feed/weeks/2026-W53.json'))).toBe(true);
  });

  it('respects manifest.poolPath override', async () => {
    const urls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.endsWith('/manifest.json')) {
        return jsonResponse({
          schemaVersion: 1,
          updatedAt: '2026-12-28T00:00:00Z',
          latestDaily: '2026-12-28',
          availableDailies: ['2026-12-28'],
          feedWeeks: [],
          stacks: [],
          poolPath: 'feed/custom-pool.json',
        });
      }
      if (url.endsWith('/feed/custom-pool.json')) {
        return jsonResponse({ items: [makeRepo('acme/custom')] });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const items = await fetchRollingCuratedPool('https://custom.example.com', true);
    expect(items.map((i) => i.id)).toEqual(['acme/custom']);
    expect(urls.some((u) => u.endsWith('/feed/custom-pool.json'))).toBe(true);
  });

  it('protects manifest.json snapshot when trimming persisted snapshots to 14', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/manifest.json')) {
        return jsonResponse({
          schemaVersion: 1,
          updatedAt: '2026-12-28T00:00:00Z',
          latestDaily: '2026-12-28',
          availableDailies: ['2026-12-28'],
          feedWeeks: [],
          stacks: [],
        });
      }
      const daily = url.match(/\/daily\/(\d{4}-\d{2}-\d{2})\.json$/);
      if (daily) {
        return jsonResponse({ date: daily[1], headline: 'h', summary: 's', items: [] });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    await fetchManifest('https://pin.example.com', true);
    for (let i = 1; i <= 16; i++) {
      const day = String(i).padStart(2, '0');
      await fetchDailyBriefing(`2026-01-${day}`, 'https://pin.example.com', true);
    }

    const snapKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('gitwan_web_v1_feed_snap_::')) snapKeys.push(key);
    }
    const manifestKey = snapKeys.find((k) => k.endsWith('::manifest.json'));
    expect(manifestKey).toBeTruthy();
    expect(localStorage.getItem(manifestKey!)).not.toBeNull();
    expect(snapKeys.length).toBeLessThanOrEqual(14);
  });
});

describe('urlSafety HTTPS-only default & compare markdown safety', () => {
  it('rejects cleartext http by default and only allows local/LAN hosts with allowLocalHttp', () => {
    expect(isSafeHttpUrl('https://github.com/a/b')).toBe(true);
    expect(isSafeHttpUrl('http://example.com')).toBe(false);
    expect(isSafeHttpUrl('http://github.com/a/b')).toBe(false);
    expect(isSafeHttpUrl('http://localhost:11434/v1')).toBe(false);
    expect(isSafeHttpUrl('http://localhost:11434/v1', { allowLocalHttp: true })).toBe(true);
    expect(isSafeHttpUrl('http://127.0.0.1:8787', { allowLocalHttp: true })).toBe(true);
    expect(isSafeHttpUrl('http://192.168.1.10:8080', { allowLocalHttp: true })).toBe(true);
    expect(isSafeHttpUrl('http://10.0.0.2:8080', { allowLocalHttp: true })).toBe(true);
    expect(isSafeHttpUrl('http://evil.example.com', { allowLocalHttp: true })).toBe(false);
  });

  it('falls back to a safe GitHub link in comparison markdown for unsafe htmlUrl', () => {
    const unsafe = makeRepo('acme/demo', { htmlUrl: 'http://insecure.example.com/acme/demo' });
    const md = buildComparisonMarkdown([unsafe]);
    expect(md).toContain('[acme/demo](https://github.com/acme/demo)');
    expect(md).not.toContain('insecure.example.com');
  });

  it('rejects external cleartext custom data URLs in backups but accepts local HTTP', () => {
    const exported = exportLocalBackup({
      collections: [],
      readLaterIds: [],
      notes: {},
      customChannels: [],
      settings: {
        customDataBaseUrl: 'http://evil.example.com/data',
        aiBaseUrl: 'http://localhost:11434/v1',
      },
    });
    expect(exported.settings.customDataBaseUrl).toBeUndefined();
    expect(exported.settings.aiBaseUrl).toBe('http://localhost:11434/v1');

    const local = exportLocalBackup({
      collections: [],
      readLaterIds: [],
      notes: {},
      customChannels: [],
      settings: { customDataBaseUrl: 'http://localhost:5173/data' },
    });
    expect(local.settings.customDataBaseUrl).toBe('http://localhost:5173/data');
  });
});

describe('backup integrity, blockedTopics normalization & tags/starredIds', () => {
  it('normalizes Flutter unprefixed blockedTopics into cat/lang/topic keys', () => {
    const parsed = parseAndValidateBackup(
      JSON.stringify({
        version: 1,
        blockedTopics: ['llm', 'Rust', 'AI', 'Custom-Tag', 'lang:Go', 'TOPIC:Crypto'],
      }),
    );
    expect(parsed.version).toBe(1);
    expect(parsed.blockedTopics).toEqual([
      'topic:llm',
      'lang:rust',
      'cat:ai',
      'topic:custom-tag',
      'lang:go',
      'topic:crypto',
    ]);

    const exported = exportLocalBackup({
      collections: [],
      readLaterIds: [],
      notes: {},
      customChannels: [],
      blockedTopics: ['Rust', 'AI', 'LLM', 'TOPIC:Crypto'],
      settings: {},
    });
    expect(exported.blockedTopics).toEqual(['lang:rust', 'cat:ai', 'topic:llm', 'topic:crypto']);
  });

  it('keeps whichever note has the newer updatedAt during merge', () => {
    const merged = mergeNotesByUpdatedAt(
      {
        'a/b': { content: 'local-new', updatedAt: 200 },
        'c/d': { content: 'local-old', updatedAt: 100 },
      },
      {
        'A/B': { content: 'backup-old', updatedAt: 150 },
        'c/d': { content: 'backup-new', updatedAt: 300 },
        'e/f': { content: 'only-backup', updatedAt: 50 },
      },
    );
    expect(merged['a/b']).toEqual({ content: 'local-new', updatedAt: 200 });
    expect(merged['c/d']).toEqual({ content: 'backup-new', updatedAt: 300 });
    expect(merged['e/f'].content).toBe('only-backup');
  });

  it('merges or replaces subscribedStacks safely', () => {
    expect(mergeSubscribedStacks(['ai', 'web'], ['web', 'rust-sys'], 'merge')).toEqual([
      'ai',
      'web',
      'rust-sys',
    ]);
    expect(mergeSubscribedStacks(['ai', 'web'], ['RUST-SYS'], 'replace')).toEqual(['RUST-SYS']);
    expect(mergeSubscribedStacks(['ai', 'web'], [], 'replace')).toEqual(['ai', 'web']);
  });

  it('round-trips starredIds and normalized repoTags with size limits', () => {
    const backup = exportLocalBackup({
      collections: [],
      readLaterIds: [],
      notes: {},
      customChannels: [],
      starredIds: ['Owner/Repo', 'owner/repo', 'B/App'],
      repoTags: {
        'Owner/Repo': [
          '#CLI',
          ' cli ',
          'Tool',
          '',
          '#Rust',
          '123456789012345678901234567890',
          't1',
          't2',
          't3',
          't4',
          't5',
        ],
      },
      settings: {},
    });
    expect(backup.version).toBe(1);
    expect(backup.starredIds).toEqual(['owner/repo', 'b/app']);
    const tags = backup.repoTags?.['owner/repo'] ?? [];
    expect(tags.length).toBeLessThanOrEqual(8);
    expect(tags.slice(0, 4)).toEqual(['CLI', 'Tool', 'Rust', '123456789012345678901234']);

    const parsed = parseAndValidateBackup(JSON.stringify(backup));
    expect(parsed.starredIds).toEqual(['owner/repo', 'b/app']);
    expect(parsed.repoTags).toEqual(backup.repoTags);

    expect(() => parseAndValidateBackup(JSON.stringify({ version: 1, starredIds: 'bad' }))).toThrow();
    expect(() => parseAndValidateBackup(JSON.stringify({ version: 1, repoTags: ['bad'] }))).toThrow();
  });

  it('preserves optional Flutter reader fields in settings', () => {
    const parsed = parseAndValidateBackup(
      JSON.stringify({
        version: 1,
        settings: {
          theme: 'dark',
          readerTheme: 'sepia',
          readerLineHeight: 1.85,
          preferChineseReadme: true,
          followSyncToGithub: false,
        },
      }),
    );
    expect(parsed.settings.readerTheme).toBe('sepia');
    expect(parsed.settings.readerLineHeight).toBeCloseTo(1.85, 2);
    expect(parsed.settings.preferChineseReadme).toBe(true);
    expect(parsed.settings.followSyncToGithub).toBe(false);

    const reexported = exportLocalBackup({
      collections: [],
      readLaterIds: [],
      notes: {},
      customChannels: [],
      settings: parsed.settings as Partial<AppSettings>,
    });
    expect(reexported.settings.readerTheme).toBe('sepia');
    expect(reexported.settings.preferChineseReadme).toBe(true);
  });

  it('includes custom tags in Markdown export', () => {
    const md = exportNotesAsMarkdown(
      { 'astral-sh/uv': { content: '替代 pip 的首选工具。', updatedAt: 1735344000000 } },
      [{ id: 'c1', name: '效率神器', repoIds: ['astral-sh/uv'], createdAt: '2026-12-28T00:00:00Z' }],
      { 'astral-sh/uv': makeRepo('astral-sh/uv', { zhTitle: '极速 Python 包管理器' }) },
      { 'astral-sh/uv': ['#CLI', 'Fast'] },
    );
    expect(md).toContain('## 自定义标签 (1)');
    expect(md).toContain('#CLI');
    expect(md).toContain('#Fast');
  });
});

describe('interestEngine negative blocked penalty & custom channel ranking', () => {
  it('genuinely demotes repos matching a blocked topic or language', () => {
    const now = Date.now();
    const blockedTopic: InterestEvidence = {
      key: 'topic:crypto',
      label: '#crypto',
      weight: 10,
      sourceRepos: ['x/1', 'x/2'],
      updatedAt: now,
      blocked: true,
    };
    const blockedRepo = makeRepo('acme/blocked-tool', { topics: ['crypto'], stars: 300 });
    const allowedRepo = makeRepo('acme/allowed-tool', { topics: ['cli'], stars: 300 });
    const rankedTopic = rerankCandidates({
      candidates: [blockedRepo, allowedRepo],
      evidences: [blockedTopic],
      followedOwners: new Set(),
    });
    expect(rankedTopic[0].id).toBe('acme/allowed-tool');

    const blockedLang: InterestEvidence = {
      key: 'lang:python',
      label: 'Python',
      weight: 10,
      sourceRepos: ['x/1', 'x/2'],
      updatedAt: now,
      blocked: true,
    };
    const pyRepo = makeRepo('acme/py-tool', { language: 'Python', stars: 300 });
    const rsRepo = makeRepo('acme/rs-tool', { language: 'Rust', stars: 300 });
    const rankedLang = rerankCandidates({
      candidates: [pyRepo, rsRepo],
      evidences: [blockedLang],
      followedOwners: new Set(),
    });
    expect(rankedLang[0].id).toBe('acme/rs-tool');
  });

  it('applies boostWords and popularityWeight to custom channel ranking', () => {
    const bigGeneric = makeRepo('org/big', {
      stars: 50000,
      starsDelta24h: 0,
      desc: 'Generic web framework',
      topics: ['web'],
    });
    const nicheBoosted = makeRepo('org/mcp-tool', {
      stars: 500,
      starsDelta24h: 0,
      desc: 'MCP server for ai agents',
      topics: ['mcp'],
    });
    const boosted = rankCustomChannelItems([bigGeneric, nicheBoosted], {
      boostWords: ['mcp'],
      popularityWeight: 0.2,
    });
    expect(boosted[0].id).toBe('org/mcp-tool');

    const popularityFirst = rankCustomChannelItems([nicheBoosted, bigGeneric], {
      boostWords: [],
      popularityWeight: 1,
    });
    expect(popularityFirst[0].id).toBe('org/big');
  });
});

describe('readmePreprocessor slashed branch, balanced parens & smart probe', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('strips multi-segment defaultBranch and refs/heads prefixes accurately', () => {
    expect(
      extractReadmeBaseDir(
        'https://github.com/acme/demo/blob/release/v1/docs/README_zh.md',
        'release/v1',
      ),
    ).toBe('docs');
    expect(
      extractReadmeBaseDir(
        'https://raw.githubusercontent.com/acme/demo/release/v1/docs/README_zh.md',
        'release/v1',
      ),
    ).toBe('docs');
    expect(
      extractReadmeBaseDir(
        'https://github.com/acme/demo/blob/refs/heads/release/v1/docs/README_zh.md',
        'release/v1',
      ),
    ).toBe('docs');
    expect(extractReadmeBaseDir('refs/heads/release/v1/docs/README_zh.md', 'release/v1')).toBe(
      'docs',
    );
    expect(extractReadmeBaseDir('docs/zh/README_zh.md')).toBe('docs/zh');

    const baseDir = extractReadmeBaseDir(
      'https://github.com/acme/demo/blob/release/v1/docs/README_zh.md',
      'release/v1',
    );
    expect(
      resolveAssetUrl('./img/hero.png', {
        owner: 'acme',
        repo: 'demo',
        defaultBranch: 'release/v1',
        baseDir,
      }),
    ).toBe('https://raw.githubusercontent.com/acme/demo/release/v1/docs/img/hero.png');
  });

  it('supports single-level balanced parentheses in Markdown image URLs', () => {
    const md = [
      '# Architecture',
      '![Arch](./docs/arch_(v2).png)',
      '[![Diagram](./docs/arch_(v2).png)](https://example.com/diagram)',
      '![WithTitle](./docs/arch_(v2).png "Arch v2")',
    ].join('\n');
    const processed = processReadme({
      rawMarkdown: md,
      owner: 'acme',
      repo: 'demo',
      defaultBranch: 'main',
      isDark: true,
    });
    expect(processed.cleanedMarkdown).toContain(
      'raw.githubusercontent.com/acme/demo/main/docs/arch_(v2).png',
    );
    expect(processed.cleanedMarkdown).not.toContain('(v2)).png');
  });

  it('probes detected Chinese README first without fallback 404 storm & honors forceRefresh', async () => {
    const requested: string[] = [];
    let sawNoCache = false;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requested.push(url);
      if (init?.cache === 'no-cache') sawNoCache = true;
      if (url.endsWith('/README.md')) {
        return new Response('# Demo\nRead [简体中文](./docs/README_zh.md)\n', { status: 200 });
      }
      if (url.includes('/docs/README_zh.md')) {
        return new Response('# 中文文档\n' + '中文内容测试。'.repeat(40), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const bundle = await fetchReadmeWithChineseProbe({
      owner: 'acme',
      repo: 'demo',
      defaultBranch: 'main',
      forceRefresh: true,
    });
    expect(bundle.chineseFilePath).toBe('docs/README_zh.md');
    expect(bundle.chineseMarkdown).toContain('中文文档');
    expect(sawNoCache).toBe(true);
    expect(requested.some((u) => u.includes('README_CN.md'))).toBe(false);
    expect(requested.some((u) => u.includes('README.zh-CN.md'))).toBe(false);
    expect(requested.filter((u) => u.includes('README_zh.md'))).toHaveLength(1);
    expect(requested.length).toBeLessThanOrEqual(3);
  });

  it('parses direct GitHub repo shorthand and URLs', () => {
    expect(parseGitHubRepoInput('owner/repo')).toBe('owner/repo');
    expect(parseGitHubRepoInput('https://github.com/Owner/Repo.git')).toBe('Owner/Repo');
    expect(parseGitHubRepoInput('https://github.com/owner/repo/tree/main')).toBe('owner/repo');
    expect(parseGitHubRepoInput('not a repo')).toBeNull();
    expect(parseGitHubRepoInput('javascript:alert(1)')).toBeNull();
    expect(parseGitHubRepoInput('https://github.com/settings/profile')).toBeNull();
  });
});

describe('githubOAuth PKCE S256 flow', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('derives RFC 7636 S256 challenge from verifier and generates URL-safe pairs', async () => {
    expect(
      await computeCodeChallengeS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
    ).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    const pair = await createPkcePair();
    expect(pair.codeChallengeMethod).toBe('S256');
    expect(pair.codeVerifier.length).toBeGreaterThanOrEqual(43);
    expect(pair.codeVerifier).not.toMatch(/[+/=]/);
    expect(pair.codeChallenge).toBe(await computeCodeChallengeS256(pair.codeVerifier));
  });

  it('restores code_verifier from session state and forwards it to exchange', async () => {
    sessionStorage.setItem(
      'gitwan_web_oauth_state_v1',
      JSON.stringify({
        state: 'pkce-state',
        workerBaseUrl: 'https://worker.example.com',
        redirectUri: 'https://app.example.com/',
        returnHash: '#/profile',
        createdAt: Date.now(),
        codeVerifier: 'verifier-123',
      }),
    );
    window.history.replaceState(null, '', '/?code=auth-code&state=pkce-state');
    const callback = consumeOAuthCallbackFromLocation();
    expect(callback).toMatchObject({
      status: 'ready',
      code: 'auth-code',
      codeVerifier: 'verifier-123',
    });

    let sentBody: Record<string, unknown> = {};
    globalThis.fetch = vi.fn(async (_url, init) => {
      sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      return jsonResponse({ access_token: 'gho_pkce_token', scope: 'public_repo' });
    }) as typeof fetch;

    const token = await exchangeOAuthCode({
      workerBaseUrl: 'https://worker.example.com',
      code: 'auth-code',
      redirectUri: 'https://app.example.com/',
      codeVerifier: callback.status === 'ready' ? callback.codeVerifier : undefined,
    });
    expect(token.accessToken).toBe('gho_pkce_token');
    expect(sentBody.code_verifier).toBe('verifier-123');
  });
});

describe('router deep links for compare & discover params', () => {
  it('parses #/compare?repos=... with validation, dedupe and cap', () => {
    expect(parseHashRoute('#/compare?repos=owner1/repo1,owner2/repo2')).toEqual({
      kind: 'compare',
      repoIds: ['owner1/repo1', 'owner2/repo2'],
    });
    expect(parseHashRoute('#/compare?repos=owner1%2Frepo1,OWNER1/REPO1,bad')).toEqual({
      kind: 'compare',
      repoIds: ['owner1/repo1'],
    });
    expect(
      parseHashRoute('#/compare?repos=a/1,b/2,c/3,d/4,e/5'),
    ).toEqual({ kind: 'compare', repoIds: ['a/1', 'b/2', 'c/3', 'd/4'] });
    expect(parseHashRoute('#/compare?repos=../etc/passwd')).toEqual({
      kind: 'tab',
      tab: 'discover',
    });
  });

  it('parses #/discover?ch=... and ?q=... params while keeping plain discover stable', () => {
    expect(parseHashRoute('#/discover')).toEqual({ kind: 'tab', tab: 'discover' });
    expect(parseHashRoute('#/discover?ch=ai')).toEqual({
      kind: 'tab',
      tab: 'discover',
      channel: 'ai',
    });
    expect(parseHashRoute('#/discover?q=rust%20cli')).toEqual({
      kind: 'tab',
      tab: 'discover',
      query: 'rust cli',
    });
    expect(parseHashRoute('#/discover?ch=web&q=local%20llm')).toEqual({
      kind: 'tab',
      tab: 'discover',
      channel: 'web',
      query: 'local llm',
    });
  });
});

describe('aiClient JSON extraction, 24-item chunking, retry gating & reasoning tokens', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function makeCfg(): AiRuntimeConfig {
    return {
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-test',
      requiresKey: true,
      usedTokens: 0,
      dailyBudget: 1_000_000,
      onTokensUsed: vi.fn(),
    };
  }

  it('extracts JSON from fenced blocks and nested braces in strings', () => {
    expect(extractJsonObject('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJsonObject('prefix {"text":"brace } inside {","nested":{"ok":true}} suffix')).toEqual({
      text: 'brace } inside {',
      nested: { ok: true },
    });
  });

  it('aiBatchTranslateRepos processes 24 repos in two sequential chunks of 12', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      bodies.push(body);
      const messages = body.messages as Array<{ role: string; content: string }>;
      const userContent = messages.find((m) => m.role === 'user')?.content ?? '{}';
      const parsed = JSON.parse(userContent) as { repos: Array<{ id: string }> };
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify({
                items: parsed.repos.map((r) => ({
                  id: r.id,
                  zhTitle: `标题-${r.id}`,
                  painPoint: '一句话痛点',
                })),
              }),
            },
          },
        ],
        usage: { total_tokens: 12 },
      });
    }) as typeof fetch;

    const repos = Array.from({ length: 24 }, (_, i) => makeRepo(`org/repo-${i}`));
    const map = await aiBatchTranslateRepos(makeCfg(), repos);
    expect(bodies).toHaveLength(2);
    const firstUser = (bodies[0].messages as Array<{ role: string; content: string }>).find(
      (m) => m.role === 'user',
    );
    const secondUser = (bodies[1].messages as Array<{ role: string; content: string }>).find(
      (m) => m.role === 'user',
    );
    expect((JSON.parse(firstUser!.content) as { repos: unknown[] }).repos).toHaveLength(12);
    expect((JSON.parse(secondUser!.content) as { repos: unknown[] }).repos).toHaveLength(12);
    expect(Object.keys(map)).toHaveLength(24);
    expect(map['org/repo-23'].zhTitle).toBe('标题-org/repo-23');
  });

  it('aiComplete only retries 400/422 when error indicates unsupported response_format/schema', async () => {
    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls += 1;
      return new Response('invalid api key', { status: 400 });
    }) as typeof fetch;
    await expect(
      aiComplete(makeCfg(), { systemPrompt: 'sys', userPrompt: 'hi', jsonMode: true }),
    ).rejects.toThrow(/HTTP 400/);
    expect(calls).toBe(1);
  });

  it('counts reasoning_content characters in aiStreamChat SSE token accounting', async () => {
    const runStream = async (withReasoning: boolean): Promise<number> => {
      const encoder = new TextEncoder();
      globalThis.fetch = vi.fn(async () => {
        const events: string[] = [];
        if (withReasoning) {
          events.push(
            `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '思'.repeat(1200) } }] })}\n\n`,
          );
        }
        events.push(
          `data: ${JSON.stringify({ choices: [{ delta: { content: '你好' } }] })}\n\n`,
        );
        events.push('data: [DONE]\n\n');
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const event of events) controller.enqueue(encoder.encode(event));
            controller.close();
          },
        });
        return new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }) as typeof fetch;

      const cfg = makeCfg();
      let output = '';
      for await (const delta of aiStreamChat(cfg, {
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
      })) {
        output += delta;
      }
      expect(output).toBe('你好');
      const spy = cfg.onTokensUsed as unknown as { mock: { calls: Array<[number]> } };
      return spy.mock.calls.reduce((sum, args) => sum + args[0], 0);
    };

    const withoutReasoning = await runStream(false);
    const withReasoning = await runStream(true);
    expect(withReasoning - withoutReasoning).toBeGreaterThanOrEqual(450);
  });
});

describe('OPML, Daily Markdown digest, health insights & Service Worker v4', () => {
  it('builds OPML 2.0 subscription list with deduped Releases Atom feeds', () => {
    const opml = buildSubscriptionsOpml(['acme/demo', 'ACME/DEMO', 'beta/app'], {
      repoCache: { 'acme/demo': makeRepo('acme/demo', { zhTitle: 'Demo & <AI>' }) },
      dateCreated: new Date('2026-12-28T00:00:00Z'),
    });
    expect(opml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(opml).toContain('<opml version="2.0">');
    expect(opml).toContain('https://github.com/acme/demo/releases.atom');
    expect(opml).toContain('https://github.com/beta/app/releases.atom');
    expect(opml).toContain('Demo &amp; &lt;AI&gt;');
    expect((opml.match(/xmlUrl=/g) ?? []).length).toBe(2);
  });

  it('builds clean newsletter Markdown daily digest with safe links', () => {
    const briefing: DailyBriefing = {
      date: '2026-12-28',
      headline: '今日头条',
      summary: '今日总结',
      items: [
        makeRepo('acme/demo', {
          zhTitle: '极速工具',
          stars: 1234,
          starsDelta24h: 88,
          highlights: ['极速', '零依赖'],
          htmlUrl: 'http://insecure.example.com/acme/demo',
        }),
      ],
    };
    const md = buildDailyMarkdownDigest(briefing);
    expect(md).toContain('# GitWan 每日开源早报 · 2026-12-28');
    expect(md).toContain('今日头条');
    expect(md).toContain('今日总结');
    expect(md).toContain('[acme/demo](https://github.com/acme/demo)');
    expect(md).toContain('极速工具');
    expect(md).toContain('极速；零依赖');
    expect(md).not.toContain('insecure.example.com');
  });

  it('computes maintenance pulses and rising-star signals', () => {
    const now = Date.parse('2026-12-28T00:00:00Z');
    expect(getMaintenancePulse('2026-12-20T00:00:00Z', now)).toMatchObject({
      level: 'active',
      emoji: '🟢',
      label: '近期活跃',
    });
    expect(getMaintenancePulse('2026-08-01T00:00:00Z', now)).toMatchObject({
      level: 'maintained',
      emoji: '🟡',
      label: '稳定维护',
    });
    expect(getMaintenancePulse('2025-01-01T00:00:00Z', now)).toMatchObject({
      level: 'stale',
      emoji: '⚪',
      label: '停滞预警',
    });
    expect(getMaintenancePulse(undefined, now).level).toBe('unknown');
    expect(isNewStarRepo('2026-12-10T00:00:00Z', now)).toBe(true);
    expect(isNewStarRepo('2026-10-01T00:00:00Z', now)).toBe(false);
  });

  it('ships SW v4 with 3.5s timeout, allSettled install and serialized trim', () => {
    expect(() => new Function(swSource)).not.toThrow();
    expect(swSource).toContain('gitwan-shell-v4');
    expect(swSource).toContain('gitwan-data-v4');
    expect(swSource).toContain('3500');
    expect(swSource).toContain('Promise.allSettled');
    expect(swSource).toContain('trimChains');
  });
});

describe('storage v1.3 protections & repoCache debounce', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('protects pinned radar repos from the 60-item release cache cap', () => {
    storage.savePinnedRadarRepos(['acme/important']);
    const releases = Array.from({ length: 70 }, (_, i) => ({
      repoId: i === 65 ? 'acme/important' : `org/repo-${i}`,
      tagName: `v1.0.${i}`,
      releaseName: `Release ${i}`,
      body: 'notes',
      publishedAt: '2026-12-28T00:00:00Z',
      htmlUrl: `https://github.com/org/repo-${i}/releases`,
      isPrerelease: false,
      isDraft: false,
    }));
    storage.saveCachedReleases(releases);
    const loaded = storage.getCachedReleases();
    expect(loaded).toHaveLength(60);
    expect(loaded[0].repoId).toBe('acme/important');
    expect(loaded.some((r) => r.repoId === 'acme/important')).toBe(true);
  });

  it('sweeps orphan snapshot payloads when quota reclaim is triggered', () => {
    localStorage.setItem(
      'gitwan_web_v1_feed_snap_::orphan::feed/latest.json',
      JSON.stringify({ data: { items: [] }, savedAt: 1 }),
    );
    localStorage.setItem('gitwan_web_v1_feed_snap_index', JSON.stringify(['listed']));
    localStorage.setItem('gitwan_web_v1_feed_snap_::listed', '{}');

    const originalSetItem = Storage.prototype.setItem;
    let thrown = false;
    const spy = vi
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === 'gitwan_web_v1_notes' && !thrown) {
          thrown = true;
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        return originalSetItem.call(this, key, value);
      });
    try {
      const ok = storage.saveNotes({ 'acme/one': { content: 'hello', updatedAt: 123 } });
      expect(ok).toBe(true);
      expect(localStorage.getItem('gitwan_web_v1_feed_snap_::orphan::feed/latest.json')).toBeNull();
      expect(localStorage.getItem('gitwan_web_v1_feed_snap_::listed')).toBeNull();
      expect(localStorage.getItem('gitwan_web_v1_feed_snap_index')).toBeNull();
      expect(localStorage.getItem('gitwan_web_v1_notes')).toContain('hello');
    } finally {
      spy.mockRestore();
    }
  });

  it('debounces repo_cache writes and flushes explicitly', () => {
    storage.upsertRepos([makeRepo('debounce/repo')]);
    expect(localStorage.getItem('gitwan_web_v1_repo_cache')).toBeNull();
    storage.flushRepoCache();
    const raw = localStorage.getItem('gitwan_web_v1_repo_cache');
    expect(raw).not.toBeNull();
    expect(raw).toContain('debounce/repo');
    expect(storage.getRepoCache()['debounce/repo']?.id).toBe('debounce/repo');
  });
});
