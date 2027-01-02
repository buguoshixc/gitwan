import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_staggered_grid_view/flutter_staggered_grid_view.dart';
import 'package:go_router/go_router.dart';

import '../../core/config/app_config.dart';
import '../../core/providers/app_providers.dart';
import '../../core/theme/app_theme.dart';
import '../../data/api/ai_client.dart';
import '../../domain/models/repo_item.dart';
import '../../domain/recommender/interest_engine.dart';
import '../shared/widgets/repo_compare_sheet.dart';
import '../shared/widgets/repo_masonry_card.dart';
import '../shared/widgets/quick_search_sheet.dart';

class DiscoverScreen extends ConsumerStatefulWidget {
  const DiscoverScreen({super.key});

  @override
  ConsumerState<DiscoverScreen> createState() => _DiscoverScreenState();
}

class _DiscoverScreenState extends ConsumerState<DiscoverScreen> {
  final _searchController = TextEditingController();
  final _scrollController = ScrollController();

  String _selectedChannel = 'recommend'; // recommend | trending | stackId | custom:<id>
  String _sortMode = 'default'; // default | delta | stars
  String _languageFilter = 'all';
  String _licenseFilter = 'all'; // all | permissive | copyleft
  bool _visualOnly = false;
  bool _hideRead = false;
  bool _aiExploreMode = false;
  bool _isLoading = true;
  bool _isTranslatingBatch = false;
  String? _error;
  String? _activeSearchQuery;
  String? _statusNotice;

  /// Top batch (freshly fetched on "换一批") and previous batch separated by
  /// the 「上次看到这里」 divider per DESIGN_BLUEPRINT Section 3.1.
  List<RepoItem> _topBatch = [];
  List<RepoItem> _previousBatch = [];
  List<RepoItem> _curatedPool = [];
  List<RepoItem> _aiExploreResults = [];
  Set<String> _readRepoIds = {};
  final Set<String> _seenInSession = {};
  int _round = 0;
  int _requestSeq = 0;
  int _searchPage = 1;
  int _customChannelPage = 1;

  @override
  void initState() {
    super.initState();
    Future.microtask(_loadChannelFeed);
    Future.microtask(_loadReadRepoIds);
  }

  Future<void> _loadReadRepoIds() async {
    try {
      final ids = await ref.read(appDatabaseProvider).getReadRepoIds();
      if (mounted) setState(() => _readRepoIds = ids);
    } catch (_) {}
  }

  @override
  void dispose() {
    _searchController.dispose();
    _scrollController.dispose();
    super.dispose();
  }

  /// Deduplicates previous batch against the new [fresh] batch and itself so no
  /// two visible cards ever share the same `Hero(tag: 'repo-cover-${repo.id}')`.
  List<RepoItem> _mergePreviousBatch(List<RepoItem> fresh) {
    final freshIds = fresh.map((e) => e.id.toLowerCase()).toSet();
    final seenPrev = <String>{};
    final merged = <RepoItem>[];
    for (final r in [..._topBatch, ..._previousBatch]) {
      final key = r.id.toLowerCase();
      if (freshIds.contains(key)) continue;
      if (seenPrev.add(key)) {
        merged.add(r);
        if (merged.length >= 40) break;
      }
    }
    return merged;
  }

