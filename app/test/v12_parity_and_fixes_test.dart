import 'dart:convert';

import 'package:drift/drift.dart' hide isNotNull;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:gitwan/core/config/app_config.dart';
import 'package:gitwan/core/providers/app_providers.dart';
import 'package:gitwan/core/storage/backup_service.dart';
import 'package:gitwan/core/storage/preferences_service.dart';
import 'package:gitwan/data/api/github_api.dart';
import 'package:gitwan/data/db/app_database.dart';
import 'package:gitwan/domain/filter/readme_preprocessor.dart';
import 'package:gitwan/domain/models/repo_item.dart';
import 'package:gitwan/features/shared/widgets/repo_compare_sheet.dart';

void main() {
  group('v1.2 P0 Fixes & Web Parity Regression Tests', () {
    test('AppConfig version matches v1.3.0', () {
      expect(AppConfig.appVersion, '1.3.0');
    });

    test('PreferencesService persists ai_token_usage_date across cold restarts', () async {
      SharedPreferences.setMockInitialValues({});
      final prefs = await SharedPreferences.getInstance();
      final service = PreferencesService(prefs);
      final notifier = SettingsNotifier(service);

      await notifier.addTokenUsage(1250);
      expect(notifier.state.aiUsedTokensToday, 1250);

      // Simulate cold app restart with a fresh PreferencesService reading SharedPreferences
      final reloaded = PreferencesService(prefs).load();
      expect(reloaded.aiUsedTokensToday, 1250);
      expect(reloaded.aiTokenUsageDate, AppSettings.todayDateKey());
    });

    test('AppDatabase preserves watched_releases columns across case-mismatch upserts & retains hide events on prune', () async {
      final db = AppDatabase(NativeDatabase.memory());
      addTearDown(db.close);

      await db.upsertWatchedRelease(
        const WatchedReleasesCompanion(
          repoId: Value('Owner/Repo'),
          isPinned: Value(true),
          latestTag: Value('v2.0.0'),
          lastReadTag: Value('v1.9.0'),
          aiSummaryJson: Value('{"upgradeAdvice":"safe"}'),
        ),
      );
      // Upsert with lowercase repoId mutating only isMuted must preserve isPinned, latestTag, lastReadTag, aiSummaryJson
      await db.upsertWatchedRelease(
        const WatchedReleasesCompanion(
          repoId: Value('owner/repo'),
          isMuted: Value(true),
        ),
      );
      final watched = await db.listWatchedReleases();
      expect(watched.length, 1);
      expect(watched.first.isPinned, isTrue);
      expect(watched.first.isMuted, isTrue);
      expect(watched.first.latestTag, 'v2.0.0');
      expect(watched.first.lastReadTag, 'v1.9.0');
      expect(watched.first.aiSummaryJson, '{"upgradeAdvice":"safe"}');

      // markAllReleasesRead updates non-muted items only
      await db.setReleaseMuted('owner/repo', false);
      await db.markAllReleasesRead();
      final afterRead = await db.listWatchedReleases();
      expect(afterRead.first.lastReadTag, 'v2.0.0');

      // pruneOldData must NEVER delete 'hide' events even when > 90 days old
      await db.into(db.activityEvents).insert(
            ActivityEventsCompanion.insert(
              repoId: 'acme/hidden-forever',
              eventType: 'hide',
              createdAt: Value(DateTime.now().subtract(const Duration(days: 180))),
            ),
          );
      await db.into(db.activityEvents).insert(
            ActivityEventsCompanion.insert(
              repoId: 'acme/old-open',
              eventType: 'open',
              createdAt: Value(DateTime.now().subtract(const Duration(days: 180))),
            ),
          );
      await db.pruneOldData(keepEventDays: 90);
      final hidden = await db.getHiddenRepoIds();
      expect(hidden, contains('acme/hidden-forever'));
      await db.unhideRepo('acme/hidden-forever');
      expect(await db.getHiddenRepoIds(), isEmpty);

      // addRepoToCollection deduplicates case-insensitively
      final colId = await db.createCollection('Tools');
      await db.addRepoToCollection('Acme/Kit', colId);
      await db.addRepoToCollection('acme/kit', colId);
      expect((await db.getCollectionRepoIds(colId)).length, 1);
    });

    test('BackupService restores aiPresetId and imageProxyTemplate cleanly', () async {
      SharedPreferences.setMockInitialValues({});
      final prefs = await SharedPreferences.getInstance();
      final notifier = SettingsNotifier(PreferencesService(prefs));
      final db = AppDatabase(NativeDatabase.memory());
      addTearDown(db.close);

      final payload = jsonEncode({
        'version': 1,
        'collections': [],
        'readLaterIds': [],
        'notes': {},
        'customChannels': [],
        'subscribedStacks': ['ai', 'rust-sys'],
        'radarPinned': ['Acme/Core'],
        'radarMuted': ['acme/core'],
        'hiddenRepoIds': ['spam/repo'],
        'blockedTopics': [],
        'followedLogins': [],
        'settings': {
          'theme': 'dark',
          'aiPresetId': 'ollama',
          'aiBaseUrl': 'http://127.0.0.1:11434/v1',
          'aiModel': 'qwen2.5:14b',
          'imageProxyTemplate': 'https://img.example.com/?url={url}',
        },
      });

      await GitWanBackupService.importBackupJson(
        rawJson: payload,
        db: db,
        settingsNotifier: notifier,
      );

      expect(notifier.state.aiPresetId, 'ollama');
      expect(notifier.state.imageProxyTemplate, 'https://img.example.com/?url={url}');
      // Repo present in both radarPinned and radarMuted retains both flags
      final watched = await db.listWatchedReleases();
      expect(watched.length, 1);
      expect(watched.first.isPinned, isTrue);
      expect(watched.first.isMuted, isTrue);
      expect(await db.getHiddenRepoIds(), contains('spam/repo'));
    });

    test('GraphQL Release Radar parses latestRelease even when releases list is all prereleases', () {
      final query = GitHubApi.buildBatchReleasesGraphQLQuery(['oven-sh/bun']);
      expect(query, contains('latestRelease'));

      final parsed = GitHubApi.parseBatchReleasesResponse({
        'r0': {
          'nameWithOwner': 'oven-sh/bun',
          'latestRelease': {
            'tagName': 'bun-v1.3.0',
            'name': 'Bun v1.3.0',
            'description': 'Stable release',
            'publishedAt': '2026-12-20T00:00:00Z',
            'url': 'https://github.com/oven-sh/bun/releases/tag/bun-v1.3.0',
            'isPrerelease': false,
            'isDraft': false,
          },
          'releases': {
            'nodes': [
              {
                'tagName': 'canary-1',
                'name': 'Canary 1',
                'description': 'Nightly',
                'publishedAt': '2026-12-29T00:00:00Z',
                'url': 'https://github.com/oven-sh/bun/releases',
                'isPrerelease': true,
                'isDraft': false,
              },
            ],
          },
        },
      }, includePrerelease: false);

      expect(parsed.length, 1);
      expect(parsed.first.tagName, 'bun-v1.3.0');
    });

    test('ReadmePreprocessor strips inline HTML tags without splitting sentences across lines', () {
      final processed = ReadmePreprocessor.process(
        rawMarkdown: 'Hello <span style="color:red">World</span> from <small>GitWan</small>!',
        owner: 'acme',
        repo: 'demo',
        defaultBranch: 'main',
        isDark: true,
      );
      expect(processed.cleanedMarkdown, contains('Hello World from GitWan!'));
    });

    test('RepoCompareSheet evaluates licenses and generates Markdown comparison matrix', () {
      expect(evaluateLicense('MIT').level, LicenseFriendliness.permissive);
      expect(evaluateLicense('MPL-2.0').level, LicenseFriendliness.weakCopyleft);
      expect(evaluateLicense('AGPL-3.0').level, LicenseFriendliness.copyleft);

      const repoA = RepoItem(
        id: 'astral-sh/uv',
        name: 'uv',
        owner: 'astral-sh',
        avatarUrl: '',
        stars: 45000,
        starsDelta24h: 320,
        forks: 1200,
        language: 'Rust',
        license: 'MIT',
        topics: ['python', 'rust'],
        zhTitle: '极速 Python 包管理器',
        htmlUrl: 'https://github.com/astral-sh/uv',
      );
      const repoB = RepoItem(
        id: 'prefix-dev/pixi',
        name: 'pixi',
        owner: 'prefix-dev',
        avatarUrl: '',
        stars: 9500,
        starsDelta24h: 90,
        forks: 400,
        language: 'Rust',
        license: 'BSD-3-Clause',
        topics: ['python', 'rust'],
        zhTitle: '跨平台包管理工作流',
        htmlUrl: 'https://github.com/prefix-dev/pixi',
      );

      final md = buildCompareMarkdownTable([repoA, repoB]);
      expect(md, contains('| 对比维度 | [astral-sh/uv](https://github.com/astral-sh/uv) | [prefix-dev/pixi](https://github.com/prefix-dev/pixi) |'));
      expect(md, contains('MIT (商用友好)'));
      expect(md, contains('BSD-3-Clause (商用友好)'));
    });
  });
}
