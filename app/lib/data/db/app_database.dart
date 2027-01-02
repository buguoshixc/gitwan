import 'dart:convert';
import 'dart:io';

import 'package:drift/drift.dart';
import 'package:drift/native.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

import '../../domain/models/repo_item.dart';

part 'app_database.g.dart';

/// 1. repos_cache: cached repo metadata, Chinese enrichment, and cover images.
class ReposCache extends Table {
  TextColumn get repoId => text()();
  TextColumn get payloadJson => text()();
  TextColumn get category => text().withDefault(const Constant('ai'))();
  IntColumn get stars => integer().withDefault(const Constant(0))();
  DateTimeColumn get fetchedAt => dateTime().withDefault(currentDateAndTime)();

  @override
  Set<Column> get primaryKey => {repoId};
}

/// 2. readme_offline: offline cached raw/cleaned README markdown & metadata.
class ReadmeOffline extends Table {
  TextColumn get repoId => text()();
  TextColumn get rawMarkdown => text()();
  TextColumn get zhMarkdown => text().nullable()();
  TextColumn get zhPath => text().nullable()();
  TextColumn get cleanedText => text().withDefault(const Constant(''))();
  IntColumn get sizeBytes => integer().withDefault(const Constant(0))();
  DateTimeColumn get cachedAt => dateTime().withDefault(currentDateAndTime)();

  @override
  Set<Column> get primaryKey => {repoId};
}

/// 3. user_collections: local custom folders (separate from GitHub Stars).
class UserCollections extends Table {
  IntColumn get id => integer().autoIncrement()();
  TextColumn get name => text()();
  TextColumn get description => text().withDefault(const Constant(''))();
  DateTimeColumn get createdAt => dateTime().withDefault(currentDateAndTime)();
}

/// 4. collection_items: many-to-many repo <-> collection + read-later flag.
class CollectionItems extends Table {
  TextColumn get repoId => text()();
  IntColumn get collectionId => integer().withDefault(const Constant(0))();
  BoolColumn get isReadLater => boolean().withDefault(const Constant(false))();
  DateTimeColumn get addedAt => dateTime().withDefault(currentDateAndTime)();

  @override
  Set<Column> get primaryKey => {repoId, collectionId};
}

/// 5. repo_notes: private local Markdown notes for a repo.
class RepoNotes extends Table {
  TextColumn get repoId => text()();
  TextColumn get content => text()();
  DateTimeColumn get updatedAt => dateTime().withDefault(currentDateAndTime)();

  @override
  Set<Column> get primaryKey => {repoId};
}

/// 6. custom_channels: user-authored or AI-generated discovery channel rules.
class CustomChannels extends Table {
  IntColumn get id => integer().autoIncrement()();
  TextColumn get name => text()();
  TextColumn get query => text()();
  TextColumn get lang => text().withDefault(const Constant(''))();
  IntColumn get days => integer().withDefault(const Constant(30))();
  IntColumn get minStars => integer().withDefault(const Constant(30))();
  RealColumn get popularityWeight => real().withDefault(const Constant(0.5))();
  TextColumn get boostWordsJson => text().withDefault(const Constant('[]'))();
  DateTimeColumn get createdAt => dateTime().withDefault(currentDateAndTime)();
}

/// 7. watched_releases: Release radar entries, pinned/muted state, read tag & AI summary cache.
class WatchedReleases extends Table {
  TextColumn get repoId => text()();
  BoolColumn get isPinned => boolean().withDefault(const Constant(false))();
  BoolColumn get isMuted => boolean().withDefault(const Constant(false))();
  TextColumn get lastReadTag => text().nullable()();
  TextColumn get latestTag => text().nullable()();
  TextColumn get latestName => text().nullable()();
  TextColumn get latestBody => text().nullable()();
  TextColumn get latestHtmlUrl => text().nullable()();
  TextColumn get latestPublishedAt => text().nullable()();
  TextColumn get aiSummaryJson => text().nullable()();
  DateTimeColumn get checkedAt => dateTime().withDefault(currentDateAndTime)();

  @override
  Set<Column> get primaryKey => {repoId};
}

/// 8. activity_events: local behavior events powering explainable recommendations.
class ActivityEvents extends Table {
  IntColumn get id => integer().autoIncrement()();
  TextColumn get repoId => text()();
  TextColumn get eventType => text()(); // open | read_seconds | star | unstar | bookmark | hide | tag_click | source_click | topic_fav
  TextColumn get topic => text().withDefault(const Constant(''))();
  RealColumn get value => real().withDefault(const Constant(1.0))();
  DateTimeColumn get createdAt => dateTime().withDefault(currentDateAndTime)();
}

/// 9. starred_repos: synced GitHub Starred repo IDs.
class StarredRepos extends Table {
  TextColumn get repoId => text()();
  DateTimeColumn get starredAt => dateTime().withDefault(currentDateAndTime)();

