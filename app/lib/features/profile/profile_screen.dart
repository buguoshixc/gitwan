import 'package:cached_network_image/cached_network_image.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/config/app_config.dart';
import '../../core/network/dio_client.dart';
import '../../core/providers/app_providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/models/repo_item.dart';
import '../shared/widgets/quick_search_sheet.dart';

class ProfileScreen extends ConsumerStatefulWidget {
  const ProfileScreen({super.key});

  @override
  ConsumerState<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends ConsumerState<ProfileScreen> {
  bool _profileExpanded = true;
  bool _syncing = false;

  Future<void> _openDeviceFlowDialog() async {
    final success = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (_) => const _DeviceFlowLoginDialog(),
    );
    if (success == true && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('GitHub 设备码登录成功！')),
      );
    }
  }

  Future<void> _openPatLoginDialog() async {
    final scopeMsg = await showDialog<String>(
      context: context,
      builder: (_) => const _PatLoginDialog(),
    );
    if (scopeMsg != null && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(scopeMsg)));
    }
  }

  Future<void> _syncStarsAndFollowing() async {
    if (_syncing) return;
    setState(() => _syncing = true);
    try {
      final err = await ref.read(authProvider.notifier).syncStarsAndFollowing();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(err == null ? '已同步最新 GitHub Stars 与关注列表' : '同步失败：$err'),
        ),
      );
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('同步失败：$e')),
      );
    } finally {
      if (mounted) setState(() => _syncing = false);
    }
  }

  Future<void> _confirmSignOut() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('退出 GitHub 账号？'),
        content: const Text('退出后将清除本机加密存储的登录 Token 及同步的 Star/关注状态，并切回游客模式。'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: ctx.palette.danger),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('确认退出'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    await ref.read(authProvider.notifier).signOut();
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('已退出 GitHub 账号')),
      );
    }
  }

  Future<void> _openRepoListSheet({
    required String title,
    required Future<List<RepoItem>> Function() loader,
    String emptyHint = '暂无内容',
    Future<void> Function(RepoItem repo)? onRemoveItem,
    Future<void> Function()? onClearAll,
    String clearAllLabel = '清空全部',
  }) async {
    var future = loader();
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => DraggableScrollableSheet(
          expand: false,
          initialChildSize: 0.72,
          maxChildSize: 0.92,
          builder: (_, scrollCtrl) => FutureBuilder<List<RepoItem>>(
            future: future,
            builder: (ctx, snap) {
              final palette = ctx.palette;
              final repos = snap.data ?? const [];
              return Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(18, 4, 12, 10),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            '$title (${repos.length})',
                            style: const TextStyle(fontSize: 15.5, fontWeight: FontWeight.w800),
                          ),
                        ),
                        if (onClearAll != null && repos.isNotEmpty)
                          TextButton(
                            onPressed: () async {
                              await onClearAll();
                              setSheetState(() => future = loader());
                            },
                            child: Text(clearAllLabel, style: TextStyle(color: palette.danger, fontSize: 12)),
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
                                    '加载失败：${snap.error}',
                                    textAlign: TextAlign.center,
                                    style: TextStyle(color: palette.danger, fontSize: 12.5),
                                  ),
                                ),
                              )
                            : repos.isEmpty
                                ? Center(child: Text(emptyHint))
                                : ListView.builder(
                                    controller: scrollCtrl,
                                    itemCount: repos.length,
                                    itemBuilder: (_, idx) {
                                      final r = repos[idx];
                                      return ListTile(
                                        title: Text(r.displayTitle, maxLines: 1, overflow: TextOverflow.ellipsis),
                                        subtitle: Text('${r.id} · ★ ${formatCompactNumber(r.stars)}'),
                                        trailing: onRemoveItem != null
                                            ? IconButton(
                                                tooltip: '移除',
                                                icon: Icon(Icons.delete_outline_rounded, size: 18, color: palette.danger),
                                                onPressed: () async {
                                                  await onRemoveItem(r);
                                                  setSheetState(() => future = loader());
                                                },
                                              )
                                            : const Icon(Icons.chevron_right_rounded),
                                        onTap: () {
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
      ),
    );
  }

  Future<void> _openCollectionsSheet() async {
    final db = ref.read(appDatabaseProvider);
    var collections = await db.listCollections();
    if (!mounted) return;
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Padding(
                padding: EdgeInsets.fromLTRB(18, 4, 18, 10),
                child: Text('本地收藏夹（独立于 GitHub Stars）', style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800)),
              ),
              if (collections.isEmpty)
                const Padding(
                  padding: EdgeInsets.all(24),
                  child: Text('暂未创建本地收藏夹，在任意项目详情页点击「收藏夹」即可新建'),
                )
              else
                Flexible(
                  child: ListView.builder(
                    shrinkWrap: true,
                    itemCount: collections.length,
                    itemBuilder: (_, i) {
                      final col = collections[i];
                      return ListTile(
                        leading: const Icon(Icons.folder_rounded),
                        title: Text(col.name),
                        trailing: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            IconButton(
                              tooltip: '删除收藏夹',
                              icon: Icon(Icons.delete_outline_rounded, size: 18, color: ctx.palette.danger),
                              onPressed: () async {
                                await db.deleteCollection(col.id);
                                collections = await db.listCollections();
                                setSheetState(() {});
                              },
                            ),
                            const Icon(Icons.chevron_right_rounded),
                          ],
                        ),
                        onTap: () {
                          Navigator.pop(ctx);
                          _openRepoListSheet(
                            title: '收藏夹 · ${col.name}',
                            onRemoveItem: (r) => db.removeRepoFromCollection(r.id, col.id),
                            loader: () async {
                              final ids = await db.getCollectionRepoIds(col.id);
                              return db.getCachedReposByIds(ids);
                            },
                          );
                        },
                      );
                    },
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _openHiddenReposSheet() async {
    final db = ref.read(appDatabaseProvider);
    var hiddenIds = (await db.getHiddenRepoIds()).toList()..sort();
    if (!mounted) return;
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setSheetState) => SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 4, 12, 10),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        '已隐藏仓库 (${hiddenIds.length})',
                        style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w800),
                      ),
                    ),
                    if (hiddenIds.isNotEmpty)
                      TextButton(
                        onPressed: () async {
                          await ref.read(hiddenRepoIdsProvider.notifier).clearAll();
                          hiddenIds = [];
                          setSheetState(() {});
                        },
                        child: Text('全部恢复', style: TextStyle(color: ctx.palette.accent, fontSize: 12)),
                      ),
                  ],
                ),
              ),
              if (hiddenIds.isEmpty)
                const Padding(
                  padding: EdgeInsets.all(24),
                  child: Text('暂无已隐藏的仓库，可在项目详情页点击右上角眼睛图标隐藏不感兴趣的项目。'),
                )
              else
                Flexible(
                  child: ListView.builder(
                    shrinkWrap: true,
                    itemCount: hiddenIds.length,
                    itemBuilder: (_, i) {
                      final rid = hiddenIds[i];
                      return ListTile(
                        leading: const Icon(Icons.visibility_off_outlined, size: 18),
                        title: Text(rid, style: const TextStyle(fontFamily: 'monospace', fontSize: 13)),
                        trailing: TextButton(
                          onPressed: () async {
                            await ref.read(hiddenRepoIdsProvider.notifier).unhide(rid);
                            hiddenIds = (await db.getHiddenRepoIds()).toList()..sort();
                            setSheetState(() {});
                          },
                          child: const Text('恢复展示'),
                        ),
                      );
                    },
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  Future<void> _openNotesSheet() async {
    final db = ref.read(appDatabaseProvider);
    final notes = await db.listNotes();
    if (!mounted) return;
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(18, 4, 18, 10),
              child: Text('我的私密笔记 (${notes.length})', style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w800)),
            ),
            if (notes.isEmpty)
              const Padding(
                padding: EdgeInsets.all(24),
                child: Text('还没有项目笔记，在详情页点击「笔记」记录灵感与踩坑'),
              )
            else
              Flexible(
                child: ListView.builder(
                  shrinkWrap: true,
                  itemCount: notes.length,
                  itemBuilder: (_, i) {
                    final n = notes[i];
                    return ListTile(
                      leading: const Icon(Icons.edit_note_rounded),
                      title: Text(n.repoId, style: const TextStyle(fontFamily: 'monospace', fontSize: 13)),
                      subtitle: Text(n.content, maxLines: 2, overflow: TextOverflow.ellipsis),
                      onTap: () async {
                        final repo = await db.getCachedRepo(n.repoId);
                        if (ctx.mounted) Navigator.pop(ctx);
                        if (!mounted) return;
                        if (repo != null) {
                          context.push('/repo', extra: repo);
                        } else {
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(content: Text('本地缓存中未找到 ${n.repoId} 详情，请在发现页搜索重新打开')),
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

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final auth = ref.watch(authProvider);
    final rateLimit = ref.watch(rateLimitProvider);
    final starredCount = ref.watch(starredIdsProvider).length;
    final readLaterCount = ref.watch(readLaterIdsProvider).length;
    final interestAsync = ref.watch(interestProfileProvider);
    final settings = ref.watch(settingsProvider);

    return Scaffold(
      appBar: AppBar(
        title: const Text('我的'),
        actions: [
          IconButton(
            tooltip: '全局速查 (⌘K)',
            icon: const Icon(Icons.manage_search_rounded),
            onPressed: () => showQuickSearchSheet(context),
          ),
          IconButton(
            tooltip: '设置',
            icon: const Icon(Icons.settings_outlined),
            onPressed: () => context.push('/settings'),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(14, 8, 14, 32),
        children: [
          // GitHub Account Card + API Rate Limit Bar
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      ClipOval(
                        child: auth.user?.avatarUrl.isNotEmpty == true
                            ? CachedNetworkImage(
                                imageUrl: rewriteImageUrl(
                                  auth.user!.avatarUrl,
                                  settings.imageProxyTemplate,
                                ),
                                width: 52,
                                height: 52,
                                memCacheWidth: 128,
                                fit: BoxFit.cover,
                                errorWidget: (_, _, _) => CircleAvatar(
                                  radius: 26,
                                  backgroundColor: palette.accentSoft,
                                  child: Icon(Icons.person_outline_rounded, color: palette.accent, size: 28),
                                ),
                              )
                            : CircleAvatar(
                                radius: 26,
                                backgroundColor: palette.accentSoft,
                                child: Icon(Icons.person_outline_rounded, color: palette.accent, size: 28),
                              ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              auth.isLoggedIn ? auth.user!.name : '游客模式（免登录可刷静态池）',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 15.5,
                                fontWeight: FontWeight.w800,
                                color: palette.inkPrimary,
                              ),
                            ),
                            const SizedBox(height: 2),
                            Text(
                              auth.isLoggedIn
                                  ? '@${auth.user!.login} · ${auth.authMethod == 'device_flow' ? 'Device Flow' : 'PAT'} 已同步'
                                  : '登录 GitHub 解除 API 限流并同步真实 Star / Release 雷达',
                              style: TextStyle(fontSize: 12, color: palette.inkMuted),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                  if (auth.error != null && auth.error!.isNotEmpty) ...[
                    const SizedBox(height: 10),
                    Container(
                      width: double.infinity,
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                      decoration: BoxDecoration(
                        color: palette.danger.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(8),
                        border: Border.all(color: palette.danger.withValues(alpha: 0.3)),
                      ),
                      child: Row(
                        children: [
                          Icon(Icons.warning_amber_rounded, size: 16, color: palette.danger),
                          const SizedBox(width: 6),
                          Expanded(
                            child: Text(
                              auth.error!,
                              style: TextStyle(fontSize: 11.5, color: palette.danger),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                  const SizedBox(height: 12),
                  if (auth.isLoggedIn) ...[
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: _syncing ? null : _syncStarsAndFollowing,
                            icon: _syncing
                                ? const SizedBox(
                                    width: 14,
                                    height: 14,
                                    child: CircularProgressIndicator(strokeWidth: 2),
                                  )
                                : const Icon(Icons.sync_rounded, size: 16),
                            label: Text(_syncing ? '同步中…' : '同步 Stars'),
                          ),
                        ),
                        const SizedBox(width: 8),
                        OutlinedButton(
                          onPressed: _syncing ? null : _confirmSignOut,
                          child: const Text('退出'),
                        ),
                      ],
                    ),
                  ] else ...[
                    Row(
                      children: [
                        Expanded(
                          child: FilledButton.icon(
                            onPressed: _openDeviceFlowDialog,
                            icon: const Icon(Icons.devices_rounded, size: 16),
                            label: const Text('设备码登录'),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: _openPatLoginDialog,
                            icon: const Icon(Icons.key_rounded, size: 16),
                            label: const Text('PAT 令牌登录'),
                          ),
                        ),
                      ],
                    ),
                  ],
                  if (rateLimit != null) ...[
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Text(
                          'GitHub API 剩余配额',
                          style: TextStyle(fontSize: 11.5, color: palette.inkMuted),
                        ),
                        const Spacer(),
                        Text(
                          '${rateLimit.remaining} / ${rateLimit.limit}',
                          style: TextStyle(
                            fontSize: 11.5,
                            fontFamily: 'monospace',
                            fontWeight: FontWeight.w700,
                            color: rateLimit.ratio < 0.15 ? palette.danger : palette.inkSecondary,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 5),
                    LinearProgressIndicator(
                      value: rateLimit.ratio,
                      minHeight: 5,
                      borderRadius: BorderRadius.circular(99),
                    ),
                  ],
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),

          // Quick Entry Grid (Stars | Read Later | Collections | Notes | History)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: GridView.count(
                crossAxisCount: 3,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                childAspectRatio: 1.15,
                children: [
                  _QuickGridTile(
                    icon: Icons.star_rounded,
                    color: const Color(0xFFF59E0B),
                    label: 'GitHub Stars',
                    badge: '$starredCount',
                    onTap: () => _openRepoListSheet(
                      title: 'GitHub Stars',
                      emptyHint: '暂无已同步的 Star 仓库',
                      loader: () async {
                        final db = ref.read(appDatabaseProvider);
                        final ids = (await db.getStarredIds()).toList();
                        return db.getCachedReposByIds(ids);
                      },
                    ),
                  ),
                  _QuickGridTile(
                    icon: Icons.bookmark_rounded,
                    color: palette.accent,
                    label: '稍后阅读',
                    badge: '$readLaterCount',
                    onTap: () => _openRepoListSheet(
                      title: '稍后阅读',
                      emptyHint: '暂未加入稍后阅读项目',
                      loader: () async {
                        final db = ref.read(appDatabaseProvider);
                        final ids = await db.getReadLaterRepoIds();
                        return db.getCachedReposByIds(ids);
                      },
                    ),
                  ),
                  _QuickGridTile(
                    icon: Icons.offline_pin_rounded,
                    color: palette.success,
                    label: '离线 README',
                    onTap: () {
                      final db = ref.read(appDatabaseProvider);
                      _openRepoListSheet(
                        title: '已缓存离线 README',
                        emptyHint: '暂未离线缓存 README',
                        clearAllLabel: '清空全部',
                        onRemoveItem: (r) => db.removeOfflineReadme(r.id),
                        onClearAll: () => db.clearOfflineReadmes(),
                        loader: () async {
                          final rows = await db.listOfflineReadmes();
                          return db.getCachedReposByIds(rows.map((e) => e.repoId).toList());
                        },
                      );
                    },
                  ),
                  _QuickGridTile(
                    icon: Icons.folder_copy_rounded,
                    color: Colors.indigo,
                    label: '本地收藏夹',
                    onTap: _openCollectionsSheet,
                  ),
                  _QuickGridTile(
                    icon: Icons.edit_note_rounded,
                    color: Colors.teal,
                    label: '我的笔记',
                    onTap: _openNotesSheet,
                  ),
                  _QuickGridTile(
                    icon: Icons.history_rounded,
                    color: palette.inkMuted,
                    label: '浏览历史',
                    onTap: () => _openRepoListSheet(
                      title: '最近浏览历史',
                      emptyHint: '暂无浏览记录',
                      clearAllLabel: '清空历史',
                      onClearAll: () => ref.read(appDatabaseProvider).clearBrowsingHistory(),
                      loader: () async {
                        final db = ref.read(appDatabaseProvider);
                        final ids = await db.getRecentViewedRepoIds();
                        return db.getCachedReposByIds(ids);
                      },
                    ),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),

          // Hidden Repos Manager ("不感兴趣" 恢复管理)
          Builder(
            builder: (ctx) {
              final hiddenCount = ref.watch(hiddenRepoIdsProvider.select((s) => s.length));
              return Card(
                child: ListTile(
                  leading: Icon(Icons.visibility_off_outlined, color: palette.inkSecondary),
                  title: const Text('已隐藏仓库管理', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
                  subtitle: Text(
                    hiddenCount > 0 ? '已隐藏 $hiddenCount 个不感兴趣的项目，点击可随时恢复' : '暂无已隐藏项目',
                    style: TextStyle(fontSize: 11.5, color: palette.inkMuted),
                  ),
                  trailing: const Icon(Icons.chevron_right_rounded),
                  onTap: _openHiddenReposSheet,
                ),
              );
            },
          ),
          const SizedBox(height: 12),

          // Explainable Local Interest Profile (Expandable, transparent evidence, 1-tap remove/restore)
          Card(
            child: Column(
              children: [
                ListTile(
                  leading: Icon(Icons.psychology_alt_rounded, color: palette.accent),
                  title: const Text('我的本地兴趣画像（透明可解释）', style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
                  subtitle: Text(
                    settings.trackingEnabled
                        ? '7 天半衰期衰减 · 全部存本机 SQLite，绝不上传'
                        : '已暂停行为采集（仅使用已有权重）',
                    style: TextStyle(fontSize: 11.5, color: palette.inkMuted),
                  ),
                  trailing: Icon(_profileExpanded ? Icons.expand_less : Icons.expand_more),
                  onTap: () => setState(() => _profileExpanded = !_profileExpanded),
                ),
                if (_profileExpanded)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(14, 0, 14, 14),
                    child: interestAsync.when(
                      loading: () => const Padding(
                        padding: EdgeInsets.all(12),
                        child: CircularProgressIndicator(),
                      ),
                      error: (e, _) => Text('加载画像失败：$e'),
                      data: (items) {
                        if (items.isEmpty) {
                          return Padding(
                            padding: const EdgeInsets.symmetric(vertical: 10),
                            child: Text(
                              '暂无兴趣证据。Star、稍后读、收藏标签或深度阅读同类主题 ≥2 个项目后，这里会透明展示每条权重来源。',
                              style: TextStyle(fontSize: 12, color: palette.inkMuted),
                            ),
                          );
                        }
                        return Column(
                          children: items.take(12).map((ev) {
                            return Container(
                              margin: const EdgeInsets.only(bottom: 8),
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                              decoration: BoxDecoration(
                                color: ev.isBlocked ? palette.chipBg.withValues(alpha: 0.5) : palette.chipBg,
                                borderRadius: BorderRadius.circular(10),
                              ),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Column(
                                      crossAxisAlignment: CrossAxisAlignment.start,
                                      children: [
                                        Row(
                                          children: [
                                            Flexible(
                                              child: Text(
                                                '#${ev.topic}',
                                                maxLines: 1,
                                                overflow: TextOverflow.ellipsis,
                                                style: TextStyle(
                                                  fontSize: 13,
                                                  fontWeight: FontWeight.w700,
                                                  decoration: ev.isBlocked ? TextDecoration.lineThrough : null,
                                                  color: ev.isBlocked ? palette.inkMuted : palette.inkPrimary,
                                                ),
                                              ),
                                            ),
                                            const SizedBox(width: 8),
                                            Text(
                                              '权重 ${ev.weight.toStringAsFixed(1)} · ${ev.evidenceCount} 条证据',
                                              style: TextStyle(fontSize: 11, color: palette.inkMuted),
                                            ),
                                          ],
                                        ),
                                        const SizedBox(height: 2),
                                        Text(
                                          ev.sourceRepos.isEmpty
                                              ? ev.summaryReason
                                              : '${ev.summaryReason}（${ev.sourceRepos.take(2).join(', ')}）',
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: TextStyle(fontSize: 11, color: palette.inkSecondary),
                                        ),
                                      ],
                                    ),
                                  ),
                                  TextButton(
                                    onPressed: () async {
                                      final blocked = List<String>.from(settings.blockedInterestTopics);
                                      if (ev.isBlocked) {
                                        blocked.remove(ev.topic);
                                      } else if (!blocked.contains(ev.topic)) {
                                        blocked.add(ev.topic);
                                      }
                                      await ref
                                          .read(settingsProvider.notifier)
                                          .update((s) => s.copyWith(blockedInterestTopics: blocked));
                                      ref.invalidate(interestProfileProvider);
                                    },
                                    child: Text(ev.isBlocked ? '恢复' : '移除'),
                                  ),
                                ],
                              ),
                            );
                          }).toList(),
                        );
                      },
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 12),

          // Settings shortcut card
          Card(
            child: Column(
              children: [
                ListTile(
                  leading: Icon(Icons.palette_outlined, color: palette.accent),
                  title: const Text('主题外观与阅读设置'),
                  subtitle: Text('当前：${settings.appTheme.label} · 阅读器：${settings.readerTheme.label}'),
                  trailing: const Icon(Icons.chevron_right_rounded),
                  onTap: () => context.push('/settings'),
                ),
                const Divider(height: 1),
                ListTile(
                  leading: Icon(Icons.auto_awesome_outlined, color: palette.accent),
                  title: const Text('AI 模型配置中心与预算'),
                  subtitle: Text('${settings.aiModel} · 今日已用 ${settings.effectiveUsedTokensToday} / ${settings.aiDailyTokenBudget} Tokens'),
                  trailing: const Icon(Icons.chevron_right_rounded),
                  onTap: () => context.push('/settings'),
                ),
                const Divider(height: 1),
                ListTile(
                  leading: Icon(Icons.dns_outlined, color: palette.accent),
                  title: const Text('网络加速、数据源与隐私控制'),
                  subtitle: Text(
                    settings.customFeedUrl.isNotEmpty
                        ? '自定义源：${settings.customFeedUrl}'
                        : '多源自动回退（GitHub Pages ↔ jsDelivr）',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: const Icon(Icons.chevron_right_rounded),
                  onTap: () => context.push('/settings'),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _QuickGridTile extends StatelessWidget {
  final IconData icon;
  final Color color;
  final String label;
  final String? badge;
  final VoidCallback onTap;

  const _QuickGridTile({
    required this.icon,
    required this.color,
    required this.label,
    this.badge,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return InkWell(
      borderRadius: BorderRadius.circular(10),
      onTap: onTap,
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Stack(
            clipBehavior: Clip.none,
            children: [
              Icon(icon, color: color, size: 26),
              if (badge != null && badge != '0')
                Positioned(
                  top: -5,
                  right: -12,
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                    decoration: BoxDecoration(
                      color: palette.accent,
                      borderRadius: BorderRadius.circular(99),
                    ),
                    child: Text(
                      badge!,
                      style: TextStyle(fontSize: 9.5, color: palette.onAccent, fontWeight: FontWeight.w700),
                    ),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: palette.inkSecondary),
          ),
        ],
      ),
    );
  }
}

class _DeviceFlowLoginDialog extends ConsumerStatefulWidget {
  const _DeviceFlowLoginDialog();

  @override
  ConsumerState<_DeviceFlowLoginDialog> createState() => _DeviceFlowLoginDialogState();
}

class _DeviceFlowLoginDialogState extends ConsumerState<_DeviceFlowLoginDialog> {
  String _statusText = '正在向 GitHub 申请设备授权码…';
  String? _userCode;
  String? _verificationUri;
  String? _errorMsg;
  bool _cancelled = false;

  @override
  void initState() {
    super.initState();
    Future.microtask(_runDeviceFlow);
  }

  @override
  void dispose() {
    _cancelled = true;
    super.dispose();
  }

  Future<void> _runDeviceFlow() async {
    final gh = ref.read(githubApiProvider);
    try {
      final dc = await gh.requestDeviceCode();
      if (_cancelled || !mounted) return;
      setState(() {
        _userCode = dc.userCode;
        _verificationUri = dc.verificationUri;
        _statusText = '请复制上方 8 位设备码并前往 GitHub 完成授权，授权后本窗口自动登录。';
      });

      var intervalSec = dc.interval < 5 ? 5 : dc.interval;
      final deadline = DateTime.now().add(Duration(seconds: dc.expiresIn));
      while (!_cancelled && mounted && DateTime.now().isBefore(deadline)) {
        await Future<void>.delayed(Duration(seconds: intervalSec));
        if (_cancelled || !mounted) return;
        final poll = await gh.pollDeviceAccessTokenResult(
          clientId: AppConfig.githubOAuthClientId,
          deviceCode: dc.deviceCode,
        );
        if (_cancelled || !mounted) return;
        final token = poll.accessToken;
        if (token != null && token.isNotEmpty) {
          setState(() => _statusText = '授权成功，正在加密保存并同步 Stars…');
          await ref.read(authProvider.notifier).signInWithToken(
                token,
                method: 'device_flow',
              );
          if (!_cancelled && mounted) {
            Navigator.pop(context, true);
          }
          return;
        }
        if (poll.isSlowDown) {
          final serverInterval = poll.intervalSeconds;
          intervalSec = (serverInterval != null && serverInterval > intervalSec)
              ? serverInterval
              : intervalSec + 5;
        }
      }

      if (!_cancelled && mounted) {
        setState(() => _errorMsg = '设备授权码已过期，请关闭后重新发起授权。');
      }
    } catch (e) {
      if (!_cancelled && mounted) {
        setState(() => _errorMsg = '$e');
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AlertDialog(
      title: const Text('GitHub 设备码登录'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (_userCode != null) ...[
              Container(
                width: double.infinity,
                padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 16),
                decoration: BoxDecoration(
                  color: palette.accentSoft,
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: palette.accent.withValues(alpha: 0.35)),
                ),
                child: SelectableText(
                  _userCode!,
                  textAlign: TextAlign.center,
                  style: TextStyle(
                    fontSize: 26,
                    fontFamily: 'monospace',
                    fontWeight: FontWeight.w800,
                    letterSpacing: 3,
                    color: palette.accent,
                  ),
                ),
              ),
              const SizedBox(height: 12),
              FilledButton.icon(
                onPressed: () async {
                  await Clipboard.setData(ClipboardData(text: _userCode!));
                  HapticFeedback.mediumImpact();
                  final uri = Uri.tryParse(_verificationUri ?? 'https://github.com/login/device');
                  if (uri != null) {
                    await launchUrl(uri, mode: LaunchMode.externalApplication);
                  }
                },
                icon: const Icon(Icons.open_in_browser_rounded, size: 18),
                label: const Text('复制并前往 GitHub 授权'),
              ),
              const SizedBox(height: 10),
            ] else if (_errorMsg == null)
              const Padding(
                padding: EdgeInsets.all(16),
                child: CircularProgressIndicator(),
              ),
            Text(
              _errorMsg ?? _statusText,
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 12.5,
                color: _errorMsg != null ? palette.danger : palette.inkSecondary,
              ),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () {
            _cancelled = true;
            Navigator.pop(context, false);
          },
          child: const Text('取消'),
        ),
      ],
    );
  }
}

class _PatLoginDialog extends ConsumerStatefulWidget {
  const _PatLoginDialog();

  @override
  ConsumerState<_PatLoginDialog> createState() => _PatLoginDialogState();
}

class _PatLoginDialogState extends ConsumerState<_PatLoginDialog> {
  final _ctrl = TextEditingController();
  bool _submitting = false;
  bool _obscure = true;
  String? _err;

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (_ctrl.text.trim().isEmpty) {
      setState(() => _err = '请输入有效的 GitHub Personal Access Token');
      return;
    }
    setState(() {
      _submitting = true;
      _err = null;
    });
    try {
      await ref.read(authProvider.notifier).signInWithToken(
            _ctrl.text,
            method: 'pat',
          );
      if (!mounted) return;
      final scopes = ref.read(authProvider).scopes;
      final scopeMsg = scopes.isEmpty
          ? 'PAT 登录成功（Fine-grained Token）'
          : 'PAT 登录成功 · 权限：${scopes.join(', ')}';
      Navigator.pop(context, scopeMsg);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _submitting = false;
        _err = '$e';
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return AlertDialog(
      title: const Text('使用 Personal Access Token 登录'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              '支持 Classic PAT（建议勾选 public_repo, read:user, user:follow）或 Fine-grained PAT。Token 将通过系统安全存储加密保存。',
              style: TextStyle(fontSize: 12),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _ctrl,
              obscureText: _obscure,
              onSubmitted: (_) => _submitting ? null : _submit(),
              decoration: InputDecoration(
                hintText: 'ghp_... 或 github_pat_...',
                isDense: true,
                suffixIcon: IconButton(
                  icon: Icon(_obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined, size: 18),
                  onPressed: () => setState(() => _obscure = !_obscure),
                ),
              ),
            ),
            if (_err != null) ...[
              const SizedBox(height: 8),
              Text(_err!, style: TextStyle(fontSize: 12, color: palette.danger)),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: _submitting ? null : () => Navigator.pop(context),
          child: const Text('取消'),
        ),
        FilledButton(
          onPressed: _submitting ? null : _submit,
          child: _submitting
              ? SizedBox(
                  width: 14,
                  height: 14,
                  child: CircularProgressIndicator(strokeWidth: 2, color: palette.onAccent),
                )
              : const Text('校验并登录'),
        ),
      ],
    );
  }
}
