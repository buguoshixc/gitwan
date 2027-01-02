import 'dart:convert';

import 'package:drift/drift.dart' show Value;
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:markdown/markdown.dart' as md;
import 'package:share_plus/share_plus.dart';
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
  int _stackSeq = 0;
  List<RepoItem> _stackFeed = [];
  String? _stackError;

  // Track 2: Release Radar
  bool _loadingRadar = false;
  int _radarSeq = 0;
  bool _cachedRadarLoaded = false;
  bool _includePrerelease = false;
  bool _showMuted = false;
  bool _onlyUnread = false;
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
    final seq = ++_stackSeq;
    setState(() {
      _loadingStacks = true;
      _stackError = null;
    });

    try {
      final subscribed = ref.read(settingsProvider).subscribedStacks;
      final feedApi = ref.read(staticFeedApiProvider);
      final seen = <String>{};
      final merged = <RepoItem>[];

      final results = await Future.wait(
        subscribed.map(
          (stackId) => feedApi
              .fetchChannel(stackId, forceRefresh: forceRefresh)
              .catchError((_) => const <RepoItem>[]),
        ),
      );
      for (final items in results) {
        for (final r in items.take(10)) {
          if (seen.add(r.id.toLowerCase())) {
            merged.add(r);
          }
        }
      }

      // Also include custom channels when online and built-in feed is empty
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
      if (!mounted || seq != _stackSeq) return;
      setState(() {
        _stackFeed = merged;
        _loadingStacks = false;
      });
    } catch (e) {
      if (!mounted || seq != _stackSeq) return;
      setState(() {
        _stackError = '加载技术栈动态失败：${GitHubApi.formatError(e)}';
        _loadingStacks = false;
      });
    }
  }

  Future<void> _loadCachedRadar() async {
    final rows = await ref.read(appDatabaseProvider).listWatchedReleases();
    if (!mounted) return;
    final items = rows
        .where((r) => r.isPinned || (r.latestTag != null && r.latestTag!.isNotEmpty))
        .map((r) {
          final hasTag = r.latestTag != null && r.latestTag!.isNotEmpty;
          return ReleaseRadarItem(
            repoId: r.repoId,
            tagName: hasTag ? r.latestTag! : '',
            releaseName: hasTag ? (r.latestName ?? r.latestTag!) : '',
            body: r.latestBody ?? '',
            publishedAt: r.latestPublishedAt ?? '',
            htmlUrl: r.latestHtmlUrl ?? 'https://github.com/${r.repoId}/releases',
            isPinned: r.isPinned,
            isMuted: r.isMuted,
            isUnread: hasTag ? r.lastReadTag != r.latestTag : r.isPinned,
            aiSummaryJson: r.aiSummaryJson,
          );
        })
        .toList()
      ..sort((a, b) {
        if (a.isPinned != b.isPinned) return a.isPinned ? -1 : 1;
        return b.publishedAt.compareTo(a.publishedAt);
      });
    setState(() {
      _cachedRadarLoaded = true;
      _releases = items;
    });
  }

  /// Refreshes the hybrid smart pool (Pinned Core Repos + Latest 60 Starred Active Repos)
  /// using batched GitHub GraphQL alias queries (45 repos per single request).
  Future<void> _refreshReleaseRadar() async {
    final seq = ++_radarSeq;
    setState(() {
      _loadingRadar = true;
      _radarError = null;
    });

    try {
      final db = ref.read(appDatabaseProvider);
      final gh = ref.read(githubApiProvider);
      final isLoggedIn = ref.read(authProvider).isLoggedIn;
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

      final queriedIds = (isLoggedIn ? targetIds.take(75) : targetIds.take(8)).toList();
      final fetched = await gh.fetchBatchReleases(
        queriedIds,
        includePrerelease: _includePrerelease,
        batchSize: 45,
      );
      if (!mounted || seq != _radarSeq) return;

      final fetchedLower = <String>{};
      for (final rel in fetched) {
        fetchedLower.add(rel.repoId.toLowerCase());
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

      // Only clear stale prereleases when authenticated GraphQL explicitly confirmed no stable release
      if (!_includePrerelease && isLoggedIn) {
        for (final id in queriedIds) {
          final lower = id.toLowerCase();
          final prev = existingById[lower];
          if (prev != null && !fetchedLower.contains(lower) && (prev.latestTag?.isNotEmpty ?? false)) {
            await db.upsertWatchedRelease(
              WatchedReleasesCompanion(
                repoId: Value(prev.repoId),
                isPinned: Value(prev.isPinned),
                isMuted: Value(prev.isMuted),
                lastReadTag: Value(prev.lastReadTag),
                latestTag: const Value(null),
                latestName: const Value(null),
                latestBody: const Value(null),
                latestHtmlUrl: const Value(null),
                latestPublishedAt: const Value(null),
                aiSummaryJson: const Value(null),
                checkedAt: Value(DateTime.now()),
              ),
            );
          }
        }
      }

      await _loadCachedRadar();
      if (!mounted || seq != _radarSeq) return;
      setState(() => _loadingRadar = false);
    } catch (e) {
      if (!mounted || seq != _radarSeq) return;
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
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _CustomChannelEditorSheet(editing: editing),
    );
    if (saved == true && mounted) {
      ref.invalidate(customChannelsProvider);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(editing == null ? '自定义频道已创建，可在发现页或下方点击浏览' : '自定义频道已更新')),
      );
    }
  }

  Future<void> _openCustomChannelPreview(CustomChannelRule rule) async {
    final future = ref.read(githubApiProvider).searchRepositories(rule.buildGitHubQuery(), perPage: 20);
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.72,
        maxChildSize: 0.92,
        builder: (_, scrollCtrl) => FutureBuilder<List<RepoItem>>(
          future: future,
          builder: (ctx, snap) {
            final palette = ctx.palette;
            final repos = rule.rankRepos(snap.data ?? const <RepoItem>[]);
            return Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(18, 4, 18, 8),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        '✦ ${rule.name}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(fontSize: 15.5, fontWeight: FontWeight.w800),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        rule.buildGitHubQuery(),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 11, fontFamily: 'monospace', color: palette.inkMuted),
                      ),
                    ],
                  ),
                ),
                Expanded(
                  child: snap.connectionState == ConnectionState.waiting
                      ? const Center(child: CircularProgressIndicator())
                      : snap.hasError
                          ? Center(
                              child: Padding(
                                padding: const EdgeInsets.all(24),
                                child: Text(
                                  '检索失败：${GitHubApi.formatError(snap.error!)}',
                                  textAlign: TextAlign.center,
                                  style: TextStyle(color: palette.danger, fontSize: 12.5),
                                ),
                              ),
                            )
                          : repos.isEmpty
                              ? Center(
                                  child: Text(
                                    '当前规则暂未匹配到仓库，可点击编辑调整条件',
                                    style: TextStyle(color: palette.inkMuted),
                                  ),
                                )
                              : ListView.builder(
                                  controller: scrollCtrl,
                                  itemCount: repos.length,
                                  itemBuilder: (_, idx) {
                                    final r = repos[idx];
                                    return ListTile(
                                      title: Text(r.displayTitle, maxLines: 1, overflow: TextOverflow.ellipsis),
                                      subtitle: Text('${r.id} · ★ ${formatCompactNumber(r.stars)}'),
                                      trailing: const Icon(Icons.chevron_right_rounded),
                                      onTap: () {
                                        ref.read(appDatabaseProvider).upsertRepos([r]);
                                        Navigator.pop(ctx);
                                        context.push('/repo', extra: r);
                                      },
                                    );
                                  },
                                ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }

  Future<void> _openPinRepoDialog() async {
    final pinnedRepoId = await showDialog<String>(
      context: context,
      builder: (_) => const _PinRepoDialog(),
    );
    if (pinnedRepoId == null || !mounted) return;
    await ref.read(appDatabaseProvider).setReleasePinned(pinnedRepoId, true);
    await _refreshReleaseRadar();
    if (!mounted) return;
    final hasRelease = _releases.any(
      (r) => r.repoId.toLowerCase() == pinnedRepoId.toLowerCase() && r.tagName.trim().isNotEmpty,
    );
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          hasRelease
              ? '已置顶并同步 $pinnedRepoId 最新 Release'
              : '已置顶 $pinnedRepoId（该仓库暂未发布符合条件的 Release）',
        ),
      ),
    );
  }

  Future<void> _openReleaseRepo(ReleaseRadarItem rel) async {
    final repoId = rel.repoId.trim();
    if (!GitHubApi.isValidRepoId(repoId)) return;
    final cached = await ref.read(appDatabaseProvider).getCachedRepo(repoId);
    if (!mounted) return;
    if (cached != null) {
      context.push('/repo', extra: cached);
    } else {
      final parts = repoId.split('/');
      context.push('/repo/${parts[0]}/${parts[1]}');
    }
  }

  Future<void> _exportOpml() async {
    final db = ref.read(appDatabaseProvider);
    final watched = await db.listWatchedReleases();
    final pinned = watched.where((w) => w.isPinned).map((w) => w.repoId);
    final starred = await db.getStarredIds();
    final ids = <String>[];
    final seen = <String>{};
    for (final raw in [...pinned, ...starred]) {
      final id = raw.trim();
      if (id.isEmpty || !GitHubApi.isValidRepoId(id)) continue;
      if (seen.add(id.toLowerCase())) ids.add(id);
    }
    if (ids.isEmpty) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('暂无可导出的置顶或 Star 仓库')),
        );
      }
      return;
    }
    final opml = buildReleaseRadarOpml(ids);
    try {
      final result = await Share.shareXFiles(
        [
          XFile.fromData(
            Uint8List.fromList(utf8.encode(opml)),
            name: 'gitwan_releases.opml',
            mimeType: 'text/x-opml',
          ),
        ],
        subject: 'GitWan Release Radar OPML 订阅源',
      );
      if (result.status == ShareResultStatus.unavailable) {
        throw StateError('Share unavailable on this platform');
      }
    } catch (_) {
      await Clipboard.setData(ClipboardData(text: opml));
      try {
        await Share.share(opml, subject: 'GitWan Release Radar OPML 订阅源');
      } catch (_) {}
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('系统分享不可用，已复制 OPML 到剪贴板')),
        );
      }
    }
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
            IconButton(
              tooltip: '导出 OPML 订阅源',
              onPressed: _exportOpml,
              icon: const Icon(Icons.rss_feed_rounded),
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
              onSelectionChanged: (sel) async {
                HapticFeedback.selectionClick();
                setState(() => _segment = sel.first);
                if (_segment == 1) {
                  if (!_cachedRadarLoaded) {
                    await _loadCachedRadar();
                  }
                  if (mounted && _releases.isEmpty && !_loadingRadar) {
                    _refreshReleaseRadar();
                  }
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
                      Expanded(
                        child: Text(
                          '已订阅技术栈（${subscribed.length}/${AppConfig.builtInStacks.length}）',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 13.5,
                            fontWeight: FontWeight.w700,
                            color: palette.inkPrimary,
                          ),
                        ),
                      ),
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
                          } else if (!val && next.length <= 1) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(content: Text('至少保留 1 个已订阅技术栈')),
                            );
                            return;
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
                        onTap: () => _openCustomChannelPreview(c),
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
              child: Column(
                children: [
                  Text(_stackError!, textAlign: TextAlign.center, style: TextStyle(color: palette.inkSecondary)),
                  const SizedBox(height: 12),
                  FilledButton.icon(
                    onPressed: () => _loadStackDiscovery(forceRefresh: true),
                    icon: const Icon(Icons.refresh_rounded, size: 17),
                    label: const Text('重试加载'),
                  ),
                ],
              ),
            )
          else if (_stackFeed.isEmpty)
            Padding(
              padding: const EdgeInsets.all(28),
              child: Column(
                children: [
                  Icon(Icons.layers_clear_outlined, size: 42, color: palette.inkMuted),
                  const SizedBox(height: 8),
                  Text(
                    '暂无技术栈项目动态（可能处于离线或数据源暂不可达）',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: palette.inkMuted, fontSize: 12.5),
                  ),
                  const SizedBox(height: 12),
                  FilledButton.icon(
                    onPressed: () => _loadStackDiscovery(forceRefresh: true),
                    icon: const Icon(Icons.refresh_rounded, size: 17),
                    label: const Text('刷新重试'),
                  ),
                ],
              ),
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
    final nonMuted = _releases.where((r) => _showMuted || !r.isMuted).toList();
    final unreadCount = nonMuted.where((r) => r.isUnread).length;
    final visible = _onlyUnread ? nonMuted.where((r) => r.isUnread).toList() : nonMuted;

    return RefreshIndicator(
      onRefresh: _refreshReleaseRadar,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(14, 0, 14, 28),
        children: [
          // Filter & batch management bar
          Card(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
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
                      if (unreadCount > 0)
                        TextButton.icon(
                          style: TextButton.styleFrom(
                            visualDensity: VisualDensity.compact,
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                          ),
                          onPressed: () async {
                            await ref.read(appDatabaseProvider).markAllReleasesRead();
                            await _loadCachedRadar();
                            if (mounted) {
                              ScaffoldMessenger.of(context).showSnackBar(
                                const SnackBar(content: Text('已将全部 Release 动态标为已读')),
                              );
                            }
                          },
                          icon: const Icon(Icons.done_all_rounded, size: 15),
                          label: const Text('全部已读', style: TextStyle(fontSize: 11.5)),
                        ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Wrap(
                    spacing: 6,
                    runSpacing: 4,
                    children: [
                      FilterChip(
                        label: const Text('仅看未读', style: TextStyle(fontSize: 11)),
                        visualDensity: VisualDensity.compact,
                        selected: _onlyUnread,
                        onSelected: (v) => setState(() => _onlyUnread = v),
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
                      FilterChip(
                        label: const Text('含已静默', style: TextStyle(fontSize: 11)),
                        visualDensity: VisualDensity.compact,
                        selected: _showMuted,
                        onSelected: (v) => setState(() => _showMuted = v),
                      ),
                    ],
                  ),
                  const SizedBox(height: 4),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: TextButton.icon(
                      style: TextButton.styleFrom(
                        visualDensity: VisualDensity.compact,
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                      ),
                      onPressed: _exportOpml,
                      icon: const Icon(Icons.rss_feed_rounded, size: 15),
                      label: const Text('导出 OPML 订阅源', style: TextStyle(fontSize: 11.5)),
                    ),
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
              final isZeroRelease = rel.tagName.trim().isEmpty;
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
                              child: InkWell(
                                borderRadius: BorderRadius.circular(6),
                                onTap: () => _openReleaseRepo(rel),
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(vertical: 2),
                                  child: Text(
                                    rel.repoId,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 13.5,
                                      fontWeight: FontWeight.w800,
                                      color: palette.accent,
                                    ),
                                  ),
                                ),
                              ),
                            ),
                            const SizedBox(width: 6),
                            if (isZeroRelease)
                              Flexible(
                                child: Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                  decoration: BoxDecoration(
                                    color: palette.chipBg,
                                    borderRadius: BorderRadius.circular(8),
                                  ),
                                  child: Text(
                                    '已置顶监控 · 暂无正式 Release',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 10.5,
                                      fontWeight: FontWeight.w700,
                                      color: palette.inkSecondary,
                                    ),
                                  ),
                                ),
                              )
                            else
                              ConstrainedBox(
                                constraints: const BoxConstraints(maxWidth: 130),
                                child: Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                                  decoration: BoxDecoration(
                                    color: palette.accentSoft,
                                    borderRadius: BorderRadius.circular(8),
                                  ),
                                  child: Text(
                                    rel.tagName,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 11.5,
                                      fontFamily: 'monospace',
                                      fontWeight: FontWeight.w700,
                                      color: palette.accent,
                                    ),
                                  ),
                                ),
                              ),
                          ],
                        ),
                        if (!isZeroRelease && rel.releaseName.trim().isNotEmpty) ...[
                          const SizedBox(height: 6),
                          Text(
                            rel.releaseName,
                            style: TextStyle(
                              fontSize: 13,
                              fontWeight: FontWeight.w600,
                              color: palette.inkSecondary,
                            ),
                          ),
                        ],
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
                          _ReleaseChangelogBody(markdown: rel.body),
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

