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
    final today = DateTime.now().toIso8601String().substring(0, 10);
    if (!forceRefresh) {
      final entry = await _db.getFeedSnapshotEntry(cacheKey);
      if (entry != null) {
        cachedBriefing = await _tryDecodeSnapshot(cacheKey, entry.payloadJson, DailyBriefing.fromJson);
        final isFresh = date != today || _isSnapshotFresh(entry);
        if (cachedBriefing != null && isFresh) {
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
    final raw = map['items'] ?? map['repos'] ?? map['pool'];
    if (raw is! List) return const [];
    return raw.whereType<Map<String, dynamic>>().map(RepoItem.fromJson).toList();
  }

  List<RepoItem> _parseItemsPayload(dynamic decoded) {
    if (decoded is Map<String, dynamic>) return _parseItemsList(decoded);
    if (decoded is List) {
      return decoded.whereType<Map<String, dynamic>>().map(RepoItem.fromJson).toList();
    }
    return const [];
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

  /// Loads up to [maxWeeks] rolling curated weekly shards (60-day rolling pool) in bounded parallel batches.
  /// Tries the single-request `feed/pool.json` fast-path first and falls back to weekly shards.
  Future<List<RepoItem>> fetchRollingCuratedPool({
    FeedManifest? manifest,
    int maxWeeks = 8,
    bool forceRefresh = false,
  }) async {
    final m = manifest ?? await fetchManifest(forceRefresh: forceRefresh);
    final poolPath = (m.poolPath != null && m.poolPath!.trim().isNotEmpty)
        ? m.poolPath!.trim()
        : 'feed/pool.json';
    final poolCacheKey = 'pool:$poolPath';
    List<RepoItem>? cachedPool;
    if (!forceRefresh) {
      final entry = await _db.getFeedSnapshotEntry(poolCacheKey);
      if (entry != null) {
        cachedPool = await _tryDecodeSnapshot(poolCacheKey, entry.payloadJson, _parseItemsList);
        if (cachedPool != null && cachedPool.isNotEmpty && _isSnapshotFresh(entry)) {
          return cachedPool;
        }
      }
    }

    try {
      final res = await _feedClient.fetchJson(poolPath);
      final decoded = jsonDecode(res.rawText);
      final items = _parseItemsPayload(decoded);
      if (items.isNotEmpty) {
        await _db.saveFeedSnapshot(poolCacheKey, res.rawText);
        await _db.upsertRepos(items);
        return items;
      }
    } catch (_) {
      if (cachedPool != null && cachedPool.isNotEmpty) return cachedPool;
    }

    // Fallback: fetch rolling weekly shards (older data branches without pool.json)
    final seen = <String>{};
    final pool = <RepoItem>[];
    final targetWeeks = m.feedWeeks.take(maxWeeks).toList();

    const batchSize = 3;
    for (var start = 0; start < targetWeeks.length; start += batchSize) {
      final end = (start + batchSize).clamp(0, targetWeeks.length);
      final futures = <Future<List<RepoItem>>>[];
      for (var i = start; i < end; i++) {
        futures.add(
          fetchFeedWeek(
            targetWeeks[i],
            forceRefresh: forceRefresh && i == 0,
            isLatestWeek: i == 0,
          ).catchError((_) => const <RepoItem>[]),
        );
      }
      final batches = await Future.wait(futures);
      for (final items in batches) {
        for (final item in items) {
          if (seen.add(item.id.toLowerCase())) {
            pool.add(item);
          }
        }
      }
    }
    if (pool.isEmpty && cachedPool != null && cachedPool.isNotEmpty) return cachedPool;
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
