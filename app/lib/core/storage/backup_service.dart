import 'dart:convert';

import 'package:drift/drift.dart' show Value;

import '../../data/db/app_database.dart';
import '../../domain/models/repo_item.dart';
import '../providers/app_providers.dart';
import '../theme/app_theme.dart';
import 'preferences_service.dart';

class BackupImportSummary {
  final int collections;
  final int readLater;
  final int notes;
  final int customChannels;
  final int starredIds;
  final int repoTags;

  const BackupImportSummary({
    required this.collections,
    required this.readLater,
    required this.notes,
    required this.customChannels,
    this.starredIds = 0,
    this.repoTags = 0,
  });
}

/// Cross-platform v1 JSON backup & Markdown notes export service.
///
/// Format is 100% compatible with GitWan Web Edition (`web/src/lib/backup.ts`)
/// and strictly excludes GitHub tokens, AI API keys, and credentials.
class GitWanBackupService {
  const GitWanBackupService._();

  static String _themeToString(AppThemeKind kind) {
    switch (kind) {
      case AppThemeKind.light:
        return 'light';
      case AppThemeKind.dark:
        return 'dark';
      case AppThemeKind.sepia:
        return 'sepia';
    }
  }

  static AppThemeKind? _parseTheme(Object? raw) {
    if (raw is! String) return null;
    switch (raw.trim().toLowerCase()) {
      case 'light':
        return AppThemeKind.light;
      case 'dark':
        return AppThemeKind.dark;
      case 'sepia':
        return AppThemeKind.sepia;
      default:
        return null;
    }
  }

  static bool _isLocalOrPrivateHost(String rawHost) {
    final host = rawHost.toLowerCase().replaceAll('[', '').replaceAll(']', '');
    if (host == 'localhost' || host == '127.0.0.1' || host == '::1' || host == '10.0.2.2') {
      return true;
    }
    final parts = host.split('.');
    if (parts.length != 4) return false;
    final octets = <int>[];
    for (final p in parts) {
      final n = int.tryParse(p);
      if (n == null || n < 0 || n > 255) return false;
      octets.add(n);
    }
    if (octets[0] == 127) return true;
    if (octets[0] == 10) return true;
    if (octets[0] == 192 && octets[1] == 168) return true;
    if (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31) return true;
    return false;
  }

  static bool _isSafeHttpUrl(String raw, {bool allowLocalHttp = false}) {
    final trimmed = raw.trim();
    if (trimmed.isEmpty) return false;
    final uri = Uri.tryParse(trimmed);
    if (uri == null || uri.host.isEmpty) return false;
    if (uri.scheme == 'https') return true;
    if (uri.scheme == 'http' && allowLocalHttp) {
      return _isLocalOrPrivateHost(uri.host);
    }
    return false;
  }

  static bool _isSafeImageProxyTemplate(String raw) {
    final trimmed = raw.trim();
    if (trimmed.isEmpty) return true;
    final hasPlaceholder = trimmed.contains('{url}') || trimmed.contains('{encoded_url}');
    if (hasPlaceholder) {
      final sample = trimmed
          .replaceAll('{encoded_url}', 'https%3A%2F%2Fexample.com%2Fa.png')
          .replaceAll('{url}', 'https://example.com/a.png');
      return _isSafeHttpUrl(sample);
    }
    final prefix = trimmed.replaceAll(RegExp(r'/+$'), '');
    return _isSafeHttpUrl('$prefix/https://example.com/a.png');
  }

  static bool _isValidRepoSlug(String raw) {
    final parts = raw.trim().split('/');
    if (parts.length != 2) return false;
    final seg = RegExp(r'^[A-Za-z0-9._-]+$');
    return parts[0].isNotEmpty &&
        parts[1].isNotEmpty &&
        parts[0] != '.' &&
        parts[0] != '..' &&
        parts[1] != '.' &&
        parts[1] != '..' &&
        seg.hasMatch(parts[0]) &&
        seg.hasMatch(parts[1]);
  }

  static List<String> _dedupeStrings(Object? raw, {bool lowercaseAll = false}) {
    if (raw is! List) return const [];
    final seen = <String>{};
    final out = <String>[];
    for (final item in raw) {
      if (item is! String) continue;
      final trimmed = item.trim();
      if (trimmed.isEmpty) continue;
      final key = trimmed.toLowerCase();
      if (!seen.add(key)) continue;
      out.add(lowercaseAll ? key : trimmed);
    }
    return out;
  }

