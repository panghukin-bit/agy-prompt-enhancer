# 更新日志 (Changelog)

本项目所有重要版本变更与问题修复均记录在此文档中。

## [1.2.4] - 2026-12-10

### 新增
- **Cloudflare Worker `/version` 缓存接口与网页 302 双保险降级**：
  - 在 `worker/src/index.mjs` 新增免鉴权只读接口 `GET /version`，带 10 分钟内存与 KV 双层缓存，并在云端遇到 GitHub API 403 时自动降级解析普通网页 302 重定向；
  - 插件 `version_check.mjs` 改为优先走云端 `/version`，不可用时依次降级 GitHub 网页 `302` 重定向（不消耗匿名 API 60 次/小时额度）与 GitHub Releases API，彻底解决共享代理节点触发 403「GitHub API 访问受限」的问题。

### 优化
- **优化检查更新超时提示**：将检查更新单次超时放宽至 12 秒并在底层网络瞬时断连时自动重试 1 次，超时提示由 `Aborted` 改为清晰中文说明。
- **对齐 Worker 提示词长度约束**：将服务端 `LOCKED_SYSTEM_PROMPT` 字符上限同步对齐为 `600` 字符。

---

## [1.2.3] - 2026-12-10

### 优化
- **进一步精简侧边栏并固化默认推理参数**：
  - 移除侧栏中的「增强字数上限（约字符）」「请求超时（秒）」「随机度（Temperature）」三个配置项，仅保留接口配置、快捷键开关、测试连接与保存；
  - 在 `settings.mjs`、`prompts.mjs` 与 `llm_client.mjs` 中将这三项统一固定为 **600 字符上限**、**60 秒超时** 与 **0.3 随机度**（历史配置文件读入时也会自动规范为该固定值）。

---

## [1.2.2] - 2026-12-10

### 修复
- **彻底修复未开 TUN 仅开系统代理时 HTTPS 请求超时失败的问题**：
  - 修复 `proxy_fetch.mjs` 中 `sendHttpsViaConnectTunnel` 同时传递 `agent: false` 与 `createConnection` 导致 Node.js 创建新默认 Agent 并忽略自定义隧道套接字、进而在 `CONNECT` 建立后仍绕过代理直接向目标直连的兼容性缺陷；
  - 改为使用一次性专用 `https.Agent` 覆写 `createConnection` 强制绑定已建立的 `tlsSocket`，并在请求结束/中止时自动释放。
- **补充防回归测试**：新增校验 `HTTPS CONNECT 200` 后确实向代理隧道写入 TLS `ClientHello`（不绕过代理直连）的单元测试。

---

## [1.2.1] - 2026-12-08

### 优化
- **精简右侧扩展栏界面**：移除「增强提示词规则自定义」「在线试测增强效果」和「最近调用日志」三个区块，使侧栏聚焦于版本检测与大模型接口核心配置及连通性测试，界面更清爽简洁。

---

## [1.2.0] - 2026-12-08

### 新增
- **自动跟随 Windows 系统代理与环境变量代理**：
  - 所有大模型出站请求与 GitHub 新版本检查均统一经过零依赖代理适配层 `proxy_fetch.mjs`，无需开启 TUN 模式即可走 HTTP/HTTPS 代理或 `CONNECT` 隧道；
  - 明确代理优先级与回退机制：`localhost`/`127.0.0.1`/`::1` 本地回环强制直连（避免误代理本地 Ollama）→ 环境变量代理（`HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` 及 `NO_PROXY`）→ Windows 系统代理（自动读取 `Internet Settings` 注册表 `ProxyEnable` / `ProxyServer` / `ProxyOverride`，带 5 秒缓存）→ 原生直连回退（且在代理端口建连失败时自动回退直连）。

### 修复
- **解决普通系统代理环境下开箱即用报 `fetch failed` 的问题**：修复原生 Node.js `fetch()` 忽略 Windows 系统代理和环境变量代理导致免费体验通道、OpenAI、Gemini 及更新检测连接失败的问题。

---

## [1.1.0] - 2026-12-07

### 新增
- **侧栏新版本提醒与更新日志检查**：
  - 打开右侧扩展栏时静默检查 GitHub 最新 Release（带 12 小时缓存，支持点击「检查更新」手动刷新）；
  - 有新版本时显示更新横幅与更新日志摘要，并提供 **「复制 AI 一键更新指令」** 与 **「查看更新日志」** 按钮。
- **更新日志文档**：新增 [CHANGELOG.md](./CHANGELOG.md)。

### 修复
- **根治闲置后首次请求偶发 `fetch failed`**：外发请求显式使用 `Connection: close` 避免复用到已过期的长连接，并在底层网络瞬时断连时自动静默重试 1 次（同时在报错中补充真实错误原因码）。
- **修复 Sidecar 每小时无故重启**：重构热重载文件监听逻辑，只在实际 `.mjs` 源码文件大小或修改时间真正发生变化时重启，忽略宿主定时扫 `sidecar.json` 触发的伪变更事件。

---

## [1.0.0] - 2026-12-07

### 新增
- 首次发布 **agy-prompt-enhancer（提示词增强）** Antigravity 插件：
  - 输入框底栏挂载 **✨ 增强** 与 **↩ 撤销** 按钮（Shadow DOM 隔离，兼容 `agy-capsule`），支持 `Alt+E` 与 `Esc` 快捷键；
  - 原子清空替换 Lexical 编辑器内容并保留 `@文件` / `@Quote` 上下文引用，支持无损快照撤销；
  - 默认内置免配置**免费体验通道**（基于 Cloudflare Workers + DeepSeek 代理，单 IP 每日 50 次 + 全站每日 500 次限流）；
  - 支持自由切换 OpenAI 兼容接口、Google Gemini API 与本地 Ollama，带侧栏连通性测试与在线试测沙盒。
