import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/config/app_config.dart';
import '../../../core/providers/app_providers.dart';
import '../../../core/theme/app_theme.dart';
import '../../../data/api/github_api.dart';
import '../../../data/db/app_database.dart';
import '../../../domain/models/repo_item.dart';
import '../../reader/repo_detail_screen.dart';

/// Parses user input containing `owner/repo` or a GitHub URL into a canonical repo id.
String? parseGitHubRepoInput(String raw) {
  final input = raw.trim();
  if (input.isEmpty) return null;
  final urlMatch = RegExp(
    r'^(?:https?://)?(?:www\.)?github\.com/([^/\s?#]+)/([^/\s?#]+)',
    caseSensitive: false,
  ).firstMatch(input);
  if (urlMatch != null) {
    var owner = urlMatch.group(1)!.trim();
    var name = urlMatch.group(2)!.trim();
    if (name.toLowerCase().endsWith('.git')) {
      name = name.substring(0, name.length - 4);
    }
    final id = '$owner/$name';
    return GitHubApi.isValidRepoId(id) ? id : null;
  }
  if (RegExp(r'^[a-z][a-z0-9+.-]*://', caseSensitive: false).hasMatch(input)) {
    return null;
  }
  var cleaned = input;
  if (cleaned.startsWith('@')) cleaned = cleaned.substring(1);
  cleaned = cleaned.replaceAll(RegExp(r'/+$'), '');
  if (cleaned.toLowerCase().endsWith('.git')) {
    cleaned = cleaned.substring(0, cleaned.length - 4);
  }
  final parts = cleaned.split('/');
  if (parts.length != 2) return null;
  final id = '${parts[0].trim()}/${parts[1].trim()}';
  return GitHubApi.isValidRepoId(id) ? id : null;
}

Future<void> showQuickSearchSheet(BuildContext context) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (_) => const QuickSearchSheet(),
  );
}

class QuickSearchSheet extends ConsumerStatefulWidget {
  const QuickSearchSheet({super.key});

  @override
  ConsumerState<QuickSearchSheet> createState() => _QuickSearchSheetState();
}

class _QuickSearchSheetState extends ConsumerState<QuickSearchSheet> {
  final _searchCtrl = TextEditingController();
  String _query = '';
  bool _loading = true;
  bool _openingRepo = false;

  List<RepoItem> _cachedRepos = const [];
  Map<String, RepoItem> _cachedByLower = const {};
  Set<String> _starredLower = const {};
  Set<String> _readLaterLower = const {};
  List<UserCollection> _collections = const [];
  Map<int, List<String>> _collectionRepoIds = const {};
  List<RepoNote> _notes = const [];
  List<ReadmeOfflineData> _offline = const [];
  List<CustomChannelRule> _channels = const [];
  Map<String, List<String>> _repoTags = const {};

  @override
  void initState() {
    super.initState();
    Future.microtask(_loadLocalKnowledge);
  }

  @override
  void dispose() {
    _searchCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadLocalKnowledge() async {
    try {
      final db = ref.read(appDatabaseProvider);
      final cached = await db.listCachedRepos(limit: 800);
      final starred = await db.getStarredIds();
      final readLater = await db.getReadLaterRepoIds();
      final collections = await db.listCollections();
      final collectionMap = <int, List<String>>{};
      for (final col in collections.take(40)) {
        collectionMap[col.id] = await db.getCollectionRepoIds(col.id);
      }
      final notes = await db.listNotes();
      final offline = await db.listOfflineReadmes();
      final channels = await db.listCustomChannels();
      final tags = ref.read(settingsProvider).repoTags;
      if (!mounted) return;
      setState(() {
        _cachedRepos = cached;
        _cachedByLower = {
          for (final r in cached) r.id.toLowerCase(): r,
        };
        _starredLower = starred.map((e) => e.toLowerCase()).toSet();
        _readLaterLower = readLater.map((e) => e.toLowerCase()).toSet();
        _collections = collections;
        _collectionRepoIds = collectionMap;
        _notes = notes;
        _offline = offline;
        _channels = channels;
        _repoTags = tags;
        _loading = false;
      });
    } catch (_) {
      if (mounted) setState(() => _loading = false);
    }
  }

  bool _matchesRepo(RepoItem r, String q) {
    return r.id.toLowerCase().contains(q) ||
        r.name.toLowerCase().contains(q) ||
        r.owner.toLowerCase().contains(q) ||
        r.zhTitle.toLowerCase().contains(q) ||
        r.desc.toLowerCase().contains(q) ||
        (r.language ?? '').toLowerCase().contains(q) ||
        r.topics.any((t) => t.toLowerCase().contains(q));
  }

  bool _matchesRepoId(String repoId, String q) {
    if (repoId.toLowerCase().contains(q)) return true;
    final cached = _cachedByLower[repoId.toLowerCase()];
    return cached != null && _matchesRepo(cached, q);
  }

  void _navigateToRepo(RepoItem repo) {
    final nav = Navigator.of(context);
    try {
      final router = GoRouter.of(context);
      nav.pop();
      router.push('/repo', extra: repo);
    } catch (_) {
      nav.push(
        MaterialPageRoute<void>(
          builder: (_) => RepoDetailScreen(repo: repo),
        ),
      );
    }
  }

  Future<void> _openRepoById(String repoId, {RepoItem? cached}) async {
    if (_openingRepo) return;
    final normalizedId = repoId.trim();
    if (!GitHubApi.isValidRepoId(normalizedId)) return;
    var repo = cached ?? await ref.read(appDatabaseProvider).getCachedRepo(normalizedId);
    if (repo == null) {
      setState(() => _openingRepo = true);
      try {
        repo = await ref.read(githubApiProvider).fetchRepoDetail(normalizedId);
        await ref.read(appDatabaseProvider).upsertRepos([repo]);
      } catch (e) {
        if (mounted) {
          setState(() => _openingRepo = false);
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(content: Text('无法获取仓库 $normalizedId：${GitHubApi.formatError(e)}')),
          );
        }
        return;
      }
      if (!mounted) return;
      setState(() => _openingRepo = false);
    }
    if (!mounted) return;
    _navigateToRepo(repo);
  }

