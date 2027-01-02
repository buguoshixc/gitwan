import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';
import '../config/app_config.dart';
import '../theme/app_theme.dart';

class AppSettings {
  final AppThemeKind appTheme;
  final AppThemeKind readerTheme;
  final double readerFontSize;
  final double readerLineHeight;
  final bool preferChineseReadme;
  final String customFeedUrl;
  final String imageProxyTemplate;
  final String customProxyAddress;
  final bool followSyncToGithub;
  final bool trackingEnabled;
  final bool onboardingSeen;
  final List<String> subscribedStacks;
  final List<String> blockedInterestTopics;
  final String aiPresetId;
  final String aiBaseUrl;
  final String aiModel;
  final int aiDailyTokenBudget;
  final int aiUsedTokensToday;
  final String aiTokenUsageDate;
  final Map<String, List<String>> repoTags;

  const AppSettings({
    this.appTheme = AppThemeKind.light,
    this.readerTheme = AppThemeKind.sepia,
    this.readerFontSize = 15.5,
    this.readerLineHeight = 1.68,
    this.preferChineseReadme = true,
    this.customFeedUrl = '',
    this.imageProxyTemplate = '',
    this.customProxyAddress = '',
    this.followSyncToGithub = true,
    this.trackingEnabled = true,
    this.onboardingSeen = false,
    this.subscribedStacks = const ['ai', 'productivity', 'cross-platform', 'web'],
    this.blockedInterestTopics = const [],
    this.aiPresetId = 'deepseek',
    this.aiBaseUrl = 'https://api.deepseek.com/v1',
    this.aiModel = 'deepseek-chat',
    this.aiDailyTokenBudget = 80000,
    this.aiUsedTokensToday = 0,
    this.aiTokenUsageDate = '',
    this.repoTags = const {},
  });

  AppSettings copyWith({
    AppThemeKind? appTheme,
    AppThemeKind? readerTheme,
    double? readerFontSize,
    double? readerLineHeight,
    bool? preferChineseReadme,
    String? customFeedUrl,
    String? imageProxyTemplate,
    String? customProxyAddress,
    bool? followSyncToGithub,
    bool? trackingEnabled,
    bool? onboardingSeen,
    List<String>? subscribedStacks,
    List<String>? blockedInterestTopics,
    String? aiPresetId,
    String? aiBaseUrl,
    String? aiModel,
    int? aiDailyTokenBudget,
    int? aiUsedTokensToday,
    String? aiTokenUsageDate,
    Map<String, List<String>>? repoTags,
  }) {
    return AppSettings(
      appTheme: appTheme ?? this.appTheme,
      readerTheme: readerTheme ?? this.readerTheme,
      readerFontSize: readerFontSize ?? this.readerFontSize,
      readerLineHeight: readerLineHeight ?? this.readerLineHeight,
      preferChineseReadme: preferChineseReadme ?? this.preferChineseReadme,
      customFeedUrl: customFeedUrl ?? this.customFeedUrl,
      imageProxyTemplate: imageProxyTemplate ?? this.imageProxyTemplate,
      customProxyAddress: customProxyAddress ?? this.customProxyAddress,
      followSyncToGithub: followSyncToGithub ?? this.followSyncToGithub,
      trackingEnabled: trackingEnabled ?? this.trackingEnabled,
      onboardingSeen: onboardingSeen ?? this.onboardingSeen,
      subscribedStacks: subscribedStacks ?? this.subscribedStacks,
      blockedInterestTopics: blockedInterestTopics ?? this.blockedInterestTopics,
      aiPresetId: aiPresetId ?? this.aiPresetId,
      aiBaseUrl: aiBaseUrl ?? this.aiBaseUrl,
      aiModel: aiModel ?? this.aiModel,
      aiDailyTokenBudget: aiDailyTokenBudget ?? this.aiDailyTokenBudget,
      aiUsedTokensToday: aiUsedTokensToday ?? this.aiUsedTokensToday,
      aiTokenUsageDate: aiTokenUsageDate ?? this.aiTokenUsageDate,
      repoTags: repoTags ?? this.repoTags,
    );
  }

  static String todayDateKey([DateTime? now]) =>
      (now ?? DateTime.now()).toIso8601String().substring(0, 10);

  /// Returns today's valid AI token usage, automatically resetting to 0 across midnight
  /// even if the app process stays alive without restarting.
  int get effectiveUsedTokensToday =>
      aiTokenUsageDate == todayDateKey() ? (aiUsedTokensToday < 0 ? 0 : aiUsedTokensToday) : 0;

  /// Normalized valid custom feed URL (http/https with non-empty host), or empty string.
  String get normalizedCustomFeedUrl {
    final custom = customFeedUrl.trim().replaceAll(RegExp(r'/+$'), '');
    if (custom.isEmpty) return '';
    final uri = Uri.tryParse(custom);
    if (uri == null || !uri.hasScheme || (uri.scheme != 'http' && uri.scheme != 'https') || uri.host.isEmpty) {
      return '';
    }
    return custom;
  }