  static Future<String> exportBackupJson({
    required AppDatabase db,
    required AppSettings settings,
  }) async {
    final rawCols = await db.listCollections();
    final exportedCols = <Map<String, dynamic>>[];
    for (final col in rawCols) {
      final ids = await db.getCollectionRepoIds(col.id);
      exportedCols.add({
        'id': 'col_${col.id}',
        'name': col.name,
        'repoIds': _dedupeStrings(ids),
        'createdAt': col.createdAt.toUtc().toIso8601String(),
      });
    }

    final readLaterIds = _dedupeStrings(await db.getReadLaterRepoIds());
    final rawNotes = await db.listNotes();
    final notesMap = <String, Map<String, dynamic>>{};
    for (final n in rawNotes) {
      final key = n.repoId.trim().toLowerCase();
      if (key.isEmpty || n.content.trim().isEmpty) continue;
      notesMap[key] = {
        'content': n.content,
        'updatedAt': n.updatedAt.millisecondsSinceEpoch,
      };
    }

    final rawChannels = await db.listCustomChannels();
    final exportedChannels = rawChannels
        .map(
          (ch) => {
            'id': 'ch_${ch.id ?? ch.name.hashCode}',
            'name': ch.name,
            'query': ch.query,
            if (ch.lang.trim().isNotEmpty) 'lang': ch.lang.trim(),
            'days': ch.days,
            'minStars': ch.minStars,
            'popularityWeight': ch.popularityWeight,
            'boostWords': _dedupeStrings(ch.boostWords),
            'createdAt': DateTime.now().toUtc().toIso8601String(),
          },
        )
        .toList();

    final watched = await db.listWatchedReleases();
    final radarPinned = _dedupeStrings(
      watched.where((w) => w.isPinned).map((w) => w.repoId).toList(),
    );
    final radarMuted = _dedupeStrings(
      watched.where((w) => w.isMuted).map((w) => w.repoId).toList(),
      lowercaseAll: true,
    );
    final followedLogins = _dedupeStrings(
      (await db.getFollowedLogins()).toList(),
      lowercaseAll: true,
    );
    final hiddenRepoIds = _dedupeStrings(
      (await db.getHiddenRepoIds()).toList(),
      lowercaseAll: true,
    );
    final starredIds = _dedupeStrings(
      (await db.getStarredIds()).toList(),
      lowercaseAll: true,
    );
    final repoTags = AppSettings.normalizeRepoTagsMap(settings.repoTags);

    final safeSettings = <String, dynamic>{
      'theme': _themeToString(settings.appTheme),
      'readerTheme': _themeToString(settings.readerTheme),
      'readerFontSize': settings.readerFontSize.clamp(12.0, 24.0).toDouble(),
      'readerLineHeight': settings.readerLineHeight.clamp(1.2, 2.4).toDouble(),
      'preferChineseReadme': settings.preferChineseReadme,
      'followSyncToGithub': settings.followSyncToGithub,
      if (_isSafeHttpUrl(settings.customFeedUrl, allowLocalHttp: true))
        'customDataBaseUrl': settings.customFeedUrl.trim(),
      if (settings.imageProxyTemplate.trim().isNotEmpty &&
          _isSafeImageProxyTemplate(settings.imageProxyTemplate))
        'imageProxyTemplate': settings.imageProxyTemplate.trim(),
      'privacyDisableInterestTracking': !settings.trackingEnabled,
      'aiPresetId': settings.aiPresetId,
      if (_isSafeHttpUrl(settings.aiBaseUrl, allowLocalHttp: true))
        'aiBaseUrl': settings.aiBaseUrl.trim(),
      'aiModel': settings.aiModel.trim(),
      'aiDailyTokenBudget': settings.aiDailyTokenBudget,
    };

    final payload = <String, dynamic>{
      'version': 1,
      'exportedAt': DateTime.now().toUtc().toIso8601String(),
      'collections': exportedCols,
      'readLaterIds': readLaterIds,
      'notes': notesMap,
      'customChannels': exportedChannels,
      'subscribedStacks': _dedupeStrings(settings.subscribedStacks),
      'radarPinned': radarPinned,
      'radarMuted': radarMuted,
      'hiddenRepoIds': hiddenRepoIds,
      'blockedTopics': AppSettings.normalizeBlockedTopics(settings.blockedInterestTopics),
      'followedLogins': followedLogins,
      'starredIds': starredIds,
      'repoTags': repoTags,
      'settings': safeSettings,
    };

    return const JsonEncoder.withIndent('  ').convert(payload);
  }

