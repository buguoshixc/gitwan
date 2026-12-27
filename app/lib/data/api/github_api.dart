import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';

import '../../core/config/app_config.dart';
import '../../domain/filter/readme_preprocessor.dart';
import '../../domain/models/repo_item.dart';

class DeviceCodeResponse {
  final String deviceCode;
  final String userCode;
  final String verificationUri;
  final int expiresIn;
  final int interval;

  const DeviceCodeResponse({
    required this.deviceCode,
    required this.userCode,
    required this.verificationUri,
    required this.expiresIn,
    required this.interval,
  });
}

class ReadmeFetchBundle {
  final String originalMarkdown;
  final String? chineseMarkdown;
  final String? chineseFilePath;

  const ReadmeFetchBundle({
    required this.originalMarkdown,
    this.chineseMarkdown,
    this.chineseFilePath,
  });

  bool get hasOfficialChinese => chineseMarkdown != null && chineseMarkdown!.trim().isNotEmpty;
}

class GitHubApi {
  GitHubApi({
    required Dio dio,
    required Future<String?> Function() readToken,
    void Function(GitHubRateLimit limit)? onRateLimit,
    Future<void> Function()? onUnauthorized,
  })  : _dio = dio,
        _readToken = readToken,
        _onRateLimit = onRateLimit,
        _onUnauthorized = onUnauthorized;

  final Dio _dio;
  final Future<String?> Function() _readToken;
  final void Function(GitHubRateLimit limit)? _onRateLimit;
  final Future<void> Function()? _onUnauthorized;

  static String formatError(Object error) {
    if (error is DioException) {
      final status = error.response?.statusCode;
      if (status == 401) {
        return 'GitHub 登录凭证已失效（HTTP 401），已自动回退游客模式，请前往「我的」重新登录';
      }
      if (status == 403) {
        return 'GitHub API 请求频率已达上限（HTTP 403），登录后可提升至 5000 次/小时';
      }
      if (status == 404) {
        return '未找到对应的 GitHub 仓库或资源（HTTP 404）';
      }
      if (status != null && status >= 500) {
        return 'GitHub 服务暂时不可用（HTTP $status），请稍后重试';
      }
      if (error.type == DioExceptionType.connectionTimeout ||
          error.type == DioExceptionType.receiveTimeout ||
          error.type == DioExceptionType.sendTimeout) {
        return '连接 GitHub 超时，请检查网络或前往设置配置代理';
      }
      if (error.type == DioExceptionType.connectionError) {
        return '无法连接到 GitHub，请检查网络连接或代理设置';
      }
    }
    return error.toString().replaceFirst(RegExp(r'^Exception:\s*'), '');
  }

  Options _publicOptions({String accept = 'application/vnd.github+json'}) {
    return Options(
      headers: <String, dynamic>{
        'Accept': accept,
        'X-GitHub-Api-Version': '2022-11-28',
      },
    );
  }

  static bool _looksLikeMarkdown(String text, {int minLength = 1}) {
    final trimmed = text.trimLeft();
    if (trimmed.length < minLength) return false;
    final head = trimmed.length > 32 ? trimmed.substring(0, 32).toLowerCase() : trimmed.toLowerCase();
    return !head.startsWith('<!doctype') && !head.startsWith('<html');
  }

