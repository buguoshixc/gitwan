import 'package:cached_network_image/cached_network_image.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:photo_view/photo_view.dart';
import 'package:photo_view/photo_view_gallery.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/network/dio_client.dart';
import '../../core/providers/app_providers.dart';
import '../../core/storage/preferences_service.dart';
import '../../core/theme/app_theme.dart';
import '../../data/db/app_database.dart';
import '../../domain/models/repo_item.dart';
import '../shared/widgets/geek_poster_card.dart';
import '../shared/widgets/repo_compare_sheet.dart';

/// Stage-1 lightweight graphic detail screen:
/// Multi-image carousel + fullscreen pinch zoom + Star/Follow/ReadLater/Collections/Notes
/// + one-tap copy "Agent 安装提示词" + AI Quick Brief + CTA to Stage-2 Native README Reader.
class RepoDetailScreen extends ConsumerStatefulWidget {
  final RepoItem repo;

  const RepoDetailScreen({super.key, required this.repo});

  @override
  ConsumerState<RepoDetailScreen> createState() => _RepoDetailScreenState();
}

class _RepoDetailScreenState extends ConsumerState<RepoDetailScreen> {
  final _pageController = PageController();
  int _imageIndex = 0;
  String _noteText = '';
  String? _aiQuickBrief;
  bool _loadingAiBrief = false;

  @override
  void initState() {
    super.initState();
    Future.microtask(_loadNote);
  }

  @override
  void dispose() {
    _pageController.dispose();
    super.dispose();
  }

  Future<void> _loadNote() async {
    final note = await ref.read(appDatabaseProvider).getNote(widget.repo.id);
    if (mounted && note != null) {
      setState(() => _noteText = note.content);
    }
  }

  String _buildAgentInstallPrompt(RepoItem repo) {
    return '''请帮我安装并配置开源项目 ${repo.id}（${repo.htmlUrl}）。
项目简介：${repo.zhTitle.isNotEmpty ? repo.zhTitle : repo.desc}
主要语言：${repo.language ?? '未知'}
请先检查当前环境依赖，阅读仓库 README 中的安装步骤，在安全的前提下帮我完成克隆、依赖安装与最小可运行验证。''';
  }

