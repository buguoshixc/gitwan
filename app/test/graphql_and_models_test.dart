import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gitwan/core/storage/preferences_service.dart';
import 'package:gitwan/data/api/github_api.dart';
import 'package:gitwan/domain/models/repo_item.dart';

class _StubAdapter implements HttpClientAdapter {
  _StubAdapter(this.handler);

  final Future<ResponseBody> Function(RequestOptions options) handler;

  @override
  void close({bool force = false}) {}

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) =>
      handler(options);
}

void main() {
  group('GraphQL Batch Release Radar', () {
    test('assembles single aliased GraphQL query for 45 repositories', () {
      final repoIds = List.generate(45, (i) => 'org$i/repo$i');
      final query = GitHubApi.buildBatchReleasesGraphQLQuery(repoIds);

      expect(query, contains('query GitWanReleaseRadar'));
      expect(query, contains('r0: repository(owner: "org0", name: "repo0")'));
      expect(query, contains('r44: repository(owner: "org44", name: "repo44")'));
    });

    test('rejects invalid owner/repo segments and returns empty string when all invalid', () {
      final malicious = [
        'foo\\/bar',
        'owner/repo" } evil: viewer { login } #',
        'owner/repo\ninjection',
        '../etc/passwd',
        'no-slash',
      ];
      expect(GitHubApi.buildBatchReleasesGraphQLQuery(malicious), isEmpty);

      final mixed = ['bad\\owner/repo', 'flutter/flutter'];
      final query = GitHubApi.buildBatchReleasesGraphQLQuery(mixed);
      expect(query, contains('r1: repository(owner: "flutter", name: "flutter")'));
      expect(query, isNot(contains('bad')));
    });

    test('filters out draft and prerelease versions by default', () {
      final mockResponse = {
        'r0': {
          'nameWithOwner': 'flutter/flutter',
          'releases': {
            'nodes': [
              {
                'tagName': '3.51.0-beta.1',
                'name': 'Beta 1',
                'description': 'Preview',
                'publishedAt': '2026-12-26T10:00:00Z',
                'url': 'https://github.com/flutter/flutter/releases/tag/3.51.0-beta.1',
                'isPrerelease': true,
                'isDraft': false,
              },
              {
                'tagName': '3.50.4',
                'name': 'Flutter 3.50.4',
                'description': 'Stable hotfix',
                'publishedAt': '2026-12-20T10:00:00Z',
                'url': 'https://github.com/flutter/flutter/releases/tag/3.50.4',
                'isPrerelease': false,
                'isDraft': false,
              },
            ],
          },
        },
        'r1': {
          'nameWithOwner': 'acme/draft-only',
          'releases': {
            'nodes': [
              {
                'tagName': 'v1.0.0-draft',
                'name': 'Draft',
                'description': '',
                'publishedAt': '2026-12-25T10:00:00Z',
                'url': 'https://github.com/acme/draft-only/releases',
                'isPrerelease': false,
                'isDraft': true,
              },
            ],
          },
        },
      };

      final stableOnly = GitHubApi.parseBatchReleasesResponse(mockResponse);
      expect(stableOnly.length, 1);
      expect(stableOnly.first.tagName, '3.50.4');

      final withPre = GitHubApi.parseBatchReleasesResponse(mockResponse, includePrerelease: true);
      expect(withPre.length, 1);
      expect(withPre.first.tagName, '3.51.0-beta.1');
    });

    test('falls back to anonymous REST releases and invokes onUnauthorized once on GraphQL 401', () async {
      var unauthorizedCalled = 0;
      String? token = 'expired-token';

      final dio = Dio();
      dio.httpClientAdapter = _StubAdapter((options) async {
        if (options.path.contains('/graphql')) {
          return ResponseBody.fromString(
            jsonEncode({'message': 'Bad credentials'}),
            401,
            headers: {Headers.contentTypeHeader: [Headers.jsonContentType]},
          );
        }
        if (options.path.contains('/releases/latest')) {
          expect(options.headers.containsKey('Authorization'), isFalse);
          return ResponseBody.fromString(
            jsonEncode({
              'tag_name': 'v2.3.4',
              'name': 'Release v2.3.4',
              'body': 'Highlights',
              'published_at': '2026-12-27T08:00:00Z',
              'html_url': 'https://github.com/acme/demo/releases/tag/v2.3.4',
              'prerelease': false,
              'draft': false,
            }),
            200,
            headers: {Headers.contentTypeHeader: [Headers.jsonContentType]},
          );
        }
        return ResponseBody.fromString('not found', 404);
      });

      final api = GitHubApi(
        dio: dio,
        readToken: () async => token,
        onUnauthorized: () async {
          unauthorizedCalled++;
          token = null;
        },
      );

      final items = await api.fetchBatchReleases(['acme/demo']);
      expect(unauthorizedCalled, 1);
      expect(items.length, 1);
      expect(items.first.tagName, 'v2.3.4');
    });

    test('fetchReadmeWithChineseProbe succeeds via jsDelivr when raw.githubusercontent.com fails and blocks SSRF links', () async {
      final requestedHosts = <String>[];
      final dio = Dio();
      dio.httpClientAdapter = _StubAdapter((options) async {
        requestedHosts.add(options.uri.host);
        final uri = options.uri.toString();
        if (uri.contains('raw.githubusercontent.com')) {
          throw DioException.connectionError(
            requestOptions: options,
            reason: 'Blocked raw host',
          );
        }
        if (uri == 'https://cdn.jsdelivr.net/gh/acme/demo@main/README.md') {
          return ResponseBody.fromString(
            '# Demo Project\n\nSee [中文](https://evil.example.com/README_zh.md).',
            200,
          );
        }
        if (uri == 'https://cdn.jsdelivr.net/gh/acme/demo@main/README_zh.md') {
          return ResponseBody.fromString(
            '# 示例项目\n\n这是一份超过六十个字符的完整官方中文说明文档，用于验证在 raw.githubusercontent.com 不可达时能够通过 jsDelivr 镜像正常探测并加载中文 README 文档内容。',
            200,
          );
        }
        return ResponseBody.fromString('Not Found', 404);
      });

      final api = GitHubApi(dio: dio, readToken: () async => null);
      final bundle = await api.fetchReadmeWithChineseProbe(
        owner: 'acme',
        repo: 'demo',
        defaultBranch: 'main',
      );

      expect(requestedHosts, isNot(contains('evil.example.com')));
      expect(bundle.originalMarkdown, contains('# Demo Project'));
      expect(bundle.hasOfficialChinese, isTrue);
      expect(bundle.chineseFilePath, 'README_zh.md');
    });

    test('formatError maps HTTP 401/403 and timeouts into friendly Chinese text', () {
      final err401 = DioException.badResponse(
        statusCode: 401,
        requestOptions: RequestOptions(path: '/graphql'),
        response: Response(requestOptions: RequestOptions(path: '/graphql'), statusCode: 401),
      );
      expect(GitHubApi.formatError(err401), contains('401'));
      expect(GitHubApi.formatError(err401), contains('游客模式'));

      final errTimeout = DioException.connectionTimeout(
        timeout: const Duration(seconds: 6),
        requestOptions: RequestOptions(path: '/repos'),
      );
      expect(GitHubApi.formatError(errTimeout), contains('超时'));
    });
  });

  group('Models & Multi-Source Feed Ordering', () {
    test('RepoItem clamps aspect ratio and strips opengraph.githubassets.com', () {
      final repo = RepoItem.fromJson({
        'id': 'acme/kit',
        'name': 'kit',
        'owner': 'acme',
        'zhTitle': '极客工具包',
        'images': [
          'https://opengraph.githubassets.com/123/acme/kit',
          'https://raw.githubusercontent.com/acme/kit/main/demo.png',
        ],
        'aspectHint': 2.5,
      });

      expect(repo.images, ['https://raw.githubusercontent.com/acme/kit/main/demo.png']);
      expect(repo.clampedAspectRatio, 1.25);

      const nanRepo = RepoItem(
        id: 'acme/nan',
        name: 'nan',
        owner: 'acme',
        avatarUrl: '',
        zhTitle: 'NaN Guard',
        aspectHint: double.nan,
        htmlUrl: 'https://github.com/acme/nan',
      );
      expect(nanRepo.clampedAspectRatio, 1.0);

      const negRepo = RepoItem(
        id: 'acme/neg',
        name: 'neg',
        owner: 'acme',
        avatarUrl: '',
        zhTitle: 'Neg Guard',
        aspectHint: -2.0,
        htmlUrl: 'https://github.com/acme/neg',
      );
      expect(negRepo.clampedAspectRatio, 1.0);
    });

    test('CustomChannelRule validates JSON, quotes spaced languages, and constructs GitHub query', () {
      final rule = CustomChannelRule.fromJson({
        'name': 'Rust 终端工具',
        'query': 'topic:tui',
        'lang': 'Jupyter Notebook',
        'days': 14,
        'minStars': 100,
        'popularityWeight': 0.7,
        'boostWords': ['cli', 'fast'],
      });

      final q = rule.buildGitHubQuery();
      expect(q, contains('topic:tui'));
      expect(q, contains('language:"Jupyter Notebook"'));
      expect(q, contains('stars:>=100'));

      final rustRule = CustomChannelRule.fromJson({
        'name': 'Rust TUI',
        'query': 'topic:tui',
        'lang': 'Rust',
        'days': 14,
        'minStars': 100,
      });
      expect(rustRule.buildGitHubQuery(), contains('language:Rust'));
    });

    test('AppSettings puts custom feed URL ahead of GitHub Pages and ignores invalid URLs', () {
      const settings = AppSettings(customFeedUrl: 'https://myfork.github.io/gitwan/');
      final sources = settings.orderedFeedSources;
      expect(sources.first, 'https://myfork.github.io/gitwan');
      expect(sources[1], contains('github.io'));
      expect(sources[2], contains('cdn.jsdelivr.net'));

      const invalid = AppSettings(customFeedUrl: 'not-a-valid-url');
      expect(invalid.normalizedCustomFeedUrl, isEmpty);
      expect(invalid.orderedFeedSources.first, contains('github.io'));
    });

    test('AppSettings.effectiveUsedTokensToday resets across midnight automatically', () {
      final today = AppSettings.todayDateKey();
      final sameDay = AppSettings(
        aiUsedTokensToday: 12000,
        aiTokenUsageDate: today,
      );
      expect(sameDay.effectiveUsedTokensToday, 12000);

      const yesterday = AppSettings(
        aiUsedTokensToday: 80000,
        aiTokenUsageDate: '2020-01-01',
      );
      expect(yesterday.effectiveUsedTokensToday, 0);
    });
  });
}
