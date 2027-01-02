import '../../core/network/dio_client.dart';

class TocHeading {
  final int level; // 1, 2, 3
  final String title;
  final String anchor;
  final int sectionIndex;

  const TocHeading({
    required this.level,
    required this.title,
    required this.anchor,
    required this.sectionIndex,
  });
}

class ReadmeSection {
  final int index;
  final String heading;
  final int level;
  final String markdown;

  const ReadmeSection({
    required this.index,
    required this.heading,
    required this.level,
    required this.markdown,
  });
}

class ProcessedReadme {
  final String cleanedMarkdown;
  final List<String> foldedBadges;
  final List<TocHeading> toc;
  final List<ReadmeSection> sections;
  final bool hasComplexHtml;

  const ProcessedReadme({
    required this.cleanedMarkdown,
    required this.foldedBadges,
    required this.toc,
    required this.sections,
    required this.hasComplexHtml,
  });
}

class ReadmePreprocessor {
  const ReadmePreprocessor._();

  static final RegExp _badgeHostPattern = RegExp(
    r'(shields\.io|badgen\.net|codecov\.io|travis-ci|circleci|sonarcloud|codacy|snyk\.io|coveralls\.io|badge\.fury\.io|komarev\.com|visitor-badge|hits\.seeyoufarm|skills\.sh/b/|deepwiki\.com/badge|api\.producthunt\.com/widgets/embed-image|badge\.mcpx\.dev|smithery\.ai/badge|glama\.ai/mcp/servers/.+/badge|dcbadge\.(limes\.pink|vercel\.app)|wakatime\.com/badge|goreportcard\.com/badge|codetime\.dev/shield|vercel\.com/button|github\.com/[^/]+/[^/]+/actions/workflows/.+/badge|github\.com/[^/]+/[^/]+/workflows/.+/badge)',
    caseSensitive: false,
  );

  static const _blockPlaceholderPrefix = '\uE000GITWAN_CB_';
  static const _inlinePlaceholderPrefix = '\uE000GITWAN_IC_';
  static const _placeholderSuffix = '\uE001';

  static String _normalizeBranch(String branch) {
    var b = branch.trim();
    if (b.toLowerCase().startsWith('refs/heads/')) {
      b = b.substring('refs/heads/'.length);
    }
    return b;
  }

  static String _encodePathSegments(String path) {
    return path
        .split('/')
        .where((seg) => seg.isNotEmpty)
        .map(
          (seg) => Uri.encodeComponent(seg)
              .replaceAll('%28', '(')
              .replaceAll('%29', ')'),
        )
        .join('/');
  }

  /// Extracts the repository-relative directory containing a README file from a
  /// raw/github/jsDelivr URL or plain repo path (e.g. `docs/README_zh.md` -> `docs`).
  static String extractReadmeBaseDir(String readmeUrl, {String? defaultBranch}) {
    final raw = readmeUrl.trim();
    if (raw.isEmpty) return '';
    final branch = _normalizeBranch(defaultBranch ?? '');
    final branchSegs = branch.isEmpty
        ? const <String>[]
        : branch.split('/').where((s) => s.isNotEmpty).toList();

    List<String>? afterRef;
    if (RegExp(r'^https?://', caseSensitive: false).hasMatch(raw)) {
      final uri = Uri.tryParse(raw);
      if (uri == null) return '';
      final host = uri.host.toLowerCase();
      final segs = uri.pathSegments
          .where((s) => s.isNotEmpty)
          .map((s) {
            try {
              return Uri.decodeComponent(s);
            } catch (_) {
              return s;
            }
          })
          .toList();
      if (host == 'raw.githubusercontent.com') {
        if (segs.length < 3) return '';
        afterRef = segs.sublist(2);
      } else if (host == 'github.com') {
        if (segs.length < 5 || (segs[2] != 'blob' && segs[2] != 'raw')) return '';
        afterRef = segs.sublist(3);
      } else if (host == 'cdn.jsdelivr.net') {
        if (segs.length < 4 || segs[0] != 'gh') return '';
        final afterOwner = '${segs[2]}/${segs.sublist(3).join('/')}';
        final at = afterOwner.indexOf('@');
        if (at < 0) return '';
        afterRef = afterOwner.substring(at + 1).split('/').where((s) => s.isNotEmpty).toList();
      } else {
        return '';
      }
    } else {
      final cleaned = raw.split('#').first.split('?').first.replaceAll('\\', '/');
      final parts = cleaned.split('/').where((s) => s.isNotEmpty && s != '.').toList();
      if (parts.isEmpty) return '';
      parts.removeLast();
      return parts.join('/');
    }

    var rest = List<String>.from(afterRef);
    if (rest.length >= 2 && rest[0] == 'refs' && rest[1] == 'heads') {
      rest = rest.sublist(2);
    }
    if (branchSegs.isNotEmpty) {
      var matched = rest.length >= branchSegs.length;
      if (matched) {
        for (var i = 0; i < branchSegs.length; i++) {
          if (rest[i] != branchSegs[i]) {
            matched = false;
            break;
          }
        }
      }
      if (matched) {
        rest = rest.sublist(branchSegs.length);
      } else if (rest.isNotEmpty) {
        rest = rest.sublist(1);
      }
    } else if (rest.isNotEmpty) {
      rest = rest.sublist(1);
    }
    if (rest.isEmpty) return '';
    rest.removeLast(); // Drop README filename
    return rest.join('/');
  }

  /// Joins [relativePath] onto [baseDir], resolving `./` and `../` without
  /// escaping the repository root.
  static String resolveRelativeRepoPath(String baseDir, String relativePath) {
    final rel = relativePath
        .trim()
        .split('#')
        .first
        .split('?')
        .first
        .replaceAll('\\', '/');
    final stack = <String>[
      ...baseDir
          .trim()
          .replaceAll('\\', '/')
          .split('/')
          .where((s) => s.isNotEmpty && s != '.'),
    ];
    for (final part in rel.split('/')) {
      if (part.isEmpty || part == '.') continue;
      if (part == '..') {
        if (stack.isNotEmpty) stack.removeLast();
        continue;
      }
      stack.add(part);
    }
    return stack.join('/');
  }

