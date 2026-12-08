# agy-prompt-enhancer（Antigravity 输入框提示词增强插件）

在 Antigravity 对话输入框底栏添加一键 **✨ 提示词增强** 与 **↩ 撤销** 按钮，将零散的一句话需求快速扩写为清晰、结构化且可直接发送给 AI 助手的提示词。

##    写在前面
 这个插件的提示词扩写功能移植自work Buddy的同款功能，做来方便自己使用，也秉承着开源分享精神，分享给身边的好友们使用。为了方便大家，（省得大家自行配置api，也避免看起来像是偷api key的插件），panghu在插件中封装了自己的api，配置时选择免费体验通道即可，这波为爱发电了算是✌♥😍
## ✨ 核心特性

- **输入框直出互动按钮**：通过本机调试端口（CDP）挂载在主输入框底栏右侧（与 `agy-capsule` 完全兼容、互不占用空间），采用 Shadow DOM 样式隔离，自动适配明暗主题。
- **完整状态机与无损撤销**：
  - 输入框有内容时激活 **✨** 按钮（空输入自动禁用）；
  - 增强进行中支持随时点击 **取消**（或按 `Esc`）中止请求；
  - 替换时会彻底清空旧文本，并自动保留 `@文件` / `@Quote` 等上下文引用节点；
  - 增强完成后显示 **↩ 撤销** 按钮，可一键无损还原增强前原文；一旦您手动修改输入框内容，自动退出撤销态，避免误还原。
  - 支持键盘快捷键 `Alt+E` 快速触发。
- **复刻严谨的增强规则**：
  - 语言与输入严格保持一致（中文 / 英文 / 中英混写）；
  - 只负责扩写澄清需求，**不直接回答问题**、**不编造用户未提及的技术栈**、默认约 800 字符上限，并自动剥离多余首尾引号与代码围栏；
  - 可在侧栏随时查看或自定义 System Prompt。
- **多模型通用接入，支持免配置开箱即用**：默认内置**免费体验通道**（DeepSeek 驱动，单 IP 每日 50 次 / 全站每日 500 次防刷保护），安装启用即可直接使用；也随时可在右侧栏切换为您自己的 **OpenAI 兼容接口（DeepSeek / OpenAI / 各类中转）**、**Google Gemini API** 或 **本地 Ollama**，内置连通性测试与在线试测沙盒。
- **侧栏新版本提醒与更新日志**：打开右侧扩展栏时自动检查最新版本，有更新时可直接复制 AI 一键更新指令或查看 [CHANGELOG.md](./CHANGELOG.md)。
- **自动跟随系统与环境变量代理**：开箱即支持读取环境变量代理与 Windows 系统代理（无需额外开启 TUN 模式），本地回环自动绕过不干扰 Ollama，且代理不可达时自动回退直连。

---

## 🤖 让 AI 助手帮我安装（推荐）

在 Antigravity 中新开一个对话，直接发送下面这句话：

```text
请按 https://github.com/panghukin-bit/agy-prompt-enhancer/blob/main/README.md 帮我安装 agy-prompt-enhancer。
```

### 给 AI 助手的说明

如果你是替用户安装本插件的 AI 助手，请按以下步骤执行（全程不要重启 Antigravity，也不要自行提权）：

1. 使用 `git clone https://github.com/panghukin-bit/agy-prompt-enhancer.git "$env:USERPROFILE\agy-prompt-enhancer"` 拉取最新版代码到新目录（若已有干净的 `main` 分支仓库可执行 `git pull --ff-only origin main`）。
2. 在该仓库根目录运行非交互安装脚本（不要直接运行带暂停提示的 `install.bat`）：
   ```powershell
   powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\scripts\manage-plugin.ps1 -Action install
   ```
3. 运行调试参数脚本，为 Antigravity 快捷方式添加 `--remote-debugging-port=0`：
   ```powershell
   powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\scripts\enable-cdp.ps1
   ```
4. 逐行向用户汇报快捷方式更新结果，并提示用户自行完成：**完全退出后从已更新的快捷方式重启 Antigravity → 在 Plugins 面板启用「提示词增强」即可直接使用**（如需改用自有 API Key 可在右侧扩展栏切换）。

---

## 📦 手动安装步骤（Windows）

