import 'dart:async';
import 'dart:collection';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../data/api/ai_client.dart';
import '../../data/api/github_api.dart';
import '../../data/api/static_feed_api.dart';
import '../../data/db/app_database.dart';
import '../../domain/models/repo_item.dart';
import '../../domain/recommender/interest_engine.dart';
import '../network/dio_client.dart';
import '../storage/preferences_service.dart';
import '../storage/secure_storage_service.dart';

Set<String> _caseInsensitiveRepoSet([Iterable<String> items = const []]) {
  return HashSet<String>(
    equals: (a, b) => a.toLowerCase() == b.toLowerCase(),
    hashCode: (s) => s.toLowerCase().hashCode,
  )..addAll(items);
}

/// Overridden in `main.dart` after SharedPreferences initialization.
final sharedPreferencesProvider = Provider<SharedPreferences>(
  (ref) => throw UnimplementedError('sharedPreferencesProvider must be overridden'),
);

final secureStoreProvider = Provider<SecureStore>((ref) => FlutterSecureStoreImpl());

final appDatabaseProvider = Provider<AppDatabase>((ref) {
  final db = AppDatabase();
  ref.onDispose(db.close);
  return db;
});

final preferencesServiceProvider = Provider<PreferencesService>(
  (ref) => PreferencesService(ref.watch(sharedPreferencesProvider)),
);

class SettingsNotifier extends StateNotifier<AppSettings> {
  SettingsNotifier(this._service) : super(_service.load());
  final PreferencesService _service;
  Future<void> _writeChain = Future<void>.value();

  Future<void> update(AppSettings Function(AppSettings current) transform) {
    final prev = state;
    final next = transform(prev);
    state = next;
    _writeChain = _writeChain
        .catchError((_) {})
        .then((_) => _service.save(next, previous: prev));
    return _writeChain;
  }

  Future<void> addTokenUsage(int delta) async {
    if (delta <= 0) return;
    final today = AppSettings.todayDateKey();
    await update((s) {
      final base = s.aiTokenUsageDate == today ? (s.aiUsedTokensToday < 0 ? 0 : s.aiUsedTokensToday) : 0;
      return s.copyWith(
        aiTokenUsageDate: today,
        aiUsedTokensToday: base + delta,
      );
    });
  }

  Future<void> resetAll() {
    state = const AppSettings();
    _writeChain = _writeChain.catchError((_) {}).then((_) => _service.clearAll());
    return _writeChain;
  }
}

final settingsProvider = StateNotifierProvider<SettingsNotifier, AppSettings>(
  (ref) => SettingsNotifier(ref.watch(preferencesServiceProvider)),
);

final dioProvider = Provider<Dio>((ref) {
  final proxy = ref.watch(settingsProvider.select((s) => s.customProxyAddress));
  final dio = createConfiguredDio(customProxyAddress: proxy);
  ref.onDispose(() => dio.close(force: true));
  return dio;
});

final multiSourceFeedClientProvider = Provider<MultiSourceFeedClient>(
  (ref) => MultiSourceFeedClient(
    dio: ref.watch(dioProvider),
    readSettings: () => ref.read(settingsProvider),
  ),
);

final staticFeedApiProvider = Provider<StaticFeedApi>(
  (ref) => StaticFeedApi(
    feedClient: ref.watch(multiSourceFeedClientProvider),
    db: ref.watch(appDatabaseProvider),
  ),
);

final rateLimitProvider = StateProvider<GitHubRateLimit?>((ref) => null);

final githubApiProvider = Provider<GitHubApi>(
  (ref) => GitHubApi(
    dio: ref.watch(dioProvider),
    readToken: () => ref.read(secureStoreProvider).read(SecureKeys.githubToken),
    onRateLimit: (limit) => ref.read(rateLimitProvider.notifier).state = limit,
    onUnauthorized: () => ref.read(authProvider.notifier).handleUnauthorizedToken(),
  ),
);