String _xmlEscape(String input) {
  return input
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&apos;');
}

/// Builds a standard OPML 2.0 subscription list for pinned + starred repos.
String buildReleaseRadarOpml(Iterable<String> repoIds) {
  final buf = StringBuffer()
    ..writeln('<?xml version="1.0" encoding="UTF-8"?>')
    ..writeln('<opml version="2.0">')
    ..writeln('  <head>')
    ..writeln('    <title>GitWan Release Radar Subscriptions</title>')
    ..writeln('    <dateCreated>${DateTime.now().toUtc().toIso8601String()}</dateCreated>')
    ..writeln('  </head>')
    ..writeln('  <body>')
    ..writeln('    <outline text="GitWan 置顶与 Star 仓库" title="GitWan 置顶与 Star 仓库">');
  for (final raw in repoIds) {
    final id = raw.trim();
    if (!GitHubApi.isValidRepoId(id)) continue;
    final escaped = _xmlEscape(id);
    buf.writeln(
      '      <outline type="rss" text="$escaped" title="$escaped" '
      'xmlUrl="https://github.com/$escaped/releases.atom" '
      'htmlUrl="https://github.com/$escaped"/>',
    );
  }
  buf
    ..writeln('    </outline>')
    ..writeln('  </body>')
    ..writeln('</opml>');
  return buf.toString();
}