  List<String> get orderedFeedSources {
    final sources = <String>[];
    final custom = normalizedCustomFeedUrl;
    if (custom.isNotEmpty) {
      sources.add(custom);
    }
    sources.add(AppConfig.defaultPagesFeedUrl);
    sources.add(AppConfig.defaultJsDelivrFeedUrl);
    sources.add(AppConfig.defaultRawFeedUrl);
    return sources.toSet().toList();
  }

  static const int maxRepoTags = 8;
  static const int maxRepoTagLength = 24;

  /// Strips Web backup prefixes (`topic:`, `lang:`, `cat:`) and normalizes casing.
  static String normalizeBlockedTopic(String raw) {
    return raw
        .trim()
        .replaceFirst(RegExp(r'^(?:topic|lang|cat):\s*', caseSensitive: false), '')
        .trim()
        .toLowerCase();
  }

  static List<String> normalizeBlockedTopics(Iterable<String> raw) {
    final seen = <String>{};
    final out = <String>[];
    for (final item in raw) {
      final normalized = normalizeBlockedTopic(item);
      if (normalized.isEmpty) continue;
      if (seen.add(normalized)) out.add(normalized);
    }
    return out;
  }

  /// Normalizes custom repo tags: strips leading `#`, trims, caps 24 chars, max 8 tags.
  static List<String> normalizeRepoTags(Iterable<dynamic> raw) {
    final seen = <String>{};
    final out = <String>[];
    for (final item in raw) {
      if (item is! String) continue;
      var tag = item.trim().replaceFirst(RegExp(r'^#+'), '').trim();
      if (tag.isEmpty) continue;
      if (tag.length > maxRepoTagLength) {
        tag = tag.substring(0, maxRepoTagLength).trim();
      }
      if (tag.isEmpty) continue;
      final key = tag.toLowerCase();
      if (!seen.add(key)) continue;
      out.add(tag);
      if (out.length >= maxRepoTags) break;
    }
    return out;
  }

  static Map<String, List<String>> normalizeRepoTagsMap(dynamic raw) {
    if (raw is! Map) return const {};
    final out = <String, List<String>>{};
    raw.forEach((key, value) {
      final repoKey = key.toString().trim().toLowerCase();
      if (repoKey.isEmpty || value is! List) return;
      final tags = normalizeRepoTags(value);
      if (tags.isNotEmpty) out[repoKey] = tags;
    });
    return out;
  }

  static Map<String, List<String>> parseRepoTagsJson(String? raw) {
    if (raw == null || raw.trim().isEmpty) return const {};
    try {
      return normalizeRepoTagsMap(jsonDecode(raw));
    } catch (_) {
      return const {};
    }
  }

  static String encodeRepoTags(Map<String, List<String>> tags) =>
      jsonEncode(normalizeRepoTagsMap(tags));
}

class PreferencesService {
  PreferencesService(this._prefs);
  final SharedPreferences _prefs;

  static const String repoTagsPrefKey = 'repo_tags_v1';

  Map<String, List<String>> loadRepoTags() {
    return AppSettings.parseRepoTagsJson(_prefs.getString(repoTagsPrefKey));
  }

  Future<void> saveRepoTags(Map<String, List<String>> tags) async {
    final encoded = AppSettings.encodeRepoTags(tags);
    if (encoded == '{}') {
      await _prefs.remove(repoTagsPrefKey);
    } else {
      await _prefs.setString(repoTagsPrefKey, encoded);
    }
  }

  AppSettings load() {
    final today = AppSettings.todayDateKey();
    final savedDate = _prefs.getString('ai_token_usage_date') ?? '';
    final rawUsed = _prefs.getInt('ai_used_tokens_today') ?? 0;
    final usedToday = savedDate == today ? (rawUsed < 0 ? 0 : rawUsed) : 0;
    final rawFont = _prefs.getDouble('reader_font_size') ?? 15.5;
    final rawLine = _prefs.getDouble('reader_line_height') ?? 1.68;
    final rawBudget = _prefs.getInt('ai_daily_token_budget') ?? 80000;

    return AppSettings(
      appTheme: AppThemeKind.fromKey(_prefs.getString('app_theme')),
      readerTheme: AppThemeKind.fromKey(_prefs.getString('reader_theme') ?? 'sepia'),
      readerFontSize: rawFont.isFinite ? rawFont.clamp(12.0, 24.0).toDouble() : 15.5,
      readerLineHeight: rawLine.isFinite ? rawLine.clamp(1.2, 2.4).toDouble() : 1.68,
      preferChineseReadme: _prefs.getBool('prefer_zh_readme') ?? true,
      customFeedUrl: _prefs.getString('custom_feed_url') ?? '',
      imageProxyTemplate: _prefs.getString('image_proxy_template') ?? '',
      customProxyAddress: _prefs.getString('custom_proxy_address') ?? '',
      followSyncToGithub: _prefs.getBool('follow_sync_github') ?? true,
      trackingEnabled: _prefs.getBool('tracking_enabled') ?? true,
      onboardingSeen: _prefs.getBool('onboarding_seen') ?? false,
      subscribedStacks: _prefs.getStringList('subscribed_stacks') ??
          const ['ai', 'productivity', 'cross-platform', 'web'],
      blockedInterestTopics: AppSettings.normalizeBlockedTopics(
        _prefs.getStringList('blocked_interest_topics') ?? const [],
      ),
      aiPresetId: _prefs.getString('ai_preset_id') ?? 'deepseek',
      aiBaseUrl: _prefs.getString('ai_base_url') ?? 'https://api.deepseek.com/v1',
      aiModel: _prefs.getString('ai_model') ?? 'deepseek-chat',
      aiDailyTokenBudget: rawBudget < 0 ? 80000 : rawBudget,
      aiUsedTokensToday: usedToday,
      aiTokenUsageDate: today,
      repoTags: loadRepoTags(),
    );
  }