  Future<void> _openNoteEditor() async {
    final savedText = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _NoteEditorSheet(
        initialText: _noteText,
        onSave: (text) => ref.read(appDatabaseProvider).saveNote(widget.repo.id, text),
      ),
    );
    if (mounted && savedText != null) {
      setState(() => _noteText = savedText);
    }
  }

  Future<void> _openCollectionPicker() async {
    final db = ref.read(appDatabaseProvider);
    final initialCollections = await db.listCollections();
    if (!mounted) return;

    final pickedName = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _CollectionPickerSheet(
        initialCollections: initialCollections,
        onPickCollection: (collectionId, collectionName) async {
          await db.upsertRepos([widget.repo]);
          await db.addRepoToCollection(widget.repo.id, collectionId);
          return collectionName;
        },
        onCreateCollection: (name) async {
          await db.createCollection(name);
          return db.listCollections();
        },
      ),
    );
    if (mounted && pickedName != null) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('已收藏到「$pickedName」')),
      );
    }
  }

  Future<void> _openOwnerReposSheet() async {
    final owner = widget.repo.owner;
    final future = ref.read(githubApiProvider).fetchOwnerRepos(owner, perPage: 15);
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => FutureBuilder<List<RepoItem>>(
        future: future,
        builder: (ctx, snap) {
          final palette = ctx.palette;
          if (snap.connectionState == ConnectionState.waiting) {
            return const SizedBox(height: 220, child: Center(child: CircularProgressIndicator()));
          }
          if (snap.hasError) {
            return SafeArea(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.error_outline_rounded, size: 36, color: palette.danger),
                    const SizedBox(height: 8),
                    Text(
                      '加载 @$owner 的仓库失败：${snap.error}',
                      textAlign: TextAlign.center,
                      style: TextStyle(fontSize: 12.5, color: palette.inkSecondary),
                    ),
                  ],
                ),
              ),
            );
          }
          final repos = snap.data ?? const [];
          return SafeArea(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, 10),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          '@$owner 的公开仓库 (${repos.length})',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                        ),
                      ),
                    ],
                  ),
                ),
                if (repos.isEmpty)
                  Padding(
                    padding: const EdgeInsets.all(24),
                    child: Text('该作者暂无公开仓库', style: TextStyle(color: palette.inkMuted)),
                  )
                else
                  Flexible(
                    child: ListView.builder(
                      shrinkWrap: true,
                      itemCount: repos.length,
                      itemBuilder: (_, i) {
                        final r = repos[i];
                        return ListTile(
                          title: Text(
                            r.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontWeight: FontWeight.w600),
                          ),
                          subtitle: Text(r.desc, maxLines: 1, overflow: TextOverflow.ellipsis),
                          trailing: Text('★ ${formatCompactNumber(r.stars)}'),
                          onTap: () {
                            Navigator.pop(ctx);
                            if (r.id.toLowerCase() == widget.repo.id.toLowerCase()) return;
                            context.push('/repo', extra: r);
                          },
                        );
                      },
                    ),
                  ),
              ],
            ),
          );
        },
      ),
    );
  }

  Future<void> _generateAiQuickBrief() async {
    setState(() => _loadingAiBrief = true);
    try {
      final ai = ref.read(aiClientProvider);
      final res = await ai.complete(
        systemPrompt: '你是开源项目速览专家。用 3 条简洁中文要点介绍这个项目的核心用途、适用场景与上手门槛，总字数不超过 140 字。',
        userPrompt:
            'Repo: ${widget.repo.id}\nLanguage: ${widget.repo.language}\nTopics: ${widget.repo.topics.join(", ")}\nDescription: ${widget.repo.desc}',
      );
      if (mounted) {
        setState(() {
          _aiQuickBrief = res.content;
          _loadingAiBrief = false;
        });
      }
    } catch (e) {
      if (mounted) {
        setState(() => _loadingAiBrief = false);
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('AI 快速解读失败：$e')),
        );
      }
    }
  }

  void _openFullScreenGallery(List<String> urls, int initialIndex) {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => _FullScreenGalleryPage(
          urls: urls,
          initialIndex: initialIndex,
        ),
      ),
    );
  }

  Future<void> _updateCustomTags(List<String> nextTags) async {
    await ref.read(settingsProvider.notifier).update((s) {
      final normalized = AppSettings.normalizeRepoTags(nextTags);
      final map = <String, List<String>>{...s.repoTags};
      final key = widget.repo.id.toLowerCase();
      if (normalized.isEmpty) {
        map.remove(key);
      } else {
        map[key] = normalized;
      }
      return s.copyWith(repoTags: map);
    });
  }

  Future<void> _addCustomTag(List<String> currentTags) async {
    if (currentTags.length >= AppSettings.maxRepoTags) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('每个仓库最多添加 8 个自定义标签')),
      );
      return;
    }
    final ctrl = TextEditingController();
    final raw = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('添加仓库自定义标签'),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          maxLength: AppSettings.maxRepoTagLength,
          onSubmitted: (v) => Navigator.pop(ctx, v),
          decoration: const InputDecoration(
            hintText: '例如：生产可用 / 待调研（无需输入 #）',
          ),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('取消')),
          FilledButton(onPressed: () => Navigator.pop(ctx, ctrl.text), child: const Text('添加')),
        ],
      ),
    );
    ctrl.dispose();
    if (raw == null || !mounted) return;
    final normalized = AppSettings.normalizeRepoTags([...currentTags, raw]);
    if (normalized.length == currentTags.length) return;
    await _updateCustomTags(normalized);
    if (mounted) HapticFeedback.lightImpact();
  }

  Future<void> _copyCloneCommand(RepoItem repo) async {
    final cmd = 'git clone https://github.com/${repo.id}.git';
    await Clipboard.setData(ClipboardData(text: cmd));
    if (!mounted) return;
    HapticFeedback.lightImpact();
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('已复制 git clone 命令：$cmd')),
    );
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final repo = widget.repo;
    final starred = ref.watch(starredIdsProvider.select((s) => s.contains(repo.id)));
    final isReadLater = ref.watch(readLaterIdsProvider.select((s) => s.contains(repo.id)));
    final followed = ref.watch(followedLoginsProvider.select((s) => s.contains(repo.owner.toLowerCase())));
    final inCompare = ref.watch(
      compareReposProvider.select((list) => list.any((r) => r.id.toLowerCase() == repo.id.toLowerCase())),
    );
    final compareCount = ref.watch(compareReposProvider.select((list) => list.length));
    final isHidden = ref.watch(hiddenRepoIdsProvider.select((s) => s.contains(repo.id)));
    final imageProxy = ref.watch(settingsProvider.select((s) => s.imageProxyTemplate));
    final repoTags = ref.watch(
      settingsProvider.select((s) => s.repoTags[repo.id.toLowerCase()] ?? const <String>[]),
    );
    final galleryUrls = repo.images.map((u) => rewriteImageUrl(u, imageProxy)).toList();
    final homepage = (repo.homepage ?? '').trim();
    final hasValidHomepage = homepage.startsWith('https://') || homepage.startsWith('http://');

    return Scaffold(
      appBar: AppBar(
        title: Text(repo.name, maxLines: 1, overflow: TextOverflow.ellipsis),
        actions: [
          IconButton(
            tooltip: inCompare ? '移出项目对比台' : '加入项目对比台',
            icon: Badge(
              isLabelVisible: compareCount > 0,
              label: Text('$compareCount'),
              child: Icon(
                Icons.compare_arrows_rounded,
                size: 20,
                color: inCompare ? palette.accent : null,
              ),
            ),
            onPressed: () {
              HapticFeedback.lightImpact();
              final added = ref.read(compareReposProvider.notifier).toggle(repo);
              if (added == null) {
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    content: const Text('对比台最多同时对比 4 个仓库'),
                    action: SnackBarAction(
                      label: '打开对比台',
                      onPressed: () => showRepoCompareSheet(context),
                    ),
                  ),
                );
              } else {
                final nextCount = ref.read(compareReposProvider).length;
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    content: Text(
                      added
                          ? '已加入项目对比台 ($nextCount/4)'
                          : '已从项目对比台移除 ${repo.name}',
                    ),
                    action: nextCount >= 2
                        ? SnackBarAction(
                            label: '开始对比',
                            onPressed: () => showRepoCompareSheet(context),
                          )
                        : null,
                  ),
                );
              }
            },
          ),
          IconButton(
            tooltip: isHidden ? '已隐藏（点击恢复展示）' : '不感兴趣（在发现页隐藏）',
            icon: Icon(
              isHidden ? Icons.visibility_rounded : Icons.visibility_off_outlined,
              size: 20,
              color: isHidden ? palette.accent : null,
            ),
            onPressed: () async {
              HapticFeedback.lightImpact();
              if (isHidden) {
                await ref.read(hiddenRepoIdsProvider.notifier).unhide(repo.id);
                if (context.mounted) {
                  ScaffoldMessenger.of(context).showSnackBar(
                    SnackBar(content: Text('已恢复展示 ${repo.id}')),
                  );
                }
              } else {
                await ref.read(hiddenRepoIdsProvider.notifier).hide(repo);
                if (context.mounted) {
                  ScaffoldMessenger.of(context).showSnackBar(
                    SnackBar(content: Text('已隐藏 ${repo.id}，可在「我的 → 已隐藏仓库」随时恢复')),
                  );
                }
              }
            },
          ),
          IconButton(
            tooltip: '在 GitHub 打开',
            icon: const Icon(Icons.open_in_new_rounded, size: 20),
            onPressed: () async {
              await recordUserBehavior(ref, repoId: repo.id, eventType: 'source_click', topic: repo.primaryTopic);
              final uri = Uri.tryParse(repo.htmlUrl);
              if (uri != null) await launchUrl(uri, mode: LaunchMode.externalApplication);
            },
          ),
          IconButton(
            tooltip: '分享',
            icon: const Icon(Icons.share_rounded, size: 20),
            onPressed: () => Share.share('${repo.displayTitle}\n${repo.htmlUrl}'),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.only(bottom: 24),
        children: [
          // Multi-image Carousel + PhotoView full-screen zoom
          Hero(
            tag: 'repo-cover-${repo.id}',
            child: SizedBox(
              height: 235,
              child: galleryUrls.isNotEmpty
                  ? Stack(
                      children: [
                        PageView.builder(
                          controller: _pageController,
                          itemCount: galleryUrls.length,
                          onPageChanged: (i) => setState(() => _imageIndex = i),
                          itemBuilder: (_, idx) => GestureDetector(
                            onTap: () => _openFullScreenGallery(galleryUrls, idx),
                            child: CachedNetworkImage(
                              imageUrl: galleryUrls[idx],
                              fit: BoxFit.cover,
                              width: double.infinity,
                              memCacheWidth: 1080,
                              errorWidget: (_, _, _) => GeekPosterCard(repo: repo),
                            ),
                          ),
                        ),
                        if (galleryUrls.length > 1)
                          Positioned(
                            bottom: 10,
                            right: 12,
                            child: Container(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                              decoration: BoxDecoration(
                                color: Colors.black.withValues(alpha: 0.6),
                                borderRadius: BorderRadius.circular(99),
                              ),
                              child: Text(
                                '${_imageIndex + 1} / ${galleryUrls.length}',
                                style: const TextStyle(fontSize: 11, color: Colors.white),
                              ),
                            ),
                          ),
                      ],
                    )
                  : GeekPosterCard(repo: repo),
            ),
          ),

          Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                // Author Bar + Real Follow button
                Row(
                  children: [
                    Expanded(
                      child: GestureDetector(
                        onTap: _openOwnerReposSheet,
                        child: Row(
                          children: [
                            ClipOval(
                              child: repo.avatarUrl.isNotEmpty
                                  ? CachedNetworkImage(
                                      imageUrl: rewriteImageUrl(repo.avatarUrl, imageProxy),
                                      width: 34,
                                      height: 34,
                                      memCacheWidth: 64,
                                      fit: BoxFit.cover,
                                      errorWidget: (_, _, _) => CircleAvatar(
                                        radius: 17,
                                        backgroundColor: palette.chipBg,
                                        child: Text(
                                          repo.owner.isNotEmpty ? repo.owner[0].toUpperCase() : 'G',
                                          style: TextStyle(color: palette.inkSecondary),
                                        ),
                                      ),
                                    )
                                  : CircleAvatar(
                                      radius: 17,
                                      backgroundColor: palette.chipBg,
                                      child: Text(
                                        repo.owner.isNotEmpty ? repo.owner[0].toUpperCase() : 'G',
                                        style: TextStyle(color: palette.inkSecondary),
                                      ),
                                    ),
                            ),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    repo.owner,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 14,
                                      fontWeight: FontWeight.w700,
                                      color: palette.inkPrimary,
                                    ),
                                  ),
                                  Text(
                                    '点击查看作者项目列表',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(fontSize: 11, color: palette.inkMuted),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    FilledButton.tonal(
                      style: FilledButton.styleFrom(
                        visualDensity: VisualDensity.compact,
                        backgroundColor: followed ? palette.chipBg : palette.accentSoft,
                      ),
                      onPressed: () async {
                        HapticFeedback.lightImpact();
                        try {
                          await ref
                              .read(followedLoginsProvider.notifier)
                              .toggleFollow(repo.owner, avatarUrl: repo.avatarUrl);
                        } catch (e) {
                          if (context.mounted) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(content: Text('关注同步失败：$e')),
                            );
                          }
                        }
                      },
                      child: Text(
                        followed ? '已关注' : '+ 关注',
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                          color: followed ? palette.inkSecondary : palette.accent,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 14),

                // Title + Repo ID
                Text(
                  repo.displayTitle,
                  style: TextStyle(
                    fontSize: 19,
                    fontWeight: FontWeight.w800,
                    color: palette.inkPrimary,
                    height: 1.32,
                  ),
                ),
                const SizedBox(height: 5),
                Text(
                  repo.id,
                  style: TextStyle(fontSize: 12.5, fontFamily: 'monospace', color: palette.inkMuted),
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    ActionChip(
                      visualDensity: VisualDensity.compact,
                      avatar: Icon(Icons.terminal_rounded, size: 15, color: palette.accent),
                      label: const Text('git clone', style: TextStyle(fontSize: 11.5)),
                      tooltip: '一键复制 git clone 命令',
                      onPressed: () => _copyCloneCommand(repo),
                    ),
                    if (hasValidHomepage)
                      ActionChip(
                        visualDensity: VisualDensity.compact,
                        avatar: Icon(Icons.link_rounded, size: 15, color: palette.accent),
                        label: Text(
                          '官网 / 演示',
                          style: TextStyle(fontSize: 11.5, color: palette.accent),
                        ),
                        tooltip: homepage,
                        onPressed: () async {
                          await recordUserBehavior(
                            ref,
                            repoId: repo.id,
                            eventType: 'source_click',
                            topic: repo.primaryTopic,
                          );
                          final uri = Uri.tryParse(homepage);
                          if (uri != null) {
                            await launchUrl(uri, mode: LaunchMode.externalApplication);
                          }
                        },
                      ),
                  ],
                ),
                if (repo.desc.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  Text(
                    repo.desc,
                    style: TextStyle(fontSize: 13.5, color: palette.inkSecondary, height: 1.5),
                  ),
                ],

                // Metrics strip
                const SizedBox(height: 14),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    _MetricChip(icon: Icons.star_rounded, iconColor: const Color(0xFFF59E0B), label: formatCompactNumber(repo.stars)),
                    if (repo.forks > 0)
                      _MetricChip(icon: Icons.call_split_rounded, iconColor: palette.inkMuted, label: formatCompactNumber(repo.forks)),
                    if (repo.language != null && repo.language!.isNotEmpty)
                      _MetricChip(icon: Icons.circle, iconColor: AppTheme.languageColor(repo.language), label: repo.language!),
                    if (repo.license != null && repo.license!.isNotEmpty)
                      _MetricChip(icon: Icons.gavel_rounded, iconColor: palette.inkMuted, label: repo.license!),
                    if (repo.pushedAt != null && repo.pushedAt!.trim().isNotEmpty)
                      _MetricChip(
                        icon: Icons.update_rounded,
                        iconColor: palette.success,
                        label: '最近活跃 ${formatMaintenancePulse(repo.pushedAt)}',
                      ),
                    _MetricChip(
                      icon: Icons.bug_report_outlined,
                      iconColor: palette.inkMuted,
                      label: 'Open Issues ${formatCompactNumber(repo.openIssues)}',
                    ),
                  ],
                ),

                // Clickable Topics
                if (repo.topics.isNotEmpty) ...[
                  const SizedBox(height: 12),
                  Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: repo.topics
                        .take(8)
                        .map(
                          (t) => ActionChip(
                            visualDensity: VisualDensity.compact,
                            label: Text('#$t', style: const TextStyle(fontSize: 11.5)),
                            onPressed: () async {
                              await recordUserBehavior(
                                ref,
                                repoId: repo.id,
                                eventType: 'topic_fav',
                                topic: t,
                              );
                              if (context.mounted) {
                                ScaffoldMessenger.of(context).showSnackBar(
                                  SnackBar(content: Text('已将 #$t 加入本地兴趣偏好')),
                                );
                              }
                            },
                          ),
                        )
                        .toList(),
                  ),
                ],

                // Per-repo custom tags editor (synced to Preferences & v1 backup)
                const SizedBox(height: 12),
                Row(
                  children: [
                    Icon(Icons.sell_outlined, size: 16, color: palette.accent),
                    const SizedBox(width: 5),
                    Text(
                      '我的自定义标签',
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w700,
                        color: palette.inkPrimary,
                      ),
                    ),
                    const Spacer(),
                    TextButton.icon(
                      style: TextButton.styleFrom(
                        visualDensity: VisualDensity.compact,
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                      ),
                      onPressed: () => _addCustomTag(repoTags),
                      icon: const Icon(Icons.add_rounded, size: 15),
                      label: const Text('添加标签', style: TextStyle(fontSize: 11.5)),
                    ),
                  ],
                ),
                if (repoTags.isEmpty)
                  Text(
                    '暂无自定义标签，点击「添加标签」为项目标记 #待调研 / #生产可用 等个人分类（最多 8 个）',
                    style: TextStyle(fontSize: 11.5, color: palette.inkMuted, height: 1.4),
                  )
                else
                  Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: repoTags
                        .map(
                          (tag) => InputChip(
                            visualDensity: VisualDensity.compact,
                            label: Text('#$tag', style: const TextStyle(fontSize: 11.5)),
                            onDeleted: () => _updateCustomTags(
                              repoTags.where((t) => t.toLowerCase() != tag.toLowerCase()).toList(),
                            ),
                            deleteIcon: const Icon(Icons.close_rounded, size: 14),
                          ),
                        )
                        .toList(),
                  ),

                // Action Bar: Real Star, Read Later, Collection, Note, Copy Agent Install Prompt
                const SizedBox(height: 16),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 6),
                    child: Row(
                      children: [
                        Expanded(
                          child: _QuickActionButton(
                            icon: starred ? Icons.star_rounded : Icons.star_outline_rounded,
                            color: starred ? const Color(0xFFF59E0B) : palette.inkSecondary,
                            label: starred ? '已 Star' : 'Star',
                            onTap: () async {
                              HapticFeedback.mediumImpact();
                              try {
                                await ref.read(starredIdsProvider.notifier).toggleStar(repo);
                              } catch (e) {
                                if (context.mounted) {
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    SnackBar(content: Text('GitHub Star 同步失败：$e')),
                                  );
                                }
                              }
                            },
                          ),
                        ),
                        Expanded(
                          child: _QuickActionButton(
                            icon: isReadLater ? Icons.bookmark_rounded : Icons.bookmark_border_rounded,
                            color: isReadLater ? palette.accent : palette.inkSecondary,
                            label: isReadLater ? '已稍后读' : '稍后读',
                            onTap: () {
                              HapticFeedback.lightImpact();
                              ref.read(readLaterIdsProvider.notifier).toggle(repo);
                            },
                          ),
                        ),
                        Expanded(
                          child: _QuickActionButton(
                            icon: Icons.folder_copy_outlined,
                            color: palette.inkSecondary,
                            label: '收藏夹',
                            onTap: _openCollectionPicker,
                          ),
                        ),
                        Expanded(
                          child: _QuickActionButton(
                            icon: _noteText.isNotEmpty ? Icons.edit_note_rounded : Icons.note_add_outlined,
                            color: _noteText.isNotEmpty ? palette.success : palette.inkSecondary,
                            label: '笔记',
                            onTap: _openNoteEditor,
                          ),
                        ),
                        Expanded(
                          child: _QuickActionButton(
                            icon: Icons.smart_toy_outlined,
                            color: palette.accent,
                            label: 'Agent提示',
                            onTap: () {
                              Clipboard.setData(ClipboardData(text: _buildAgentInstallPrompt(repo)));
                              HapticFeedback.lightImpact();
                              ScaffoldMessenger.of(context).showSnackBar(
                                const SnackBar(content: Text('已复制「Agent 安装提示词」，可直接粘贴给编程 Agent')),
                              );
                            },
                          ),
                        ),
                      ],
                    ),
                  ),
                ),

                // AI Quick Interpretation Card (zero-cost if cloud briefing already exists)
                const SizedBox(height: 14),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Icon(Icons.auto_awesome_rounded, size: 17, color: palette.accent),
                            const SizedBox(width: 6),
                            Text(
                              'AI 快速解读',
                              style: TextStyle(
                                fontSize: 14,
                                fontWeight: FontWeight.w700,
                                color: palette.inkPrimary,
                              ),
                            ),
                            const Spacer(),
                            if (repo.aiEnriched && _aiQuickBrief == null)
                              Text('云端摘要 · 0 消耗', style: TextStyle(fontSize: 11, color: palette.success)),
                          ],
                        ),
                        const SizedBox(height: 8),
                        if (_aiQuickBrief != null)
                          Text(
                            _aiQuickBrief!,
                            style: TextStyle(fontSize: 13, color: palette.inkSecondary, height: 1.55),
                          )
                        else if (repo.aiEnriched && (repo.painPoint.isNotEmpty || repo.highlights.isNotEmpty)) ...[
                          if (repo.painPoint.isNotEmpty)
                            Text(
                              repo.painPoint,
                              style: TextStyle(fontSize: 13, color: palette.inkSecondary, height: 1.5),
                            ),
                          if (repo.highlights.isNotEmpty) ...[
                            const SizedBox(height: 8),
                            Wrap(
                              spacing: 6,
                              runSpacing: 6,
                              children: repo.highlights
                                  .map(
                                    (h) => Chip(
                                      visualDensity: VisualDensity.compact,
                                      label: Text('✦ $h', style: const TextStyle(fontSize: 11.5)),
                                    ),
                                  )
                                  .toList(),
                            ),
                          ],
                        ] else ...[
                          Text(
                            '该仓库尚未生成中文摘要，可按需调用你的 AI 模型一键速览。',
                            style: TextStyle(fontSize: 12.5, color: palette.inkMuted),
                          ),
                          const SizedBox(height: 8),
                          FilledButton.tonalIcon(
                            onPressed: _loadingAiBrief ? null : _generateAiQuickBrief,
                            icon: _loadingAiBrief
                                ? const SizedBox(
                                    width: 14,
                                    height: 14,
                                    child: CircularProgressIndicator(strokeWidth: 2),
                                  )
                                : const Icon(Icons.auto_awesome_rounded, size: 15),
                            label: const Text('按需 AI 速览'),
                          ),
                        ],
                      ],
                    ),
                  ),
                ),

                // Private note preview if exists
                if (_noteText.isNotEmpty) ...[
                  const SizedBox(height: 12),
                  Card(
                    child: ListTile(
                      leading: Icon(Icons.sticky_note_2_outlined, color: palette.success),
                      title: const Text('我的私密笔记', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                      subtitle: Text(_noteText, maxLines: 3, overflow: TextOverflow.ellipsis),
                      onTap: _openNoteEditor,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
      bottomNavigationBar: Container(
        decoration: BoxDecoration(
          color: palette.canvas,
          border: Border(top: BorderSide(color: palette.cardBorder)),
        ),
        child: SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
            child: SizedBox(
              width: double.infinity,
              height: 50,
              child: FilledButton.icon(
                style: FilledButton.styleFrom(
                  shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                ),
                onPressed: () => context.push('/reader', extra: repo),
                icon: const Icon(Icons.menu_book_rounded),
                label: const Text(
                  '沉浸阅读 README',
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _MetricChip extends StatelessWidget {
  final IconData icon;
  final Color iconColor;
  final String label;

  const _MetricChip({
    required this.icon,
    required this.iconColor,
    required this.label,
  });

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
      decoration: BoxDecoration(
        color: palette.card,
        borderRadius: BorderRadius.circular(9),
        border: Border.all(color: palette.cardBorder),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 13.5, color: iconColor),
          const SizedBox(width: 5),
          Text(
            label,
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w600,
              color: palette.inkPrimary,
            ),
          ),
        ],
      ),
    );
  }
}

class _QuickActionButton extends StatelessWidget {
  final IconData icon;
  final Color color;
  final String label;
  final VoidCallback onTap;

  const _QuickActionButton({
    required this.icon,
    required this.color,
    required this.label,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return InkWell(
      borderRadius: BorderRadius.circular(10),
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 22, color: color),
            const SizedBox(height: 3),
            Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, color: palette.inkSecondary),
            ),
          ],
        ),
      ),
    );
  }
}