  @override
  Set<Column> get primaryKey => {repoId};
}

/// 10. followed_owners: GitHub Following or local-only followed authors.
class FollowedOwners extends Table {
  TextColumn get login => text()();
  TextColumn get avatarUrl => text().withDefault(const Constant(''))();
  BoolColumn get syncedToGithub => boolean().withDefault(const Constant(false))();
  DateTimeColumn get followedAt => dateTime().withDefault(currentDateAndTime)();

  @override
  Set<Column> get primaryKey => {login};
}

/// 11. feed_snapshots: offline-first cached JSON snapshots (manifest, dailies, weeks, channels).
class FeedSnapshots extends Table {
  TextColumn get cacheKey => text()();
  TextColumn get payloadJson => text()();
  DateTimeColumn get updatedAt => dateTime().withDefault(currentDateAndTime)();

  @override
  Set<Column> get primaryKey => {cacheKey};
}

@DriftDatabase(
  tables: [
    ReposCache,
    ReadmeOffline,
    UserCollections,
    CollectionItems,
    RepoNotes,
    CustomChannels,
    WatchedReleases,
    ActivityEvents,
    StarredRepos,
    FollowedOwners,
    FeedSnapshots,
  ],
)
class AppDatabase extends _$AppDatabase {
  AppDatabase([QueryExecutor? executor]) : super(executor ?? _openConnection());

  @override
  int get schemaVersion => 1;

  @override
  MigrationStrategy get migration => MigrationStrategy(
        beforeOpen: (details) async {
          try {
            await customStatement('PRAGMA journal_mode = WAL');
            await customStatement('PRAGMA busy_timeout = 5000');
          } catch (_) {
            // In-memory SQLite may not support WAL; safe to ignore
          }
          await customStatement(
            'CREATE INDEX IF NOT EXISTS idx_activity_events_created_at ON activity_events(created_at)',
          );
          await customStatement(
            'CREATE INDEX IF NOT EXISTS idx_activity_events_type_created ON activity_events(event_type, created_at)',
          );
          await customStatement(
            'CREATE INDEX IF NOT EXISTS idx_collection_items_collection_id ON collection_items(collection_id)',
          );
          await customStatement(
            'CREATE INDEX IF NOT EXISTS idx_collection_items_read_later ON collection_items(is_read_later, added_at)',
          );
          await customStatement(
            'CREATE INDEX IF NOT EXISTS idx_repos_cache_fetched_at ON repos_cache(fetched_at)',
          );
          const expressionIndexes = [
            'CREATE INDEX IF NOT EXISTS idx_repos_cache_repo_id_lower ON repos_cache(LOWER(repo_id))',
            'CREATE INDEX IF NOT EXISTS idx_readme_offline_repo_id_lower ON readme_offline(LOWER(repo_id))',
            'CREATE INDEX IF NOT EXISTS idx_collection_items_repo_id_lower ON collection_items(LOWER(repo_id))',
            'CREATE INDEX IF NOT EXISTS idx_repo_notes_repo_id_lower ON repo_notes(LOWER(repo_id))',
            'CREATE INDEX IF NOT EXISTS idx_watched_releases_repo_id_lower ON watched_releases(LOWER(repo_id))',
            'CREATE INDEX IF NOT EXISTS idx_starred_repos_repo_id_lower ON starred_repos(LOWER(repo_id))',
            'CREATE INDEX IF NOT EXISTS idx_activity_events_repo_id_lower ON activity_events(LOWER(repo_id))',
          ];
          for (final sql in expressionIndexes) {
            await customStatement(sql);
          }
          try {
            await pruneOldData();
          } catch (_) {}
        },
      );

  // --- Feed Snapshots ---
  Future<void> saveFeedSnapshot(String key, String payloadJson) async {
    await into(feedSnapshots).insertOnConflictUpdate(
      FeedSnapshotsCompanion.insert(
        cacheKey: key,
        payloadJson: payloadJson,
        updatedAt: Value(DateTime.now()),
      ),
    );
  }

  Future<String?> getFeedSnapshot(String key) async {
    final row = await (select(feedSnapshots)..where((t) => t.cacheKey.equals(key)))
        .getSingleOrNull();
    return row?.payloadJson;
  }

  Future<FeedSnapshot?> getFeedSnapshotEntry(String key) {
    return (select(feedSnapshots)..where((t) => t.cacheKey.equals(key))).getSingleOrNull();
  }

  Future<void> deleteFeedSnapshot(String key) async {
    await (delete(feedSnapshots)..where((t) => t.cacheKey.equals(key))).go();
  }