  /// Races a list of plain-text URLs in parallel with a hard per-attempt timeout
  /// so blocked hosts (e.g. raw.githubusercontent.com on restricted networks) never stall
  /// reachable mirrors (e.g. cdn.jsdelivr.net).
  Future<String?> _fetchFirstPlainText(
    List<String> urls, {
    Duration timeout = const Duration(seconds: 6),
    int minLength = 1,
  }) async {
    if (urls.isEmpty) return null;
    final completer = Completer<String?>();
    final cancelTokens = <CancelToken>[];
    var remaining = urls.length;

    void finishIfExhausted() {
      remaining--;
      if (remaining <= 0 && !completer.isCompleted) {
        completer.complete(null);
      }
    }

    for (final url in urls) {
      final cancelToken = CancelToken();
      cancelTokens.add(cancelToken);
      () async {
        try {
          final res = await _dio
              .get<String>(
                url,
                cancelToken: cancelToken,
                options: Options(
                  responseType: ResponseType.plain,
                  sendTimeout: timeout,
                  receiveTimeout: timeout,
                ),
              )
              .timeout(timeout);
          final body = res.data ?? '';
          if (res.statusCode == 200 && _looksLikeMarkdown(body, minLength: minLength)) {
            if (!completer.isCompleted) {
              completer.complete(body);
              for (final ct in cancelTokens) {
                if (ct != cancelToken && !ct.isCancelled) {
                  ct.cancel('winner_found');
                }
              }
            }
            return;
          }
        } catch (_) {
          if (!cancelToken.isCancelled) {
            cancelToken.cancel('attempt_failed');
          }
        }
        finishIfExhausted();
      }();
    }

    return completer.future;
  }

  Future<Options> _authOptions({String accept = 'application/vnd.github+json'}) async {
    final token = await _readToken();
    final headers = <String, dynamic>{
      'Accept': accept,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token != null && token.trim().isNotEmpty) {
      headers['Authorization'] = 'Bearer ${token.trim()}';
    }
    return Options(headers: headers);
  }

  void _captureRateLimit(Headers headers) {
    final limit = int.tryParse(headers.value('x-ratelimit-limit') ?? '');
    final remaining = int.tryParse(headers.value('x-ratelimit-remaining') ?? '');
    final resetSec = int.tryParse(headers.value('x-ratelimit-reset') ?? '');
    if (limit != null && remaining != null) {
      _onRateLimit?.call(
        GitHubRateLimit(
          limit: limit,
          remaining: remaining,
          resetAt: resetSec != null
              ? DateTime.fromMillisecondsSinceEpoch(resetSec * 1000)
              : null,
        ),
      );
    }
  }

  // --- OAuth Device Flow (Zero Backend) ---
  Future<DeviceCodeResponse> requestDeviceCode() async {
    final res = await _dio.post<Map<String, dynamic>>(
      'https://github.com/login/device/code',
      data: {
        'client_id': AppConfig.githubOAuthClientId,
        'scope': AppConfig.githubOAuthScope,
      },
      options: Options(
        contentType: Headers.formUrlEncodedContentType,
        headers: const {'Accept': 'application/json'},
      ),
    );
    final data = res.data ?? const {};
    if (data['device_code'] == null || data['user_code'] == null) {
      throw Exception(data['error_description'] ?? 'Failed to initiate GitHub Device Flow');
    }
    return DeviceCodeResponse(
      deviceCode: data['device_code'].toString(),
      userCode: data['user_code'].toString(),
      verificationUri: (data['verification_uri'] ?? 'https://github.com/login/device').toString(),
      expiresIn: (data['expires_in'] as num?)?.toInt() ?? 900,
      interval: (data['interval'] as num?)?.toInt() ?? 5,
    );
  }

  /// Polls once for Device Flow access token.
  /// Returns token string on success, null if authorization_pending/slow_down,
  /// or throws on terminal error (expired_token, access_denied).
  Future<String?> pollDeviceAccessToken(String deviceCode) async {
    final res = await _dio.post<Map<String, dynamic>>(
      'https://github.com/login/oauth/access_token',
      data: {
        'client_id': AppConfig.githubOAuthClientId,
        'device_code': deviceCode,
        'grant_type': 'urn:ietf:params:oauth:grant-type:device_code',
      },
      options: Options(
        contentType: Headers.formUrlEncodedContentType,
        headers: const {'Accept': 'application/json'},
      ),
    );
    final data = res.data ?? const {};
    if (data['access_token'] != null) {
      return data['access_token'].toString();
    }
    final err = data['error']?.toString();
    if (err == 'authorization_pending' || err == 'slow_down') {
      return null;
    }
    throw Exception(data['error_description'] ?? err ?? 'GitHub authorization failed');
  }

