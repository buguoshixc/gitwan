import 'package:drift/drift.dart' show Value;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gitwan/data/db/app_database.dart';
import 'package:gitwan/domain/models/repo_item.dart';
import 'package:gitwan/domain/recommender/interest_engine.dart';

void main() {
  group('InterestEngine (Explainable Local Recommender)', () {
    test('applies 7-day half-life decay accurately', () {
      final now = DateTime(2026, 12, 26, 12, 0);
      final sevenDaysAgo = now.subtract(const Duration(days: 7));
      final fourteenDaysAgo = now.subtract(const Duration(days: 14));

      expect(InterestEngine.decayFactor(now, now), closeTo(1.0, 0.001));
      expect(InterestEngine.decayFactor(sevenDaysAgo, now), closeTo(0.5, 0.001));
      expect(InterestEngine.decayFactor(fourteenDaysAgo, now), closeTo(0.25, 0.001));
    });

    test('enforces anti-noise threshold (>=2 distinct repos for implicit deep reads)', () {
      final now = DateTime(2026, 12, 26, 12, 0);
      final events = [
        // Single repo deep read -> should NOT enter profile
        BehaviorSignal(
          repoId: 'a/one',
          eventType: 'read_seconds',
          topic: 'noise-topic',
          value: 25,
          createdAt: now,
        ),
        // Two distinct repos deep read -> SHOULD enter profile
        BehaviorSignal(
          repoId: 'b/first',
          eventType: 'read_seconds',
          topic: 'rust',
          value: 15,
          createdAt: now,
        ),
        BehaviorSignal(
          repoId: 'b/second',
          eventType: 'read_seconds',
          topic: 'rust',
          value: 18,
          createdAt: now,
        ),
        // Explicit Star -> immediately enters profile
        BehaviorSignal(
          repoId: 'c/agent',
          eventType: 'star',
          topic: 'llm',
          value: 1,
          createdAt: now,
        ),
      ];

      final profile = InterestEngine.buildInterestProfile(
        events: events,
        blockedTopics: const {},
        now: now,
      );

      final topics = profile.map((e) => e.topic).toSet();
      expect(topics.contains('noise-topic'), isFalse);
      expect(topics.contains('rust'), isTrue);
      expect(topics.contains('llm'), isTrue);
      expect(profile.first.topic, 'llm'); // Star (+6) > 2x implicit (+5)
    });

    test('reranks preferred topic repos higher and respects blocked topics', () {
      final repoAi = RepoItem(
        id: 'org/ai-app',
        name: 'ai-app',
        owner: 'org',
        avatarUrl: '',
        stars: 1200,
        topics: const ['llm'],
        category: 'ai',
        zhTitle: 'AI App',
        htmlUrl: 'https://github.com/org/ai-app',
      );
      final repoOther = RepoItem(
        id: 'org/other',
        name: 'other',
        owner: 'org',
        avatarUrl: '',
        stars: 1200,
        topics: const ['php'],
        category: 'web',
        zhTitle: 'Other',
        htmlUrl: 'https://github.com/org/other',
      );

      final profile = [
        const InterestEvidence(
          topic: 'llm',
          weight: 10.0,
          evidenceCount: 2,
          sourceRepos: ['org/ai-app'],
          summaryReason: 'Star 仓库',
        ),
      ];

      final ranked = InterestEngine.rerank(
        candidates: [repoOther, repoAi],
        profile: profile,
        round: 1,
      );
      expect(ranked.first.id, 'org/ai-app');

      // When 'llm' is blocked, preferred boost is removed so higher-star 'org/other' wins
      final blockedProfile = InterestEngine.buildInterestProfile(
        events: [
          BehaviorSignal(
            repoId: 'org/ai-app',
            eventType: 'star',
            topic: 'llm',
            value: 1,
            createdAt: DateTime(2026, 12, 26, 12, 0),
          ),
        ],
        blockedTopics: const {'LLM'}, // uppercase input normalized
        now: DateTime(2026, 12, 26, 12, 0),
      );
      expect(blockedProfile.single.topic, 'llm');
      expect(blockedProfile.single.isBlocked, isTrue);

      final repoOtherPopular = repoOther.copyWith(stars: 90000);
      final rankedBlocked = InterestEngine.rerank(
        candidates: [repoAi, repoOtherPopular],
        profile: blockedProfile,
        round: 1,
      );
      expect(rankedBlocked.first.id, 'org/other');
    });

    test('isolates unverified single-repo implicit evidence and cancels star via unstar', () {
      final now = DateTime(2026, 12, 26, 12, 0);
      final events = [
        BehaviorSignal(
          repoId: 'a/one',
          eventType: 'star',
          topic: 'rust',
          value: 1,
          createdAt: now,
        ),
        // Single implicit read (<2 distinct repos) must not leak into evidence/counts
        BehaviorSignal(
          repoId: 'b/noise',
          eventType: 'read_seconds',
          topic: 'rust',
          value: 20,
          createdAt: now,
        ),
        // NaN value must be safely ignored
        BehaviorSignal(
          repoId: 'c/nan',
          eventType: 'read_seconds',
          topic: 'rust',
          value: double.nan,
          createdAt: now,
        ),
        // Star + unstar on same topic cancels out cleanly
        BehaviorSignal(
          repoId: 'd/temp',
          eventType: 'star',
          topic: 'go',
          value: 1,
          createdAt: now,
        ),
        BehaviorSignal(
          repoId: 'd/temp',
          eventType: 'unstar',
          topic: 'go',
          value: 1,
          createdAt: now,
        ),
      ];

      final profile = InterestEngine.buildInterestProfile(
        events: events,
        blockedTopics: const {},
        now: now,
      );
      expect(profile.length, 1);
      expect(profile.first.topic, 'rust');
      expect(profile.first.evidenceCount, 1);
      expect(profile.first.sourceRepos, ['a/one']);
      expect(profile.first.summaryReason, isNot(contains('深度阅读')));
    });
  });

  group('AppDatabase (Drift SQLite)', () {
    late AppDatabase db;

    setUp(() {
      db = AppDatabase(NativeDatabase.memory());
    });

    tearDown(() async {
      await db.close();
    });

    test('persists repos, offline READMEs, notes, collections, custom channels and clears cleanly', () async {
      const repo = RepoItem(
        id: 'acme/rocket',
        name: 'rocket',
        owner: 'acme',
        avatarUrl: '',
        stars: 4200,
        language: 'Rust',
        topics: ['rust', 'web'],
        category: 'rust-sys',
        zhTitle: '高性能 Rust Web 框架',
        htmlUrl: 'https://github.com/acme/rocket',
      );

      await db.upsertRepos([repo]);
      final fetched = await db.getCachedRepo('acme/rocket');
      expect(fetched?.zhTitle, '高性能 Rust Web 框架');

      await db.saveOfflineReadme(
        repoId: repo.id,
        rawMarkdown: '# Rocket\nHello',
        zhMarkdown: '# Rocket 中文\n你好',
        zhPath: 'README_zh.md',
      );
      final offline = await db.getOfflineReadme(repo.id);
      expect(offline?.zhPath, 'README_zh.md');
      expect(await db.totalOfflineReadmeBytes(), greaterThan(0));

      await db.saveNote(repo.id, '周末部署测试');
      expect((await db.getNote(repo.id))?.content, '周末部署测试');

      final colId = await db.createCollection('周末折腾');
      await db.addRepoToCollection(repo.id, colId);
      expect(await db.getCollectionRepoIds(colId), ['acme/rocket']);

      await db.saveCustomChannel(
        const CustomChannelRule(name: 'Rust Web', query: 'topic:rust-web', lang: 'Rust'),
      );
      expect((await db.listCustomChannels()).length, 1);

      await db.clearAllLocalData();
      expect(await db.getCachedRepo('acme/rocket'), isNull);
      expect(await db.listOfflineReadmes(), isEmpty);
      expect(await db.listCustomChannels(), isEmpty);
    });

    test('preserves caller ordering in getCachedReposByIds and deduplicates case-insensitively', () async {
      const r1 = RepoItem(
        id: 'Alpha/One',
        name: 'One',
        owner: 'Alpha',
        avatarUrl: '',
        zhTitle: 'First',
        htmlUrl: 'https://github.com/Alpha/One',
      );
      const r2 = RepoItem(
        id: 'Beta/Two',
        name: 'Two',
        owner: 'Beta',
        avatarUrl: '',
        zhTitle: 'Second',
        htmlUrl: 'https://github.com/Beta/Two',
      );
      await db.upsertRepos([r1, r2]);

      final ordered = await db.getCachedReposByIds(['beta/two', 'ALPHA/ONE']);
      expect(ordered.map((e) => e.id).toList(), ['Beta/Two', 'Alpha/One']);

      // Case-insensitive watched_releases deduplication
      await db.setReleasePinned('Flutter/Flutter', true);
      await db.upsertWatchedRelease(
        const WatchedReleasesCompanion(
          repoId: Value('flutter/flutter'),
          isPinned: Value(true),
          latestTag: Value('3.50.4'),
        ),
      );
      final watched = await db.listWatchedReleases();
      expect(watched.length, 1);
      expect(watched.single.repoId, 'flutter/flutter');

      // replaceSyncedFollowedLogins preserves local-only follows and removes unfollowed synced ones
      await db.setFollowedOwner('localdev', true, synced: false);
      await db.setFollowedOwner('oldgh', true, synced: true);
      await db.replaceSyncedFollowedLogins(['newgh']);
      final followed = await db.getFollowedLogins();
      expect(followed, containsAll(['localdev', 'newgh']));
      expect(followed.contains('oldgh'), isFalse);

      // clearAuthSyncedData wipes account-scoped stars & GitHub-synced follows while keeping local-only follows
      await db.setStarred('Alpha/One', true);
      await db.clearAuthSyncedData();
      expect(await db.getStarredIds(), isEmpty);
      expect(await db.getFollowedLogins(), {'localdev'});
    });
  });
}
