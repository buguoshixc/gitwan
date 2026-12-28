import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { storage } from '../storage';
import { decayedWeight, recordRepoInterest, rerankCandidates } from '../interestEngine';
import { consumeOAuthCallbackFromLocation, exchangeOAuthCode } from '../githubOAuth';
import { aiComplete, type AiRuntimeConfig } from '../aiClient';
import { clearStaticFeedCache, fetchManifest } from '../staticFeedApi';
import type { InterestEvidence, RepoItem } from '../../types/gitwan';

function makeRepo(id: string, overrides: Partial<RepoItem> = {}): RepoItem {
  const [owner, name] = id.split('/');
  return {
    id,
    owner,
    name,
    avatarUrl: '',
    defaultBranch: 'main',
    stars: 500,
    starsDelta24h: 20,
    language: 'Rust',
    topics: ['rust', 'cli'],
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

describe('storage resilience & normalization', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('migrates mixed-case note keys to lowercase and deduplicates readLaterIds', () => {
    localStorage.setItem(
      'gitwan_web_v1_notes',
      JSON.stringify({
        'Owner/Repo': { content: 'old', updatedAt: 100 },
        'owner/repo': { content: 'newer', updatedAt: 200 },
      }),
    );
    const notes = storage.getNotes();
    expect(Object.keys(notes)).toEqual(['owner/repo']);
    expect(notes['owner/repo'].content).toBe('newer');

    storage.saveReadLaterIds(['Foo/Bar', 'foo/bar', 'Baz/Qux']);
    expect(storage.getReadLaterIds()).toEqual(['Foo/Bar', 'Baz/Qux']);
  });

  it('caps cached releases to 60 items and truncates oversized bodies', () => {
    const bigBody = 'X'.repeat(9000);
    const releases = Array.from({ length: 75 }, (_, i) => ({
      repoId: `org/repo-${i}`,
      repoName: `repo-${i}`,
      owner: 'org',
      avatarUrl: '',
      tagName: `v1.0.${i}`,
      releaseName: `Release ${i}`,
      body: bigBody,
      htmlUrl: `https://github.com/org/repo-${i}/releases/tag/v1.0.${i}`,
      publishedAt: '2026-12-28T00:00:00Z',
      isPrerelease: false,
      isDraft: false,
    }));
    storage.saveCachedReleases(releases);
    const loaded = storage.getCachedReleases();
    expect(loaded.length).toBe(60);
    expect(loaded[0].body.length).toBeLessThan(6100);
    expect(loaded[0].body).toContain('已截断');
  });

  it('resets aiTokensUsedToday when aiTokenDate is stale', () => {
    localStorage.setItem(
      'gitwan_web_v1_settings',
      JSON.stringify({ aiTokenDate: '2020-01-01', aiTokensUsedToday: 9999 }),
    );
    const settings = storage.getSettings();
    expect(settings.aiTokensUsedToday).toBe(0);
    expect(settings.aiTokenDate).not.toBe('2020-01-01');
  });
});

describe('interestEngine', () => {
  it('applies 7-day half-life decay and anti-noise gate', () => {
    const now = Date.now();
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    const verified: InterestEvidence = {
      key: 'lang:rust',
      label: 'Rust',
      weight: 4,
      sourceRepos: ['a/1', 'a/2'],
      updatedAt: now - sevenDaysMs,
      blocked: false,
    };
    expect(decayedWeight(verified, now)).toBeCloseTo(2.0, 2);

    const singleImplicit: InterestEvidence = {
      key: 'lang:go',
      label: 'Go',
      weight: 1.0,
      sourceRepos: ['g/1'],
      updatedAt: now,
      blocked: false,
    };
    expect(decayedWeight(singleImplicit, now)).toBeCloseTo(0.35, 2);
  });

  it('preserves blocked topics and reranks preferred repos higher', () => {
    const blocked: InterestEvidence = {
      key: 'topic:crypto',
      label: '#crypto',
      weight: 10,
      sourceRepos: ['c/1', 'c/2'],
      updatedAt: Date.now(),
      blocked: true,
    };
    const rRust = makeRepo('acme/rust-tool', { language: 'Rust', topics: ['rust'], stars: 200 });
    const rPython = makeRepo('acme/py-tool', {
      language: 'Python',
      category: 'ai',
      topics: ['python'],
      stars: 200,
    });
    const nextEv = recordRepoInterest([blocked], rRust, 5);
    expect(nextEv.some((e) => e.key === 'topic:crypto' && e.blocked)).toBe(true);

    const ranked = rerankCandidates({
      candidates: [rPython, rRust],
      evidences: nextEv,
      followedOwners: new Set(),
      round: 0,
    });
    expect(ranked[0].id).toBe('acme/rust-tool');
  });
});

describe('githubOAuth callback & exchange', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    sessionStorage.clear();
    window.history.replaceState(null, '', '/');
  });

  it('rejects mismatched CSRF state and scrubs code/state from URL', () => {
    sessionStorage.setItem(
      'gitwan_web_oauth_state_v1',
      JSON.stringify({
        state: 'expected-state',
        workerBaseUrl: 'https://worker.example.com',
        redirectUri: 'https://buguoshixc.github.io/gitwan/',
        returnHash: '#/profile',
        createdAt: Date.now(),
      }),
    );
    window.history.replaceState(null, '', '/?code=abc123&state=wrong-state');

    const res = consumeOAuthCallbackFromLocation();
    expect(res.status).toBe('error');
    expect(window.location.search).toBe('');
  });

  it('accepts valid OAuth callback and exchanges code cleanly', async () => {
    sessionStorage.setItem(
      'gitwan_web_oauth_state_v1',
      JSON.stringify({
        state: 'good-state',
        workerBaseUrl: 'https://worker.example.com',
        redirectUri: 'https://buguoshixc.github.io/gitwan/',
        returnHash: '#/profile',
        createdAt: Date.now(),
      }),
    );
    window.history.replaceState(null, '', '/?code=valid_code&state=good-state');

    const res = consumeOAuthCallbackFromLocation();
    expect(res).toEqual({
      status: 'ready',
      code: 'valid_code',
      redirectUri: 'https://buguoshixc.github.io/gitwan/',
      workerBaseUrl: 'https://worker.example.com',
    });

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ access_token: 'gho_token123', scope: 'public_repo' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const tokenRes = await exchangeOAuthCode({
      workerBaseUrl: 'https://worker.example.com',
      code: 'valid_code',
      redirectUri: 'https://buguoshixc.github.io/gitwan/',
    });
    expect(tokenRes).toEqual({ accessToken: 'gho_token123', scope: 'public_repo' });
  });
});

