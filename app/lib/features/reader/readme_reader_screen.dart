import 'dart:async';

import 'package:cached_network_image/cached_network_image.dart';
import 'package:dio/dio.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:highlight/highlight.dart' as hi;
import 'package:markdown/markdown.dart' as md;
import 'package:url_launcher/url_launcher.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../../core/providers/app_providers.dart';
import '../../core/theme/app_theme.dart';
import '../../data/db/app_database.dart';
import '../../domain/filter/readme_preprocessor.dart';
import '../../domain/models/repo_item.dart';

/// Stage-2 Native Flutter Markdown Immersive Reader:
/// - Auto-detects official Chinese README (`README_zh.md`, `README_CN.md`, etc.) with 1-tap pill toggle
/// - Auto-folds top shields/CI badges into expandable pill
/// - Theme-aware `<picture>` & `#gh-dark-mode-only` / `#gh-light-mode-only` image resolution
/// - Relative URL -> raw.githubusercontent.com + image proxy acceleration
/// - Syntax-highlighted code blocks with 1-tap copy & horizontal scroll
/// - Floating TOC drawer + typography/3-theme toolbar + offline SQLite cache
/// - Complex HTML 1-tap WebView fallback
/// - Bottom AI Companion Drawer (6,000~8,000 char section slicing, quick prompts, per-section translation, SSE stream)
class ReadmeReaderScreen extends ConsumerStatefulWidget {
  final RepoItem repo;

  const ReadmeReaderScreen({super.key, required this.repo});

  @override
  ConsumerState<ReadmeReaderScreen> createState() => _ReadmeReaderScreenState();
}

class _ReadmeReaderScreenState extends ConsumerState<ReadmeReaderScreen> with WidgetsBindingObserver {
  final _scrollController = ScrollController();
  final _searchCtrl = TextEditingController();
  final Stopwatch _readStopwatch = Stopwatch();
  final ValueNotifier<double> _scrollProgressNotifier = ValueNotifier<double>(0.0);
  final Map<String, List<TextSpan>> _codeSpanCache = {};
  Timer? _searchDebounce;

  bool _isLoading = true;
  bool _isOfflineCached = false;
  bool _useChineseVersion = false;
  bool _badgesExpanded = false;
  bool _webViewMode = false;
  bool _showSearchBar = false;
  String _searchQuery = '';
  String? _error;
  bool _isAppResumed = true;
  bool _sessionFinalized = false;
  AppDatabase? _dbRef;
  ProviderContainer? _containerRef;
  bool _trackingEnabled = true;

  String _originalMarkdown = '';
  String? _chineseMarkdown;
  String? _chinesePath;
  WebViewController? _webViewController;

  // Per-section on-demand translations & keys for TOC scrolling
  final Map<int, GlobalKey> _sectionKeys = {};
  final Map<int, String> _sectionTranslations = {};
  final Set<int> _translatingSections = {};

  // Memoized preprocessing result to avoid re-parsing on unrelated UI rebuilds
  String? _cachedProcessKey;
  ProcessedReadme? _cachedProcessed;
  String? _cachedEstimatedKey;
  int? _cachedEstimatedMinutes;

  ProcessedReadme _getOrProcessReadme({
    required String rawMarkdown,
    required bool isDark,
    required String imageProxyTemplate,
    required String baseDir,
  }) {
    final key = '${rawMarkdown.hashCode}:${rawMarkdown.length}:$isDark:$imageProxyTemplate:$baseDir';
    if (_cachedProcessKey == key && _cachedProcessed != null) {
      return _cachedProcessed!;
    }
    final result = ReadmePreprocessor.process(
      rawMarkdown: rawMarkdown,
      owner: widget.repo.owner,
      repo: widget.repo.name,
      defaultBranch: widget.repo.defaultBranch,
      isDark: isDark,
      imageProxyTemplate: imageProxyTemplate,
      baseDir: baseDir,
    );
    _cachedProcessKey = key;
    _cachedProcessed = result;
    return result;
  }

  int? _getEstimatedMinutes(String raw) {
    if (raw.isEmpty) return null;
    final key = '${raw.hashCode}:${raw.length}';
    if (_cachedEstimatedKey == key) return _cachedEstimatedMinutes;
    final plain = raw
        .replaceAll(RegExp(r'```[\s\S]*?```'), ' code ')
        .replaceAll(RegExp(r'<[^>]+>'), ' ');
    final cjk = RegExp(r'[\u4e00-\u9fff]').allMatches(plain).length;
    final words = plain
        .replaceAll(RegExp(r'[\u4e00-\u9fff]'), ' ')
        .trim()
        .split(RegExp(r'\s+'))
        .where((w) => w.isNotEmpty)
        .length;
    final minutes = (cjk / 350 + words / 220).round().clamp(1, 999);
    _cachedEstimatedKey = key;
    _cachedEstimatedMinutes = minutes;
    return minutes;
  }

  void _scrollToAnchor(String rawAnchor, List<TocHeading> toc) {
    final normalized = rawAnchor
        .replaceFirst('#', '')
        .toLowerCase()
        .replaceAll(RegExp(r'[^\w\u4e00-\u9fa5]+'), '-')
        .replaceAll(RegExp(r'^-+|-+$'), '');
    if (normalized.isEmpty) return;
    final target = toc.where((h) => h.anchor == normalized || h.anchor.contains(normalized)).firstOrNull;
    if (target == null) return;
    final key = _sectionKeys[target.sectionIndex];
    if (key?.currentContext != null) {
      Scrollable.ensureVisible(
        key!.currentContext!,
        duration: const Duration(milliseconds: 300),
        curve: Curves.easeOutCubic,
      );
    }
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _scrollController.addListener(_onScrollProgress);
    Future.microtask(_loadReadme);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _dbRef = ref.read(appDatabaseProvider);
    _trackingEnabled = ref.read(settingsProvider).trackingEnabled;
    _containerRef = ProviderScope.containerOf(context, listen: false);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _isAppResumed = state == AppLifecycleState.resumed;
    _syncReadStopwatch();
  }