  /// Detects if the primary README links directly to an official Chinese README file.
  static String? detectChineseReadmePath(String markdown) {
    final sanitized = _stripCodeForLinkDetection(markdown);
    final linkPattern = RegExp(
      r'\[([^\]]*(?:中文|简体|Chinese|zh[-_]?CN)[^\]]*)\]\(\s*<?((?:[^()\s>]|\([^()\s]*\))+)>?(?:\s+(?:"[^"]*"|\x27[^\x27]*\x27|\([^)]*\)))?\s*\)',
      caseSensitive: false,
    );
    for (final m in linkPattern.allMatches(sanitized)) {
      final href = (m.group(2) ?? '').trim();
      if (href.toLowerCase().endsWith('.md') && !href.startsWith('#')) {
        return href;
      }
    }
    final htmlLink = RegExp(
      r'<a\b[^>]*href=["' "'" r']([^"' "'" r']+\.md)["' "'" r'][^>]*>([\s\S]*?)</a>',
      caseSensitive: false,
    );
    for (final hm in htmlLink.allMatches(sanitized)) {
      final href = hm.group(1)?.trim() ?? '';
      final label = (hm.group(2) ?? '').replaceAll(RegExp(r'<[^>]+>'), '');
      if (href.isNotEmpty &&
          !href.startsWith('#') &&
          RegExp(r'(中文|简体|Chinese|zh[-_]?CN)', caseSensitive: false).hasMatch(label)) {
        return href;
      }
    }
    return null;
  }

  /// Strips fenced code blocks and inline code spans so sample/example links
  /// inside documentation code never trigger false Chinese README detection.
  static String _stripCodeForLinkDetection(String markdown) {
    final lines = markdown.replaceAll('\r\n', '\n').replaceAll('\r', '\n').split('\n');
    final out = <String>[];
    String? activeChar;
    var activeLen = 0;
    for (final line in lines) {
      final next = _updateFenceState(line, activeChar, activeLen);
      if (activeChar != null) {
        final closing = next.$1 == null;
        if (closing) {
          activeChar = null;
          activeLen = 0;
        }
        out.add('');
        continue;
      }
      if (next.$1 != null) {
        activeChar = next.$1;
        activeLen = next.$2;
        out.add('');
      } else {
        out.add(line);
      }
    }
    return out.join('\n').replaceAll(RegExp(r'(`+)[^\n]*?\1'), '');
  }

  /// Resolves a relative asset path or github.com/blob URL to raw.githubusercontent.com,
  /// applying optional image proxy acceleration template.
  static String resolveAssetUrl(
    String rawUrl, {
    required String owner,
    required String repo,
    required String defaultBranch,
    String imageProxyTemplate = '',
    String baseDir = '',
  }) {
    var url = rawUrl.trim();
    if (url.isEmpty || url.startsWith('data:') || url.startsWith('#') || url.startsWith('mailto:')) {
      return url;
    }
    // Strip optional Markdown image title suffix: url "title" or url 'title'
    final spaceIdx = url.indexOf(RegExp(r'\s+["\x27(]'));
    if (spaceIdx > 0) {
      url = url.substring(0, spaceIdx).trim();
    }
    // Strip angle brackets <url>
    if (url.startsWith('<') && url.endsWith('>') && url.length > 2) {
      url = url.substring(1, url.length - 1).trim();
    }

    if (url.startsWith('//')) {
      url = 'https:$url';
    } else if (RegExp(r'^https?://', caseSensitive: false).hasMatch(url)) {
      final blobMatch = RegExp(
        r'^https?://github\.com/([^/]+)/([^/]+)/(?:blob|raw)/([^/]+)/(.+)$',
        caseSensitive: false,
      ).firstMatch(url);
      if (blobMatch != null) {
        final cleanedPath = blobMatch.group(4)!.replaceAll(RegExp(r'\?raw=true', caseSensitive: false), '');
        url =
            'https://raw.githubusercontent.com/${blobMatch.group(1)}/${blobMatch.group(2)}/${blobMatch.group(3)}/$cleanedPath';
      }
    } else {
      final cleanRel = resolveRelativeRepoPath(baseDir, url);
      final encodedBranch = _encodePathSegments(_normalizeBranch(defaultBranch));
      final encodedPath = _encodePathSegments(cleanRel);
      url = 'https://raw.githubusercontent.com/$owner/$repo/$encodedBranch/$encodedPath';
    }
    return rewriteImageUrl(url, imageProxyTemplate);
  }

  /// Resolves HTML `<picture>` tags based on active theme brightness (dark vs light).
  static String resolvePictureTags(String markdown, {required bool isDark}) {
    final pictureRegex = RegExp(r'<picture\b[^>]*>([\s\S]*?)</picture>', caseSensitive: false);
    return markdown.replaceAllMapped(pictureRegex, (match) {
      final inner = match.group(1) ?? '';
      final sourceRegex = RegExp(r'<source\b[^>]*>', caseSensitive: false);
      String? chosenSrc;

      for (final s in sourceRegex.allMatches(inner)) {
        final tag = s.group(0) ?? '';
        final media = _extractAttr(tag, 'media').toLowerCase();
        final srcset = _extractAttr(tag, 'srcset');
        if (srcset.isEmpty) continue;
        final matchesDark = media.contains('prefers-color-scheme: dark');
        final matchesLight = media.contains('prefers-color-scheme: light');
        if (isDark && matchesDark) {
          chosenSrc = srcset.split(',').first.trim().split(' ').first;
          break;
        }
        if (!isDark && matchesLight) {
          chosenSrc = srcset.split(',').first.trim().split(' ').first;
          break;
        }
      }

      final imgMatch = RegExp(r'<img\b[^>]*>', caseSensitive: false).firstMatch(inner);
      final alt = imgMatch != null ? _extractAttr(imgMatch.group(0) ?? '', 'alt') : '';

      if (chosenSrc == null || chosenSrc.isEmpty) {
        if (imgMatch != null) {
          chosenSrc = _extractAttr(imgMatch.group(0) ?? '', 'src');
        }
      }

      if (chosenSrc == null || chosenSrc.isEmpty) return '';
      return '![${_sanitizeAlt(alt)}]($chosenSrc)';
    });
  }

