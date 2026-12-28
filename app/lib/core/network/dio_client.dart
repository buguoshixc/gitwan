import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:dio/io.dart';

import '../config/app_config.dart';
import '../storage/preferences_service.dart';

/// Rewrites an image URL using the user's configured acceleration proxy template.
/// Supports `{url}` (raw URL) and `{encoded_url}` (URI-encoded URL) placeholders,
/// or prefixing if no placeholder is specified.
String rewriteImageUrl(String url, String template) {
  final trimmed = template.trim();
  final rawUrl = url.trim();
  if (trimmed.isEmpty || rawUrl.isEmpty) return url;
  final uri = Uri.tryParse(rawUrl);
  if (uri == null || (uri.scheme != 'http' && uri.scheme != 'https')) {
    return url;
  }
  if (trimmed.contains('{encoded_url}')) {
    return trimmed.replaceAll('{encoded_url}', Uri.encodeComponent(rawUrl));
  }
  if (trimmed.contains('{url}')) {
    return trimmed.replaceAll('{url}', rawUrl);
  }
  final prefix = trimmed.endsWith('/') ? trimmed : '$trimmed/';
  return '$prefix$rawUrl';
}

/// Validates and normalizes an HTTP proxy address (`host:port` or `http://host:port`).
/// Returns `null` if empty, malformed, or an unsupported scheme (such as `socks5://`),
/// since Dart's `HttpClient.findProxy` only supports HTTP CONNECT proxies.
String? normalizeHttpProxyAddress(String rawAddress) {
  final trimmed = rawAddress.trim();
  if (trimmed.isEmpty) return null;
  if (RegExp(r'^socks5h?://', caseSensitive: false).hasMatch(trimmed)) {
    return null;
  }
  final withScheme = RegExp(r'^https?://', caseSensitive: false).hasMatch(trimmed)
      ? trimmed
      : 'http://$trimmed';
  final uri = Uri.tryParse(withScheme);
  if (uri == null || uri.host.isEmpty || !uri.hasPort) return null;
  if (uri.port < 1 || uri.port > 65535) return null;
  // Reject whitespace or PAC directive injection characters (e.g. ';')
  if (RegExp(r'[\s;]').hasMatch(uri.host)) return null;
  final host = uri.host.contains(':') && !uri.host.startsWith('[') ? '[${uri.host}]' : uri.host;
  return '$host:${uri.port}';
}

/// Builds a configured Dio instance honoring system proxy by default and optional
/// in-app custom HTTP proxy override (`http://host:port` or `host:port`).
Dio createConfiguredDio({
  String customProxyAddress = '',
  Duration connectTimeout = const Duration(seconds: 12),
  Duration receiveTimeout = const Duration(seconds: 20),
}) {
  final dio = Dio(
    BaseOptions(
      connectTimeout: connectTimeout,
      receiveTimeout: receiveTimeout,
      headers: const {
        'User-Agent': 'GitWan-App/1.0 (Flutter)',
      },
    ),
  );

  final normalized = normalizeHttpProxyAddress(customProxyAddress);
  if (normalized != null) {
    dio.httpClientAdapter = IOHttpClientAdapter(
      createHttpClient: () {
        final client = HttpClient();
        client.findProxy = (uri) => 'PROXY $normalized; DIRECT';
        return client;
      },
    );
  }
  return dio;
}

class FeedFetchResult {
  final dynamic data;
  final String rawText;
  final String sourceBaseUrl;
  final int latencyMs;

  const FeedFetchResult({
    required this.data,
    required this.rawText,
    required this.sourceBaseUrl,
    required this.latencyMs,
  });
}

/// Fetches static JSON files with seamless 5-second timeout fallback across:
/// Custom Feed URL -> GitHub Pages -> jsDelivr -> raw.githubusercontent.com.
class MultiSourceFeedClient {
  MultiSourceFeedClient({
    required Dio dio,
    required AppSettings Function() readSettings,
    Duration sourceTimeout = AppConfig.feedSourceTimeout,
  })  : _dio = dio,
        _readSettings = readSettings,
        _sourceTimeout = sourceTimeout;

