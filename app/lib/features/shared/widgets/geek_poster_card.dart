import 'package:material_ui/material_ui.dart';

import '../../../core/theme/app_theme.dart';
import '../../../domain/models/repo_item.dart';

/// High-aesthetic dynamic geek poster fallback rendered whenever a repo has no
/// README/custom-social image or when a remote image fails to load.
class GeekPosterCard extends StatelessWidget {
  final RepoItem repo;

  const GeekPosterCard({super.key, required this.repo});

  @override
  Widget build(BuildContext context) {
    final baseColor = AppTheme.languageColor(repo.language);
    final hsl = HSLColor.fromColor(baseColor);
    final darkStart = hsl
        .withSaturation((hsl.saturation * 0.72).clamp(0.25, 0.78))
        .withLightness(0.15)
        .toColor();
    final midTone = hsl
        .withSaturation((hsl.saturation * 0.80).clamp(0.28, 0.85))
        .withLightness(0.26)
        .toColor();
    final accentGlow = hsl.withLightness(0.62).toColor();

    return Container(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [darkStart, midTone],
        ),
      ),
      child: Stack(
        children: [
          Positioned.fill(
            child: CustomPaint(
              painter: _DotMatrixPainter(color: Colors.white.withValues(alpha: 0.08)),
            ),
          ),
          Positioned(
            right: -24,
            bottom: -24,
            child: Container(
              width: 96,
              height: 96,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: accentGlow.withValues(alpha: 0.22),
              ),
            ),
          ),
          LayoutBuilder(
            builder: (context, constraints) {
              final compact = constraints.maxHeight < 155;
              final showHighlight = repo.highlights.isNotEmpty && constraints.maxHeight >= 112;
              return Padding(
                padding: EdgeInsets.fromLTRB(12, compact ? 28 : 34, 12, compact ? 9 : 12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    Text(
                      repo.owner,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 10.5,
                        fontFamily: 'monospace',
                        color: Colors.white.withValues(alpha: 0.7),
                      ),
                    ),
                    const SizedBox(height: 2),
                    Flexible(
                      child: Text(
                        repo.name,
                        maxLines: compact ? 1 : 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: compact ? 14.5 : 16,
                          fontWeight: FontWeight.w800,
                          letterSpacing: -0.3,
                          color: Colors.white,
                          height: 1.15,
                        ),
                      ),
                    ),
                    if (showHighlight) ...[
                      SizedBox(height: compact ? 5 : 8),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                        decoration: BoxDecoration(
                          color: Colors.white.withValues(alpha: 0.14),
                          borderRadius: BorderRadius.circular(6),
                          border: Border.all(color: Colors.white.withValues(alpha: 0.18)),
                        ),
                        child: Text(
                          repo.highlights.first,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontSize: 10,
                            color: Colors.white,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              );
            },
          ),
        ],
      ),
    );
  }
}

class _DotMatrixPainter extends CustomPainter {
  final Color color;
  const _DotMatrixPainter({required this.color});

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()..color = color;
    const step = 14.0;
    for (var x = 8.0; x < size.width; x += step) {
      for (var y = 8.0; y < size.height; y += step) {
        canvas.drawCircle(Offset(x, y), 1.0, paint);
      }
    }
  }

  @override
  bool shouldRepaint(covariant _DotMatrixPainter oldDelegate) => oldDelegate.color != color;
}