  /// Resolves GitHub `#gh-dark-mode-only` / `#gh-light-mode-only` dual-mode image syntax.
  static String resolveDualModeHashImages(String markdown, {required bool isDark}) {
    // 1. Markdown images: ![alt](url#gh-dark-mode-only)
    var out = markdown.replaceAllMapped(
      RegExp(r'!\[([^\]]*)\]\(((?:[^()\n]|\([^()\n]*\))+)\)'),
      (m) {
        final alt = m.group(1) ?? '';
        final url = (m.group(2) ?? '').trim();
        final lower = url.toLowerCase();
        if (lower.contains('#gh-dark-mode-only')) {
          return isDark ? '![$alt](${url.replaceAll(RegExp(r'#gh-dark-mode-only', caseSensitive: false), '')})' : '';
        }
        if (lower.contains('#gh-light-mode-only')) {
          return !isDark ? '![$alt](${url.replaceAll(RegExp(r'#gh-light-mode-only', caseSensitive: false), '')})' : '';
        }
        return m.group(0)!;
      },
    );

    // 2. HTML <img> tags with #gh-dark-mode-only / #gh-light-mode-only
    out = out.replaceAllMapped(
      RegExp(r'<img\b[^>]*>', caseSensitive: false),
      (m) {
        final tag = m.group(0) ?? '';
        final src = _extractAttr(tag, 'src');
        if (src.isEmpty) return '';
        final lower = src.toLowerCase();
        final alt = _sanitizeAlt(_extractAttr(tag, 'alt'));
        if (lower.contains('#gh-dark-mode-only')) {
          if (!isDark) return '';
          final clean = src.replaceAll(RegExp(r'#gh-dark-mode-only', caseSensitive: false), '');
          return '![$alt]($clean)';
        }
        if (lower.contains('#gh-light-mode-only')) {
          if (isDark) return '';
          final clean = src.replaceAll(RegExp(r'#gh-light-mode-only', caseSensitive: false), '');
          return '![$alt]($clean)';
        }
        return '![$alt]($src)';
      },
    );

    return out;
  }

  /// Main preprocessing pipeline for the native Flutter Markdown reader.
  static ProcessedReadme process({
    required String rawMarkdown,
    required String owner,
    required String repo,
    required String defaultBranch,
    required bool isDark,
    String imageProxyTemplate = '',
    String baseDir = '',
  }) {
    // 0. Normalize BOM & line endings
    var text = rawMarkdown
        .replaceFirst('\uFEFF', '')
        .replaceAll('\r\n', '\n')
        .replaceAll('\r', '\n');

    // Only flag genuinely interactive / non-Markdown embedded media for WebView fallback notice
    final hasComplexHtml = RegExp(
      r'<(iframe|video|audio|canvas|script|form)\b',
      caseSensitive: false,
    ).hasMatch(text);

    // 1. Protect fenced code blocks before any HTML/Markdown normalization
    final codeBlocks = <String>[];
    text = _extractFencedCodeBlocks(text, codeBlocks);

    // Convert HTML <pre><code>...</code></pre> or <pre>...</pre> into fenced blocks & protect them
    text = _convertHtmlPreBlocks(text, codeBlocks);

    // Protect inline code spans (`...`) so HTML tags inside backticks stay untouched
    final inlineCodes = <String>[];
    text = _extractInlineCodeSpans(text, inlineCodes);

    // 2. Strip HTML comments, <style>, <script>, and empty named anchors
    text = text.replaceAll(RegExp(r'<!--[\s\S]*?-->'), '');
    text = text.replaceAll(RegExp(r'<(style|script)\b[^>]*>[\s\S]*?</\1>', caseSensitive: false), '');
    text = text.replaceAll(RegExp(r'<a\b[^>]*(?:id|name)=[^>]*>\s*</a>', caseSensitive: false), '');

    // 3. Resolve <picture> and dual-mode hash images (including <img> -> ![alt](src))
    text = resolvePictureTags(text, isDark: isDark);
    text = resolveDualModeHashImages(text, isDark: isDark);

    // 4. Convert HTML blocks & inline markup into clean GitHub Flavored Markdown
    text = _convertHtmlTables(text);
    text = _convertHtmlDetails(text);
    text = _convertHtmlHeadings(text);
    text = _convertHtmlLists(text);
    text = _convertHtmlBlockquotes(text);
    text = _convertHtmlInlineTags(text);

    // Strip remaining pure layout wrappers (<div align="center">, <p>, <center>, <span>, etc.)
    // and dedent HTML-indented lines so they do not become accidental 4-space indented code blocks.
    text = _stripLayoutWrappersAndDedent(text);

    // 5. Decode HTML entities outside protected code blocks
    text = _decodeHtmlEntities(text);

    // 6. Fold badge images (linked or standalone shields/CI badges) & rewrite asset URLs
    final foldedBadges = <String>[];
    final linkedBadgeRegex = RegExp(
      r'\[!\[([^\]]*)\]\(((?:[^()\n]|\([^()\n]*\))+)\)\]\(([^)\n]+)\)',
    );
    text = text.replaceAllMapped(linkedBadgeRegex, (m) {
      final alt = (m.group(1) ?? '').trim();
      final imgUrl = (m.group(2) ?? '').trim();
      final href = (m.group(3) ?? '').trim();
      if (_isBadgeUrl(imgUrl, alt)) {
        foldedBadges.add(alt.isNotEmpty ? alt : _badgeFallbackLabel(imgUrl));
        return '';
      }
      final resolved = resolveAssetUrl(
        imgUrl,
        owner: owner,
        repo: repo,
        defaultBranch: defaultBranch,
        imageProxyTemplate: imageProxyTemplate,
        baseDir: baseDir,
      );
      return '[![$alt]($resolved)]($href)';
    });

    final standaloneImgRegex = RegExp(r'!\[([^\]]*)\]\(((?:[^()\n]|\([^()\n]*\))+)\)');
    text = text.replaceAllMapped(standaloneImgRegex, (m) {
      final alt = (m.group(1) ?? '').trim();
      final imgUrl = (m.group(2) ?? '').trim();
      if (_isBadgeUrl(imgUrl, alt)) {
        foldedBadges.add(alt.isNotEmpty ? alt : _badgeFallbackLabel(imgUrl));
        return '';
      }
      final resolved = resolveAssetUrl(
        imgUrl,
        owner: owner,
        repo: repo,
        defaultBranch: defaultBranch,
        imageProxyTemplate: imageProxyTemplate,
        baseDir: baseDir,
      );
      return '![$alt]($resolved)';
    });

    // Remove any empty markdown links left after removing badges/images inside links: [](url)
    text = text.replaceAll(RegExp(r'\[\s*\]\([^)\n]+\)'), '');

    // 7. Convert GitHub Alert syntax (> [!NOTE], > [!TIP], ...) into clean Markdown callout headers
    text = _normalizeGitHubAlerts(text);

    // 8. Restore inline code spans and fenced code blocks
    text = _restorePlaceholders(text, inlineCodes, _inlinePlaceholderPrefix);
    text = _restorePlaceholders(text, codeBlocks, _blockPlaceholderPrefix);

    // Clean excessive blank lines left by removed badge walls / HTML wrappers
    text = text.replaceAll(RegExp(r'[ \t]+\n'), '\n');
    text = text.replaceAll(RegExp(r'\n{3,}'), '\n\n').trim();

    // 9. Extract TOC and sections for reader navigation & per-section translation / AI slicing
    final sections = splitSections(text);
    final toc = <TocHeading>[];
    for (final sec in sections) {
      if (sec.heading.isNotEmpty && sec.level >= 1 && sec.level <= 3) {
        toc.add(
          TocHeading(
            level: sec.level,
            title: sec.heading,
            anchor: _slugify(sec.heading),
            sectionIndex: sec.index,
          ),
        );
      }
    }

    return ProcessedReadme(
      cleanedMarkdown: text,
      foldedBadges: foldedBadges,
      toc: toc,
      sections: sections,
      hasComplexHtml: hasComplexHtml,
    );
  }

