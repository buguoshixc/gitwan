# GitWan（极玩开源）

> **现代极客卡片风的跨平台开源项目发现与沉浸阅读平台（Web 在线版 · Flutter Android / iOS）**
>
> 🌐 **在线网页版（GitHub Pages）**：https://buguoshixc.github.io/gitwan/
>
> 融合“双列瀑布流的轻快逛街感”与“GitHub 开发者工具的实用深度”——零后端、零月费云端早报流水线，支持社区 **Fork 一键自建 & 免编译切换数据源**。

---

## ✨ 核心亮点

- **零成本云端内容池 + 近 3 日聚合 RSS 2.0 & Sitemap**：GitHub Actions 每日定时混合选品（Trending 日/周榜配额保护 + GitHub Search 7d/30d 新仓与反刷星/垃圾项目过滤 + 8 大技术栈均衡配额）与智能封面提纯（文档顺序扫描 + 屏蔽新型徽章/挂件/赞赏二维码并优先提权实拍截图与演示 GIF），支持配置任意 OpenAI 兼容模型（含推理模型 `<think>` 剥离与增量洗稿缓存省 60%+ Token）；未配置密钥或上游异常时自动熔断并降级为精炼元数据，绝不断更。产物推送至 orphan `data` 分支并同步生成带 MRSS 封面的 **RSS 2.0 每日早报源（`feed.xml`）** 与 `sitemap.xml`。
- **双端统一旗舰体验（Web 在线版 & Flutter Android / iOS v1.2）**：
  - **跨端项目对比台（Repo Compare）**：Web 与 Flutter 双端均支持 2~4 仓并排选型矩阵、SPDX 协议商用友好度评估、共同标签对比、一键复制 Markdown 对比表与按需 AI 选型决策建议；
  - **发现与筛选对齐**：双端共享 60 天滚动中文池，支持「智能推荐 / 24h 飙升 / Star 最高」全池排序、「仅看实拍封面」、动态语言筛选芯片与「不感兴趣」隐藏/恢复管理；Web 端提供搜索历史、快捷键（`Cmd/Ctrl+K`、`/`、`1-4`、`T`、`←→`、`?`）、`git clone` / `github.dev` / `DeepWiki` 直达、离线缓存空间管理与跨 Tab 状态同步；
  - **备份导入导出与安全加固**：双端兼容 v1 JSON 备份（自动剔除 Token / AI Key，支持合并/覆盖导入预览与全量偏好恢复）、Obsidian/Notion 兼容 Markdown 笔记导出、离线优先 PWA（Service Worker v3 缓存淘汰 + 完整 PNG/iOS 图标 + 断块自动恢复）与流式限流加固的 Cloudflare OAuth 代理。
- **精编每日开源早报**：14 天冷却去重（Star 翻倍豁免并标注 `🔥 热度再起`，含部分冷却兜底防断粮），含趋势速览、双端同步的「本期已读进度条」、8~12 张精编项目大卡、往期日历回溯，以及底部 **「一键离线缓存本期 README」**（自动跳过已缓存文档，地铁无网精读）。
- **两段式详情 + 原生 Markdown 沉浸阅读器**：
  - 图文详情页：多图轮播 + 手势缩放预览、真实 Star / Follow、本地稍后读 / 收藏夹（支持删除与移除）/ 私密笔记分离、一键复制 **「Agent 安装提示词」**；
  - 原生沉浸阅读器：自动探测仓库自带中文 README（`README_zh.md` / `README_CN.md` / 顶栏链接）一键切换、阅读进度条与页内章节关键词搜索、自动折叠 shields/DeepWiki/ProductHunt/skills.sh 等徽章、按亮暗主题解析 `<picture>` 与 `#gh-dark-mode-only`/`#gh-light-mode-only` 双图、相对路径自动补全 raw URL、20+ 语言语法高亮代码块一键复制、浮动 TOC 目录、浅色/深色/护眼羊皮纸三套阅读主题、点击大图预览、复杂 HTML 一键切 WebView 原文兜底。
- **双轨订阅与 GraphQL Release 雷达**：8 大高活跃技术栈自由订阅 + 自定义/AI 频道；底层用 **GitHub GraphQL `latestRelease` + 别名批量查询**（单次 40~50 仓，避免 nightly/canary 高频预发布仓库漏报）追踪「置顶核心仓 + 最近 Star 前 60 活跃仓」正式版发布，默认过滤 `prerelease`/`draft`，双端均支持未读计数提醒 / 仅看未读 / 全部标为已读、单仓静默与 AI 升级亮点提炼。
- **GitHub Device Flow + PAT 双登录**：零后端设备码登录 + PAT 兜底，游客免登录可完整浏览静态池；登录后展示 API 剩余配额、同步真实 Star/Following，所有凭证均经 Android Keystore / iOS Keychain 硬件加密存储。
- **4 大 OpenAI 兼容 AI 场景**：支持 DeepSeek / OpenAI / OpenRouter / 硅基流动 / 本地 Ollama 与任意自定义接口，内置每日 Token 预算控制、SSE 流式输出与系统提示词防注入声明：
  1. AI 自然语言探索；
  2. README 底部 AI 伴读抽屉（按章节切片提取 6,000~8,000 字省 Token + 单章节按需翻译）；
  3. Release 亮点提炼（新增特性 / 破坏性变更 / 升级建议，SQLite 本地缓存）；
  4. AI 生成自定义频道规则（严格 JSON 校验后永久本地生效）。