final aiClientProvider = Provider<AiClient>(
  (ref) => AiClient(
    dio: ref.watch(dioProvider),
    readConfig: () async {
      final settings = ref.read(settingsProvider);
      final preset = AiProviderPreset.byId(settings.aiPresetId);
      final key = await ref.read(secureStoreProvider).read(SecureKeys.aiApiKey(settings.aiPresetId)) ?? '';
      return (
        baseUrl: settings.aiBaseUrl,
        model: settings.aiModel,
        apiKey: key,
        requiresKey: preset.requiresKey,
        usedTokens: settings.effectiveUsedTokensToday,
        dailyBudget: settings.aiDailyTokenBudget,
      );
    },
    recordTokenUsage: (delta) => ref.read(settingsProvider.notifier).addTokenUsage(delta),
  ),
);

// --- GitHub Auth & Sync State ---
class AuthState {
  final bool isLoading;
  final GitHubUserProfile? user;
  final String? authMethod; // device_flow | pat
  final List<String> scopes;
  final String? error;

  const AuthState({
    this.isLoading = false,
    this.user,
    this.authMethod,
    this.scopes = const [],
    this.error,
  });

  bool get isLoggedIn => user != null;

  AuthState copyWith({
    bool? isLoading,
    GitHubUserProfile? user,
    bool clearUser = false,
    String? authMethod,
    List<String>? scopes,
    String? error,
    bool clearError = false,
  }) {
    return AuthState(
      isLoading: isLoading ?? this.isLoading,
      user: clearUser ? null : (user ?? this.user),
      authMethod: clearUser ? null : (authMethod ?? this.authMethod),
      scopes: clearUser ? const [] : (scopes ?? this.scopes),
      error: clearError ? null : (error ?? this.error),
    );
  }
}

class AuthNotifier extends StateNotifier<AuthState> {
  AuthNotifier(this._ref) : super(const AuthState()) {
    unawaited(restoreSession());
  }

  final Ref _ref;

  Future<void> restoreSession() async {
    String? token;
    String method = 'pat';
    try {
      final store = _ref.read(secureStoreProvider);
      token = await store.read(SecureKeys.githubToken);
      if (token == null || token.trim().isEmpty) return;
      method = await store.read(SecureKeys.githubAuthMethod) ?? 'pat';
    } catch (_) {
      return;
    }
    if (!mounted) return;
    state = state.copyWith(isLoading: true, clearError: true);
    try {
      final res = await _ref.read(githubApiProvider).fetchCurrentUser(overrideToken: token);
      if (!mounted) return;
      state = AuthState(user: res.user, authMethod: method, scopes: res.scopes);
      unawaited(syncStarsAndFollowing());
    } on DioException catch (e) {
      if (!mounted) return;
      if (e.response?.statusCode == 401) {
        // Revoked/expired token: clear credentials and GitHub-synced data cleanly
        await _clearStoredCredentials();
        await _ref.read(appDatabaseProvider).clearAuthSyncedData();
        await _ref.read(starredIdsProvider.notifier).refresh();
        await _ref.read(followedLoginsProvider.notifier).refresh();
        _ref.read(rateLimitProvider.notifier).state = null;
        if (!mounted) return;
        state = const AuthState(error: 'GitHub 登录态已失效，已自动切回游客模式，请重新授权');
      } else {
        state = state.copyWith(
          isLoading: false,
          error: '网络异常，暂无法校验登录状态（已保留本地令牌）',
        );
      }
    } catch (_) {
      if (!mounted) return;
      state = state.copyWith(
        isLoading: false,
        error: '恢复登录态失败，请检查网络后重试',
      );
    }
  }

  Future<void> _clearStoredCredentials() async {
    final store = _ref.read(secureStoreProvider);
    await store.delete(SecureKeys.githubToken);
    await store.delete(SecureKeys.githubAuthMethod);
  }

  Future<void> handleUnauthorizedToken() async {
    final store = _ref.read(secureStoreProvider);
    final existing = await store.read(SecureKeys.githubToken);
    if (existing == null || existing.trim().isEmpty) return;
    await _clearStoredCredentials();
    await _ref.read(appDatabaseProvider).clearAuthSyncedData();
    await _ref.read(starredIdsProvider.notifier).refresh();
    await _ref.read(followedLoginsProvider.notifier).refresh();
    _ref.read(rateLimitProvider.notifier).state = null;
    if (!mounted) return;
    state = const AuthState(error: 'GitHub 授权令牌已失效，已自动清除旧凭证，请重新授权');
  }

