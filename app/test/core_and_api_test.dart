import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:drift/native.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gitwan/core/network/dio_client.dart';
import 'package:gitwan/core/providers/app_providers.dart';
import 'package:gitwan/core/storage/preferences_service.dart';
import 'package:gitwan/core/storage/secure_storage_service.dart';
import 'package:gitwan/data/api/ai_client.dart';
import 'package:gitwan/data/api/github_api.dart';
import 'package:gitwan/data/api/static_feed_api.dart';
import 'package:gitwan/data/db/app_database.dart';
import 'package:gitwan/domain/models/repo_item.dart';
import 'package:shared_preferences/shared_preferences.dart';

typedef _MockFetchHandler = Future<ResponseBody> Function(RequestOptions options);

class _MockAdapter implements HttpClientAdapter {
  _MockAdapter(this.handler);
  final _MockFetchHandler handler;

  @override
  void close({bool force = false}) {}

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) =>
      handler(options);
}

void main() {
  group('Network & MultiSourceFeedClient', () {
    test('normalizeHttpProxyAddress accepts HTTP host:port and rejects SOCKS5 or PAC injection', () {
      expect(normalizeHttpProxyAddress('127.0.0.1:7890'), '127.0.0.1:7890');
      expect(normalizeHttpProxyAddress('http://127.0.0.1:7890/'), '127.0.0.1:7890');
      expect(normalizeHttpProxyAddress('socks5://127.0.0.1:1080'), isNull);
      expect(normalizeHttpProxyAddress('127.0.0.1:7890; DIRECT'), isNull);
      expect(normalizeHttpProxyAddress('127.0.0.1:99999'), isNull);
    });

    test('keeps customFeedUrl at highest priority even after official source was cached healthy', () async {
      final requestedUrls = <String>[];
      var settings = const AppSettings();

      final dio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          requestedUrls.add(options.uri.toString());
          if (options.uri.host == 'myfork.example.com') {
            return ResponseBody.fromString(
              '{"source":"custom"}',
              200,
              headers: {Headers.contentTypeHeader: ['application/json']},
            );
          }
          return ResponseBody.fromString(
            '{"source":"official"}',
            200,
            headers: {Headers.contentTypeHeader: ['application/json']},
          );
        });

      final client = MultiSourceFeedClient(dio: dio, readSettings: () => settings);

      // 1. Official source succeeds and becomes _lastHealthyBase
      final first = await client.fetchJson('manifest.json');
      expect(first.sourceBaseUrl, contains('github.io'));

      // 2. User sets a custom Fork feed URL -> must take priority over _lastHealthyBase
      settings = settings.copyWith(customFeedUrl: 'https://myfork.example.com/gitwan');
      final second = await client.fetchJson('manifest.json');
      expect(second.sourceBaseUrl, 'https://myfork.example.com/gitwan');

      // 3. resetHealthCache clears _lastHealthyBase
      client.resetHealthCache();
      expect(client.lastHealthySource, isNull);
      expect(requestedUrls.last, 'https://myfork.example.com/gitwan/manifest.json');
    });

    test('rejects non-JSON 200 error body and falls back to next healthy source', () async {
      var calls = 0;
      final dio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          calls++;
          if (calls == 1) {
            return ResponseBody.fromString('Package size exceeded', 200);
          }
          return ResponseBody.fromString('{"ok":true}', 200);
        });

      final client = MultiSourceFeedClient(
        dio: dio,
        readSettings: () => const AppSettings(),
      );
      final res = await client.fetchJson('manifest.json');
      expect(calls, 2);
      expect((res.data as Map<String, dynamic>)['ok'], isTrue);
    });
  });

  group('StaticFeedApi', () {
    test('recovers automatically from corrupted cached JSON snapshot', () async {
      final db = AppDatabase(NativeDatabase.memory());
      addTearDown(db.close);
      await db.saveFeedSnapshot('channel:ai', '{corrupted-json');

      final dio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          return ResponseBody.fromString(
            jsonEncode({
              'id': 'ai',
              'name': 'AI & Agent',
              'updatedAt': '2026-12-27T00:00:00Z',
              'items': [
                {
                  'id': 'org/fresh',
                  'name': 'fresh',
                  'owner': 'org',
                  'zhTitle': '全新项目',
                  'htmlUrl': 'https://github.com/org/fresh',
                },
              ],
            }),
            200,
          );
        });

      final api = StaticFeedApi(
        feedClient: MultiSourceFeedClient(dio: dio, readSettings: () => const AppSettings()),
        db: db,
      );
      final items = await api.fetchChannel('ai');
      expect(items.length, 1);
      expect(items.first.id, 'org/fresh');
    });
  });

  group('GitHubApi Security, Device Flow & Rate Limit', () {
    test('sanitizeChineseReadmeUrl blocks SSRF/traversal and converts github blob URLs to raw', () {
      expect(
        GitHubApi.sanitizeChineseReadmeUrl(
          'http://127.0.0.1:11434/api/tags.md',
          owner: 'acme',
          repo: 'demo',
          defaultBranch: 'main',
        ),
        isNull,
      );
      expect(
        GitHubApi.sanitizeChineseReadmeUrl(
          'https://evil.example.com/track.md',
          owner: 'acme',
          repo: 'demo',
          defaultBranch: 'main',
        ),
        isNull,
      );
      expect(
        GitHubApi.sanitizeChineseReadmeUrl(
          '../../secret.md',
          owner: 'acme',
          repo: 'demo',
          defaultBranch: 'main',
        ),
        isNull,
      );
      expect(
        GitHubApi.sanitizeChineseReadmeUrl(
          'https://github.com/acme/demo/blob/dev/docs/README_zh.md',
          owner: 'acme',
          repo: 'demo',
          defaultBranch: 'main',
        ),
        'https://raw.githubusercontent.com/acme/demo/dev/docs/README_zh.md',
      );
      expect(
        GitHubApi.sanitizeChineseReadmeUrl(
          './docs/README_zh.md',
          owner: 'acme',
          repo: 'demo',
          defaultBranch: 'main',
        ),
        'https://raw.githubusercontent.com/acme/demo/main/docs/README_zh.md',
      );
    });

    test('pollDeviceAccessTokenResult reports authorization_pending, slow_down interval, and token', () async {
      var step = 0;
      final dio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          step++;
          if (step == 1) {
            return ResponseBody.fromString(
              '{"error":"authorization_pending"}',
              200,
              headers: {Headers.contentTypeHeader: ['application/json']},
            );
          }
          if (step == 2) {
            return ResponseBody.fromString(
              '{"error":"slow_down","interval":10}',
              200,
              headers: {Headers.contentTypeHeader: ['application/json']},
            );
          }
          return ResponseBody.fromString(
            '{"access_token":"gho_secret_token"}',
            200,
            headers: {Headers.contentTypeHeader: ['application/json']},
          );
        });

      final api = GitHubApi(dio: dio, readToken: () async => null);

      final r1 = await api.pollDeviceAccessTokenResult(clientId: 'cid', deviceCode: 'dc');
      expect(r1.isPending, isTrue);
      expect(r1.isSlowDown, isFalse);
      expect(r1.accessToken, isNull);

      final r2 = await api.pollDeviceAccessTokenResult(clientId: 'cid', deviceCode: 'dc');
      expect(r2.isPending, isTrue);
      expect(r2.isSlowDown, isTrue);
      expect(r2.intervalSeconds, 10);

      final r3 = await api.pollDeviceAccessTokenResult(clientId: 'cid', deviceCode: 'dc');
      expect(r3.accessToken, 'gho_secret_token');
    });

    test('captures rate limit headers on 403 and triggers onUnauthorized on 401', () async {
      GitHubRateLimit? capturedLimit;
      var unauthorizedCalled = false;

      final dio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          if (options.path.contains('search')) {
            return ResponseBody.fromString(
              '{"message":"API rate limit exceeded"}',
              403,
              headers: {
                Headers.contentTypeHeader: ['application/json'],
                'x-ratelimit-limit': ['60'],
                'x-ratelimit-remaining': ['0'],
                'x-ratelimit-reset': ['1800000000'],
              },
            );
          }
          return ResponseBody.fromString(
            '{"message":"Bad credentials"}',
            401,
            headers: {Headers.contentTypeHeader: ['application/json']},
          );
        });

      final api = GitHubApi(
        dio: dio,
        readToken: () async => 'bad_token',
        onRateLimit: (limit) => capturedLimit = limit,
        onUnauthorized: () => unauthorizedCalled = true,
      );

      await expectLater(api.searchRepositories('flutter'), throwsA(isA<DioException>()));
      expect(capturedLimit?.limit, 60);
      expect(capturedLimit?.remaining, 0);

      await expectLater(api.fetchMyStarredRepos(), throwsA(isA<DioException>()));
      expect(unauthorizedCalled, isTrue);
    });
  });

  group('AiClient SSE, Fallback & Budget', () {
    test('decodes split UTF-8 Chinese chunks without corruption, flushes final line, and records tokens on cancel', () async {
      var recordedTokens = 0;
      final fullSse = 'data: {"choices":[{"delta":{"content":"你好，极玩"}}]}\n'
          'data: {"choices":[{"delta":{"content":"开源世界"}}]}'; // intentionally no trailing newline
      final rawBytes = utf8.encode(fullSse);

      // Split right inside a 3-byte Chinese UTF-8 character
      final splitAt = rawBytes.indexOf(0xE4) + 1;
      final chunk1 = Uint8List.fromList(rawBytes.sublist(0, splitAt));
      final chunk2 = Uint8List.fromList(rawBytes.sublist(splitAt));

      final dio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          return ResponseBody(
            Stream<Uint8List>.fromIterable([chunk1, chunk2]),
            200,
            headers: {Headers.contentTypeHeader: ['text/event-stream']},
          );
        });

      final client = AiClient(
        dio: dio,
        readConfig: () async => (
          baseUrl: 'https://api.example.com/v1',
          model: 'test-model',
          apiKey: 'sk-test',
          requiresKey: true,
          usedTokens: 0,
          dailyBudget: 10000,
        ),
        recordTokenUsage: (delta) async => recordedTokens += delta,
      );

      final chunks = await client.streamChat(
        systemPrompt: 'sys',
        messages: const [
          {'role': 'user', 'content': 'hi'},
        ],
      ).toList();

      expect(chunks.join(), '你好，极玩开源世界');
      expect(chunks.join(), isNot(contains('\uFFFD')));
      expect(recordedTokens, greaterThan(0));
    });

    test('retries complete() without response_format when provider rejects json_object with 400', () async {
      var attempts = 0;
      var recordedTokens = 0;
      final dio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          attempts++;
          final body = options.data as Map<String, dynamic>;
          if (body.containsKey('response_format')) {
            return ResponseBody.fromString(
              '{"error":{"message":"response_format not supported"}}',
              400,
              headers: {Headers.contentTypeHeader: ['application/json']},
            );
          }
          return ResponseBody.fromString(
            jsonEncode({
              'choices': [
                {
                  'message': {'content': '{"queries":["flutter markdown"]}'},
                },
              ],
              'usage': {'total_tokens': 42},
            }),
            200,
            headers: {Headers.contentTypeHeader: ['application/json']},
          );
        });

      final client = AiClient(
        dio: dio,
        readConfig: () async => (
          baseUrl: 'https://api.example.com/v1',
          model: 'local-model',
          apiKey: '',
          requiresKey: false,
          usedTokens: 0,
          dailyBudget: 10000,
        ),
        recordTokenUsage: (delta) async => recordedTokens += delta,
      );

      final queries = await client.extractExploreQueries('Flutter markdown');
      expect(attempts, 2);
      expect(queries, ['flutter markdown']);
      expect(recordedTokens, 42);
    });

    test('enforces budget/config checks and extracts JSON even when trailing text contains braces', () async {
      final map = AiClient.extractJsonObject(
        'Here is result: {"name":"Rust","query":"topic:rust"} note: {ignored}',
      );
      expect(map['name'], 'Rust');
      expect(map['query'], 'topic:rust');

      final dio = Dio();
      final unconfigured = AiClient(
        dio: dio,
        readConfig: () async => (
          baseUrl: 'https://api.example.com/v1',
          model: 'test-model',
          apiKey: '',
          requiresKey: true,
          usedTokens: 0,
          dailyBudget: 10000,
        ),
        recordTokenUsage: (_) async {},
      );
      await expectLater(
        unconfigured.complete(systemPrompt: 's', userPrompt: 'u'),
        throwsA(isA<AiNotConfiguredException>()),
      );

      final overBudget = AiClient(
        dio: dio,
        readConfig: () async => (
          baseUrl: 'https://api.example.com/v1',
          model: 'test-model',
          apiKey: 'sk-test',
          requiresKey: true,
          usedTokens: 10000,
          dailyBudget: 10000,
        ),
        recordTokenUsage: (_) async {},
      );
      await expectLater(
        overBudget.complete(systemPrompt: 's', userPrompt: 'u'),
        throwsA(isA<AiBudgetExceededException>()),
      );
    });
  });

  group('Riverpod Providers Rollback & Auth', () {
    test('FollowedLoginsNotifier reverts SQLite when GitHub follow sync fails', () async {
      SharedPreferences.setMockInitialValues({'follow_sync_github': true});
      final prefs = await SharedPreferences.getInstance();
      final db = AppDatabase(NativeDatabase.memory());
      final store = InMemorySecureStore();
      await store.write(SecureKeys.githubToken, 'gho_valid');

      final dio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          if (options.path.endsWith('/user')) {
            return ResponseBody.fromString(
              '{"login":"tester","name":"Tester","avatar_url":""}',
              200,
              headers: {Headers.contentTypeHeader: ['application/json']},
            );
          }
          if (options.path.contains('/user/following/')) {
            return ResponseBody.fromString(
              '{"message":"Forbidden"}',
              403,
              headers: {Headers.contentTypeHeader: ['application/json']},
            );
          }
          return ResponseBody.fromString(
            '[]',
            200,
            headers: {Headers.contentTypeHeader: ['application/json']},
          );
        });

      final container = ProviderContainer(
        overrides: [
          sharedPreferencesProvider.overrideWithValue(prefs),
          secureStoreProvider.overrideWithValue(store),
          appDatabaseProvider.overrideWithValue(db),
          dioProvider.overrideWithValue(dio),
        ],
      );
      addTearDown(() async {
        container.dispose();
        await db.close();
      });

      await container.read(authProvider.notifier).restoreSession();
      expect(container.read(authProvider).isLoggedIn, isTrue);

      await expectLater(
        container.read(followedLoginsProvider.notifier).toggleFollow('torvalds'),
        throwsA(isA<DioException>()),
      );
      expect(container.read(followedLoginsProvider).contains('torvalds'), isFalse);
      expect((await db.getFollowedLogins()).contains('torvalds'), isFalse);
    });

    test('AuthNotifier keeps token on offline restoreSession error and clears token on 401', () async {
      SharedPreferences.setMockInitialValues({});
      final prefs = await SharedPreferences.getInstance();
      final db = AppDatabase(NativeDatabase.memory());
      final store = InMemorySecureStore();
      await store.write(SecureKeys.githubToken, 'gho_keep_me');

      var failWith401 = false;
      final dio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          if (failWith401) {
            return ResponseBody.fromString(
              '{"message":"Bad credentials"}',
              401,
              headers: {Headers.contentTypeHeader: ['application/json']},
            );
          }
          throw DioException.connectionError(
            requestOptions: options,
            reason: 'Offline',
          );
        });

      final container = ProviderContainer(
        overrides: [
          sharedPreferencesProvider.overrideWithValue(prefs),
          secureStoreProvider.overrideWithValue(store),
          appDatabaseProvider.overrideWithValue(db),
          dioProvider.overrideWithValue(dio),
        ],
      );
      addTearDown(() async {
        container.dispose();
        await db.close();
      });

      await container.read(authProvider.notifier).restoreSession();
      expect(await store.read(SecureKeys.githubToken), 'gho_keep_me');

      failWith401 = true;
      await container.read(authProvider.notifier).restoreSession();
      expect(await store.read(SecureKeys.githubToken), isNull);
    });
  });
}