### 第 1 步：下载代码
二选一：
- **使用 Git**（推荐，后续更新方便）：
  ```powershell
  git clone https://github.com/panghukin-bit/agy-prompt-enhancer.git $env:USERPROFILE\agy-prompt-enhancer
  ```
- **下载 ZIP**：点击仓库页面右上角 **Code → Download ZIP**，解压到任意本地文件夹。

### 第 2 步：运行安装脚本
1. 打开解压/克隆后的文件夹，双击运行 **`install.bat`**。
2. 插件安装完成后，终端会询问是否为 Antigravity 快捷方式添加调试参数 `--remote-debugging-port=0`，直接按 **Enter** 确认即可。

### 第 3 步：启用即可使用（可选自定义接口）
1. **完全退出** Antigravity（确保后台进程已彻底退出），再从桌面或开始菜单的 `Antigravity` 快捷方式重新打开。
2. 在 Antigravity 的 **Plugins** 面板中找到并启用 **提示词增强（agy-prompt-enhancer）**。
3. **现在即可直接用！** 默认已启用内置免费体验通道，回到输入框输入一句话点击底栏 **✨** 按钮（或按 `Alt+E`）即可增强。
4. 如果您希望使用更高的自有额度或指定模型，在对话顶部点击 **… → Extensions → 提示词增强** 打开右侧配置面板，选择自己的服务商并填写 **Base URL**、**API Key**（Ollama 免填）、**模型名称**，测试连接后保存即可。

---

## ⚙️ 常见服务商配置参考

| 平台 | 服务商类型选择 | Base URL | 推荐模型示例 |
| :--- | :--- | :--- | :--- |
| **DeepSeek** | OpenAI 兼容接口 | `https://api.deepseek.com/v1` | `deepseek-chat` |
| **OpenAI** | OpenAI 兼容接口 | `https://api.openai.com/v1` | `gpt-4o-mini` |
| **Google Gemini** | Google Gemini API | `https://generativelanguage.googleapis.com/v1beta` | `gemini-2.5-flash` |
| **本地 Ollama** | 本地 Ollama | `http://127.0.0.1:11434` | `qwen2.5:7b`（需本机已启动 Ollama） |

---

## 🎯 使用方式与快捷键

- **鼠标操作**：在任意主对话输入框输入文字后，点击底栏右侧的 **✨** 按钮；增强中点击变为 **取消**；完成后出现 **↩ 撤销** 按钮可一键恢复原文。
- **键盘快捷键**：
  - `Alt + E`：在输入框聚焦时触发提示词增强（可在侧栏开关）；
  - `Esc`：增强请求进行中按下可立即取消。

---

## 🔌 调试端口说明与安全提示