  Future<void> handleUnauthorized() => handleUnauthorizedToken();

  Future<void> signInWithToken(String token, {required String method}) async {
    final cleaned = token.trim();
    if (cleaned.isEmpty) throw Exception('Token 不能为空');
    state = state.copyWith(isLoading: true, clearError: true);
    try {
      final res = await _ref.read(githubApiProvider).fetchCurrentUser(overrideToken: cleaned);
      final store = _ref.read(secureStoreProvider);
      await store.write(SecureKeys.githubToken, cleaned);
      await store.write(SecureKeys.githubAuthMethod, method);
      if (!mounted) return;
      state = AuthState(user: res.user, authMethod: method, scopes: res.scopes);
      await syncStarsAndFollowing();
    } catch (e) {
      if (mounted) {
        state = state.copyWith(isLoading: false, error: '认证失败：$e');
      }
      rethrow;
    }
  }

  /// Syncs GitHub Stars and Following into local SQLite.
  /// Returns `null` on complete success, or a concise error message if sync partially/fully failed.
  Future<String?> syncStarsAndFollowing() async {
    if (!state.isLoggedIn) return '当前未登录 GitHub';
    final api = _ref.read(githubApiProvider);
    final db = _ref.read(appDatabaseProvider);
    final errors = <String>[];

    try {
      final result = await api.fetchMyStarredReposPaged(perPage: 100, maxPages: 3);
      final starred = result.items;
      await db.upsertRepos(starred);
      final ids = starred.map((e) => e.id).toList();
      if (result.hasMore) {
        await db.mergeStarredIds(ids);
      } else {
        await db.replaceStarredIds(ids);
      }
      await _ref.read(starredIdsProvider.notifier).refresh();
    } catch (_) {
      errors.add('Stars 同步失败');
    }

    try {
      final following = await api.fetchMyFollowingLogins(perPage: 100);
      await db.replaceSyncedFollowedLogins(following);
      await _ref.read(followedLoginsProvider.notifier).refresh();
    } catch (_) {
      errors.add('Following 同步失败');
    }

    if (errors.isEmpty) return null;
    return errors.join('；');
  }

  Future<void> signOut() async {
    await _clearStoredCredentials();
    await _ref.read(appDatabaseProvider).clearAuthSyncedData();
    await _ref.read(starredIdsProvider.notifier).refresh();
    await _ref.read(followedLoginsProvider.notifier).refresh();
    _ref.read(rateLimitProvider.notifier).state = null;
    if (!mounted) return;
    state = const AuthState();
  }
}

final authProvider = StateNotifierProvider<AuthNotifier, AuthState>(
  (ref) => AuthNotifier(ref),
);

// --- Starred & Followed & ReadLater reactive sets ---
class StarredIdsNotifier extends StateNotifier<Set<String>> {
  StarredIdsNotifier(this._ref) : super(_caseInsensitiveRepoSet()) {
    unawaited(refresh());
  }
  final Ref _ref;
  final Set<String> _inFlight = {};

  Future<void> refresh() async {
    try {
      final ids = await _ref.read(appDatabaseProvider).getStarredIds();
      if (!mounted) return;
      state = _caseInsensitiveRepoSet(ids);
    } catch (_) {}
  }

  Future<bool> toggleStar(RepoItem repo) async {
    final key = repo.id.toLowerCase();
    if (!_inFlight.add(key)) {
      return state.contains(repo.id);
    }
    try {
      final isCurrentlyStarred = state.contains(repo.id);
      final next = !isCurrentlyStarred;
      final auth = _ref.read(authProvider);

      // Optimistic local update
      final updated = _caseInsensitiveRepoSet(state);
      if (next) {
        updated.add(repo.id);
      } else {
        updated.remove(repo.id);
      }
      state = updated;

      final db = _ref.read(appDatabaseProvider);
      await db.upsertRepos([repo]);
      await db.setStarred(repo.id, next);

      if (auth.isLoggedIn) {
        try {
          await _ref.read(githubApiProvider).setStarred(repo.id, next);
        } catch (_) {
          // Revert optimistic update on GitHub API failure before recording activity
          await db.setStarred(repo.id, isCurrentlyStarred);
          await refresh();
          rethrow;
        }
      }

      // Record local behavior event only after star mutation succeeds
      if (_ref.read(settingsProvider).trackingEnabled) {
        await db.logActivity(
          repoId: repo.id,
          eventType: next ? 'star' : 'unstar',
          topic: repo.primaryTopic,
        );
        _ref.invalidate(interestProfileProvider);
      }
      return next;
    } finally {
      _inFlight.remove(key);
    }
  }
}

