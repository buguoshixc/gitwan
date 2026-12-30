import 'dart:convert';

import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gitwan/core/providers/app_providers.dart';
import 'package:gitwan/core/storage/backup_service.dart';
import 'package:gitwan/core/storage/preferences_service.dart';
import 'package:gitwan/core/theme/app_theme.dart';
import 'package:gitwan/data/db/app_database.dart';
import 'package:gitwan/domain/models/repo_item.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  setUpAll(() {
    driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
  });

  group('GitWanBackupService (Cross-Platform Web <-> Flutter v1)', () {
    late AppDatabase db;
    late PreferencesService prefs;
    late SettingsNotifier settingsNotifier;

    setUp(() async {
      SharedPreferences.setMockInitialValues({});
      final sp = await SharedPreferences.getInstance();
      prefs = PreferencesService(sp);
      settingsNotifier = SettingsNotifier(prefs);
      db = AppDatabase(NativeDatabase.memory());
    });

    tearDown(() async {
      await db.close();
    });

    test('exports v1 JSON excluding secrets and round-trips cleanly', () async {
      final colId = await db.createCollection('周末折腾');
      await db.addRepoToCollection('astral-sh/uv', colId);
      await db.setReadLater('openai/whisper', true);
      await db.saveNote('astral-sh/uv', '极速替代 pip');
      await db.saveCustomChannel(
        const CustomChannelRule(
          name: 'Rust AI',
          query: 'topic:rust topic:ai',
          lang: 'Rust',
          days: 30,
          minStars: 100,
          popularityWeight: 0.7,
          boostWords: ['fast'],
        ),
      );
      await db.setReleasePinned('flutter/flutter', true);
      await db.setReleaseMuted('spam/repo', true);
      await db.setFollowedOwner('torvalds', true, synced: false);
      await db.logActivity(repoId: 'Noisy/Project', eventType: 'hide');
      await db.logActivity(repoId: 'astral-sh/uv', eventType: 'open');

      final exported = await GitWanBackupService.exportBackupJson(
        db: db,
        settings: const AppSettings(
          appTheme: AppThemeKind.dark,
          readerFontSize: 17.5,
          customFeedUrl: 'https://example.com/feed',
          aiBaseUrl: 'https://api.deepseek.com/v1',
          aiModel: 'deepseek-chat',
          aiDailyTokenBudget: 120000,
          subscribedStacks: ['ai', 'rust-sys'],
          blockedInterestTopics: ['topic:crypto'],
        ),
      );

      final parsed = jsonDecode(exported) as Map<String, dynamic>;
      expect(parsed['version'], 1);
      expect((parsed['collections'] as List).length, 1);
      expect(parsed['readLaterIds'], ['openai/whisper']);
      expect((parsed['notes'] as Map)['astral-sh/uv']['content'], '极速替代 pip');
      expect(parsed['radarPinned'], ['flutter/flutter']);
      expect(parsed['radarMuted'], ['spam/repo']);
      expect(parsed['followedLogins'], ['torvalds']);
      expect(parsed['hiddenRepoIds'], ['noisy/project']);
      expect(await db.getReadRepoIds(), contains('astral-sh/uv'));
      expect(exported.contains('githubToken'), isFalse);
      expect(exported.contains('aiApiKey'), isFalse);

      // Import into a fresh DB (simulating Web -> Flutter migration)
      final freshDb = AppDatabase(NativeDatabase.memory());
      addTearDown(freshDb.close);

      final summary = await GitWanBackupService.importBackupJson(
        rawJson: exported,
        db: freshDb,
        settingsNotifier: settingsNotifier,
      );
      expect(summary.collections, 1);
      expect(summary.readLater, 1);
      expect(summary.notes, 1);
      expect(summary.customChannels, 1);

      final restoredNote = await freshDb.getNote('astral-sh/uv');
      expect(restoredNote?.content, '极速替代 pip');
      expect(await freshDb.getReadLaterRepoIds(), ['openai/whisper']);
      expect(await freshDb.getFollowedLogins(), {'torvalds'});
      expect(await freshDb.getHiddenRepoIds(), {'noisy/project'});
      expect(settingsNotifier.state.appTheme, AppThemeKind.dark);
      expect(settingsNotifier.state.customFeedUrl, 'https://example.com/feed');
      expect(settingsNotifier.state.subscribedStacks, ['ai', 'rust-sys']);
    });

    test('rejects invalid JSON and unsupported backup version', () async {
      await expectLater(
        GitWanBackupService.importBackupJson(
          rawJson: '',
          db: db,
          settingsNotifier: settingsNotifier,
        ),
        throwsA(isA<FormatException>()),
      );
      await expectLater(
        GitWanBackupService.importBackupJson(
          rawJson: jsonEncode({'version': 2}),
          db: db,
          settingsNotifier: settingsNotifier,
        ),
        throwsA(isA<FormatException>()),
      );
    });

    test('exports notes and collections to Markdown with repo metadata', () async {
      await db.upsertRepos([
        const RepoItem(
          id: 'astral-sh/uv',
          name: 'uv',
          owner: 'astral-sh',
          avatarUrl: '',
          defaultBranch: 'main',
          stars: 42000,
          starsDelta24h: 250,
          language: 'Rust',
          topics: ['python', 'rust'],
          category: 'rust-sys',
          zhTitle: '极速 Python 包管理器',
          painPoint: 'pip 慢',
          highlights: ['快'],
          desc: 'Fast Python package manager',
          images: [],
          coverType: 'poster',
          aspectHint: 1.0,
          htmlUrl: 'https://github.com/astral-sh/uv',
        ),
      ]);
      final colId = await db.createCollection('工具箱');
      await db.addRepoToCollection('astral-sh/uv', colId);
      await db.saveNote('astral-sh/uv', '日常 Python 项目必装。');

      final md = await GitWanBackupService.exportNotesAsMarkdown(db: db);
      expect(md, contains('# GitWan 开源笔记与收藏夹'));
      expect(md, contains('### [astral-sh/uv](https://github.com/astral-sh/uv)'));
      expect(md, contains('日常 Python 项目必装。'));
      expect(md, contains('### 工具箱 (1)'));
      expect(md, contains('极速 Python 包管理器'));
    });
  });
}