  void _syncReadStopwatch() {
    if (_isAppResumed && _originalMarkdown.isNotEmpty) {
      if (!_readStopwatch.isRunning) _readStopwatch.start();
    } else if (_readStopwatch.isRunning) {
      _readStopwatch.stop();
    }
  }

  Future<void> _finalizeReadingSession() async {
    if (_sessionFinalized) return;
    _sessionFinalized = true;
    _readStopwatch.stop();
    final seconds = _readStopwatch.elapsed.inSeconds;
    if (seconds >= 10 && _trackingEnabled) {
      try {
        final db = _dbRef;
        if (db != null) {
          await db.logActivity(
            repoId: widget.repo.id,
            eventType: 'read_seconds',
            topic: widget.repo.primaryTopic,
            value: seconds.toDouble(),
          );
        }
      } catch (_) {}
    }
    try {
      _containerRef?.invalidate(interestProfileProvider);
    } catch (_) {}
  }

  void _onScrollProgress() {
    if (!_scrollController.hasClients) return;
    final max = _scrollController.position.maxScrollExtent;
    final next = max > 0 ? (_scrollController.offset / max).clamp(0.0, 1.0) : 0.0;
    if ((next - _scrollProgressNotifier.value).abs() >= 0.015) {
      _scrollProgressNotifier.value = next;
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    unawaited(_finalizeReadingSession());
    _searchDebounce?.cancel();
    _scrollController.removeListener(_onScrollProgress);
    _scrollController.dispose();
    _scrollProgressNotifier.dispose();
    _searchCtrl.dispose();
    _codeSpanCache.clear();
    super.dispose();
  }

  Future<void> _loadReadme({bool forceNetwork = false}) async {
    setState(() {
      _isLoading = true;
      _error = null;
    });

    final db = ref.read(appDatabaseProvider);
    final preferZh = ref.read(settingsProvider).preferChineseReadme;

    if (!forceNetwork) {
      final cached = await db.getOfflineReadme(widget.repo.id);
      if (cached != null) {
        if (!mounted) return;
        setState(() {
          _originalMarkdown = cached.rawMarkdown;
          _chineseMarkdown = cached.zhMarkdown;
          _chinesePath = cached.zhPath;
          _isOfflineCached = true;
          _useChineseVersion = preferZh && (cached.zhMarkdown?.isNotEmpty ?? false);
          _isLoading = false;
        });
        _syncReadStopwatch();
        return;
      }
    }

    try {
      final bundle = await ref.read(githubApiProvider).fetchReadmeWithChineseProbe(
            owner: widget.repo.owner,
            repo: widget.repo.name,
            defaultBranch: widget.repo.defaultBranch,
          );
      if (!mounted) return;
      setState(() {
        _originalMarkdown = bundle.originalMarkdown;
        _chineseMarkdown = bundle.chineseMarkdown;
        _chinesePath = bundle.chineseFilePath;
        _useChineseVersion = preferZh && bundle.hasOfficialChinese;
        _isLoading = false;
      });
      _syncReadStopwatch();
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = '加载 README 失败：$e';
        _isLoading = false;
      });
      _syncReadStopwatch();
    }
  }

  Future<void> _saveOffline() async {
    if (_originalMarkdown.isEmpty) return;
    await ref.read(appDatabaseProvider).saveOfflineReadme(
          repoId: widget.repo.id,
          rawMarkdown: _originalMarkdown,
          zhMarkdown: _chineseMarkdown,
          zhPath: _chinesePath,
        );
    await ref.read(appDatabaseProvider).upsertRepos([widget.repo]);
    if (!mounted) return;
    setState(() => _isOfflineCached = true);
    HapticFeedback.lightImpact();
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('已缓存到本地 SQLite，无网环境可随时阅读')),
    );
  }

  Future<void> _translateSection(ReadmeSection section) async {
    if (_translatingSections.contains(section.index)) return;
    setState(() => _translatingSections.add(section.index));
    try {
      final ai = ref.read(aiClientProvider);
      final snippet = section.markdown.length > 3200
          ? section.markdown.substring(0, 3200)
          : section.markdown;
      final res = await ai.complete(
        systemPrompt: '请将这段开源项目 README 章节精准翻译为流畅的简体中文，保留代码块、命令与专有名词原样。',
        userPrompt: snippet,
      );
      if (mounted) {
        setState(() {
          _sectionTranslations[section.index] = res.content;
        });
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('章节翻译失败：$e')),
        );
      }
    } finally {
      if (mounted) {
        setState(() => _translatingSections.remove(section.index));
      }
    }
  }

  void _toggleWebViewFallback() {
    if (!_webViewMode && _webViewController == null) {
      _webViewController = WebViewController()
        ..setJavaScriptMode(JavaScriptMode.unrestricted)
        ..loadRequest(Uri.parse('${widget.repo.htmlUrl}#readme'));
    }
    setState(() => _webViewMode = !_webViewMode);
  }

  void _openTocDrawer(List<TocHeading> toc) {
    showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Padding(
              padding: EdgeInsets.fromLTRB(18, 4, 18, 10),
              child: Text('目录导航（TOC）', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800)),
            ),
            if (toc.isEmpty)
              const Padding(
                padding: EdgeInsets.all(24),
                child: Text('当前文档暂无二级以上标题'),
              )
            else
              Flexible(
                child: ListView.builder(
                  shrinkWrap: true,
                  itemCount: toc.length,
                  itemBuilder: (_, i) {
                    final h = toc[i];
                    return ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.only(left: 16.0 + (h.level - 1) * 16.0, right: 16),
                      title: Text(
                        h.title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontWeight: h.level == 1 ? FontWeight.w700 : FontWeight.w500,
                          fontSize: h.level == 1 ? 14 : 13,
                        ),
                      ),
                      onTap: () {
                        Navigator.pop(ctx);
                        final key = _sectionKeys[h.sectionIndex];
                        if (key?.currentContext != null) {
                          Scrollable.ensureVisible(
                            key!.currentContext!,
                            duration: const Duration(milliseconds: 300),
                            curve: Curves.easeOutCubic,
                          );
                        }
                      },
                    );
                  },
                ),
              ),
          ],
        ),
      ),
    );
  }

  void _openTypographySheet() {
    showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => Consumer(
        builder: (ctx, ref, _) {
          final s = ref.watch(settingsProvider);
          return Padding(
            padding: const EdgeInsets.fromLTRB(18, 4, 18, 24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('沉浸阅读排版设置', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800)),
                const SizedBox(height: 14),
                const Text('阅读主题', style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
                const SizedBox(height: 8),
                SegmentedButton<AppThemeKind>(
                  segments: AppThemeKind.values
                      .map((k) => ButtonSegment(value: k, label: Text(k.label)))
                      .toList(),
                  selected: {s.readerTheme},
                  onSelectionChanged: (sel) => ref
                      .read(settingsProvider.notifier)
                      .update((cur) => cur.copyWith(readerTheme: sel.first)),
                ),
                const SizedBox(height: 14),
                Row(
                  children: [
                    Text('字号 (${s.readerFontSize.clamp(12.0, 24.0).toStringAsFixed(1)})'),
                    Expanded(
                      child: Slider(
                        min: 12.0,
                        max: 24.0,
                        divisions: 24,
                        value: s.readerFontSize.clamp(12.0, 24.0).toDouble(),
                        onChanged: (v) => ref
                            .read(settingsProvider.notifier)
                            .update((cur) => cur.copyWith(readerFontSize: v)),
                      ),
                    ),
                  ],
                ),
                Row(
                  children: [
                    Text('行距 (${s.readerLineHeight.clamp(1.2, 2.4).toStringAsFixed(2)})'),
                    Expanded(
                      child: Slider(
                        min: 1.2,
                        max: 2.4,
                        divisions: 60,
                        value: s.readerLineHeight.clamp(1.2, 2.4).toDouble(),
                        onChanged: (v) => ref
                            .read(settingsProvider.notifier)
                            .update((cur) => cur.copyWith(readerLineHeight: v)),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          );
        },
      ),
    );
  }

  void _openAiCompanionDrawer(String activeMarkdown) {
    final slice = ReadmePreprocessor.buildAiContextSlice(activeMarkdown, maxChars: 7200);
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => _AiCompanionSheet(
        repo: widget.repo,
        contextSlice: slice,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final settings = ref.watch(settingsProvider);
    _trackingEnabled = settings.trackingEnabled;
    final readerThemeData = AppTheme.build(settings.readerTheme);
    final readerPalette = readerThemeData.extension<GitWanPalette>() ?? GitWanPalette.sepia;
    final isDarkReader = settings.readerTheme == AppThemeKind.dark;
    final hasOfficialZh = _chineseMarkdown != null && _chineseMarkdown!.trim().isNotEmpty;
    final activeRaw = (_useChineseVersion && hasOfficialZh) ? _chineseMarkdown! : _originalMarkdown;
    final activeBaseDir = (_useChineseVersion && hasOfficialZh)
        ? ReadmePreprocessor.extractReadmeBaseDir(
            _chinesePath ?? '',
            defaultBranch: widget.repo.defaultBranch,
          )
        : '';

    final processed = _isLoading || _error != null
        ? null
        : _getOrProcessReadme(
            rawMarkdown: activeRaw,
            isDark: isDarkReader,
            imageProxyTemplate: settings.imageProxyTemplate,
            baseDir: activeBaseDir,
          );

    final estimatedMinutes = _getEstimatedMinutes(activeRaw);

    return Theme(
      data: readerThemeData,
      child: PopScope(
        canPop: true,
        onPopInvokedWithResult: (didPop, _) {
          if (didPop) unawaited(_finalizeReadingSession());
        },
        child: Scaffold(
        backgroundColor: readerPalette.canvas,
        appBar: AppBar(
          backgroundColor: readerPalette.canvas,
          foregroundColor: readerPalette.inkPrimary,
          title: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                widget.repo.name,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700),
              ),
              if (estimatedMinutes != null)
                Text(
                  hasOfficialZh && _useChineseVersion
                      ? '官方中文 · 约 $estimatedMinutes 分钟阅读'
                      : '约 $estimatedMinutes 分钟阅读',
                  style: TextStyle(fontSize: 11, color: readerPalette.inkMuted),
                ),
            ],
          ),
          actions: [
            if (hasOfficialZh && !_webViewMode)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 8),
                child: ActionChip(
                  visualDensity: VisualDensity.compact,
                  avatar: Icon(
                    Icons.translate_rounded,
                    size: 14,
                    color: _useChineseVersion ? readerPalette.accent : readerPalette.inkMuted,
                  ),
                  label: Text(
                    _useChineseVersion ? '仓库中文版' : '切至中文',
                    style: const TextStyle(fontSize: 11),
                  ),
                  onPressed: () => setState(() => _useChineseVersion = !_useChineseVersion),
                ),
              ),
            if (!_webViewMode && processed != null)
              IconButton(
                tooltip: '在 README 中搜索',
                icon: Icon(
                  _showSearchBar ? Icons.search_off_rounded : Icons.search_rounded,
                  color: _showSearchBar ? readerPalette.accent : readerPalette.inkPrimary,
                ),
                onPressed: () => setState(() {
                  _showSearchBar = !_showSearchBar;
                  if (!_showSearchBar) {
                    _searchDebounce?.cancel();
                    _searchQuery = '';
                    _searchCtrl.clear();
                  }
                }),
              ),
            IconButton(
              tooltip: _isOfflineCached ? '已离线缓存' : '缓存离线阅读',
              icon: Icon(
                _isOfflineCached ? Icons.offline_pin_rounded : Icons.download_for_offline_outlined,
                color: _isOfflineCached ? readerPalette.success : readerPalette.inkPrimary,
              ),
              onPressed: _saveOffline,
            ),
            IconButton(
              tooltip: _webViewMode ? '切回原生阅读器' : '切换原文 WebView 兜底',
              icon: Icon(_webViewMode ? Icons.article_outlined : Icons.public_rounded),
              onPressed: _toggleWebViewFallback,
            ),
          ],
        ),
        body: _webViewMode && _webViewController != null
            ? WebViewWidget(controller: _webViewController!)
            : Column(
                children: [
                  if (processed != null)
                    ValueListenableBuilder<double>(
                      valueListenable: _scrollProgressNotifier,
                      builder: (_, progress, _) => LinearProgressIndicator(
                        value: progress,
                        minHeight: 2.5,
                        backgroundColor: readerPalette.cardBorder,
                        valueColor: AlwaysStoppedAnimation<Color>(readerPalette.accent),
                      ),
                    ),
                  if (_showSearchBar && processed != null)
                    _buildSearchBar(processed, readerPalette),
                  Expanded(child: _buildNativeReader(processed, readerPalette, settings)),
                ],
              ),
        bottomNavigationBar: processed == null || _webViewMode
            ? null
            : SafeArea(
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                  decoration: BoxDecoration(
                    color: readerPalette.card,
                    border: Border(top: BorderSide(color: readerPalette.cardBorder)),
                  ),
                  child: Row(
                    children: [
                      IconButton(
                        tooltip: '目录 TOC',
                        icon: const Icon(Icons.toc_rounded),
                        onPressed: () => _openTocDrawer(processed.toc),
                      ),
                      IconButton(
                        tooltip: '排版与主题',
                        icon: const Icon(Icons.text_fields_rounded),
                        onPressed: _openTypographySheet,
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: FilledButton.icon(
                          onPressed: () => _openAiCompanionDrawer(activeRaw),
                          icon: const Icon(Icons.auto_awesome_rounded, size: 17),
                          label: const Text('AI 伴读抽屉'),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
        ),
      ),
    );
  }

  Widget _buildNativeReader(
    ProcessedReadme? processed,
    GitWanPalette palette,
    dynamic settings,
  ) {
    if (_isLoading) {
      return const Center(child: CircularProgressIndicator());
    }
    if (_error != null || processed == null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.error_outline_rounded, size: 42, color: palette.danger),
              const SizedBox(height: 10),
              Text(_error ?? '未知错误', textAlign: TextAlign.center),
              const SizedBox(height: 14),
              Wrap(
                spacing: 10,
                children: [
                  FilledButton(
                    onPressed: () => _loadReadme(forceNetwork: true),
                    child: const Text('重试'),
                  ),
                  OutlinedButton(
                    onPressed: _toggleWebViewFallback,
                    child: const Text('用 WebView 打开原文'),
                  ),
                ],
              ),
            ],
          ),
        ),
      );
    }

    final fontSize = settings.readerFontSize as double;
    final lineHeight = settings.readerLineHeight as double;

    final styleSheet = _buildReaderMarkdownStyleSheet(
      palette,
      fontSize: fontSize,
      lineHeight: lineHeight,
    );
    final translationStyleSheet = _buildReaderMarkdownStyleSheet(
      palette,
      fontSize: fontSize - 0.5,
      lineHeight: lineHeight,
    );

    // Use SingleChildScrollView + Column so all section GlobalKeys stay mounted for reliable TOC/#anchor scrolling
    return SingleChildScrollView(
      controller: _scrollController,
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 40),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
        // Official Chinese badge / Complex HTML notice
        if (_chinesePath != null && _useChineseVersion)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(
                color: palette.accentSoft,
                borderRadius: BorderRadius.circular(10),
              ),
              child: Text(
                '✦ 已自动探测并加载仓库自带中文文档（$_chinesePath），0 Token 消耗',
                style: TextStyle(fontSize: 11.5, color: palette.accent, fontWeight: FontWeight.w600),
              ),
            ),
          ),

        if (processed.hasComplexHtml)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: InkWell(
              onTap: _toggleWebViewFallback,
              borderRadius: BorderRadius.circular(10),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                decoration: BoxDecoration(
                  color: palette.chipBg,
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Row(
                  children: [
                    Icon(Icons.html_rounded, size: 16, color: palette.inkMuted),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        '检测到复杂 HTML 布局，若排版不完整可点击切换「原文 WebView 兜底」',
                        style: TextStyle(fontSize: 11.5, color: palette.inkSecondary),
                      ),
                    ),
                    Icon(Icons.chevron_right_rounded, size: 16, color: palette.inkMuted),
                  ],
                ),
              ),
            ),
          ),

        // Auto-folded Shields / CI Badges Bar
        if (processed.foldedBadges.isNotEmpty) ...[
          InkWell(
            borderRadius: BorderRadius.circular(10),
            onTap: () => setState(() => _badgesExpanded = !_badgesExpanded),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                color: palette.card,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: palette.cardBorder),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Icon(Icons.verified_outlined, size: 16, color: palette.accent),
                      const SizedBox(width: 6),
                      Text(
                        '已折叠项目徽章 (${processed.foldedBadges.length})',
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                          color: palette.inkSecondary,
                        ),
                      ),
                      const Spacer(),
                      Icon(
                        _badgesExpanded ? Icons.expand_less_rounded : Icons.expand_more_rounded,
                        size: 18,
                        color: palette.inkMuted,
                      ),
                    ],
                  ),
                  if (_badgesExpanded) ...[
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: processed.foldedBadges
                          .map(
                            (b) => Container(
                              padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                              decoration: BoxDecoration(
                                color: palette.chipBg,
                                borderRadius: BorderRadius.circular(6),
                              ),
                              child: Text(b, style: TextStyle(fontSize: 11, color: palette.inkSecondary)),
                            ),
                          )
                          .toList(),
                    ),
                  ],
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),
        ],

        // Render section-by-section so TOC jump & per-section on-demand AI translation work seamlessly
        ...processed.sections.map((section) {
          final key = _sectionKeys.putIfAbsent(section.index, () => GlobalKey());
          final translation = _sectionTranslations[section.index];
          final translating = _translatingSections.contains(section.index);

          return Container(
            key: key,
            margin: const EdgeInsets.only(bottom: 14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (section.level >= 2 && !_useChineseVersion)
                  Align(
                    alignment: Alignment.centerRight,
                    child: TextButton.icon(
                      style: TextButton.styleFrom(
                        visualDensity: VisualDensity.compact,
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                      ),
                      onPressed: translating ? null : () => _translateSection(section),
                      icon: translating
                          ? const SizedBox(
                              width: 12,
                              height: 12,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.translate_rounded, size: 14),
                      label: Text(
                        translation != null ? '重新翻译本节' : '翻译本节',
                        style: const TextStyle(fontSize: 11),
                      ),
                    ),
                  ),
                MarkdownBody(
                  data: section.markdown,
                  selectable: true,
                  fitContent: false,
                  extensionSet: md.ExtensionSet.gitHubFlavored,
                  styleSheet: styleSheet,
                  builders: {
                    'pre': _CodeBlockBuilder(palette: palette, cache: _codeSpanCache),
                  },
                  imageBuilder: (uri, title, alt) => _buildMarkdownImage(
                    uri: uri,
                    alt: alt,
                    palette: palette,
                  ),
                  onTapLink: (_, href, _) async {
                    if (href == null || href.isEmpty) return;
                    if (href.startsWith('#')) {
                      _scrollToAnchor(href, processed.toc);
                      return;
                    }
                    final resolved = href.startsWith('http')
                        ? href
                        : '${widget.repo.htmlUrl}/blob/${widget.repo.defaultBranch}/${href.replaceFirst(RegExp(r'^\.?/'), '')}';
                    final uri = Uri.tryParse(resolved);
                    if (uri != null) {
                      await launchUrl(uri, mode: LaunchMode.externalApplication);
                    }
                  },
                ),
                if (translation != null && !_useChineseVersion) ...[
                  const SizedBox(height: 8),
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: palette.accentSoft,
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: palette.accent.withValues(alpha: 0.25)),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'AI 本节译文',
                          style: TextStyle(
                            fontSize: 11,
                            fontWeight: FontWeight.w700,
                            color: palette.accent,
                          ),
                        ),
                        const SizedBox(height: 6),
                        MarkdownBody(
                          data: translation,
                          selectable: true,
                          fitContent: false,
                          extensionSet: md.ExtensionSet.gitHubFlavored,
                          styleSheet: translationStyleSheet,
                          builders: {
                            'pre': _CodeBlockBuilder(palette: palette, cache: _codeSpanCache),
                          },
                          imageBuilder: (uri, title, alt) => _buildMarkdownImage(
                            uri: uri,
                            alt: alt,
                            palette: palette,
                          ),
                          onTapLink: (_, href, _) async {
                            if (href == null || href.isEmpty) return;
                            if (href.startsWith('#')) {
                              _scrollToAnchor(href, processed.toc);
                              return;
                            }
                            final uri = Uri.tryParse(href);
                            if (uri != null && (uri.isScheme('http') || uri.isScheme('https'))) {
                              await launchUrl(uri, mode: LaunchMode.externalApplication);
                            }
                          },
                        ),
                      ],
                    ),
                  ),
                ],
              ],
            ),
          );
        }),
      ],
      ),
    );
  }

  Widget _buildSearchBar(ProcessedReadme processed, GitWanPalette palette) {
    final q = _searchQuery.trim().toLowerCase();
    final matches = q.isEmpty
        ? const <ReadmeSection>[]
        : processed.sections
            .where((s) => s.heading.toLowerCase().contains(q) || s.markdown.toLowerCase().contains(q))
            .take(12)
            .toList();

    return Container(
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
      decoration: BoxDecoration(
        color: palette.card,
        border: Border(bottom: BorderSide(color: palette.cardBorder)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: TextField(
                  controller: _searchCtrl,
                  autofocus: true,
                  onChanged: (v) {
                    _searchDebounce?.cancel();
                    _searchDebounce = Timer(const Duration(milliseconds: 150), () {
                      if (mounted) setState(() => _searchQuery = v);
                    });
                  },
                  decoration: InputDecoration(
                    hintText: '在 README 章节中搜索关键词…',
                    isDense: true,
                    prefixIcon: const Icon(Icons.search_rounded, size: 18),
                    suffixText: q.isNotEmpty ? '${matches.length} 节' : null,
                  ),
                ),
              ),
              if (q.isNotEmpty)
                IconButton(
                  icon: const Icon(Icons.close_rounded, size: 18),
                  onPressed: () {
                    _searchDebounce?.cancel();
                    _searchCtrl.clear();
                    setState(() => _searchQuery = '');
                  },
                ),
            ],
          ),
          if (matches.isNotEmpty) ...[
            const SizedBox(height: 6),
            SizedBox(
              height: 30,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: matches.length,
                separatorBuilder: (_, _) => const SizedBox(width: 6),
                itemBuilder: (_, idx) {
                  final sec = matches[idx];
                  return ActionChip(
                    visualDensity: VisualDensity.compact,
                    label: Text(
                      sec.heading.isEmpty ? '顶部简介' : sec.heading,
                      style: const TextStyle(fontSize: 11),
                    ),
                    onPressed: () {
                      final key = _sectionKeys[sec.index];
                      if (key?.currentContext != null) {
                        Scrollable.ensureVisible(
                          key!.currentContext!,
                          duration: const Duration(milliseconds: 280),
                          curve: Curves.easeOutCubic,
                        );
                      }
                    },
                  );
                },
              ),
            ),
          ],
        ],
      ),
    );
  }
  Widget _buildMarkdownImage({
    required Uri uri,
    required String? alt,
    required GitWanPalette palette,
  }) {
    final url = uri.toString().trim();
    if (url.isEmpty || (!uri.isScheme('http') && !uri.isScheme('https'))) {
      return const SizedBox.shrink();
    }
    final isSvg = uri.path.toLowerCase().endsWith('.svg');
    if (isSvg) {
      final label = (alt ?? '').trim();
      if (label.isEmpty) return const SizedBox.shrink();
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: () => launchUrl(uri, mode: LaunchMode.externalApplication),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
            decoration: BoxDecoration(
              color: palette.chipBg,
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: palette.cardBorder),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.image_outlined, size: 15, color: palette.accent),
                const SizedBox(width: 6),
                Flexible(
                  child: Text(
                    '$label（点击查看矢量图）',
                    style: TextStyle(fontSize: 12, color: palette.accent),
                  ),
                ),
              ],
            ),
          ),
        ),
      );
    }

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(10),
        child: CachedNetworkImage(
          imageUrl: url,
          fit: BoxFit.contain,
          placeholder: (_, _) => Container(
            height: 120,
            width: double.infinity,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: palette.chipBg,
              borderRadius: BorderRadius.circular(10),
            ),
            child: SizedBox(
              width: 18,
              height: 18,
              child: CircularProgressIndicator(strokeWidth: 2, color: palette.inkMuted),
            ),
          ),
          errorWidget: (_, _, _) => const SizedBox.shrink(),
        ),
      ),
    );
  }
}

