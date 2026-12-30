import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCustomChannelQuery,
  fetchBatchReleases,
  fetchMyStarredRepos,
  fetchReadmeWithChineseProbe,
} from '../githubApi';
import { slugifyHeading } from '../readmePreprocessor';
import { sanitizeRichHtml } from '../safeHtml';
import { storage } from '../storage';

const originalFetch = globalThis.fetch;

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('githubApi v1.2 Release Radar, Pagination & Security', () => {
  it('queries latestRelease in GraphQL so nightly-heavy repos are never dropped when excluding prereleases', async () => {
    let capturedQuery = '';
    globalThis.fetch = vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string };
      capturedQuery = body.query ?? '';
      return new Response(
        JSON.stringify({
          data: {
            r0: {
              nameWithOwner: 'oven-sh/bun',
              latestRelease: {
                tagName: 'bun-v1.3.0',
                name: 'Bun v1.3.0',
                description: 'Stable release',
                publishedAt: '2026-12-20T00:00:00Z',
                url: 'https://github.com/oven-sh/bun/releases/tag/bun-v1.3.0',
                isPrerelease: false,
                isDraft: false,
              },
              releases: {
                nodes: Array.from({ length: 5 }, (_, idx) => ({
                  tagName: `canary-${idx}`,
                  name: `Canary ${idx}`,
                  description: 'Nightly',
                  publishedAt: '2026-12-29T00:00:00Z',
                  url: 'https://github.com/oven-sh/bun/releases',
                  isPrerelease: true,
                  isDraft: false,
                })),
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const releases = await fetchBatchReleases(['oven-sh/bun'], {
      token: 'ghp_test',
      includePrerelease: false,
    });
    expect(capturedQuery).toContain('latestRelease');
    expect(releases).toHaveLength(1);
    expect(releases[0].tagName).toBe('bun-v1.3.0');
  });

  it('surfaces GraphQL HTTP 200 RATE_LIMITED errors instead of silently returning empty results', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          data: null,
          errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as typeof fetch;

    await expect(
      fetchBatchReleases(['acme/demo'], { token: 'ghp_test', includePrerelease: false }),
    ).rejects.toThrow(/速率限制/);
  });

  it('builds custom channel queries without duplicating qualifiers and quotes multi-word languages', () => {
    const q = buildCustomChannelQuery({
      id: 'c1',
      name: 'C++ Graphics',
      query: 'vulkan shader',
      lang: 'Objective C',
      minStars: 200,
      days: 30,
      popularityWeight: 0.5,
      boostWords: [],
      createdAt: '2026-12-30T00:00:00Z',
    });
    expect(q).toContain('language:"Objective C"');
    expect(q).toContain('stars:>=200');
    expect(q).toContain('pushed:>=');

    const noDup = buildCustomChannelQuery({
      id: 'c2',
      name: 'Explicit',
      query: 'mcp language:Rust stars:>500 pushed:>2026-01-01',
      lang: 'Python',
      minStars: 10,
      days: 7,
      popularityWeight: 0.5,
      boostWords: [],
      createdAt: '2026-12-30T00:00:00Z',
    });
    expect(noDup).toBe('mcp language:Rust stars:>500 pushed:>2026-01-01');
  });

  it('paginates fetchMyStarredRepos across multiple pages and deduplicates', async () => {
    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls++;
      if (calls === 1) {
        return new Response(
          JSON.stringify([
            { full_name: 'acme/one', name: 'one', owner: { login: 'acme', avatar_url: '' }, stargazers_count: 10 },
            { full_name: 'acme/two', name: 'two', owner: { login: 'acme', avatar_url: '' }, stargazers_count: 20 },
          ]),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify([
          { full_name: 'acme/two', name: 'two', owner: { login: 'acme', avatar_url: '' }, stargazers_count: 20 },
          { full_name: 'acme/three', name: 'three', owner: { login: 'acme', avatar_url: '' }, stargazers_count: 30 },
        ]),
        { status: 200 },
      );
    }) as typeof fetch;

    const repos = await fetchMyStarredRepos('ghp_test', 2, undefined, 3);
    expect(repos.map((r) => r.id)).toEqual(['acme/one', 'acme/two', 'acme/three']);
  });

  it('blocks cross-repo SSRF Chinese README probes in fetchReadmeWithChineseProbe', async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.endsWith('/README.md')) {
        return new Response(
          '# Project\nRead in [中文](https://evil.example.com/README_zh.md)\n',
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const bundle = await fetchReadmeWithChineseProbe({
      owner: 'acme',
      repo: 'demo',
      defaultBranch: 'main',
    });
    expect(bundle.originalMarkdown).toContain('# Project');
    expect(requestedUrls.some((u) => u.includes('evil.example.com'))).toBe(false);
  });
});

describe('v1.2 security, anchor parity, and storage management', () => {
  it('forbids <button> tags in sanitizeRichHtml to prevent spoofed copy buttons', () => {
    const dirty =
      '<div class="gw-code-wrap"><button class="gw-code-copy-btn">Fake</button><pre><code>echo 1</code></pre></div>';
    const clean = sanitizeRichHtml(dirty);
    expect(clean).not.toContain('<button');
    expect(clean).toContain('echo 1');
  });

  it('matches GitHub heading anchor slugs for punctuation like apostrophes and question marks', () => {
    expect(slugifyHeading("What's New?")).toBe('whats-new');
    expect(slugifyHeading('快速开始 (Quick Start)')).toBe('快速开始-quick-start');
  });

  it('manages offline README deletion, clearing, search history, and storage usage stats', () => {
    storage.saveOfflineReadme({
      repoId: 'acme/a',
      originalMarkdown: '# A\n' + 'x'.repeat(2048),
      cachedAt: 1000,
    });
    storage.saveOfflineReadme({
      repoId: 'acme/b',
      originalMarkdown: '# B\n' + 'y'.repeat(2048),
      cachedAt: 2000,
    });

    const stats = storage.getStorageUsageSummary();
    expect(stats.readmesKB).toBeGreaterThan(4);
    expect(stats.totalKB).toBeGreaterThanOrEqual(stats.readmesKB);

    storage.removeOfflineReadme('acme/a');
    expect(Object.keys(storage.getOfflineReadmes())).toEqual(['acme/b']);

    storage.clearOfflineReadmes();
    expect(Object.keys(storage.getOfflineReadmes())).toEqual([]);

    storage.saveSearchHistory(['Rust CLI', 'topic:mcp', 'Rust CLI']);
    expect(storage.getSearchHistory()).toEqual(['Rust CLI', 'topic:mcp']);
  });
});