  // --- User Profile & Quota ---
  Future<({GitHubUserProfile user, List<String> scopes})> fetchCurrentUser({
    String? overrideToken,
  }) async {
    final opts = overrideToken != null
        ? Options(headers: {
            'Accept': 'application/vnd.github+json',
            'Authorization': 'Bearer ${overrideToken.trim()}',
          })
        : await _authOptions();
    final res = await _dio.get<Map<String, dynamic>>(
      'https://api.github.com/user',
      options: opts,
    );
    _captureRateLimit(res.headers);
    final scopesHeader = res.headers.value('x-oauth-scopes') ?? '';
    final scopes = scopesHeader
        .split(',')
        .map((e) => e.trim())
        .where((e) => e.isNotEmpty)
        .toList();
    return (user: GitHubUserProfile.fromJson(res.data!), scopes: scopes);
  }

  // --- Search & Repo Details ---
  Future<List<RepoItem>> searchRepositories(
    String query, {
    String sort = 'stars',
    int perPage = 24,
    int page = 1,
  }) async {
    final res = await _dio.get<Map<String, dynamic>>(
      'https://api.github.com/search/repositories',
      queryParameters: {
        'q': query,
        'sort': sort,
        'order': 'desc',
        'per_page': perPage,
        'page': page,
      },
      options: await _authOptions(),
    );
    _captureRateLimit(res.headers);
    final items = (res.data?['items'] as List<dynamic>? ?? const []);
    return items.map((e) => RepoItem.fromGitHubApi(e as Map<String, dynamic>)).toList();
  }

  Future<RepoItem> fetchRepoDetail(String repoId) async {
    final res = await _dio.get<Map<String, dynamic>>(
      'https://api.github.com/repos/$repoId',
      options: await _authOptions(),
    );
    _captureRateLimit(res.headers);
    return RepoItem.fromGitHubApi(res.data!);
  }

  Future<List<RepoItem>> fetchOwnerRepos(String login, {int perPage = 20}) async {
    final res = await _dio.get<List<dynamic>>(
      'https://api.github.com/users/$login/repos',
      queryParameters: {
        'sort': 'updated',
        'per_page': perPage,
      },
      options: await _authOptions(),
    );
    _captureRateLimit(res.headers);
    return (res.data ?? const [])
        .map((e) => RepoItem.fromGitHubApi(e as Map<String, dynamic>))
        .toList();
  }

  // --- Star & Following Real GitHub Sync ---
  Future<List<RepoItem>> fetchMyStarredRepos({int perPage = 60}) async {
    final res = await _dio.get<List<dynamic>>(
      'https://api.github.com/user/starred',
      queryParameters: {
        'sort': 'created',
        'direction': 'desc',
        'per_page': perPage,
      },
      options: await _authOptions(),
    );
    _captureRateLimit(res.headers);
    return (res.data ?? const [])
        .map((e) => RepoItem.fromGitHubApi(e as Map<String, dynamic>))
        .toList();
  }

  Future<void> setStarred(String repoId, bool star) async {
    final opts = await _authOptions();
    if (star) {
      final res = await _dio.put<void>(
        'https://api.github.com/user/starred/$repoId',
        options: opts,
      );
      _captureRateLimit(res.headers);
    } else {
      final res = await _dio.delete<void>(
        'https://api.github.com/user/starred/$repoId',
        options: opts,
      );
      _captureRateLimit(res.headers);
    }
  }