final starredIdsProvider = StateNotifierProvider<StarredIdsNotifier, Set<String>>(
  (ref) => StarredIdsNotifier(ref),
);

class FollowedLoginsNotifier extends StateNotifier<Set<String>> {
  FollowedLoginsNotifier(this._ref) : super(const {}) {
    unawaited(refresh());
  }
  final Ref _ref;
  final Set<String> _inFlight = {};

  Future<void> refresh() async {
    try {
      final logins = await _ref.read(appDatabaseProvider).getFollowedLogins();
      if (!mounted) return;
      state = logins;
    } catch (_) {}
  }

  Future<bool> toggleFollow(String login, {String avatarUrl = ''}) async {
    final key = login.trim().toLowerCase();
    if (key.isEmpty || !_inFlight.add(key)) {
      return state.contains(key);
    }
    try {
      final isCurrentlyFollowed = state.contains(key);
      final next = !isCurrentlyFollowed;
      final syncGithub =
          _ref.read(settingsProvider).followSyncToGithub && _ref.read(authProvider).isLoggedIn;

      final updated = Set<String>.from(state);
      if (next) {
        updated.add(key);
      } else {
        updated.remove(key);
      }
      if (mounted) state = updated;

      final db = _ref.read(appDatabaseProvider);
      await db.setFollowedOwner(
        key,
        next,
        avatarUrl: avatarUrl,
        synced: syncGithub,
      );

      if (syncGithub) {
        try {
          await _ref.read(githubApiProvider).setFollowingOwner(login, next);
        } catch (_) {
          // Revert SQLite state before refreshing UI state on GitHub API failure
          await db.setFollowedOwner(
            key,
            isCurrentlyFollowed,
            avatarUrl: avatarUrl,
            synced: syncGithub,
          );
          await refresh();
          rethrow;
        }
      }
      return next;
    } finally {
      _inFlight.remove(key);
    }
  }
}

final followedLoginsProvider = StateNotifierProvider<FollowedLoginsNotifier, Set<String>>(
  (ref) => FollowedLoginsNotifier(ref),
);

class ReadLaterIdsNotifier extends StateNotifier<Set<String>> {
  ReadLaterIdsNotifier(this._ref) : super(_caseInsensitiveRepoSet()) {
    unawaited(refresh());
  }
  final Ref _ref;
  final Set<String> _inFlight = {};

  Future<void> refresh() async {
    try {
      final ids = await _ref.read(appDatabaseProvider).getReadLaterRepoIds();
      if (!mounted) return;
      state = _caseInsensitiveRepoSet(ids);
    } catch (_) {}
  }

  Future<bool> toggle(RepoItem repo) async {
    final key = repo.id.toLowerCase();
    if (!_inFlight.add(key)) {
      return state.contains(repo.id);
    }
    try {
      final next = !state.contains(repo.id);
      final updated = _caseInsensitiveRepoSet(state);
      if (next) {
        updated.add(repo.id);
      } else {
        updated.remove(repo.id);
      }
      if (mounted) state = updated;

      final db = _ref.read(appDatabaseProvider);
      await db.upsertRepos([repo]);
      await db.setReadLater(repo.id, next);

      if (next && _ref.read(settingsProvider).trackingEnabled) {
        await db.logActivity(
          repoId: repo.id,
          eventType: 'bookmark',
          topic: repo.primaryTopic,
        );
        _ref.invalidate(interestProfileProvider);
      }
      return next;
    } finally {
      _inFlight.remove(key);
    }
  }
}

final readLaterIdsProvider = StateNotifierProvider<ReadLaterIdsNotifier, Set<String>>(
  (ref) => ReadLaterIdsNotifier(ref),
);

