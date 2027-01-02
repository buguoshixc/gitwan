import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'core/providers/app_providers.dart';
import 'core/theme/app_theme.dart';
import 'data/api/github_api.dart';
import 'domain/models/repo_item.dart';
import 'features/daily/daily_screen.dart';
import 'features/discover/discover_screen.dart';
import 'features/profile/profile_screen.dart';
import 'features/profile/settings_screen.dart';
import 'features/reader/readme_reader_screen.dart';
import 'features/reader/repo_detail_screen.dart';
import 'features/shared/onboarding_dialog.dart';
import 'features/shared/widgets/repo_compare_sheet.dart';
import 'features/subscribe/subscribe_screen.dart';

final appRouterProvider = Provider<GoRouter>((ref) {
  final router = GoRouter(
    initialLocation: '/discover',
    errorBuilder: (context, state) => _RouteFallbackScreen(
      message: '页面不存在或链接无效（${state.uri.path}）',
    ),
    routes: [
      StatefulShellRoute.indexedStack(
        builder: (context, state, navigationShell) => _MainShell(
          navigationShell: navigationShell,
        ),
        branches: [
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/discover',
                builder: (_, _) => const DiscoverScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/daily',
                builder: (_, _) => const DailyScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/subscribe',
                builder: (_, _) => const SubscribeScreen(),
              ),
            ],
          ),
          StatefulShellBranch(
            routes: [
              GoRoute(
                path: '/me',
                builder: (_, _) => const ProfileScreen(),
              ),
            ],
          ),
        ],
      ),
      GoRoute(
        path: '/repo',
        builder: (_, state) {
          final extra = state.extra;
          if (extra is! RepoItem) {
            return const _RouteFallbackScreen(
              message: '项目信息已过期或参数无效，请返回发现页重新打开。',
            );
          }
          return RepoDetailScreen(repo: extra);
        },
      ),
      GoRoute(
        path: '/repo/:owner/:name',
        builder: (_, state) => _DeepLinkRepoRoute(
          owner: state.pathParameters['owner'] ?? '',
          name: state.pathParameters['name'] ?? '',
          openReader: false,
          initialRepo: state.extra is RepoItem ? state.extra as RepoItem : null,
        ),
      ),
      GoRoute(
        path: '/reader',
        builder: (_, state) {
          final extra = state.extra;
          if (extra is! RepoItem) {
            return const _RouteFallbackScreen(
              message: 'README 阅读参数已失效，请返回发现页重新打开项目。',
            );
          }
          return ReadmeReaderScreen(repo: extra);
        },
      ),
      GoRoute(
        path: '/reader/:owner/:name',
        builder: (_, state) => _DeepLinkRepoRoute(
          owner: state.pathParameters['owner'] ?? '',
          name: state.pathParameters['name'] ?? '',
          openReader: true,
          initialRepo: state.extra is RepoItem ? state.extra as RepoItem : null,
        ),
      ),
      GoRoute(
        path: '/daily/:date',
        builder: (_, state) => DailyScreen(initialDate: state.pathParameters['date']),
      ),
      GoRoute(
        path: '/settings',
        builder: (_, _) => const SettingsScreen(),
      ),
    ],
  );
  ref.onDispose(router.dispose);
  return router;
});

class _DeepLinkRepoRoute extends ConsumerStatefulWidget {
  final String owner;
  final String name;
  final bool openReader;
  final RepoItem? initialRepo;

  const _DeepLinkRepoRoute({
    required this.owner,
    required this.name,
    required this.openReader,
    this.initialRepo,
  });

  @override
  ConsumerState<_DeepLinkRepoRoute> createState() => _DeepLinkRepoRouteState();
}