  Future<void> _loadChannelFeed({bool isShuffle = false, bool forceRefresh = false}) async {
    final seq = ++_requestSeq;
    _loadReadRepoIds();
    setState(() {
      _isLoading = true;
      _error = null;
      _statusNotice = null;
    });

    try {
      final feedApi = ref.read(staticFeedApiProvider);
      final githubApi = ref.read(githubApiProvider);
      final profile = await ref.read(interestProfileProvider.future);
      final followed = ref.read(followedLoginsProvider);
      var channel = _selectedChannel;
      String? notice;
      List<RepoItem> items = [];

      if (channel.startsWith('custom:')) {
        final id = int.tryParse(channel.substring(7));
        final channels = await ref.read(appDatabaseProvider).listCustomChannels();
        final rule = channels.where((c) => c.id == id).firstOrNull;
        if (rule != null) {
          final targetPage = isShuffle ? _customChannelPage + 1 : 1;
          var fetched = await githubApi.searchRepositories(
            rule.buildGitHubQuery(),
            perPage: 24,
            page: targetPage,
          );
          if (fetched.isEmpty && targetPage > 1) {
            _customChannelPage = 1;
            fetched = await githubApi.searchRepositories(
              rule.buildGitHubQuery(),
              perPage: 24,
              page: 1,
            );
          } else {
            _customChannelPage = targetPage;
          }
          items = rule.rankRepos(fetched);
          notice = '自定义频道「${rule.name}」实时检索结果';
        } else {
          // Selected custom channel was deleted; gracefully fall back to recommend
          channel = 'recommend';
          notice = '所选自定义频道已删除，已自动切回推荐流';
        }
      }

      if (channel == 'recommend' || channel == 'trending') {
        try {
          if (_curatedPool.isEmpty || forceRefresh) {
            _curatedPool = await feedApi.fetchRollingCuratedPool(forceRefresh: forceRefresh);
          }
          items = List<RepoItem>.from(_curatedPool);
          if (channel == 'trending') {
            items.sort((a, b) => (b.starsDelta24h * 20 + b.stars).compareTo(a.starsDelta24h * 20 + a.stars));
            if (isShuffle && items.length > 20) {
              final offset = (_round * 20) % items.length;
              items = [...items.sublist(offset), ...items.sublist(0, offset)];
            }
          } else {
            items = InterestEngine.rerank(
              candidates: items,
              profile: profile,
              followedOwners: followed,
              hiddenRepoIds: ref.read(hiddenRepoIdsProvider),
              seenRepoIds: isShuffle ? _seenInSession : const {},
              round: _round,
            );
          }
        } catch (_) {
          // Graceful fallback to live GitHub Search if static data branch not yet populated
          final since = DateTime.now()
              .subtract(const Duration(days: 14))
              .toIso8601String()
              .substring(0, 10);
          final page = isShuffle ? (_round % 5) + 1 : 1;
          items = await githubApi.searchRepositories(
            'created:>$since stars:>50',
            perPage: 24,
            page: page,
          );
          notice = '静态源暂未就绪，已自动切至 GitHub 实时热门（可在设置配置数据源）';
        }
      } else if (!channel.startsWith('custom:')) {
        // Built-in stack channel
        try {
          items = await feedApi.fetchChannel(channel, forceRefresh: forceRefresh);
          items = InterestEngine.rerank(
            candidates: items,
            profile: profile,
            followedOwners: followed,
            hiddenRepoIds: ref.read(hiddenRepoIdsProvider),
            seenRepoIds: isShuffle ? _seenInSession : const {},
            round: _round,
          );
        } catch (_) {
          final page = isShuffle ? (_round % 5) + 1 : 1;
          items = await githubApi.searchRepositories(
            'topic:$channel stars:>50',
            perPage: 24,
            page: page,
          );
          notice = '以下来自 GitHub 实时检索';
        }
      }

      if (!mounted || seq != _requestSeq) return;
      const batchLimit = 20;
      if (isShuffle && _topBatch.isNotEmpty) {
        final topIds = _topBatch.map((e) => e.id.toLowerCase()).toSet();
        final prevIds = _previousBatch.map((e) => e.id.toLowerCase()).toSet();
        var nextBatch = items
            .where((r) => !topIds.contains(r.id.toLowerCase()) && !prevIds.contains(r.id.toLowerCase()))
            .take(batchLimit)
            .toList();
        if (nextBatch.isEmpty) {
          nextBatch = items.where((r) => !topIds.contains(r.id.toLowerCase())).take(batchLimit).toList();
        }
        final fresh = nextBatch.isNotEmpty ? nextBatch : items.take(batchLimit).toList();
        final dedupPrev = _mergePreviousBatch(fresh);
        setState(() {
          _selectedChannel = channel;
          _previousBatch = dedupPrev;
          _topBatch = fresh;
          _statusNotice = notice;
          _seenInSession.addAll(fresh.map((e) => e.id.toLowerCase()));
          _isLoading = false;
        });
      } else {
        final firstBatch = items.take(batchLimit).toList();
        setState(() {
          _selectedChannel = channel;
          _topBatch = firstBatch;
          _previousBatch = [];
          _statusNotice = notice;
          _seenInSession
            ..clear()
            ..addAll(firstBatch.map((e) => e.id.toLowerCase()));
          _isLoading = false;
        });
      }
    } catch (e) {
      if (!mounted || seq != _requestSeq) return;
      setState(() {
        _error = '加载失败：$e';
        _isLoading = false;
      });
    }
  }

  Future<void> _shuffleBatch() async {
    HapticFeedback.selectionClick();
    _round++;
    if (_activeSearchQuery != null) {
      if (_aiExploreMode) {
        await _rotateAiExploreResults();
      } else {
        await _runSearch(_activeSearchQuery!, isNextPage: true);
      }
    } else {
      await _loadChannelFeed(isShuffle: true);
    }
    if (mounted && _scrollController.hasClients) {
      _scrollController.animateTo(
        0,
        duration: const Duration(milliseconds: 280),
        curve: Curves.easeOutCubic,
      );
    }
  }