  void _openChannel(String channelId) {
    try {
      final router = GoRouter.of(context);
      ref.read(requestedDiscoverChannelProvider.notifier).state = channelId;
      Navigator.of(context).pop();
      router.go('/discover');
    } catch (_) {
      Navigator.of(context).pop();
    }
  }

  Widget _sectionHeader(String title, GitWanPalette palette) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 12, 4, 6),
      child: Text(
        title,
        style: TextStyle(
          fontSize: 12,
          fontWeight: FontWeight.w800,
          color: palette.inkMuted,
        ),
      ),
    );
  }

  Widget _repoTile(
    GitWanPalette palette, {
    required String repoId,
    RepoItem? cached,
    String? subtitle,
    Widget? leading,
  }) {
    final repo = cached ?? _cachedByLower[repoId.toLowerCase()];
    final title = repo?.displayTitle ?? repoId;
    return ListTile(
      dense: true,
      contentPadding: const EdgeInsets.symmetric(horizontal: 4),
      leading: leading ?? Icon(Icons.book_outlined, size: 18, color: palette.accent),
      title: Text(
        title,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
      ),
      subtitle: Text(
        subtitle ?? '${repo?.id ?? repoId} · ★ ${formatCompactNumber(repo?.stars ?? 0)}',
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(fontSize: 11, color: palette.inkMuted),
      ),
      trailing: const Icon(Icons.chevron_right_rounded, size: 18),
      onTap: () => _openRepoById(repoId, cached: repo),
    );
  }

  List<Widget> _buildResults(GitWanPalette palette, String q) {
    final widgets = <Widget>[];
    final directId = parseGitHubRepoInput(_query);
    if (directId != null) {
      final cached = _cachedByLower[directId.toLowerCase()];
      widgets.add(
        Card(
          margin: const EdgeInsets.only(bottom: 6),
          color: palette.accentSoft,
          child: ListTile(
            dense: true,
            leading: _openingRepo
                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                : Icon(Icons.north_east_rounded, color: palette.accent, size: 20),
            title: Text(
              '直达 GitHub 仓库',
              style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w800, color: palette.accent),
            ),
            subtitle: Text(
              cached != null ? '$directId（已缓存，点击立即打开）' : '$directId（实时拉取元数据并打开）',
              style: TextStyle(fontSize: 11.5, color: palette.inkSecondary),
            ),
            trailing: const Icon(Icons.arrow_forward_rounded, size: 18),
            onTap: () => _openRepoById(directId, cached: cached),
          ),
        ),
      );
    }

    if (q.isEmpty) {
      widgets.add(
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 8),
          child: Text(
            '输入关键词搜索本地缓存仓库、Stars、稍后读、收藏夹、私密笔记、自定义标签、离线 README 与技术栈/自定义频道；也可直接粘贴 owner/repo 或 GitHub 链接直达。',
            style: TextStyle(fontSize: 12, color: palette.inkMuted, height: 1.5),
          ),
        ),
      );
      widgets.add(
        Wrap(
          spacing: 6,
          runSpacing: 6,
          children: [
            _countChip('缓存仓库', _cachedRepos.length, palette),
            _countChip('Stars', _starredLower.length, palette),
            _countChip('稍后读', _readLaterLower.length, palette),
            _countChip('收藏夹', _collections.length, palette),
            _countChip('笔记', _notes.length, palette),
            _countChip('自定义标签', _repoTags.length, palette),
            _countChip('离线 README', _offline.length, palette),
            _countChip('自定义频道', _channels.length, palette),
          ],
        ),
      );
      return widgets;
    }

    final cachedMatches = _cachedRepos.where((r) => _matchesRepo(r, q)).take(8).toList();
    if (cachedMatches.isNotEmpty) {
      widgets.add(_sectionHeader('本地缓存仓库', palette));
      for (final r in cachedMatches) {
        widgets.add(_repoTile(palette, repoId: r.id, cached: r));
      }
    }

    final starredMatches = _starredLower
        .where((id) => _matchesRepoId(id, q))
        .take(5)
        .toList()
      ..sort();
    if (starredMatches.isNotEmpty) {
      widgets.add(_sectionHeader('GitHub Stars', palette));
      for (final id in starredMatches) {
        widgets.add(_repoTile(
          palette,
          repoId: id,
          leading: Icon(Icons.star_rounded, size: 18, color: palette.warning),
        ));
      }
    }

    final readLaterMatches = _readLaterLower
        .where((id) => _matchesRepoId(id, q))
        .take(5)
        .toList()
      ..sort();
    if (readLaterMatches.isNotEmpty) {
      widgets.add(_sectionHeader('稍后阅读', palette));
      for (final id in readLaterMatches) {
        widgets.add(_repoTile(
          palette,
          repoId: id,
          leading: Icon(Icons.bookmark_rounded, size: 18, color: palette.accent),
        ));
      }
    }

    // Collections & their repo items
    final collectionHits = <Widget>[];
    for (final col in _collections) {
      if (col.name.toLowerCase().contains(q)) {
        collectionHits.add(
          ListTile(
            dense: true,
            contentPadding: const EdgeInsets.symmetric(horizontal: 4),
            leading: Icon(Icons.folder_copy_rounded, size: 18, color: Colors.indigo),
            title: Text(col.name, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
            subtitle: Text(
              '本地收藏夹 · ${(_collectionRepoIds[col.id] ?? const []).length} 个项目',
              style: TextStyle(fontSize: 11, color: palette.inkMuted),
            ),
          ),
        );
      }
      final ids = _collectionRepoIds[col.id] ?? const [];
      for (final rid in ids.where((id) => _matchesRepoId(id, q)).take(3)) {
        collectionHits.add(
          _repoTile(
            palette,
            repoId: rid,
            leading: Icon(Icons.folder_outlined, size: 18, color: Colors.indigo),
            subtitle: '收藏夹 · ${col.name} · ${_cachedByLower[rid.toLowerCase()]?.id ?? rid}',
          ),
        );
      }
    }
    if (collectionHits.isNotEmpty) {
      widgets.add(_sectionHeader('本地收藏夹', palette));
      widgets.addAll(collectionHits.take(8));
    }

    final noteMatches = _notes
        .where(
          (n) =>
              n.repoId.toLowerCase().contains(q) ||
              n.content.toLowerCase().contains(q) ||
              (_cachedByLower[n.repoId.toLowerCase()] != null &&
                  _matchesRepo(_cachedByLower[n.repoId.toLowerCase()]!, q)),
        )
        .take(5)
        .toList();
    if (noteMatches.isNotEmpty) {
      widgets.add(_sectionHeader('私密笔记', palette));
      for (final n in noteMatches) {
        widgets.add(
          _repoTile(
            palette,
            repoId: n.repoId,
            leading: Icon(Icons.edit_note_rounded, size: 18, color: palette.success),
            subtitle: '笔记：${n.content.replaceAll(RegExp(r'\s+'), ' ').trim()}',
          ),
        );
      }
    }

    final tagMatches = <MapEntry<String, List<String>>>[];
    for (final entry in _repoTags.entries) {
      final joined = entry.value.join(' ').toLowerCase();
      if (entry.key.toLowerCase().contains(q) || joined.contains(q)) {
        tagMatches.add(entry);
      }
    }
    if (tagMatches.isNotEmpty) {
      widgets.add(_sectionHeader('自定义标签', palette));
      for (final entry in tagMatches.take(5)) {
        widgets.add(
          _repoTile(
            palette,
            repoId: entry.key,
            leading: Icon(Icons.sell_outlined, size: 18, color: palette.accent),
            subtitle: entry.value.map((t) => '#$t').join(' '),
          ),
        );
      }
    }

    final offlineMatches = _offline.where((o) {
      if (o.repoId.toLowerCase().contains(q)) return true;
      final cached = _cachedByLower[o.repoId.toLowerCase()];
      if (cached != null && _matchesRepo(cached, q)) return true;
      if (q.length >= 2) {
        return o.rawMarkdown.toLowerCase().contains(q) ||
            (o.zhMarkdown ?? '').toLowerCase().contains(q);
      }
      return false;
    }).take(5).toList();
    if (offlineMatches.isNotEmpty) {
      widgets.add(_sectionHeader('离线 README', palette));
      for (final o in offlineMatches) {
        widgets.add(
          _repoTile(
            palette,
            repoId: o.repoId,
            leading: Icon(Icons.offline_pin_rounded, size: 18, color: palette.success),
            subtitle: '已离线缓存 · ${(o.sizeBytes / 1024).toStringAsFixed(1)} KB',
          ),
        );
      }
    }

    // Built-in stacks and custom channels
    final stackHits = AppConfig.builtInStacks
        .where((s) => s.name.toLowerCase().contains(q) || s.id.toLowerCase().contains(q))
        .toList();
    final channelHits = _channels
        .where(
          (c) =>
              c.name.toLowerCase().contains(q) ||
              c.query.toLowerCase().contains(q) ||
              c.lang.toLowerCase().contains(q),
        )
        .toList();
    if (stackHits.isNotEmpty || channelHits.isNotEmpty) {
      widgets.add(_sectionHeader('技术栈与自定义频道', palette));
      for (final s in stackHits.take(5)) {
        widgets.add(
          ListTile(
            dense: true,
            contentPadding: const EdgeInsets.symmetric(horizontal: 4),
            leading: Icon(Icons.layers_rounded, size: 18, color: palette.accent),
            title: Text(s.name, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
            subtitle: Text('内置技术栈 · ${s.id}', style: TextStyle(fontSize: 11, color: palette.inkMuted)),
            trailing: const Icon(Icons.chevron_right_rounded, size: 18),
            onTap: () => _openChannel(s.id),
          ),
        );
      }
      for (final c in channelHits.take(5)) {
        final channelId = c.id != null ? 'custom:${c.id}' : 'recommend';
        widgets.add(
          ListTile(
            dense: true,
            contentPadding: const EdgeInsets.symmetric(horizontal: 4),
            leading: Icon(Icons.tune_rounded, size: 18, color: palette.accent),
            title: Text('✦ ${c.name}', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
            subtitle: Text(c.buildGitHubQuery(), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11, color: palette.inkMuted)),
            trailing: const Icon(Icons.chevron_right_rounded, size: 18),
            onTap: () => _openChannel(channelId),
          ),
        );
      }
    }

    if (widgets.isEmpty) {
      widgets.add(
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 28),
          child: Center(
            child: Text(
              '本地知识库暂无匹配「$_query」的结果',
              style: TextStyle(fontSize: 12.5, color: palette.inkMuted),
            ),
          ),
        ),
      );
    }
    return widgets;
  }

  Widget _countChip(String label, int count, GitWanPalette palette) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
      decoration: BoxDecoration(
        color: palette.chipBg,
        borderRadius: BorderRadius.circular(8),
      ),
      child: Text(
        '$label $count',
        style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: palette.inkSecondary),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final q = _query.trim().toLowerCase();
    return SizedBox(
      height: MediaQuery.of(context).size.height * 0.86,
      child: Padding(
        padding: EdgeInsets.fromLTRB(16, 0, 16, MediaQuery.of(context).viewInsets.bottom + 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Icon(Icons.manage_search_rounded, color: palette.accent, size: 20),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    '全局速查 · 本地知识库与直达仓库',
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800, color: palette.inkPrimary),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _searchCtrl,
              autofocus: true,
              onChanged: (v) => setState(() => _query = v),
              decoration: InputDecoration(
                hintText: '搜索缓存/Stars/笔记/标签/离线 README/频道，或输入 owner/repo…',
                hintStyle: TextStyle(fontSize: 12.5, color: palette.inkMuted),
                isDense: true,
                prefixIcon: const Icon(Icons.search_rounded, size: 18),
                suffixIcon: _query.isEmpty
                    ? null
                    : IconButton(
                        icon: const Icon(Icons.close_rounded, size: 17),
                        onPressed: () {
                          _searchCtrl.clear();
                          setState(() => _query = '');
                        },
                      ),
              ),
            ),
            const SizedBox(height: 8),
            Expanded(
              child: _loading
                  ? const Center(child: CircularProgressIndicator())
                  : SingleChildScrollView(
                      padding: EdgeInsets.zero,
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: _buildResults(palette, q),
                      ),
                    ),
            ),
          ],
        ),
      ),
    );
  }
}