class _NoteEditorSheet extends StatefulWidget {
  final String initialText;
  final Future<void> Function(String text) onSave;

  const _NoteEditorSheet({
    required this.initialText,
    required this.onSave,
  });

  @override
  State<_NoteEditorSheet> createState() => _NoteEditorSheetState();
}

class _NoteEditorSheetState extends State<_NoteEditorSheet> {
  late final TextEditingController _ctrl;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _ctrl = TextEditingController(text: widget.initialText);
  }

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.fromLTRB(18, 6, 18, MediaQuery.of(context).viewInsets.bottom + 20),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('本地私密笔记（仅存于本机 SQLite）', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700)),
            const SizedBox(height: 10),
            TextField(
              controller: _ctrl,
              maxLines: 6,
              decoration: const InputDecoration(
                hintText: '记录使用灵感、部署踩坑或改造想法（支持 Markdown）…',
              ),
            ),
            const SizedBox(height: 12),
            FilledButton(
              onPressed: _saving
                  ? null
                  : () async {
                      setState(() => _saving = true);
                      final cleaned = _ctrl.text.trim();
                      try {
                        await widget.onSave(cleaned);
                        if (!context.mounted) return;
                        Navigator.pop(context, cleaned);
                      } finally {
                        if (mounted) setState(() => _saving = false);
                      }
                    },
              child: const Text('保存笔记'),
            ),
          ],
        ),
      ),
    );
  }
}

