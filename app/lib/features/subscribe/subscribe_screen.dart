import 'dart:convert';

import 'package:drift/drift.dart' show Value;
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/config/app_config.dart';
import '../../core/providers/app_providers.dart';
import '../../core/theme/app_theme.dart';
import '../../data/api/ai_client.dart';
import '../../data/api/github_api.dart';
import '../../data/db/app_database.dart';
import '../../domain/models/repo_item.dart';

class SubscribeScreen extends ConsumerStatefulWidget {
  const SubscribeScreen({super.key});

  @override
  ConsumerState<SubscribeScreen> createState() => _SubscribeScreenState();
}

class _SubscribeScreenState extends ConsumerState<SubscribeScreen> {
  int _segment = 0; // 0: 技术栈发现, 1: Release 雷达

  // Track 1: Stack Discovery
  bool _loadingStacks = true;
  List<RepoItem> _stackFeed = [];
  String? _stackError;

  // Track 2: Release Radar
  bool _loadingRadar = false;
  bool _includePrerelease = false;
  bool _showMuted = false;
  List<ReleaseRadarItem> _releases = [];
  String? _radarError;
  final Set<String> _summarizingRepoIds = {};

  @override
  void initState() {
    super.initState();
    Future.microtask(() {
      _loadStackDiscovery();
      _loadCachedRadar();
    });
  }

  Future<void> _loadStackDiscovery({bool forceRefresh = false}) async {
    setState(() {
      _loadingStacks = true;
      _stackError = null;
    });

    try {
      final subscribed = ref.read(settingsProvider).subscribedStacks;
      final feedApi = ref.read(staticFeedApiProvider);
      final seen = <String>{};
      final merged = <RepoItem>[];

      for (final stackId in subscribed) {
        try {
          final items = await feedApi.fetchChannel(stackId, forceRefresh: forceRefresh);
          for (final r in items.take(10)) {
            if (seen.add(r.id.toLowerCase())) {
              merged.add(r);
            }
          }
        } catch (_) {}
      }

      // Also include custom channels when online
      final customChannels = await ref.read(appDatabaseProvider).listCustomChannels();
      if (merged.isEmpty && customChannels.isNotEmpty) {
        final gh = ref.read(githubApiProvider);
        for (final ch in customChannels.take(2)) {
          try {
            final found = await gh.searchRepositories(ch.buildGitHubQuery(), perPage: 10);
            for (final r in found) {
              if (seen.add(r.id.toLowerCase())) merged.add(r);
            }
          } catch (_) {}
        }
      }

      merged.sort((a, b) => (b.starsDelta24h * 20 + b.stars).compareTo(a.starsDelta24h * 20 + a.stars));
      if (!mounted) return;
      setState(() {
        _stackFeed = merged;
        _loadingStacks = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _stackError = '加载技术栈动态失败：$e';
        _loadingStacks = false;
      });
    }
  }

  Future<void> _loadCachedRadar() async {
    final rows = await ref.read(appDatabaseProvider).listWatchedReleases();
    if (!mounted) return;
    setState(() {
      _releases = rows
          .where((r) => r.latestTag != null && r.latestTag!.isNotEmpty)
          .map(
            (r) => ReleaseRadarItem(
              repoId: r.repoId,
              tagName: r.latestTag!,
              releaseName: r.latestName ?? r.latestTag!,
              body: r.latestBody ?? '',
              publishedAt: r.latestPublishedAt ?? '',
              htmlUrl: r.latestHtmlUrl ?? 'https://github.com/${r.repoId}/releases',
              isPinned: r.isPinned,
              isMuted: r.isMuted,
              isUnread: r.lastReadTag != r.latestTag,
              aiSummaryJson: r.aiSummaryJson,
            ),
          )
          .toList();
    });
  }