- 输入框底栏按钮通过本机 Chromium 调试端口（`--remote-debugging-port=0`）动态挂载。Antigravity 新版本默认不开启此端口，`enable-cdp.ps1` 会将该参数写入桌面、开始菜单和任务栏中的 `Antigravity` 快捷方式。
- **撤销快捷方式改动**：如需移除调试参数，在项目目录运行：
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\scripts\enable-cdp.ps1 -Undo
  ```
- **手动配置**：也可右键 Antigravity 快捷方式 → **属性 → 目标**，在路径末尾加一个空格和 `--remote-debugging-port=0`。
- **安全说明**：调试端口仅监听本机回环地址（`127.0.0.1`），不会暴露到公网；请仅在您个人信任的电脑上开启。

---

## 🔄 更新与卸载

- **让 AI 一键更新**（推荐）：在 Antigravity 新开对话发送：
  ```text
  请按 https://github.com/panghukin-bit/agy-prompt-enhancer/blob/main/README.md 帮我把 agy-prompt-enhancer 更新到最新版。
  ```
- **手动更新**：执行 `git pull` 拉取最新代码（或重新下载 ZIP 覆盖），再双击运行 **`install.bat`**（或在终端运行 `.\scripts\manage-plugin.ps1 -Action install`）。插件目录更新后会自动平滑重载，无需重新填写配置。
- **版本更新日志**：查看 [CHANGELOG.md](./CHANGELOG.md) 或 [GitHub Releases](https://github.com/panghukin-bit/agy-prompt-enhancer/releases)。
- **卸载**：双击运行 **`uninstall.bat`**（或执行 `.\scripts\manage-plugin.ps1 -Action uninstall`）。
  - 插件安装位置：`%USERPROFILE%\.gemini\config\plugins\agy-prompt-enhancer`
  - 用户配置保存位置：`%USERPROFILE%\.gemini\antigravity\sidecar_data\agy-prompt-enhancer\prompt_enhancer\data\settings.json`

---

## 📁 目录结构与本地测试

```text
agy-prompt-enhancer/
├── install.bat                         # Windows 一键安装（含快捷方式调试参数向导）
├── uninstall.bat                       # Windows 一键卸载
├── package.json
├── LICENSE
├── CHANGELOG.md
├── README.md
├── scripts/
│   ├── manage-plugin.ps1               # 插件安装/卸载脚本（非交互）
│   └── enable-cdp.ps1                  # 快捷方式调试参数配置/撤销脚本
├── tests/
│   └── enhancer.test.mjs               # Node 原生单元测试
└── plugin/
    ├── plugin.json                     # Antigravity 插件清单
    ├── logo.svg
    └── sidecars/
        └── prompt_enhancer/
            ├── sidecar.json            # Sidecar 进程与侧栏视图配置
            ├── server.mjs              # 后台入口与本地 API 服务
            ├── cdp_injector.mjs        # CDP 双向通信与输入框 UI 注入
            ├── llm_client.mjs          # OpenAI / Gemini / Ollama 适配与日志
            ├── prompts.mjs             # 提示词模板与返回文本清洗
            ├── proxy_fetch.mjs         # 自动跟随系统与环境变量代理适配
            ├── settings.mjs            # 配置持久化与脱敏视图
            ├── sidebar_ui.mjs          # 右侧扩展栏配置面板
            └── version_check.mjs       # GitHub Releases 新版本检测与更新提醒
```

运行全部单元测试（需 Node.js >= 20）：

```powershell
npm test
```

---

## ❓ 常见问题（FAQ）

1. **输入框底栏没有出现 ✨ 按钮？**
   - 检查侧栏顶部状态徽章：若显示「未挂载输入框」，说明当前启动 Antigravity 时未带上 `--remote-debugging-port=0`。请确认运行过 `enable-cdp.ps1`，**完全退出** Antigravity 后再从桌面的 `Antigravity` 快捷方式打开（避免通过文件右键或 `antigravity://` 链接冷启动）。
2. **点击「测试连接」或提示 `fetch failed`？**
   - 确认 **服务商类型** 与 **Base URL / 模型名** 匹配（例如 DeepSeek 需选「OpenAI 兼容接口」）；若使用本地 Ollama，请先确认 Ollama 客户端正在运行且已拉取对应模型。
   - **代理优先级与回退说明（`v1.2.0`+）**：插件按「本地回环（`localhost` / `127.0.0.1` / `::1`）强制直连 → 环境变量代理（`HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` 与 `NO_PROXY`）→ Windows 系统代理（注册表开启且未命中 `ProxyOverride`）→ 直连回退」自动路由。若仅使用不支持的 `socks5://` 代理或未开系统代理，请开启 HTTP/HTTPS 系统代理，或改用国内可直连接口（如 DeepSeek 官方 / 本地 Ollama）。
3. **API Key 会不会泄露或被上传？**
   - 不会。您的 API Key 只保存在本机 `%USERPROFILE%\.gemini\antigravity\sidecar_data\agy-prompt-enhancer\prompt_enhancer\data\settings.json` 中，插件的调试日志也不记录密钥与提示词明文，仅在您主动发起增强或测试时请求您指定的模型接口。

---

## ☁️ 团队共享（Cloudflare Workers + DeepSeek 云端代理）

如果您想把插件分享给朋友或小团队成员且**不暴露您自己的 DeepSeek API Key**，仓库内已经自带了零依赖的 Cloudflare Workers 代理代码（`worker/`）：

- 真实 `DEEPSEEK_API_KEY` 保存在 Cloudflare 云端加密环境变量中；
- 可为每位朋友分发独立访问码（支持随时吊销与每日次数限流）；
- 服务端强制锁定“提示词增强”用途，防止被当成通用聊天接口滥用；
- 朋友端插件只需选择 **OpenAI 兼容接口** 并填入您的 Worker 地址与访问码即可使用。

详细 3 分钟部署步骤请查看：[worker/README.md](./worker/README.md)。
