import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import swSource from '../../../public/sw.js?raw';
import { clearStaticFeedCache, fetchDailyBriefing, fetchManifest } from '../staticFeedApi';
import { storage } from '../storage';

describe('offline feed snapshot resilience, read tracking & PWA Service Worker', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    localStorage.clear();
    clearStaticFeedCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearStaticFeedCache();
  });

  it('persists manifest and daily briefing snapshots and serves them when offline', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/manifest.json')) {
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
      }
      if (url.endsWith('/daily/2026-12-28.json')) {
        return new Response(
          JSON.stringify({
            date: '2026-12-28',
            headline: '离线可用早报标题',
            summary: '离线摘要',
            items: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });

    const mfOnline = await fetchManifest('https://snap.example.com', true);
    expect(mfOnline.latestDaily).toBe('2026-12-28');
    const dailyOnline = await fetchDailyBriefing('2026-12-28', 'https://snap.example.com', true);
    expect(dailyOnline.headline).toBe('离线可用早报标题');

    // Clear in-memory cache and simulate total offline failure
    clearStaticFeedCache();
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    const mfOffline = await fetchManifest('https://snap.example.com', true);
    expect(mfOffline.latestDaily).toBe('2026-12-28');
    const dailyOffline = await fetchDailyBriefing('2026-12-28', 'https://snap.example.com', true);
    expect(dailyOffline.headline).toBe('离线可用早报标题');
  });

  it('tracks readRepoIds case-insensitively with LRU ordering', () => {
    storage.markRepoRead('Owner/RepoA');
    storage.markRepoRead('owner/repob');
    storage.markRepoRead('owner/repoa');
    expect(storage.getReadRepoIds()).toEqual(['owner/repob', 'owner/repoa']);
  });

  it('ships a syntactically valid PWA Service Worker that bypasses API/OAuth/AI hosts', () => {
    expect(() => new Function(swSource)).not.toThrow();
    expect(swSource).toContain('api.github.com');
    expect(swSource).toContain('.workers.dev');
    expect(swSource).toContain('/chat/completions');
    expect(swSource).toContain('/manifest.json');
    expect(swSource).toContain('/feed.xml');
  });
});
