import 'package:cached_network_image/cached_network_image.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/config/app_config.dart';
import '../../core/network/dio_client.dart';
import '../../core/providers/app_providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/models/repo_item.dart';
import '../shared/widgets/geek_poster_card.dart';

class DailyScreen extends ConsumerStatefulWidget {
  final String? initialDate;

  const DailyScreen({super.key, this.initialDate});

  @override
  ConsumerState<DailyScreen> createState() => _DailyScreenState();
}

class _DailyScreenState extends ConsumerState<DailyScreen> {
  FeedManifest? _manifest;
  DailyBriefing? _briefing;
  String? _selectedDate;
  bool _isLoading = true;
  bool _isCachingOffline = false;
  String? _cachingDate;
  int _cachedDone = 0;
  int _cachedTotal = 0;
  int _loadSeq = 0;
  int _cacheRunToken = 0;
  String? _error;
  Set<String> _readRepoIds = const {};

  @override
  void initState() {
    super.initState();
    Future.microtask(() => _loadDaily(date: widget.initialDate, forceRefresh: false));
  }

  Future<void> _loadDaily({String? date, bool forceRefresh = false}) async {
    final seq = ++_loadSeq;
    _cacheRunToken++;
    setState(() {
      _isLoading = true;
      _error = null;
      if (_isCachingOffline) {
        _isCachingOffline = false;
        _cachingDate = null;
        _cachedDone = 0;
        _cachedTotal = 0;
      }
    });
    try {
      final feedApi = ref.read(staticFeedApiProvider);
      final manifest = await feedApi.fetchManifest(forceRefresh: forceRefresh);
      final fallbackDate = manifest.availableDailies.isNotEmpty ? manifest.availableDailies.first : '';
      final targetDate = (date != null && date.isNotEmpty)
          ? date
          : (manifest.latestDaily.isNotEmpty ? manifest.latestDaily : fallbackDate);
      if (targetDate.isEmpty) {
        if (!mounted || seq != _loadSeq) return;
        setState(() {
          _manifest = manifest;
          _error = '当前数据源暂无已发布的开源早报，请稍后再试。';
          _isLoading = false;
        });
        return;
      }
      final briefing = await feedApi.fetchDaily(targetDate, forceRefresh: forceRefresh);
      final readIds = await ref.read(appDatabaseProvider).getReadRepoIds();
      if (!mounted || seq != _loadSeq) return;
      setState(() {
        _manifest = manifest;
        _selectedDate = targetDate;
        _briefing = briefing;
        _readRepoIds = readIds;
        _isLoading = false;
      });
    } catch (e) {
      if (!mounted || seq != _loadSeq) return;
      final errText = '未能获取每日早报：$e';
      setState(() {
        _error = '$errText\n请确认网络或前往「设置 → 数据源」检查静态源地址。';
        _isLoading = false;
      });
      if (_briefing != null) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(errText)),
        );
      }
    }
  }

  Future<void> _cacheAllDailyReadmes() async {
    final items = List<RepoItem>.from(_briefing?.items ?? const <RepoItem>[]);
    if (items.isEmpty || _isCachingOffline) return;

    final runToken = _cacheRunToken;
    final targetDate = _selectedDate;
    setState(() {
      _isCachingOffline = true;
      _cachingDate = targetDate;
      _cachedDone = 0;
      _cachedTotal = items.length;
    });

    final githubApi = ref.read(githubApiProvider);
    final db = ref.read(appDatabaseProvider);
    var successCount = 0;
    var skippedCount = 0;
    var stale = false;

    try {
      for (final repo in items) {
        if (!mounted || runToken != _cacheRunToken) {
          stale = true;
          break;
        }
        try {
          final existing = await db.getOfflineReadme(repo.id);
          if (existing != null) {
            skippedCount++;
            if (!mounted || runToken != _cacheRunToken) {
              stale = true;
              break;
            }
            setState(() => _cachedDone++);
            continue;
          }
          final bundle = await githubApi.fetchReadmeWithChineseProbe(
            owner: repo.owner,
            repo: repo.name,
            defaultBranch: repo.defaultBranch,
          );
          if (!mounted || runToken != _cacheRunToken) {
            stale = true;
            break;
          }
          await db.saveOfflineReadme(
            repoId: repo.id,
            rawMarkdown: bundle.originalMarkdown,
            zhMarkdown: bundle.chineseMarkdown,
            zhPath: bundle.chineseFilePath,
          );
          await db.upsertRepos([repo]);
          successCount++;
        } catch (_) {}
        if (!mounted || runToken != _cacheRunToken) {
          stale = true;
          break;
        }
        setState(() => _cachedDone++);
      }
    } finally {
      if (mounted && runToken == _cacheRunToken) {
        setState(() {
          _isCachingOffline = false;
          _cachingDate = null;
        });
      }
    }

    if (!mounted || stale || runToken != _cacheRunToken) return;
    HapticFeedback.mediumImpact();
    final skippedText = skippedCount > 0 ? '（跳过已缓存 $skippedCount 篇）' : '';
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          '已离线缓存 $successCount / ${items.length} 篇${targetDate != null ? ' ($targetDate)' : ''} README$skippedText，无网也可精读',
        ),
      ),
    );
  }

  String _buildDailyMarkdown(DailyBriefing briefing) {
    final buf = StringBuffer();
    final date = briefing.date.isNotEmpty ? briefing.date : (_selectedDate ?? '');
    buf.writeln('# GitWan 开源早报${date.isNotEmpty ? ' · $date' : ''}');
    buf.writeln();
    if (briefing.headline.trim().isNotEmpty) {
      buf.writeln('> ${briefing.headline.trim()}');
      buf.writeln();
    }
    if (briefing.summary.trim().isNotEmpty) {
      buf.writeln(briefing.summary.trim());
      buf.writeln();
    }
    buf.writeln('## 今日精选（${briefing.items.length} 个项目）');
    buf.writeln();
    for (var i = 0; i < briefing.items.length; i++) {
      final r = briefing.items[i];
      final title = r.displayTitle.replaceAll(RegExp(r'\s+'), ' ').trim();
      buf.writeln('### ${i + 1}. [$title](${r.htmlUrl})');
      buf.writeln();
      final meta = <String>[
        '`${r.id}`',
        if (r.language != null && r.language!.trim().isNotEmpty) r.language!.trim(),
        '★ ${formatCompactNumber(r.stars)}',
        if (r.starsDelta24h > 0) '+${r.starsDelta24h}/24h',
        if (r.license != null && r.license!.trim().isNotEmpty) r.license!.trim(),
      ];
      buf.writeln('- ${meta.join(' · ')}');
      if (r.painPoint.trim().isNotEmpty) {
        buf.writeln('- 痛点：${r.painPoint.trim()}');
      }
      if (r.highlights.isNotEmpty) {
        buf.writeln('- 亮点：${r.highlights.join('；')}');
      }
      if (r.desc.trim().isNotEmpty && r.desc.trim() != r.painPoint.trim()) {
        buf.writeln('- 简介：${r.desc.trim()}');
      }
      buf.writeln();
    }
    return buf.toString().trimRight();
  }

  Future<void> _copyDailyMarkdown() async {
    final briefing = _briefing;
    if (briefing == null || briefing.items.isEmpty) return;
    final md = _buildDailyMarkdown(briefing);
    await Clipboard.setData(ClipboardData(text: md));
    if (!mounted) return;
    HapticFeedback.lightImpact();
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('已复制本期早报 Markdown 到剪贴板')),
    );
  }

  Future<void> _pickDateFromCalendar() async {
    final available = _manifest?.availableDailies ?? const [];
    if (available.isEmpty) return;

    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) {
        final palette = ctx.palette;
        return SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 4, 18, 12),
                child: Row(
                  children: [
                    Icon(Icons.calendar_month_rounded, color: palette.accent),
                    const SizedBox(width: 8),
                    Text(
                      '往期早报日历回溯（共 ${available.length} 期）',
                      style: TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w700,
                        color: palette.inkPrimary,
                      ),
                    ),
                  ],
                ),
              ),
              Flexible(
                child: ListView.builder(
                  shrinkWrap: true,
                  itemCount: available.length,
                  itemBuilder: (_, idx) {
                    final d = available[idx];
                    final active = d == _selectedDate;
                    return ListTile(
                      leading: Icon(
                        active ? Icons.radio_button_checked : Icons.article_outlined,
                        color: active ? palette.accent : palette.inkMuted,
                      ),
                      title: Text(
                        d,
                        style: TextStyle(
                          fontWeight: active ? FontWeight.w700 : FontWeight.w500,
                          color: palette.inkPrimary,
                        ),
                      ),
                      trailing: idx == 0
                          ? Chip(
                              label: const Text('最新', style: TextStyle(fontSize: 11)),
                              visualDensity: VisualDensity.compact,
                            )
                          : null,
                      onTap: () {
                        Navigator.pop(ctx);
                        _loadDaily(date: d);
                      },
                    );
                  },
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  void _stepDate(int delta) {
    final available = _manifest?.availableDailies ?? const [];
    if (available.isEmpty || _selectedDate == null) return;
    final idx = available.indexOf(_selectedDate!);
    if (idx == -1) return;
    final nextIdx = idx + delta;
    if (nextIdx >= 0 && nextIdx < available.length) {
      _loadDaily(date: available[nextIdx]);
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final available = _manifest?.availableDailies ?? const [];
    final currentIdx = _selectedDate != null ? available.indexOf(_selectedDate!) : -1;
    final canGoOlder = currentIdx != -1 && currentIdx < available.length - 1;
    final canGoNewer = currentIdx > 0;

    return Scaffold(
      appBar: AppBar(
        title: const Text('开源早报', maxLines: 1, overflow: TextOverflow.ellipsis),
        actions: [
          IconButton(
            tooltip: '复制本期早报 Markdown',
            visualDensity: VisualDensity.compact,
            constraints: const BoxConstraints(minWidth: 36, minHeight: 36),
            onPressed: (_briefing?.items.isNotEmpty ?? false) ? _copyDailyMarkdown : null,
            icon: const Icon(Icons.copy_all_rounded),
          ),
          IconButton(
            tooltip: '上一期',
            visualDensity: VisualDensity.compact,
            constraints: const BoxConstraints(minWidth: 36, minHeight: 36),
            onPressed: canGoOlder ? () => _stepDate(1) : null,
            icon: const Icon(Icons.chevron_left_rounded),
          ),
          InkWell(
            borderRadius: BorderRadius.circular(10),
            onTap: _pickDateFromCalendar,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
              decoration: BoxDecoration(
                color: palette.card,
                borderRadius: BorderRadius.circular(10),
                border: Border.all(color: palette.cardBorder),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.calendar_today_rounded, size: 13, color: palette.accent),
                  const SizedBox(width: 4),
                  Text(
                    _selectedDate ?? '加载中',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w700,
                      color: palette.inkPrimary,
                    ),
                  ),
                ],
              ),
            ),
          ),
          IconButton(
            tooltip: '下一期',
            visualDensity: VisualDensity.compact,
            constraints: const BoxConstraints(minWidth: 36, minHeight: 36),
            onPressed: canGoNewer ? () => _stepDate(-1) : null,
            icon: const Icon(Icons.chevron_right_rounded),
          ),
        ],
      ),
      body: Column(
        children: [
          if (_isLoading && _briefing != null)
            const LinearProgressIndicator(minHeight: 2),
          Expanded(
            child: RefreshIndicator(
              onRefresh: () => _loadDaily(date: _selectedDate, forceRefresh: true),
              child: _buildBody(palette),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildBody(GitWanPalette palette) {
    if (_isLoading && _briefing == null) {
      return const Center(child: CircularProgressIndicator());
    }

    if (_error != null && _briefing == null) {
      return ListView(
        padding: const EdgeInsets.all(24),
        children: [
          const SizedBox(height: 60),
          Icon(Icons.newspaper_rounded, size: 48, color: palette.inkMuted),
          const SizedBox(height: 12),
          Text(
            _error!,
            textAlign: TextAlign.center,
            style: TextStyle(color: palette.inkSecondary, fontSize: 13, height: 1.5),
          ),
          const SizedBox(height: 16),
          Center(
            child: FilledButton.icon(
              onPressed: () => _loadDaily(forceRefresh: true),
              icon: const Icon(Icons.refresh_rounded),
              label: const Text('重新获取早报'),
            ),
          ),
        ],
      );
    }

    final briefing = _briefing!;
    final imageProxy = ref.watch(settingsProvider.select((s) => s.imageProxyTemplate));
    final readCount = briefing.items.where((r) => _readRepoIds.contains(r.id.toLowerCase())).length;
    final totalCount = briefing.items.length;
    final readProgress = totalCount > 0 ? readCount / totalCount : 0.0;

    return ListView(
      padding: const EdgeInsets.fromLTRB(14, 10, 14, 32),
      children: [
        // Hero card: 今日趋势速览
        Container(
          padding: const EdgeInsets.all(16),
          decoration: BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [
                palette.accent.withValues(alpha: 0.14),
                palette.card,
              ],
            ),
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: palette.accent.withValues(alpha: 0.3)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                    decoration: BoxDecoration(
                      color: palette.accent,
                      borderRadius: BorderRadius.circular(6),
                    ),
                    child: Text(
                      '今日趋势速览',
                      style: TextStyle(
                        fontSize: 11,
                        fontWeight: FontWeight.w700,
                        color: palette.onAccent,
                      ),
                    ),
                  ),
                  const Spacer(),
                  Text(
                    '精选 ${briefing.items.length} 个项目',
                    style: TextStyle(fontSize: 11.5, color: palette.inkMuted),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              Text(
                briefing.headline,
                style: TextStyle(
                  fontSize: 17,
                  fontWeight: FontWeight.w800,
                  color: palette.inkPrimary,
                  height: 1.35,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                briefing.summary,
                style: TextStyle(
                  fontSize: 13.5,
                  color: palette.inkSecondary,
                  height: 1.55,
                ),
              ),
              if (totalCount > 0) ...[
                const SizedBox(height: 12),
                Row(
                  children: [
                    Icon(
                      Icons.check_circle_outline_rounded,
                      size: 14,
                      color: readCount == totalCount ? palette.success : palette.accent,
                    ),
                    const SizedBox(width: 5),
                    Text(
                      '本期已读 $readCount / $totalCount',
                      style: TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w700,
                        color: readCount == totalCount ? palette.success : palette.inkSecondary,
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(99),
                        child: LinearProgressIndicator(
                          value: readProgress,
                          minHeight: 5,
                          backgroundColor: palette.chipBg,
                          valueColor: AlwaysStoppedAnimation<Color>(
                            readCount == totalCount ? palette.success : palette.accent,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ],
              if (briefing.items.isNotEmpty) ...[
                const SizedBox(height: 10),
                Align(
                  alignment: Alignment.centerLeft,
                  child: OutlinedButton.icon(
                    style: OutlinedButton.styleFrom(
                      visualDensity: VisualDensity.compact,
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                    ),
                    onPressed: _copyDailyMarkdown,
                    icon: const Icon(Icons.copy_rounded, size: 14),
                    label: const Text('复制本期早报 Markdown', style: TextStyle(fontSize: 11.5)),
                  ),
                ),
              ],
            ],
          ),
        ),
        const SizedBox(height: 14),

        // Curated Briefing Cards
        ...briefing.items.asMap().entries.map((entry) {
          final idx = entry.key;
          final repo = entry.value;
          final isRead = _readRepoIds.contains(repo.id.toLowerCase());
          return Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: _DailyBriefingCard(
              index: idx + 1,
              repo: repo,
              isRead: isRead,
              imageProxy: imageProxy,
              onTap: () {
                recordUserBehavior(ref, repoId: repo.id, eventType: 'open', topic: repo.primaryTopic);
                ref.read(appDatabaseProvider).upsertRepos([repo]);
                if (!isRead) {
                  setState(() {
                    _readRepoIds = {..._readRepoIds, repo.id.toLowerCase()};
                  });
                }
                context.push('/repo', extra: repo);
              },
            ),
          );
        }),

        const SizedBox(height: 8),
        // Bottom one-tap offline cache button
        Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            color: palette.card,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: palette.cardBorder),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Icon(Icons.offline_pin_rounded, color: palette.accent),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          '通勤无网精读',
                          style: TextStyle(
                            fontSize: 14,
                            fontWeight: FontWeight.w700,
                            color: palette.inkPrimary,
                          ),
                        ),
                        Text(
                          '一键下载本期全部 ${briefing.items.length} 篇 README（含官方中文版探测）到本地 SQLite',
                          style: TextStyle(fontSize: 11.5, color: palette.inkMuted),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              if (_isCachingOffline) ...[
                LinearProgressIndicator(
                  value: _cachedTotal == 0 ? null : _cachedDone / _cachedTotal,
                  borderRadius: BorderRadius.circular(8),
                ),
                const SizedBox(height: 6),
                Text(
                  '正在缓存${_cachingDate != null ? ' $_cachingDate' : ''}：$_cachedDone / $_cachedTotal ...',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 11.5, color: palette.inkMuted),
                ),
              ] else
                FilledButton.icon(
                  onPressed: _cacheAllDailyReadmes,
                  icon: const Icon(Icons.download_for_offline_rounded, size: 18),
                  label: const Text('离线缓存本期 README'),
                ),
            ],
          ),
        ),
      ],
    );
  }
}

class _DailyBriefingCard extends StatelessWidget {
  final int index;
  final RepoItem repo;
  final bool isRead;
  final String imageProxy;
  final VoidCallback onTap;

  const _DailyBriefingCard({
    required this.index,
    required this.repo,
    required this.isRead,
    required this.imageProxy,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final coverUrl = repo.hasCoverImage ? rewriteImageUrl(repo.images.first, imageProxy) : null;

    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SizedBox(
              height: 162,
              width: double.infinity,
              child: Stack(
                fit: StackFit.expand,
                children: [
                  if (coverUrl != null)
                    CachedNetworkImage(
                      imageUrl: coverUrl,
                      fit: BoxFit.cover,
                      memCacheWidth: 1080,
                      errorWidget: (_, _, _) => GeekPosterCard(repo: repo),
                    )
                  else
                    GeekPosterCard(repo: repo),
                  Positioned(
                    top: 10,
                    left: 10,
                    right: 10,
                    child: Row(
                      children: [
                        Expanded(
                          child: Align(
                            alignment: Alignment.centerLeft,
                            child: Container(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3.5),
                              decoration: BoxDecoration(
                                color: Colors.black.withValues(alpha: 0.65),
                                borderRadius: BorderRadius.circular(8),
                              ),
                              child: Text(
                                '#${index.toString().padLeft(2, '0')} · ${AppConfig.stackDisplayName(repo.category)}',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  fontSize: 11,
                                  fontWeight: FontWeight.w700,
                                  color: Colors.white,
                                ),
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(width: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3.5),
                          decoration: BoxDecoration(
                            color: Colors.black.withValues(alpha: 0.65),
                            borderRadius: BorderRadius.circular(99),
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              const Icon(Icons.star_rounded, size: 13, color: Color(0xFFFBBF24)),
                              const SizedBox(width: 3),
                              Text(
                                formatCompactNumber(repo.stars),
                                style: const TextStyle(
                                  fontSize: 11,
                                  fontWeight: FontWeight.w700,
                                  color: Colors.white,
                                ),
                              ),
                              if (repo.starsDelta24h > 0) ...[
                                const SizedBox(width: 5),
                                Text(
                                  '+${repo.starsDelta24h}',
                                  style: const TextStyle(
                                    fontSize: 10.5,
                                    fontWeight: FontWeight.w700,
                                    color: Color(0xFF4ADE80),
                                  ),
                                ),
                              ],
                            ],
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          repo.id,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 12,
                            fontFamily: 'monospace',
                            color: palette.inkMuted,
                          ),
                        ),
                      ),
                      if (isRead)
                        Container(
                          margin: const EdgeInsets.only(right: 6),
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          decoration: BoxDecoration(
                            color: palette.success.withValues(alpha: 0.14),
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: Text(
                            '✓ 已读',
                            style: TextStyle(
                              fontSize: 10.5,
                              fontWeight: FontWeight.w700,
                              color: palette.success,
                            ),
                          ),
                        ),
                      if (repo.reFeatured)
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          decoration: BoxDecoration(
                            color: palette.accentSoft,
                            borderRadius: BorderRadius.circular(6),
                          ),
                          child: Text(
                            '🔥 热度再起',
                            style: TextStyle(
                              fontSize: 10.5,
                              fontWeight: FontWeight.w700,
                              color: palette.accent,
                            ),
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 5),
                  Text(
                    repo.zhTitle,
                    style: TextStyle(
                      fontSize: 15.5,
                      fontWeight: FontWeight.w800,
                      color: palette.inkPrimary,
                      height: 1.35,
                    ),
                  ),
                  if (repo.painPoint.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(
                      '痛点：${repo.painPoint}',
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 12.8,
                        color: palette.inkSecondary,
                        height: 1.45,
                      ),
                    ),
                  ],
                  if (repo.highlights.isNotEmpty) ...[
                    const SizedBox(height: 10),
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: repo.highlights
                          .take(3)
                          .map(
                            (h) => Container(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                              decoration: BoxDecoration(
                                color: palette.chipBg,
                                borderRadius: BorderRadius.circular(8),
                              ),
                              child: Text(
                                '✦ $h',
                                style: TextStyle(
                                  fontSize: 11,
                                  fontWeight: FontWeight.w600,
                                  color: palette.inkSecondary,
                                ),
                              ),
                            ),
                          )
                          .toList(),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