/// Complete theme-aware [MarkdownStyleSheet] that explicitly styles every element from [GitWanPalette]
/// so `flutter_markdown_plus` never falls back to default light-mode colors under `package:material_ui`.
MarkdownStyleSheet _buildReaderMarkdownStyleSheet(
  GitWanPalette palette, {
  required double fontSize,
  required double lineHeight,
}) {
  final baseText = TextStyle(
    fontSize: fontSize,
    height: lineHeight,
    color: palette.inkPrimary,
    decoration: TextDecoration.none,
  );
  return MarkdownStyleSheet(
    p: baseText,
    pPadding: const EdgeInsets.only(bottom: 4),
    h1: TextStyle(
      fontSize: fontSize + 7,
      fontWeight: FontWeight.w800,
      color: palette.inkPrimary,
      height: 1.32,
      decoration: TextDecoration.none,
    ),
    h1Padding: const EdgeInsets.only(top: 10, bottom: 4),
    h2: TextStyle(
      fontSize: fontSize + 4.5,
      fontWeight: FontWeight.w800,
      color: palette.inkPrimary,
      height: 1.35,
      decoration: TextDecoration.none,
    ),
    h2Padding: const EdgeInsets.only(top: 12, bottom: 4),
    h3: TextStyle(
      fontSize: fontSize + 2.2,
      fontWeight: FontWeight.w700,
      color: palette.inkPrimary,
      height: 1.38,
      decoration: TextDecoration.none,
    ),
    h3Padding: const EdgeInsets.only(top: 10, bottom: 2),
    h4: TextStyle(
      fontSize: fontSize + 1,
      fontWeight: FontWeight.w700,
      color: palette.inkPrimary,
      height: 1.4,
      decoration: TextDecoration.none,
    ),
    h4Padding: const EdgeInsets.only(top: 8, bottom: 2),
    h5: TextStyle(
      fontSize: fontSize,
      fontWeight: FontWeight.w700,
      color: palette.inkSecondary,
      height: 1.4,
      decoration: TextDecoration.none,
    ),
    h5Padding: const EdgeInsets.only(top: 6, bottom: 2),
    h6: TextStyle(
      fontSize: fontSize - 0.5,
      fontWeight: FontWeight.w700,
      color: palette.inkMuted,
      height: 1.4,
      decoration: TextDecoration.none,
    ),
    h6Padding: const EdgeInsets.only(top: 6, bottom: 2),
    a: TextStyle(
      color: palette.accent,
      decoration: TextDecoration.underline,
      decorationColor: palette.accent,
    ),
    em: TextStyle(
      fontStyle: FontStyle.italic,
      color: palette.inkPrimary,
    ),
    strong: TextStyle(
      fontWeight: FontWeight.w700,
      color: palette.inkPrimary,
    ),
    del: TextStyle(
      decoration: TextDecoration.lineThrough,
      color: palette.inkMuted,
    ),
    code: TextStyle(
      fontFamily: 'monospace',
      fontSize: fontSize - 1.5,
      backgroundColor: palette.chipBg,
      color: palette.accent,
      decoration: TextDecoration.none,
    ),
    blockquote: TextStyle(
      fontSize: fontSize - 0.5,
      height: lineHeight,
      color: palette.inkSecondary,
      decoration: TextDecoration.none,
    ),
    blockquotePadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
    blockquoteDecoration: BoxDecoration(
      color: palette.chipBg,
      border: Border(left: BorderSide(color: palette.accent, width: 3)),
      borderRadius: BorderRadius.circular(6),
    ),
    listBullet: TextStyle(
      fontSize: fontSize,
      height: lineHeight,
      color: palette.inkSecondary,
      fontWeight: FontWeight.w700,
    ),
    listIndent: 22,
    listBulletPadding: const EdgeInsets.only(right: 6),
    checkbox: TextStyle(fontSize: fontSize, color: palette.accent),
    img: baseText,
    blockSpacing: 10,
    codeblockPadding: EdgeInsets.zero,
    codeblockDecoration: const BoxDecoration(),
    tableBorder: TableBorder.all(color: palette.cardBorder, borderRadius: BorderRadius.circular(6)),
    tableHead: TextStyle(
      fontSize: fontSize - 1,
      fontWeight: FontWeight.w700,
      color: palette.inkPrimary,
      decoration: TextDecoration.none,
    ),
    tableBody: TextStyle(
      fontSize: fontSize - 1,
      height: 1.45,
      color: palette.inkSecondary,
      decoration: TextDecoration.none,
    ),
    tableHeadAlign: TextAlign.left,
    tableColumnWidth: const IntrinsicColumnWidth(),
    tablePadding: const EdgeInsets.symmetric(vertical: 6),
    tableCellsPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
    tableHeadCellsPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
    tableHeadCellsDecoration: BoxDecoration(color: palette.chipBg),
    tableCellsDecoration: BoxDecoration(color: palette.card),
    horizontalRuleDecoration: BoxDecoration(
      border: Border(top: BorderSide(color: palette.cardBorder, width: 1)),
    ),
  );
}

