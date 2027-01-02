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

class DevicePollResult {
  const DevicePollResult({
    this.accessToken,
    this.isPending = false,
    this.isSlowDown = false,
    this.intervalSeconds,
  });

  final String? accessToken;
  final bool isPending;
  final bool isSlowDown;
  final int? intervalSeconds;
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

class StarredReposFetchResult {
  final List<RepoItem> items;
  final bool hasMore;
  final int pagesFetched;

  const StarredReposFetchResult({
    required this.items,
    this.hasMore = false,
    this.pagesFetched = 1,
  });
}

class GitHubApi {
  GitHubApi({
    required Dio dio,
    required Future<String?> Function() readToken,
    void Function(GitHubRateLimit limit)? onRateLimit,
    FutureOr<void> Function()? onUnauthorized,
  })  : _dio = dio,
        _readToken = readToken,
        _onRateLimit = onRateLimit,
        _onUnauthorized = onUnauthorized;

  final Dio _dio;
  final Future<String?> Function() _readToken;
  final void Function(GitHubRateLimit limit)? _onRateLimit;
  final FutureOr<void> Function()? _onUnauthorized;

  static final RegExp _validRepoSegmentPattern = RegExp(r'^[A-Za-z0-9._-]+$');

  static bool isValidRepoSegment(String segment) {
    final s = segment.trim();
    return s.isNotEmpty && s != '.' && s != '..' && _validRepoSegmentPattern.hasMatch(s);
  }

  static bool isValidRepoId(String repoId) {
    final parts = repoId.trim().split('/');
    return parts.length == 2 && isValidRepoSegment(parts[0]) && isValidRepoSegment(parts[1]);
  }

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

  /// Validates and converts a candidate Chinese README path/URL into a safe
  /// `https://raw.githubusercontent.com/...` URL, blocking SSRF and path traversal.
  static String? sanitizeChineseReadmeUrl(
    String candidate, {
    required String owner,
    required String repo,
    required String defaultBranch,
  }) {
    final trimmed = candidate.trim();
    if (trimmed.isEmpty) return null;
    final ownerLower = owner.trim().toLowerCase();
    final repoLower = repo.trim().toLowerCase();
    final branch = _normalizeBranch(defaultBranch.trim().isEmpty ? 'main' : defaultBranch);
    final branchSegs = branch.split('/').where((s) => s.isNotEmpty).toList();

    if (RegExp(r'^https?://', caseSensitive: false).hasMatch(trimmed)) {
      final uri = Uri.tryParse(trimmed);
      if (uri == null || uri.scheme != 'https') return null;
      final host = uri.host.toLowerCase();
      final segs = uri.pathSegments
          .where((s) => s.isNotEmpty)
          .map((s) {
            try {
              return Uri.decodeComponent(s);
            } catch (_) {
              return s;
            }
          })
          .toList();
      if (segs.any((seg) => seg == '..' || seg == '.')) return null;

      if (host == 'raw.githubusercontent.com') {
        if (segs.length < 4) return null;
        final targetOwner = segs[0];
        final targetRepo = segs[1];
        if (targetOwner.toLowerCase() != ownerLower || targetRepo.toLowerCase() != repoLower) {
          return null;
        }
        final rest = segs.sublist(2).map(_encodeSegment).join('/');
        return 'https://raw.githubusercontent.com/$targetOwner/$targetRepo/$rest';
      }
      if (host == 'github.com') {
        if (segs.length < 5 || (segs[2] != 'blob' && segs[2] != 'raw')) return null;
        final targetOwner = segs[0];
        final targetRepo = segs[1];
        if (!isValidRepoSegment(targetOwner) || !isValidRepoSegment(targetRepo)) return null;
        if (targetOwner.toLowerCase() != ownerLower || targetRepo.toLowerCase() != repoLower) {
          return null;
        }
        final rest = segs.sublist(3);
        String targetRef;
        List<String> targetPathSegs;
        var branchMatched = branchSegs.isNotEmpty && rest.length > branchSegs.length;
        if (branchMatched) {
          for (var i = 0; i < branchSegs.length; i++) {
            if (rest[i] != branchSegs[i]) {
              branchMatched = false;
              break;
            }
          }
        }
        if (branchMatched) {
          targetRef = branchSegs.join('/');
          targetPathSegs = rest.sublist(branchSegs.length);
        } else {
          targetRef = rest.first;
          targetPathSegs = rest.sublist(1);
        }
        if (targetRef.isEmpty || targetPathSegs.isEmpty) return null;
        if (targetPathSegs.any((seg) => seg == '..' || seg == '.' || seg.isEmpty)) return null;
        final encodedRef = _encodePathSegments(targetRef);
        final encodedPath = targetPathSegs.map(_encodeSegment).join('/');
        return 'https://raw.githubusercontent.com/$targetOwner/$targetRepo/$encodedRef/$encodedPath';
      }
      // Block arbitrary third-party hosts and private/loopback URLs
      return null;
    }

    if (trimmed.startsWith('//') || trimmed.contains('\\')) return null;
    var cleaned = trimmed.split('#').first.split('?').first;
    while (cleaned.startsWith('./')) {
      cleaned = cleaned.substring(2);
    }
    if (cleaned.startsWith('/')) cleaned = cleaned.substring(1);
    if (cleaned.isEmpty) return null;
    final segments = cleaned.split('/');
    if (segments.any((seg) => seg.isEmpty || seg == '.' || seg == '..')) return null;
    final encodedPath = segments.map(_encodeSegment).join('/');
    final encodedBranch = _encodePathSegments(branch);
    return 'https://raw.githubusercontent.com/$owner/$repo/$encodedBranch/$encodedPath';
  }

