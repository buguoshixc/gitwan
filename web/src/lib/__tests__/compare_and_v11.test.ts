import { beforeEach, describe, expect, it } from 'vitest';
import type { RepoItem } from '../../types/gitwan';
import { analyzeRepoComparison, assessLicense, buildComparisonMarkdown } from '../compare';
import { exportLocalBackup, parseAndValidateBackup } from '../backup';
import { processReadme } from '../readmePreprocessor';
import { storage } from '../storage';

function makeRepo(overrides: Partial<RepoItem> = {}): RepoItem {
  const id = overrides.id ?? 'acme/alpha';
  return {
    id,
    name: id.split('/')[1] ?? 'alpha',
    owner: id.split('/')[0] ?? 'acme',
    avatarUrl: 'https://avatars.githubusercontent.com/u/1',
    defaultBranch: 'main',
    stars: 1200,
    starsDelta24h: 85,
    forks: 120,
    language: 'Rust',
    license: 'MIT',
    topics: ['rust', 'cli', 'terminal'],
    category: 'rust-sys',
    zhTitle: '高速 Rust 终端工具',
    painPoint: '解决传统终端卡顿问题',
    highlights: ['零依赖', '极速启动'],
    desc: 'Fast Rust terminal utility',
    images: [],
    coverType: 'poster',
    aspectHint: 1.0,
    htmlUrl: `https://github.com/${id}`,
    pushedAt: '2026-12-28T10:00:00Z',
    ...overrides,
  };
}

describe('compare utilities', () => {
  it('assesses license commercial-friendliness accurately', () => {
    expect(assessLicense('MIT').tone).toBe('permissive');
    expect(assessLicense('Apache-2.0').tone).toBe('permissive');
    expect(assessLicense('GPL-3.0').tone).toBe('copyleft');
    expect(assessLicense('AGPL-3.0').tone).toBe('copyleft');
    expect(assessLicense('LGPL-2.1').tone).toBe('weak-copyleft');
    expect(assessLicense('MPL-2.0').tone).toBe('weak-copyleft');
    expect(assessLicense(null).tone).toBe('unknown');
    expect(assessLicense('NOASSERTION').tone).toBe('unknown');
  });

  it('identifies winners, shared topics, and unique topics across candidate repos', () => {
    const a = makeRepo({
      id: 'acme/alpha',
      stars: 4200,
      starsDelta24h: 40,
      forks: 300,
      topics: ['rust', 'cli', 'tui'],
      pushedAt: '2026-12-20T00:00:00Z',
    });
    const b = makeRepo({
      id: 'acme/beta',
      name: 'beta',
      stars: 1800,
      starsDelta24h: 220,
      forks: 150,
      language: 'Go',
      license: 'GPL-3.0',
      topics: ['go', 'cli', 'devops'],
      pushedAt: '2026-12-29T12:00:00Z',
    });

    const result = analyzeRepoComparison([a, b]);
    expect(result.mostStarsId).toBe('acme/alpha');
    expect(result.fastestDeltaId).toBe('acme/beta');
    expect(result.mostForksId).toBe('acme/alpha');
    expect(result.freshestPushId).toBe('acme/beta');
    expect(result.sharedTopics).toEqual(['cli']);
    expect(result.uniqueTopicsById['acme/alpha']).toEqual(['rust', 'tui']);
    expect(result.uniqueTopicsById['acme/beta']).toEqual(['go', 'devops']);
    expect(result.licenseById['acme/beta'].tone).toBe('copyleft');
  });

  it('builds a clean escaped GFM comparison table', () => {
    const a = makeRepo({ id: 'acme/a', zhTitle: '工具 A | 极速版', stars: 3500 });
    const b = makeRepo({ id: 'acme/b', name: 'b', zhTitle: '工具 B', stars: 900, language: 'TypeScript' });
    const md = buildComparisonMarkdown([a, b]);
    expect(md).toContain('# GitWan 开源项目对比矩阵');
    expect(md).toContain('[acme/a](https://github.com/acme/a)');
    expect(md).toContain('[acme/b](https://github.com/acme/b)');
    expect(md).toContain('工具 A \\| 极速版');
    expect(md).toContain('TypeScript');
  });
});

describe('v1.1 storage, backup hiddenRepoIds & badge folding', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('persists hidden repos, compare repos (capped at 4), release read keys, and clears read history', () => {
    storage.saveHiddenRepoIds(['Acme/One', 'acme/one', 'org/two']);
    expect(storage.getHiddenRepoIds()).toEqual(['acme/one', 'org/two']);

    storage.saveCompareRepoIds(['a/1', 'b/2', 'c/3', 'd/4', 'e/5']);
    expect(storage.getCompareRepoIds()).toEqual(['a/1', 'b/2', 'c/3', 'd/4']);

    storage.markRepoRead('acme/one');
    expect(storage.getReadRepoIds()).toEqual(['acme/one']);
    storage.clearReadRepoIds();
    expect(storage.getReadRepoIds()).toEqual([]);

    storage.saveReadReleaseKeys(['Acme/One@v1.0.0', 'acme/one@v1.0.0']);
    expect(storage.getReadReleaseKeys()).toEqual(['acme/one@v1.0.0']);
  });

  it('round-trips hiddenRepoIds cleanly through v1 JSON backup', () => {
    const backup = exportLocalBackup({
      collections: [],
      readLaterIds: [],
      notes: {},
      customChannels: [],
      hiddenRepoIds: ['Acme/Noisy', 'acme/noisy', 'foo/bar'],
      settings: { theme: 'dark' },
    });
    expect(backup.hiddenRepoIds).toEqual(['acme/noisy', 'foo/bar']);

    const parsed = parseAndValidateBackup(JSON.stringify(backup));
    expect(parsed.hiddenRepoIds).toEqual(['acme/noisy', 'foo/bar']);
  });

  it('folds modern 2025-2026 badge domains in web README preprocessor', () => {
    const md = [
      '# Demo Project',
      '![Skills](https://skills.sh/b/mattpocock/skills)',
      '![DeepWiki](https://deepwiki.com/badge.svg)',
      '![ProductHunt](https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1)',
      '![Glama](https://glama.ai/mcp/servers/demo/badge)',
      '',
      '## Overview',
      'Real documentation body.',
    ].join('\n');

    const processed = processReadme({
      rawMarkdown: md,
      owner: 'acme',
      repo: 'demo',
      defaultBranch: 'main',
      isDark: true,
    });
    expect(processed.foldedBadges.length).toBeGreaterThanOrEqual(4);
    expect(processed.cleanedMarkdown).not.toContain('skills.sh/b/');
    expect(processed.cleanedMarkdown).not.toContain('deepwiki.com/badge');
    expect(processed.cleanedMarkdown).toContain('Real documentation body.');
  });
});
