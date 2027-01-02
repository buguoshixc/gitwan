import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:markdown/markdown.dart' as md;

import '../../../core/providers/app_providers.dart';
import '../../../core/theme/app_theme.dart';
import '../../../domain/models/repo_item.dart';

enum LicenseFriendliness { permissive, weakCopyleft, copyleft, unknown }

({String label, LicenseFriendliness level}) evaluateLicense(String? rawLicense) {
  final lic = (rawLicense ?? '').trim().toUpperCase();
  if (lic.isEmpty || lic == 'NONE' || lic == 'NOASSERTION') {
    return (label: '未声明协议', level: LicenseFriendliness.unknown);
  }
  if (lic.contains('MIT') ||
      lic.contains('APACHE') ||
      lic.contains('BSD') ||
      lic.contains('ISC') ||
      lic.contains('UNLICENSE') ||
      lic.contains('CC0') ||
      lic.contains('ZLIB') ||
      lic.contains('BSL')) {
    return (label: '商用友好', level: LicenseFriendliness.permissive);
  }
  if (lic.contains('MPL') || lic.contains('LGPL') || lic.contains('EPL')) {
    return (label: '弱传染开源', level: LicenseFriendliness.weakCopyleft);
  }
  if (lic.contains('GPL') || lic.contains('AGPL') || lic.contains('SSPL')) {
    return (label: '强传染/注意商用', level: LicenseFriendliness.copyleft);
  }
  return (label: rawLicense!.trim(), level: LicenseFriendliness.unknown);
}

String buildCompareMarkdownTable(List<RepoItem> repos) {
  if (repos.isEmpty) return '';
  String esc(String s) => s.replaceAll('|', '\\|').replaceAll('\n', ' ').trim();
  final headers = ['对比维度', ...repos.map((r) => '[${esc(r.id)}](${r.htmlUrl})')];
  final sep = List.filled(headers.length, '---');
  final rows = <List<String>>[
    ['一句话定位', ...repos.map((r) => esc(r.displayTitle))],
    ['Stars', ...repos.map((r) => '★ ${formatCompactNumber(r.stars)}')],
    ['24h 飙升', ...repos.map((r) => r.starsDelta24h > 0 ? '+${r.starsDelta24h}' : '—')],
    ['Forks', ...repos.map((r) => formatCompactNumber(r.forks))],
    ['主语言', ...repos.map((r) => esc(r.language ?? '未知'))],
    ['最近活跃', ...repos.map((r) => formatMaintenancePulse(r.pushedAt))],
    ['Open Issues', ...repos.map((r) => formatCompactNumber(r.openIssues))],
    [
      '开源协议',
      ...repos.map((r) {
        final ev = evaluateLicense(r.license);
        return '${esc(r.license ?? '未声明')} (${ev.label})';
      }),
    ],
    ['解决痛点', ...repos.map((r) => esc(r.painPoint.isNotEmpty ? r.painPoint : '—'))],
    [
      '核心亮点',
      ...repos.map((r) => esc(r.highlights.isNotEmpty ? r.highlights.join('；') : '—')),
    ],
    ['核心标签', ...repos.map((r) => r.topics.take(4).map((t) => '#$t').join(' '))],
  ];

  final buf = StringBuffer()
    ..writeln('| ${headers.join(' | ')} |')
    ..writeln('| ${sep.join(' | ')} |');
  for (final row in rows) {
    buf.writeln('| ${row.join(' | ')} |');
  }
  return buf.toString();
}

Future<void> showRepoCompareSheet(BuildContext context) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    builder: (_) => const RepoCompareSheet(),
  );
}

class RepoCompareSheet extends ConsumerStatefulWidget {
  const RepoCompareSheet({super.key});

  @override
  ConsumerState<RepoCompareSheet> createState() => _RepoCompareSheetState();
}

class _RepoCompareSheetState extends ConsumerState<RepoCompareSheet> {
  String? _aiAdvice;
  bool _loadingAi = false;

