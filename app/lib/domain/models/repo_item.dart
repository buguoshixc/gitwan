import 'dart:convert';
import 'dart:math' as math;

class RepoItem {
  final String id; // owner/repo
  final String name;
  final String owner;
  final String avatarUrl;
  final String defaultBranch;
  final int stars;
  final int starsDelta24h;
  final int forks;
  final String? language;
  final String? license;
  final List<String> topics;
  final String category;
  final String zhTitle;
  final String painPoint;
  final List<String> highlights;
  final String desc;
  final List<String> images;
  final String coverType; // readme | social | poster
  final double aspectHint;
  final String htmlUrl;
  final String? homepage;
  final int openIssues;
  final String? ownerType;
  final String? createdAt;
  final String? updatedAt;
  final String? pushedAt;
  final String? trendingSource;
  final bool reFeatured;
  final bool aiEnriched;
  final bool isRealtimeSearch;
  final String? aiRecommendReason;

  const RepoItem({
    required this.id,
    required this.name,
    required this.owner,
    required this.avatarUrl,
    this.defaultBranch = 'main',
    this.stars = 0,
    this.starsDelta24h = 0,
    this.forks = 0,
    this.language,
    this.license,
    this.topics = const [],
    this.category = 'ai',
    required this.zhTitle,
    this.painPoint = '',
    this.highlights = const [],
    this.desc = '',
    this.images = const [],
    this.coverType = 'poster',
    this.aspectHint = 1.0,
    required this.htmlUrl,
    this.homepage,
    this.openIssues = 0,
    this.ownerType,
    this.createdAt,
    this.updatedAt,
    this.pushedAt,
    this.trendingSource,
    this.reFeatured = false,
    this.aiEnriched = false,
    this.isRealtimeSearch = false,
    this.aiRecommendReason,
  });

  bool get hasCoverImage => images.isNotEmpty && coverType != 'poster';

  double get clampedAspectRatio {
    if (!aspectHint.isFinite || aspectHint <= 0) return 1.0;
    return aspectHint.clamp(0.78, 1.25).toDouble();
  }

  String get displayTitle {
    if (isRealtimeSearch && !aiEnriched) {
      return id;
    }
    return zhTitle.isNotEmpty ? zhTitle : id;
  }

  String get primaryTopic {
    if (topics.isNotEmpty) return topics.first.toLowerCase();
    if (language != null && language!.isNotEmpty) return language!.toLowerCase();
    return category.toLowerCase();
  }

  RepoItem copyWith({
    String? zhTitle,
    String? painPoint,
    List<String>? highlights,
    List<String>? images,
    String? coverType,
    bool? aiEnriched,
    bool? isRealtimeSearch,
    String? aiRecommendReason,
    int? stars,
    String? homepage,
    int? openIssues,
    String? ownerType,
  }) {
    return RepoItem(
      id: id,
      name: name,
      owner: owner,
      avatarUrl: avatarUrl,
      defaultBranch: defaultBranch,
      stars: stars ?? this.stars,
      starsDelta24h: starsDelta24h,
      forks: forks,
      language: language,
      license: license,
      topics: topics,
      category: category,
      zhTitle: zhTitle ?? this.zhTitle,
      painPoint: painPoint ?? this.painPoint,
      highlights: highlights ?? this.highlights,
      desc: desc,
      images: images ?? this.images,
      coverType: coverType ?? this.coverType,
      aspectHint: aspectHint,
      htmlUrl: htmlUrl,
      homepage: homepage ?? this.homepage,
      openIssues: openIssues ?? this.openIssues,
      ownerType: ownerType ?? this.ownerType,
      createdAt: createdAt,
      updatedAt: updatedAt,
      pushedAt: pushedAt,
      trendingSource: trendingSource,
      reFeatured: reFeatured,
      aiEnriched: aiEnriched ?? this.aiEnriched,
      isRealtimeSearch: isRealtimeSearch ?? this.isRealtimeSearch,
      aiRecommendReason: aiRecommendReason ?? this.aiRecommendReason,
    );
  }