  Future<void> _rotateAiExploreResults() async {
    if (_aiExploreResults.isEmpty) {
      await _runSearch(_activeSearchQuery!);
      return;
    }
    final len = _aiExploreResults.length;
    final offset = len > 1 ? (_round * 6) % len : 0;
    final rotated = <RepoItem>[
      ..._aiExploreResults.sublist(offset),
      ..._aiExploreResults.sublist(0, offset),
    ];
    final nextTop = rotated.take(6).toList();
    final nextPrev = rotated.skip(6).toList();
    if (!mounted) return;
    setState(() {
      _topBatch = nextTop;
      _previousBatch = nextPrev;
      _statusNotice = len > 6
          ? 'AI 探索结果轮换展示（复用已获取结果，0 额外 Token 消耗）'
          : '已展示全部已获取的 AI 探索结果（0 额外 Token 消耗）';
      _isLoading = false;
    });
  }

  Future<void> _runSearch(String rawInput, {bool isNextPage = false}) async {
    final q = rawInput.trim();
    if (q.isEmpty) {
      _searchPage = 1;
      setState(() {
        _activeSearchQuery = null;
        _statusNotice = null;
      });
      await _loadChannelFeed();
      return;
    }

    final seq = ++_requestSeq;
    final targetPage = isNextPage ? _searchPage + 1 : 1;
    setState(() {
      _activeSearchQuery = q;
      _isLoading = true;
      _error = null;
      _statusNotice = null;
    });

    // Record tag click behavior if searching a #topic
    if (!isNextPage && q.startsWith('#') && q.length > 1) {
      await recordUserBehavior(
        ref,
        repoId: 'search:$q',
        eventType: 'tag_click',
        topic: q.substring(1),
      );
    }

    try {
      final githubApi = ref.read(githubApiProvider);
      if (_aiExploreMode) {
        await _runAiExplore(q, seq);
        return;
      }

      // First match local 60-day curated Chinese pool on page 1, then append GitHub realtime search
      final lower = q.replaceFirst('#', '').toLowerCase();
      final localHits = targetPage == 1
          ? _curatedPool.where((r) {
              if (q.startsWith('#')) {
                return r.topics.any((t) => t.toLowerCase().contains(lower));
              }
              return r.id.toLowerCase().contains(lower) ||
                  r.zhTitle.toLowerCase().contains(lower) ||
                  r.desc.toLowerCase().contains(lower) ||
                  r.topics.any((t) => t.toLowerCase().contains(lower));
            }).toList()
          : const <RepoItem>[];

      final apiQuery = q.startsWith('#') ? 'topic:${q.substring(1)}' : q;
      var remoteHits = await githubApi.searchRepositories(apiQuery, perPage: 20, page: targetPage);
      if (remoteHits.isEmpty && targetPage > 1) {
        _searchPage = 1;
        remoteHits = await githubApi.searchRepositories(apiQuery, perPage: 20, page: 1);
      } else {
        _searchPage = targetPage;
      }

      final localIds = localHits.map((e) => e.id.toLowerCase()).toSet();
      final merged = [
        ...localHits,
        ...remoteHits.where((r) => !localIds.contains(r.id.toLowerCase())),
      ];

      if (!mounted || seq != _requestSeq) return;
      final prevBatch = isNextPage && _topBatch.isNotEmpty ? _mergePreviousBatch(merged) : const <RepoItem>[];
      setState(() {
        _topBatch = merged;
        _previousBatch = prevBatch;
        _statusNotice = remoteHits.isNotEmpty
            ? '以下包含 GitHub 实时检索结果（第 $_searchPage 页 · 原仓极客卡），可按需点右侧按钮批量翻中文'
            : null;
        _isLoading = false;
      });
    } catch (e) {
      if (!mounted || seq != _requestSeq) return;
      setState(() {
        _error = '搜索失败：$e';
        _isLoading = false;
      });
    }
  }

