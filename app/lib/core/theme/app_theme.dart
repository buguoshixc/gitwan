import 'package:material_ui/material_ui.dart';

enum AppThemeKind {
  light('light', '浅色'),
  dark('dark', '深色'),
  sepia('sepia', '护眼羊皮纸');

  const AppThemeKind(this.key, this.label);
  final String key;
  final String label;

  static AppThemeKind fromKey(String? key) {
    return AppThemeKind.values.firstWhere(
      (e) => e.key == key,
      orElse: () => AppThemeKind.light,
    );
  }
}

@immutable
class GitWanPalette extends ThemeExtension<GitWanPalette> {
  final Color canvas;
  final Color card;
  final Color cardBorder;
  final Color inkPrimary;
  final Color inkSecondary;
  final Color inkMuted;
  final Color accent;
  final Color onAccent;
  final Color accentSoft;
  final Color chipBg;
  final Color success;
  final Color warning;
  final Color danger;

  const GitWanPalette({
    required this.canvas,
    required this.card,
    required this.cardBorder,
    required this.inkPrimary,
    required this.inkSecondary,
    required this.inkMuted,
    required this.accent,
    required this.onAccent,
    required this.accentSoft,
    required this.chipBg,
    required this.success,
    required this.warning,
    required this.danger,
  });

  static const light = GitWanPalette(
    canvas: Color(0xFFF6F7F9),
    card: Color(0xFFFFFFFF),
    cardBorder: Color(0xFFE6E8EC),
    inkPrimary: Color(0xFF111827),
    inkSecondary: Color(0xFF4B5563),
    inkMuted: Color(0xFF6B7280),
    accent: Color(0xFF2563EB),
    onAccent: Color(0xFFFFFFFF),
    accentSoft: Color(0xFFEFF6FF),
    chipBg: Color(0xFFF1F3F6),
    success: Color(0xFF16A34A),
    warning: Color(0xFFD97706),
    danger: Color(0xFFDC2626),
  );

  static const dark = GitWanPalette(
    canvas: Color(0xFF0D1117),
    card: Color(0xFF161B22),
    cardBorder: Color(0xFF30363D),
    inkPrimary: Color(0xFFE6EDF3),
    inkSecondary: Color(0xFFA3B1C2),
    inkMuted: Color(0xFF7D8590),
    accent: Color(0xFF58A6FF),
    onAccent: Color(0xFF0A192F),
    accentSoft: Color(0xFF13233A),
    chipBg: Color(0xFF21262D),
    success: Color(0xFF3FB950),
    warning: Color(0xFFD29922),
    danger: Color(0xFFF85149),
  );

  static const sepia = GitWanPalette(
    canvas: Color(0xFFF5EFE6),
    card: Color(0xFFFBF7F0),
    cardBorder: Color(0xFFE3D8C6),
    inkPrimary: Color(0xFF3B312B),
    inkSecondary: Color(0xFF64554B),
    inkMuted: Color(0xFF88766A),
    accent: Color(0xFFB45309),
    onAccent: Color(0xFFFFFFFF),
    accentSoft: Color(0xFFFEF3C7),
    chipBg: Color(0xFFEDE4D5),
    success: Color(0xFF2E7D32),
    warning: Color(0xFFB45309),
    danger: Color(0xFFC62828),
  );

  @override
  GitWanPalette copyWith({
    Color? canvas,
    Color? card,
    Color? cardBorder,
    Color? inkPrimary,
    Color? inkSecondary,
    Color? inkMuted,
    Color? accent,
    Color? onAccent,
    Color? accentSoft,
    Color? chipBg,
    Color? success,
    Color? warning,
    Color? danger,
  }) {
    return GitWanPalette(
      canvas: canvas ?? this.canvas,
      card: card ?? this.card,
      cardBorder: cardBorder ?? this.cardBorder,
      inkPrimary: inkPrimary ?? this.inkPrimary,
      inkSecondary: inkSecondary ?? this.inkSecondary,
      inkMuted: inkMuted ?? this.inkMuted,
      accent: accent ?? this.accent,
      onAccent: onAccent ?? this.onAccent,
      accentSoft: accentSoft ?? this.accentSoft,
      chipBg: chipBg ?? this.chipBg,
      success: success ?? this.success,
      warning: warning ?? this.warning,
      danger: danger ?? this.danger,
    );
  }

  @override
  GitWanPalette lerp(ThemeExtension<GitWanPalette>? other, double t) {
    if (other is! GitWanPalette) return this;
    return GitWanPalette(
      canvas: Color.lerp(canvas, other.canvas, t)!,
      card: Color.lerp(card, other.card, t)!,
      cardBorder: Color.lerp(cardBorder, other.cardBorder, t)!,
      inkPrimary: Color.lerp(inkPrimary, other.inkPrimary, t)!,
      inkSecondary: Color.lerp(inkSecondary, other.inkSecondary, t)!,
      inkMuted: Color.lerp(inkMuted, other.inkMuted, t)!,
      accent: Color.lerp(accent, other.accent, t)!,
      onAccent: Color.lerp(onAccent, other.onAccent, t)!,
      accentSoft: Color.lerp(accentSoft, other.accentSoft, t)!,
      chipBg: Color.lerp(chipBg, other.chipBg, t)!,
      success: Color.lerp(success, other.success, t)!,
      warning: Color.lerp(warning, other.warning, t)!,
      danger: Color.lerp(danger, other.danger, t)!,
    );
  }
}