  Future<void> save(AppSettings s, {AppSettings? previous}) async {
    bool changed<T>(T next, T? prev) => previous == null || next != prev;
    bool listChanged(List<String> next, List<String>? prev) {
      if (previous == null || prev == null || next.length != prev.length) return true;
      for (var i = 0; i < next.length; i++) {
        if (next[i] != prev[i]) return true;
      }
      return false;
    }

    if (changed(s.appTheme, previous?.appTheme)) {
      await _prefs.setString('app_theme', s.appTheme.key);
    }
    if (changed(s.readerTheme, previous?.readerTheme)) {
      await _prefs.setString('reader_theme', s.readerTheme.key);
    }
    if (changed(s.readerFontSize, previous?.readerFontSize)) {
      await _prefs.setDouble('reader_font_size', s.readerFontSize);
    }
    if (changed(s.readerLineHeight, previous?.readerLineHeight)) {
      await _prefs.setDouble('reader_line_height', s.readerLineHeight);
    }
    if (changed(s.preferChineseReadme, previous?.preferChineseReadme)) {
      await _prefs.setBool('prefer_zh_readme', s.preferChineseReadme);
    }
    if (changed(s.customFeedUrl, previous?.customFeedUrl)) {
      await _prefs.setString('custom_feed_url', s.customFeedUrl);
    }
    if (changed(s.imageProxyTemplate, previous?.imageProxyTemplate)) {
      await _prefs.setString('image_proxy_template', s.imageProxyTemplate);
    }
    if (changed(s.customProxyAddress, previous?.customProxyAddress)) {
      await _prefs.setString('custom_proxy_address', s.customProxyAddress);
    }
    if (changed(s.followSyncToGithub, previous?.followSyncToGithub)) {
      await _prefs.setBool('follow_sync_github', s.followSyncToGithub);
    }
    if (changed(s.trackingEnabled, previous?.trackingEnabled)) {
      await _prefs.setBool('tracking_enabled', s.trackingEnabled);
    }
    if (changed(s.onboardingSeen, previous?.onboardingSeen)) {
      await _prefs.setBool('onboarding_seen', s.onboardingSeen);
    }
    if (listChanged(s.subscribedStacks, previous?.subscribedStacks)) {
      await _prefs.setStringList('subscribed_stacks', s.subscribedStacks);
    }
    if (listChanged(s.blockedInterestTopics, previous?.blockedInterestTopics)) {
      await _prefs.setStringList('blocked_interest_topics', s.blockedInterestTopics);
    }
    if (changed(s.aiPresetId, previous?.aiPresetId)) {
      await _prefs.setString('ai_preset_id', s.aiPresetId);
    }
    if (changed(s.aiBaseUrl, previous?.aiBaseUrl)) {
      await _prefs.setString('ai_base_url', s.aiBaseUrl);
    }
    if (changed(s.aiModel, previous?.aiModel)) {
      await _prefs.setString('ai_model', s.aiModel);
    }
    if (changed(s.aiDailyTokenBudget, previous?.aiDailyTokenBudget)) {
      await _prefs.setInt('ai_daily_token_budget', s.aiDailyTokenBudget);
    }
    if (changed(s.aiUsedTokensToday, previous?.aiUsedTokensToday)) {
      await _prefs.setInt('ai_used_tokens_today', s.aiUsedTokensToday);
    }
    // Always persist ai_token_usage_date when usage changes or persisted date lags today,
    // preventing cold-start daily budget reset to 0.
    if (changed(s.aiTokenUsageDate, previous?.aiTokenUsageDate) ||
        changed(s.aiUsedTokensToday, previous?.aiUsedTokensToday) ||
        _prefs.getString('ai_token_usage_date') != s.aiTokenUsageDate) {
      await _prefs.setString('ai_token_usage_date', s.aiTokenUsageDate);
    }
    if (previous == null || !_repoTagMapsEqual(s.repoTags, previous.repoTags)) {
      await saveRepoTags(s.repoTags);
    }
  }

  static bool _repoTagMapsEqual(Map<String, List<String>> a, Map<String, List<String>> b) {
    if (a.length != b.length) return false;
    for (final entry in a.entries) {
      final other = b[entry.key];
      if (other == null || other.length != entry.value.length) return false;
      for (var i = 0; i < other.length; i++) {
        if (other[i] != entry.value[i]) return false;
      }
    }
    return true;
  }

  Future<void> clearAll() => _prefs.clear();
}