  Future<void> _runAiExplore(String goal, int seq) async {
    final ai = ref.read(aiClientProvider);
    final githubApi = ref.read(githubApiProvider);
    _aiExploreResults = [];
    try {
      final queries = await ai.extractExploreQueries(goal);
      if (!mounted || seq != _requestSeq) return;
      final candidateMap = <String, RepoItem>{};
      for (final q in queries) {
        final found = await githubApi.searchRepositories(q, perPage: 12);
        if (!mounted || seq != _requestSeq) return;
        for (final r in found) {
          candidateMap[r.id.toLowerCase()] = r;
        }
      }
      final candidates = candidateMap.values.toList();
      if (candidates.isEmpty) {
        if (!mounted || seq != _requestSeq) return;
        setState(() {
          _topBatch = [];
          _previousBatch = [];
          _statusNotice = 'AI 检索式 (${queries.join(' / ')}) 未命中仓库，请换个描述试试';
          _isLoading = false;
        });
        return;
      }
      final curated = await ai.curateExploreResults(goal, candidates);
      if (!mounted || seq != _requestSeq) return;
      _aiExploreResults = List<RepoItem>.from(curated);
      setState(() {
        _topBatch = curated.take(6).toList();
        _previousBatch = curated.skip(6).toList();
        _statusNotice = 'AI 自然语言探索 · 检索式：${queries.join(' | ')}';
        _isLoading = false;
      });
    } catch (e) {
      // Smooth degradation to local / standard search per DESIGN_BLUEPRINT Section 5.5
      final originalError = e;
      List<RepoItem> fallback = const [];
      Object? fallbackError;
      try {
        fallback = await githubApi.searchRepositories(goal, perPage: 18);
      } catch (fe) {
        fallbackError = fe;
      }
      if (!mounted || seq != _requestSeq) return;
      final isAiPolicyError =
          originalError is AiNotConfiguredException || originalError is AiBudgetExceededException;
      if (fallback.isEmpty) {
        if (isAiPolicyError) {
          setState(() {
            _error = originalError.toString();
            _statusNotice = originalError.toString();
            _isLoading = false;
          });
          return;
        }
        setState(() {
          _error = fallbackError != null
              ? 'AI 探索与降级检索均失败：$originalError；$fallbackError'
              : 'AI 探索暂不可用（$originalError），降级检索未命中结果';
          _isLoading = false;
        });
        return;
      }
      setState(() {
        _error = null;
        _topBatch = fallback;
        _previousBatch = [];
        _statusNotice = 'AI 暂不可用（$originalError），已平滑降级为 GitHub 实时检索';
        _isLoading = false;
      });
    }
  }