  // --- Repos Cache ---
  Future<void> upsertRepos(List<RepoItem> items) async {
    if (items.isEmpty) return;
    final deduped = <String, RepoItem>{};
    for (final r in items) {
      final id = r.id.trim();
      if (id.isEmpty) continue;
      deduped[id.toLowerCase()] = r;
    }
    if (deduped.isEmpty) return;

    final canonicalByLower = <String, String>{
      for (final e in deduped.entries) e.key: e.value.id,
    };
    final staleIds = <String>[];
    final keys = canonicalByLower.keys.toList();
    const chunkSize = 450;
    for (var i = 0; i < keys.length; i += chunkSize) {
      final chunk = keys.sublist(i, (i + chunkSize).clamp(0, keys.length));
      final placeholders = List.filled(chunk.length, '?').join(',');
      final rows = await customSelect(
        'SELECT repo_id FROM repos_cache WHERE LOWER(repo_id) IN ($placeholders)',
        variables: chunk.map(Variable.withString).toList(),
        readsFrom: {reposCache},
      ).get();
      for (final row in rows) {
        final existing = row.read<String>('repo_id');
        final canonical = canonicalByLower[existing.toLowerCase()];
        if (canonical != null && existing != canonical) {
          staleIds.add(existing);
        }
      }
    }

    await transaction(() async {
      for (var i = 0; i < staleIds.length; i += 400) {
        final chunk = staleIds.sublist(i, (i + 400).clamp(0, staleIds.length));
        await (delete(reposCache)..where((t) => t.repoId.isIn(chunk))).go();
      }
      await batch((b) {
        b.insertAllOnConflictUpdate(
          reposCache,
          deduped.values
              .map(
                (r) => ReposCacheCompanion.insert(
                  repoId: r.id,
                  payloadJson: r.toJsonString(),
                  category: Value(r.category),
                  stars: Value(r.stars),
                  fetchedAt: Value(DateTime.now()),
                ),
              )
              .toList(),
        );
      });
    });
  }

  Future<RepoItem?> getCachedRepo(String repoId) async {
    final lower = repoId.trim().toLowerCase();
    final rows = await (select(reposCache)
          ..where((t) => t.repoId.equals(repoId) | t.repoId.lower().equals(lower))
          ..orderBy([(t) => OrderingTerm.desc(t.fetchedAt)])
          ..limit(1))
        .get();
    if (rows.isEmpty) return null;
    try {
      return RepoItem.fromJson(jsonDecode(rows.first.payloadJson) as Map<String, dynamic>);
    } catch (_) {
      return null;
    }
  }

  /// Fetches cached repositories matching [ids] (case-insensitively), chunked under
  /// SQLite's variable limit, resilient to corrupted rows, and preserving [ids] order.
  Future<List<RepoItem>> getCachedReposByIds(List<String> ids) async {
    if (ids.isEmpty) return [];
    final byLower = <String, RepoItem>{};
    const chunkSize = 450;
    final lowerIds = ids.map((e) => e.trim().toLowerCase()).where((e) => e.isNotEmpty).toSet().toList();

    for (var i = 0; i < lowerIds.length; i += chunkSize) {
      final chunk = lowerIds.sublist(i, (i + chunkSize).clamp(0, lowerIds.length));
      final rows = await (select(reposCache)
            ..where((t) => t.repoId.lower().isIn(chunk))
            ..orderBy([(t) => OrderingTerm.asc(t.fetchedAt)]))
          .get();
      for (final row in rows) {
        try {
          final parsed = RepoItem.fromJson(jsonDecode(row.payloadJson) as Map<String, dynamic>);
          byLower[row.repoId.toLowerCase()] = parsed;
        } catch (_) {
          // Skip corrupted cache entry rather than breaking the whole list
        }
      }
    }

    final ordered = <RepoItem>[];
    final emitted = <String>{};
    for (final id in ids) {
      final key = id.trim().toLowerCase();
      if (!emitted.add(key)) continue;
      final item = byLower[key];
      if (item != null) ordered.add(item);
    }
    return ordered;
  }

  // --- Offline README ---
  Future<void> saveOfflineReadme({
    required String repoId,
    required String rawMarkdown,
    String? zhMarkdown,
    String? zhPath,
    String cleanedText = '',
  }) async {
    final bytes = utf8.encode(rawMarkdown).length +
        utf8.encode(zhMarkdown ?? '').length +
        utf8.encode(cleanedText).length;
    await transaction(() async {
      final existing = await (select(readmeOffline)
            ..where((t) => t.repoId.lower().equals(repoId.trim().toLowerCase())))
          .getSingleOrNull();
      final targetId = existing?.repoId ?? repoId;
      await into(readmeOffline).insertOnConflictUpdate(
        ReadmeOfflineCompanion.insert(
          repoId: targetId,
          rawMarkdown: rawMarkdown,
          zhMarkdown: Value(zhMarkdown),
          zhPath: Value(zhPath),
          cleanedText: Value(cleanedText),
          sizeBytes: Value(bytes),
          cachedAt: Value(DateTime.now()),
        ),
      );
    });
  }