class _ReleaseChangelogBody extends StatefulWidget {
  final String markdown;

  const _ReleaseChangelogBody({required this.markdown});

  @override
  State<_ReleaseChangelogBody> createState() => _ReleaseChangelogBodyState();
}

class _ReleaseChangelogBodyState extends State<_ReleaseChangelogBody> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final isLong = widget.markdown.length > 360 || '\n'.allMatches(widget.markdown).length >= 6;
    final style = MarkdownStyleSheet(
      p: TextStyle(fontSize: 12, color: palette.inkSecondary, height: 1.5),
      h1: TextStyle(fontSize: 14, fontWeight: FontWeight.w800, color: palette.inkPrimary),
      h2: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w800, color: palette.inkPrimary),
      h3: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: palette.inkPrimary),
      strong: TextStyle(fontWeight: FontWeight.w700, color: palette.inkPrimary),
      a: TextStyle(color: palette.accent),
      code: TextStyle(
        fontFamily: 'monospace',
        fontSize: 11,
        backgroundColor: palette.chipBg,
        color: palette.accent,
      ),
      blockquote: TextStyle(fontSize: 11.5, color: palette.inkMuted, height: 1.45),
      listBullet: TextStyle(fontSize: 12, color: palette.inkSecondary),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        ConstrainedBox(
          constraints: BoxConstraints(maxHeight: _expanded || !isLong ? double.infinity : 132),
          child: ClipRect(
            child: MarkdownBody(
              data: widget.markdown,
              selectable: true,
              fitContent: false,
              extensionSet: md.ExtensionSet.gitHubFlavored,
              styleSheet: style,
            ),
          ),
        ),
        if (isLong)
          TextButton.icon(
            style: TextButton.styleFrom(
              visualDensity: VisualDensity.compact,
              padding: EdgeInsets.zero,
              minimumSize: const Size(0, 32),
            ),
            onPressed: () => setState(() => _expanded = !_expanded),
            icon: Icon(
              _expanded ? Icons.expand_less_rounded : Icons.expand_more_rounded,
              size: 16,
            ),
            label: Text(
              _expanded ? '收起更新日志' : '展开完整更新日志',
              style: const TextStyle(fontSize: 11.5),
            ),
          ),
      ],
    );
  }
}