/// Syntax-highlighted fenced code block with horizontal scrolling & 1-tap copy button.
class _CodeBlockBuilder extends MarkdownElementBuilder {
  final GitWanPalette palette;
  final Map<String, List<TextSpan>>? cache;
  _CodeBlockBuilder({required this.palette, this.cache});

  @override
  bool isBlockElement() => true;

  @override
  Widget? visitElementAfterWithContext(
    BuildContext context,
    md.Element element,
    TextStyle? preferredStyle,
    TextStyle? parentStyle,
  ) {
    final codeEl = element.children?.whereType<md.Element>().firstOrNull;
    final rawCode = element.textContent.trimRight();
    final className = codeEl?.attributes['class'] ?? '';
    final lang = className.startsWith('language-') ? className.substring(9) : '';

    final cacheKey = '${palette.hashCode}:$lang:${rawCode.hashCode}:${rawCode.length}';
    List<TextSpan>? spans = cache?[cacheKey];
    if (spans == null) {
      try {
        if (lang.isNotEmpty) {
          final result = hi.highlight.parse(rawCode, language: lang);
          spans = _convertHighlightNodes(result.nodes ?? const [], palette);
        } else if (rawCode.length <= 1200) {
          final result = hi.highlight.parse(rawCode, autoDetection: true);
          spans = _convertHighlightNodes(result.nodes ?? const [], palette);
        } else {
          spans = [TextSpan(text: rawCode, style: TextStyle(color: palette.inkPrimary))];
        }
      } catch (_) {
        spans = [TextSpan(text: rawCode, style: TextStyle(color: palette.inkPrimary))];
      }
      if (cache != null) {
        if (cache!.length >= 80) cache!.clear();
        cache![cacheKey] = spans;
      }
    }

    return Container(
      width: double.infinity,
      margin: const EdgeInsets.symmetric(vertical: 8),
      decoration: BoxDecoration(
        color: palette.card,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: palette.cardBorder),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
            decoration: BoxDecoration(
              color: palette.chipBg,
              borderRadius: const BorderRadius.vertical(top: Radius.circular(9)),
            ),
            child: Row(
              children: [
                Text(
                  lang.isNotEmpty ? lang : 'code',
                  style: TextStyle(
                    fontSize: 11,
                    fontFamily: 'monospace',
                    fontWeight: FontWeight.w600,
                    color: palette.inkMuted,
                  ),
                ),
                const Spacer(),
                Builder(
                  builder: (ctx) => InkWell(
                    onTap: () {
                      Clipboard.setData(ClipboardData(text: rawCode));
                      HapticFeedback.lightImpact();
                      ScaffoldMessenger.of(ctx).showSnackBar(
                        const SnackBar(content: Text('代码已复制到剪贴板'), duration: Duration(seconds: 1)),
                      );
                    },
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.copy_rounded, size: 13, color: palette.inkSecondary),
                        const SizedBox(width: 4),
                        Text('复制', style: TextStyle(fontSize: 11, color: palette.inkSecondary)),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.all(12),
            child: SelectableText.rich(
              TextSpan(
                style: const TextStyle(fontFamily: 'monospace', fontSize: 12.5, height: 1.5),
                children: spans,
              ),
            ),
          ),
        ],
      ),
    );
  }