  Future<List<String>> fetchMyFollowingLogins({int perPage = 100}) async {
    final res = await _dio.get<List<dynamic>>(
      'https://api.github.com/user/following',
      queryParameters: {'per_page': perPage},
      options: await _authOptions(),
    );
    _captureRateLimit(res.headers);
    return (res.data ?? const [])
        .map((e) => ((e as Map<String, dynamic>)['login'] ?? '').toString().toLowerCase())
        .where((e) => e.isNotEmpty)
        .toList();
  }

  Future<void> setFollowingOwner(String login, bool follow) async {
    final opts = await _authOptions();
    if (follow) {
      final res = await _dio.put<void>(
        'https://api.github.com/user/following/$login',
        options: opts,
      );
      _captureRateLimit(res.headers);
    } else {
      final res = await _dio.delete<void>(
        'https://api.github.com/user/following/$login',
        options: opts,
      );
      _captureRateLimit(res.headers);
    }
  }

  // --- README & Automatic Chinese README Detection ---
  Future<ReadmeFetchBundle> fetchReadmeWithChineseProbe({
    required String owner,
    required String repo,
    required String defaultBranch,
  }) async {
    String original = '';
    final branch = defaultBranch.trim().isEmpty ? 'main' : defaultBranch.trim();

    // 1. Race jsDelivr CDN mirror + raw.githubusercontent.com (saves REST quota & survives
    //    blocked raw.githubusercontent.com networks without a 12s+ connect stall)
    final primaryCandidates = <String>[
      'https://cdn.jsdelivr.net/gh/$owner/$repo@$branch/README.md',
      'https://raw.githubusercontent.com/$owner/$repo/$branch/README.md',
      'https://cdn.jsdelivr.net/gh/$owner/$repo@$branch/readme.md',
      'https://raw.githubusercontent.com/$owner/$repo/$branch/readme.md',
    ];
    final raced = await _fetchFirstPlainText(
      primaryCandidates,
      timeout: const Duration(seconds: 6),
    );
    if (raced != null && raced.trim().isNotEmpty) {
      original = raced;
    }

    // 2. Fallback to GitHub REST /readme API (auto-retries anonymously if stored token is 401)
    if (original.isEmpty) {
      Future<String> fetchViaApi({required bool anonymous}) async {
        final res = await _dio.get<Map<String, dynamic>>(
          'https://api.github.com/repos/$owner/$repo/readme',
          options: anonymous ? _publicOptions() : await _authOptions(),
        );
        _captureRateLimit(res.headers);
        final content = res.data?['content']?.toString();
        if (content != null) {
          return utf8.decode(base64.decode(content.replaceAll('\n', '')), allowMalformed: true);
        }
        return '';
      }

      try {
        original = await fetchViaApi(anonymous: false);
      } on DioException catch (e) {
        if (e.response?.statusCode == 401) {
          await _onUnauthorized?.call();
          try {
            original = await fetchViaApi(anonymous: true);
          } catch (_) {}
        }
      } catch (_) {}
    }

    if (original.isEmpty) {
      throw Exception('无法加载 $owner/$repo 的 README 文档，请检查网络连接或点击下方 WebView 查看原文');
    }

    // 3. Probe official Chinese README in parallel (all candidates concurrently, <=3s total)
    //    Prefer jsDelivr first in parallel so 404s resolve in ~150ms without waiting on blocked
    //    raw.githubusercontent.com; only fall back to raw.githubusercontent.com if jsDelivr
    //    had a transport error rather than clean 404s.
    final detectedLinkPath = ReadmePreprocessor.detectChineseReadmePath(original);
    final zhCandidates = <String>{
      ?detectedLinkPath,
      'README_zh.md',
      'README_CN.md',
      'README.zh.md',
      'README.zh-CN.md',
      'README-zh.md',
      'README_zh-CN.md',
    }.toList();

    Future<({String? content, String? path, bool hadNetworkError})> probeBatch(bool useJsDelivr) async {
      var hadNetworkError = false;
      final futures = zhCandidates.map((path) async {
        final cleanPath = path.trim().replaceFirst(RegExp(r'^\.?/+'), '');
        final isExternalUrl = path.startsWith('http://') || path.startsWith('https://');
        if (useJsDelivr && isExternalUrl) return null;
        final url = useJsDelivr
            ? 'https://cdn.jsdelivr.net/gh/$owner/$repo@$branch/$cleanPath'
            : ReadmePreprocessor.resolveAssetUrl(
                path,
                owner: owner,
                repo: repo,
                defaultBranch: branch,
              );
        final cancelToken = CancelToken();
        try {
          final res = await _dio
              .get<String>(
                url,
                cancelToken: cancelToken,
                options: Options(
                  responseType: ResponseType.plain,
                  sendTimeout: const Duration(seconds: 3),
                  receiveTimeout: const Duration(seconds: 3),
                ),
              )
              .timeout(const Duration(seconds: 3));
          final body = res.data ?? '';
          if (res.statusCode == 200 && _looksLikeMarkdown(body, minLength: 60)) {
            return (content: body, path: path);
          }
        } on DioException catch (e) {
          if (!cancelToken.isCancelled) cancelToken.cancel('zh_probe_failed');
          final code = e.response?.statusCode;
          if (code == null || code >= 500) {
            hadNetworkError = true;
          }
        } catch (_) {
          if (!cancelToken.isCancelled) cancelToken.cancel('zh_probe_timeout');
          hadNetworkError = true;
        }
        return null;
      }).toList();

      final results = await Future.wait(futures);
      for (final hit in results) {
        if (hit != null) {
          return (content: hit.content, path: hit.path, hadNetworkError: false);
        }
      }
      return (content: null, path: null, hadNetworkError: hadNetworkError);
    }

    var zhResult = await probeBatch(true);
    if (zhResult.content == null && zhResult.hadNetworkError) {
      zhResult = await probeBatch(false);
    }

    return ReadmeFetchBundle(
      originalMarkdown: original,
      chineseMarkdown: zhResult.content,
      chineseFilePath: zhResult.path,
    );
  }

