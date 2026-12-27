import 'dart:async';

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

  Future<void> update(AppSettings Function(AppSettings current) transform) async {
    final next = transform(state);
    state = next;
    await _service.save(next);
  }

  Future<void> addTokenUsage(int delta) async {
    final today = DateTime.now().toIso8601String().substring(0, 10);
    await update((s) {
      final base = s.aiTokenUsageDate == today ? s.aiUsedTokensToday : 0;
      return s.copyWith(
        aiTokenUsageDate: today,
        aiUsedTokensToday: base + delta,
      );
    });
  }

  Future<void> resetAll() async {
    await _service.clearAll();
    state = const AppSettings();
  }
}

final settingsProvider = StateNotifierProvider<SettingsNotifier, AppSettings>(
  (ref) => SettingsNotifier(ref.watch(preferencesServiceProvider)),
);

final dioProvider = Provider<Dio>((ref) {
  final proxy = ref.watch(settingsProvider.select((s) => s.customProxyAddress));
  return createConfiguredDio(customProxyAddress: proxy);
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
        usedTokens: settings.aiUsedTokensToday,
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
    restoreSession();
  }

  final Ref _ref;

  Future<void> restoreSession() async {
    final store = _ref.read(secureStoreProvider);
    final token = await store.read(SecureKeys.githubToken);
    if (token == null || token.trim().isEmpty) return;
    final method = await store.read(SecureKeys.githubAuthMethod) ?? 'pat';
    state = state.copyWith(isLoading: true, clearError: true);
    try {
      final res = await _ref.read(githubApiProvider).fetchCurrentUser(overrideToken: token);
      state = AuthState(user: res.user, authMethod: method, scopes: res.scopes);
      unawaited(syncStarsAndFollowing());
    } catch (e) {
      final isUnauthorized = e is DioException && e.response?.statusCode == 401;
      if (isUnauthorized) {
        // Revoked/expired token: clear immediately so subsequent API/GraphQL/README calls
        // don't keep failing with 401 while the UI shows guest mode.
        await store.delete(SecureKeys.githubToken);
        await store.delete(SecureKeys.githubAuthMethod);
        _ref.read(rateLimitProvider.notifier).state = null;
        state = const AuthState(error: 'GitHub 登录态已失效，已自动切回游客模式，请重新授权');
      } else {
        state = state.copyWith(isLoading: false, error: '恢复登录态失败，请检查网络或重试');
      }
    }
  }

  Future<void> handleUnauthorizedToken() async {
    final store = _ref.read(secureStoreProvider);
    await store.delete(SecureKeys.githubToken);
    await store.delete(SecureKeys.githubAuthMethod);
    _ref.read(rateLimitProvider.notifier).state = null;
    state = const AuthState(error: 'GitHub 登录态已失效，已自动清除旧凭证，请重新授权');
  }

  Future<void> signInWithToken(String token, {required String method}) async {
    final cleaned = token.trim();
    if (cleaned.isEmpty) throw Exception('Token 不能为空');
    state = state.copyWith(isLoading: true, clearError: true);
    try {
      final res = await _ref.read(githubApiProvider).fetchCurrentUser(overrideToken: cleaned);
      final store = _ref.read(secureStoreProvider);
      await store.write(SecureKeys.githubToken, cleaned);
      await store.write(SecureKeys.githubAuthMethod, method);
      state = AuthState(user: res.user, authMethod: method, scopes: res.scopes);
      await syncStarsAndFollowing();
    } catch (e) {
      state = state.copyWith(isLoading: false, error: '认证失败：$e');
      rethrow;
    }
  }

  Future<void> syncStarsAndFollowing() async {
    if (!state.isLoggedIn) return;
    final api = _ref.read(githubApiProvider);
    final db = _ref.read(appDatabaseProvider);
    try {
      final starred = await api.fetchMyStarredRepos(perPage: 60);
      await db.upsertRepos(starred);
      await db.replaceStarredIds(starred.map((e) => e.id).toList());
      _ref.read(starredIdsProvider.notifier).refresh();
    } catch (_) {}
    try {
      final following = await api.fetchMyFollowingLogins(perPage: 100);
      for (final login in following) {
        await db.setFollowedOwner(login, true, synced: true);
      }
      _ref.read(followedLoginsProvider.notifier).refresh();
    } catch (_) {}
  }

  Future<void> signOut() async {
    final store = _ref.read(secureStoreProvider);
    await store.delete(SecureKeys.githubToken);
    await store.delete(SecureKeys.githubAuthMethod);
    _ref.read(rateLimitProvider.notifier).state = null;
    state = const AuthState();
  }
}

final authProvider = StateNotifierProvider<AuthNotifier, AuthState>(
  (ref) => AuthNotifier(ref),
);