  /// Splits Markdown into logical heading-bounded sections (properly respecting CommonMark code fences).
  static List<ReadmeSection> splitSections(String markdown) {
    final normalized = markdown.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
    final lines = normalized.split('\n');
    final sections = <ReadmeSection>[];
    var currentHeading = '简介';
    var currentLevel = 0;
    final buffer = StringBuffer();

    String? activeFenceChar;
    var activeFenceLen = 0;

    void flush() {
      final content = buffer.toString().trim();
      if (content.isNotEmpty || sections.isEmpty) {
        sections.add(
          ReadmeSection(
            index: sections.length,
            heading: currentHeading,
            level: currentLevel,
            markdown: content,
          ),
        );
      }
      buffer.clear();
    }

    for (final line in lines) {
      final fenceUpdate = _updateFenceState(line, activeFenceChar, activeFenceLen);
      activeFenceChar = fenceUpdate.$1;
      activeFenceLen = fenceUpdate.$2;

      final headingMatch = activeFenceChar == null
          ? RegExp(r'^\s{0,3}(#{1,3})\s+(.+?)\s*#*$').firstMatch(line)
          : null;
      if (headingMatch != null) {
        if (buffer.isNotEmpty) flush();
        currentLevel = headingMatch.group(1)!.length;
        currentHeading = headingMatch
            .group(2)!
            .replaceAll(RegExp(r'<[^>]+>'), '')
            .replaceAll(RegExp(r'!\[([^\]]*)\]\([^)]*\)'), r'$1')
            .replaceAll(RegExp(r'\[([^\]]+)\]\([^)]*\)'), r'$1')
            .replaceAll(RegExp(r'[*_`~]'), '')
            .trim();
        buffer.writeln(line);
      } else {
        buffer.writeln(line);
      }
    }
    flush();
    return sections;
  }

  /// Builds a token-thrifty context slice (6,000 ~ 8,000 chars) for the AI companion drawer,
  /// prioritizing overview, features, installation, and usage while dropping bulky changelogs/contributors.
  static String buildAiContextSlice(String markdown, {int maxChars = 7200}) {
    if (markdown.length <= maxChars) return markdown;

    final sections = splitSections(markdown);
    final skipPattern = RegExp(
      r'(changelog|contributors|acknowledg|star history|sponsors|backers|license|release notes)',
      caseSensitive: false,
    );
    final priorityPattern = RegExp(
      r'(intro|overview|feature|install|quick ?start|usage|getting started|architecture|简介|特性|安装|快速开始|使用)',
      caseSensitive: false,
    );

    final prioritized = <ReadmeSection>[];
    final regular = <ReadmeSection>[];

    for (var i = 0; i < sections.length; i++) {
      final s = sections[i];
      if (i > 0 && skipPattern.hasMatch(s.heading)) continue;
      if (i == 0 || priorityPattern.hasMatch(s.heading)) {
        prioritized.add(s);
      } else {
        regular.add(s);
      }
    }

    final buffer = StringBuffer();
    for (final sec in [...prioritized, ...regular]) {
      if (buffer.length >= maxChars) break;
      final remaining = maxChars - buffer.length;
      if (sec.markdown.length <= remaining) {
        buffer.writeln(sec.markdown);
        buffer.writeln();
      } else {
        buffer.writeln(sec.markdown.substring(0, remaining));
        break;
      }
    }
    return buffer.toString().trim();
  }