  // --- GraphQL Batch Release Radar (40~50 repos per single query) ---

  /// Builds a batched GitHub GraphQL query using field aliases (`r0`, `r1`, ...)
  /// fetching the latest 5 releases per repo so prereleases/drafts can be filtered cleanly.
  static String buildBatchReleasesGraphQLQuery(List<String> repoIds) {
    final buffer = StringBuffer('query GitWanReleaseRadar {\n');
    for (var i = 0; i < repoIds.length; i++) {
      final parts = repoIds[i].split('/');
      if (parts.length != 2) continue;
      final owner = parts[0].replaceAll('"', '');
      final name = parts[1].replaceAll('"', '');
      buffer.writeln('''
  r$i: repository(owner: "$owner", name: "$name") {
    nameWithOwner
    releases(first: 5, orderBy: {field: CREATED_AT, direction: DESC}) {
      nodes {
        tagName
        name
        description
        publishedAt
        url
        isPrerelease
        isDraft
      }
    }
  }''');
    }
    buffer.writeln('}');
    return buffer.toString();
  }

  /// Parses batched GraphQL response into filtered [ReleaseRadarItem] list.
  /// Filters out `isPrerelease` and `isDraft` by default unless [includePrerelease] is true.
  static List<ReleaseRadarItem> parseBatchReleasesResponse(
    Map<String, dynamic> data, {
    bool includePrerelease = false,
  }) {
    final results = <ReleaseRadarItem>[];
    for (final entry in data.entries) {
      final repoObj = entry.value;
      if (repoObj is! Map<String, dynamic>) continue;
      final repoId = repoObj['nameWithOwner']?.toString();
      if (repoId == null || repoId.isEmpty) continue;
      final nodes =
          (repoObj['releases'] as Map<String, dynamic>?)?['nodes'] as List<dynamic>? ?? const [];
      for (final rawNode in nodes) {
        if (rawNode is! Map<String, dynamic>) continue;
        final isDraft = rawNode['isDraft'] == true;
        final isPre = rawNode['isPrerelease'] == true;
        if (isDraft) continue;
        if (!includePrerelease && isPre) continue;
        results.add(
          ReleaseRadarItem(
            repoId: repoId,
            tagName: (rawNode['tagName'] ?? '').toString(),
            releaseName: (rawNode['name'] ?? rawNode['tagName'] ?? '').toString(),
            body: (rawNode['description'] ?? '').toString(),
            publishedAt: (rawNode['publishedAt'] ?? '').toString(),
            htmlUrl: (rawNode['url'] ?? 'https://github.com/$repoId/releases').toString(),
            isPrerelease: isPre,
            isDraft: isDraft,
          ),
        );
        break; // Keep the latest eligible release for this repo
      }
    }
    results.sort((a, b) => b.publishedAt.compareTo(a.publishedAt));
    return results;
  }

