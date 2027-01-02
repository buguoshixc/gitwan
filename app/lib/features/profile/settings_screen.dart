import 'dart:convert';

import 'package:flutter/foundation.dart' show TargetPlatform, defaultTargetPlatform;
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/config/app_config.dart';
import '../../core/providers/app_providers.dart';
import '../../core/storage/backup_service.dart';
import '../../core/storage/preferences_service.dart';
import '../../core/storage/secure_storage_service.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/models/repo_item.dart';
import '../shared/widgets/app_logo_mark.dart';

class SettingsScreen extends ConsumerStatefulWidget {
  const SettingsScreen({super.key});

  @override
  ConsumerState<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends ConsumerState<SettingsScreen> {
  late final TextEditingController _feedUrlCtrl;
  late final TextEditingController _imgProxyCtrl;
  late final TextEditingController _netProxyCtrl;
  late final TextEditingController _aiBaseUrlCtrl;
  late final TextEditingController _aiModelCtrl;
  late final TextEditingController _aiKeyCtrl;

  Map<String, int?> _pingResults = {};
  bool _pinging = false;
  bool _obscureAiKey = true;
  int _offlineBytes = 0;
  int? _draggingBudget;

  @override
  void initState() {
    super.initState();
    final s = ref.read(settingsProvider);
    _feedUrlCtrl = TextEditingController(text: s.customFeedUrl);
    _imgProxyCtrl = TextEditingController(text: s.imageProxyTemplate);
    _netProxyCtrl = TextEditingController(text: s.customProxyAddress);
    _aiBaseUrlCtrl = TextEditingController(text: s.aiBaseUrl);
    _aiModelCtrl = TextEditingController(text: s.aiModel);
    _aiKeyCtrl = TextEditingController();
    Future.microtask(() async {
      await _loadAiKey(s.aiPresetId);
      final bytes = await ref.read(appDatabaseProvider).totalOfflineReadmeBytes();
      if (mounted) setState(() => _offlineBytes = bytes);
    });
  }

  @override
  void dispose() {
    _feedUrlCtrl.dispose();
    _imgProxyCtrl.dispose();
    _netProxyCtrl.dispose();
    _aiBaseUrlCtrl.dispose();
    _aiModelCtrl.dispose();
    _aiKeyCtrl.dispose();
    super.dispose();
  }

  Future<void> _loadAiKey(String presetId) async {
    final key = await ref.read(secureStoreProvider).read(SecureKeys.aiApiKey(presetId)) ?? '';
    if (!mounted || ref.read(settingsProvider).aiPresetId != presetId) return;
    _aiKeyCtrl.text = key;
  }

  String? _validateHttpUrl(String value, {required String fieldName}) {
    final trimmed = value.trim();
    if (trimmed.isEmpty) return null;
    final uri = Uri.tryParse(trimmed);
    if (uri == null || (uri.scheme != 'http' && uri.scheme != 'https') || uri.host.isEmpty) {
      return '$fieldName 须以 http:// 或 https:// 开头且包含有效域名/地址';
    }
    return null;
  }

  String? _validateProxyAddress(String value) {
    final trimmed = value.trim();
    if (trimmed.isEmpty) return null;
    if (RegExp(r'^socks\d*h?://', caseSensitive: false).hasMatch(trimmed)) {
      return '暂不支持 SOCKS 代理，请填写 HTTP 代理地址（如 127.0.0.1:7890）';
    }
    if (RegExp(r'[\s;]').hasMatch(trimmed)) {
      return '代理地址不能包含空格或分号';
    }
    final cleaned = trimmed.replaceFirst(RegExp(r'^https?://', caseSensitive: false), '');
    if (cleaned.contains('/') || cleaned.contains('?')) {
      return '代理地址格式应为 host:port（如 127.0.0.1:7890）';
    }
    final idx = cleaned.lastIndexOf(':');
    if (idx <= 0 || idx >= cleaned.length - 1) {
      return '代理地址格式应为 host:port（如 127.0.0.1:7890）';
    }
    final port = int.tryParse(cleaned.substring(idx + 1));
    if (port == null || port < 1 || port > 65535) {
      return '代理端口号须在 1 ~ 65535 之间';
    }
    return null;
  }

  Future<void> _saveAiConfig() async {
    final baseUrl = _aiBaseUrlCtrl.text.trim();
    final model = _aiModelCtrl.text.trim();
    if (baseUrl.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('请填写 OpenAI 兼容 Base URL')),
      );
      return;
    }
    final urlErr = _validateHttpUrl(baseUrl, fieldName: 'AI Base URL');
    if (urlErr != null) {
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(urlErr)));
      return;
    }
    if (model.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('请填写模型名称（Model ID）')),
      );
      return;
    }

    final s = ref.read(settingsProvider);
    await ref.read(settingsProvider.notifier).update(
          (cur) => cur.copyWith(
            aiBaseUrl: baseUrl,
            aiModel: model,
          ),
        );
    final key = _aiKeyCtrl.text.trim();
    final store = ref.read(secureStoreProvider);
    if (key.isEmpty) {
      await store.delete(SecureKeys.aiApiKey(s.aiPresetId));
    } else {
      await store.write(SecureKeys.aiApiKey(s.aiPresetId), key);
    }
    if (mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('AI 配置已加密保存至系统安全存储')),
      );
    }
  }

  Future<bool> _saveNetworkConfig({bool showToast = true}) async {
    final feedUrl = _feedUrlCtrl.text.trim();
    final imgProxy = _imgProxyCtrl.text.trim();
    final netProxy = _netProxyCtrl.text.trim();

    final feedErr = _validateHttpUrl(feedUrl, fieldName: '自定义静态数据源 URL');
    if (feedErr != null) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(feedErr)));
      }
      return false;
    }
    if (imgProxy.isNotEmpty) {
      final probe = imgProxy.replaceAll('{url}', 'https://example.com').replaceAll('{encoded_url}', 'https%3A%2F%2Fexample.com');
      final imgErr = _validateHttpUrl(probe, fieldName: '图片加速前缀模板');
      if (imgErr != null) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(imgErr)));
        }
        return false;
      }
    }
    final proxyErr = _validateProxyAddress(netProxy);
    if (proxyErr != null) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(proxyErr)));
      }
      return false;
    }

    await ref.read(settingsProvider.notifier).update(
          (cur) => cur.copyWith(
            customFeedUrl: feedUrl,
            imageProxyTemplate: imgProxy,
            customProxyAddress: netProxy,
          ),
        );
    ref.read(multiSourceFeedClientProvider).resetHealthCache();
    if (showToast && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('网络与数据源配置已生效')),
      );
    }
    return true;
  }

  Future<void> _pingSources() async {
    final valid = await _saveNetworkConfig(showToast: false);
    if (!valid || !mounted) return;
    setState(() => _pinging = true);
    try {
      final res = await ref.read(staticFeedApiProvider).pingAllSources();
      if (!mounted) return;
      setState(() {
        _pingResults = res;
        _pinging = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() => _pinging = false);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('测速失败：$e')),
      );
    }
  }

  Future<void> _confirmClearAllData() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('彻底清除全部本地数据？'),
        content: const Text(
          '将清除本地 SQLite 缓存、离线 README、私密笔记、收藏夹、行为画像、自定义频道以及加密保存的 GitHub Token 与 AI Key。此操作不可恢复。',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: ctx.palette.danger),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('确认彻底清除'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    await ref.read(appDatabaseProvider).clearAllLocalData();
    await ref.read(secureStoreProvider).deleteAll();
    await ref.read(settingsProvider.notifier).resetAll();
    await ref.read(authProvider.notifier).signOut();
    ref.read(multiSourceFeedClientProvider).resetHealthCache();
    ref.read(starredIdsProvider.notifier).refresh();
    ref.read(followedLoginsProvider.notifier).refresh();
    ref.read(readLaterIdsProvider.notifier).refresh();
    ref.read(rateLimitProvider.notifier).state = null;
    ref.invalidate(interestProfileProvider);
    ref.invalidate(customChannelsProvider);

    const defaults = AppSettings();
    _feedUrlCtrl.text = defaults.customFeedUrl;
    _imgProxyCtrl.text = defaults.imageProxyTemplate;
    _netProxyCtrl.text = defaults.customProxyAddress;
    _aiBaseUrlCtrl.text = defaults.aiBaseUrl;
    _aiModelCtrl.text = defaults.aiModel;
    _aiKeyCtrl.clear();

    if (mounted) {
      setState(() {
        _offlineBytes = 0;
        _pingResults = {};
        _draggingBudget = null;
      });
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('已彻底清除全部本地数据与凭证')),
      );
    }
  }

  Future<void> _exportBackupJson() async {
    final jsonText = await GitWanBackupService.exportBackupJson(
      db: ref.read(appDatabaseProvider),
      settings: ref.read(settingsProvider),
    );
    final date = DateTime.now().toIso8601String().substring(0, 10);
    await _shareExportFile(
      content: jsonText,
      fileName: 'gitwan-backup-$date.json',
      mimeType: 'application/json',
      subject: 'GitWan 本地数据备份 JSON',
      successToast: '已导出备份文件 gitwan-backup-$date.json（不含 Token 与 AI Key，可导入 Web 版）',
      fallbackToast: '系统分享不可用，已复制备份 JSON 到剪贴板（可导入 Web 版）',
    );
  }

  Future<void> _exportNotesMarkdown() async {
    final md = await GitWanBackupService.exportNotesAsMarkdown(
      db: ref.read(appDatabaseProvider),
    );
    final date = DateTime.now().toIso8601String().substring(0, 10);
    await _shareExportFile(
      content: md,
      fileName: 'gitwan-notes-$date.md',
      mimeType: 'text/markdown',
      subject: 'GitWan 开源笔记与收藏夹 Markdown',
      successToast: '已导出 Markdown 文件 gitwan-notes-$date.md',
      fallbackToast: '系统分享不可用，已复制 Markdown 笔记与收藏夹到剪贴板',
    );
  }

  Future<void> _shareExportFile({
    required String content,
    required String fileName,
    required String mimeType,
    required String subject,
    required String successToast,
    required String fallbackToast,
  }) async {
    try {
      final result = await Share.shareXFiles(
        [
          XFile.fromData(
            Uint8List.fromList(utf8.encode(content)),
            name: fileName,
            mimeType: mimeType,
          ),
        ],
        subject: subject,
      );
      if (result.status == ShareResultStatus.unavailable) {
        throw StateError('Share unavailable on this platform');
      }
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(successToast)),
        );
      }
    } catch (_) {
      await Clipboard.setData(ClipboardData(text: content));
      try {
        await Share.share(content, subject: subject);
      } catch (_) {}
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(fallbackToast)),
        );
      }
    }
  }

  bool _isPrivateLanHttpUrl(String raw) {
    final uri = Uri.tryParse(raw.trim());
    if (uri == null || uri.scheme != 'http' || uri.host.isEmpty) return false;
    final host = uri.host.toLowerCase();
    if (host == '10.0.2.2' || host == '127.0.0.1' || host == 'localhost' || host == '::1') {
      return true;
    }
    final parts = host.split('.');
    if (parts.length != 4) return false;
    final octets = <int>[];
    for (final p in parts) {
      final n = int.tryParse(p);
      if (n == null || n < 0 || n > 255) return false;
      octets.add(n);
    }
    return octets[0] == 10 ||
        (octets[0] == 192 && octets[1] == 168) ||
        (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31);
  }

  Widget _buildAndroidHttpHint(String rawUrl, GitWanPalette palette) {
    if (defaultTargetPlatform != TargetPlatform.android) return const SizedBox.shrink();
    if (!_isPrivateLanHttpUrl(rawUrl)) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(Icons.info_outline_rounded, size: 14, color: palette.warning),
          const SizedBox(width: 5),
          Expanded(
            child: Text(
              'Android 9+ 默认拦截明文 HTTP 局域网/本机地址（如 http://192.168.x.x）。模拟器访问宿主机可改用 http://10.0.2.2；真机连接本地 AI/数据源若失败，请改用 HTTPS 隧道。',
              style: TextStyle(fontSize: 11, color: palette.warning, height: 1.4),
            ),
          ),
        ],
      ),
    );
  }

  Future<void> _showImportBackupSheet() async {
    final ctrl = TextEditingController();
    final raw = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(16, 4, 16, MediaQuery.of(ctx).viewInsets.bottom + 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('导入本地备份 JSON', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800)),
            const SizedBox(height: 6),
            Text(
              '支持导入由 GitWan Web 版或本客户端导出的 version: 1 JSON 备份（不会覆盖或导入任何密钥）。',
              style: TextStyle(fontSize: 12, color: ctx.palette.inkMuted),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: ctrl,
              minLines: 5,
              maxLines: 10,
              decoration: const InputDecoration(
                hintText: '粘贴完整的 GitWan 备份 JSON…',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                OutlinedButton.icon(
                  onPressed: () async {
                    final clip = await Clipboard.getData(Clipboard.kTextPlain);
                    if (clip?.text != null && clip!.text!.trim().isNotEmpty) {
                      ctrl.text = clip.text!;
                    }
                  },
                  icon: const Icon(Icons.paste_rounded, size: 16),
                  label: const Text('从剪贴板粘贴'),
                ),
                const Spacer(),
                FilledButton(
                  onPressed: () => Navigator.pop(ctx, ctrl.text),
                  child: const Text('校验并导入'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
    ctrl.dispose();
    if (raw == null || raw.trim().isEmpty || !mounted) return;

    try {
      final summary = await GitWanBackupService.importBackupJson(
        rawJson: raw,
        db: ref.read(appDatabaseProvider),
        settingsNotifier: ref.read(settingsProvider.notifier),
      );
      ref.read(readLaterIdsProvider.notifier).refresh();
      ref.read(followedLoginsProvider.notifier).refresh();
      ref.read(starredIdsProvider.notifier).refresh();
      ref.read(hiddenRepoIdsProvider.notifier).refresh();
      ref.read(multiSourceFeedClientProvider).resetHealthCache();
      ref.invalidate(customChannelsProvider);
      ref.invalidate(interestProfileProvider);
      final updatedSettings = ref.read(settingsProvider);
      _feedUrlCtrl.text = updatedSettings.customFeedUrl;
      _imgProxyCtrl.text = updatedSettings.imageProxyTemplate;
      _aiBaseUrlCtrl.text = updatedSettings.aiBaseUrl;
      _aiModelCtrl.text = updatedSettings.aiModel;
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              '导入成功：${summary.collections} 个收藏夹、${summary.notes} 篇笔记、${summary.readLater} 条稍后读、${summary.customChannels} 个自定义频道、${summary.starredIds} 条 Star、${summary.repoTags} 个仓库标签',
            ),
          ),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('导入失败：$e')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final settings = ref.watch(settingsProvider);
    final usedToday = settings.effectiveUsedTokensToday;
    final displayBudget = _draggingBudget ?? settings.aiDailyTokenBudget;
    final budgetRatio = displayBudget <= 0
        ? 0.0
        : (usedToday / displayBudget).clamp(0.0, 1.0);

    return Scaffold(
      appBar: AppBar(title: const Text('设置')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(14, 10, 14, 40),
        children: [
          // 1. Theme & Reading Preferences
          _SectionHeader(title: '外观与阅读体验'),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('应用主题（三套极客视觉）', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 8),
                  SegmentedButton<AppThemeKind>(
                    showSelectedIcon: false,
                    segments: AppThemeKind.values
                        .map(
                          (k) => ButtonSegment(
                            value: k,
                            label: Text(k.label, maxLines: 1, overflow: TextOverflow.ellipsis),
                          ),
                        )
                        .toList(),
                    selected: {settings.appTheme},
                    onSelectionChanged: (sel) => ref
                        .read(settingsProvider.notifier)
                        .update((s) => s.copyWith(appTheme: sel.first)),
                  ),
                  const SizedBox(height: 12),
                  const Text('README 沉浸阅读器默认主题', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 8),
                  SegmentedButton<AppThemeKind>(
                    showSelectedIcon: false,
                    segments: AppThemeKind.values
                        .map(
                          (k) => ButtonSegment(
                            value: k,
                            label: Text(k.label, maxLines: 1, overflow: TextOverflow.ellipsis),
                          ),
                        )
                        .toList(),
                    selected: {settings.readerTheme},
                    onSelectionChanged: (sel) => ref
                        .read(settingsProvider.notifier)
                        .update((s) => s.copyWith(readerTheme: sel.first)),
                  ),
                  const SizedBox(height: 8),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: const Text('优先展示仓库自带中文 README', style: TextStyle(fontSize: 13.5)),
                    subtitle: const Text('自动探测 README_zh.md / README_CN.md，0 Token 消耗', style: TextStyle(fontSize: 11.5)),
                    value: settings.preferChineseReadme,
                    onChanged: (v) => ref
                        .read(settingsProvider.notifier)
                        .update((s) => s.copyWith(preferChineseReadme: v)),
                  ),
                ],
              ),
            ),
          ),

          // 2. Multi-Model OpenAI-Compatible AI Center
          _SectionHeader(title: 'AI 模型配置中心（直连无 CORS · 密文存储）'),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: AiProviderPreset.presets.map((preset) {
                      final active = settings.aiPresetId == preset.id;
                      return ChoiceChip(
                        label: Text(preset.name, style: const TextStyle(fontSize: 12)),
                        selected: active,
                        onSelected: (_) async {
                          await ref.read(settingsProvider.notifier).update(
                                (s) => s.copyWith(
                                  aiPresetId: preset.id,
                                  aiBaseUrl: preset.baseUrl,
                                  aiModel: preset.defaultModel,
                                ),
                              );
                          _aiBaseUrlCtrl.text = preset.baseUrl;
                          _aiModelCtrl.text = preset.defaultModel;
                          await _loadAiKey(preset.id);
                        },
                      );
                    }).toList(),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _aiBaseUrlCtrl,
                    onChanged: (_) => setState(() {}),
                    decoration: const InputDecoration(
                      labelText: 'OpenAI 兼容 Base URL',
                      isDense: true,
                    ),
                  ),
                  _buildAndroidHttpHint(_aiBaseUrlCtrl.text, palette),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _aiModelCtrl,
                    decoration: const InputDecoration(
                      labelText: '模型名称（Model ID）',
                      isDense: true,
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _aiKeyCtrl,
                    obscureText: _obscureAiKey,
                    decoration: InputDecoration(
                      labelText: settings.aiPresetId == 'ollama'
                          ? 'API Key（本地 Ollama 可留空）'
                          : 'API Key（通过系统安全存储加密）',
                      isDense: true,
                      suffixIcon: IconButton(
                        icon: Icon(
                          _obscureAiKey ? Icons.visibility_outlined : Icons.visibility_off_outlined,
                          size: 18,
                        ),
                        onPressed: () => setState(() => _obscureAiKey = !_obscureAiKey),
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          '今日 Token 用量：$usedToday / $displayBudget',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 12, color: palette.inkSecondary),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 5),
                  LinearProgressIndicator(
                    value: budgetRatio,
                    minHeight: 5,
                    borderRadius: BorderRadius.circular(99),
                  ),
                  Slider(
                    min: 10000,
                    max: 500000,
                    divisions: 49,
                    label: '$displayBudget Tokens/日',
                    value: displayBudget.toDouble().clamp(10000, 500000),
                    onChanged: (v) => setState(() => _draggingBudget = v.round()),
                    onChangeEnd: (v) {
                      final nextBudget = v.round();
                      setState(() => _draggingBudget = null);
                      ref
                          .read(settingsProvider.notifier)
                          .update((s) => s.copyWith(aiDailyTokenBudget: nextBudget));
                    },
                  ),
                  Align(
                    alignment: Alignment.centerRight,
                    child: FilledButton.icon(
                      onPressed: _saveAiConfig,
                      icon: const Icon(Icons.lock_outline_rounded, size: 16),
                      label: const Text('加密保存 AI 配置'),
                    ),
                  ),
                ],
              ),
            ),
          ),

          // 3. Network Acceleration & Zero-Compile Fork Data Source
          _SectionHeader(title: '数据源（零编译 Fork 支持）与网络加速'),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Fork 仓库跑通 Actions 后，在此填入你的 GitHub Pages 或 jsDelivr 地址即可免编译独享私人日报：',
                    style: TextStyle(fontSize: 12, color: palette.inkMuted),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _feedUrlCtrl,
                    onChanged: (_) => setState(() {}),
                    decoration: const InputDecoration(
                      labelText: '自定义静态数据源 URL（留空走官方多源回退）',
                      hintText: 'https://<your-name>.github.io/gitwan',
                      isDense: true,
                    ),
                  ),
                  _buildAndroidHttpHint(_feedUrlCtrl.text, palette),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _imgProxyCtrl,
                    decoration: const InputDecoration(
                      labelText: '图片加速前缀模板（可选）',
                      hintText: 'https://your-proxy/{url}',
                      isDense: true,
                    ),
                  ),
                  const SizedBox(height: 10),
                  TextField(
                    controller: _netProxyCtrl,
                    decoration: const InputDecoration(
                      labelText: '应用内 HTTP 代理（留空自动遵循系统代理）',
                      hintText: '127.0.0.1:7890',
                      isDense: true,
                    ),
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      OutlinedButton.icon(
                        onPressed: _pinging ? null : _pingSources,
                        icon: _pinging
                            ? const SizedBox(
                                width: 14,
                                height: 14,
                                child: CircularProgressIndicator(strokeWidth: 2),
                              )
                            : const Icon(Icons.speed_rounded, size: 16),
                        label: const Text('多源测速'),
                      ),
                      const Spacer(),
                      FilledButton(
                        onPressed: _saveNetworkConfig,
                        child: const Text('保存网络配置'),
                      ),
                    ],
                  ),
                  if (_pingResults.isNotEmpty) ...[
                    const SizedBox(height: 10),
                    ..._pingResults.entries.map(
                      (e) => Padding(
                        padding: const EdgeInsets.only(bottom: 4),
                        child: Row(
                          children: [
                            Icon(
                              e.value != null ? Icons.check_circle_rounded : Icons.cancel_rounded,
                              size: 14,
                              color: e.value != null ? palette.success : palette.danger,
                            ),
                            const SizedBox(width: 6),
                            Expanded(
                              child: Text(
                                e.key,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 11, fontFamily: 'monospace', color: palette.inkSecondary),
                              ),
                            ),
                            Text(
                              e.value != null ? '${e.value} ms' : '不可达',
                              style: TextStyle(
                                fontSize: 11,
                                fontWeight: FontWeight.w700,
                                color: e.value != null ? palette.success : palette.danger,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),

          // 4. Privacy & Data Management
          _SectionHeader(title: '隐私与本地数据控制'),
          Card(
            child: Column(
              children: [
                SwitchListTile(
                  title: const Text('本地行为兴趣推荐', style: TextStyle(fontSize: 13.5)),
                  subtitle: const Text('关闭后停止写入本地行为事件（不上传任何云端服务器）', style: TextStyle(fontSize: 11.5)),
                  value: settings.trackingEnabled,
                  onChanged: (v) => ref
                      .read(settingsProvider.notifier)
                      .update((s) => s.copyWith(trackingEnabled: v)),
                ),
                const Divider(height: 1),
                SwitchListTile(
                  title: const Text('关注作者同步到 GitHub Following', style: TextStyle(fontSize: 13.5)),
                  subtitle: const Text('关闭后仅保存在本机 SQLite，不影响 GitHub 账号', style: TextStyle(fontSize: 11.5)),
                  value: settings.followSyncToGithub,
                  onChanged: (v) => ref
                      .read(settingsProvider.notifier)
                      .update((s) => s.copyWith(followSyncToGithub: v)),
                ),
                const Divider(height: 1),
                ListTile(
                  leading: const Icon(Icons.cleaning_services_outlined),
                  title: const Text('清理离线 README 缓存'),
                  subtitle: Text('当前占用 ${(_offlineBytes / 1024).toStringAsFixed(1)} KB'),
                  onTap: () async {
                    final messenger = ScaffoldMessenger.of(context);
                    await ref.read(appDatabaseProvider).clearOfflineReadmes();
                    if (mounted) {
                      setState(() => _offlineBytes = 0);
                      messenger.showSnackBar(
                        const SnackBar(content: Text('已清理全部离线 README 缓存')),
                      );
                    }
                  },
                ),
                const Divider(height: 1),
                ListTile(
                  leading: const Icon(Icons.backup_outlined),
                  title: const Text('导出本地数据备份 JSON（互通 Web 版）'),
                  subtitle: const Text('包含收藏夹、稍后读、私密笔记与自定义频道，严格不含密钥'),
                  onTap: _exportBackupJson,
                ),
                const Divider(height: 1),
                ListTile(
                  leading: const Icon(Icons.restore_page_outlined),
                  title: const Text('导入本地数据备份 JSON'),
                  subtitle: const Text('从 Web 版或旧设备恢复收藏、笔记与频道配置'),
                  onTap: _showImportBackupSheet,
                ),
                const Divider(height: 1),
                ListTile(
                  leading: const Icon(Icons.description_outlined),
                  title: const Text('导出笔记与收藏夹为 Markdown'),
                  subtitle: const Text('兼容 Obsidian / Notion 知识库归档'),
                  onTap: _exportNotesMarkdown,
                ),
                const Divider(height: 1),
                ListTile(
                  leading: Icon(Icons.delete_forever_rounded, color: palette.danger),
                  title: Text('一键彻底清除全部本地数据', style: TextStyle(color: palette.danger, fontWeight: FontWeight.w700)),
                  subtitle: const Text('清空 SQLite、偏好设置与所有加密 Token/Key'),
                  onTap: _confirmClearAllData,
                ),
              ],
            ),
          ),

          // 5. About
          _SectionHeader(title: '关于 GitWan'),
          Card(
            child: ListTile(
              leading: const AppLogoMark(size: 40),
              title: const Text('${AppConfig.appName}（${AppConfig.appChineseName}） v${AppConfig.appVersion}'),
              subtitle: const Text('开源跨平台极客发现与沉浸阅读 App · 检查 GitHub Release 更新'),
              trailing: const Icon(Icons.open_in_new_rounded, size: 18),
              onTap: () async {
                final uri = Uri.parse('${AppConfig.githubRepoUrl}/releases');
                await launchUrl(uri, mode: LaunchMode.externalApplication);
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _SectionHeader extends StatelessWidget {
  final String title;
  const _SectionHeader({required this.title});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 16, 4, 8),
      child: Text(
        title,
        style: TextStyle(
          fontSize: 12.5,
          fontWeight: FontWeight.w800,
          color: context.palette.inkMuted,
        ),
      ),
    );
  }
}
