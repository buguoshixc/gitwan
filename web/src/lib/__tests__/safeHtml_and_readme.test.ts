import { describe, expect, it } from 'vitest';
import {
  escapeHtmlAttr,
  isSafeHttpUrl,
  isSafeImageDataUrl,
  sanitizeRichHtml,
} from '../safeHtml';
import {
  buildAiContextSlice,
  detectChineseReadmePath,
  encodeBranchPath,
  extractReadmeBaseDir,
  processReadme,
  resolveAssetUrl,
  resolveRelativeRepoPath,
} from '../readmePreprocessor';

describe('safeHtml & URL validation', () => {
  it('validates HTTP/HTTPS URLs including local HTTP allowlist', () => {
    expect(isSafeHttpUrl('https://github.com/a/b')).toBe(true);
    expect(isSafeHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeHttpUrl('data:text/html,<h1>hi</h1>')).toBe(false);
    expect(isSafeHttpUrl('http://localhost:11434/v1', { allowLocalHttp: true })).toBe(true);
    expect(isSafeHttpUrl('http://127.0.0.1:8787', { allowLocalHttp: true })).toBe(true);
    expect(isSafeHttpUrl('http://192.168.1.10:8080', { allowLocalHttp: true })).toBe(true);
    expect(isSafeHttpUrl('http://evil.example.com', { allowLocalHttp: true })).toBe(false);
    expect(isSafeHttpUrl('http://localhost:11434', { allowLocalHttp: false })).toBe(false);
  });

  it('validates safe base64 image data URLs and escapes attributes', () => {
    expect(isSafeImageDataUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isSafeImageDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(escapeHtmlAttr(`"a" & <b'>`)).toBe('&quot;a&quot; &amp; &lt;b&#39;&gt;');
  });

  it('sanitizes XSS vectors, spoofed copy attributes, and hardens links', () => {
    const dirty = [
      '<script>alert(1)</script>',
      '<img src="https://example.com/a.png" onerror="alert(2)" />',
      '<button data-copy-code="1">fake</button>',
      '<a href="https://example.com">ext</a>',
      '<a href="#section-1">anchor</a>',
      '<a href="javascript:alert(3)">bad</a>',
    ].join('');

    const clean = sanitizeRichHtml(dirty);
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('onerror');
    expect(clean).not.toContain('data-copy-code');
    expect(clean).not.toContain('javascript:');
    expect(clean).toContain('rel="noopener noreferrer"');
    expect(clean).toContain('href="#section-1"');
  });
});

describe('readmePreprocessor', () => {
  it('encodes nested branch paths and resolves subdirectory baseDir assets', () => {
    expect(encodeBranchPath('release/v1.0')).toBe('release/v1.0');
    expect(encodeBranchPath('feat/a b')).toBe('feat/a%20b');
    expect(extractReadmeBaseDir('docs/zh/README_zh.md')).toBe('docs/zh');
    expect(extractReadmeBaseDir('README_zh.md')).toBe('');
    expect(resolveRelativeRepoPath('../assets/demo.png', 'docs/zh')).toBe('docs/assets/demo.png');

    const resolved = resolveAssetUrl('./img/hero.png', {
      owner: 'acme',
      repo: 'demo',
      defaultBranch: 'release/v1',
      baseDir: 'docs',
    });
    expect(resolved).toBe('https://raw.githubusercontent.com/acme/demo/release/v1/docs/img/hero.png');

    const blobConverted = resolveAssetUrl('https://github.com/acme/demo/blob/main/a.png?raw=true', {
      owner: 'acme',
      repo: 'demo',
      defaultBranch: 'main',
    });
    expect(blobConverted).toBe('https://raw.githubusercontent.com/acme/demo/main/a.png');
  });

  it('detects official Chinese README paths while ignoring code blocks and traversal', () => {
    const md = [
      '```md',
      '[中文文档](https://evil.example.com/README_zh.md)',
      '```',
      'Inline `[简体中文](../secret.md)` ignored.',
      'Read in [简体中文](./docs/README_zh.md) or English.',
    ].join('\n');

    expect(detectChineseReadmePath(md, { owner: 'acme', repo: 'demo' })).toBe('docs/README_zh.md');
    expect(
      detectChineseReadmePath('[中文](../outside.md)', { owner: 'acme', repo: 'demo' }),
    ).toBeNull();
  });

  it('folds badges, resolves theme-specific pictures/hashes, and preserves multi-backtick code spans', () => {
    const raw = [
      '# Demo Project',
      '[![CI](https://img.shields.io/badge/ci-pass-green.svg)](https://example.com)',
      '<picture><source media="(prefers-color-scheme: dark)" srcset="./dark.png"><img src="./light.png" alt="Logo"></picture>',
      '![DarkOnly](./d-only.png#gh-dark-mode-only)',
      '![LightOnly](./l-only.png#gh-light-mode-only)',
      'Use `` `<img src="./not-an-img.png">` `` in templates.',
      '> [!NOTE]',
      '> Helpful note',
      '## Install',
      'Run `npm i`',
    ].join('\n');

    const dark = processReadme({
      rawMarkdown: raw,
      owner: 'acme',
      repo: 'demo',
      defaultBranch: 'main',
      isDark: true,
    });

    expect(dark.foldedBadges).toContain('CI');
    expect(dark.cleanedMarkdown).toContain('raw.githubusercontent.com/acme/demo/main/dark.png');
    expect(dark.cleanedMarkdown).toContain('d-only.png');
    expect(dark.cleanedMarkdown).not.toContain('l-only.png');
    expect(dark.cleanedMarkdown).toContain('`` `<img src="./not-an-img.png">` ``');
    expect(dark.cleanedMarkdown).toContain('**ℹ️ Note**');
    expect(dark.toc.map((t) => t.title)).toEqual(['Demo Project', 'Install']);

    const light = processReadme({
      rawMarkdown: raw,
      owner: 'acme',
      repo: 'demo',
      defaultBranch: 'main',
      isDark: false,
    });
    expect(light.cleanedMarkdown).toContain('l-only.png');
    expect(light.cleanedMarkdown).not.toContain('d-only.png');
  });

  it('slices long READMEs for AI context within budget and deprioritizes changelogs', () => {
    const md = [
      '# Overview\n' + 'A'.repeat(200),
      '## Changelog\n' + 'C'.repeat(4000),
      '## Installation\n' + 'I'.repeat(200),
    ].join('\n\n');

    const slice = buildAiContextSlice(md, 600);
    expect(slice.length).toBeLessThanOrEqual(600);
    expect(slice).toContain('Overview');
    expect(slice).toContain('Installation');
    expect(slice).not.toContain('Changelog');
  });
});
