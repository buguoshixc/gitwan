# GitWan OAuth Worker（Cloudflare Workers）

用于为 **GitWan Web 版**（静态托管于 GitHub Pages）安全地完成标准 GitHub Web OAuth `code -> access_token` 交换。
零外部依赖，既可通过 `wrangler` 一键部署，也可直接将 `src/index.js` 粘贴到 Cloudflare 控制台。

## 接口一览

| 方法与路径 | 说明 |
| --- | --- |
| `GET /health` | 健康检查，返回 `clientIdConfigured`、`secretConfigured` 与公开 `clientId` |
| `GET /api/github/config` | 返回当前 Worker 配置的公开 `clientId` |
| `POST /api/github/exchange` | 校验 `Origin` 与 `redirect_uri` 白名单后，向 GitHub 交换 `access_token` |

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
   - `GITHUB_CLIENT_SECRET`（加密 Secret）：你的 OAuth App Client Secret
   - `ALLOWED_ORIGINS`（明文 Variable）：允许的前端 Origin，多个用逗号分隔，例如 `https://buguoshixc.github.io`
   - `ALLOW_LOCAL_DEV`（可选 Variable）：本地调试时设为 `true`

---

## 3. 配置到 GitWan Web 版

### 方式 A：全局默认生效（GitHub Actions 自动注入，推荐）

在你的 GitHub 仓库进入 **Settings → Secrets and variables → Actions → Variables**，新建 Repository Variable：

- `VITE_OAUTH_WORKER_URL` = `https://gitwan-oauth-worker.<your-subdomain>.workers.dev`
- `VITE_GITHUB_OAUTH_CLIENT_ID`（可选，默认从 Worker 自动读取）

之后触发一次 `.github/workflows/deploy-web.yml` 即可让所有访问者直接一键 GitHub OAuth 登录。

### 方式 B：浏览器端临时/自定义覆盖

打开 GitWan Web 版 → **我的 → GitHub 账号卡片 → OAuth Worker 代理配置**，填入 Worker 地址并点击「测试连通」与「保存 OAuth 配置」即可立即生效。