  // --- Internal Helpers ---

  /// Tracks CommonMark fenced code block open/close transitions.
  static (String?, int) _updateFenceState(String line, String? activeChar, int activeLen) {
    final trimmed = line.trimLeft();
    if (activeChar == null) {
      final open = RegExp(r'^(`{3,}|~{3,})(.*)$').firstMatch(trimmed);
      if (open != null) {
        final fence = open.group(1)!;
        final info = open.group(2) ?? '';
        // Backtick info strings cannot contain backticks (prevents inline ```code``` toggling fence)
        if (fence.startsWith('`') && info.contains('`')) {
          return (null, 0);
        }
        return (fence[0], fence.length);
      }
      return (null, 0);
    } else {
      final close = RegExp('^${RegExp.escape(activeChar)}{$activeLen,}\\s*\$');
      if (close.hasMatch(trimmed)) {
        return (null, 0);
      }
      return (activeChar, activeLen);
    }
  }

  static String _extractFencedCodeBlocks(String input, List<String> storage) {
    final lines = input.split('\n');
    final out = StringBuffer();
    String? activeChar;
    var activeLen = 0;
    StringBuffer? blockBuf;

    for (var i = 0; i < lines.length; i++) {
      final line = lines[i];
      if (activeChar == null) {
        final next = _updateFenceState(line, null, 0);
        if (next.$1 != null) {
          activeChar = next.$1;
          activeLen = next.$2;
          blockBuf = StringBuffer()..writeln(line);
        } else {
          out.writeln(line);
        }
      } else {
        blockBuf!.writeln(line);
        final next = _updateFenceState(line, activeChar, activeLen);
        if (next.$1 == null) {
          final id = storage.length;
          storage.add(blockBuf.toString().trimRight());
          out.writeln('$_blockPlaceholderPrefix$id$_placeholderSuffix');
          activeChar = null;
          activeLen = 0;
          blockBuf = null;
        }
      }
    }
    if (blockBuf != null) {
      // Unclosed fence at EOF: close it cleanly so remaining content doesn't break
      final closing = activeChar! * activeLen;
      blockBuf.writeln(closing);
      final id = storage.length;
      storage.add(blockBuf.toString().trimRight());
      out.writeln('$_blockPlaceholderPrefix$id$_placeholderSuffix');
    }
    return out.toString();
  }

  static String _convertHtmlPreBlocks(String input, List<String> codeBlocks) {
    final preRegex = RegExp(
      r'<pre\b[^>]*>\s*(?:<code\b([^>]*)>)?([\s\S]*?)(?:</code>\s*)?</pre>',
      caseSensitive: false,
    );
    return input.replaceAllMapped(preRegex, (m) {
      final codeAttrs = m.group(1) ?? '';
      var body = m.group(2) ?? '';
      body = body.replaceAll(RegExp(r'<[^>]+>'), '');
      body = _decodeHtmlEntities(body).trimRight();
      if (body.startsWith('\n')) body = body.substring(1);
      final cls = _extractAttr('<code $codeAttrs>', 'class');
      final langMatch = RegExp(r'(?:language-|lang-)([a-zA-Z0-9_+-]+)').firstMatch(cls);
      final lang = langMatch?.group(1) ?? '';
      final id = codeBlocks.length;
      codeBlocks.add('```$lang\n$body\n```');
      return '\n\n$_blockPlaceholderPrefix$id$_placeholderSuffix\n\n';
    });
  }

  static String _extractInlineCodeSpans(String input, List<String> storage) {
    return input.replaceAllMapped(RegExp(r'(`+)([^\n`]+?)\1'), (m) {
      final id = storage.length;
      storage.add(m.group(0)!);
      return '$_inlinePlaceholderPrefix$id$_placeholderSuffix';
    });
  }

  static String _restorePlaceholders(String input, List<String> storage, String prefix) {
    if (storage.isEmpty) return input;
    return input.replaceAllMapped(
      RegExp('${RegExp.escape(prefix)}(\\d+)${RegExp.escape(_placeholderSuffix)}'),
      (m) {
        final idx = int.tryParse(m.group(1) ?? '') ?? -1;
        return (idx >= 0 && idx < storage.length) ? storage[idx] : m.group(0)!;
      },
    );
  }