  factory RepoItem.fromJson(Map<String, dynamic> json) {
    final owner = (json['owner'] ?? '').toString();
    final name = (json['name'] ?? '').toString();
    final id = (json['id'] ?? '$owner/$name').toString();
    final rawImages = (json['images'] is List ? json['images'] as List<dynamic> : const <dynamic>[])
        .map((e) => e.toString())
        .where((e) => e.isNotEmpty && !e.contains('opengraph.githubassets.com'))
        .toList();
    final rawCoverType = (json['coverType'] ?? (rawImages.isNotEmpty ? 'readme' : 'poster')).toString();
    final coverType = rawImages.isEmpty ? 'poster' : rawCoverType;
    final rawAspect = (json['aspectHint'] as num?)?.toDouble();
    final aspectHint = (rawAspect != null && rawAspect.isFinite && rawAspect > 0) ? rawAspect : 1.0;

    return RepoItem(
      id: id,
      name: name.isNotEmpty ? name : (id.contains('/') ? id.split('/').last : id),
      owner: owner.isNotEmpty ? owner : (id.contains('/') ? id.split('/').first : ''),
      avatarUrl: (json['avatarUrl'] ?? '').toString(),
      defaultBranch: (json['defaultBranch'] ?? 'main').toString(),
      stars: (json['stars'] as num?)?.toInt() ?? 0,
      starsDelta24h: (json['starsDelta24h'] as num?)?.toInt() ?? 0,
      forks: (json['forks'] as num?)?.toInt() ?? 0,
      language: json['language']?.toString(),
      license: json['license']?.toString(),
      topics: (json['topics'] is List ? json['topics'] as List<dynamic> : const <dynamic>[])
          .map((e) => e.toString())
          .toList(),
      category: (json['category'] ?? 'ai').toString(),
      zhTitle: (json['zhTitle'] ?? json['desc'] ?? id).toString(),
      painPoint: (json['painPoint'] ?? json['desc'] ?? '').toString(),
      highlights: (json['highlights'] is List ? json['highlights'] as List<dynamic> : const <dynamic>[])
          .map((e) => e.toString())
          .toList(),
      desc: (json['desc'] ?? '').toString(),
      images: rawImages,
      coverType: coverType,
      aspectHint: aspectHint,
      htmlUrl: (json['htmlUrl'] ?? 'https://github.com/$id').toString(),
      homepage: json['homepage']?.toString(),
      openIssues: (json['openIssues'] as num?)?.toInt() ?? 0,
      ownerType: json['ownerType']?.toString(),
      createdAt: json['createdAt']?.toString(),
      updatedAt: json['updatedAt']?.toString(),
      pushedAt: json['pushedAt']?.toString(),
      trendingSource: json['trendingSource']?.toString(),
      reFeatured: json['reFeatured'] == true,
      aiEnriched: json['aiEnriched'] == true,
      isRealtimeSearch: json['isRealtimeSearch'] == true,
      aiRecommendReason: json['aiRecommendReason']?.toString(),
    );
  }

  factory RepoItem.fromGitHubApi(Map<String, dynamic> json) {
    final ownerMap = json['owner'] as Map<String, dynamic>? ?? const {};
    final owner = (ownerMap['login'] ?? '').toString();
    final name = (json['name'] ?? '').toString();
    final fullName = (json['full_name'] ?? '$owner/$name').toString();
    final desc = (json['description'] ?? '').toString();
    final licenseMap = json['license'] as Map<String, dynamic>?;
    final spdx = licenseMap?['spdx_id']?.toString();
    final license = (spdx != null && spdx != 'NOASSERTION') ? spdx : licenseMap?['name']?.toString();

    return RepoItem(
      id: fullName,
      name: name,
      owner: owner,
      avatarUrl: (ownerMap['avatar_url'] ?? '').toString(),
      defaultBranch: (json['default_branch'] ?? 'main').toString(),
      stars: (json['stargazers_count'] as num?)?.toInt() ?? 0,
      starsDelta24h: 0,
      forks: (json['forks_count'] as num?)?.toInt() ?? 0,
      language: json['language']?.toString(),
      license: license,
      topics: (json['topics'] as List<dynamic>? ?? const []).map((e) => e.toString()).toList(),
      category: 'search',
      zhTitle: desc.isNotEmpty ? desc : fullName,
      painPoint: desc,
      highlights: const [],
      desc: desc,
      images: const [],
      coverType: 'poster',
      aspectHint: 0.95,
      htmlUrl: (json['html_url'] ?? 'https://github.com/$fullName').toString(),
      homepage: json['homepage']?.toString(),
      openIssues: (json['open_issues_count'] as num?)?.toInt() ?? 0,
      ownerType: ownerMap['type']?.toString(),
      createdAt: json['created_at']?.toString(),
      updatedAt: json['updated_at']?.toString(),
      pushedAt: json['pushed_at']?.toString(),
      isRealtimeSearch: true,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'name': name,
        'owner': owner,
        'avatarUrl': avatarUrl,
        'defaultBranch': defaultBranch,
        'stars': stars,
        'starsDelta24h': starsDelta24h,
        'forks': forks,
        'language': language,
        'license': license,
        'topics': topics,
        'category': category,
        'zhTitle': zhTitle,
        'painPoint': painPoint,
        'highlights': highlights,
        'desc': desc,
        'images': images,
        'coverType': coverType,
        'aspectHint': aspectHint,
        'htmlUrl': htmlUrl,
        'homepage': homepage,
        'openIssues': openIssues,
        'ownerType': ownerType,
        'createdAt': createdAt,
        'updatedAt': updatedAt,
        'pushedAt': pushedAt,
        'trendingSource': trendingSource,
        'reFeatured': reFeatured,
        'aiEnriched': aiEnriched,
        'isRealtimeSearch': isRealtimeSearch,
        'aiRecommendReason': aiRecommendReason,
      };

  String toJsonString() => jsonEncode(toJson());
}

class FeedManifest {
  final int schemaVersion;
  final String updatedAt;
  final String latestDaily;
  final List<String> availableDailies;
  final List<String> feedWeeks;
  final List<StackSummary> stacks;
  final String? poolPath;