  /// Refreshes the hybrid smart pool (Pinned Core Repos + Latest 60 Starred Active Repos)
  /// using batched GitHub GraphQL alias queries (45 repos per single request).
  Future<void> _refreshReleaseRadar() async {
    setState(() {
      _loadingRadar = true;
      _radarError = null;
    });

    try {
      final db = ref.read(appDatabaseProvider);
      final gh = ref.read(githubApiProvider);
      final existingRows = await db.listWatchedReleases();
      final existingById = {for (final r in existingRows) r.repoId.toLowerCase(): r};

      final pinnedIds = existingRows.where((r) => r.isPinned && !r.isMuted).map((r) => r.repoId).toList();
      final mutedLower = existingRows.where((r) => r.isMuted).map((r) => r.repoId.toLowerCase()).toSet();

      // Hybrid smart pool: pinned core repos + recent 60 starred repos (or curated samples for guest)
      final starredIds = (await db.getStarredIds()).take(60).toList();
      final targetIds = <String>{
        ...pinnedIds,
        ...starredIds.where((id) => !mutedLower.contains(id.toLowerCase())),
      }.toList();

      if (targetIds.isEmpty) {
        // Seed radar preview with popular open-source tools for guest users
        targetIds.addAll(const [
          'flutter/flutter',
          'astral-sh/uv',
          'ollama/ollama',
          'tauri-apps/tauri',
          'zed-industries/zed',
        ]);
      }

      final fetched = await gh.fetchBatchReleases(
        targetIds.take(75).toList(),
        includePrerelease: _includePrerelease,
        batchSize: 45,
      );

      for (final rel in fetched) {
        final prev = existingById[rel.repoId.toLowerCase()];
        final tagChanged = prev?.latestTag != rel.tagName;
        await db.upsertWatchedRelease(
          WatchedReleasesCompanion(
            repoId: Value(rel.repoId),
            isPinned: Value(prev?.isPinned ?? false),
            isMuted: Value(prev?.isMuted ?? false),
            lastReadTag: Value(prev?.lastReadTag),
            latestTag: Value(rel.tagName),
            latestName: Value(rel.releaseName),
            latestBody: Value(rel.body),
            latestHtmlUrl: Value(rel.htmlUrl),
            latestPublishedAt: Value(rel.publishedAt),
            aiSummaryJson: Value(tagChanged ? null : prev?.aiSummaryJson),
            checkedAt: Value(DateTime.now()),
          ),
        );
      }

      await _loadCachedRadar();
      if (!mounted) return;
      setState(() => _loadingRadar = false);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _radarError = '刷新 Release 雷达失败：${GitHubApi.formatError(e)}';
        _loadingRadar = false;
      });
    }
  }

  Future<void> _summarizeReleaseWithAi(ReleaseRadarItem item) async {
    setState(() => _summarizingRepoIds.add(item.repoId));
    try {
      final ai = ref.read(aiClientProvider);
      final highlights = await ai.summarizeRelease(
        repoId: item.repoId,
        tagName: item.tagName,
        changelog: item.body.isNotEmpty ? item.body : item.releaseName,
      );
      final jsonStr = jsonEncode(highlights.toJson());
      await ref.read(appDatabaseProvider).saveReleaseAiSummary(item.repoId, jsonStr);
      await _loadCachedRadar();
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('AI 提炼失败：$e')),
        );
      }
    } finally {
      if (mounted) {
        setState(() => _summarizingRepoIds.remove(item.repoId));
      }
    }
  }

  Future<void> _openCreateCustomChannelSheet({CustomChannelRule? editing}) async {
    final nameCtrl = TextEditingController(text: editing?.name ?? '');
    final queryCtrl = TextEditingController(text: editing?.query ?? '');
    final langCtrl = TextEditingController(text: editing?.lang ?? '');
    final minStarsCtrl = TextEditingController(text: '${editing?.minStars ?? 50}');
    final daysCtrl = TextEditingController(text: '${editing?.days ?? 30}');
    final aiPromptCtrl = TextEditingController();
    var generatingAi = false;

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) {
        return StatefulBuilder(
          builder: (ctx, setModalState) {
            final palette = ctx.palette;
            return Padding(
              padding: EdgeInsets.fromLTRB(
                18,
                6,
                18,
                MediaQuery.of(ctx).viewInsets.bottom + 20,
              ),
              child: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      editing == null ? '新建自定义技术栈频道' : '编辑自定义频道',
                      style: TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w800,
                        color: palette.inkPrimary,
                      ),
                    ),
                    const SizedBox(height: 12),
                    // Scenario 4: AI Generate Custom Channel Rule (JSON-only -> local validation -> zero future AI cost)
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: palette.accentSoft,
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Row(
                            children: [
                              Icon(Icons.auto_awesome_rounded, size: 16, color: palette.accent),
                              const SizedBox(width: 6),
                              Text(
                                'AI 一句话生成频道规则（永久本地生效，后续零 Token）',
                                style: TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w700,
                                  color: palette.accent,
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 8),
                          Row(
                            children: [
                              Expanded(
                                child: TextField(
                                  controller: aiPromptCtrl,
                                  decoration: const InputDecoration(
                                    hintText: '例：最近活跃的 Rust 终端效率与 TUI 工具',
                                    isDense: true,
                                  ),
                                ),
                              ),
                              const SizedBox(width: 8),
                              FilledButton(
                                onPressed: generatingAi
                                    ? null
                                    : () async {
                                        if (aiPromptCtrl.text.trim().isEmpty) return;
                                        setModalState(() => generatingAi = true);
                                        try {
                                          final rule = await ref
                                              .read(aiClientProvider)
                                              .generateCustomChannelRule(aiPromptCtrl.text.trim());
                                          nameCtrl.text = rule.name;
                                          queryCtrl.text = rule.query;
                                          langCtrl.text = rule.lang;
                                          minStarsCtrl.text = '${rule.minStars}';
                                          daysCtrl.text = '${rule.days}';
                                        } catch (e) {
                                          if (ctx.mounted) {
                                            ScaffoldMessenger.of(ctx).showSnackBar(
                                              SnackBar(content: Text('AI 生成失败：$e')),
                                            );
                                          }
                                        } finally {
                                          setModalState(() => generatingAi = false);
                                        }
                                      },
                                child: generatingAi
                                    ? const SizedBox(
                                        width: 14,
                                        height: 14,
                                        child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white),
                                      )
                                    : const Text('生成'),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 12),
                    TextField(
                      controller: nameCtrl,
                      decoration: const InputDecoration(labelText: '频道名称（如：Rust TUI）'),
                    ),
                    const SizedBox(height: 10),
                    TextField(
                      controller: queryCtrl,
                      decoration: const InputDecoration(labelText: 'GitHub 检索词（如：topic:tui OR terminal）'),
                    ),
                    const SizedBox(height: 10),
                    Row(
                      children: [
                        Expanded(
                          child: TextField(
                            controller: langCtrl,
                            decoration: const InputDecoration(labelText: '语言（可选）'),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: TextField(
                            controller: minStarsCtrl,
                            keyboardType: TextInputType.number,
                            decoration: const InputDecoration(labelText: '最低 Stars'),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: TextField(
                            controller: daysCtrl,
                            keyboardType: TextInputType.number,
                            decoration: const InputDecoration(labelText: '近 N 天活跃'),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 14),
                    FilledButton.icon(
                      onPressed: () async {
                        final name = nameCtrl.text.trim();
                        final query = queryCtrl.text.trim();
                        if (name.isEmpty || query.isEmpty) return;
                        final rule = CustomChannelRule(
                          id: editing?.id,
                          name: name,
                          query: query,
                          lang: langCtrl.text.trim(),
                          minStars: int.tryParse(minStarsCtrl.text.trim()) ?? 50,
                          days: int.tryParse(daysCtrl.text.trim()) ?? 30,
                        );
                        await ref.read(appDatabaseProvider).saveCustomChannel(rule);
                        ref.invalidate(customChannelsProvider);
                        if (ctx.mounted) Navigator.pop(ctx);
                      },
                      icon: const Icon(Icons.check_rounded),
                      label: const Text('保存频道规则'),
                    ),
                  ],
                ),
              ),
            );
          },
        );
      },
    );
  }

  Future<void> _openPinRepoDialog() async {
    final ctrl = TextEditingController();
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('置顶核心雷达仓库'),
        content: TextField(
          controller: ctrl,
          decoration: const InputDecoration(
            hintText: '输入 owner/repo（如 flutter/flutter）',
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('取消')),
          FilledButton(
            onPressed: () async {
              final repoId = ctrl.text.trim();
              if (!repoId.contains('/')) return;
              await ref.read(appDatabaseProvider).setReleasePinned(repoId, true);
              if (ctx.mounted) Navigator.pop(ctx);
              await _refreshReleaseRadar();
            },
            child: const Text('置顶并追踪'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;

    return Scaffold(
      appBar: AppBar(
        title: const Text('订阅与追踪'),
        actions: [
          if (_segment == 0)
            IconButton(
              tooltip: '新建自定义频道',
              onPressed: () => _openCreateCustomChannelSheet(),
              icon: const Icon(Icons.add_circle_outline_rounded),
            )
          else ...[
            IconButton(
              tooltip: '置顶核心雷达仓',
              onPressed: _openPinRepoDialog,
              icon: const Icon(Icons.push_pin_outlined),
            ),
            IconButton(
              tooltip: '批量刷新 Release 雷达',
              onPressed: _loadingRadar ? null : _refreshReleaseRadar,
              icon: _loadingRadar
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Icon(Icons.radar_rounded),
            ),
          ],
        ],
      ),
      body: Column(
        children: [
          // Top Segmented Switch: 【技术栈发现】 / 【Release 雷达】
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 6, 14, 10),
            child: SegmentedButton<int>(
              segments: const [
                ButtonSegment(
                  value: 0,
                  icon: Icon(Icons.layers_rounded, size: 17),
                  label: Text('技术栈发现'),
                ),
                ButtonSegment(
                  value: 1,
                  icon: Icon(Icons.radar_rounded, size: 17),
                  label: Text('Release 雷达'),
                ),
              ],
              selected: {_segment},
              onSelectionChanged: (sel) {
                HapticFeedback.selectionClick();
                setState(() => _segment = sel.first);
                if (_segment == 1 && _releases.isEmpty && !_loadingRadar) {
                  _refreshReleaseRadar();
                }
              },
            ),
          ),
          Expanded(
            child: _segment == 0
                ? _buildStackDiscoveryTab(palette)
                : _buildReleaseRadarTab(palette),
          ),
        ],
      ),
    );
  }

  Widget _buildStackDiscoveryTab(GitWanPalette palette) {
    final subscribed = ref.watch(settingsProvider.select((s) => s.subscribedStacks));
    final customChannels = ref.watch(customChannelsProvider).valueOrNull ?? const [];

    return RefreshIndicator(
      onRefresh: () => _loadStackDiscovery(forceRefresh: true),
      child: ListView(
        padding: const EdgeInsets.fromLTRB(14, 0, 14, 28),
        children: [
          // 8 Built-in stack toggles
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Text(
                        '已订阅技术栈（${subscribed.length}/8）',
                        style: TextStyle(
                          fontSize: 13.5,
                          fontWeight: FontWeight.w700,
                          color: palette.inkPrimary,
                        ),
                      ),
                      const Spacer(),
                      TextButton.icon(
                        onPressed: () => _openCreateCustomChannelSheet(),
                        icon: const Icon(Icons.auto_awesome_rounded, size: 15),
                        label: const Text('新建/AI频道', style: TextStyle(fontSize: 12)),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: AppConfig.builtInStacks.map((stack) {
                      final active = subscribed.contains(stack.id);
                      return FilterChip(
                        label: Text(stack.name),
                        selected: active,
                        onSelected: (val) async {
                          final next = List<String>.from(subscribed);
                          if (val && !next.contains(stack.id)) {
                            next.add(stack.id);
                          } else if (!val && next.length > 1) {
                            next.remove(stack.id);
                          }
                          await ref
                              .read(settingsProvider.notifier)
                              .update((s) => s.copyWith(subscribedStacks: next));
                          _loadStackDiscovery();
                        },
                      );
                    }).toList(),
                  ),
                  if (customChannels.isNotEmpty) ...[
                    const SizedBox(height: 12),
                    Divider(color: palette.cardBorder),
                    const SizedBox(height: 8),
                    Text(
                      '我的自定义频道',
                      style: TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w700,
                        color: palette.inkMuted,
                      ),
                    ),
                    const SizedBox(height: 6),
                    ...customChannels.map(
                      (c) => ListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        leading: Icon(Icons.tune_rounded, size: 18, color: palette.accent),
                        title: Text(c.name, style: const TextStyle(fontWeight: FontWeight.w600)),
                        subtitle: Text(
                          c.buildGitHubQuery(),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 11, fontFamily: 'monospace', color: palette.inkMuted),
                        ),
                        trailing: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            IconButton(
                              icon: const Icon(Icons.edit_outlined, size: 17),
                              onPressed: () => _openCreateCustomChannelSheet(editing: c),
                            ),
                            IconButton(
                              icon: Icon(Icons.delete_outline_rounded, size: 17, color: palette.danger),
                              onPressed: () async {
                                if (c.id != null) {
                                  await ref.read(appDatabaseProvider).deleteCustomChannel(c.id!);
                                  ref.invalidate(customChannelsProvider);
                                }
                              },
                            ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),

          if (_loadingStacks && _stackFeed.isEmpty)
            const Padding(
              padding: EdgeInsets.all(36),
              child: Center(child: CircularProgressIndicator()),
            )
          else if (_stackError != null && _stackFeed.isEmpty)
            Padding(
              padding: const EdgeInsets.all(24),
              child: Text(_stackError!, textAlign: TextAlign.center),
            )
          else
            ..._stackFeed.map(
              (repo) => Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Card(
                  child: ListTile(
                    contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                    title: Text(
                      repo.displayTitle,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w700,
                        color: palette.inkPrimary,
                      ),
                    ),
                    subtitle: Padding(
                      padding: const EdgeInsets.only(top: 5),
                      child: Row(
                        children: [
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                            decoration: BoxDecoration(
                              color: palette.accentSoft,
                              borderRadius: BorderRadius.circular(6),
                            ),
                            child: Text(
                              AppConfig.stackDisplayName(repo.category),
                              style: TextStyle(fontSize: 10.5, color: palette.accent, fontWeight: FontWeight.w600),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              repo.id,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 11.5, fontFamily: 'monospace', color: palette.inkMuted),
                            ),
                          ),
                          const Icon(Icons.star_rounded, size: 13, color: Color(0xFFF59E0B)),
                          const SizedBox(width: 2),
                          Text(
                            formatCompactNumber(repo.stars),
                            style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: palette.inkSecondary),
                          ),
                        ],
                      ),
                    ),
                    onTap: () {
                      ref.read(appDatabaseProvider).upsertRepos([repo]);
                      context.push('/repo', extra: repo);
                    },
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _buildReleaseRadarTab(GitWanPalette palette) {
    final visible = _releases.where((r) => _showMuted || !r.isMuted).toList();
    final unreadCount = visible.where((r) => r.isUnread).length;

    return RefreshIndicator(
      onRefresh: _refreshReleaseRadar,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(14, 0, 14, 28),
        children: [
          // Filter & batch management bar
          Card(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      'GraphQL 批量雷达 · 未读 $unreadCount',
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w700,
                        color: palette.inkPrimary,
                      ),
                    ),
                  ),
                  FilterChip(
                    label: const Text('含预发布', style: TextStyle(fontSize: 11)),
                    visualDensity: VisualDensity.compact,
                    selected: _includePrerelease,
                    onSelected: (v) {
                      setState(() => _includePrerelease = v);
                      _refreshReleaseRadar();
                    },
                  ),
                  const SizedBox(width: 6),
                  FilterChip(
                    label: const Text('含已静默', style: TextStyle(fontSize: 11)),
                    visualDensity: VisualDensity.compact,
                    selected: _showMuted,
                    onSelected: (v) => setState(() => _showMuted = v),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 10),
          if (_radarError != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Text(_radarError!, style: TextStyle(color: palette.danger, fontSize: 12.5)),
            ),
          if (_loadingRadar && visible.isEmpty)
            const Padding(
              padding: EdgeInsets.all(40),
              child: Center(child: CircularProgressIndicator()),
            )
          else if (visible.isEmpty)
            Padding(
              padding: const EdgeInsets.all(32),
              child: Column(
                children: [
                  Icon(Icons.radar_rounded, size: 42, color: palette.inkMuted),
                  const SizedBox(height: 8),
                  Text(
                    '暂无 Release 更新，点击右上角雷达图标批量扫描置顶仓与最近 Star 前 60 仓',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: palette.inkMuted, fontSize: 12.5),
                  ),
                ],
              ),
            )
          else
            ...visible.map((rel) {
              final isSummarizing = _summarizingRepoIds.contains(rel.repoId);
              ReleaseAiHighlights? parsedAi;
              if (rel.aiSummaryJson != null && rel.aiSummaryJson!.isNotEmpty) {
                try {
                  parsedAi = ReleaseAiHighlights.fromJson(
                    jsonDecode(rel.aiSummaryJson!) as Map<String, dynamic>,
                  );
                } catch (_) {}
              }

              return Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            if (rel.isUnread)
                              Container(
                                width: 8,
                                height: 8,
                                margin: const EdgeInsets.only(right: 6),
                                decoration: BoxDecoration(
                                  color: palette.accent,
                                  shape: BoxShape.circle,
                                ),
                              ),
                            if (rel.isPinned)
                              Padding(
                                padding: const EdgeInsets.only(right: 4),
                                child: Icon(Icons.push_pin_rounded, size: 14, color: palette.warning),
                              ),
                            Expanded(
                              child: Text(
                                rel.repoId,
                                style: TextStyle(
                                  fontSize: 13.5,
                                  fontWeight: FontWeight.w800,
                                  color: palette.inkPrimary,
                                ),
                              ),
                            ),
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                              decoration: BoxDecoration(
                                color: palette.accentSoft,
                                borderRadius: BorderRadius.circular(8),
                              ),
                              child: Text(
                                rel.tagName,
                                style: TextStyle(
                                  fontSize: 11.5,
                                  fontFamily: 'monospace',
                                  fontWeight: FontWeight.w700,
                                  color: palette.accent,
                                ),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 6),
                        Text(
                          rel.releaseName,
                          style: TextStyle(
                            fontSize: 13,
                            fontWeight: FontWeight.w600,
                            color: palette.inkSecondary,
                          ),
                        ),
                        if (rel.publishedAt.length >= 10)
                          Text(
                            '发布于 ${rel.publishedAt.substring(0, 10)}${rel.isMuted ? ' · 已静默' : ''}',
                            style: TextStyle(fontSize: 11, color: palette.inkMuted),
                          ),
                        if (parsedAi != null) ...[
                          const SizedBox(height: 10),
                          Container(
                            padding: const EdgeInsets.all(10),
                            decoration: BoxDecoration(
                              color: palette.chipBg,
                              borderRadius: BorderRadius.circular(10),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  '✦ 新增特性',
                                  style: TextStyle(
                                    fontSize: 11.5,
                                    fontWeight: FontWeight.w700,
                                    color: palette.accent,
                                  ),
                                ),
                                ...parsedAi.newFeatures.map(
                                  (f) => Text('• $f', style: TextStyle(fontSize: 12, color: palette.inkPrimary)),
                                ),
                                if (parsedAi.breakingChanges.isNotEmpty) ...[
                                  const SizedBox(height: 6),
                                  Text(
                                    '⚠ 破坏性变更',
                                    style: TextStyle(
                                      fontSize: 11.5,
                                      fontWeight: FontWeight.w700,
                                      color: palette.danger,
                                    ),
                                  ),
                                  ...parsedAi.breakingChanges.map(
                                    (b) => Text('• $b', style: TextStyle(fontSize: 12, color: palette.inkPrimary)),
                                  ),
                                ],
                                const SizedBox(height: 6),
                                Text(
                                  '升级建议：${parsedAi.upgradeAdvice}',
                                  style: TextStyle(
                                    fontSize: 12,
                                    fontWeight: FontWeight.w600,
                                    color: palette.success,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ] else if (rel.body.isNotEmpty) ...[
                          const SizedBox(height: 8),
                          Text(
                            rel.body,
                            maxLines: 4,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 12, color: palette.inkSecondary, height: 1.45),
                          ),
                        ],
                        const SizedBox(height: 10),
                        Wrap(
                          spacing: 6,
                          runSpacing: 6,
                          children: [
                            FilledButton.tonalIcon(
                              style: FilledButton.styleFrom(
                                visualDensity: VisualDensity.compact,
                                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                              ),
                              onPressed: isSummarizing ? null : () => _summarizeReleaseWithAi(rel),
                              icon: isSummarizing
                                  ? const SizedBox(
                                      width: 12,
                                      height: 12,
                                      child: CircularProgressIndicator(strokeWidth: 2),
                                    )
                                  : const Icon(Icons.auto_awesome_rounded, size: 14),
                              label: Text(parsedAi != null ? '重新提炼' : 'AI 提炼升级亮点', style: const TextStyle(fontSize: 11.5)),
                            ),
                            OutlinedButton.icon(
                              style: OutlinedButton.styleFrom(
                                visualDensity: VisualDensity.compact,
                                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                              ),
                              onPressed: () async {
                                await ref.read(appDatabaseProvider).markReleaseRead(rel.repoId, rel.tagName);
                                await _loadCachedRadar();
                                final uri = Uri.tryParse(rel.htmlUrl);
                                if (uri != null) {
                                  await launchUrl(uri, mode: LaunchMode.externalApplication);
                                }
                              },
                              icon: const Icon(Icons.open_in_new_rounded, size: 14),
                              label: const Text('查看原版', style: TextStyle(fontSize: 11.5)),
                            ),
                            IconButton(
                              tooltip: rel.isPinned ? '取消置顶' : '置顶核心仓',
                              icon: Icon(
                                rel.isPinned ? Icons.push_pin_rounded : Icons.push_pin_outlined,
                                size: 18,
                                color: rel.isPinned ? palette.warning : palette.inkMuted,
                              ),
                              onPressed: () async {
                                await ref.read(appDatabaseProvider).setReleasePinned(rel.repoId, !rel.isPinned);
                                await _loadCachedRadar();
                              },
                            ),
                            IconButton(
                              tooltip: rel.isMuted ? '取消静默' : '静默此仓库',
                              icon: Icon(
                                rel.isMuted ? Icons.notifications_off_rounded : Icons.notifications_active_outlined,
                                size: 18,
                                color: rel.isMuted ? palette.danger : palette.inkMuted,
                              ),
                              onPressed: () async {
                                await ref.read(appDatabaseProvider).setReleaseMuted(rel.repoId, !rel.isMuted);
                                await _loadCachedRadar();
                              },
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ),
              );
            }),
        ],
      ),
    );
  }
}