  static String _normalizeBranch(String branch) {
    var b = branch.trim();
    if (b.toLowerCase().startsWith('refs/heads/')) {
      b = b.substring('refs/heads/'.length);
    }
    return b;
  }

  static String _encodeSegment(String seg) {
    return Uri.encodeComponent(seg)
        .replaceAll('%28', '(')
        .replaceAll('%29', ')');
  }

  static String _encodePathSegments(String path) {
    return path
        .split('/')
        .where((seg) => seg.isNotEmpty)
        .map(_encodeSegment)
        .join('/');
  }

  static String? _rawToJsDelivrUrl(String safeRawUrl, {String? defaultBranch}) {
    final uri = Uri.tryParse(safeRawUrl);
    if (uri == null ||
        uri.scheme != 'https' ||
        uri.host.toLowerCase() != 'raw.githubusercontent.com' ||
        uri.pathSegments.length < 4) {
      return null;
    }
    final segs = uri.pathSegments.map((s) {
      try {
        return Uri.decodeComponent(s);
      } catch (_) {
        return s;
      }
    }).toList();
    final targetOwner = segs[0];
    final targetRepo = segs[1];
    final afterRepo = segs.sublist(2);
    final branch = _normalizeBranch(defaultBranch ?? '');
    final branchSegs = branch.isEmpty ? const <String>[] : branch.split('/').where((s) => s.isNotEmpty).toList();
    String ref;
    List<String> pathSegs;
    var branchMatched = branchSegs.isNotEmpty && afterRepo.length > branchSegs.length;
    if (branchMatched) {
      for (var i = 0; i < branchSegs.length; i++) {
        if (afterRepo[i] != branchSegs[i]) {
          branchMatched = false;
          break;
        }
      }
    }
    if (branchMatched) {
      ref = branchSegs.join('/');
      pathSegs = afterRepo.sublist(branchSegs.length);
    } else {
      ref = afterRepo.first;
      pathSegs = afterRepo.sublist(1);
    }
    if (ref.isEmpty || pathSegs.isEmpty) return null;
    final encodedRef = _encodePathSegments(ref);
    final targetPath = pathSegs.map(_encodeSegment).join('/');
    return 'https://cdn.jsdelivr.net/gh/$targetOwner/$targetRepo@$encodedRef/$targetPath';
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

  Future<Response<T>> _executeWithHooks<T>(
    Future<Response<T>> Function() request, {
    bool notifyUnauthorized = true,
  }) async {
    try {
      final res = await request();
      _captureRateLimit(res.headers);
      return res;
    } on DioException catch (e) {
      final resp = e.response;
      if (resp != null) {
        _captureRateLimit(resp.headers);
        if (notifyUnauthorized && resp.statusCode == 401) {
          await _onUnauthorized?.call();
        }
      }
      rethrow;
    }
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

  /// Polls once for Device Flow access token with full RFC 8628 `slow_down` support.
  Future<DevicePollResult> pollDeviceAccessTokenResult({
    required String clientId,
    required String deviceCode,
  }) async {
    final effectiveClientId =
        clientId.trim().isNotEmpty ? clientId.trim() : AppConfig.githubOAuthClientId;
    final res = await _dio.post<Map<String, dynamic>>(
      'https://github.com/login/oauth/access_token',
      data: {
        'client_id': effectiveClientId,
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
      return DevicePollResult(accessToken: data['access_token'].toString());
    }
    final err = data['error']?.toString();
    if (err == 'authorization_pending') {
      return const DevicePollResult(isPending: true);
    }
    if (err == 'slow_down') {
      final nextInterval = (data['interval'] as num?)?.toInt();
      return DevicePollResult(
        isPending: true,
        isSlowDown: true,
        intervalSeconds: nextInterval,
      );
    }
    throw Exception(data['error_description'] ?? err ?? 'GitHub authorization failed');
  }

  /// Legacy helper polling once for Device Flow access token.
  /// Returns token string on success, null if authorization_pending/slow_down,
  /// or throws on terminal error (expired_token, access_denied).
  Future<String?> pollDeviceAccessToken(String deviceCode) async {
    final result = await pollDeviceAccessTokenResult(
      clientId: AppConfig.githubOAuthClientId,
      deviceCode: deviceCode,
    );
    return result.accessToken;
  }

  // --- User Profile & Quota ---
  Future<({GitHubUserProfile user, List<String> scopes})> fetchCurrentUser({
    String? overrideToken,
  }) async {
    final opts = overrideToken != null
        ? Options(headers: {
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'Authorization': 'Bearer ${overrideToken.trim()}',
          })
        : await _authOptions();
    final res = await _executeWithHooks(
      () => _dio.get<Map<String, dynamic>>(
        'https://api.github.com/user',
        options: opts,
      ),
      notifyUnauthorized: overrideToken == null,
    );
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
    final opts = await _authOptions();
    final res = await _executeWithHooks(
      () => _dio.get<Map<String, dynamic>>(
        'https://api.github.com/search/repositories',
        queryParameters: {
          'q': query,
          'sort': sort,
          'order': 'desc',
          'per_page': perPage,
          'page': page,
        },
        options: opts,
      ),
    );
    final items = (res.data?['items'] as List<dynamic>? ?? const []);
    return items.whereType<Map<String, dynamic>>().map(RepoItem.fromGitHubApi).toList();
  }

  Future<RepoItem> fetchRepoDetail(String repoId) async {
    if (!isValidRepoId(repoId)) {
      throw ArgumentError.value(repoId, 'repoId', 'Invalid owner/repo format');
    }
    final opts = await _authOptions();
    final res = await _executeWithHooks(
      () => _dio.get<Map<String, dynamic>>(
        'https://api.github.com/repos/$repoId',
        options: opts,
      ),
    );
    return RepoItem.fromGitHubApi(res.data!);
  }

  Future<List<RepoItem>> fetchOwnerRepos(String login, {int perPage = 20}) async {
    if (!isValidRepoSegment(login)) {
      throw ArgumentError.value(login, 'login', 'Invalid GitHub login');
    }
    final opts = await _authOptions();
    final res = await _executeWithHooks(
      () => _dio.get<List<dynamic>>(
        'https://api.github.com/users/$login/repos',
        queryParameters: {
          'sort': 'updated',
          'per_page': perPage,
        },
        options: opts,
      ),
    );
    return (res.data ?? const [])
        .whereType<Map<String, dynamic>>()
        .map(RepoItem.fromGitHubApi)
        .toList();
  }

  // --- Star & Following Real GitHub Sync ---
  /// Fetches up to `maxPages × perPage` (default 3 × 100 = 300) starred repos,
  /// stopping early when a page returns fewer than [perPage] items.
  Future<StarredReposFetchResult> fetchMyStarredReposPaged({
    int perPage = 100,
    int maxPages = 3,
  }) async {
    final safePerPage = perPage.clamp(1, 100);
    final safeMaxPages = maxPages.clamp(1, 10);
    final opts = await _authOptions();
    final items = <RepoItem>[];
    final seen = <String>{};
    var hasMore = false;
    var pagesFetched = 0;

    for (var page = 1; page <= safeMaxPages; page++) {
      final res = await _executeWithHooks(
        () => _dio.get<List<dynamic>>(
          'https://api.github.com/user/starred',
          queryParameters: {
            'sort': 'created',
            'direction': 'desc',
            'per_page': safePerPage,
            'page': page,
          },
          options: opts,
        ),
      );
      pagesFetched = page;
      final rawItems = (res.data ?? const []);
      final pageItems = rawItems
          .whereType<Map<String, dynamic>>()
          .map(RepoItem.fromGitHubApi)
          .toList();
      for (final r in pageItems) {
        if (seen.add(r.id.toLowerCase())) items.add(r);
      }
      final link = res.headers.value('link') ?? '';
      final hasNext = link.toLowerCase().contains('rel="next"');
      if (pageItems.length < safePerPage) {
        hasMore = false;
        break;
      }
      hasMore = hasNext || page < safeMaxPages;
      if (hasNext && page == safeMaxPages) {
        hasMore = true;
      }
    }

    return StarredReposFetchResult(
      items: items,
      hasMore: hasMore,
      pagesFetched: pagesFetched,
    );
  }

  Future<List<RepoItem>> fetchMyStarredRepos({int perPage = 100, int maxPages = 3}) async {
    final result = await fetchMyStarredReposPaged(perPage: perPage, maxPages: maxPages);
    return result.items;
  }

  Future<void> setStarred(String repoId, bool star) async {
    if (!isValidRepoId(repoId)) {
      throw ArgumentError.value(repoId, 'repoId', 'Invalid owner/repo format');
    }
    final opts = await _authOptions();
    if (star) {
      await _executeWithHooks(
        () => _dio.put<void>(
          'https://api.github.com/user/starred/$repoId',
          options: opts,
        ),
      );
    } else {
      await _executeWithHooks(
        () => _dio.delete<void>(
          'https://api.github.com/user/starred/$repoId',
          options: opts,
        ),
      );
    }
  }

  Future<List<String>> fetchMyFollowingLogins({int perPage = 100}) async {
    final opts = await _authOptions();
    final res = await _executeWithHooks(
      () => _dio.get<List<dynamic>>(
        'https://api.github.com/user/following',
        queryParameters: {'per_page': perPage},
        options: opts,
      ),
    );
    return (res.data ?? const [])
        .whereType<Map<String, dynamic>>()
        .map((e) => (e['login'] ?? '').toString().toLowerCase())
        .where((e) => e.isNotEmpty)
        .toList();
  }

  Future<void> setFollowingOwner(String login, bool follow) async {
    if (!isValidRepoSegment(login)) {
      throw ArgumentError.value(login, 'login', 'Invalid GitHub login');
    }
    final opts = await _authOptions();
    if (follow) {
      await _executeWithHooks(
        () => _dio.put<void>(
          'https://api.github.com/user/following/$login',
          options: opts,
        ),
      );
    } else {
      await _executeWithHooks(
        () => _dio.delete<void>(
          'https://api.github.com/user/following/$login',
          options: opts,
        ),
      );
    }
  }

  // --- README & Automatic Chinese README Detection ---
  Future<ReadmeFetchBundle> fetchReadmeWithChineseProbe({
    required String owner,
    required String repo,
    required String defaultBranch,
  }) async {
    if (!isValidRepoSegment(owner) || !isValidRepoSegment(repo)) {
      throw ArgumentError('Invalid repository identifier: $owner/$repo');
    }

    String original = '';
    final branch = _normalizeBranch(defaultBranch.trim().isEmpty ? 'main' : defaultBranch);
    final encodedBranch = _encodePathSegments(branch);

    // 1. Race jsDelivr CDN mirror + raw.githubusercontent.com (saves REST quota & survives
    //    blocked raw.githubusercontent.com networks without a 12s+ connect stall)
    final primaryCandidates = <String>[
      'https://cdn.jsdelivr.net/gh/$owner/$repo@$encodedBranch/README.md',
      'https://raw.githubusercontent.com/$owner/$repo/$encodedBranch/README.md',
      'https://cdn.jsdelivr.net/gh/$owner/$repo@$encodedBranch/readme.md',
      'https://raw.githubusercontent.com/$owner/$repo/$encodedBranch/readme.md',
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
        final opts = anonymous ? _publicOptions() : await _authOptions();
        final res = await _executeWithHooks(
          () => _dio.get<Map<String, dynamic>>(
            'https://api.github.com/repos/$owner/$repo/readme',
            options: opts,
          ),
          notifyUnauthorized: false,
        );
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

    // 3. Probe official Chinese README in parallel with strict SSRF allowlist & blob->raw rewrite.
    //    Gate all candidates through sanitizeChineseReadmeUrl() first, then prefer jsDelivr CDN
    //    and fall back to raw.githubusercontent.com on transport errors.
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

    final sanitizedCandidates = <({String path, String rawUrl, String? jsDelivrUrl})>[];
    final seenRawUrls = <String>{};
    for (final path in zhCandidates) {
      final safeRawUrl = sanitizeChineseReadmeUrl(
        path,
        owner: owner,
        repo: repo,
        defaultBranch: branch,
      );
      if (safeRawUrl == null || !seenRawUrls.add(safeRawUrl)) continue;
      sanitizedCandidates.add((
        path: path,
        rawUrl: safeRawUrl,
        jsDelivrUrl: _rawToJsDelivrUrl(safeRawUrl, defaultBranch: branch),
      ));
    }

    Future<({String? content, String? path, bool hadNetworkError})> probeBatch(bool useJsDelivr) async {
      var hadNetworkError = false;
      final futures = sanitizedCandidates.map((candidate) async {
        final url = useJsDelivr ? candidate.jsDelivrUrl : candidate.rawUrl;
        if (url == null) return null;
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
            return (content: body, path: candidate.path);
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
    if (zhResult.content == null) {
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
  /// Returns an empty string if no valid `owner/repo` entries exist in [repoIds].
  static String buildBatchReleasesGraphQLQuery(List<String> repoIds) {
    final entries = <String>[];
    for (var i = 0; i < repoIds.length; i++) {
      final parts = repoIds[i].trim().split('/');
      if (parts.length != 2) continue;
      final owner = parts[0].trim();
      final name = parts[1].trim();
      if (!isValidRepoSegment(owner) || !isValidRepoSegment(name)) continue;
      entries.add('''
  r$i: repository(owner: ${jsonEncode(owner)}, name: ${jsonEncode(name)}) {
    nameWithOwner
    latestRelease {
      tagName
      name
      description
      publishedAt
      url
      isPrerelease
      isDraft
    }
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
    if (entries.isEmpty) return '';
    return 'query GitWanReleaseRadar {\n${entries.join('\n')}\n}\n';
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
      final latest = !includePrerelease
          ? repoObj['latestRelease'] as Map<String, dynamic>?
          : null;
      if (latest != null &&
          latest['isDraft'] != true &&
          latest['isPrerelease'] != true &&
          (latest['tagName']?.toString().isNotEmpty ?? false)) {
        results.add(
          ReleaseRadarItem(
            repoId: repoId,
            tagName: (latest['tagName'] ?? '').toString(),
            releaseName: (latest['name'] ?? latest['tagName'] ?? '').toString(),
            body: (latest['description'] ?? '').toString(),
            publishedAt: (latest['publishedAt'] ?? '').toString(),
            htmlUrl: (latest['url'] ?? 'https://github.com/$repoId/releases').toString(),
            isPrerelease: false,
            isDraft: false,
          ),
        );
        continue;
      }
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
  /// Falls back to anonymous REST `/repos/{id}/releases` for guest users or after a 401 token expiry.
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
          if (query.isEmpty) continue;
          final opts = await _authOptions();
          final res = await _executeWithHooks(
            () => _dio.post<Map<String, dynamic>>(
              'https://api.github.com/graphql',
              data: {'query': query},
              options: opts,
            ),
            notifyUnauthorized: false,
          );
          final payload = res.data?['data'] as Map<String, dynamic>?;
          final errors = res.data?['errors'] as List<dynamic>?;
          if (payload != null) {
            allReleases.addAll(
              parseBatchReleasesResponse(payload, includePrerelease: includePrerelease),
            );
          } else if (errors != null && errors.isNotEmpty) {
            final firstMsg = errors.first is Map<String, dynamic>
                ? (errors.first as Map<String, dynamic>)['message']?.toString()
                : errors.first.toString();
            throw Exception('GitHub GraphQL 错误：${firstMsg ?? '未知错误'}');
          }
        }
        allReleases.sort((a, b) => b.publishedAt.compareTo(a.publishedAt));
        return allReleases;
      } on DioException catch (e) {
        if (e.response?.statusCode == 401) {
          // Stored token expired/revoked: notify once and gracefully degrade to anonymous REST fallback
          await _onUnauthorized?.call();
        } else {
          rethrow;
        }
      }
    }

    // Guest / degraded fallback: fetch top 8 pinned/recent valid repos via anonymous REST
    final fallbackResults = <ReleaseRadarItem>[];
    final guestTargets = repoIds.where(isValidRepoId).take(8).toList();
    var okResponses = 0;
    Object? firstError;
    for (final repoId in guestTargets) {
      try {
        final opts = _publicOptions();
        Map<String, dynamic>? chosen;
        if (includePrerelease) {
          final res = await _executeWithHooks(
            () => _dio.get<List<dynamic>>(
              'https://api.github.com/repos/$repoId/releases',
              queryParameters: {'per_page': 5},
              options: opts,
            ),
            notifyUnauthorized: false,
          );
          okResponses++;
          for (final raw in (res.data ?? const []).whereType<Map<String, dynamic>>()) {
            if (raw['draft'] == true) continue;
            chosen = raw;
            break;
          }
        } else {
          final res = await _executeWithHooks(
            () => _dio.get<Map<String, dynamic>>(
              'https://api.github.com/repos/$repoId/releases/latest',
              options: opts,
            ),
            notifyUnauthorized: false,
          );
          okResponses++;
          final d = res.data;
          if (d != null && d['draft'] != true && d['prerelease'] != true) {
            chosen = d;
          }
        }

        if (chosen != null) {
          fallbackResults.add(
            ReleaseRadarItem(
              repoId: repoId,
              tagName: (chosen['tag_name'] ?? '').toString(),
              releaseName: (chosen['name'] ?? chosen['tag_name'] ?? '').toString(),
              body: (chosen['body'] ?? '').toString(),
              publishedAt: (chosen['published_at'] ?? '').toString(),
              htmlUrl: (chosen['html_url'] ?? 'https://github.com/$repoId/releases').toString(),
              isPrerelease: chosen['prerelease'] == true,
              isDraft: chosen['draft'] == true,
            ),
          );
        }
      } on DioException catch (e) {
        if (e.response?.statusCode == 404) {
          // 404 means the repo genuinely has no published releases yet
          okResponses++;
        } else {
          firstError ??= e;
        }
      } catch (e) {
        firstError ??= e;
      }
    }
    // If every single guest request failed with rate-limit/network errors, throw instead of
    // returning [] (which would wipe cached SQLite releases).
    if (guestTargets.isNotEmpty && okResponses == 0 && firstError != null) {
      throw firstError;
    }
    fallbackResults.sort((a, b) => b.publishedAt.compareTo(a.publishedAt));
    return fallbackResults;
  }
}