  const FeedManifest({
    required this.schemaVersion,
    required this.updatedAt,
    required this.latestDaily,
    required this.availableDailies,
    required this.feedWeeks,
    required this.stacks,
    this.poolPath,
  });

  factory FeedManifest.fromJson(Map<String, dynamic> json) {
    return FeedManifest(
      schemaVersion: (json['schemaVersion'] as num?)?.toInt() ?? 1,
      updatedAt: (json['updatedAt'] ?? '').toString(),
      latestDaily: (json['latestDaily'] ?? '').toString(),
      availableDailies: (json['availableDailies'] as List<dynamic>? ?? const [])
          .map((e) => e.toString())
          .toList(),
      feedWeeks: (json['feedWeeks'] as List<dynamic>? ?? const [])
          .map((e) => e.toString())
          .toList(),
      stacks: (json['stacks'] is List ? json['stacks'] as List<dynamic> : const <dynamic>[])
          .whereType<Map<String, dynamic>>()
          .map(StackSummary.fromJson)
          .toList(),
      poolPath: (json['poolPath'] is String && (json['poolPath'] as String).trim().isNotEmpty)
          ? (json['poolPath'] as String).trim()
          : null,
    );
  }
}

class StackSummary {
  final String id;
  final String name;
  final int count;

  const StackSummary({required this.id, required this.name, required this.count});

  factory StackSummary.fromJson(Map<String, dynamic> json) => StackSummary(
        id: (json['id'] ?? '').toString(),
        name: (json['name'] ?? '').toString(),
        count: (json['count'] as num?)?.toInt() ?? 0,
      );
}

class DailyBriefing {
  final String date;
  final String headline;
  final String summary;
  final List<RepoItem> items;

  const DailyBriefing({
    required this.date,
    required this.headline,
    required this.summary,
    required this.items,
  });

  factory DailyBriefing.fromJson(Map<String, dynamic> json) => DailyBriefing(
        date: (json['date'] ?? '').toString(),
        headline: (json['headline'] ?? '').toString(),
        summary: (json['summary'] ?? '').toString(),
        items: (json['items'] is List ? json['items'] as List<dynamic> : const <dynamic>[])
            .whereType<Map<String, dynamic>>()
            .map(RepoItem.fromJson)
            .toList(),
      );
}

class GitHubUserProfile {
  final String login;
  final String name;
  final String avatarUrl;
  final String bio;
  final int publicRepos;
  final int followers;
  final int following;

  const GitHubUserProfile({
    required this.login,
    required this.name,
    required this.avatarUrl,
    this.bio = '',
    this.publicRepos = 0,
    this.followers = 0,
    this.following = 0,
  });