class _DeepLinkRepoRouteState extends ConsumerState<_DeepLinkRepoRoute> {
  RepoItem? _repo;
  String? _error;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    if (widget.initialRepo != null) {
      _repo = widget.initialRepo;
      _loading = false;
    } else {
      Future.microtask(_loadRepo);
    }
  }

  Future<void> _loadRepo() async {
    final repoId = '${widget.owner}/${widget.name}';
    if (!GitHubApi.isValidRepoId(repoId)) {
      if (mounted) {
        setState(() {
          _error = '无效的仓库链接：$repoId';
          _loading = false;
        });
      }
      return;
    }
    if (mounted) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      final db = ref.read(appDatabaseProvider);
      var repo = await db.getCachedRepo(repoId);
      if (repo == null) {
        repo = await ref.read(githubApiProvider).fetchRepoDetail(repoId);
        await db.upsertRepos([repo]);
      }
      if (!mounted) return;
      setState(() {
        _repo = repo;
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = '无法加载仓库 $repoId：${GitHubApi.formatError(e)}';
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final repoId = '${widget.owner}/${widget.name}';
    if (_loading) {
      return Scaffold(
        appBar: AppBar(title: Text(repoId, maxLines: 1, overflow: TextOverflow.ellipsis)),
        body: const Center(child: CircularProgressIndicator()),
      );
    }
    if (_error != null || _repo == null) {
      final palette = context.palette;
      return Scaffold(
        appBar: AppBar(title: Text(repoId, maxLines: 1, overflow: TextOverflow.ellipsis)),
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.link_off_rounded, size: 46, color: palette.inkMuted),
                const SizedBox(height: 12),
                Text(
                  _error ?? '仓库信息加载失败',
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 13, color: palette.inkSecondary, height: 1.5),
                ),
                const SizedBox(height: 16),
                Wrap(
                  spacing: 8,
                  children: [
                    FilledButton.icon(
                      onPressed: _loadRepo,
                      icon: const Icon(Icons.refresh_rounded, size: 17),
                      label: const Text('重试'),
                    ),
                    OutlinedButton(
                      onPressed: () => context.go('/discover'),
                      child: const Text('返回发现页'),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      );
    }
    return widget.openReader
        ? ReadmeReaderScreen(repo: _repo!)
        : RepoDetailScreen(repo: _repo!);
  }
}

class _RouteFallbackScreen extends StatelessWidget {
  final String message;

  const _RouteFallbackScreen({required this.message});

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Scaffold(
      appBar: AppBar(title: const Text('页面不可用')),
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.link_off_rounded, size: 48, color: palette.inkMuted),
              const SizedBox(height: 12),
              Text(
                message,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13.5, color: palette.inkSecondary, height: 1.5),
              ),
              const SizedBox(height: 18),
              FilledButton.icon(
                onPressed: () => context.go('/discover'),
                icon: const Icon(Icons.explore_rounded, size: 18),
                label: const Text('返回发现页'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _MainShell extends ConsumerStatefulWidget {
  final StatefulNavigationShell navigationShell;

  const _MainShell({required this.navigationShell});

  @override
  ConsumerState<_MainShell> createState() => _MainShellState();
}

class _MainShellState extends ConsumerState<_MainShell> {
  bool _checkedOnboarding = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!_checkedOnboarding) {
      _checkedOnboarding = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) {
          showFirstLaunchOnboardingIfNeeded(context, ref);
        }
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final compareRepos = ref.watch(compareReposProvider);
    return Scaffold(
      body: widget.navigationShell,
      bottomNavigationBar: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (compareRepos.isNotEmpty) _CompareTrayBar(repos: compareRepos),
          NavigationBar(
            selectedIndex: widget.navigationShell.currentIndex,
            onDestinationSelected: (idx) {
              widget.navigationShell.goBranch(
                idx,
                initialLocation: idx == widget.navigationShell.currentIndex,
              );
            },
            destinations: const [
              NavigationDestination(
                icon: Icon(Icons.explore_outlined),
                selectedIcon: Icon(Icons.explore_rounded),
                label: '发现',
              ),
              NavigationDestination(
                icon: Icon(Icons.newspaper_outlined),
                selectedIcon: Icon(Icons.newspaper_rounded),
                label: '日报',
              ),
              NavigationDestination(
                icon: Icon(Icons.radar_outlined),
                selectedIcon: Icon(Icons.radar_rounded),
                label: '订阅',
              ),
              NavigationDestination(
                icon: Icon(Icons.person_outline_rounded),
                selectedIcon: Icon(Icons.person_rounded),
                label: '我的',
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _CompareTrayBar extends ConsumerWidget {
  final List<RepoItem> repos;

  const _CompareTrayBar({required this.repos});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final palette = context.palette;
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 4, 8, 6),
      child: Material(
        color: palette.accentSoft,
        elevation: 3,
        borderRadius: BorderRadius.circular(14),
        clipBehavior: Clip.antiAlias,
        child: Container(
          padding: const EdgeInsets.fromLTRB(10, 5, 4, 5),
          decoration: BoxDecoration(
            border: Border.all(color: palette.accent.withValues(alpha: 0.3)),
            borderRadius: BorderRadius.circular(14),
          ),
          child: Row(
            children: [
              Icon(Icons.compare_arrows_rounded, size: 18, color: palette.accent),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  '对比台 ${repos.length}/${CompareReposNotifier.maxRepos} · ${repos.map((r) => r.name).join(' vs ')}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                    color: palette.inkPrimary,
                  ),
                ),
              ),
              Semantics(
                button: true,
                label: '打开对比台',
                child: SizedBox(
                  height: 40,
                  child: FilledButton.icon(
                    style: FilledButton.styleFrom(
                      padding: const EdgeInsets.symmetric(horizontal: 10),
                      minimumSize: const Size(0, 40),
                      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    ),
                    onPressed: () => showRepoCompareSheet(context),
                    icon: const Icon(Icons.balance_rounded, size: 15),
                    label: const Text('对比', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
                  ),
                ),
              ),
              SizedBox(
                width: 40,
                height: 40,
                child: IconButton(
                  tooltip: '清空对比台',
                  padding: EdgeInsets.zero,
                  onPressed: () => ref.read(compareReposProvider.notifier).clear(),
                  icon: Icon(Icons.close_rounded, size: 18, color: palette.inkMuted),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
