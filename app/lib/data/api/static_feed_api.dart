import 'dart:async';
import 'dart:convert';

import '../../core/network/dio_client.dart';
import '../../domain/models/repo_item.dart';
import '../db/app_database.dart';

class StaticFeedApi {
  StaticFeedApi({
    required MultiSourceFeedClient feedClient,
    required AppDatabase db,
    Duration snapshotTtl = const Duration(hours: 6),
  })  : _feedClient = feedClient,
        _db = db,
        _snapshotTtl = snapshotTtl;

  final MultiSourceFeedClient _feedClient;
  final AppDatabase _db;
  final Duration _snapshotTtl;

  /// Updated when a fresh manifest is fetched from network so stale channels/weeks auto-refresh.
  DateTime? _freshManifestUpdatedAt;

  String? get activeSource => _feedClient.lastHealthySource;

  bool _isSnapshotFresh(FeedSnapshot entry, {Duration? ttlOverride}) {
    final ttl = ttlOverride ?? _snapshotTtl;
    final age = DateTime.now().difference(entry.updatedAt);
    if (age >= ttl) return false;
    final manifestAt = _freshManifestUpdatedAt;
    if (manifestAt != null && manifestAt.isAfter(entry.updatedAt.toUtc())) {
      return false;
    }
    return true;
  }