  factory GitHubUserProfile.fromJson(Map<String, dynamic> json) => GitHubUserProfile(
        login: (json['login'] ?? '').toString(),
        name: (json['name'] ?? json['login'] ?? '').toString(),
        avatarUrl: (json['avatar_url'] ?? '').toString(),
        bio: (json['bio'] ?? '').toString(),
        publicRepos: (json['public_repos'] as num?)?.toInt() ?? 0,
        followers: (json['followers'] as num?)?.toInt() ?? 0,
        following: (json['following'] as num?)?.toInt() ?? 0,
      );
}

class GitHubRateLimit {
  final int limit;
  final int remaining;
  final DateTime? resetAt;

  const GitHubRateLimit({
    required this.limit,
    required this.remaining,
    this.resetAt,
  });

  double get ratio => limit <= 0 ? 1.0 : (remaining / limit).clamp(0.0, 1.0);
}

class ReleaseRadarItem {
  final String repoId;
  final String tagName;
  final String releaseName;
  final String body;
  final String publishedAt;
  final String htmlUrl;
  final bool isPrerelease;
  final bool isDraft;
  final bool isPinned;
  final bool isMuted;
  final bool isUnread;
  final String? aiSummaryJson;

  const ReleaseRadarItem({
    required this.repoId,
    required this.tagName,
    required this.releaseName,
    required this.body,
    required this.publishedAt,
    required this.htmlUrl,
    this.isPrerelease = false,
    this.isDraft = false,
    this.isPinned = false,
    this.isMuted = false,
    this.isUnread = true,
    this.aiSummaryJson,
  });

  ReleaseRadarItem copyWith({
    bool? isPinned,
    bool? isMuted,
    bool? isUnread,
    String? aiSummaryJson,
  }) =>
      ReleaseRadarItem(
        repoId: repoId,
        tagName: tagName,
        releaseName: releaseName,
        body: body,
        publishedAt: publishedAt,
        htmlUrl: htmlUrl,
        isPrerelease: isPrerelease,
        isDraft: isDraft,
        isPinned: isPinned ?? this.isPinned,
        isMuted: isMuted ?? this.isMuted,
        isUnread: isUnread ?? this.isUnread,
        aiSummaryJson: aiSummaryJson ?? this.aiSummaryJson,
      );
}

class CustomChannelRule {
  final int? id;
  final String name;
  final String query;
  final String lang;
  final int days;
  final int minStars;
  final double popularityWeight;
  final List<String> boostWords;

  const CustomChannelRule({
    this.id,
    required this.name,
    required this.query,
    this.lang = '',
    this.days = 30,
    this.minStars = 30,
    this.popularityWeight = 0.5,
    this.boostWords = const [],
  });

  String buildGitHubQuery() {
    final parts = <String>[];
    if (query.trim().isNotEmpty) parts.add(query.trim());
    final trimmedLang = lang.trim();
    if (trimmedLang.isNotEmpty) {
      final sanitized = trimmedLang.replaceAll('"', '');
      final formattedLang = sanitized.contains(RegExp(r'\s')) ? '"$sanitized"' : sanitized;
      parts.add('language:$formattedLang');
    }
    if (minStars > 0) parts.add('stars:>=$minStars');
    if (days > 0) {
      final since = DateTime.now().subtract(Duration(days: days)).toIso8601String().substring(0, 10);
      parts.add('pushed:>=$since');
    }
    return parts.join(' ');
  }

  factory CustomChannelRule.fromJson(Map<String, dynamic> json) {
    final name = (json['name'] ?? '').toString().trim();
    final query = (json['query'] ?? '').toString().trim();
    if (name.isEmpty || query.isEmpty) {
      throw const FormatException('Channel rule requires non-empty name and query');
    }
    return CustomChannelRule(
      name: name.length > 24 ? name.substring(0, 24) : name,
      query: query,
      lang: (json['lang'] ?? '').toString().trim(),
      days: ((json['days'] as num?)?.toInt() ?? 30).clamp(1, 365),
      minStars: ((json['minStars'] as num?)?.toInt() ?? 30).clamp(0, 50000),
      popularityWeight: ((json['popularityWeight'] as num?)?.toDouble() ?? 0.5).clamp(0.0, 1.0),
      boostWords: (json['boostWords'] as List<dynamic>? ?? const [])
          .map((e) => e.toString().trim())
          .where((e) => e.isNotEmpty)
          .take(8)
          .toList(),
    );
  }