// --- Hidden Repos ("不感兴趣") & Mobile Repo Compare Matrix ---
class HiddenRepoIdsNotifier extends StateNotifier<Set<String>> {
  HiddenRepoIdsNotifier(this._ref) : super(_caseInsensitiveRepoSet()) {
    unawaited(refresh());
  }
  final Ref _ref;

  Future<void> refresh() async {
    try {
      final ids = await _ref.read(appDatabaseProvider).getHiddenRepoIds();
      if (!mounted) return;
      state = _caseInsensitiveRepoSet(ids);
    } catch (_) {}
  }

  Future<void> hide(RepoItem repo) async {
    final db = _ref.read(appDatabaseProvider);
    await db.upsertRepos([repo]);
    await db.logActivity(repoId: repo.id, eventType: 'hide', topic: repo.primaryTopic);
    if (!mounted) return;
    state = _caseInsensitiveRepoSet([...state, repo.id]);
  }

  Future<void> unhide(String repoId) async {
    await _ref.read(appDatabaseProvider).unhideRepo(repoId);
    if (!mounted) return;
    final next = _caseInsensitiveRepoSet(state)..remove(repoId);
    state = next;
  }

  Future<void> clearAll() async {
    await _ref.read(appDatabaseProvider).clearHiddenRepos();
    if (!mounted) return;
    state = _caseInsensitiveRepoSet();
  }
}

final hiddenRepoIdsProvider = StateNotifierProvider<HiddenRepoIdsNotifier, Set<String>>(
  (ref) => HiddenRepoIdsNotifier(ref),
);

class CompareReposNotifier extends StateNotifier<List<RepoItem>> {
  CompareReposNotifier() : super(const []);
  static const int maxRepos = 4;

  bool contains(String repoId) =>
      state.any((r) => r.id.toLowerCase() == repoId.toLowerCase());

  /// Returns `true` if added, `false` if removed, or `null` if tray is already full (max 4).
  bool? toggle(RepoItem repo) {
    final lower = repo.id.toLowerCase();
    if (state.any((r) => r.id.toLowerCase() == lower)) {
      state = state.where((r) => r.id.toLowerCase() != lower).toList();
      return false;
    }
    if (state.length >= maxRepos) return null;
    state = [...state, repo];
    return true;
  }

  void remove(String repoId) {
    final lower = repoId.toLowerCase();
    state = state.where((r) => r.id.toLowerCase() != lower).toList();
  }

  void clear() => state = const [];
}

final compareReposProvider = StateNotifierProvider<CompareReposNotifier, List<RepoItem>>(
  (ref) => CompareReposNotifier(),
);

// --- Custom Channels & Explainable Interest Profile ---
final customChannelsProvider = FutureProvider<List<CustomChannelRule>>((ref) {
  return ref.watch(appDatabaseProvider).listCustomChannels();
});

final interestProfileProvider = FutureProvider<List<InterestEvidence>>((ref) async {
  final blockedTopics = ref.watch(settingsProvider.select((s) => s.blockedInterestTopics));
  final rows = await ref.watch(appDatabaseProvider).getRecentEvents(days: 30);
  final signals = rows
      .map(
        (r) => BehaviorSignal(
          repoId: r.repoId,
          eventType: r.eventType,
          topic: r.topic,
          value: r.value,
          createdAt: r.createdAt,
        ),
      )
      .toList();
  return InterestEngine.buildInterestProfile(
    events: signals,
    blockedTopics: AppSettings.normalizeBlockedTopics(blockedTopics).toSet(),
  );
});

/// Lets global quick search request a channel on the Discover tab.
final requestedDiscoverChannelProvider = StateProvider<String?>((ref) => null);

/// Helper to record a local activity event respecting user privacy settings.
Future<void> recordUserBehavior(
  WidgetRef ref, {
  required String repoId,
  required String eventType,
  String topic = '',
  double value = 1.0,
}) async {
  if (!ref.read(settingsProvider).trackingEnabled) return;
  final db = ref.read(appDatabaseProvider);
  await db.logActivity(
    repoId: repoId,
    eventType: eventType,
    topic: topic,
    value: value,
  );
  if (eventType != 'open' && ref.context.mounted) {
    ref.invalidate(interestProfileProvider);
  }
}