  List<TextSpan> _convertHighlightNodes(List<hi.Node> nodes, GitWanPalette palette) {
    final out = <TextSpan>[];
    for (final node in nodes) {
      if (node.value != null) {
        out.add(TextSpan(text: node.value, style: _styleForClass(node.className, palette)));
      } else if (node.children != null) {
        out.add(
          TextSpan(
            style: _styleForClass(node.className, palette),
            children: _convertHighlightNodes(node.children!, palette),
          ),
        );
      }
    }
    return out;
  }

  TextStyle _styleForClass(String? cls, GitWanPalette palette) {
    switch (cls) {
      case 'keyword':
      case 'built_in':
      case 'type':
        return TextStyle(color: palette.accent, fontWeight: FontWeight.w600);
      case 'string':
      case 'attr':
        return TextStyle(color: palette.success);
      case 'number':
      case 'literal':
        return TextStyle(color: palette.warning);
      case 'comment':
        return TextStyle(color: palette.inkMuted, fontStyle: FontStyle.italic);
      default:
        return TextStyle(color: palette.inkPrimary);
    }
  }
}

/// Bottom AI Companion Drawer with SSE streaming, 6k~8k section-sliced README context,
/// 3 quick actions, and free-form technical Q&A.
class _AiCompanionSheet extends ConsumerStatefulWidget {
  final RepoItem repo;
  final String contextSlice;