class AppTheme {
  const AppTheme._();

  static ThemeData build(AppThemeKind kind) {
    final palette = switch (kind) {
      AppThemeKind.light => GitWanPalette.light,
      AppThemeKind.dark => GitWanPalette.dark,
      AppThemeKind.sepia => GitWanPalette.sepia,
    };
    final brightness = kind == AppThemeKind.dark ? Brightness.dark : Brightness.light;

    final colorScheme = ColorScheme.fromSeed(
      seedColor: palette.accent,
      brightness: brightness,
      surface: palette.card,
    ).copyWith(
      primary: palette.accent,
      onPrimary: palette.onAccent,
      surface: palette.card,
      onSurface: palette.inkPrimary,
      outline: palette.cardBorder,
      outlineVariant: palette.cardBorder,
    );

    return ThemeData(
      useMaterial3: true,
      brightness: brightness,
      colorScheme: colorScheme,
      scaffoldBackgroundColor: palette.canvas,
      extensions: [palette],
      appBarTheme: AppBarTheme(
        backgroundColor: palette.canvas,
        foregroundColor: palette.inkPrimary,
        elevation: 0,
        scrolledUnderElevation: 0.5,
        surfaceTintColor: Colors.transparent,
        titleTextStyle: TextStyle(
          color: palette.inkPrimary,
          fontSize: 18,
          fontWeight: FontWeight.w700,
          letterSpacing: -0.3,
        ),
      ),
      cardTheme: CardThemeData(
        color: palette.card,
        elevation: 0,
        margin: EdgeInsets.zero,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(color: palette.cardBorder, width: 1),
        ),
      ),
      navigationBarTheme: NavigationBarThemeData(
        backgroundColor: palette.card,
        surfaceTintColor: Colors.transparent,
        indicatorColor: palette.accentSoft,
        labelTextStyle: WidgetStateProperty.resolveWith((states) {
          final selected = states.contains(WidgetState.selected);
          return TextStyle(
            fontSize: 11,
            fontWeight: selected ? FontWeight.w700 : FontWeight.w500,
            color: selected ? palette.accent : palette.inkMuted,
          );
        }),
        iconTheme: WidgetStateProperty.resolveWith((states) {
          final selected = states.contains(WidgetState.selected);
          return IconThemeData(
            size: 22,
            color: selected ? palette.accent : palette.inkMuted,
          );
        }),
      ),
      dividerTheme: DividerThemeData(
        color: palette.cardBorder,
        thickness: 1,
        space: 1,
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: palette.card,
        contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(12),
          borderSide: BorderSide(color: palette.cardBorder),
        ),
        enabledBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(12),
          borderSide: BorderSide(color: palette.cardBorder),
        ),
        focusedBorder: OutlineInputBorder(
          borderRadius: BorderRadius.circular(12),
          borderSide: BorderSide(color: palette.accent, width: 1.5),
        ),
      ),
      chipTheme: ChipThemeData(
        backgroundColor: palette.chipBg,
        selectedColor: palette.accentSoft,
        labelStyle: TextStyle(fontSize: 12, color: palette.inkSecondary),
        side: BorderSide(color: palette.cardBorder),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      ),
    );
  }

  static Color languageColor(String? language) {
    switch ((language ?? '').toLowerCase()) {
      case 'rust':
        return const Color(0xFFDEA584);
      case 'python':
        return const Color(0xFF3572A5);
      case 'typescript':
        return const Color(0xFF3178C6);
      case 'javascript':
        return const Color(0xFFF1E05A);
      case 'dart':
        return const Color(0xFF00B4AB);
      case 'go':
        return const Color(0xFF00ADD8);
      case 'c++':
        return const Color(0xFFF34B7D);
      case 'c':
        return const Color(0xFF555555);
      case 'java':
        return const Color(0xFFB07219);
      case 'kotlin':
        return const Color(0xFFA97BFF);
      case 'swift':
        return const Color(0xFFF05138);
      case 'zig':
        return const Color(0xFFEC915C);
      case 'vue':
        return const Color(0xFF41B883);
      case 'c#':
        return const Color(0xFF178600);
      case 'shell':
        return const Color(0xFF89E051);
      default:
        return const Color(0xFF6366F1);
    }
  }
}

extension GitWanPaletteX on BuildContext {
  GitWanPalette get palette =>
      Theme.of(this).extension<GitWanPalette>() ?? GitWanPalette.light;
}