  Future<ReadmeOfflineData?> getOfflineReadme(String repoId) async {
    final rows = await (select(readmeOffline)
          ..where((t) => t.repoId.equals(repoId) | t.repoId.lower().equals(repoId.trim().toLowerCase()))
          ..limit(1))
        .get();
    return rows.isEmpty ? null : rows.first;
  }

  Future<List<ReadmeOfflineData>> listOfflineReadmes() {
    return (select(readmeOffline)..orderBy([(t) => OrderingTerm.desc(t.cachedAt)])).get();
  }

  Future<void> removeOfflineReadme(String repoId) async {
    final lower = repoId.trim().toLowerCase();
    await (delete(readmeOffline)..where((t) => t.repoId.lower().equals(lower))).go();
  }

  Future<List<RepoItem>> listCachedRepos({int limit = 500}) async {
    final rows = await (select(reposCache)
          ..orderBy([(t) => OrderingTerm.desc(t.fetchedAt)])
          ..limit(limit))
        .get();
    final out = <RepoItem>[];
    for (final row in rows) {
      try {
        final decoded = jsonDecode(row.payloadJson);
        if (decoded is Map<String, dynamic>) {
          out.add(RepoItem.fromJson(decoded));
        }
      } catch (_) {
        // Skip corrupted cache row
      }
    }
    return out;
  }

  Future<int> totalOfflineReadmeBytes() async {
    final sumExpr = readmeOffline.sizeBytes.sum();
    final query = selectOnly(readmeOffline)..addColumns([sumExpr]);
    final row = await query.getSingleOrNull();
    return row?.read(sumExpr) ?? 0;
  }

  Future<void> clearOfflineReadmes() => delete(readmeOffline).go();

  // --- Stars ---
  Future<Set<String>> getStarredIds() async {
    final rows = await select(starredRepos).get();
    return rows.map((e) => e.repoId).toSet();
  }

  Future<void> replaceStarredIds(List<String> repoIds) async {
    final seen = <String>{};
    final deduped = <String>[];
    for (final raw in repoIds) {
      final id = raw.trim();
      if (id.isEmpty) continue;
      if (seen.add(id.toLowerCase())) deduped.add(id);
    }
    await transaction(() async {
      await delete(starredRepos).go();
      if (deduped.isEmpty) return;
      await batch((b) {
        b.insertAllOnConflictUpdate(
          starredRepos,
          deduped.map((id) => StarredReposCompanion.insert(repoId: id)).toList(),
        );
      });
    });
  }

  /// Adds newly-fetched starred repos without removing known stars beyond the
  /// 300-item sync window (used when GitHub has more pages than we fetched).
  Future<void> mergeStarredIds(List<String> repoIds) async {
    final normalized = <String, String>{};
    for (final raw in repoIds) {
      final id = raw.trim();
      if (id.isEmpty) continue;
      normalized[id.toLowerCase()] = id;
    }
    if (normalized.isEmpty) return;
    await transaction(() async {
      final existing = await select(starredRepos).get();
      final existingByLower = <String, String>{
        for (final r in existing) r.repoId.toLowerCase(): r.repoId,
      };
      final stale = <String>[];
      final toInsert = <StarredReposCompanion>[];
      for (final entry in normalized.entries) {
        final prior = existingByLower[entry.key];
        if (prior != null && prior == entry.value) continue;
        if (prior != null && prior != entry.value) stale.add(prior);
        toInsert.add(
          StarredReposCompanion.insert(
            repoId: entry.value,
            starredAt: Value(DateTime.now()),
          ),
        );
      }
      if (stale.isNotEmpty) {
        await (delete(starredRepos)..where((t) => t.repoId.isIn(stale))).go();
      }
      if (toInsert.isNotEmpty) {
        await batch((b) => b.insertAllOnConflictUpdate(starredRepos, toInsert));
      }
    });
  }

  Future<void> setStarred(String repoId, bool starred) async {
    final lower = repoId.trim().toLowerCase();
    if (starred) {
      await transaction(() async {
        await (delete(starredRepos)..where((t) => t.repoId.lower().equals(lower))).go();
        await into(starredRepos).insertOnConflictUpdate(
          StarredReposCompanion.insert(repoId: repoId, starredAt: Value(DateTime.now())),
        );
      });
    } else {
      await (delete(starredRepos)..where((t) => t.repoId.lower().equals(lower))).go();
    }
  }

  // --- Followed Owners ---
  Future<Set<String>> getFollowedLogins() async {
    final rows = await select(followedOwners).get();
    return rows.map((e) => e.login.toLowerCase()).toSet();
  }