  const _AiCompanionSheet({
    required this.repo,
    required this.contextSlice,
  });

  @override
  ConsumerState<_AiCompanionSheet> createState() => _AiCompanionSheetState();
}

class _AiCompanionSheetState extends ConsumerState<_AiCompanionSheet> {
  final _inputCtrl = TextEditingController();
  final _messages = <Map<String, String>>[];
  CancelToken? _cancelToken;
  bool _streaming = false;

  @override
  void dispose() {
    _cancelToken?.cancel('sheet_disposed');
    _inputCtrl.dispose();
    super.dispose();
  }

  Future<void> _ask(String prompt) async {
    final trimmed = prompt.trim();
    if (trimmed.isEmpty || _streaming) return;
    _inputCtrl.clear();

    final token = CancelToken();
    _cancelToken = token;

    setState(() {
      _messages.add({'role': 'user', 'content': trimmed});
      _messages.add({'role': 'assistant', 'content': ''});
      _streaming = true;
    });

    final systemPrompt = '''你是 GitWan 开源项目 README 伴读助手。请基于以下经过章节切片提取的核心 README 上下文（共 ${widget.contextSlice.length} 字），用清晰、结构化的简体中文回答用户问题。不要编造仓库未提供的命令或特性。

仓库：${widget.repo.id}
语言：${widget.repo.language ?? '未知'}
README 核心切片：
${widget.contextSlice}''';

    final history = _messages.sublist(0, _messages.length - 1);

    try {
      final stream = ref.read(aiClientProvider).streamChat(
            systemPrompt: systemPrompt,
            messages: history,
            cancelToken: token,
          );
      await for (final delta in stream) {
        if (!mounted || token.isCancelled) return;
        setState(() {
          _messages.last['content'] = (_messages.last['content'] ?? '') + delta;
        });
      }
    } catch (e) {
      if (mounted) {
        final isCancelled = token.isCancelled || (e is DioException && e.type == DioExceptionType.cancel);
        setState(() {
          if (isCancelled) {
            if ((_messages.last['content'] ?? '').isEmpty) {
              _messages.last['content'] = '（已停止生成）';
            }
          } else {
            _messages.last['content'] = '调用失败：$e';
          }
        });
      }
    } finally {
      if (_cancelToken == token) _cancelToken = null;
      if (mounted) setState(() => _streaming = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return SizedBox(
      height: MediaQuery.of(context).size.height * 0.72,
      child: Padding(
        padding: EdgeInsets.fromLTRB(16, 4, 16, MediaQuery.of(context).viewInsets.bottom + 14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Icon(Icons.auto_awesome_rounded, color: palette.accent, size: 18),
                const SizedBox(width: 6),
                Text(
                  'AI 伴读抽屉（已切片 ${widget.contextSlice.length} 字省 Token）',
                  style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w800, color: palette.inkPrimary),
                ),
              ],
            ),
            const SizedBox(height: 10),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                ActionChip(
                  visualDensity: VisualDensity.compact,
                  label: const Text('结构化中文速览', style: TextStyle(fontSize: 11.5)),
                  onPressed: () => _ask('请给我一份结构化中文速览：核心定位、主要亮点、适用人群与局限性。'),
                ),
                ActionChip(
                  visualDensity: VisualDensity.compact,
                  label: const Text('如何安装与上手', style: TextStyle(fontSize: 11.5)),
                  onPressed: () => _ask('请提炼最简安装与快速上手步骤，并指出可能的环境前置依赖。'),
                ),
                ActionChip(
                  visualDensity: VisualDensity.compact,
                  label: const Text('同类开源竞品对比', style: TextStyle(fontSize: 11.5)),
                  onPressed: () => _ask('这个项目与同类主流开源工具相比有什么核心差异？什么时候该选它？'),
                ),
              ],
            ),
            const SizedBox(height: 10),
            Expanded(
              child: _messages.isEmpty
                  ? Center(
                      child: Text(
                        '点击上方快捷指令，或直接追问架构、部署与使用细节',
                        style: TextStyle(fontSize: 12.5, color: palette.inkMuted),
                      ),
                    )
                  : ListView.builder(
                      itemCount: _messages.length,
                      itemBuilder: (_, idx) {
                        final msg = _messages[idx];
                        final isUser = msg['role'] == 'user';
                        return Align(
                          alignment: isUser ? Alignment.centerRight : Alignment.centerLeft,
                          child: Container(
                            margin: const EdgeInsets.only(bottom: 10),
                            padding: const EdgeInsets.all(11),
                            constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.84),
                            decoration: BoxDecoration(
                              color: isUser ? palette.accent : palette.chipBg,
                              borderRadius: BorderRadius.circular(12),
                            ),
                            child: isUser || msg['content']!.isEmpty
                                ? SelectableText(
                                    msg['content']!.isEmpty ? '思考中…' : msg['content']!,
                                    style: TextStyle(
                                      fontSize: 13,
                                      height: 1.5,
                                      color: isUser ? palette.onAccent : palette.inkPrimary,
                                    ),
                                  )
                                : MarkdownBody(
                                    data: msg['content']!,
                                    selectable: true,
                                    fitContent: false,
                                    extensionSet: md.ExtensionSet.gitHubFlavored,
                                    styleSheet: _buildReaderMarkdownStyleSheet(
                                      palette,
                                      fontSize: 13,
                                      lineHeight: 1.5,
                                    ),
                                    builders: {
                                      'pre': _CodeBlockBuilder(palette: palette),
                                    },
                                    onTapLink: (_, href, _) async {
                                      if (href == null || href.isEmpty) return;
                                      final uri = Uri.tryParse(href);
                                      if (uri != null && (uri.isScheme('http') || uri.isScheme('https'))) {
                                        await launchUrl(uri, mode: LaunchMode.externalApplication);
                                      }
                                    },
                                  ),
                          ),
                        );
                      },
                    ),
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _inputCtrl,
                    textInputAction: TextInputAction.send,
                    onSubmitted: _ask,
                    decoration: const InputDecoration(
                      hintText: '基于当前 README 自由追问技术细节…',
                      isDense: true,
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                IconButton.filled(
                  style: _streaming
                      ? IconButton.styleFrom(backgroundColor: palette.danger)
                      : null,
                  tooltip: _streaming ? '停止生成' : '发送提问',
                  onPressed: _streaming
                      ? () => _cancelToken?.cancel('user_stopped')
                      : () => _ask(_inputCtrl.text),
                  icon: Icon(
                    _streaming ? Icons.stop_rounded : Icons.send_rounded,
                    size: 18,
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