  final Dio _dio;
  final AppSettings Function() _readSettings;
  final Duration _sourceTimeout;
  String? _lastHealthyBase;

  String? get lastHealthySource => _lastHealthyBase;

  /// Clears cached healthy source so updated feed settings take effect immediately.
  void resetHealthCache() {
    _lastHealthyBase = null;
  }

  List<String> _orderedSources() {
    final settings = _readSettings();
    final sources = List<String>.from(settings.orderedFeedSources);
    final custom = settings.normalizedCustomFeedUrl;
    if (_lastHealthyBase != null && sources.contains(_lastHealthyBase)) {
      sources.remove(_lastHealthyBase);
      final insertIdx =
          (custom.isNotEmpty && sources.isNotEmpty && sources.first == custom) ? 1 : 0;
      sources.insert(insertIdx, _lastHealthyBase!);
    }
    return sources;
  }

  Future<Response<String>> _getWithStrictTimeout(String url) async {
    final cancelToken = CancelToken();
    try {
      return await _dio
          .get<String>(
            url,
            cancelToken: cancelToken,
            options: Options(
              responseType: ResponseType.plain,
              sendTimeout: _sourceTimeout,
              receiveTimeout: _sourceTimeout,
            ),
          )
          .timeout(
            _sourceTimeout,
            onTimeout: () {
              if (!cancelToken.isCancelled) {
                cancelToken.cancel('Feed source timed out after ${_sourceTimeout.inMilliseconds}ms');
              }
              throw DioException.connectionTimeout(
                timeout: _sourceTimeout,
                requestOptions: RequestOptions(path: url),
              );
            },
          );
    } on TimeoutException {
      if (!cancelToken.isCancelled) {
        cancelToken.cancel('Feed source timed out');
      }
      throw DioException.connectionTimeout(
        timeout: _sourceTimeout,
        requestOptions: RequestOptions(path: url),
      );
    }
  }

  Future<FeedFetchResult> fetchJson(String relativePath) async {
    final cleanPath = relativePath.replaceFirst(RegExp(r'^/+'), '');
    final sources = _orderedSources();
    Object? lastError;

    for (final base in sources) {
      final url = '$base/$cleanPath';
      final sw = Stopwatch()..start();
      try {
        final res = await _getWithStrictTimeout(url);
        sw.stop();
        final body = res.data ?? '';
        if (res.statusCode == 200 && body.trim().isNotEmpty && !body.trimLeft().startsWith('<')) {
          final decoded = jsonDecode(body);
          if (decoded is Map<String, dynamic> || decoded is List<dynamic>) {
            _lastHealthyBase = base;
            return FeedFetchResult(
              data: decoded,
              rawText: body,
              sourceBaseUrl: base,
              latencyMs: sw.elapsedMilliseconds,
            );
          }
        }
        lastError = FormatException('Invalid JSON feed payload from $base/$cleanPath');
      } catch (e) {
        sw.stop();
        lastError = e;
      }
    }

    throw DioException(
      requestOptions: RequestOptions(path: cleanPath),
      error: lastError ?? 'All static feed sources failed for $cleanPath',
      type: DioExceptionType.connectionError,
    );
  }

  /// Tests latency of each configured feed source concurrently by requesting `manifest.json`.
  Future<Map<String, int?>> pingAllSources() async {
    final sources = _readSettings().orderedFeedSources;
    final entries = await Future.wait(
      sources.map((base) async {
        final sw = Stopwatch()..start();
        try {
          final res = await _getWithStrictTimeout('$base/manifest.json');
          sw.stop();
          final body = res.data ?? '';
          if (res.statusCode == 200 && body.trimLeft().startsWith('{')) {
            final decoded = jsonDecode(body);
            if (decoded is Map<String, dynamic>) {
              return MapEntry<String, int?>(base, sw.elapsedMilliseconds);
            }
          }
          return MapEntry<String, int?>(base, null);
        } catch (_) {
          sw.stop();
          return MapEntry<String, int?>(base, null);
        }
      }),
    );
    return Map<String, int?>.fromEntries(entries);
  }
}