  static Future<BackupImportSummary> importBackupJson({
    required String rawJson,
    required AppDatabase db,
    required SettingsNotifier settingsNotifier,
  }) async {
    final trimmed = rawJson.trim();
    if (trimmed.isEmpty) {
      throw const FormatException('备份内容为空');
    }

    final decoded = jsonDecode(trimmed);
    if (decoded is! Map<String, dynamic>) {
      throw const FormatException('备份根节点必须是 JSON 对象');
    }
    if (decoded['version'] != 1) {
      throw FormatException('不支持的备份版本：${decoded['version']}（仅支持 version: 1）');
    }

    // 1. Collections
    var importedCols = 0;
    final rawCols = decoded['collections'];
    if (rawCols != null) {
      if (rawCols is! List) {
        throw const FormatException('备份格式错误：collections 必须是数组');
      }
      final existingCols = await db.listCollections();
      final existingByName = {
        for (final c in existingCols) c.name.trim().toLowerCase(): c.id,
      };
      for (final entry in rawCols) {
        if (entry is! Map) continue;
        final name = (entry['name'] is String ? entry['name'] as String : '').trim();
        if (name.isEmpty) continue;
        final colId = existingByName[name.toLowerCase()] ?? await db.createCollection(name);
        existingByName[name.toLowerCase()] = colId;
        final repoIds = _dedupeStrings(entry['repoIds']);
        for (final rid in repoIds) {
          await db.addRepoToCollection(rid, colId);
        }
        importedCols += 1;
      }
    }

    // 2. Read Later
    final readLaterIds = _dedupeStrings(decoded['readLaterIds']);
    for (final rid in readLaterIds) {
      await db.setReadLater(rid, true);
    }

    // 3. Notes
    var importedNotes = 0;
    final rawNotes = decoded['notes'];
    if (rawNotes != null) {
      if (rawNotes is! Map) {
        throw const FormatException('备份格式错误：notes 必须是对象');
      }
      for (final entry in rawNotes.entries) {
        final key = entry.key.toString().trim();
        final val = entry.value;
        if (key.isEmpty || val is! Map || val['content'] is! String) continue;
        final content = (val['content'] as String).trim();
        if (content.isEmpty) continue;
        await db.saveNote(key, content);
        importedNotes += 1;
      }
    }

    // 4. Custom Channels
    var importedChannels = 0;
    final rawChannels = decoded['customChannels'];
    if (rawChannels != null) {
      if (rawChannels is! List) {
        throw const FormatException('备份格式错误：customChannels 必须是数组');
      }
      final existingChannels = await db.listCustomChannels();
      final existingNames = existingChannels.map((c) => c.name.trim().toLowerCase()).toSet();
      for (final item in rawChannels) {
        if (item is! Map) continue;
        final name = (item['name'] is String ? item['name'] as String : '').trim();
        final query = (item['query'] is String ? item['query'] as String : '').trim();
        if (name.isEmpty || query.isEmpty) continue;
        if (!existingNames.add(name.toLowerCase())) continue;
        final days = item['days'] is num ? (item['days'] as num).round().clamp(0, 3650) : 30;
        final minStars = item['minStars'] is num ? (item['minStars'] as num).round().clamp(0, 1000000) : 50;
        final pop = item['popularityWeight'] is num
            ? (item['popularityWeight'] as num).toDouble().clamp(0.0, 1.0)
            : 0.5;
        final lang = item['lang'] is String && (item['lang'] as String).trim().isNotEmpty
            ? (item['lang'] as String).trim()
            : '';
        await db.saveCustomChannel(
          CustomChannelRule(
            name: name,
            query: query,
            lang: lang,
            days: days,
            minStars: minStars,
            popularityWeight: pop,
            boostWords: _dedupeStrings(item['boostWords']),
          ),
        );
        importedChannels += 1;
      }
    }

    // 5. Release Radar pinned / muted & followed logins
    for (final rid in _dedupeStrings(decoded['radarPinned'])) {
      await db.upsertWatchedRelease(
        WatchedReleasesCompanion(repoId: Value(rid), isPinned: const Value(true)),
      );
    }
    for (final rid in _dedupeStrings(decoded['radarMuted'], lowercaseAll: true)) {
      await db.upsertWatchedRelease(
        WatchedReleasesCompanion(repoId: Value(rid), isMuted: const Value(true)),
      );
    }
    for (final login in _dedupeStrings(decoded['followedLogins'], lowercaseAll: true)) {
      await db.setFollowedOwner(login, true, synced: false);
    }
    var importedStarred = 0;
    for (final rid in _dedupeStrings(decoded['starredIds'], lowercaseAll: true)) {
      if (!_isValidRepoSlug(rid)) continue;
      await db.setStarred(rid, true);
      importedStarred += 1;
    }
    final importedRepoTags = AppSettings.normalizeRepoTagsMap(decoded['repoTags']);
    final existingHidden = await db.getHiddenRepoIds();
    for (final rid in _dedupeStrings(decoded['hiddenRepoIds'], lowercaseAll: true)) {
      if (!existingHidden.contains(rid)) {
        await db.logActivity(repoId: rid, eventType: 'hide');
      }
    }

    // 6. Safe Settings (never touches tokens / keys)
    final subscribedStacks = _dedupeStrings(decoded['subscribedStacks']);
    final blockedTopics = AppSettings.normalizeBlockedTopics(
      _dedupeStrings(decoded['blockedTopics']),
    );
    final rawSettings = decoded['settings'] is Map ? decoded['settings'] as Map : const {};

    await settingsNotifier.update((cur) {
      final parsedTheme = _parseTheme(rawSettings['theme']);
      final parsedReaderTheme = _parseTheme(rawSettings['readerTheme']);
      final fontSize = rawSettings['readerFontSize'] is num
          ? (rawSettings['readerFontSize'] as num).toDouble().clamp(12.0, 24.0)
          : cur.readerFontSize;
      final lineHeight = rawSettings['readerLineHeight'] is num
          ? (rawSettings['readerLineHeight'] as num).toDouble().clamp(1.2, 2.4)
          : cur.readerLineHeight;
      final preferChinese = rawSettings['preferChineseReadme'] is bool
          ? rawSettings['preferChineseReadme'] as bool
          : cur.preferChineseReadme;
      final followSync = rawSettings['followSyncToGithub'] is bool
          ? rawSettings['followSyncToGithub'] as bool
          : cur.followSyncToGithub;
      final customFeed = rawSettings['customDataBaseUrl'] is String &&
              ((rawSettings['customDataBaseUrl'] as String).trim().isEmpty ||
                  _isSafeHttpUrl(rawSettings['customDataBaseUrl'] as String, allowLocalHttp: true))
          ? (rawSettings['customDataBaseUrl'] as String).trim()
          : cur.customFeedUrl;
      final rawImgProxy = rawSettings['imageProxyTemplate'];
      final imgProxy = rawImgProxy is String &&
              _isSafeImageProxyTemplate(rawImgProxy)
          ? rawImgProxy.trim()
          : cur.imageProxyTemplate;
      final aiPresetId = rawSettings['aiPresetId'] is String &&
              (rawSettings['aiPresetId'] as String).trim().isNotEmpty
          ? (rawSettings['aiPresetId'] as String).trim()
          : cur.aiPresetId;
      final aiBase = rawSettings['aiBaseUrl'] is String &&
              _isSafeHttpUrl(rawSettings['aiBaseUrl'] as String, allowLocalHttp: true)
          ? (rawSettings['aiBaseUrl'] as String).trim()
          : cur.aiBaseUrl;
      final aiModel = rawSettings['aiModel'] is String && (rawSettings['aiModel'] as String).trim().isNotEmpty
          ? (rawSettings['aiModel'] as String).trim()
          : cur.aiModel;
      final aiBudget = rawSettings['aiDailyTokenBudget'] is num && (rawSettings['aiDailyTokenBudget'] as num) >= 0
          ? (rawSettings['aiDailyTokenBudget'] as num).round()
          : cur.aiDailyTokenBudget;
      final disableTracking = rawSettings['privacyDisableInterestTracking'] is bool
          ? rawSettings['privacyDisableInterestTracking'] as bool
          : !cur.trackingEnabled;
      final mergedRepoTags = <String, List<String>>{
        ...AppSettings.normalizeRepoTagsMap(cur.repoTags),
        ...importedRepoTags,
      };
      final mergedBlocked = AppSettings.normalizeBlockedTopics([
        ...cur.blockedInterestTopics,
        ...blockedTopics,
      ]);

      return cur.copyWith(
        appTheme: parsedTheme ?? cur.appTheme,
        readerTheme: parsedReaderTheme ?? cur.readerTheme,
        readerFontSize: fontSize,
        readerLineHeight: lineHeight,
        preferChineseReadme: preferChinese,
        followSyncToGithub: followSync,
        customFeedUrl: customFeed,
        imageProxyTemplate: imgProxy,
        trackingEnabled: !disableTracking,
        aiPresetId: aiPresetId,
        aiBaseUrl: aiBase,
        aiModel: aiModel,
        aiDailyTokenBudget: aiBudget,
        subscribedStacks: subscribedStacks.isNotEmpty ? subscribedStacks : cur.subscribedStacks,
        blockedInterestTopics: mergedBlocked,
        repoTags: mergedRepoTags,
      );
    });

    return BackupImportSummary(
      collections: importedCols,
      readLater: readLaterIds.length,
      notes: importedNotes,
      customChannels: importedChannels,
      starredIds: importedStarred,
      repoTags: importedRepoTags.length,
    );
  }