  Future<T?> _tryDecodeSnapshot<T>(
    String cacheKey,
    String raw,
    T Function(Map<String, dynamic> map) parser,
  ) async {
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map<String, dynamic>) {
        await _db.deleteFeedSnapshot(cacheKey);
        return null;
      }
      return parser(decoded);
    } catch (_) {
      await _db.deleteFeedSnapshot(cacheKey);
      return null;
    }
  }

  void _recordFreshManifestTimestamp(FeedManifest manifest) {
    final parsed = DateTime.tryParse(manifest.updatedAt);
    if (parsed != null) {
      _freshManifestUpdatedAt = parsed.toUtc();
    }
  }

  Future<FeedManifest> fetchManifest({bool forceRefresh = false}) async {
    const cacheKey = 'manifest';
    FeedManifest? cachedManifest;
    if (!forceRefresh) {
      final entry = await _db.getFeedSnapshotEntry(cacheKey);
      if (entry != null) {
        cachedManifest = await _tryDecodeSnapshot(cacheKey, entry.payloadJson, FeedManifest.fromJson);
        if (cachedManifest != null) {
          unawaited(_refreshSnapshotInBackground(cacheKey, 'manifest.json'));
          return cachedManifest;
        }
      }
    }

    try {
      final res = await _feedClient.fetchJson('manifest.json');
      final decoded = jsonDecode(res.rawText) as Map<String, dynamic>;
      final manifest = FeedManifest.fromJson(decoded);
      await _db.saveFeedSnapshot(cacheKey, res.rawText);
      _recordFreshManifestTimestamp(manifest);
      return manifest;
    } catch (_) {
      if (cachedManifest != null) return cachedManifest;
      final cached = await _db.getFeedSnapshot(cacheKey);
      if (cached != null) {
        final fallback = await _tryDecodeSnapshot(cacheKey, cached, FeedManifest.fromJson);
        if (fallback != null) return fallback;
      }
      rethrow;
    }
  }

  Future<DailyBriefing> fetchDaily(String date, {bool forceRefresh = false}) async {
    final cacheKey = 'daily:$date';
    DailyBriefing? cachedBriefing;
    if (!forceRefresh) {
      final entry = await _db.getFeedSnapshotEntry(cacheKey);
      if (entry != null) {
        cachedBriefing = await _tryDecodeSnapshot(cacheKey, entry.payloadJson, DailyBriefing.fromJson);
        if (cachedBriefing != null) {
          return cachedBriefing;
        }
      }
    }

    try {
      final res = await _feedClient.fetchJson('daily/$date.json');
      final briefing = DailyBriefing.fromJson(jsonDecode(res.rawText) as Map<String, dynamic>);
      await _db.saveFeedSnapshot(cacheKey, res.rawText);
      await _db.upsertRepos(briefing.items);
      return briefing;
    } catch (_) {
      if (cachedBriefing != null) return cachedBriefing;
      final cached = await _db.getFeedSnapshot(cacheKey);
      if (cached != null) {
        final fallback = await _tryDecodeSnapshot(cacheKey, cached, DailyBriefing.fromJson);
        if (fallback != null) return fallback;
      }
      rethrow;
    }
  }

  List<RepoItem> _parseItemsList(Map<String, dynamic> map) {
    final raw = map['items'];
    if (raw is! List) return const [];
    return raw.whereType<Map<String, dynamic>>().map(RepoItem.fromJson).toList();
  }

  Future<List<RepoItem>> fetchChannel(String stackId, {bool forceRefresh = false}) async {
    final cacheKey = 'channel:$stackId';
    List<RepoItem>? cachedItems;
    if (!forceRefresh) {
      final entry = await _db.getFeedSnapshotEntry(cacheKey);
      if (entry != null) {
        cachedItems = await _tryDecodeSnapshot(cacheKey, entry.payloadJson, _parseItemsList);
        if (cachedItems != null && _isSnapshotFresh(entry)) {
          return cachedItems;
        }
      }
    }

    try {
      final res = await _feedClient.fetchJson('channels/$stackId.json');
      final map = jsonDecode(res.rawText) as Map<String, dynamic>;
      final items = _parseItemsList(map);
      await _db.saveFeedSnapshot(cacheKey, res.rawText);
      await _db.upsertRepos(items);
      return items;
    } catch (_) {
      if (cachedItems != null) return cachedItems;
      final cached = await _db.getFeedSnapshot(cacheKey);
      if (cached != null) {
        final fallback = await _tryDecodeSnapshot(cacheKey, cached, _parseItemsList);
        if (fallback != null) return fallback;
      }
      rethrow;
    }
  }

  Future<List<RepoItem>> fetchFeedWeek(
    String weekKey, {
    bool forceRefresh = false,
    bool isLatestWeek = false,
  }) async {
    final cacheKey = 'week:$weekKey';
    List<RepoItem>? cachedItems;
    if (!forceRefresh) {
      final entry = await _db.getFeedSnapshotEntry(cacheKey);
      if (entry != null) {
        cachedItems = await _tryDecodeSnapshot(cacheKey, entry.payloadJson, _parseItemsList);
        final ttl = isLatestWeek ? _snapshotTtl : const Duration(days: 7);
        if (cachedItems != null && _isSnapshotFresh(entry, ttlOverride: ttl)) {
          return cachedItems;
        }
      }
    }

    try {
      final res = await _feedClient.fetchJson('feed/weeks/$weekKey.json');
      final map = jsonDecode(res.rawText) as Map<String, dynamic>;
      final items = _parseItemsList(map);
      await _db.saveFeedSnapshot(cacheKey, res.rawText);
      await _db.upsertRepos(items);
      return items;
    } catch (_) {
      if (cachedItems != null) return cachedItems;
      final cached = await _db.getFeedSnapshot(cacheKey);
      if (cached != null) {
        final fallback = await _tryDecodeSnapshot(cacheKey, cached, _parseItemsList);
        if (fallback != null) return fallback;
      }
      rethrow;
    }
  }

  /// Loads up to [maxWeeks] rolling curated weekly shards (60-day rolling pool).
  Future<List<RepoItem>> fetchRollingCuratedPool({
    FeedManifest? manifest,
    int maxWeeks = 8,
    bool forceRefresh = false,
  }) async {
    final m = manifest ?? await fetchManifest(forceRefresh: forceRefresh);
    final seen = <String>{};
    final pool = <RepoItem>[];
    final targetWeeks = m.feedWeeks.take(maxWeeks).toList();

    for (var i = 0; i < targetWeeks.length; i++) {
      try {
        final items = await fetchFeedWeek(
          targetWeeks[i],
          forceRefresh: forceRefresh && i == 0,
          isLatestWeek: i == 0,
        );
        for (final item in items) {
          if (seen.add(item.id.toLowerCase())) {
            pool.add(item);
          }
        }
      } catch (_) {
        // Ignore single shard failure if others succeed
      }
    }
    return pool;
  }

  Future<Map<String, int?>> pingAllSources() => _feedClient.pingAllSources();

  Future<void> _refreshSnapshotInBackground(String cacheKey, String path) async {
    try {
      final res = await _feedClient.fetchJson(path);
      final decoded = jsonDecode(res.rawText);
      if (cacheKey == 'manifest') {
        if (decoded is! Map<String, dynamic> ||
            (decoded['latestDaily']?.toString().isEmpty ?? true)) {
          return;
        }
        _recordFreshManifestTimestamp(FeedManifest.fromJson(decoded));
      }
      await _db.saveFeedSnapshot(cacheKey, res.rawText);
    } catch (_) {
      // Background refresh errors are intentionally swallowed
    }
  }
}
