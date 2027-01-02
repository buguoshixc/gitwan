import 'package:cached_network_image/cached_network_image.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/dio_client.dart';
import '../../../core/providers/app_providers.dart';
import '../../../core/theme/app_theme.dart';
import '../../../domain/models/repo_item.dart';
import 'geek_poster_card.dart';

/// Dual-column masonry discovery card implementing DESIGN_BLUEPRINT Section 6:
/// - Constrained cover ratio [0.78 ~ 1.25]
/// - Top-right frosted pill: ★ stars + language dot
/// - Strictly restrained bottom area: 2-line title, max 2 tags, author + quick Star
class RepoMasonryCard extends ConsumerStatefulWidget {
  final RepoItem repo;
  final VoidCallback onTap;
  final void Function(String topic)? onTopicTap;
  final bool enableHero;

  const RepoMasonryCard({
    super.key,
    required this.repo,
    required this.onTap,
    this.onTopicTap,
    this.enableHero = true,
  });

  @override
  ConsumerState<RepoMasonryCard> createState() => _RepoMasonryCardState();
}

class _RepoMasonryCardState extends ConsumerState<RepoMasonryCard> {
  bool _isStarring = false;

  @override
  Widget build(BuildContext context) {
    final repo = widget.repo;
    final palette = context.palette;
    final isStarred = ref.watch(starredIdsProvider.select((s) => s.contains(repo.id)));
    final inCompare = ref.watch(
      compareReposProvider.select(
        (list) => list.any((r) => r.id.toLowerCase() == repo.id.toLowerCase()),
      ),
    );
    final imageProxy = ref.watch(settingsProvider.select((s) => s.imageProxyTemplate));
    final isRealtimeRaw = repo.isRealtimeSearch && !repo.aiEnriched;

    final coverUrl = repo.hasCoverImage
        ? rewriteImageUrl(repo.images.first, imageProxy)
        : null;

    final visibleTags = <String>[
      if (repo.reFeatured) '热度再起',
      ...repo.topics.take(2),
    ].take(2).toList();

    final coverWidget = AspectRatio(
      aspectRatio: isRealtimeRaw ? 1.18 : repo.clampedAspectRatio,
      child: Stack(
        fit: StackFit.expand,
        children: [
          if (coverUrl != null)
            CachedNetworkImage(
              imageUrl: coverUrl,
              fit: BoxFit.cover,
              memCacheWidth: 540,
              placeholder: (_, _) => Container(
                color: palette.chipBg,
                child: Center(
                  child: SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: palette.inkMuted,
                    ),
                  ),
                ),
              ),
              errorWidget: (_, _, _) => GeekPosterCard(repo: repo),
            )
          else
            GeekPosterCard(repo: repo),

          // Top badges row: prevents left badge and right pill from colliding on narrow cards
          Positioned(
            top: 8,
            left: 8,
            right: 8,
            child: Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                if (isRealtimeRaw || repo.starsDelta24h >= 100) ...[
                  Expanded(
                    child: Align(
                      alignment: Alignment.centerLeft,
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 3),
                        decoration: BoxDecoration(
                          color: Colors.black.withValues(alpha: 0.56),
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Text(
                          isRealtimeRaw ? '原仓' : '+${formatCompactNumber(repo.starsDelta24h)}/日',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 9.5,
                            color: Colors.white,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 4),
                ],
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3.5),
                  decoration: BoxDecoration(
                    color: Colors.black.withValues(alpha: 0.58),
                    borderRadius: BorderRadius.circular(99),
                    border: Border.all(
                      color: Colors.white.withValues(alpha: 0.16),
                      width: 0.6,
                    ),
                  ),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(Icons.star_rounded, size: 12, color: Color(0xFFFBBF24)),
                      const SizedBox(width: 2.5),
                      Text(
                        formatCompactNumber(repo.stars),
                        style: const TextStyle(
                          fontSize: 10.5,
                          fontWeight: FontWeight.w700,
                          color: Colors.white,
                        ),
                      ),
                      if (repo.language != null && repo.language!.isNotEmpty) ...[
                        const SizedBox(width: 5),
                        Container(
                          width: 6.5,
                          height: 6.5,
                          decoration: BoxDecoration(
                            color: AppTheme.languageColor(repo.language),
                            shape: BoxShape.circle,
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
    );

    return Material(
      color: palette.card,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: BorderSide(color: palette.cardBorder, width: 1),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: widget.onTap,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            // Cover image or dynamic geek poster
            if (widget.enableHero)
              Hero(
                tag: 'repo-cover-${repo.id}',
                child: coverWidget,
              )
            else
              coverWidget,

            // Bottom content (restrained 3-layer geek typography)
            Padding(
              padding: const EdgeInsets.fromLTRB(10, 9, 10, 10),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    isRealtimeRaw
                        ? (repo.desc.isNotEmpty ? repo.desc : repo.id)
                        : repo.displayTitle,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 13.2,
                      fontWeight: FontWeight.w700,
                      color: palette.inkPrimary,
                      height: 1.32,
                    ),
                  ),
                  if (repo.aiRecommendReason != null && repo.aiRecommendReason!.isNotEmpty) ...[
                    const SizedBox(height: 5),
                    Text(
                      'AI: ${repo.aiRecommendReason}',
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 11,
                        color: palette.accent,
                        height: 1.25,
                      ),
                    ),
                  ],
                  if (visibleTags.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Wrap(
                      spacing: 5,
                      runSpacing: 4,
                      children: visibleTags
                          .map(
                            (tag) => GestureDetector(
                              onTap: widget.onTopicTap != null ? () => widget.onTopicTap!(tag) : null,
                              child: Container(
                                padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                decoration: BoxDecoration(
                                  color: tag == '热度再起' ? palette.accentSoft : palette.chipBg,
                                  borderRadius: BorderRadius.circular(6),
                                ),
                                child: Text(
                                  tag == '热度再起' ? '🔥 热度再起' : '#$tag',
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontSize: 10,
                                    fontWeight: FontWeight.w600,
                                    color: tag == '热度再起' ? palette.accent : palette.inkMuted,
                                  ),
                                ),
                              ),
                            ),
                          )
                          .toList(),
                    ),
                  ],
                  const SizedBox(height: 8),
                  Row(
                    children: [
                      ClipOval(
                        child: repo.avatarUrl.isNotEmpty
                            ? CachedNetworkImage(
                                imageUrl: rewriteImageUrl(repo.avatarUrl, imageProxy),
                                width: 17,
                                height: 17,
                                memCacheWidth: 64,
                                fit: BoxFit.cover,
                                errorWidget: (_, _, _) => CircleAvatar(
                                  radius: 8.5,
                                  backgroundColor: palette.chipBg,
                                  child: Text(
                                    repo.owner.isNotEmpty ? repo.owner[0].toUpperCase() : 'G',
                                    style: TextStyle(fontSize: 9, color: palette.inkMuted),
                                  ),
                                ),
                              )
                            : CircleAvatar(
                                radius: 8.5,
                                backgroundColor: palette.chipBg,
                                child: Text(
                                  repo.owner.isNotEmpty ? repo.owner[0].toUpperCase() : 'G',
                                  style: TextStyle(fontSize: 9, color: palette.inkMuted),
                                ),
                              ),
                      ),
                      const SizedBox(width: 5),
                      Expanded(
                        child: Text(
                          repo.owner,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 11,
                            color: palette.inkMuted,
                            fontWeight: FontWeight.w500,
                          ),
                        ),
                      ),
                      Semantics(
                        button: true,
                        selected: inCompare,
                        label: inCompare ? '移出对比' : '加入对比',
                        child: SizedBox(
                          width: 40,
                          height: 40,
                          child: InkWell(
                            borderRadius: BorderRadius.circular(20),
                            onTap: () {
                              HapticFeedback.lightImpact();
                              final added = ref.read(compareReposProvider.notifier).toggle(repo);
                              if (added == null) {
                                if (context.mounted) {
                                  ScaffoldMessenger.of(context).showSnackBar(
                                    const SnackBar(content: Text('对比台最多同时对比 4 个仓库')),
                                  );
                                }
                              }
                            },
                            child: Icon(
                              Icons.compare_arrows_rounded,
                              size: 18,
                              color: inCompare ? palette.accent : palette.inkMuted,
                            ),
                          ),
                        ),
                      ),
                      InkWell(
                        borderRadius: BorderRadius.circular(20),
                        onTap: _isStarring
                            ? null
                            : () async {
                                HapticFeedback.lightImpact();
                                setState(() => _isStarring = true);
                                try {
                                  await ref.read(starredIdsProvider.notifier).toggleStar(repo);
                                } catch (e) {
                                  if (context.mounted) {
                                    ScaffoldMessenger.of(context).showSnackBar(
                                      SnackBar(content: Text('Star 同步失败：$e')),
                                    );
                                  }
                                } finally {
                                  if (mounted) {
                                    setState(() => _isStarring = false);
                                  }
                                }
                              },
                        child: SizedBox(
                          width: 36,
                          height: 40,
                          child: Center(
                            child: AnimatedSwitcher(
                              duration: const Duration(milliseconds: 180),
                              transitionBuilder: (child, anim) =>
                                  ScaleTransition(scale: anim, child: child),
                              child: Icon(
                                isStarred ? Icons.star_rounded : Icons.star_outline_rounded,
                                key: ValueKey(isStarred),
                                size: 18,
                                color: isStarred ? const Color(0xFFF59E0B) : palette.inkMuted,
                              ),
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