  Future<void> _askAiComparison(List<RepoItem> repos) async {
    if (repos.length < 2 || _loadingAi) return;
    setState(() => _loadingAi = true);
    try {
      final ai = ref.read(aiClientProvider);
      final summary = repos
          .map(
            (r) =>
                '- ${r.id} (★${r.stars}, +${r.starsDelta24h}/24h, Forks:${r.forks}, Lang:${r.language ?? '未知'}, License:${r.license ?? '未声明'}, Topics:${r.topics.take(5).join(',')}): ${r.desc}',
          )
          .join('\n');
      final res = await ai.complete(
        systemPrompt:
            '你是资深开源技术选型架构师。请对比以下开源项目，用简明中文输出：1) 各自核心优势与定位差异；2) 协议/社区成熟度提示；3) 不同研发场景下的明确选型建议（总字数不超过 320 字）。',
        userPrompt: summary,
      );
      if (!mounted) return;
      setState(() {
        _aiAdvice = res.content;
        _loadingAi = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _loadingAi = false);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('AI 选型建议生成失败：$e')),
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final repos = ref.watch(compareReposProvider);
    final maxStars = repos.fold<int>(0, (m, r) => r.stars > m ? r.stars : m);
    final maxDelta = repos.fold<int>(0, (m, r) => r.starsDelta24h > m ? r.starsDelta24h : m);

    final topicFrequency = <String, int>{};
    for (final repo in repos) {
      final seenTopics = <String>{};
      for (final raw in repo.topics) {
        final t = raw.trim().toLowerCase();
        if (t.isEmpty || !seenTopics.add(t)) continue;
        topicFrequency[t] = (topicFrequency[t] ?? 0) + 1;
      }
    }
    final sharedTopics = <String>[
      for (final e in topicFrequency.entries)
        if (e.value >= 2) e.key,
    ]..sort();
    final sharedSet = sharedTopics.toSet();
    final uniqueTopicsById = <String, List<String>>{};
    for (final repo in repos) {
      final seen = <String>{};
      final unique = <String>[];
      for (final raw in repo.topics) {
        final t = raw.trim().toLowerCase();
        if (t.isEmpty || sharedSet.contains(t) || !seen.add(t)) continue;
        unique.add(t);
        if (unique.length >= 6) break;
      }
      uniqueTopicsById[repo.id] = unique;
    }
    final aiSheet = MarkdownStyleSheet(
      p: TextStyle(fontSize: 12.5, height: 1.55, color: palette.inkPrimary),
      strong: TextStyle(fontWeight: FontWeight.w700, color: palette.inkPrimary),
      a: TextStyle(color: palette.accent),
      code: TextStyle(
        fontFamily: 'monospace',
        fontSize: 11.5,
        backgroundColor: palette.chipBg,
        color: palette.accent,
      ),
      listBullet: TextStyle(fontSize: 12.5, color: palette.inkSecondary),
    );
    String? freshestPushId;
    var freshestPushMs = 0;
    for (final repo in repos) {
      final parsed = DateTime.tryParse(repo.pushedAt ?? '');
      if (parsed != null) {
        final ms = parsed.millisecondsSinceEpoch;
        if (ms > freshestPushMs) {
          freshestPushMs = ms;
          freshestPushId = repo.id;
        }
      }
    }

    return SizedBox(
      height: MediaQuery.of(context).size.height * 0.84,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 12, 8),
            child: Row(
              children: [
                Icon(Icons.compare_arrows_rounded, color: palette.accent, size: 20),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    '项目对比台 (${repos.length}/${CompareReposNotifier.maxRepos})',
                    style: TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w800,
                      color: palette.inkPrimary,
                    ),
                  ),
                ),
                if (repos.isNotEmpty)
                  TextButton(
                    onPressed: () {
                      ref.read(compareReposProvider.notifier).clear();
                      Navigator.pop(context);
                    },
                    child: Text('清空', style: TextStyle(color: palette.danger)),
                  ),
              ],
            ),
          ),
          if (repos.isEmpty)
            Expanded(
              child: Center(
                child: Text(
                  '请在发现卡片或项目详情页点击「对比」按钮，选择 2~4 个仓库横向选型',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: palette.inkMuted, fontSize: 13),
                ),
              ),
            )
          else
            Expanded(
              child: ListView(
                padding: const EdgeInsets.fromLTRB(14, 4, 14, 24),
                children: [
                  if (sharedTopics.isNotEmpty) ...[
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                      decoration: BoxDecoration(
                        color: palette.accentSoft,
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Text(
                        '共同技术标签：${sharedTopics.map((t) => '#$t').join('  ')}',
                        style: TextStyle(
                          fontSize: 11.5,
                          fontWeight: FontWeight.w600,
                          color: palette.accent,
                        ),
                      ),
                    ),
                    const SizedBox(height: 10),
                  ],

                  // Horizontal side-by-side matrix cards
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: repos.map((repo) {
                        final lic = evaluateLicense(repo.license);
                        final licColor = switch (lic.level) {
                          LicenseFriendliness.permissive => palette.success,
                          LicenseFriendliness.weakCopyleft => const Color(0xFFD97706),
                          LicenseFriendliness.copyleft => palette.danger,
                          LicenseFriendliness.unknown => palette.inkMuted,
                        };
                        final isTopStars = maxStars > 0 && repo.stars == maxStars;
                        final isTopDelta = maxDelta > 0 && repo.starsDelta24h == maxDelta;

                        return Container(
                          width: 240,
                          margin: const EdgeInsets.only(right: 10),
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: palette.card,
                            borderRadius: BorderRadius.circular(14),
                            border: Border.all(color: palette.cardBorder),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Expanded(
                                    child: GestureDetector(
                                      onTap: () {
                                        Navigator.pop(context);
                                        context.push('/repo', extra: repo);
                                      },
                                      child: Text(
                                        repo.id,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: TextStyle(
                                          fontFamily: 'monospace',
                                          fontSize: 12,
                                          fontWeight: FontWeight.w800,
                                          color: palette.accent,
                                        ),
                                      ),
                                    ),
                                  ),
                                  InkWell(
                                    onTap: () => ref.read(compareReposProvider.notifier).remove(repo.id),
                                    child: Icon(Icons.close_rounded, size: 16, color: palette.inkMuted),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 6),
                              Text(
                                repo.displayTitle,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 12.5,
                                  fontWeight: FontWeight.w600,
                                  color: palette.inkPrimary,
                                ),
                              ),
                              const Divider(height: 18),
                              _MetricRow(
                                label: 'Stars',
                                value: '★ ${formatCompactNumber(repo.stars)}',
                                highlight: isTopStars,
                                accent: palette.accent,
                              ),
                              _MetricRow(
                                label: '24h 飙升',
                                value: repo.starsDelta24h > 0 ? '+${repo.starsDelta24h}' : '—',
                                highlight: isTopDelta,
                                accent: palette.success,
                              ),
                              _MetricRow(
                                label: 'Forks',
                                value: formatCompactNumber(repo.forks),
                              ),
                              _MetricRow(
                                label: '主语言',
                                value: repo.language ?? '未知',
                              ),
                              _MetricRow(
                                label: '最近活跃',
                                value: formatMaintenancePulse(repo.pushedAt),
                                highlight: repos.length > 1 && freshestPushId == repo.id,
                                accent: palette.success,
                              ),
                              _MetricRow(
                                label: 'Open Issues',
                                value: formatCompactNumber(repo.openIssues),
                              ),
                              const SizedBox(height: 6),
                              Container(
                                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                                decoration: BoxDecoration(
                                  color: licColor.withValues(alpha: 0.14),
                                  borderRadius: BorderRadius.circular(6),
                                ),
                                child: Text(
                                  '${repo.license ?? '未声明'} · ${lic.label}',
                                  style: TextStyle(
                                    fontSize: 10.5,
                                    fontWeight: FontWeight.w700,
                                    color: licColor,
                                  ),
                                ),
                              ),
                              if ((uniqueTopicsById[repo.id] ?? const []).isNotEmpty) ...[
                                const SizedBox(height: 8),
                                Text(
                                  '独有标签',
                                  style: TextStyle(fontSize: 10.5, color: palette.inkMuted),
                                ),
                                const SizedBox(height: 3),
                                Wrap(
                                  spacing: 4,
                                  runSpacing: 4,
                                  children: (uniqueTopicsById[repo.id] ?? const [])
                                      .map(
                                        (t) => Container(
                                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                                          decoration: BoxDecoration(
                                            color: palette.chipBg,
                                            borderRadius: BorderRadius.circular(5),
                                          ),
                                          child: Text(
                                            '#$t',
                                            style: TextStyle(fontSize: 10, color: palette.inkSecondary),
                                          ),
                                        ),
                                      )
                                      .toList(),
                                ),
                              ],
                              if (repo.painPoint.trim().isNotEmpty) ...[
                                const SizedBox(height: 8),
                                Text(
                                  '痛点：${repo.painPoint.trim()}',
                                  style: TextStyle(fontSize: 11.5, color: palette.inkSecondary, height: 1.4),
                                ),
                              ],
                              if (repo.highlights.isNotEmpty) ...[
                                const SizedBox(height: 6),
                                ...repo.highlights.take(3).map(
                                      (h) => Padding(
                                        padding: const EdgeInsets.only(bottom: 2),
                                        child: Text(
                                          '✦ $h',
                                          style: TextStyle(fontSize: 11.5, color: palette.inkPrimary),
                                        ),
                                      ),
                                    ),
                              ],
                            ],
                          ),
                        );
                      }).toList(),
                    ),
                  ),

                  const SizedBox(height: 14),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: () {
                            final md = buildCompareMarkdownTable(repos);
                            Clipboard.setData(ClipboardData(text: md));
                            ScaffoldMessenger.of(context).showSnackBar(
                              const SnackBar(content: Text('已复制 Markdown 对比矩阵表')),
                            );
                          },
                          icon: const Icon(Icons.copy_all_rounded, size: 16),
                          label: const Text('复制 Markdown 表'),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: FilledButton.icon(
                          onPressed: repos.length < 2 || _loadingAi ? null : () => _askAiComparison(repos),
                          icon: _loadingAi
                              ? SizedBox(
                                  width: 14,
                                  height: 14,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: palette.onAccent,
                                  ),
                                )
                              : const Icon(Icons.auto_awesome_rounded, size: 16),
                          label: Text(_loadingAi ? '分析中…' : 'AI 选型建议'),
                        ),
                      ),
                    ],
                  ),

                  if (_aiAdvice != null && _aiAdvice!.isNotEmpty) ...[
                    const SizedBox(height: 12),
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: palette.accentSoft,
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(color: palette.accent.withValues(alpha: 0.3)),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Icon(Icons.auto_awesome_rounded, size: 15, color: palette.accent),
                              const SizedBox(width: 6),
                              Text(
                                'AI 选型决策建议',
                                style: TextStyle(
                                  fontSize: 12.5,
                                  fontWeight: FontWeight.w800,
                                  color: palette.accent,
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 6),
                          MarkdownBody(
                            data: _aiAdvice!,
                            selectable: true,
                            fitContent: false,
                            extensionSet: md.ExtensionSet.gitHubFlavored,
                            styleSheet: aiSheet,
                          ),
                        ],
                      ),
                    ),
                  ],
                ],
              ),
            ),
        ],
      ),
    );
  }
}

class _MetricRow extends StatelessWidget {
  const _MetricRow({
    required this.label,
    required this.value,
    this.highlight = false,
    this.accent,
  });

  final String label;
  final String value;
  final bool highlight;
  final Color? accent;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2.5),
      child: Row(
        children: [
          Text(label, style: TextStyle(fontSize: 11, color: palette.inkMuted)),
          const Spacer(),
          Text(
            value,
            style: TextStyle(
              fontSize: 11.5,
              fontFamily: 'monospace',
              fontWeight: highlight ? FontWeight.w800 : FontWeight.w600,
              color: highlight ? (accent ?? palette.accent) : palette.inkPrimary,
            ),
          ),
        ],
      ),
    );
  }
}