  Future<void> setFollowedOwner(String login, bool follow, {String avatarUrl = '', bool synced = false}) async {
    final key = login.trim().toLowerCase();
    if (key.isEmpty) return;
    if (follow) {
      await into(followedOwners).insertOnConflictUpdate(
        FollowedOwnersCompanion.insert(
          login: key,
          avatarUrl: Value(avatarUrl),
          syncedToGithub: Value(synced),
          followedAt: Value(DateTime.now()),
        ),
      );
    } else {
      await (delete(followedOwners)..where((t) => t.login.equals(key))).go();
    }
  }

  /// Syncs GitHub-followed authors while preserving local-only follows (`syncedToGithub == false`).
  Future<void> replaceSyncedFollowedLogins(List<String> logins) async {
    final normalized = logins.map((e) => e.trim().toLowerCase()).where((e) => e.isNotEmpty).toSet();
    await transaction(() async {
      final existingSynced = await (select(followedOwners)
            ..where((t) => t.syncedToGithub.equals(true)))
          .get();
      for (final row in existingSynced) {
        if (!normalized.contains(row.login.toLowerCase())) {
          await (delete(followedOwners)..where((t) => t.login.equals(row.login))).go();
        }
      }
      if (normalized.isNotEmpty) {
        await batch((b) {
          b.insertAllOnConflictUpdate(
            followedOwners,
            normalized
                .map(
                  (login) => FollowedOwnersCompanion.insert(
                    login: login,
                    syncedToGithub: const Value(true),
                    followedAt: Value(DateTime.now()),
                  ),
                )
                .toList(),
          );
        });
      }
    });
  }

  /// Clears account-scoped GitHub Stars and GitHub-synced Followed Owners on sign out,
  /// preserving local-only follows (`syncedToGithub == false`).
  Future<void> clearAuthSyncedData() async {
    await transaction(() async {
      await delete(starredRepos).go();
      await (delete(followedOwners)..where((t) => t.syncedToGithub.equals(true))).go();
    });
  }

  // --- Collections & Read Later ---
  Future<List<UserCollection>> listCollections() {
    return (select(userCollections)..orderBy([(t) => OrderingTerm.desc(t.createdAt)])).get();
  }

  Future<int> createCollection(String name, {String description = ''}) {
    return into(userCollections).insert(
      UserCollectionsCompanion.insert(name: name, description: Value(description)),
    );
  }

  Future<void> deleteCollection(int id) async {
    if (id <= 0) return;
    await transaction(() async {
      await (delete(collectionItems)..where((t) => t.collectionId.equals(id))).go();
      await (delete(userCollections)..where((t) => t.id.equals(id))).go();
    });
  }

  Future<void> setReadLater(String repoId, bool readLater) async {
    final lower = repoId.trim().toLowerCase();
    if (readLater) {
      await transaction(() async {
        await (delete(collectionItems)
              ..where((t) => t.repoId.lower().equals(lower) & t.collectionId.equals(0)))
            .go();
        await into(collectionItems).insertOnConflictUpdate(
          CollectionItemsCompanion.insert(
            repoId: repoId,
            collectionId: const Value(0),
            isReadLater: const Value(true),
            addedAt: Value(DateTime.now()),
          ),
        );
      });
    } else {
      await (delete(collectionItems)
            ..where((t) => t.repoId.lower().equals(lower) & t.collectionId.equals(0)))
          .go();
    }
  }

  Future<bool> isReadLater(String repoId) async {
    final lower = repoId.trim().toLowerCase();
    final rows = await (select(collectionItems)
          ..where((t) => t.repoId.lower().equals(lower) & t.collectionId.equals(0) & t.isReadLater.equals(true))
          ..limit(1))
        .get();
    return rows.isNotEmpty;
  }

  Future<List<String>> getReadLaterRepoIds() async {
    final rows = await (select(collectionItems)
          ..where((t) => t.isReadLater.equals(true))
          ..orderBy([(t) => OrderingTerm.desc(t.addedAt)]))
        .get();
    final seen = <String>{};
    final out = <String>[];
    for (final e in rows) {
      if (seen.add(e.repoId.toLowerCase())) {
        out.add(e.repoId);
      }
    }
    return out;
  }

  Future<void> addRepoToCollection(String repoId, int collectionId) async {
    final lower = repoId.trim().toLowerCase();
    await transaction(() async {
      await (delete(collectionItems)
            ..where((t) => t.repoId.lower().equals(lower) & t.collectionId.equals(collectionId)))
          .go();
      await into(collectionItems).insertOnConflictUpdate(
        CollectionItemsCompanion.insert(
          repoId: repoId,
          collectionId: Value(collectionId),
          isReadLater: const Value(false),
          addedAt: Value(DateTime.now()),
        ),
      );
    });
  }