class _CustomChannelEditorSheet extends ConsumerStatefulWidget {
  final CustomChannelRule? editing;

  const _CustomChannelEditorSheet({this.editing});

  @override
  ConsumerState<_CustomChannelEditorSheet> createState() => _CustomChannelEditorSheetState();
}

class _CustomChannelEditorSheetState extends ConsumerState<_CustomChannelEditorSheet> {
  late final TextEditingController _nameCtrl;
  late final TextEditingController _queryCtrl;
  late final TextEditingController _langCtrl;
  late final TextEditingController _minStarsCtrl;
  late final TextEditingController _daysCtrl;
  final _aiPromptCtrl = TextEditingController();

  bool _generatingAi = false;
  bool _saving = false;
  String? _formError;

  @override
  void initState() {
    super.initState();
    final e = widget.editing;
    _nameCtrl = TextEditingController(text: e?.name ?? '');
    _queryCtrl = TextEditingController(text: e?.query ?? '');
    _langCtrl = TextEditingController(text: e?.lang ?? '');
    _minStarsCtrl = TextEditingController(text: '${e?.minStars ?? 50}');
    _daysCtrl = TextEditingController(text: '${e?.days ?? 30}');
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _queryCtrl.dispose();
    _langCtrl.dispose();
    _minStarsCtrl.dispose();
    _daysCtrl.dispose();
    _aiPromptCtrl.dispose();
    super.dispose();
  }

