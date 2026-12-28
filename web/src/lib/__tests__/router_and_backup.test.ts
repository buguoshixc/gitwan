import { describe, expect, it } from 'vitest';
import { buildShareUrl, parseHashRoute } from '../router';
import {
  exportLocalBackup,
  exportNotesAsMarkdown,
  parseAndValidateBackup,
} from '../backup';
import type { RepoItem } from '../../types/gitwan';

describe('hash router', () => {
  it('parses top-level tabs and defaults unknown hashes to discover', () => {
    expect(parseHashRoute('')).toEqual({ kind: 'tab', tab: 'discover' });
    expect(parseHashRoute('#/')).toEqual({ kind: 'tab', tab: 'discover' });
    expect(parseHashRoute('#/discover')).toEqual({ kind: 'tab', tab: 'discover' });
    expect(parseHashRoute('#/subscribe')).toEqual({ kind: 'tab', tab: 'subscribe' });
    expect(parseHashRoute('#/profile')).toEqual({ kind: 'tab', tab: 'profile' });
    expect(parseHashRoute('#/unknown/path')).toEqual({ kind: 'tab', tab: 'discover' });
  });

  it('parses daily briefing routes with and without valid dates', () => {
    expect(parseHashRoute('#/daily')).toEqual({ kind: 'daily' });
    expect(parseHashRoute('#/daily/2026-12-28')).toEqual({ kind: 'daily', date: '2026-12-28' });
    expect(parseHashRoute('#/daily/not-a-date')).toEqual({ kind: 'tab', tab: 'discover' });
  });

  it('parses repo detail and README deep links while rejecting traversal', () => {
    expect(parseHashRoute('#/repo/torvalds/linux')).toEqual({
      kind: 'repo',
      repoId: 'torvalds/linux',
      mode: 'detail',
    });
    expect(parseHashRoute('#/repo/openai/whisper/readme')).toEqual({
      kind: 'repo',
      repoId: 'openai/whisper',
      mode: 'readme',
    });
    expect(parseHashRoute('#/repo/../etc/passwd')).toEqual({ kind: 'tab', tab: 'discover' });
    expect(parseHashRoute('#/repo/a/b/other')).toEqual({ kind: 'tab', tab: 'discover' });
  });

  it('builds share URLs using current origin and pathname', () => {
    const url = buildShareUrl('repo/owner/demo');
    expect(url).toContain('#/repo/owner/demo');
  });
});

describe('local backup & markdown export', () => {
  it('exports v1 backup strictly excluding secrets and normalizing keys', () => {
    const backup = exportLocalBackup({
      collections: [
        {
          id: 'col_1',
          name: 'Weekend',
          repoIds: ['Owner/Repo', 'owner/repo', 'Second/App'],
          createdAt: '2026-12-28T00:00:00Z',
        },
      ],
      readLaterIds: ['Owner/Repo', 'owner/repo'],
      notes: {
        'Owner/Repo': { content: 'Great CLI', updatedAt: 1700000000000 },
      },
      customChannels: [
        {
          id: 'ch_1',
          name: 'Rust AI',
          query: 'topic:rust topic:ai',
          days: 30,
          minStars: 50,
          popularityWeight: 0.7,
          boostWords: ['fast', 'FAST'],
          createdAt: '2026-12-28T00:00:00Z',
        },
      ],
      subscribedStacks: ['ai', 'rust-sys', 'AI'],
      radarPinned: ['Owner/Repo'],
      radarMuted: ['Spam/Repo'],
      blockedTopics: ['topic:crypto'],
      followedLogins: ['Torvalds'],
      settings: {
        theme: 'dark',
        readerFontSize: 16,
        customDataBaseUrl: 'https://example.com/data',
        imageProxyTemplate: 'javascript:alert(1)',
        aiBaseUrl: 'https://api.deepseek.com/v1',
        aiModel: 'deepseek-chat',
        aiDailyTokenBudget: 100000,
        // Simulate accidental extra secret keys on raw object
        ...({ githubToken: 'ghp_SECRET', aiApiKey: 'sk-SECRET' } as Record<string, unknown>),
      },
    });

    expect(backup.version).toBe(1);
    expect(backup.collections[0].repoIds).toEqual(['Owner/Repo', 'Second/App']);
    expect(backup.readLaterIds).toEqual(['Owner/Repo']);
    expect(backup.notes['owner/repo']?.content).toBe('Great CLI');
    expect(backup.radarMuted).toEqual(['spam/repo']);
    expect(backup.followedLogins).toEqual(['torvalds']);
    // Unsafe imageProxyTemplate rejected, safe settings preserved
    expect(backup.settings.imageProxyTemplate).toBeUndefined();
    expect(backup.settings.customDataBaseUrl).toBe('https://example.com/data');
    // Strictly never contains secrets
    const serialized = JSON.stringify(backup);
    expect(serialized).not.toContain('ghp_SECRET');
    expect(serialized).not.toContain('sk-SECRET');
  });

  it('validates and round-trips JSON backups while rejecting malformed inputs', () => {
    const valid = exportLocalBackup({
      collections: [],
      readLaterIds: ['a/b'],
      notes: { 'A/B': { content: 'note', updatedAt: 1700000000000 } },
      customChannels: [],
      subscribedStacks: ['ai'],
      settings: { theme: 'sepia', readerFontSize: 18 },
    });

    const parsed = parseAndValidateBackup(JSON.stringify(valid));
    expect(parsed.version).toBe(1);
    expect(parsed.readLaterIds).toEqual(['a/b']);
    expect(parsed.notes['a/b']?.content).toBe('note');
    expect(parsed.settings.theme).toBe('sepia');

    expect(() => parseAndValidateBackup('')).toThrow();
    expect(() => parseAndValidateBackup('{not json')).toThrow();
    expect(() => parseAndValidateBackup(JSON.stringify({ version: 2 }))).toThrow();
    expect(() =>
      parseAndValidateBackup(JSON.stringify({ version: 1, collections: 'bad' })),
    ).toThrow();
    expect(() =>
      parseAndValidateBackup(JSON.stringify({ version: 1, notes: { 'a/b': 'bad' } })),
    ).toThrow();
  });

  it('exports notes and collections to Obsidian/Notion-friendly Markdown', () => {
    const repo: RepoItem = {
      id: 'astral-sh/uv',
      owner: 'astral-sh',
      name: 'uv',
      avatarUrl: '',
      defaultBranch: 'main',
      stars: 42000,
      starsDelta24h: 300,
      language: 'Rust',
      topics: ['python', 'rust'],
      category: 'rust-sys',
      zhTitle: '极速 Python 包管理器',
      painPoint: 'pip 太慢',
      highlights: ['Rust 编写'],
      desc: 'An extremely fast Python package manager',
      images: [],
      coverType: 'poster',
      aspectHint: 1,
      htmlUrl: 'https://github.com/astral-sh/uv',
    };

    const md = exportNotesAsMarkdown(
      { 'astral-sh/uv': { content: '替代 pip 和 poetry 的首选工具。', updatedAt: 1735344000000 } },
      [{ id: 'c1', name: '效率神器', repoIds: ['astral-sh/uv'], createdAt: '2026-12-28T00:00:00Z' }],
      { 'astral-sh/uv': repo },
    );

    expect(md).toContain('# GitWan 开源笔记与收藏夹');
    expect(md).toContain('### [astral-sh/uv](https://github.com/astral-sh/uv)');
    expect(md).toContain('替代 pip 和 poetry 的首选工具。');
    expect(md).toContain('### 效率神器 (1)');
    expect(md).toContain('极速 Python 包管理器');
  });
});