  Future<void> _batchTranslateRealtimeCards() async {
    final targets = _topBatch.where((r) => r.isRealtimeSearch && !r.aiEnriched).toList();
    if (targets.isEmpty) return;

    setState(() => _isTranslatingBatch = true);
    try {
      final translations = await ref.read(aiClientProvider).batchTranslateRepos(targets);
      if (!mounted) return;
      setState(() {
        _topBatch = _topBatch.map((r) {
          final t = translations[r.id.toLowerCase()];
          if (t == null) return r;
          return r.copyWith(
            zhTitle: t.zhTitle,
            painPoint: t.painPoint.isNotEmpty ? t.painPoint : r.painPoint,
            aiEnriched: true,
          );
        }).toList();
        _isTranslatingBatch = false;
      });
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('已通过 AI 翻译 ${translations.length} 个原仓卡片')),
      );
    } catch (e) {
      if (!mounted) return;
      setState(() => _isTranslatingBatch = false);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('AI 批量翻译失败：$e')),
      );
    }
  }

  List<MapEntry<String, int>> _computeAvailableLanguages(Set<String> hiddenIds) {
    final counts = <String, int>{};
    final source = (_activeSearchQuery == null &&
            (_selectedChannel == 'recommend' || _selectedChannel == 'trending') &&
            _curatedPool.isNotEmpty)
        ? _curatedPool
        : [..._topBatch, ..._previousBatch];
    for (final r in source) {
      if (hiddenIds.contains(r.id)) continue;
      final lang = (r.language ?? '').trim();
      if (lang.isEmpty) continue;
      counts[lang] = (counts[lang] ?? 0) + 1;
    }
    final sorted = counts.entries.toList()
      ..sort((a, b) {
        final c = b.value.compareTo(a.value);
        return c != 0 ? c : a.key.compareTo(b.key);
      });
    return sorted.take(6).toList();
  }

  List<RepoItem> _applyViewSortAndFilter(List<RepoItem> list, {bool isTopBatch = false}) {
    final hiddenIds = ref.read(hiddenRepoIdsProvider);
    final useFullCuratedPool = isTopBatch &&
        _activeSearchQuery == null &&
        (_selectedChannel == 'recommend' || _selectedChannel == 'trending') &&
        _curatedPool.isNotEmpty &&
        (_sortMode != 'default' ||
            _visualOnly ||
            _languageFilter != 'all' ||
            _licenseFilter != 'all' ||
            _hideRead);

    var out = (useFullCuratedPool ? _curatedPool : list)
        .where((r) => !hiddenIds.contains(r.id))
        .toList();
    if (_hideRead && _readRepoIds.isNotEmpty) {
      out = out.where((r) => !_readRepoIds.contains(r.id.toLowerCase())).toList();
    }
    if (_languageFilter != 'all') {
      final target = _languageFilter.toLowerCase();
      out = out.where((r) => (r.language ?? '').trim().toLowerCase() == target).toList();
    }
    if (_visualOnly) {
      out = out.where((r) => r.hasCoverImage).toList();
    }
    if (_licenseFilter == 'permissive') {
      out = out
          .where((r) => evaluateLicense(r.license).level == LicenseFriendliness.permissive)
          .toList();
    } else if (_licenseFilter == 'copyleft') {
      out = out.where((r) {
        final level = evaluateLicense(r.license).level;
        return level == LicenseFriendliness.weakCopyleft || level == LicenseFriendliness.copyleft;
      }).toList();
    }
    if (_sortMode == 'delta') {
      out.sort((a, b) {
        final d = b.starsDelta24h.compareTo(a.starsDelta24h);
        return d != 0 ? d : b.stars.compareTo(a.stars);
      });
    } else if (_sortMode == 'stars') {
      out.sort((a, b) => b.stars.compareTo(a.stars));
    }
    final deduped = <RepoItem>[];
    final seen = <String>{};
    for (final r in out) {
      if (seen.add(r.id.toLowerCase())) deduped.add(r);
    }
    return useFullCuratedPool ? deduped.take(36).toList() : deduped;
  }

  void _openRepo(RepoItem repo) {
    recordUserBehavior(ref, repoId: repo.id, eventType: 'open', topic: repo.primaryTopic);
    ref.read(appDatabaseProvider).upsertRepos([repo]);
    final lower = repo.id.toLowerCase();
    if (!_readRepoIds.contains(lower)) {
      setState(() => _readRepoIds = {..._readRepoIds, lower});
    }
    context.push('/repo', extra: repo);
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final customChannels = ref.watch(customChannelsProvider).valueOrNull ?? const [];
    final hasUntranslatedRealtime = _topBatch.any((r) => r.isRealtimeSearch && !r.aiEnriched);
    ref.listen<String?>(requestedDiscoverChannelProvider, (_, next) {
      if (next == null) return;
      Future.microtask(() {
        if (!mounted) return;
        ref.read(requestedDiscoverChannelProvider.notifier).state = null;
        _searchController.clear();
        _round = 0;
        _searchPage = 1;
        _customChannelPage = 1;
        setState(() {
          _activeSearchQuery = null;
          _selectedChannel = next;
        });
        _loadChannelFeed();
      });
    });

    return Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            // Top aggregated search bar + AI Explore toggle
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 10, 12, 6),
              child: Row(
                children: [
                  Expanded(
                    child: SizedBox(
                      height: 42,
                      child: TextField(
                        controller: _searchController,
                        textInputAction: TextInputAction.search,
                        onSubmitted: _runSearch,
                        style: TextStyle(fontSize: 13.5, color: palette.inkPrimary),
                        decoration: InputDecoration(
                          hintText: _aiExploreMode
                              ? 'AI 探索：如“轻量可离线跑的语音转文字工具”'
                              : '搜索开源项目、#topic 标签…',
                          hintStyle: TextStyle(fontSize: 13, color: palette.inkMuted),
                          prefixIcon: Icon(
                            _aiExploreMode ? Icons.auto_awesome_rounded : Icons.search_rounded,
                            size: 19,
                            color: _aiExploreMode ? palette.accent : palette.inkMuted,
                          ),
                          suffixIcon: ValueListenableBuilder<TextEditingValue>(
                            valueListenable: _searchController,
                            builder: (_, value, _) {
                              if (value.text.isEmpty) return const SizedBox.shrink();
                              return IconButton(
                                icon: const Icon(Icons.close_rounded, size: 17),
                                onPressed: () {
                                  _searchController.clear();
                                  _runSearch('');
                                },
                              );
                            },
                          ),
                          contentPadding: const EdgeInsets.symmetric(vertical: 0, horizontal: 12),
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  SizedBox(
                    height: 42,
                    width: 42,
                    child: IconButton(
                      tooltip: '全局速查 (⌘K)',
                      padding: EdgeInsets.zero,
                      onPressed: () => showQuickSearchSheet(context),
                      icon: Icon(Icons.manage_search_rounded, size: 21, color: palette.inkPrimary),
                    ),
                  ),
                  const SizedBox(width: 4),
                  Tooltip(
                    message: '切换 AI 自然语言探索',
                    child: InkWell(
                      borderRadius: BorderRadius.circular(12),
                      onTap: () {
                        HapticFeedback.selectionClick();
                        setState(() => _aiExploreMode = !_aiExploreMode);
                      },
                      child: AnimatedContainer(
                        duration: const Duration(milliseconds: 180),
                        height: 42,
                        padding: const EdgeInsets.symmetric(horizontal: 11),
                        decoration: BoxDecoration(
                          color: _aiExploreMode ? palette.accent : palette.card,
                          borderRadius: BorderRadius.circular(12),
                          border: Border.all(
                            color: _aiExploreMode ? palette.accent : palette.cardBorder,
                          ),
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Icon(
                              Icons.auto_awesome_rounded,
                              size: 16,
                              color: _aiExploreMode ? palette.onAccent : palette.accent,
                            ),
                            const SizedBox(width: 4),
                            Text(
                              'AI找',
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w700,
                                color: _aiExploreMode ? palette.onAccent : palette.inkPrimary,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),

            // Horizontal channel bar
            SizedBox(
              height: 40,
              child: ListView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: 12),
                children: [
                  _ChannelPill(
                    label: '推荐',
                    selected: _selectedChannel == 'recommend' && _activeSearchQuery == null,
                    onTap: () {
                      _searchController.clear();
                      _round = 0;
                      _searchPage = 1;
                      _customChannelPage = 1;
                      setState(() {
                        _activeSearchQuery = null;
                        _selectedChannel = 'recommend';
                      });
                      _loadChannelFeed();
                    },
                  ),
                  _ChannelPill(
                    label: '热榜',
                    icon: Icons.local_fire_department_rounded,
                    selected: _selectedChannel == 'trending' && _activeSearchQuery == null,
                    onTap: () {
                      _searchController.clear();
                      _round = 0;
                      _searchPage = 1;
                      _customChannelPage = 1;
                      setState(() {
                        _activeSearchQuery = null;
                        _selectedChannel = 'trending';
                      });
                      _loadChannelFeed();
                    },
                  ),
                  ...AppConfig.builtInStacks.map(
                    (s) => _ChannelPill(
                      label: s.name,
                      selected: _selectedChannel == s.id && _activeSearchQuery == null,
                      onTap: () {
                        _searchController.clear();
                        _round = 0;
                        _searchPage = 1;
                        _customChannelPage = 1;
                        setState(() {
                          _activeSearchQuery = null;
                          _selectedChannel = s.id;
                        });
                        _loadChannelFeed();
                      },
                    ),
                  ),
                  ...customChannels.map(
                    (c) => _ChannelPill(
                      label: '✦ ${c.name}',
                      selected: _selectedChannel == 'custom:${c.id}' && _activeSearchQuery == null,
                      onTap: () {
                        _searchController.clear();
                        _round = 0;
                        _searchPage = 1;
                        _customChannelPage = 1;
                        setState(() {
                          _activeSearchQuery = null;
                          _selectedChannel = 'custom:${c.id}';
                        });
                        _loadChannelFeed();
                      },
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.only(right: 6, top: 4, bottom: 4),
                    child: ActionChip(
                      label: const Text('+ 自定义', style: TextStyle(fontSize: 12)),
                      visualDensity: VisualDensity.compact,
                      onPressed: () => context.go('/subscribe'),
                    ),
                  ),
                ],
              ),
            ),

            // Quick Sort & Visual Cover Filter Strip (Web parity)
            SizedBox(
              height: 34,
              child: ListView(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: 12),
                children: [
                  for (final opt in const [
                    ('default', '智能推荐'),
                    ('delta', '24h 飙升'),
                    ('stars', 'Star 最高'),
                  ])
                    Padding(
                      padding: const EdgeInsets.only(right: 6, top: 2, bottom: 2),
                      child: ChoiceChip(
                        label: Text(opt.$2, style: const TextStyle(fontSize: 11)),
                        selected: _sortMode == opt.$1,
                        showCheckmark: false,
                        visualDensity: VisualDensity.compact,
                        materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        onSelected: (_) {
                          HapticFeedback.selectionClick();
                          setState(() => _sortMode = opt.$1);
                        },
                      ),
                    ),
                  Padding(
                    padding: const EdgeInsets.only(right: 6, top: 2, bottom: 2),
                    child: FilterChip(
                      label: const Text('仅看实拍', style: TextStyle(fontSize: 11)),
                      selected: _visualOnly,
                      showCheckmark: false,
                      visualDensity: VisualDensity.compact,
                      materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                      avatar: Icon(
                        Icons.image_outlined,
                        size: 13,
                        color: _visualOnly ? palette.accent : palette.inkMuted,
                      ),
                      onSelected: (v) {
                        HapticFeedback.selectionClick();
                        setState(() => _visualOnly = v);
                      },
                    ),
                  ),
                  for (final opt in const [
                    ('all', '全部协议'),
                    ('permissive', '宽松商用'),
                    ('copyleft', 'Copyleft'),
                  ])
                    Padding(
                      padding: const EdgeInsets.only(right: 6, top: 2, bottom: 2),
                      child: ChoiceChip(
                        label: Text(opt.$2, style: const TextStyle(fontSize: 11)),
                        selected: _licenseFilter == opt.$1,
                        showCheckmark: false,
                        visualDensity: VisualDensity.compact,
                        materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        onSelected: (_) {
                          HapticFeedback.selectionClick();
                          setState(() => _licenseFilter = opt.$1);
                        },
                      ),
                    ),
                  Padding(
                    padding: const EdgeInsets.only(right: 6, top: 2, bottom: 2),
                    child: FilterChip(
                      label: const Text('隐藏已读', style: TextStyle(fontSize: 11)),
                      selected: _hideRead,
                      showCheckmark: false,
                      visualDensity: VisualDensity.compact,
                      materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                      avatar: Icon(
                        Icons.visibility_off_outlined,
                        size: 13,
                        color: _hideRead ? palette.accent : palette.inkMuted,
                      ),
                      onSelected: (v) {
                        HapticFeedback.selectionClick();
                        setState(() => _hideRead = v);
                        if (v) _loadReadRepoIds();
                      },
                    ),
                  ),
                  for (final entry in _computeAvailableLanguages(ref.watch(hiddenRepoIdsProvider)))
                    Padding(
                      padding: const EdgeInsets.only(right: 6, top: 2, bottom: 2),
                      child: ChoiceChip(
                        label: Text(
                          '${entry.key} (${entry.value})',
                          style: const TextStyle(fontSize: 11),
                        ),
                        selected: _languageFilter.toLowerCase() == entry.key.toLowerCase(),
                        showCheckmark: false,
                        visualDensity: VisualDensity.compact,
                        materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        onSelected: (selected) {
                          HapticFeedback.selectionClick();
                          setState(() => _languageFilter = selected ? entry.key : 'all');
                        },
                      ),
                    ),
                ],
              ),
            ),

            // Notice banner + Manual "AI 批量翻中文" button for realtime search cards
            if (_statusNotice != null || hasUntranslatedRealtime)
              Container(
                margin: const EdgeInsets.fromLTRB(12, 4, 12, 4),
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
                decoration: BoxDecoration(
                  color: palette.accentSoft,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: palette.accent.withValues(alpha: 0.25)),
                ),
                child: Row(
                  children: [
                    Icon(Icons.info_outline_rounded, size: 15, color: palette.accent),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        _statusNotice ?? '当前为 GitHub 实时检索原仓极客卡',
                        style: TextStyle(fontSize: 11.5, color: palette.inkSecondary),
                      ),
                    ),
                    if (hasUntranslatedRealtime) ...[
                      const SizedBox(width: 8),
                      FilledButton.tonalIcon(
                        style: FilledButton.styleFrom(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                          minimumSize: Size.zero,
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        ),
                        onPressed: _isTranslatingBatch ? null : _batchTranslateRealtimeCards,
                        icon: _isTranslatingBatch
                            ? const SizedBox(
                                width: 12,
                                height: 12,
                                child: CircularProgressIndicator(strokeWidth: 2),
                              )
                            : const Icon(Icons.translate_rounded, size: 14),
                        label: const Text('AI 批量翻中文', style: TextStyle(fontSize: 11)),
                      ),
                    ],
                  ],
                ),
              ),

            // Main Masonry Feed
            Expanded(
              child: RefreshIndicator(
                onRefresh: _shuffleBatch,
                child: _buildFeedBody(palette),
              ),
            ),
          ],
        ),
      ),
      floatingActionButton: Builder(
        builder: (ctx) {
          final compareCount = ref.watch(compareReposProvider.select((list) => list.length));
          final showShuffle = _topBatch.isNotEmpty && !_isLoading;
          if (!showShuffle && compareCount == 0) return const SizedBox.shrink();
          return Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              if (compareCount > 0) ...[
                FloatingActionButton.extended(
                  heroTag: 'discover-compare-fab',
                  backgroundColor: palette.accent,
                  foregroundColor: palette.onAccent,
                  elevation: 3,
                  onPressed: () => showRepoCompareSheet(context),
                  icon: const Icon(Icons.compare_arrows_rounded, size: 18),
                  label: Text('对比台 ($compareCount)', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                ),
                if (showShuffle) const SizedBox(height: 10),
              ],
              if (showShuffle)
                FloatingActionButton.small(
                  heroTag: 'discover-shuffle-fab',
                  tooltip: '换一批',
                  backgroundColor: palette.card,
                  foregroundColor: palette.accent,
                  elevation: 2,
                  onPressed: _shuffleBatch,
                  child: const Icon(Icons.refresh_rounded),
                ),
            ],
          );
        },
      ),
    );
  }

  Widget _buildFeedBody(GitWanPalette palette) {
    if (_isLoading && _topBatch.isEmpty) {
      return const Center(child: CircularProgressIndicator());
    }

    if (_error != null && _topBatch.isEmpty) {
      return ListView(
        padding: const EdgeInsets.all(24),
        children: [
          const SizedBox(height: 60),
          Icon(Icons.cloud_off_rounded, size: 48, color: palette.inkMuted),
          const SizedBox(height: 12),
          Text(
            _error!,
            textAlign: TextAlign.center,
            style: TextStyle(color: palette.inkSecondary, fontSize: 13),
          ),
          const SizedBox(height: 16),
          Center(
            child: FilledButton.icon(
              onPressed: () {
                if (_activeSearchQuery != null) {
                  _runSearch(_activeSearchQuery!);
                } else {
                  _loadChannelFeed(forceRefresh: true);
                }
              },
              icon: const Icon(Icons.refresh_rounded, size: 18),
              label: const Text('重试加载'),
            ),
          ),
        ],
      );
    }

    if (_topBatch.isEmpty) {
      return ListView(
        padding: const EdgeInsets.all(28),
        children: [
          const SizedBox(height: 60),
          Icon(Icons.explore_off_rounded, size: 44, color: palette.inkMuted),
          const SizedBox(height: 10),
          Text(
            '暂无匹配项目，下拉刷新或换个关键词试试',
            textAlign: TextAlign.center,
            style: TextStyle(color: palette.inkMuted),
          ),
        ],
      );
    }

    final visibleTop = _applyViewSortAndFilter(_topBatch, isTopBatch: true);
    final topIds = visibleTop.map((e) => e.id.toLowerCase()).toSet();
    final seenPrevIds = <String>{};
    final visiblePrev = _applyViewSortAndFilter(_previousBatch)
        .where((r) {
          final key = r.id.toLowerCase();
          if (topIds.contains(key)) return false;
          return seenPrevIds.add(key);
        })
        .toList();

    if (visibleTop.isEmpty && visiblePrev.isEmpty) {
      return ListView(
        padding: const EdgeInsets.all(28),
        children: [
          const SizedBox(height: 60),
          Icon(Icons.filter_alt_off_rounded, size: 44, color: palette.inkMuted),
          const SizedBox(height: 10),
          Text(
            '当前筛选条件下暂无匹配项目',
            textAlign: TextAlign.center,
            style: TextStyle(color: palette.inkMuted),
          ),
          const SizedBox(height: 12),
          Center(
            child: FilledButton.tonal(
              onPressed: () => setState(() {
                _visualOnly = false;
                _sortMode = 'default';
                _languageFilter = 'all';
                _licenseFilter = 'all';
                _hideRead = false;
              }),
              child: const Text('重置筛选条件'),
            ),
          ),
        ],
      );
    }

    final columnCount = MediaQuery.of(context).size.width >= 600 ? 3 : 2;
    return CustomScrollView(
      controller: _scrollController,
      physics: const AlwaysScrollableScrollPhysics(),
      slivers: [
        if (visibleTop.isNotEmpty)
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(10, 8, 10, 10),
            sliver: SliverMasonryGrid.count(
              crossAxisCount: columnCount,
              mainAxisSpacing: 10,
              crossAxisSpacing: 10,
              childCount: visibleTop.length,
              itemBuilder: (context, index) {
                final repo = visibleTop[index];
                return RepoMasonryCard(
                  repo: repo,
                  onTap: () => _openRepo(repo),
                  onTopicTap: (topic) {
                    if (topic == '热度再起') return;
                    _searchController.text = '#$topic';
                    _runSearch('#$topic');
                  },
                );
              },
            ),
          ),
        if (visiblePrev.isNotEmpty) ...[
          SliverToBoxAdapter(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
              child: Row(
                children: [
                  Expanded(child: Divider(color: palette.cardBorder)),
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 12),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                      decoration: BoxDecoration(
                        color: palette.chipBg,
                        borderRadius: BorderRadius.circular(99),
                      ),
                      child: Text(
                        '上次看到这里 · 下拉可继续换一批',
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                          color: palette.inkMuted,
                        ),
                      ),
                    ),
                  ),
                  Expanded(child: Divider(color: palette.cardBorder)),
                ],
              ),
            ),
          ),
          SliverPadding(
            padding: const EdgeInsets.fromLTRB(10, 4, 10, 80),
            sliver: SliverMasonryGrid.count(
              crossAxisCount: columnCount,
              mainAxisSpacing: 10,
              crossAxisSpacing: 10,
              childCount: visiblePrev.length,
              itemBuilder: (context, index) {
                final repo = visiblePrev[index];
                return RepoMasonryCard(
                  repo: repo,
                  enableHero: false,
                  onTap: () => _openRepo(repo),
                  onTopicTap: (topic) {
                    if (topic == '热度再起') return;
                    _searchController.text = '#$topic';
                    _runSearch('#$topic');
                  },
                );
              },
            ),
          ),
        ] else
          const SliverToBoxAdapter(child: SizedBox(height: 80)),
      ],
    );
  }
}

class _ChannelPill extends StatelessWidget {
  final String label;
  final IconData? icon;
  final bool selected;
  final VoidCallback onTap;

  const _ChannelPill({
    required this.label,
    this.icon,
    required this.selected,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Padding(
      padding: const EdgeInsets.only(right: 6, top: 4, bottom: 4),
      child: InkWell(
        borderRadius: BorderRadius.circular(10),
        onTap: onTap,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 160),
          padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 5),
          decoration: BoxDecoration(
            color: selected ? palette.accent : palette.card,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(
              color: selected ? palette.accent : palette.cardBorder,
            ),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (icon != null) ...[
                Icon(icon, size: 13.5, color: selected ? palette.onAccent : palette.warning),
                const SizedBox(width: 3),
              ],
              Text(
                label,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
                  color: selected ? palette.onAccent : palette.inkSecondary,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