  Future<void> removeRepoFromCollection(String repoId, int collectionId) async {
    final lower = repoId.trim().toLowerCase();
    await (delete(collectionItems)
          ..where((t) => t.repoId.lower().equals(lower) & t.collectionId.equals(collectionId)))
        .go();
  }

  Future<List<String>> getCollectionRepoIds(int collectionId) async {
    final rows = await (select(collectionItems)
          ..where((t) => t.collectionId.equals(collectionId))
          ..orderBy([(t) => OrderingTerm.desc(t.addedAt)]))
        .get();
    return rows.map((e) => e.repoId).toList();
  }

  // --- Notes ---
  Future<RepoNote?> getNote(String repoId) async {
    final lower = repoId.trim().toLowerCase();
    final rows = await (select(repoNotes)
          ..where((t) => t.repoId.equals(repoId) | t.repoId.lower().equals(lower))
          ..limit(1))
        .get();
    return rows.isEmpty ? null : rows.first;
  }

  Future<List<RepoNote>> listNotes() {
    return (select(repoNotes)..orderBy([(t) => OrderingTerm.desc(t.updatedAt)])).get();
  }

  Future<void> saveNote(String repoId, String content) async {
    final lower = repoId.trim().toLowerCase();
    if (content.trim().isEmpty) {
      await (delete(repoNotes)..where((t) => t.repoId.lower().equals(lower))).go();
      return;
    }
    await transaction(() async {
      final existing = await (select(repoNotes)
            ..where((t) => t.repoId.lower().equals(lower))
            ..limit(1))
          .get();
      final targetId = existing.isNotEmpty ? existing.first.repoId : repoId;
      await into(repoNotes).insertOnConflictUpdate(
        RepoNotesCompanion.insert(
          repoId: targetId,
          content: content,
          updatedAt: Value(DateTime.now()),
        ),
      );
    });
  }

  // --- Custom Channels ---
  Future<List<CustomChannelRule>> listCustomChannels() async {
    final rows = await (select(customChannels)..orderBy([(t) => OrderingTerm.desc(t.createdAt)])).get();
    return rows.map((r) {
      var boostWords = const <String>[];
      try {
        final decoded = jsonDecode(r.boostWordsJson);
        if (decoded is List) {
          boostWords = decoded.map((e) => e.toString()).toList();
        }
      } catch (_) {}
      return CustomChannelRule(
        id: r.id,
        name: r.name,
        query: r.query,
        lang: r.lang,
        days: r.days,
        minStars: r.minStars,
        popularityWeight: r.popularityWeight,
        boostWords: boostWords,
      );
    }).toList();
  }

  Future<int> saveCustomChannel(CustomChannelRule rule) {
    if (rule.id != null) {
      return (update(customChannels)..where((t) => t.id.equals(rule.id!))).write(
        CustomChannelsCompanion(
          name: Value(rule.name),
          query: Value(rule.query),
          lang: Value(rule.lang),
          days: Value(rule.days),
          minStars: Value(rule.minStars),
          popularityWeight: Value(rule.popularityWeight),
          boostWordsJson: Value(jsonEncode(rule.boostWords)),
        ),
      );
    }
    return into(customChannels).insert(
      CustomChannelsCompanion.insert(
        name: rule.name,
        query: rule.query,
        lang: Value(rule.lang),
        days: Value(rule.days),
        minStars: Value(rule.minStars),
        popularityWeight: Value(rule.popularityWeight),
        boostWordsJson: Value(jsonEncode(rule.boostWords)),
      ),
    );
  }

  Future<void> deleteCustomChannel(int id) {
    return (delete(customChannels)..where((t) => t.id.equals(id))).go();
  }

  // --- Watched Releases (Release Radar) ---
  Future<List<WatchedRelease>> listWatchedReleases() {
    return (select(watchedReleases)
          ..orderBy([
            (t) => OrderingTerm.desc(t.isPinned),
            (t) => OrderingTerm.desc(t.latestPublishedAt),
          ]))
        .get();
  }

