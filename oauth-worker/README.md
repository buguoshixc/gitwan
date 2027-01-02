# GitWan OAuth Worker（Cloudflare Workers）

用于为 **GitWan Web 版**（静态托管于 GitHub Pages）安全地完成标准 GitHub Web OAuth `code -> access_token` 交换，并提供零机密的 GitHub Device Flow CORS 代理。
零外部依赖，既可通过 `wrangler` 一键部署，也可直接将 `src/index.js` 粘贴到 Cloudflare 控制台。

## 接口一览

| 方法与路径 | 说明 |
| --- | --- |
| `GET / HEAD /health` | 健康检查，返回 `clientIdConfigured`、`secretConfigured` 与公开 `clientId` |
| `GET / HEAD /api/github/config` | 返回 `ok`、`clientId`、`oauthConfigured`、`deviceFlowSupported` |
| `POST /api/github/exchange` | 校验 `Origin`、`redirect_uri` 白名单、`code` 与 RFC 7636 `code_verifier` 后，向 GitHub 交换 `access_token`（兼容转发 GitHub App `expires_in`） |
| `POST /api/github/device/code` | Device Flow 代理：申请 `device_code` / `user_code`（仅需 `GITHUB_CLIENT_ID`，无需 `GITHUB_CLIENT_SECRET`） |
| `POST /api/github/device/token` | Device Flow 代理：轮询 `access_token`，返回令牌或安全轮询状态（`authorization_pending`、`slow_down`、`expired_token`、`access_denied`） |

所有 `POST` 接口共享同一套防护：

- `Origin` 白名单校验（默认 `https://buguoshixc.github.io`，可通过 `ALLOWED_ORIGINS` 配置）
- `Content-Type: application/json` 与 8192 字节请求体上限（流式读取，超限提前中止）
- 速率限制：优先使用 Cloudflare Rate Limiting binding `EXCHANGE_RATE_LIMITER`；未绑定时回退到隔离实例内存滑动窗口（默认每 IP 每 60 秒 30 次 POST，可通过 `RATE_LIMIT_PER_MINUTE` 调整，设为 `"0"` 关闭回退限流）。超限返回 `429 rate_limited` 与 `Retry-After: 60`
- 上游 GitHub 响应统一限流读取（最大 16 KiB），超限或非合法 JSON 返回 `502 bad_upstream_response`
- 全响应安全头：`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: DENY`、`Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`
- 结构化且不含机密的 JSON 审计日志：`exchange_ok`、`device_code_ok`、`origin_denied`、`rate_limited`、`worker_misconfigured` 等（绝不记录 `code`、`code_verifier`、`device_code`、`access_token`、`client_secret`）

### Device Flow 代理说明

- 两个 Device Flow 接口只需要配置 `GITHUB_CLIENT_ID`；即使未设置 `GITHUB_CLIENT_SECRET` 也可工作。
- `POST /api/github/device/code` 接受可选 `{ scope?, client_id? }`：`client_id` 默认取 `GITHUB_CLIENT_ID`，且配置了 `GITHUB_CLIENT_ID` 时只允许传入与之相同的值，避免 Worker 被滥用为第三方 OAuth App 的开放代理；`scope` 默认 `public_repo read:user`。
- `POST /api/github/device/token` 接受 `{ device_code }`，返回 `{ access_token, token_type, scope, expires_in? }`；轮询状态返回 `400` 与干净的 `{ error, error_description }` JSON。

---

## 1. 创建或配置 GitHub OAuth App

1. 打开 [GitHub Developer Settings → OAuth Apps](https://github.com/settings/developers)。
2. 填写应用信息：
   - **Homepage URL**: `https://buguoshixc.github.io/gitwan/`（或你的自定义域名）
   - **Authorization callback URL**: `https://buguoshixc.github.io/gitwan/`
3. 记录 **Client ID**，并点击 **Generate a new client secret** 保存 **Client Secret**。

> 如需本地开发调试（`http://localhost:5173/`），可再建一个开发用 OAuth App，或在 Worker 环境变量中设置 `ALLOW_LOCAL_DEV = "true"`。

---

## 2. 部署到 Cloudflare Workers

### 方式 A：命令行 `wrangler` 部署（推荐）

```bash
cd oauth-worker
npm install
npx wrangler login

# 写入机密 Client Secret（不会提交到仓库）
npx wrangler secret put GITHUB_CLIENT_SECRET

# 如为 Fork 自建，请先修改 wrangler.toml 中的 GITHUB_CLIENT_ID 与 ALLOWED_ORIGINS
npx wrangler deploy
```

部署成功后记录输出的 Worker 地址，例如：
`https://gitwan-oauth-worker.<your-subdomain>.workers.dev`

### 方式 B：Cloudflare Dashboard 直接粘贴部署

1. 登录 Cloudflare Dashboard → **Workers & Pages** → **Create** → **Create Worker**。
2. 将 `oauth-worker/src/index.js` 的全部内容粘贴到在线编辑器并部署。
3. 进入 Worker 的 **Settings → Variables and Secrets** 添加：
   - `GITHUB_CLIENT_ID`（明文 Variable）：你的 OAuth App Client ID
   - `GITHUB_CLIENT_SECRET`（加密 Secret，可选）：仅使用 Device Flow 时可不配置；使用 `/api/github/exchange` 时必须配置
   - `ALLOWED_ORIGINS`（明文 Variable）：允许的前端 Origin，多个用逗号分隔，例如 `https://buguoshixc.github.io`
   - `ALLOW_LOCAL_DEV`（可选 Variable）：本地调试时设为 `true`

### 可选：Cloudflare Rate Limiting binding 与可观测性

`wrangler.toml` 已启用 Observability 的日志（100% 采样）与 traces（10% 采样）。如需使用 Cloudflare 原生限流绑定，取消 `wrangler.toml` 末尾 `[[ratelimits]]`（`EXCHANGE_RATE_LIMITER`）的注释并按账号配置 `namespace_id`；不启用时 Worker 自动使用内存滑动窗口回退，免费账号零配置即可部署。

---

## 3. 配置到 GitWan Web 版

### 方式 A：全局默认生效（GitHub Actions 自动注入，推荐）

在你的 GitHub 仓库进入 **Settings → Secrets and variables → Actions → Variables**，新建 Repository Variable：

- `VITE_OAUTH_WORKER_URL` = `https://gitwan-oauth-worker.<your-subdomain>.workers.dev`
- `VITE_GITHUB_OAUTH_CLIENT_ID`（可选，默认从 Worker 自动读取）

之后触发一次 `.github/workflows/deploy-web.yml` 即可让所有访问者直接一键 GitHub OAuth 登录。

### 方式 B：浏览器端临时/自定义覆盖

打开 GitWan Web 版 → **我的 → GitHub 账号卡片 → OAuth Worker 代理配置**，填入 Worker 地址并点击「测试连通」与「保存 OAuth 配置」即可立即生效。
