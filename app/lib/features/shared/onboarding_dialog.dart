import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/config/app_config.dart';
import '../../core/providers/app_providers.dart';
import '../../core/theme/app_theme.dart';
import 'widgets/app_logo_mark.dart';

Future<void> showFirstLaunchOnboardingIfNeeded(BuildContext context, WidgetRef ref) async {
  final seen = ref.read(settingsProvider).onboardingSeen;
  if (seen) return;

  var tracking = ref.read(settingsProvider).trackingEnabled;

  await showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, setDialogState) {
        final palette = ctx.palette;
        return PopScope(
          canPop: false,
          child: AlertDialog(
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const AppLogoMark(size: 56),
                  const SizedBox(height: 12),
                  Text(
                    '欢迎来到 ${AppConfig.appName}（${AppConfig.appChineseName}）',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 17,
                      fontWeight: FontWeight.w800,
                      color: palette.inkPrimary,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    '• 零后端开源设计：静态早报与频道池全站共享，免登录即可直接逛\n'
                    '• 隐私本机可控：所有兴趣画像、私密笔记与收藏夹仅存于本机 SQLite\n'
                    '• 凭证硬件加密：GitHub Token 与自选 AI Key 均通过系统安全库加密',
                    style: TextStyle(fontSize: 12.5, color: palette.inkSecondary, height: 1.55),
                  ),
                  const SizedBox(height: 10),
                  SwitchListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    title: const Text('开启本机可解释兴趣排序', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
                    subtitle: const Text('可随时在「我的」查看证据、逐项移除或彻底清空', style: TextStyle(fontSize: 11)),
                    value: tracking,
                    onChanged: (v) => setDialogState(() => tracking = v),
                  ),
                ],
              ),
            ),
            actions: [
              FilledButton(
                onPressed: () async {
                  await ref.read(settingsProvider.notifier).update(
                        (s) => s.copyWith(onboardingSeen: true, trackingEnabled: tracking),
                      );
                  if (ctx.mounted) Navigator.pop(ctx);
                },
                child: const Text('开始探索开源'),
              ),
            ],
          ),
        );
      },
    ),
  );
}