  /// Converts HTML `<table>...</table>` into either a GFM Markdown table (for tabular data)
  /// or clean stacked Markdown blocks (for GitHub screenshot/card layout tables).
  static String _convertHtmlTables(String input) {
    final tableRegex = RegExp(r'<table\b[^>]*>([\s\S]*?)</table>', caseSensitive: false);
    var out = input;
    for (var pass = 0; pass < 3; pass++) {
      if (!tableRegex.hasMatch(out)) break;
      out = out.replaceAllMapped(tableRegex, (m) {
        final inner = m.group(1) ?? '';
        final rowMatches = RegExp(r'<tr\b[^>]*>([\s\S]*?)</tr>', caseSensitive: false).allMatches(inner);
        final rows = <List<({bool isHeader, String raw})>>[];

        for (final rm in rowMatches) {
          final rowInner = rm.group(1) ?? '';
          final cellMatches = RegExp(r'<(th|td)\b[^>]*>([\s\S]*?)</\1>', caseSensitive: false).allMatches(rowInner);
          final cells = <({bool isHeader, String raw})>[];
          for (final cm in cellMatches) {
            final tag = (cm.group(1) ?? 'td').toLowerCase();
            cells.add((isHeader: tag == 'th', raw: (cm.group(2) ?? '').trim()));
          }
          if (cells.isNotEmpty) rows.add(cells);
        }

        if (rows.isEmpty) return '';

        // Heuristic: treat as layout/media grid if cells contain images, headings, or multi-block HTML
        final isLayoutTable = rows.any(
          (r) => r.any(
            (c) =>
                c.raw.contains('![') ||
                RegExp(r'<(?:p|div|h[1-6]|ul|ol|pre|blockquote)\b', caseSensitive: false).hasMatch(c.raw),
          ),
        );

        if (isLayoutTable) {
          final buf = StringBuffer('\n\n');
          for (final row in rows) {
            for (final cell in row) {
              var content = _convertHtmlInlineTags(cell.raw);
              content = content.replaceAll(RegExp(r'</?(?:p|div|center|span|font|figure|figcaption)\b[^>]*>', caseSensitive: false), '\n');
              content = _dedentLines(content).trim();
              if (content.isNotEmpty) {
                buf.writeln(content);
                buf.writeln();
              }
            }
          }
          return '\n\n${buf.toString().trim()}\n\n';
        }

        // Convert simple tabular HTML into a valid GFM Markdown table
        final maxCols = rows.fold<int>(0, (prev, r) => r.length > prev ? r.length : prev);
        if (maxCols == 0) return '';

        String formatCell(String rawCell) {
          var c = _convertHtmlInlineTags(rawCell);
          c = c.replaceAll(RegExp(r'<br\s*/?>', caseSensitive: false), ' / ');
          c = c.replaceAll(RegExp(r'</?[a-zA-Z][^>]*>'), '');
          c = c.replaceAll(RegExp(r'\s*\n+\s*'), ' ').trim();
          c = c.replaceAll('|', r'\|');
          return c;
        }

        final buf = StringBuffer('\n\n');
        final firstRow = rows.first;
        final headerCells = List.generate(
          maxCols,
          (i) => i < firstRow.length ? formatCell(firstRow[i].raw) : '',
        );
        buf.writeln('| ${headerCells.join(' | ')} |');
        buf.writeln('| ${List.filled(maxCols, '---').join(' | ')} |');

        for (var rIdx = 1; rIdx < rows.length; rIdx++) {
          final r = rows[rIdx];
          final dataCells = List.generate(
            maxCols,
            (i) => i < r.length ? formatCell(r[i].raw) : '',
          );
          buf.writeln('| ${dataCells.join(' | ')} |');
        }
        buf.writeln();
        return buf.toString();
      });
    }
    return out;
  }

  /// Converts `<details><summary>Title</summary>body</details>` into readable Markdown sections.
  static String _convertHtmlDetails(String input) {
    var out = input.replaceAllMapped(
      RegExp(r'<summary\b[^>]*>([\s\S]*?)</summary>', caseSensitive: false),
      (m) {
        var title = _convertHtmlInlineTags(m.group(1) ?? '');
        title = title.replaceAll(RegExp(r'<[^>]+>'), '').replaceAll(RegExp(r'\s+'), ' ').trim();
        if (title.isEmpty) return '\n';
        return '\n\n#### ▸ $title\n\n';
      },
    );
    out = out.replaceAll(RegExp(r'</?details\b[^>]*>', caseSensitive: false), '\n\n');
    return out;
  }

  /// Converts HTML `<h1>`..`<h6>` into ATX Markdown headings (or standalone image if image-only).
  static String _convertHtmlHeadings(String input) {
    return input.replaceAllMapped(
      RegExp(r'<h([1-6])\b[^>]*>([\s\S]*?)</h\1>', caseSensitive: false),
      (m) {
        final level = int.parse(m.group(1)!);
        var inner = _convertHtmlInlineTags(m.group(2) ?? '');
        inner = inner.replaceAll(RegExp(r'</?(?:p|div|center|span|font|br)\b[^>]*>', caseSensitive: false), ' ');
        inner = inner.replaceAll(RegExp(r'\s+'), ' ').trim();
        if (inner.isEmpty) return '';
        // If heading wraps only an image/linked-image (e.g. hero GIF banner), render as image block
        if (RegExp(r'^\[?!\[[^\]]*\]\([^)]+\)\]?(?:\([^)]+\))?$').hasMatch(inner)) {
          return '\n\n$inner\n\n';
        }
        return '\n\n${'#' * level} $inner\n\n';
      },
    );
  }

  /// Converts HTML `<ul>` / `<ol>` / `<li>` into Markdown lists.
  static String _convertHtmlLists(String input) {
    var out = input;
    out = out.replaceAllMapped(
      RegExp(r'<ol\b[^>]*>([\s\S]*?)</ol>', caseSensitive: false),
      (m) {
        var idx = 1;
        final items = RegExp(r'<li\b[^>]*>([\s\S]*?)</li>', caseSensitive: false).allMatches(m.group(1) ?? '');
        final buf = StringBuffer('\n\n');
        for (final it in items) {
          final body = _convertHtmlInlineTags(it.group(1) ?? '')
              .replaceAll(RegExp(r'</?(?:p|div|span)\b[^>]*>', caseSensitive: false), ' ')
              .replaceAll(RegExp(r'\s+'), ' ')
              .trim();
          if (body.isNotEmpty) {
            buf.writeln('${idx++}. $body');
          }
        }
        return '${buf.toString()}\n';
      },
    );
    out = out.replaceAllMapped(
      RegExp(r'<ul\b[^>]*>([\s\S]*?)</ul>', caseSensitive: false),
      (m) {
        final items = RegExp(r'<li\b[^>]*>([\s\S]*?)</li>', caseSensitive: false).allMatches(m.group(1) ?? '');
        final buf = StringBuffer('\n\n');
        for (final it in items) {
          final body = _convertHtmlInlineTags(it.group(1) ?? '')
              .replaceAll(RegExp(r'</?(?:p|div|span)\b[^>]*>', caseSensitive: false), ' ')
              .replaceAll(RegExp(r'\s+'), ' ')
              .trim();
          if (body.isNotEmpty) {
            buf.writeln('- $body');
          }
        }
        return '${buf.toString()}\n';
      },
    );
    return out;
  }