describe('aiClient & staticFeedApi', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearStaticFeedCache();
  });

  it('enforces daily budget and retries HTTP 400 without response_format in aiComplete', async () => {
    const exhaustedCfg: AiRuntimeConfig = {
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-test',
      requiresKey: true,
      usedTokens: 1000,
      dailyBudget: 1000,
      onTokensUsed: vi.fn(),
    };
    await expect(
      aiComplete(exhaustedCfg, { systemPrompt: 'sys', userPrompt: 'hi' }),
    ).rejects.toThrow(/预算/);

    let calls = 0;
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('response_format unsupported', { status: 400 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"ok":true}' } }],
          usage: { total_tokens: 42 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const onTokensUsed = vi.fn();
    const okCfg: AiRuntimeConfig = {
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-test',
      requiresKey: true,
      usedTokens: 0,
      dailyBudget: 50000,
      onTokensUsed,
    };

    const out = await aiComplete(okCfg, {
      systemPrompt: 'sys',
      userPrompt: 'hello',
      jsonMode: true,
    });
    expect(calls).toBe(2);
    expect(out.content).toBe('{"ok":true}');
    expect(onTokensUsed).toHaveBeenCalledWith(42);
  });

  it('rejects HTML responses and falls back to next candidate in staticFeedApi', async () => {
    let calls = 0;
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('<!doctype html><html>404</html>', { status: 200 });
      }
      return new Response(
        JSON.stringify({
          schemaVersion: 1,
          updatedAt: '2026-12-28T00:00:00Z',
          latestDaily: '2026-12-28',
          availableDailies: ['2026-12-28'],
          feedWeeks: ['2026-W53'],
          stacks: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const mf = await fetchManifest('https://custom.example.com/data', true);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(mf.latestDaily).toBe('2026-12-28');
  });
});