class _CollectionPickerSheet extends StatefulWidget {
  final List<UserCollection> initialCollections;
  final Future<String> Function(int id, String name) onPickCollection;
  final Future<List<UserCollection>> Function(String name) onCreateCollection;

  const _CollectionPickerSheet({
    required this.initialCollections,
    required this.onPickCollection,
    required this.onCreateCollection,
  });

  @override
  State<_CollectionPickerSheet> createState() => _CollectionPickerSheetState();
}

class _CollectionPickerSheetState extends State<_CollectionPickerSheet> {
  final _newNameCtrl = TextEditingController();
  late List<UserCollection> _collections;
  bool _creating = false;

  @override
  void initState() {
    super.initState();
    _collections = List<UserCollection>.from(widget.initialCollections);
  }

  @override
  void dispose() {
    _newNameCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final maxHeight = MediaQuery.of(context).size.height * 0.72;
    return ConstrainedBox(
      constraints: BoxConstraints(maxHeight: maxHeight),
      child: Padding(
        padding: EdgeInsets.fromLTRB(18, 6, 18, MediaQuery.of(context).viewInsets.bottom + 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text('加入本地收藏夹（与 GitHub Star 清晰分离）', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700)),
            const SizedBox(height: 10),
            if (_collections.isEmpty)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 12),
                child: Text('还没有本地分组，下面直接新建一个吧'),
              )
            else
              Flexible(
                child: ListView.builder(
                  shrinkWrap: true,
                  itemCount: _collections.length,
                  itemBuilder: (_, idx) {
                    final c = _collections[idx];
                    return ListTile(
                      dense: true,
                      leading: const Icon(Icons.folder_outlined),
                      title: Text(c.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                      onTap: () async {
                        final picked = await widget.onPickCollection(c.id, c.name);
                        if (!context.mounted) return;
                        Navigator.pop(context, picked);
                      },
                    );
                  },
                ),
              ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: _newNameCtrl,
                    decoration: const InputDecoration(
                      hintText: '新建分组名（如：周末折腾）',
                      isDense: true,
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                FilledButton(
                  onPressed: _creating
                      ? null
                      : () async {
                          final name = _newNameCtrl.text.trim();
                          if (name.isEmpty) return;
                          setState(() => _creating = true);
                          try {
                            final next = await widget.onCreateCollection(name);
                            if (!mounted) return;
                            _newNameCtrl.clear();
                            setState(() {
                              _collections = next;
                              _creating = false;
                            });
                          } catch (_) {
                            if (mounted) setState(() => _creating = false);
                          }
                        },
                  child: const Text('新建'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _FullScreenGalleryPage extends StatefulWidget {
  final List<String> urls;
  final int initialIndex;

  const _FullScreenGalleryPage({
    required this.urls,
    required this.initialIndex,
  });

  @override
  State<_FullScreenGalleryPage> createState() => _FullScreenGalleryPageState();
}

class _FullScreenGalleryPageState extends State<_FullScreenGalleryPage> {
  late final PageController _pageController;
  late int _currentIndex;

  @override
  void initState() {
    super.initState();
    _currentIndex = widget.initialIndex.clamp(0, widget.urls.length - 1);
    _pageController = PageController(initialPage: _currentIndex);
  }

  @override
  void dispose() {
    _pageController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Text('${_currentIndex + 1} / ${widget.urls.length}'),
      ),
      body: PhotoViewGallery.builder(
        itemCount: widget.urls.length,
        pageController: _pageController,
        onPageChanged: (idx) => setState(() => _currentIndex = idx),
        loadingBuilder: (_, _) => const Center(
          child: CircularProgressIndicator(color: Colors.white),
        ),
        builder: (_, idx) => PhotoViewGalleryPageOptions(
          imageProvider: CachedNetworkImageProvider(widget.urls[idx]),
          minScale: PhotoViewComputedScale.contained,
          maxScale: PhotoViewComputedScale.covered * 2.5,
          errorBuilder: (_, _, _) => const Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.broken_image_outlined, size: 48, color: Colors.white54),
                SizedBox(height: 8),
                Text('图片加载失败', style: TextStyle(color: Colors.white70)),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