  Future<void> _generateWithAi() async {
    final prompt = _aiPromptCtrl.text.trim();
    if (prompt.isEmpty) {
      setState(() => _formError = '请先输入想关注的领域或工具描述');
      return;
    }
    setState(() {
      _generatingAi = true;
      _formError = null;
    });
    try {
      final rule = await ref.read(aiClientProvider).generateCustomChannelRule(prompt);
      if (!mounted) return;
      _nameCtrl.text = rule.name;
      _queryCtrl.text = rule.query;
      _langCtrl.text = rule.lang;
      _minStarsCtrl.text = '${rule.minStars}';
      _daysCtrl.text = '${rule.days}';
    } catch (e) {
      if (!mounted) return;
      setState(() => _formError = 'AI 生成失败：$e');
    } finally {
      if (mounted) {
        setState(() => _generatingAi = false);
      }
    }
  }

  Future<void> _saveRule() async {
    final name = _nameCtrl.text.trim();
    final query = _queryCtrl.text.trim();
    if (name.isEmpty || query.isEmpty) {
      setState(() => _formError = '频道名称和 GitHub 检索词均为必填项');
      return;
    }
    final minStars = (int.tryParse(_minStarsCtrl.text.trim()) ?? 50).clamp(0, 50000);
    final days = (int.tryParse(_daysCtrl.text.trim()) ?? 30).clamp(1, 365);

    setState(() {
      _saving = true;
      _formError = null;
    });
    try {
      final rule = CustomChannelRule(
        id: widget.editing?.id,
        name: name.length > 24 ? name.substring(0, 24) : name,
        query: query,
        lang: _langCtrl.text.trim(),
        minStars: minStars,
        days: days,
        popularityWeight: widget.editing?.popularityWeight ?? 0.5,
        boostWords: widget.editing?.boostWords ?? const [],
      );
      await ref.read(appDatabaseProvider).saveCustomChannel(rule);
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        setState(() {
          _saving = false;
          _formError = '保存失败：$e';
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Padding(
      padding: EdgeInsets.fromLTRB(
        18,
        6,
        18,
        MediaQuery.of(context).viewInsets.bottom + 20,
      ),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              widget.editing == null ? '新建自定义技术栈频道' : '编辑自定义频道',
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
                      Expanded(
                        child: Text(
                          'AI 一句话生成频道规则（永久本地生效，后续零 Token）',
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.w700,
                            color: palette.accent,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _aiPromptCtrl,
                          decoration: const InputDecoration(
                            hintText: '例：最近活跃的 Rust 终端效率与 TUI 工具',
                            isDense: true,
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      FilledButton(
                        onPressed: _generatingAi ? null : _generateWithAi,
                        child: _generatingAi
                            ? SizedBox(
                                width: 14,
                                height: 14,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: palette.onAccent,
                                ),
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
              controller: _nameCtrl,
              decoration: const InputDecoration(labelText: '频道名称（如：Rust TUI）'),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _queryCtrl,
              decoration: const InputDecoration(labelText: 'GitHub 检索词（如：topic:tui OR terminal）'),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _langCtrl,
                    decoration: const InputDecoration(labelText: '语言（可选）'),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: TextField(
                    controller: _minStarsCtrl,
                    keyboardType: TextInputType.number,
                    decoration: const InputDecoration(labelText: '最低 Stars'),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: TextField(
                    controller: _daysCtrl,
                    keyboardType: TextInputType.number,
                    decoration: const InputDecoration(labelText: '近 N 天活跃'),
                  ),
                ),
              ],
            ),
            if (_formError != null) ...[
              const SizedBox(height: 10),
              Text(
                _formError!,
                style: TextStyle(fontSize: 12, color: palette.danger),
              ),
            ],
            const SizedBox(height: 14),
            FilledButton.icon(
              onPressed: _saving ? null : _saveRule,
              icon: const Icon(Icons.check_rounded),
              label: const Text('保存频道规则'),
            ),
          ],
        ),
      ),
    );
  }
}

class _PinRepoDialog extends StatefulWidget {
  const _PinRepoDialog();

  @override
  State<_PinRepoDialog> createState() => _PinRepoDialogState();
}

class _PinRepoDialogState extends State<_PinRepoDialog> {
  final _ctrl = TextEditingController();
  String? _error;

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  void _submit() {
    var raw = _ctrl.text.trim();
    raw = raw.replaceFirst(RegExp(r'^https?://github\.com/', caseSensitive: false), '');
    raw = raw.replaceAll(RegExp(r'/+$'), '');
    if (raw.endsWith('.git')) {
      raw = raw.substring(0, raw.length - 4);
    }
    if (!GitHubApi.isValidRepoId(raw)) {
      setState(() => _error = '请输入合法的 owner/repo 格式（如 flutter/flutter）');
      return;
    }
    Navigator.pop(context, raw);
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('置顶核心雷达仓库'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          TextField(
            controller: _ctrl,
            autofocus: true,
            onSubmitted: (_) => _submit(),
            decoration: const InputDecoration(
              hintText: '输入 owner/repo（如 flutter/flutter）',
            ),
          ),
          if (_error != null) ...[
            const SizedBox(height: 8),
            Text(_error!, style: TextStyle(fontSize: 12, color: context.palette.danger)),
          ],
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('取消')),
        FilledButton(
          onPressed: _submit,
          child: const Text('置顶并追踪'),
        ),
      ],
    );
  }
}