  /// Scores and ranks realtime custom-channel search results by boost words and
  /// popularity weight so user-authored rules behave consistently across clients.
  List<RepoItem> rankRepos(Iterable<RepoItem> items) {
    final boosters = boostWords
        .map((w) => w.trim().toLowerCase())
        .where((w) => w.isNotEmpty)
        .toList();
    final popWeight = popularityWeight.clamp(0.0, 1.0).toDouble();

    double scoreOf(RepoItem r) {
      final haystack = <String>[
        r.id,
        r.name,
        r.owner,
        r.zhTitle,
        r.desc,
        r.painPoint,
        r.language ?? '',
        ...r.topics,
      ].join(' ').toLowerCase();
      var boostScore = 0.0;
      for (final word in boosters) {
        if (haystack.contains(word)) boostScore += 1.2;
      }
      final starScore = math.log(1 + (r.stars < 0 ? 0 : r.stars)) / math.ln10 / 6.0;
      final deltaScore = r.starsDelta24h > 0
          ? (math.log(1 + r.starsDelta24h) / math.ln10 / 3.0).clamp(0.0, 1.0)
          : 0.0;
      return boostScore + popWeight * starScore + (1 - popWeight) * deltaScore;
    }

    final indexed = items.toList().asMap().entries.toList();
    indexed.sort((a, b) {
      final sc = scoreOf(b.value).compareTo(scoreOf(a.value));
      if (sc != 0) return sc;
      final stars = b.value.stars.compareTo(a.value.stars);
      if (stars != 0) return stars;
      return a.key.compareTo(b.key);
    });
    return indexed.map((e) => e.value).toList();
  }
}

class AiProviderPreset {
  final String id;
  final String name;
  final String baseUrl;
  final String defaultModel;
  final bool requiresKey;

  const AiProviderPreset({
    required this.id,
    required this.name,
    required this.baseUrl,
    required this.defaultModel,
    this.requiresKey = true,
  });

  static const List<AiProviderPreset> presets = [
    AiProviderPreset(
      id: 'deepseek',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      defaultModel: 'deepseek-chat',
    ),
    AiProviderPreset(
      id: 'openai',
      name: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      defaultModel: 'gpt-4o-mini',
    ),
    AiProviderPreset(
      id: 'openrouter',
      name: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      defaultModel: 'openai/gpt-4o-mini',
    ),
    AiProviderPreset(
      id: 'siliconflow',
      name: '硅基流动 SiliconFlow',
      baseUrl: 'https://api.siliconflow.cn/v1',
      defaultModel: 'Qwen/Qwen2.5-7B-Instruct',
    ),
    AiProviderPreset(
      id: 'ollama',
      name: '本地 Ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
      defaultModel: 'qwen2.5:7b',
      requiresKey: false,
    ),
    AiProviderPreset(
      id: 'custom',
      name: '自定义 OpenAI 兼容',
      baseUrl: 'https://api.openai.com/v1',
      defaultModel: 'gpt-4o-mini',
    ),
  ];

  static AiProviderPreset byId(String id) =>
      presets.firstWhere((e) => e.id == id, orElse: () => presets.first);
}

String formatCompactNumber(int n) {
  if (n >= 1000000) return '${(n / 1000000).toStringAsFixed(1)}m';
  if (n >= 1000) return '${(n / 1000).toStringAsFixed(1)}k';
  return '$n';
}

/// Formats a repository's latest push timestamp as a concise Maintenance Pulse label.
String formatMaintenancePulse(String? pushedAt, {DateTime? now}) {
  final raw = (pushedAt ?? '').trim();
  if (raw.isEmpty) return '未知';
  final parsed = DateTime.tryParse(raw);
  if (parsed == null) return raw.length >= 10 ? raw.substring(0, 10) : raw;
  final ref = (now ?? DateTime.now()).toUtc();
  final diff = ref.difference(parsed.toUtc());
  if (diff.isNegative || diff.inMinutes < 60) {
    return diff.isNegative ? '刚刚' : '${diff.inMinutes.clamp(0, 59)} 分钟前';
  }
  if (diff.inHours < 24) return '${diff.inHours} 小时前';
  if (diff.inDays < 30) return '${diff.inDays} 天前';
  if (diff.inDays < 365) return '${(diff.inDays / 30).floor()} 个月前';
  return '${(diff.inDays / 365).floor()} 年前';
}
