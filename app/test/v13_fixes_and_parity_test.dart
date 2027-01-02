import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:drift/drift.dart' as drift;
import 'package:drift/native.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gitwan/core/network/dio_client.dart';
import 'package:gitwan/core/providers/app_providers.dart';
import 'package:gitwan/core/storage/backup_service.dart';
import 'package:gitwan/core/storage/preferences_service.dart';
import 'package:gitwan/core/storage/secure_storage_service.dart';
import 'package:gitwan/core/theme/app_theme.dart';
import 'package:gitwan/data/api/ai_client.dart';
import 'package:gitwan/data/api/github_api.dart';
import 'package:gitwan/data/api/static_feed_api.dart';
import 'package:gitwan/data/db/app_database.dart';
import 'package:gitwan/domain/filter/readme_preprocessor.dart';
import 'package:gitwan/domain/models/repo_item.dart';
import 'package:gitwan/domain/recommender/interest_engine.dart';
import 'package:gitwan/features/reader/readme_reader_screen.dart';
import 'package:gitwan/features/shared/widgets/quick_search_sheet.dart';
import 'package:gitwan/features/shared/widgets/repo_compare_sheet.dart';
import 'package:material_ui/material_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

typedef _MockHandler = Future<ResponseBody> Function(RequestOptions options);

class _MockAdapter implements HttpClientAdapter {
  _MockAdapter(this.handler);
  final _MockHandler handler;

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

ResponseBody _jsonBody(Object payload, {int status = 200}) {
  return ResponseBody.fromString(
    payload is String ? payload : jsonEncode(payload),
    status,
    headers: {
      Headers.contentTypeHeader: ['application/json'],
    },
  );
}

RepoItem _repo(
  String id, {
  String zhTitle = '测试项目',
  int stars = 1000,
  String? language,
  List<String> topics = const [],
  String category = 'ai',
  String? license,
  String? pushedAt,
  int openIssues = 0,
  String painPoint = '',
  List<String> highlights = const [],
}) {
  final parts = id.split('/');
  return RepoItem(
    id: id,
    name: parts.length > 1 ? parts[1] : id,
    owner: parts.isNotEmpty ? parts[0] : '',
    avatarUrl: '',
    stars: stars,
    starsDelta24h: 0,
    forks: 10,
    language: language,
    license: license,
    topics: topics,
    category: category,
    zhTitle: zhTitle,
    painPoint: painPoint,
    highlights: highlights,
    desc: 'desc of $id',
    htmlUrl: 'https://github.com/$id',
    pushedAt: pushedAt,
    openIssues: openIssues,
  );
}

Dio _stubDio() {
  return Dio()
    ..httpClientAdapter = _MockAdapter((options) async {
      return _jsonBody({'items': []});
    });
}

void main() {
  setUpAll(() {
    drift.driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
  });

  group('v1.3 Reader Typography Slider Bounds', () {
    testWidgets('ReadmeReaderScreen typography Slider renders 12/24 font & 1.2/2.4 line height without AssertionError', (tester) async {
      for (final config in [
        (font: 12.0, line: 1.2),
        (font: 24.0, line: 2.4),
      ]) {
        SharedPreferences.setMockInitialValues({
          'onboarding_seen': true,
          'reader_font_size': config.font,
          'reader_line_height': config.line,
        });
        final prefs = await SharedPreferences.getInstance();
        final db = AppDatabase(NativeDatabase.memory());
        addTearDown(db.close);
        const repo = RepoItem(
          id: 'acme/reader-test',
          name: 'reader-test',
          owner: 'acme',
          avatarUrl: '',
          stars: 100,
          category: 'ai',
          zhTitle: 'Reader Test',
          htmlUrl: 'https://github.com/acme/reader-test',
        );
        await db.saveOfflineReadme(
          repoId: repo.id,
          rawMarkdown: '# Reader Test\n\nHello **Gradle**.\n\n```dart\nvoid main() {}\n```\n',
        );

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              sharedPreferencesProvider.overrideWithValue(prefs),
              secureStoreProvider.overrideWithValue(InMemorySecureStore()),
              appDatabaseProvider.overrideWithValue(db),
            ],
            child: MaterialApp(
              theme: AppTheme.build(AppThemeKind.sepia),
              home: const ReadmeReaderScreen(repo: repo),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);

        await tester.tap(find.byIcon(Icons.text_fields_rounded));
        await tester.pumpAndSettle();
        expect(find.byType(Slider), findsNWidgets(2));
        expect(find.textContaining(config.font.toStringAsFixed(1)), findsWidgets);
        expect(tester.takeException(), isNull);
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpAndSettle();
      }

      // Stored out-of-range values are clamped by PreferencesService on load.
      SharedPreferences.setMockInitialValues({
        'reader_font_size': 26.0,
        'reader_line_height': 0.9,
      });
      final prefs = await SharedPreferences.getInstance();
      final loaded = PreferencesService(prefs).load();
      expect(loaded.readerFontSize, 24.0);
      expect(loaded.readerLineHeight, 1.2);
    });
  });