// --- Starred & Followed & ReadLater reactive sets ---
class StarredIdsNotifier extends StateNotifier<Set<String>> {
  StarredIdsNotifier(this._ref) : super(const {}) {
    refresh();
  }
  final Ref _ref;

  Future<void> refresh() async {
    state = await _ref.read(appDatabaseProvider).getStarredIds();
  }

  Future<bool> toggleStar(RepoItem repo) async {
    final isCurrentlyStarred = state.contains(repo.id);
    final next = !isCurrentlyStarred;
    final auth = _ref.read(authProvider);

    // Optimistic local update
    final updated = Set<String>.from(state);
    if (next) {
      updated.add(repo.id);
    } else {
      updated.remove(repo.id);
    }
    state = updated;

    final db = _ref.read(appDatabaseProvider);
    await db.upsertRepos([repo]);
    await db.setStarred(repo.id, next);

    // Record local behavior event if tracking enabled
    if (_ref.read(settingsProvider).trackingEnabled) {
      await db.logActivity(
        repoId: repo.id,
        eventType: next ? 'star' : 'unstar',
        topic: repo.primaryTopic,
      );
      _ref.invalidate(interestProfileProvider);
    }

    if (auth.isLoggedIn) {
      try {
        await _ref.read(githubApiProvider).setStarred(repo.id, next);
      } catch (_) {
        // Revert optimistic update on GitHub API failure
        await db.setStarred(repo.id, isCurrentlyStarred);
        await refresh();
        rethrow;
      }
    }
    return next;
  }
}

final starredIdsProvider = StateNotifierProvider<StarredIdsNotifier, Set<String>>(
  (ref) => StarredIdsNotifier(ref),
);

class FollowedLoginsNotifier extends StateNotifier<Set<String>> {
  FollowedLoginsNotifier(this._ref) : super(const {}) {
    refresh();
  }
  final Ref _ref;

  Future<void> refresh() async {
    state = await _ref.read(appDatabaseProvider).getFollowedLogins();
  }

  Future<bool> toggleFollow(String login, {String avatarUrl = ''}) async {
    final key = login.toLowerCase();
    final next = !state.contains(key);
    final syncGithub = _ref.read(settingsProvider).followSyncToGithub && _ref.read(authProvider).isLoggedIn;

    final updated = Set<String>.from(state);
    if (next) {
      updated.add(key);
    } else {
      updated.remove(key);
    }
    state = updated;

    await _ref.read(appDatabaseProvider).setFollowedOwner(
          key,
          next,
          avatarUrl: avatarUrl,
          synced: syncGithub,
        );

    if (syncGithub) {
      try {
        await _ref.read(githubApiProvider).setFollowingOwner(login, next);
      } catch (_) {
        await refresh();
        rethrow;
      }
    }
    return next;
  }
}

final followedLoginsProvider = StateNotifierProvider<FollowedLoginsNotifier, Set<String>>(
  (ref) => FollowedLoginsNotifier(ref),
);

class ReadLaterIdsNotifier extends StateNotifier<Set<String>> {
  ReadLaterIdsNotifier(this._ref) : super(const {}) {
    refresh();
  }
  final Ref _ref;

  Future<void> refresh() async {
    final ids = await _ref.read(appDatabaseProvider).getReadLaterRepoIds();
    state = ids.toSet();
  }

  Future<bool> toggle(RepoItem repo) async {
    final next = !state.contains(repo.id);
    final updated = Set<String>.from(state);
    if (next) {
      updated.add(repo.id);
    } else {
      updated.remove(repo.id);
    }
    state = updated;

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
  }
}

final readLaterIdsProvider = StateNotifierProvider<ReadLaterIdsNotifier, Set<String>>(
  (ref) => ReadLaterIdsNotifier(ref),
);

// --- Custom Channels & Explainable Interest Profile ---
final customChannelsProvider = FutureProvider<List<CustomChannelRule>>((ref) {
  return ref.watch(appDatabaseProvider).listCustomChannels();
});

final interestProfileProvider = FutureProvider<List<InterestEvidence>>((ref) async {
  final settings = ref.watch(settingsProvider);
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
    blockedTopics: settings.blockedInterestTopics.map((e) => e.toLowerCase()).toSet(),
  );
});

/// Helper to record a local activity event respecting user privacy settings.
Future<void> recordUserBehavior(
  WidgetRef ref, {
  required String repoId,
  required String eventType,
  String topic = '',
  double value = 1.0,
}) async {
  if (!ref.read(settingsProvider).trackingEnabled) return;
  await ref.read(appDatabaseProvider).logActivity(
        repoId: repoId,
        eventType: eventType,
        topic: topic,
        value: value,
      );
  if (eventType != 'open') {
    ref.invalidate(interestProfileProvider);
  }
}
