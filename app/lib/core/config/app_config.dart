/// Central configuration for GitWan (极玩开源).
///
/// Supports compile-time overrides via `--dart-define` and runtime overrides
/// in Settings (zero-compile fork support).
class AppConfig {
  const AppConfig._();

  static const String appName = 'GitWan';
  static const String appChineseName = '极玩开源';
  static const String appVersion = '1.0.4';

  static const String repoOwner = String.fromEnvironment(
    'GITWAN_REPO_OWNER',
    defaultValue: 'buguoshixc',
  );

  static const String repoName = String.fromEnvironment(
    'GITWAN_REPO_NAME',
    defaultValue: 'gitwan',
  );

  static const String githubRepoUrl = 'https://github.com/$repoOwner/$repoName';

  /// GitHub OAuth Device Flow Client ID (public, zero-backend).
  static const String githubOAuthClientId = String.fromEnvironment(
    'GITWAN_GITHUB_CLIENT_ID',
    defaultValue: 'Ov23liDVFjowXjqd9X1G',
  );

  /// Primary static feed base URL (GitHub Pages serving orphan `data` branch).
  static const String defaultPagesFeedUrl = String.fromEnvironment(
    'GITWAN_FEED_URL',
    defaultValue: 'https://$repoOwner.github.io/$repoName',
  );

  /// Secondary static feed fallback (jsDelivr CDN over `data` branch).
  static const String defaultJsDelivrFeedUrl =
      'https://cdn.jsdelivr.net/gh/$repoOwner/$repoName@data';

  /// Tertiary static feed fallback (raw.githubusercontent.com `data` branch).
  static const String defaultRawFeedUrl =
      'https://raw.githubusercontent.com/$repoOwner/$repoName/data';

  /// Minimal OAuth scope required for real Star / Following sync & quota boost.
  static const String githubOAuthScope = 'public_repo read:user user:follow';

  /// Timeout per static feed source before seamless fallback (5 seconds per ADR).
  static const Duration feedSourceTimeout = Duration(seconds: 5);

  /// Built-in 8 high-activity tech stack channels matching `pipeline/config/stacks.json`.
  static const List<BuiltInStack> builtInStacks = [
    BuiltInStack(id: 'ai', name: 'AI & Agent', iconName: 'auto_awesome'),
    BuiltInStack(id: 'productivity', name: '效率工具', iconName: 'bolt'),
    BuiltInStack(id: 'cross-platform', name: 'Flutter / 跨端', iconName: 'devices'),
    BuiltInStack(id: 'web', name: '前端 & Web', iconName: 'language'),
    BuiltInStack(id: 'backend', name: '后端 & 云原生', iconName: 'cloud'),
    BuiltInStack(id: 'rust-sys', name: 'Rust / 系统', iconName: 'memory'),
    BuiltInStack(id: 'hardware', name: '硬件 & 机器人', iconName: 'precision_manufacturing'),
    BuiltInStack(id: 'fun-game', name: '游戏 & 创意', iconName: 'sports_esports'),
  ];

  static String stackDisplayName(String stackId) {
    for (final s in builtInStacks) {
      if (s.id == stackId) return s.name;
    }
    return stackId;
  }
}

class BuiltInStack {
  final String id;
  final String name;
  final String iconName;

  const BuiltInStack({
    required this.id,
    required this.name,
    required this.iconName,
  });
}