  /// Fetches releases for up to 60+ repos in batches of 45 via GitHub GraphQL API.
  /// Falls back to REST `/repos/{id}/releases/latest` for guest users without token.
  Future<List<ReleaseRadarItem>> fetchBatchReleases(
    List<String> repoIds, {
    bool includePrerelease = false,
    int batchSize = 45,
  }) async {
    if (repoIds.isEmpty) return [];
    final token = await _readToken();

    if (token != null && token.trim().isNotEmpty) {
      try {
        final allReleases = <ReleaseRadarItem>[];
        for (var i = 0; i < repoIds.length; i += batchSize) {
          final chunk = repoIds.sublist(i, (i + batchSize).clamp(0, repoIds.length));
          final query = buildBatchReleasesGraphQLQuery(chunk);
          final res = await _dio.post<Map<String, dynamic>>(
            'https://api.github.com/graphql',
            data: {'query': query},
            options: await _authOptions(),
          );
          _captureRateLimit(res.headers);
          final payload = res.data?['data'] as Map<String, dynamic>?;
          if (payload != null) {
            allReleases.addAll(
              parseBatchReleasesResponse(payload, includePrerelease: includePrerelease),
            );
          }
        }
        allReleases.sort((a, b) => b.publishedAt.compareTo(a.publishedAt));
        return allReleases;
      } on DioException catch (e) {
        if (e.response?.statusCode == 401) {
          // Stored token expired/revoked: clear it and gracefully degrade to guest REST fallback
          await _onUnauthorized?.call();
        } else {
          rethrow;
        }
      }
    }

    // Guest fallback: fetch top 8 pinned/recent repos via anonymous REST so radar still works cleanly
    final fallbackResults = <ReleaseRadarItem>[];
    for (final repoId in repoIds.take(8)) {
      try {
        final res = await _dio.get<Map<String, dynamic>>(
          'https://api.github.com/repos/$repoId/releases/latest',
          options: _publicOptions(),
        );
        _captureRateLimit(res.headers);
        final d = res.data;
        if (d != null && d['draft'] != true && (includePrerelease || d['prerelease'] != true)) {
          fallbackResults.add(
            ReleaseRadarItem(
              repoId: repoId,
              tagName: (d['tag_name'] ?? '').toString(),
              releaseName: (d['name'] ?? d['tag_name'] ?? '').toString(),
              body: (d['body'] ?? '').toString(),
              publishedAt: (d['published_at'] ?? '').toString(),
              htmlUrl: (d['html_url'] ?? 'https://github.com/$repoId/releases').toString(),
              isPrerelease: d['prerelease'] == true,
              isDraft: d['draft'] == true,
            ),
          );
        }
      } catch (_) {}
    }
    fallbackResults.sort((a, b) => b.publishedAt.compareTo(a.publishedAt));
    return fallbackResults;
  }
}