  /// Converts HTML `<blockquote>...</blockquote>` into Markdown blockquotes.
  static String _convertHtmlBlockquotes(String input) {
    return input.replaceAllMapped(
      RegExp(r'<blockquote\b[^>]*>([\s\S]*?)</blockquote>', caseSensitive: false),
      (m) {
        var inner = _convertHtmlInlineTags(m.group(1) ?? '');
        inner = inner.replaceAll(RegExp(r'</?(?:p|div|span)\b[^>]*>', caseSensitive: false), '\n');
        final quoted = inner
            .split('\n')
            .map((l) => l.trim())
            .where((l) => l.isNotEmpty)
            .map((l) => '> $l')
            .join('\n');
        return quoted.isEmpty ? '' : '\n\n$quoted\n\n';
      },
    );
  }

  /// Converts inline HTML tags (`<a>`, `<b>`, `<strong>`, `<i>`, `<em>`, `<code>`, `<kbd>`,
  /// `<del>`, `<s>`, `<sup>`, `<sub>`, `<br>`, `<hr>`) into standard GFM Markdown.
  static String _convertHtmlInlineTags(String input) {
    var out = input;

    // Horizontal rules & line breaks
    out = out.replaceAll(RegExp(r'<hr\b[^>]*/?>', caseSensitive: false), '\n\n---\n\n');
    out = out.replaceAll(RegExp(r'<br\b[^>]*/?>', caseSensitive: false), '  \n');

    // Run multi-pass inside-out conversion to support nested inline tags like <a href="..."><b>Text</b></a>
    for (var pass = 0; pass < 4; pass++) {
      final before = out;

      // <code> / <kbd> -> `...`
      out = out.replaceAllMapped(
        RegExp(r'<(code|kbd)\b[^>]*>([\s\S]*?)</\1>', caseSensitive: false),
        (m) {
          final inner = (m.group(2) ?? '').replaceAll(RegExp(r'\s+'), ' ').trim();
          return inner.isEmpty ? '' : '`$inner`';
        },
      );

      // <strong> / <b> -> **...**
      out = out.replaceAllMapped(
        RegExp(r'<(strong|b)\b[^>]*>([\s\S]*?)</\1>', caseSensitive: false),
        (m) {
          final inner = (m.group(2) ?? '').trim();
          if (inner.isEmpty) return '';
          if (inner.startsWith('**') && inner.endsWith('**')) return inner;
          return '**$inner**';
        },
      );

      // <em> / <i> -> *...*
      out = out.replaceAllMapped(
        RegExp(r'<(em|i)\b[^>]*>([\s\S]*?)</\1>', caseSensitive: false),
        (m) {
          final inner = (m.group(2) ?? '').trim();
          if (inner.isEmpty) return '';
          if (inner.startsWith('*') && inner.endsWith('*')) return inner;
          return '*$inner*';
        },
      );

      // <del> / <s> / <strike> -> ~~...~~
      out = out.replaceAllMapped(
        RegExp(r'<(del|s|strike)\b[^>]*>([\s\S]*?)</\1>', caseSensitive: false),
        (m) {
          final inner = (m.group(2) ?? '').trim();
          return inner.isEmpty ? '' : '~~$inner~~';
        },
      );

      // <sup> / <sub> -> unwrap cleanly so raw tags don't leak
      out = out.replaceAllMapped(
        RegExp(r'<(sup|sub)\b[^>]*>([\s\S]*?)</\1>', caseSensitive: false),
        (m) => (m.group(2) ?? '').trim(),
      );

      // <a href="...">inner</a> -> [inner](href) (or drop if inner is empty)
      out = out.replaceAllMapped(
        RegExp(r'<a\b([^>]*)>([\s\S]*?)</a>', caseSensitive: false),
        (m) {
          final attrs = m.group(1) ?? '';
          final href = _extractAttr('<a $attrs>', 'href');
          var inner = (m.group(2) ?? '').replaceAll(RegExp(r'\s*\n+\s*'), ' ').trim();
          if (inner.isEmpty) return '';
          if (href.isEmpty) return inner;
          return '[$inner]($href)';
        },
      );

      if (out == before) break;
    }

    return out;
  }