  /// Atomically upserts a watched release while deduplicating differently-cased `repoId` rows
  /// and preserving existing columns for any `Value.absent()` fields on the incoming companion.
  Future<void> upsertWatchedRelease(WatchedReleasesCompanion entry) async {
    if (!entry.repoId.present) {
      await into(watchedReleases).insertOnConflictUpdate(entry);
      return;
    }
    final incomingId = entry.repoId.value.trim();
    final lower = incomingId.toLowerCase();
    await transaction(() async {
      final existingRows = await (select(watchedReleases)
            ..where((t) => t.repoId.lower().equals(lower)))
          .get();
      WatchedRelease? prior;
      for (final row in existingRows) {
        prior ??= row;
        if (row.repoId == incomingId) {
          prior = row;
        }
      }
      for (final row in existingRows) {
        if (row.repoId != incomingId) {
          await (delete(watchedReleases)..where((t) => t.repoId.equals(row.repoId))).go();
        }
      }
      final merged = prior == null
          ? entry
          : WatchedReleasesCompanion(
              repoId: Value(incomingId),
              isPinned: entry.isPinned.present ? entry.isPinned : Value(prior.isPinned),
              isMuted: entry.isMuted.present ? entry.isMuted : Value(prior.isMuted),
              latestTag: entry.latestTag.present ? entry.latestTag : Value(prior.latestTag),
              latestName: entry.latestName.present ? entry.latestName : Value(prior.latestName),
              latestBody: entry.latestBody.present ? entry.latestBody : Value(prior.latestBody),
              latestPublishedAt: entry.latestPublishedAt.present
                  ? entry.latestPublishedAt
                  : Value(prior.latestPublishedAt),
              latestHtmlUrl:
                  entry.latestHtmlUrl.present ? entry.latestHtmlUrl : Value(prior.latestHtmlUrl),
              lastReadTag:
                  entry.lastReadTag.present ? entry.lastReadTag : Value(prior.lastReadTag),
              aiSummaryJson:
                  entry.aiSummaryJson.present ? entry.aiSummaryJson : Value(prior.aiSummaryJson),
              checkedAt: entry.checkedAt.present ? entry.checkedAt : Value(prior.checkedAt),
            );
      await into(watchedReleases).insertOnConflictUpdate(merged);
    });
  }

  Future<void> markAllReleasesRead() async {
    await customStatement(
      'UPDATE watched_releases SET last_read_tag = latest_tag '
      'WHERE latest_tag IS NOT NULL AND latest_tag != \'\' AND is_muted = 0',
    );
  }

  Future<void> markReleaseRead(String repoId, String tagName) async {
    final lower = repoId.trim().toLowerCase();
    await (update(watchedReleases)..where((t) => t.repoId.lower().equals(lower)))
        .write(WatchedReleasesCompanion(lastReadTag: Value(tagName)));
  }

  Future<void> setReleasePinned(String repoId, bool pinned) async {
    final trimmed = repoId.trim();
    final lower = trimmed.toLowerCase();
    await transaction(() async {
      final existing = await (select(watchedReleases)
            ..where((t) => t.repoId.lower().equals(lower))
            ..limit(1))
          .get();
      if (existing.isEmpty) {
        await into(watchedReleases).insert(
          WatchedReleasesCompanion.insert(repoId: trimmed, isPinned: Value(pinned)),
          mode: InsertMode.insertOrReplace,
        );
      } else {
        await (update(watchedReleases)..where((t) => t.repoId.equals(existing.first.repoId)))
            .write(WatchedReleasesCompanion(isPinned: Value(pinned)));
      }
    });
  }

  Future<void> setReleaseMuted(String repoId, bool muted) async {
    final trimmed = repoId.trim();
    final lower = trimmed.toLowerCase();
    await transaction(() async {
      final existing = await (select(watchedReleases)
            ..where((t) => t.repoId.lower().equals(lower))
            ..limit(1))
          .get();
      if (existing.isEmpty) {
        await into(watchedReleases).insert(
          WatchedReleasesCompanion.insert(repoId: trimmed, isMuted: Value(muted)),
          mode: InsertMode.insertOrReplace,
        );
      } else {
        await (update(watchedReleases)..where((t) => t.repoId.equals(existing.first.repoId)))
            .write(WatchedReleasesCompanion(isMuted: Value(muted)));
      }
    });
  }

  Future<void> saveReleaseAiSummary(String repoId, String summaryJson) async {
    final lower = repoId.trim().toLowerCase();
    await (update(watchedReleases)..where((t) => t.repoId.lower().equals(lower)))
        .write(WatchedReleasesCompanion(aiSummaryJson: Value(summaryJson)));
  }

  // --- Activity Events ---
  Future<void> logActivity({
    required String repoId,
    required String eventType,
    String topic = '',
    double value = 1.0,
  }) async {
    await into(activityEvents).insert(
      ActivityEventsCompanion.insert(
        repoId: repoId,
        eventType: eventType,
        topic: Value(topic.toLowerCase()),
        value: Value(value.isFinite ? value : 1.0),
        createdAt: Value(DateTime.now()),
      ),
    );
  }

  Future<List<ActivityEvent>> getRecentEvents({int days = 30}) {
    final cutoff = DateTime.now().subtract(Duration(days: days));
    return (select(activityEvents)
          ..where((t) => t.createdAt.isBiggerOrEqualValue(cutoff))
          ..orderBy([(t) => OrderingTerm.desc(t.createdAt)]))
        .get();
  }