  group('v1.3 README Subdirectory, Slashed Branch & Security', () {
    test('detectChineseReadmePath ignores fenced/inline code and supports link titles', () {
      const md = '''
```md
[中文](README_zh.md)
```

示例代码：`[中文](bad.md)` 不是真实链接。

[简体中文](./docs/README_zh.md "zh")
''';
      expect(ReadmePreprocessor.detectChineseReadmePath(md), './docs/README_zh.md');
    });

    test('extractReadmeBaseDir & resolveRelativeRepoPath handle subdirs, slashed branches and refs/heads', () {
      expect(
        ReadmePreprocessor.extractReadmeBaseDir(
          'https://raw.githubusercontent.com/acme/demo/release/1.0/docs/README_zh.md',
          defaultBranch: 'release/1.0',
        ),
        'docs',
      );
      expect(
        ReadmePreprocessor.extractReadmeBaseDir(
          'https://raw.githubusercontent.com/acme/demo/refs/heads/release/1.0/docs/README_zh.md',
          defaultBranch: 'release/1.0',
        ),
        'docs',
      );
      expect(
        ReadmePreprocessor.extractReadmeBaseDir(
          'https://github.com/acme/demo/blob/release/1.0/docs/README_zh.md',
          defaultBranch: 'release/1.0',
        ),
        'docs',
      );
      expect(
        ReadmePreprocessor.extractReadmeBaseDir(
          'https://cdn.jsdelivr.net/gh/acme/demo@release/1.0/docs/README_zh.md',
          defaultBranch: 'release/1.0',
        ),
        'docs',
      );
      expect(ReadmePreprocessor.extractReadmeBaseDir('./docs/README_zh.md'), 'docs');

      expect(
        ReadmePreprocessor.resolveRelativeRepoPath('docs', './assets/arch_(v2).png'),
        'docs/assets/arch_(v2).png',
      );
      expect(
        ReadmePreprocessor.resolveRelativeRepoPath('docs/zh', '../images/a.png'),
        'docs/images/a.png',
      );
      expect(
        ReadmePreprocessor.resolveRelativeRepoPath('docs', '../../logo.png'),
        'logo.png',
      );
    });

    test('process resolves subdirectory assets, balanced-paren URLs and slashed branch raw URLs', () {
      const md = '''
## Assets
![Arch](./arch_(v2).png)
![Shared](../shared/logo.png)
''';
      final out = ReadmePreprocessor.process(
        rawMarkdown: md,
        owner: 'acme',
        repo: 'demo',
        defaultBranch: 'release/1.0',
        isDark: true,
        baseDir: 'docs',
      );
      expect(
        out.cleanedMarkdown,
        contains('https://raw.githubusercontent.com/acme/demo/release/1.0/docs/arch_(v2).png'),
      );
      expect(
        out.cleanedMarkdown,
        contains('https://raw.githubusercontent.com/acme/demo/release/1.0/shared/logo.png'),
      );
    });

    test('sanitizeChineseReadmeUrl rejects cross-repo links and segment-encodes slashed branches', () {
      expect(
        GitHubApi.sanitizeChineseReadmeUrl(
          'https://github.com/other/demo/blob/main/docs/README_zh.md',
          owner: 'acme',
          repo: 'demo',
          defaultBranch: 'main',
        ),
        isNull,
      );
      expect(
        GitHubApi.sanitizeChineseReadmeUrl(
          'https://raw.githubusercontent.com/other/demo/main/README_zh.md',
          owner: 'acme',
          repo: 'demo',
          defaultBranch: 'main',
        ),
        isNull,
      );
      expect(
        GitHubApi.sanitizeChineseReadmeUrl(
          'https://github.com/Acme/Demo/blob/release/1.0/docs/README_zh.md',
          owner: 'acme',
          repo: 'demo',
          defaultBranch: 'release/1.0',
        ),
        'https://raw.githubusercontent.com/Acme/Demo/release/1.0/docs/README_zh.md',
      );
      expect(
        GitHubApi.sanitizeChineseReadmeUrl(
          './docs/README_zh.md',
          owner: 'acme',
          repo: 'demo',
          defaultBranch: 'release/1.0',
        ),
        'https://raw.githubusercontent.com/acme/demo/release/1.0/docs/README_zh.md',
      );
    });

    test('fetchReadmeWithChineseProbe builds slashed-branch jsDelivr/raw URLs and probes subdir Chinese README', () async {
      final requested = <String>[];
      final dio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          final uri = options.uri.toString();
          requested.add(uri);
          if (uri == 'https://cdn.jsdelivr.net/gh/acme/demo@release/1.0/README.md') {
            return ResponseBody.fromString(
              '# Demo Project\n\n[中文](./docs/README_zh.md "zh")',
              200,
            );
          }
          if (uri.contains('release/1.0/docs/README_zh.md')) {
            return ResponseBody.fromString(
              '# 示例项目中文文档\n\n'
              '这是一份超过六十个字符的完整官方中文说明文档，用于验证位于子目录的官方中文 README 能够在斜杠分支下正确探测与加载。'
              '我们补充更多中文说明内容以确保字数稳定超过最小长度阈值，并验证斜杠分支与子目录资源解析全部正确工作。',
              200,
            );
          }
          return ResponseBody.fromString('Not Found', 404);
        });
      final api = GitHubApi(dio: dio, readToken: () async => null);
      final bundle = await api.fetchReadmeWithChineseProbe(
        owner: 'acme',
        repo: 'demo',
        defaultBranch: 'release/1.0',
      );
      expect(bundle.originalMarkdown, contains('# Demo Project'));
      expect(bundle.hasOfficialChinese, isTrue);
      expect(bundle.chineseFilePath, './docs/README_zh.md');
      expect(
        requested.any((u) => u.contains('cdn.jsdelivr.net/gh/acme/demo@release/1.0/README.md')),
        isTrue,
      );
      expect(
        requested.any((u) => u.contains('release/1.0/docs/README_zh.md')),
        isTrue,
      );
    });
  });

  group('v1.3 Backup Round-trip', () {
    test('exports/imports reader prefs, starredIds, repoTags, blocked topic normalization, LAN http and encoded_url proxy', () async {
      SharedPreferences.setMockInitialValues({});
      final prefs = await SharedPreferences.getInstance();
      final sourceNotifier = SettingsNotifier(PreferencesService(prefs));
      final sourceDb = AppDatabase(NativeDatabase.memory());
      addTearDown(sourceDb.close);

      await sourceDb.setStarred('Acme/Demo', true);
      await sourceNotifier.update(
        (s) => s.copyWith(
          readerTheme: AppThemeKind.dark,
          readerLineHeight: 2.15,
          preferChineseReadme: false,
          followSyncToGithub: false,
          blockedInterestTopics: const ['topic:llm', 'lang:Rust', 'cat:AI', 'LLM'],
          imageProxyTemplate: 'https://img.example.com/?url={encoded_url}',
          customFeedUrl: 'http://192.168.1.30:8080/feed',
          aiBaseUrl: 'http://192.168.1.30:11434/v1',
          repoTags: const {
            'Acme/Demo': ['#待调研', '待调研', '生产可用', '#production'],
          },
        ),
      );

      final exported = await GitWanBackupService.exportBackupJson(
        db: sourceDb,
        settings: sourceNotifier.state,
      );
      final parsed = jsonDecode(exported) as Map<String, dynamic>;
      expect(parsed['version'], 1);
      expect(parsed['starredIds'], ['acme/demo']);
      expect((parsed['repoTags'] as Map)['acme/demo'], ['待调研', '生产可用', 'production']);
      expect(parsed['blockedTopics'], unorderedEquals(['llm', 'rust', 'ai']));
      final settings = parsed['settings'] as Map<String, dynamic>;
      expect(settings['readerTheme'], 'dark');
      expect(settings['readerLineHeight'], 2.15);
      expect(settings['preferChineseReadme'], false);
      expect(settings['followSyncToGithub'], false);
      expect(settings['imageProxyTemplate'], 'https://img.example.com/?url={encoded_url}');
      expect(settings['customDataBaseUrl'], 'http://192.168.1.30:8080/feed');
      expect(settings['aiBaseUrl'], 'http://192.168.1.30:11434/v1');

      SharedPreferences.setMockInitialValues({});
      final freshPrefs = await SharedPreferences.getInstance();
      final freshNotifier = SettingsNotifier(PreferencesService(freshPrefs));
      final freshDb = AppDatabase(NativeDatabase.memory());
      addTearDown(freshDb.close);
      final manyTags = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '超长'.padRight(30, 'x')];
      final importPayload = jsonEncode({
        'version': 1,
        'collections': [],
        'readLaterIds': [],
        'notes': {},
        'customChannels': [],
        'subscribedStacks': ['ai'],
        'blockedTopics': ['topic:LLM', 'lang:rust', 'cat:ai', 'LLM'],
        'starredIds': ['Acme/Demo'],
        'repoTags': {
          'Acme/Demo': manyTags,
          'Other/Repo': ['#Keep'],
        },
        'settings': {
          'theme': 'sepia',
          'readerTheme': 'dark',
          'readerFontSize': 30,
          'readerLineHeight': 3.5,
          'preferChineseReadme': false,
          'followSyncToGithub': false,
          'imageProxyTemplate': 'https://img.example.com/?url={encoded_url}',
          'customDataBaseUrl': 'http://192.168.1.30:8080/feed',
          'aiBaseUrl': 'http://192.168.1.30:11434/v1',
        },
      });
      final summary = await GitWanBackupService.importBackupJson(
        rawJson: importPayload,
        db: freshDb,
        settingsNotifier: freshNotifier,
      );
      expect(summary.starredIds, 1);
      expect(summary.repoTags, 2);
      expect(
        (await freshDb.getStarredIds()).map((e) => e.toLowerCase()),
        contains('acme/demo'),
      );
      expect(freshNotifier.state.readerTheme, AppThemeKind.dark);
      expect(freshNotifier.state.readerFontSize, 24.0);
      expect(freshNotifier.state.readerLineHeight, 2.4);
      expect(freshNotifier.state.preferChineseReadme, isFalse);
      expect(freshNotifier.state.followSyncToGithub, isFalse);
      expect(freshNotifier.state.imageProxyTemplate, 'https://img.example.com/?url={encoded_url}');
      expect(freshNotifier.state.customFeedUrl, 'http://192.168.1.30:8080/feed');
      expect(freshNotifier.state.aiBaseUrl, 'http://192.168.1.30:11434/v1');
      expect(freshNotifier.state.blockedInterestTopics.toSet(), {'llm', 'rust', 'ai'});
      final tags = freshNotifier.state.repoTags['acme/demo']!;
      expect(tags.length, 8);
      expect(tags.first, '一');
      expect(tags.every((t) => t.length <= 24 && !t.startsWith('#')), isTrue);
      expect(freshNotifier.state.repoTags['other/repo'], ['Keep']);
      final reloaded = PreferencesService(freshPrefs).load();
      expect(reloaded.repoTags['acme/demo']!.length, 8);
      expect(reloaded.repoTags['acme/demo']!.first, '一');
    });
  });

  group('v1.3 InterestEngine Blocked Penalties', () {
    test('blocked topic, language and category each demote matching repos via -2.0 affinity penalty', () {
      final now = DateTime(2026, 12, 27, 12);
      final blockedTopicProfile = InterestEngine.buildInterestProfile(
        events: [
          BehaviorSignal(
            repoId: 'acme/llm-pref',
            eventType: 'star',
            topic: 'llm',
            value: 1,
            createdAt: now,
          ),
        ],
        blockedTopics: const {'topic:LLM'},
        now: now,
      );
      expect(blockedTopicProfile.single.isBlocked, isTrue);
      final blockedTopicRepo = _repo(
        'acme/blocked-topic',
        stars: 1600,
        topics: const ['llm', 'rust'],
        language: 'Rust',
        category: 'ai',
      );
      final neutralTopicRepo = _repo(
        'acme/neutral-topic',
        stars: 1500,
        topics: const ['web'],
        language: 'Dart',
        category: 'web',
      );
      final rankedTopic = InterestEngine.rerank(
        candidates: [blockedTopicRepo, neutralTopicRepo],
        profile: blockedTopicProfile,
      );
      expect(rankedTopic.first.id, 'acme/neutral-topic');

      final blockedLangProfile = InterestEngine.buildInterestProfile(
        events: const [],
        blockedTopics: const {'lang:Rust'},
        now: now,
      );
      expect(blockedLangProfile.single.topic, 'rust');
      expect(blockedLangProfile.single.isBlocked, isTrue);
      final rustRepo = _repo(
        'acme/rust-repo',
        stars: 2000,
        topics: const ['cli'],
        language: 'Rust',
        category: 'other',
      );
      final goRepo = _repo(
        'acme/go-repo',
        stars: 1900,
        topics: const ['cli'],
        language: 'Go',
        category: 'other',
      );
      expect(
        InterestEngine.rerank(candidates: [rustRepo, goRepo], profile: blockedLangProfile).first.id,
        'acme/go-repo',
      );

      final blockedCatProfile = InterestEngine.buildInterestProfile(
        events: const [],
        blockedTopics: const {'cat:AI'},
        now: now,
      );
      expect(blockedCatProfile.single.topic, 'ai');
      expect(blockedCatProfile.single.isBlocked, isTrue);
      final aiRepo = _repo(
        'acme/ai-repo',
        stars: 2000,
        topics: const ['tool'],
        language: 'Python',
        category: 'ai',
      );
      final webRepo = _repo(
        'acme/web-repo',
        stars: 1900,
        topics: const ['tool'],
        language: 'Python',
        category: 'web',
      );
      expect(
        InterestEngine.rerank(candidates: [aiRepo, webRepo], profile: blockedCatProfile).first.id,
        'acme/web-repo',
      );
    });

    test('CustomChannelRule applies boostWords and popularityWeight when ranking results', () {
      const rule = CustomChannelRule(
        name: 'Rust TUI',
        query: 'topic:tui',
        boostWords: ['tui'],
        popularityWeight: 0.5,
      );
      final boostedSmall = _repo('acme/tui-kit', zhTitle: '极速 TUI 工具', topics: const ['tui'], stars: 500);
      final popularOther = _repo('acme/other', zhTitle: '通用库', topics: const ['http'], stars: 5000);
      final ranked = rule.rankRepos([popularOther, boostedSmall]);
      expect(ranked.first.id, 'acme/tui-kit');
    });
  });

  group('v1.3 StaticFeedApi pool.json Fast-Path', () {
    test('fetchRollingCuratedPool uses single feed/pool.json request when available', () async {
      final db = AppDatabase(NativeDatabase.memory());
      addTearDown(db.close);
      var requests = 0;
      final urls = <String>[];
      final dio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          requests++;
          urls.add(options.uri.toString());
          if (options.uri.path.endsWith('/feed/pool.json')) {
            return _jsonBody({
              'items': [
                {
                  'id': 'pool/repo',
                  'name': 'repo',
                  'owner': 'pool',
                  'zhTitle': 'Pool Repo',
                  'homepage': 'https://pool.example.com',
                  'openIssues': 9,
                  'ownerType': 'Organization',
                  'htmlUrl': 'https://github.com/pool/repo',
                },
              ],
            });
          }
          return _jsonBody('Not Found', status: 404);
        });
      final api = StaticFeedApi(
        feedClient: MultiSourceFeedClient(dio: dio, readSettings: () => const AppSettings()),
        db: db,
      );
      const manifest = FeedManifest(
        schemaVersion: 1,
        updatedAt: '2026-12-27T00:00:00Z',
        latestDaily: '2026-12-27',
        availableDailies: ['2026-12-27'],
        feedWeeks: ['2026-W52', '2026-W51'],
        stacks: [],
      );
      final items = await api.fetchRollingCuratedPool(manifest: manifest);
      expect(items.map((e) => e.id), ['pool/repo']);
      expect(items.first.homepage, 'https://pool.example.com');
      expect(items.first.openIssues, 9);
      expect(items.first.ownerType, 'Organization');
      expect(requests, 1);
      expect(urls.single, endsWith('/feed/pool.json'));
      final cached = await db.getCachedRepo('pool/repo');
      expect(cached?.zhTitle, 'Pool Repo');
      expect(cached?.openIssues, 9);
    });

    test('fetchRollingCuratedPool falls back to weekly shards when pool.json is unavailable', () async {
      final db = AppDatabase(NativeDatabase.memory());
      addTearDown(db.close);
      var poolRequests = 0;
      var weekRequests = 0;
      final dio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          final path = options.uri.path;
          if (path.endsWith('/feed/pool.json')) {
            poolRequests++;
            return _jsonBody('Not Found', status: 404);
          }
          if (path.endsWith('/feed/weeks/2026-W52.json')) {
            weekRequests++;
            return _jsonBody({
              'items': [
                {'id': 'week/repo', 'name': 'repo', 'owner': 'week', 'zhTitle': 'Week Repo'},
              ],
            });
          }
          return _jsonBody('Not Found', status: 404);
        });
      final api = StaticFeedApi(
        feedClient: MultiSourceFeedClient(dio: dio, readSettings: () => const AppSettings()),
        db: db,
      );
      const manifest = FeedManifest(
        schemaVersion: 1,
        updatedAt: '2026-12-27T00:00:00Z',
        latestDaily: '2026-12-27',
        availableDailies: ['2026-12-27'],
        feedWeeks: ['2026-W52'],
        stacks: [],
      );
      final items = await api.fetchRollingCuratedPool(manifest: manifest);
      expect(items.map((e) => e.id), ['week/repo']);
      expect(poolRequests, greaterThan(0));
      expect(weekRequests, 1);
    });
  });

  group('v1.3 AiClient reasoning_content Streaming', () {
    test('counts reasoning characters in token usage while keeping them out of final answer stream', () async {
      const r1 = '先分析用户需求，确定需要对比的维度。';
      const r2 = '再给出结构化选型建议。';
      const answer = '最终答案：推荐 A。';
      final sse = [
        'data: ${jsonEncode({'choices': [{'delta': {'reasoning_content': r1}}]})}',
        'data: ${jsonEncode({'choices': [{'delta': {'reasoning_content': r2}}]})}',
        'data: ${jsonEncode({'choices': [{'delta': {'content': answer}}]})}',
        'data: [DONE]',
      ].join('\n');
      var recorded = 0;
      final reasoningChunks = <String>[];
      final dio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          return ResponseBody.fromString(
            sse,
            200,
            headers: {
              Headers.contentTypeHeader: ['text/event-stream'],
            },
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
        recordTokenUsage: (delta) async => recorded += delta,
      );
      final chunks = await client
          .streamChat(
            systemPrompt: 'sys',
            messages: const [
              {'role': 'user', 'content': 'hi'},
            ],
            onReasoning: reasoningChunks.add,
          )
          .toList();
      expect(chunks.join(), answer);
      expect(chunks.join(), isNot(contains('先分析')));
      expect(reasoningChunks.join(), '$r1$r2');
      final inputChars = '${AiClient.antiInjectionGuard}\n\nsys'.length + 'hi'.length;
      final outputChars = r1.length + r2.length + answer.length;
      final expectedTokens = ((inputChars + outputChars) / 2.6).ceil();
      expect(recorded, expectedTokens);
      expect(recorded, greaterThan(((inputChars + answer.length) / 2.6).ceil()));

      // Reasoning-only stream: still accounts token usage without emitting answer text.
      final reasoningOnlySse = 'data: ${jsonEncode({'choices': [{'delta': {'reasoning_content': r1}}]})}\n';
      final dio2 = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          return ResponseBody.fromString(
            reasoningOnlySse,
            200,
            headers: {
              Headers.contentTypeHeader: ['text/event-stream'],
            },
          );
        });
      var recorded2 = 0;
      final client2 = AiClient(
        dio: dio2,
        readConfig: () async => (
          baseUrl: 'https://api.example.com/v1',
          model: 'test-model',
          apiKey: 'sk-test',
          requiresKey: true,
          usedTokens: 0,
          dailyBudget: 10000,
        ),
        recordTokenUsage: (delta) async => recorded2 += delta,
      );
      final chunks2 = await client2
          .streamChat(
            systemPrompt: 'sys',
            messages: const [
              {'role': 'user', 'content': 'hi'},
            ],
          )
          .toList();
      expect(chunks2, isEmpty);
      expect(recorded2, greaterThan(0));
    });
  });

  group('v1.3 Database Indexes, Dedup & Pruning', () {
    test('creates LOWER(repo_id) expression indexes and deduplicates mixed-case upsertRepos', () async {
      final db = AppDatabase(NativeDatabase.memory());
      addTearDown(db.close);
      final indexRows = await db
          .customSelect("SELECT name, sql FROM sqlite_master WHERE type = 'index'")
          .get();
      final indexSql = <String, String>{
        for (final row in indexRows)
          row.read<String>('name'): (row.readNullable<String>('sql') ?? ''),
      };
      for (final name in const [
        'idx_repos_cache_repo_id_lower',
        'idx_readme_offline_repo_id_lower',
        'idx_collection_items_repo_id_lower',
        'idx_repo_notes_repo_id_lower',
        'idx_watched_releases_repo_id_lower',
        'idx_starred_repos_repo_id_lower',
        'idx_activity_events_repo_id_lower',
      ]) {
        expect(indexSql.containsKey(name), isTrue, reason: 'missing index $name');
        expect(indexSql[name]!.toUpperCase(), contains('LOWER(REPO_ID)'));
      }

      await db.upsertRepos([
        _repo('Acme/Demo', zhTitle: '旧标题'),
        _repo('acme/demo', zhTitle: '新标题'),
        _repo('ACME/DEMO', zhTitle: '再新标题'),
      ]);
      final rows = await db.select(db.reposCache).get();
      expect(rows.length, 1);
      expect(rows.single.repoId, 'ACME/DEMO');
      expect((await db.getCachedRepo('acme/demo'))?.zhTitle, '再新标题');

      await db.upsertRepos([_repo('acme/demo', zhTitle: '规范小写')]);
      final rows2 = await db.select(db.reposCache).get();
      expect(rows2.length, 1);
      expect(rows2.single.repoId, 'acme/demo');
      expect(rows2.single.payloadJson, contains('规范小写'));
    });

    test('pruneOldData removes unreferenced repos_cache older than 90 days while preserving referenced rows', () async {
      final db = AppDatabase(NativeDatabase.memory());
      addTearDown(db.close);
      final oldDate = DateTime.now().subtract(const Duration(days: 120));

      Future<void> insertCached(String id, {DateTime? fetchedAt}) async {
        await db.into(db.reposCache).insert(
              ReposCacheCompanion.insert(
                repoId: id,
                payloadJson: _repo(id).toJsonString(),
                fetchedAt: drift.Value(fetchedAt ?? DateTime.now()),
              ),
            );
      }

      await insertCached('old/unref', fetchedAt: oldDate);
      await insertCached('old/starred', fetchedAt: oldDate);
      await db.into(db.starredRepos).insert(StarredReposCompanion.insert(repoId: 'old/starred'));
      await insertCached('old/collection', fetchedAt: oldDate);
      await db.into(db.collectionItems).insert(CollectionItemsCompanion.insert(repoId: 'old/collection'));
      await insertCached('old/note', fetchedAt: oldDate);
      await db.into(db.repoNotes).insert(RepoNotesCompanion.insert(repoId: 'old/note', content: 'note'));
      await insertCached('old/watched', fetchedAt: oldDate);
      await db.into(db.watchedReleases).insert(WatchedReleasesCompanion.insert(repoId: 'old/watched'));
      await insertCached('old/offline', fetchedAt: oldDate);
      await db.into(db.readmeOffline).insert(ReadmeOfflineCompanion.insert(repoId: 'old/offline', rawMarkdown: 'x'));
      await insertCached('fresh/repo');

      await db.pruneOldData(keepEventDays: 90, keepSnapshotDays: 90);
      final remaining = (await db.select(db.reposCache).get()).map((r) => r.repoId).toSet();
      expect(remaining.contains('old/unref'), isFalse);
      expect(
        remaining.containsAll({
          'old/starred',
          'old/collection',
          'old/note',
          'old/watched',
          'old/offline',
          'fresh/repo',
        }),
        isTrue,
      );

      await db.setStarred('old/starred', true);
      await db.mergeStarredIds(['new/star']);
      expect(await db.getStarredIds(), containsAll(['old/starred', 'new/star']));
    });
  });

  group('v1.3 GitHub Star Sync >60 Paging', () {
    test('fetchMyStarredReposPaged fetches 3×100 pages and stops early on a short page', () async {
      List<Map<String, dynamic>> itemsFor(int page, int count) => List.generate(
            count,
            (i) => {
              'name': 'repo_${page}_$i',
              'full_name': 'org/repo_${page}_$i',
              'owner': {
                'login': 'org',
                'avatar_url': '',
                'type': 'Organization',
              },
              'description': 'desc',
              'stargazers_count': 100 + i,
              'forks_count': 1,
              'language': 'Dart',
              'topics': ['flutter'],
              'html_url': 'https://github.com/org/repo_${page}_$i',
            },
          );

      final requestedPages = <int>[];
      final fullDio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          final page = int.tryParse('${options.queryParameters['page'] ?? 1}') ?? 1;
          requestedPages.add(page);
          return ResponseBody.fromString(
            jsonEncode(itemsFor(page, 100)),
            200,
            headers: {
              Headers.contentTypeHeader: ['application/json'],
              'link': ['<https://api.github.com/user/starred?page=${page + 1}&per_page=100>; rel="next"'],
            },
          );
        });
      final fullApi = GitHubApi(dio: fullDio, readToken: () async => 'gho_test');
      final fullResult = await fullApi.fetchMyStarredReposPaged();
      expect(fullResult.items.length, 300);
      expect(fullResult.pagesFetched, 3);
      expect(fullResult.hasMore, isTrue);
      expect(requestedPages, [1, 2, 3]);

      final shortPages = <int>[];
      final shortDio = Dio()
        ..httpClientAdapter = _MockAdapter((options) async {
          final page = int.tryParse('${options.queryParameters['page'] ?? 1}') ?? 1;
          shortPages.add(page);
          if (page == 1) {
            return ResponseBody.fromString(
              jsonEncode(itemsFor(1, 100)),
              200,
              headers: {
                Headers.contentTypeHeader: ['application/json'],
                'link': ['<https://api.github.com/user/starred?page=2&per_page=100>; rel="next"'],
              },
            );
          }
          return _jsonBody(itemsFor(2, 5));
        });
      final shortApi = GitHubApi(dio: shortDio, readToken: () async => 'gho_test');
      final shortResult = await shortApi.fetchMyStarredReposPaged();
      expect(shortResult.items.length, 105);
      expect(shortResult.pagesFetched, 2);
      expect(shortResult.hasMore, isFalse);
      expect(shortPages, [1, 2]);
    });
  });

  group('v1.3 Compare & QuickSearch Widgets', () {
    testWidgets('RepoCompareSheet renders maintenance pulse, openIssues, shared/unique topics, painPoint & highlights', (tester) async {
      SharedPreferences.setMockInitialValues({});
      final prefs = await SharedPreferences.getInstance();
      final db = AppDatabase(NativeDatabase.memory());
      addTearDown(db.close);
      final container = ProviderContainer(
        overrides: [
          sharedPreferencesProvider.overrideWithValue(prefs),
          secureStoreProvider.overrideWithValue(InMemorySecureStore()),
          appDatabaseProvider.overrideWithValue(db),
          dioProvider.overrideWithValue(_stubDio()),
        ],
      );
      addTearDown(container.dispose);
      final now = DateTime.now().toUtc();
      final repoA = _repo(
        'acme/alpha',
        zhTitle: 'Alpha 引擎',
        stars: 5000,
        language: 'Rust',
        license: 'MIT',
        topics: const ['llm', 'rust'],
        category: 'ai',
        pushedAt: now.subtract(const Duration(days: 1)).toIso8601String(),
        openIssues: 12,
        painPoint: '部署复杂',
        highlights: const ['单文件部署'],
      );
      final repoB = _repo(
        'acme/beta',
        zhTitle: 'Beta 工作流',
        stars: 3200,
        language: 'TypeScript',
        license: 'AGPL-3.0',
        topics: const ['llm', 'web'],
        category: 'web',
        pushedAt: now.subtract(const Duration(days: 10)).toIso8601String(),
        openIssues: 34,
        painPoint: '上手门槛高',
        highlights: const ['可视化编排'],
      );
      final notifier = container.read(compareReposProvider.notifier);
      notifier.toggle(repoA);
      notifier.toggle(repoB);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: AppTheme.build(AppThemeKind.dark),
            home: const Scaffold(body: RepoCompareSheet()),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('项目对比台 (2/4)'), findsOneWidget);
      expect(find.textContaining('共同技术标签'), findsOneWidget);
      expect(find.textContaining('#llm'), findsWidgets);
      expect(find.text('最近活跃'), findsNWidgets(2));
      expect(find.text('Open Issues'), findsNWidgets(2));
      expect(find.text('独有标签'), findsNWidgets(2));
      expect(find.textContaining('痛点：部署复杂'), findsOneWidget);
      expect(find.textContaining('✦ 单文件部署'), findsOneWidget);
      expect(find.text('MIT · 商用友好'), findsOneWidget);
      expect(find.text('AGPL-3.0 · 强传染/注意商用'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('QuickSearchSheet renders local knowledge sections and Direct GitHub Repo action', (tester) async {
      SharedPreferences.setMockInitialValues({
        'repo_tags_v1': jsonEncode({
          'acme/rocket': ['待调研'],
        }),
      });
      final prefs = await SharedPreferences.getInstance();
      final db = AppDatabase(NativeDatabase.memory());
      addTearDown(db.close);
      await db.upsertRepos([
        const RepoItem(
          id: 'acme/rocket',
          name: 'rocket',
          owner: 'acme',
          avatarUrl: '',
          stars: 3200,
          language: 'Rust',
          topics: ['llm', 'cli'],
          category: 'ai',
          zhTitle: '极速火箭引擎',
          htmlUrl: 'https://github.com/acme/rocket',
        ),
      ]);
      await db.setStarred('acme/rocket', true);
      await db.setReadLater('acme/rocket', true);
      final colId = await db.createCollection('AI 工具箱');
      await db.addRepoToCollection('acme/rocket', colId);
      await db.saveNote('acme/rocket', '部署火箭引擎的私密笔记');
      await db.saveOfflineReadme(repoId: 'acme/rocket', rawMarkdown: '# Rocket 离线 README');
      await db.saveCustomChannel(const CustomChannelRule(name: 'Rust AI 频道', query: 'topic:rust'));
      final container = ProviderContainer(
        overrides: [
          sharedPreferencesProvider.overrideWithValue(prefs),
          secureStoreProvider.overrideWithValue(InMemorySecureStore()),
          appDatabaseProvider.overrideWithValue(db),
          dioProvider.overrideWithValue(_stubDio()),
        ],
      );
      addTearDown(container.dispose);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: AppTheme.build(AppThemeKind.light),
            home: const Scaffold(body: QuickSearchSheet()),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.textContaining('全局速查'), findsOneWidget);
      expect(find.text('缓存仓库 1'), findsOneWidget);

      await tester.enterText(find.byType(TextField), 'rocket');
      await tester.pump();
      expect(find.text('本地缓存仓库'), findsOneWidget);
      expect(find.text('GitHub Stars'), findsOneWidget);
      expect(find.text('稍后阅读'), findsOneWidget);
      expect(find.text('本地收藏夹'), findsOneWidget);
      expect(find.text('私密笔记'), findsOneWidget);
      expect(find.text('自定义标签'), findsOneWidget);
      expect(find.text('离线 README'), findsOneWidget);
      expect(find.textContaining('部署火箭引擎的私密笔记'), findsOneWidget);

      await tester.enterText(find.byType(TextField), 'rust');
      await tester.pump();
      expect(find.text('技术栈与自定义频道'), findsOneWidget);
      expect(find.text('✦ Rust AI 频道'), findsOneWidget);

      await tester.enterText(find.byType(TextField), 'https://github.com/NewOrg/NewRepo');
      await tester.pump();
      expect(find.text('直达 GitHub 仓库'), findsOneWidget);
      expect(find.textContaining('NewOrg/NewRepo（实时拉取元数据并打开）'), findsOneWidget);
      expect(parseGitHubRepoInput('owner/repo'), 'owner/repo');
      expect(parseGitHubRepoInput('https://github.com/owner/repo.git'), 'owner/repo');
      expect(parseGitHubRepoInput('not a repo'), isNull);
      expect(tester.takeException(), isNull);
    });
  });
}
