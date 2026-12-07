# DeepSeek 云端代理部署指南（Cloudflare Workers）

通过这层免费的 Cloudflare Worker 代理，您可以把 **真实的 DeepSeek API Key** 安全存放在云端，只把 **代理地址 + 邀请码** 发给朋友或小团队成员：

- 插件客户端**无需改动任何代码**，直接选「OpenAI 兼容接口」就能连上；
- 真实 `DEEPSEEK_API_KEY` 不进客户端包、不进 GitHub、不落任何用户电脑；
- 服务端强制锁死 `deepseek-chat`、提示词增强 System Prompt 与长度/token 上限，防止被当成免费聊天 API 滥用；
- 可按个人分配不同邀请码，随时吊销，支持可选的每日调用次数限制。

---

## 方式一：纯网页操作（3 分钟上线，无需装命令行工具）

### 1. 创建 Worker
1. 登录 [dash.cloudflare.com](https://dash.cloudflare.com)（免费账号即可）。
2. 左侧进入 **Workers & Pages → Create → Create Worker**。
3. 名称填写 `agy-enhance-proxy`，先点击 **Deploy**，然后点击 **Edit code**。
4. 将本目录 [src/index.mjs](./src/index.mjs) 的**全部内容**复制粘贴覆盖编辑器内容，点击右上角 **Deploy**。

### 2. 配置 2 个加密密钥（Secrets）
回到 Worker 详情页，点击 **Settings → Variables and Secrets → Add**：

| 变量名 | 类型选择 | 填写内容 |
| :--- | :--- | :--- |
| `DEEPSEEK_API_KEY` | **Secret**（加密） | 您的真实 DeepSeek API Key（例如在 DeepSeek 开放平台创建的 Key） |
| `ACCESS_TOKENS` | **Secret**（加密） | 您自己编的访问邀请码，多人用英文逗号隔开，例如 `friend-01,team-02` |

> 可选：如需开启“公共体验通道”及调整防刷限制，可在同一处添加 **Text** 类型变量：
> - `PUBLIC_ACCESS_TOKEN`：公共体验码（例如 `agy-public-trial-v1`；留空或删除即可一键关闭公共体验通道）
> - `PUBLIC_DAILY_LIMIT_PER_IP`：公共通道单 IP 每日上限次数（默认 `50`）
> - `PUBLIC_DAILY_GLOBAL_LIMIT`：公共通道全站每日总熔断次数（默认 `500`）
> - `DAILY_LIMIT_PER_TOKEN`：私人 `ACCESS_TOKENS` 每日上限次数（默认 `50`）
> - `MAX_INPUT_CHARS`：单次输入最大字符数（默认 `3500`）

### 3. （可选）绑定免费 KV 开启按日限流
如果您希望严格限制每个邀请码每天最多调 50 次：
1. 在 Cloudflare 左侧进入 **Storage & Databases → KV**，新建一个命名空间（如 `AGY_RATE_LIMIT`）。
2. 回到 Worker 的 **Settings → Bindings → Add → KV Namespace**，Variable name 填 **`RATE_LIMIT_KV`**，选择刚刚建好的命名空间并保存。

---

## 方式二：使用 Wrangler 命令行一键部署

如果您电脑上有 Node.js，也可以在本 `worker/` 目录执行命令部署：

```powershell
cd worker

# 1. 登录 Cloudflare（首次运行会打开浏览器授权）
npx wrangler login

# 2. 部署 Worker 代码
npx wrangler deploy

# 3. 上传两个加密密钥（按提示粘贴即可）
npx wrangler secret put DEEPSEEK_API_KEY
npx wrangler secret put ACCESS_TOKENS
```

如需开启 KV 每日限流：
```powershell
npx wrangler kv namespace create RATE_LIMIT_KV
# 把输出的 id 填进 wrangler.toml 的 [[kv_namespaces]] 段落后，再执行一次 npx wrangler deploy
```

---

## 朋友端插件怎么填写？

部署完成后，Cloudflare 会分配一个域名（例如 `https://agy-enhance-proxy.你的子域.workers.dev`）。让朋友在 Antigravity 右侧扩展栏打开 **提示词增强** 面板：

- **服务商类型**：`OpenAI 兼容接口`
- **接口地址（Base URL）**：`https://agy-enhance-proxy.你的子域.workers.dev/v1`
- **API Key**：您分配给他的邀请码（例如 `friend-01`）
- **模型名称**：`deepseek-chat`
- 点击 **测试连接** → 显示成功 → 点击 **保存配置** 即可！

> **健康检查**：直接在浏览器打开 `https://agy-enhance-proxy.你的子域.workers.dev/health`，看到 `{"ok":true,"service":"agy-enhance-proxy","upstream":"deepseek"}` 即表示代理运行正常。

---

## 日常运维与双重保险建议

- **一键关停公共免费通道**：在 Cloudflare 后台把变量 `PUBLIC_ACCESS_TOKEN` 清空或删掉后重新部署/保存，即可立刻关闭公共体验入口，您自己和朋友的私人 `ACCESS_TOKENS` 不受影响。
- **停用某个人的权限**：到 Cloudflare 后台修改 `ACCESS_TOKENS` 把他的邀请码删掉即可，秒级生效。
- **预算双重保险**：建议同时在 DeepSeek 开放平台后台为该 Key 单独设置**月度消费限额**（比如 10 元），配合 KV 单 IP 每日 50 次 + 全站每日 500 次熔断做到万无一失。