  Future<List<String>> getRecentViewedRepoIds({int limit = 60}) async {
    final rows = await customSelect(
      'SELECT repo_id, MAX(created_at) AS last_seen '
      'FROM activity_events '
      'WHERE event_type = ? '
      'GROUP BY LOWER(repo_id) '
      'ORDER BY last_seen DESC '
      'LIMIT ?',
      variables: [
        Variable.withString('open'),
        Variable.withInt(limit),
      ],
      readsFrom: {activityEvents},
    ).get();
    return rows.map((r) => r.read<String>('repo_id')).toList();
  }

  Future<Set<String>> getReadRepoIds({int limit = 500}) async {
    final rows = await customSelect(
      'SELECT LOWER(repo_id) AS rid, MAX(created_at) AS last_read '
      'FROM activity_events '
      'WHERE event_type IN (?, ?) '
      'GROUP BY LOWER(repo_id) '
      'ORDER BY last_read DESC '
      'LIMIT ?',
      variables: [
        Variable.withString('open'),
        Variable.withString('read_seconds'),
        Variable.withInt(limit),
      ],
      readsFrom: {activityEvents},
    ).get();
    return rows.map((r) => r.read<String>('rid')).toSet();
  }

  Future<Set<String>> getHiddenRepoIds() async {
    final rows = await customSelect(
      'SELECT DISTINCT LOWER(repo_id) AS rid '
      'FROM activity_events '
      'WHERE event_type = ?',
      variables: [Variable.withString('hide')],
      readsFrom: {activityEvents},
    ).get();
    return rows.map((r) => r.read<String>('rid')).toSet();
  }

  Future<void> unhideRepo(String repoId) async {
    final lower = repoId.trim().toLowerCase();
    await (delete(activityEvents)
          ..where((t) => t.repoId.lower().equals(lower) & t.eventType.equals('hide')))
        .go();
  }

  Future<void> clearHiddenRepos() async {
    await (delete(activityEvents)..where((t) => t.eventType.equals('hide'))).go();
  }

  Future<void> clearBrowsingHistory() async {
    await (delete(activityEvents)..where((t) => t.eventType.equals('open'))).go();
  }

  /// Periodically trims old activity events (preserving permanent 'hide' records) and expired snapshots.
  Future<void> pruneOldData({
    int keepEventDays = 90,
    int keepSnapshotDays = 90,
    int keepCacheDays = 90,
  }) async {
    final eventCutoff = DateTime.now().subtract(Duration(days: keepEventDays));
    final snapshotCutoff = DateTime.now().subtract(Duration(days: keepSnapshotDays));
    final cacheCutoff = DateTime.now().subtract(Duration(days: keepCacheDays));
    await transaction(() async {
      await (delete(activityEvents)
            ..where(
              (t) =>
                  t.eventType.equals('hide').not() &
                  t.createdAt.isSmallerThanValue(eventCutoff),
            ))
          .go();
      await (delete(feedSnapshots)
            ..where(
              (t) =>
                  t.cacheKey.equals('manifest').not() &
                  t.updatedAt.isSmallerThanValue(snapshotCutoff),
            ))
          .go();
      final oldCached = await (select(reposCache)
            ..where((t) => t.fetchedAt.isSmallerThanValue(cacheCutoff)))
          .get();
      if (oldCached.isNotEmpty) {
        final refRows = await customSelect(
          'SELECT DISTINCT LOWER(repo_id) AS rid FROM starred_repos '
          'UNION SELECT DISTINCT LOWER(repo_id) FROM collection_items '
          'UNION SELECT DISTINCT LOWER(repo_id) FROM repo_notes '
          'UNION SELECT DISTINCT LOWER(repo_id) FROM watched_releases '
          'UNION SELECT DISTINCT LOWER(repo_id) FROM readme_offline',
        ).get();
        final referenced = refRows.map((r) => r.read<String>('rid')).toSet();
        final stale = oldCached
            .map((r) => r.repoId)
            .where((id) => !referenced.contains(id.toLowerCase()))
            .toList();
        for (var i = 0; i < stale.length; i += 400) {
          final chunk = stale.sublist(i, (i + 400).clamp(0, stale.length));
          await (delete(reposCache)..where((t) => t.repoId.isIn(chunk))).go();
        }
      }
    });
  }

  Future<void> clearAllLocalData() async {
    await transaction(() async {
      await delete(reposCache).go();
      await delete(readmeOffline).go();
      await delete(collectionItems).go();
      await delete(userCollections).go();
      await delete(repoNotes).go();
      await delete(customChannels).go();
      await delete(watchedReleases).go();
      await delete(activityEvents).go();
      await delete(starredRepos).go();
      await delete(followedOwners).go();
      await delete(feedSnapshots).go();
    });
  }
}

LazyDatabase _openConnection() {
  return LazyDatabase(() async {
    final dir = await getApplicationDocumentsDirectory();
    final file = File(p.join(dir.path, 'gitwan.sqlite'));
    return NativeDatabase.createInBackground(file);
  });
}