- **本地可解释兴趣画像**：7 天半衰期衰减 + 抗噪门槛（隐式深度阅读需 ≥2 个同类仓库），个人页透明展示每条兴趣证据并支持逐项移除/恢复、隐私开关与一键彻底清空。

---

## 🏗️ 系统架构

```mermaid
flowchart LR
  subgraph GH_CI["GitHub Actions（每日 06:30 UTC+8）"]
    F1["混合选品\nTrending + Search + 8 大栈"]
    F2["三层封面提取\nREADME 图 -> 自定义 Social -> Poster"]
    F3["批量洗稿 & RSS 生成\n自定义 LLM / 熔断降级"]
    F1 --> F2 --> F3
  end

  subgraph DATA["Orphan data 分支"]
    D1["manifest.json / feed.xml"]
    D2["daily/YYYY-MM-DD.json"]
    D3["channels/{stack}.json"]
    D4["feed/weeks/YYYY-Www.json"]
  end

  subgraph APP["GitWan Flutter App"]
    NET["Dio 多源回退\n自定义源 -> Pages -> jsDelivr"]
    DB["Drift SQLite\n离线缓存/收藏/笔记/行为画像"]
    SEC["FlutterSecureStorage\nGitHub Token & AI Key"]
    UI["4 Tab 瀑布流 & 原生沉浸阅读器"]
    NET --> DB --> UI
    SEC --> NET
  end

  F3 --> DATA --> NET
  APP <--> GH["GitHub REST & GraphQL API"]
  APP <--> LLM["用户自选 OpenAI 兼容模型"]
```

---

## 🚀 零成本 Fork 自建（甚至免编译复用官方 APK）

社区用户只需 3 步即可拥有完全属于自己的每日开源早报与技术栈内容池，**无需搭建 Flutter 环境、无需购买任何 API Key**：

1. **Fork 本仓库**到你的 GitHub 账号。
2. **启用 GitHub Actions 与 Pages**：
   - 在你的仓库 `Actions` 页面启用并手动触发一次 **Daily GitWan Data Pipeline**（零密钥配置即可生成每日早报 JSON 与 `feed.xml` RSS 源；如需 AI 中文精编洗稿，可在 `Settings → Secrets` 添加 `LLM_API_KEY`、`LLM_BASE_URL`、`LLM_MODEL`，例如 DeepSeek / OpenAI / OpenRouter 等兼容接口）；
   - 在 `Settings → Pages` 中将 Source 设为 **Deploy from a branch**，分支选择 `data`、目录选择 `/ (root)`。
3. **免编译切换数据源**：
   - 直接下载本仓库 [GitHub Releases](https://github.com/buguoshixc/gitwan/releases) 的官方 APK 安装；
   - 打开 App 进入 **「我的 → 设置 → 数据源」**，将自定义静态数据源填入 `https://<你的用户名>.github.io/gitwan`（或 `https://cdn.jsdelivr.net/gh/<你的用户名>/gitwan@data`），点「多源测速」即可立即生效！

---

## 🛠️ 本地开发与验证

### 1. 数据管线（`pipeline/`）

```bash
cd pipeline
npm install
npm run typecheck
npm test

# 本地试跑（默认自动降级，传入 GITHUB_TOKEN 提升 Search API 限额）
npm run run-pipeline -- --out-dir ./out
```

### 2. 网页版客户端（`web/`）

```bash
cd web
npm install
npm run dev      # 本地开发预览
npm test         # 运行 Vitest 单元测试
npm run build    # TypeScript 类型检查 + 生产构建（输出至 web/dist）
```

推送至 `main` 分支（修改 `web/**`）后，`.github/workflows/deploy-web.yml` 会自动测试、构建并将网页版与 `data` 分支 JSON / `feed.xml` 同源合并发布到 GitHub Pages（`https://<你的用户名>.github.io/gitwan/`），与 Android 客户端共用同一份静态数据源且互不干扰。

### 3. OAuth Token 代理（`oauth-worker/`）

```bash
cd oauth-worker
npm test         # 运行 Node 内置单元测试
npx wrangler deploy
```

### 4. Flutter 客户端（`app/`）

```bash
cd app
flutter pub get
dart run build_runner build
flutter analyze
flutter test

# 构建调试包 / 发布包
flutter build apk --debug
flutter build apk --release
```

可通过 `--dart-define` 在编译期自定义仓库与 OAuth Client ID：

```bash
flutter build apk --release \
  --dart-define=GITWAN_REPO_OWNER=your-name \
  --dart-define=GITWAN_REPO_NAME=gitwan \
  --dart-define=GITWAN_GITHUB_CLIENT_ID=your-oauth-client-id
```

---

## 🔐 安全与隐私原则

- 仓库中不包含任何真实 API Key、GitHub Token 或 Android 签名密钥。
- 本地签名 Keystore 请置于已被 `.gitignore` 忽略的 `.secrets/` 目录；GitHub Actions 自动发布签名包请配置以下 4 个 Secrets：
  - `ANDROID_KEYSTORE_BASE64`
  - `ANDROID_KEYSTORE_PASSWORD`
  - `ANDROID_KEY_ALIAS`
  - `ANDROID_KEY_PASSWORD`
- 客户端全部敏感凭证使用 `flutter_secure_storage`（Android Keystore / iOS Keychain）加密保存；全部用户行为画像与私密笔记仅存手机本地 SQLite。

---

## 📄 开源协议

MIT License. 详见设计蓝图 [DESIGN_BLUEPRINT.md](./DESIGN_BLUEPRINT.md)。