  static Future<String> exportNotesAsMarkdown({required AppDatabase db}) async {
    final notes = await db.listNotes();
    final cols = await db.listCollections();
    final colItems = <int, List<String>>{};
    final allIds = <String>{for (final n in notes) n.repoId};
    for (final c in cols) {
      final ids = await db.getCollectionRepoIds(c.id);
      colItems[c.id] = ids;
      allIds.addAll(ids);
    }

    final cachedList = await db.getCachedReposByIds(allIds.toList());
    final byId = {for (final r in cachedList) r.id.toLowerCase(): r};

    final buf = StringBuffer();
    final nowStr = DateTime.now().toIso8601String().substring(0, 10);
    buf.writeln('# GitWan 开源笔记与收藏夹');
    buf.writeln();
    buf.writeln('> 导出日期：$nowStr · 由 GitWan（极玩开源）客户端生成');
    buf.writeln();

    buf.writeln('## 私密笔记 (${notes.length})');
    buf.writeln();
    if (notes.isEmpty) {
      buf.writeln('_暂无私密笔记。_');
      buf.writeln();
    } else {
      for (final n in notes) {
        final repo = byId[n.repoId.toLowerCase()];
        final displayId = repo?.id ?? n.repoId;
        final url = repo?.htmlUrl ?? 'https://github.com/$displayId';
        final updated = n.updatedAt.toIso8601String().substring(0, 10);
        buf.writeln('### [$displayId]($url)');
        final meta = <String>['更新于 $updated'];
        if (repo?.language != null && repo!.language!.isNotEmpty) meta.add(repo.language!);
        if (repo != null && repo.stars > 0) meta.add('★ ${repo.stars}');
        if (repo != null && repo.zhTitle.isNotEmpty && repo.zhTitle != displayId) meta.add(repo.zhTitle);
        buf.writeln('- ${meta.join(' · ')}');
        buf.writeln();
        buf.writeln(n.content.trim());
        buf.writeln();
      }
    }

    buf.writeln('## 本地收藏夹 (${cols.length})');
    buf.writeln();
    if (cols.isEmpty) {
      buf.writeln('_暂无本地收藏夹。_');
      buf.writeln();
    } else {
      for (final c in cols) {
        final ids = colItems[c.id] ?? const <String>[];
        buf.writeln('### ${c.name} (${ids.length})');
        buf.writeln();
        if (ids.isEmpty) {
          buf.writeln('- _空分组_');
        } else {
          for (final rid in ids) {
            final repo = byId[rid.toLowerCase()];
            final displayId = repo?.id ?? rid;
            final url = repo?.htmlUrl ?? 'https://github.com/$displayId';
            final summary = repo != null && repo.zhTitle.isNotEmpty && repo.zhTitle != displayId
                ? ' — ${repo.zhTitle}'
                : (repo != null && repo.desc.isNotEmpty ? ' — ${repo.desc}' : '');
            buf.writeln('- [$displayId]($url)$summary');
          }
        }
        buf.writeln();
      }
    }

    return buf.toString();
  }
}