  /// Strips remaining pure HTML layout wrapper tags while ensuring lines inside HTML blocks
  /// don't retain >=4 leading spaces (which CommonMark would misparse as indented code blocks).
  static String _stripLayoutWrappersAndDedent(String input) {
    var out = input;

    // First dedent content wrapped inside block-level HTML layout containers
    final blockWrapperRegex = RegExp(
      r'<(div|p|center|section|header|footer|article|figure|figcaption|main|nav)\b[^>]*>([\s\S]*?)</\1>',
      caseSensitive: false,
    );
    for (var pass = 0; pass < 4; pass++) {
      if (!blockWrapperRegex.hasMatch(out)) break;
      out = out.replaceAllMapped(blockWrapperRegex, (m) {
        final inner = _dedentLines(m.group(2) ?? '');
        return '\n\n$inner\n\n';
      });
    }

    // Strip any leftover block-level layout tags as line breaks, while removing inline
    // HTML tags cleanly without splitting sentences, links, or Markdown table cells.
    out = out.replaceAll(
      RegExp(
        r'</?(?:div|p|center|section|header|footer|article|figure|figcaption|main|nav|align|colgroup|col|thead|tbody|tfoot|tr|td|th|table|picture|source|dl|dt|dd)\b[^>]*>',
        caseSensitive: false,
      ),
      '\n',
    );
    out = out.replaceAll(
      RegExp(
        r'</?(?:span|font|a|b|strong|i|em|sup|sub|small|big|mark|u|ins|abbr|cite|dfn|samp|var|q)\b[^>]*>',
        caseSensitive: false,
      ),
      '',
    );

    // Guard against stray 4+ space indented Markdown lines (headings, links, images, bold, horizontal rules)
    final lines = out.split('\n');
    final fixed = <String>[];
    for (final line in lines) {
      if (line.startsWith('    ') || line.startsWith('\t')) {
        final trimmed = line.trimLeft();
        // Keep genuine nested list items (e.g., "    - subitem" or "    1. subitem")
        final isNestedList = RegExp(r'^(?:[-*+]|\d+[.)])\s+').hasMatch(trimmed);
        if (!isNestedList &&
            (trimmed.startsWith('![') ||
                trimmed.startsWith('[') ||
                trimmed.startsWith('#') ||
                trimmed.startsWith('**') ||
                trimmed.startsWith('*') ||
                trimmed.startsWith('>') ||
                trimmed.startsWith('---') ||
                trimmed.startsWith('|') ||
                trimmed.startsWith('&'))) {
          fixed.add(trimmed);
          continue;
        }
      }
      fixed.add(line);
    }
    return fixed.join('\n');
  }

  static String _dedentLines(String block) {
    return block
        .split('\n')
        .map((line) {
          final trimmed = line.trimLeft();
          // Preserve up to 2 spaces for nested lists, strip HTML formatting indentation elsewhere
          if (RegExp(r'^(?:[-*+]|\d+[.)])\s+').hasMatch(trimmed)) {
            final leading = line.length - trimmed.length;
            return leading >= 4 ? '  $trimmed' : line;
          }
          return trimmed;
        })
        .join('\n');
  }

  static String _decodeHtmlEntities(String input) {
    if (!input.contains('&')) return input;
    const named = {
      '&nbsp;': ' ',
      '&amp;': '&',
      '&lt;': '<',
      '&gt;': '>',
      '&quot;': '"',
      '&apos;': "'",
      '&#39;': "'",
      '&#x27;': "'",
      '&mdash;': '—',
      '&ndash;': '–',
      '&middot;': '·',
      '&bull;': '•',
      '&hellip;': '…',
      '&copy;': '©',
      '&reg;': '®',
      '&trade;': '™',
      '&rarr;': '→',
      '&larr;': '←',
      '&uarr;': '↑',
      '&darr;': '↓',
      '&times;': '×',
      '&laquo;': '«',
      '&raquo;': '»',
    };
    var out = input;
    named.forEach((k, v) {
      if (out.contains(k)) out = out.replaceAll(k, v);
    });
    // Numeric decimal entities &#123;
    out = out.replaceAllMapped(RegExp(r'&#(\d+);'), (m) {
      final code = int.tryParse(m.group(1) ?? '');
      if (code == null || code <= 0 || code > 0x10FFFF) return m.group(0)!;
      return String.fromCharCode(code);
    });
    // Numeric hex entities &#x1F4A1;
    out = out.replaceAllMapped(RegExp(r'&#x([0-9a-fA-F]+);'), (m) {
      final code = int.tryParse(m.group(1) ?? '', radix: 16);
      if (code == null || code <= 0 || code > 0x10FFFF) return m.group(0)!;
      return String.fromCharCode(code);
    });
    return out;
  }

  static String _normalizeGitHubAlerts(String input) {
    const labels = {
      'NOTE': 'ℹ️ Note',
      'TIP': '💡 Tip',
      'IMPORTANT': '📌 Important',
      'WARNING': '⚠️ Warning',
      'CAUTION': '🚨 Caution',
    };
    return input.replaceAllMapped(
      RegExp(r'^(\s*>\s*)\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$', multiLine: true, caseSensitive: false),
      (m) {
        final prefix = m.group(1)!;
        final kind = m.group(2)!.toUpperCase();
        return '$prefix**${labels[kind] ?? kind}**  ';
      },
    );
  }

  static String _sanitizeAlt(String alt) {
    return alt.replaceAll('[', '(').replaceAll(']', ')').replaceAll(RegExp(r'\s+'), ' ').trim();
  }

  static String _slugify(String heading) {
    return heading
        .toLowerCase()
        .replaceAll(RegExp(r'[^\w\u4e00-\u9fa5]+'), '-')
        .replaceAll(RegExp(r'^-+|-+$'), '');
  }

  static bool _isBadgeUrl(String url, String alt) {
    if (_badgeHostPattern.hasMatch(url)) return true;
    final lower = url.toLowerCase();
    if (lower.endsWith('.svg') && (lower.contains('badge') || lower.contains('status'))) {
      return true;
    }
    final altLower = alt.toLowerCase();
    if (lower.contains('.svg') &&
        (altLower.contains('license') ||
            altLower.contains('build') ||
            altLower.contains('version') ||
            altLower.contains('downloads') ||
            altLower.contains('stars'))) {
      return true;
    }
    return false;
  }

  static String _badgeFallbackLabel(String url) {
    final lower = url.toLowerCase();
    if (lower.contains('license')) return 'License';
    if (lower.contains('workflow') || lower.contains('actions')) return 'CI';
    if (lower.contains('release') || lower.contains('version')) return 'Version';
    if (lower.contains('stars')) return 'Stars';
    return 'Badge';
  }

  static String _extractAttr(String tag, String attr) {
    final m = RegExp(
      '\\b$attr\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))',
      caseSensitive: false,
    ).firstMatch(tag);
    return (m?.group(1) ?? m?.group(2) ?? m?.group(3) ?? '').trim();
  }
}
