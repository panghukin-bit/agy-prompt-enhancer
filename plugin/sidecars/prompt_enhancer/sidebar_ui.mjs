/**
 * 侧栏配置与试测面板 HTML 生成模块
 * 通过 <script src="/preload.js"></script> 与后台 Sidecar 通信并同步宿主主题变量
 */

export function createSidebarHtml() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>提示词增强</title>
<script src="/preload.js"></script>
<style>
  :root {
    --bg: var(--background, #111318);
    --fg: var(--foreground, #eceff4);
    --card-bg: var(--card, #181b22);
    --muted-bg: var(--muted, #222631);
    --muted-fg: var(--muted-foreground, #9aa4b2);
    --border-col: var(--border, rgba(148, 163, 184, 0.2));
    --accent: #818cf8;
    --accent-hover: #6366f1;
    --ok: #22c55e;
    --warn: #f59e0b;
    --err: #ef4444;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 12px;
    background: var(--bg);
    color: var(--fg);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
    font-size: 13px;
    line-height: 1.5;
  }
  .container {
    display: flex;
    flex-direction: column;
    gap: 12px;
    max-width: 720px;
    margin: 0 auto;
  }
  .card {
    background: var(--card-bg);
    border: 1px solid var(--border-col);
    border-radius: 12px;
    padding: 12px 14px;
  }
  .header-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .title-box {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .title-box h1 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
  }
  .badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 500;
    border: 1px solid var(--border-col);
    background: var(--muted-bg);
    color: var(--muted-fg);
  }
  .badge.ok {
    color: var(--ok);
    border-color: rgba(34, 197, 94, 0.35);
    background: rgba(34, 197, 94, 0.1);
  }
  .badge.warn {
    color: var(--warn);
    border-color: rgba(245, 158, 11, 0.35);
    background: rgba(245, 158, 11, 0.1);
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
  }
  .hint {
    margin: 6px 0 0;
    color: var(--muted-fg);
    font-size: 12px;
  }
  .section-title {
    margin: 0 0 10px;
    font-size: 13px;
    font-weight: 600;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 10px;
  }
  .chip {
    padding: 4px 9px;
    border-radius: 999px;
    border: 1px solid var(--border-col);
    background: var(--muted-bg);
    color: var(--fg);
    font-size: 11.5px;
    cursor: pointer;
    transition: border-color 140ms ease, background 140ms ease;
  }
  .chip:hover {
    border-color: var(--accent);
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-bottom: 10px;
  }
  .field:last-child { margin-bottom: 0; }
  .field label {
    font-size: 12px;
    color: var(--muted-fg);
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .row-2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  input[type="text"],
  input[type="password"],
  input[type="number"],
  select,
  textarea {
    width: 100%;
    padding: 7px 10px;
    border-radius: 8px;
    border: 1px solid var(--border-col);
    background: var(--bg);
    color: var(--fg);
    font: inherit;
    font-size: 12.5px;
    outline: none;
  }
  input:focus, select:focus, textarea:focus {
    border-color: var(--accent);
  }
  textarea {
    resize: vertical;
    min-height: 76px;
    line-height: 1.45;
  }
  .input-group {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    padding: 7px 12px;
    border-radius: 8px;
    border: 1px solid var(--border-col);
    background: var(--muted-bg);
    color: var(--fg);
    font: inherit;
    font-size: 12.5px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
  }
  .btn:hover:not(:disabled) { border-color: var(--accent); }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-primary {
    background: var(--accent);
    border-color: var(--accent);
    color: #ffffff;
  }
  .btn-primary:hover:not(:disabled) {
    background: var(--accent-hover);
    border-color: var(--accent-hover);
  }
  .btn-sm {
    padding: 4px 9px;
    font-size: 11.5px;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 4px;
  }
  .switch-line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 0;
  }
  .status-msg {
    font-size: 12px;
    margin-top: 8px;
    padding: 7px 10px;
    border-radius: 8px;
    background: var(--muted-bg);
    display: none;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .status-msg.show { display: block; }
  .status-msg.ok { color: var(--ok); border: 1px solid rgba(34, 197, 94, 0.35); }
  .status-msg.err { color: var(--err); border: 1px solid rgba(239, 68, 68, 0.35); }
  details summary {
    cursor: pointer;
    font-weight: 600;
    font-size: 13px;
    user-select: none;
    list-style: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  details summary::after {
    content: "▾";
    color: var(--muted-fg);
  }
  details[open] summary::after { content: "▴"; }
  details .details-body { margin-top: 10px; }
  .log-item {
    padding: 6px 8px;
    border-radius: 7px;
    background: var(--bg);
    border: 1px solid var(--border-col);
    font-size: 11.5px;
    margin-bottom: 6px;
  }
  .log-top {
    display: flex;
    justify-content: space-between;
    gap: 6px;
    margin-bottom: 2px;
  }
  .code-ok { color: var(--ok); font-weight: 600; }
  .code-err { color: var(--err); font-weight: 600; }
  .ver-badge {
    font-size: 11px;
    color: var(--muted-fg);
    padding: 1px 6px;
    border-radius: 6px;
    border: 1px solid var(--border-col);
    background: var(--bg);
  }
  .update-card {
    display: none;
    border-color: rgba(129, 140, 248, 0.55);
    background: linear-gradient(135deg, rgba(129, 140, 248, 0.12), rgba(56, 189, 248, 0.06));
  }
  .update-card.show { display: block; }
  .update-notes {
    margin: 6px 0 8px;
    padding: 7px 9px;
    border-radius: 7px;
    background: var(--bg);
    border: 1px solid var(--border-col);
    font-size: 11.5px;
    color: var(--muted-fg);
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 150px;
    overflow-y: auto;
  }
  a.btn { text-decoration: none; }
</style>
</head>
<body>
<div class="container">
  <div class="card">
    <div class="header-row">
      <div class="title-box">
        <h1>✨ 提示词增强</h1>
        <span id="version-badge" class="ver-badge">v1.1.0</span>
        <span id="cdp-badge" class="badge"><span class="dot"></span>检测中…</span>
      </div>
      <div style="display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <button id="check-update-btn" type="button" class="btn btn-sm">检查更新</button>
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:12px;">
          <input id="enabled-toggle" type="checkbox" />
          <span>在输入框显示按钮</span>
        </label>
      </div>
    </div>
    <p id="cdp-hint" class="hint">在输入框输入提示词后，点击底栏 ✨ 按钮（或按 Alt+E）即可一键优化，支持随时取消与一键无损撤销。</p>
    <div id="version-msg" class="status-msg"></div>
  </div>

  <div id="update-banner" class="card update-card">
    <div class="section-title" style="margin-bottom:4px;">
      <span id="update-title">发现新版本</span>
      <span id="update-date" style="font-size:11px;color:var(--muted-fg);font-weight:400;"></span>
    </div>
    <div id="update-notes" class="update-notes"></div>
    <div class="actions" style="margin-top:0;">
      <button id="copy-update-cmd" type="button" class="btn btn-primary btn-sm">复制 AI 一键更新指令</button>
      <a id="open-release-link" class="btn btn-sm" href="https://github.com/panghukin-bit/agy-prompt-enhancer/releases" target="_blank" rel="noopener noreferrer">查看更新日志</a>
    </div>
    <div id="update-copy-msg" class="status-msg"></div>
  </div>

  <div class="card">
    <div class="section-title">
      <span>大模型接口配置</span>
      <span id="key-state" style="font-size:11.5px;color:var(--muted-fg);"></span>
    </div>

    <div class="chips" id="quick-chips"></div>

    <div class="field">
      <label for="provider">服务商类型</label>
      <select id="provider"></select>
    </div>

    <div id="public-cloud-banner" class="hint" style="display:none;margin:0 0 10px;padding:8px 10px;border-radius:8px;background:var(--bg);border:1px solid var(--border-col);">
      当前已启用内置<strong>免费体验通道</strong>（DeepSeek 驱动，单 IP 每日 50 次，开箱即用无需填写 API Key）。如需更高额度或指定模型，点击上方快捷标签即可随时切换为您自己的接口。
    </div>

    <div class="field" id="baseUrl-field">
      <label for="baseUrl">接口地址（Base URL）</label>
      <input id="baseUrl" type="text" placeholder="https://api.openai.com/v1" />
    </div>

    <div class="field" id="apiKey-field">
      <label for="apiKey">API Key <span id="apiKey-hint" style="font-size:11px;"></span></label>
      <div class="input-group">
        <input id="apiKey" type="password" placeholder="粘贴您的 API Key" autocomplete="off" />
        <button id="toggle-key-vis" type="button" class="btn btn-sm">显示</button>
      </div>
    </div>

    <div class="row-2">
      <div class="field" id="model-field">
        <label for="model">模型名称</label>
        <input id="model" type="text" placeholder="gpt-4o-mini" />
      </div>
      <div class="field">
        <label for="maxChars">增强字数上限（约字符）</label>
        <input id="maxChars" type="number" min="100" max="4000" step="50" />
      </div>
    </div>

    <div class="row-2">
      <div class="field">
        <label for="timeoutSec">请求超时（秒）</label>
        <input id="timeoutSec" type="number" min="5" max="300" step="5" />
      </div>
      <div class="field">
        <label for="temperature">随机度（Temperature）</label>
        <input id="temperature" type="number" min="0" max="1.5" step="0.1" />
      </div>
    </div>

    <div class="switch-line">
      <span style="font-size:12px;color:var(--muted-fg);">输入框聚焦时允许按 <code>Alt+E</code> 触发增强</span>
      <input id="shortcutEnabled" type="checkbox" />
    </div>

    <div class="actions">
      <button id="test-btn" type="button" class="btn">测试连接</button>
      <button id="save-btn" type="button" class="btn btn-primary">保存配置</button>
    </div>
    <div id="config-msg" class="status-msg"></div>
  </div>

  <div class="card">
    <details>
      <summary>增强提示词规则（复刻 WorkBuddy，可自定义）</summary>
      <div class="details-body">
        <p class="hint" style="margin-top:0;margin-bottom:8px;">留空将默认使用内置规则（语言严格一致、不回答只扩写、不推荐未提及技术栈）。</p>
        <textarea id="customSystemPrompt" rows="7" placeholder="留空则使用默认 System Prompt"></textarea>
        <div class="actions" style="margin-top:8px;">
          <button id="reset-prompt-btn" type="button" class="btn btn-sm">填充默认规则查看</button>
          <button id="clear-prompt-btn" type="button" class="btn btn-sm">恢复默认（清空自定义）</button>
        </div>
      </div>
    </details>
  </div>

  <div class="card">
    <div class="section-title"><span>在线试测增强效果</span></div>
    <div class="field">
      <textarea id="sandbox-input" rows="3" placeholder="输入一段简短的需求试试，例如：帮我写一个登录页面，要好看一点"></textarea>
    </div>
    <div class="actions">
      <button id="sandbox-run" type="button" class="btn btn-primary btn-sm">✨ 试测增强</button>
      <button id="sandbox-copy" type="button" class="btn btn-sm" disabled>复制结果</button>
    </div>
    <div class="field" style="margin-top:8px;">
      <textarea id="sandbox-output" rows="5" readonly placeholder="增强后的提示词将显示在这里…"></textarea>
    </div>
    <div id="sandbox-msg" class="status-msg"></div>
  </div>

  <div class="card">
    <details id="logs-details">
      <summary>最近调用日志（scope: enhancePrompt）</summary>
      <div class="details-body">
        <div class="actions" style="margin-top:0;margin-bottom:8px;">
          <button id="refresh-logs" type="button" class="btn btn-sm">刷新</button>
          <button id="clear-logs" type="button" class="btn btn-sm">清空</button>
        </div>
        <div id="logs-list" class="hint">暂无调用记录</div>
      </div>
    </details>
  </div>
</div>

<script>
(function() {
  const KEEP = '__KEEP__';
  const apiFetch = (path, body) => {
    if (window.sidecar && typeof window.sidecar.fetch === 'function') {
      return window.sidecar.fetch(path, {
        method: 'POST',
        body: JSON.stringify(body || {})
      }).then(async res => {
        const txt = await res.text();
        return txt ? JSON.parse(txt) : {};
      });
    }
    return fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(r => r.json());
  };

  const els = {
    versionBadge: document.getElementById('version-badge'),
    checkUpdateBtn: document.getElementById('check-update-btn'),
    versionMsg: document.getElementById('version-msg'),
    updateBanner: document.getElementById('update-banner'),
    updateTitle: document.getElementById('update-title'),
    updateDate: document.getElementById('update-date'),
    updateNotes: document.getElementById('update-notes'),
    copyUpdateCmd: document.getElementById('copy-update-cmd'),
    openReleaseLink: document.getElementById('open-release-link'),
    updateCopyMsg: document.getElementById('update-copy-msg'),
    cdpBadge: document.getElementById('cdp-badge'),
    cdpHint: document.getElementById('cdp-hint'),
    enabledToggle: document.getElementById('enabled-toggle'),
    quickChips: document.getElementById('quick-chips'),
    provider: document.getElementById('provider'),
    publicCloudBanner: document.getElementById('public-cloud-banner'),
    baseUrlField: document.getElementById('baseUrl-field'),
    baseUrl: document.getElementById('baseUrl'),
    apiKeyField: document.getElementById('apiKey-field'),
    apiKey: document.getElementById('apiKey'),
    apiKeyHint: document.getElementById('apiKey-hint'),
    keyState: document.getElementById('key-state'),
    toggleKeyVis: document.getElementById('toggle-key-vis'),
    modelField: document.getElementById('model-field'),
    model: document.getElementById('model'),
    maxChars: document.getElementById('maxChars'),
    timeoutSec: document.getElementById('timeoutSec'),
    temperature: document.getElementById('temperature'),
    shortcutEnabled: document.getElementById('shortcutEnabled'),
    testBtn: document.getElementById('test-btn'),
    saveBtn: document.getElementById('save-btn'),
    configMsg: document.getElementById('config-msg'),
    customSystemPrompt: document.getElementById('customSystemPrompt'),
    resetPromptBtn: document.getElementById('reset-prompt-btn'),
    clearPromptBtn: document.getElementById('clear-prompt-btn'),
    sandboxInput: document.getElementById('sandbox-input'),
    sandboxRun: document.getElementById('sandbox-run'),
    sandboxCopy: document.getElementById('sandbox-copy'),
    sandboxOutput: document.getElementById('sandbox-output'),
    sandboxMsg: document.getElementById('sandbox-msg'),
    logsDetails: document.getElementById('logs-details'),
    refreshLogs: document.getElementById('refresh-logs'),
    clearLogs: document.getElementById('clear-logs'),
    logsList: document.getElementById('logs-list'),
  };

  let stateCache = null;
  let keyDirty = false;

  function showMsg(el, text, ok) {
    el.textContent = text;
    el.className = 'status-msg show ' + (ok ? 'ok' : 'err');
  }
  function hideMsg(el) {
    el.className = 'status-msg';
  }

  let latestUpdatePrompt = '';
  function renderVersionInfo(ver, isManualCheck = false) {
    if (!ver) return;
    if (ver.currentVersion) {
      els.versionBadge.textContent = 'v' + ver.currentVersion;
    }
    latestUpdatePrompt = ver.updatePrompt || '';
    els.openReleaseLink.href = ver.htmlUrl || ver.releasesUrl || 'https://github.com/panghukin-bit/agy-prompt-enhancer/releases';

    if (ver.hasUpdate) {
      els.updateTitle.textContent = '发现新版本 v' + ver.latestVersion + '（当前 v' + ver.currentVersion + '）';
      els.updateDate.textContent = ver.publishedAt ? ver.publishedAt.slice(0, 10) : '';
      els.updateNotes.textContent = ver.notes || '包含问题修复与体验优化，点击右侧按钮查看完整更新日志。';
      els.updateBanner.classList.add('show');
      hideMsg(els.versionMsg);
      return;
    }

    els.updateBanner.classList.remove('show');
    if (isManualCheck) {
      if (ver.ok) {
        showMsg(els.versionMsg, '当前已是最新版本（v' + ver.currentVersion + '）', true);
      } else {
        showMsg(els.versionMsg, ver.error || '检查更新失败，请稍后重试', false);
      }
    }
  }

  function renderCdpStatus(cdp) {
    if (!cdp) return;
    if (cdp.state === 'ok') {
      els.cdpBadge.className = 'badge ok';
      els.cdpBadge.innerHTML = '<span class="dot"></span>已挂载到输入框 (' + cdp.mountedCount + ')';
      els.cdpHint.textContent = '在输入框输入提示词后，点击底栏 ✨ 按钮（或按 Alt+E）即可一键优化，支持随时取消与一键无损撤销。';
    } else {
      els.cdpBadge.className = 'badge warn';
      els.cdpBadge.innerHTML = '<span class="dot"></span>未挂载输入框 (' + cdp.state + ')';
      els.cdpHint.textContent = cdp.error || '未检测到调试端口，请通过带 --remote-debugging-port=0 的快捷方式启动 Antigravity。';
    }
  }

  function applyProviderFields(providerId) {
    if (!stateCache) return;
    const preset = stateCache.presets[providerId];
    const prof = stateCache.settings.providerProfiles?.[providerId] || {};
    const isManaged = Boolean(preset && preset.managed);
    els.baseUrl.value = prof.baseUrl || preset?.baseUrl || '';
    els.model.value = prof.model || preset?.model || '';
    keyDirty = false;
    els.apiKey.value = '';

    els.publicCloudBanner.style.display = isManaged ? 'block' : 'none';
    els.baseUrlField.style.display = isManaged ? 'none' : 'flex';
    els.modelField.style.display = isManaged ? 'none' : 'flex';

    if (isManaged) {
      els.apiKeyField.style.display = 'none';
      els.keyState.textContent = '免费体验通道已就绪';
    } else if (preset && !preset.needsKey) {
      els.apiKeyField.style.display = 'none';
      els.keyState.textContent = '本地服务免密钥';
    } else {
      els.apiKeyField.style.display = 'flex';
      if (prof.hasApiKey) {
        els.apiKey.placeholder = '已保存密钥（' + prof.apiKeyPreview + '），留空则沿用原密钥';
        els.apiKeyHint.textContent = '已配置';
        els.keyState.textContent = '密钥已保存';
      } else {
        els.apiKey.placeholder = '粘贴您的 API Key';
        els.apiKeyHint.textContent = '未配置';
        els.keyState.textContent = '尚未填写 API Key';
      }
    }
  }

  function renderLogs(logs) {
    if (!Array.isArray(logs) || logs.length === 0) {
      els.logsList.textContent = '暂无调用记录';
      return;
    }
    els.logsList.innerHTML = logs.map(item => {
      const time = (item.ts || '').replace('T', ' ').slice(0, 19);
      const cls = item.ok ? 'code-ok' : 'code-err';
      const label = item.ok ? '成功' : ('失败 [' + item.code + ']');
      const detail = item.ok
        ? ('输入 ' + item.inputChars + ' 字 → 输出 ' + item.outputChars + ' 字')
        : (item.error || '');
      return '<div class="log-item">'
        + '<div class="log-top"><span><strong>' + (item.provider || '') + '</strong> / ' + (item.model || '') + '</span>'
        + '<span class="' + cls + '">' + label + ' · ' + item.durationMs + 'ms</span></div>'
        + '<div style="color:var(--muted-fg)">' + time + (detail ? ' · ' + detail.replace(/</g, '&lt;') : '') + '</div>'
        + '</div>';
    }).join('');
  }

  function collectPayload() {
    const provider = els.provider.value;
    const payload = {
      enabled: els.enabledToggle.checked,
      provider,
      baseUrl: els.baseUrl.value.trim(),
      model: els.model.value.trim(),
      maxChars: Number(els.maxChars.value || 800),
      timeoutMs: Math.round(Number(els.timeoutSec.value || 60) * 1000),
      temperature: Number(els.temperature.value || 0.3),
      shortcutEnabled: els.shortcutEnabled.checked,
      customSystemPrompt: els.customSystemPrompt.value,
    };
    if (keyDirty || els.apiKey.value.trim()) {
      payload.apiKey = els.apiKey.value.trim();
    } else {
      payload.apiKey = KEEP;
    }
    return payload;
  }

  async function refreshStatus() {
    const data = await apiFetch('/api/status');
    stateCache = data;
    renderCdpStatus(data.cdp);
    els.enabledToggle.checked = Boolean(data.settings.enabled);
    els.shortcutEnabled.checked = Boolean(data.settings.shortcutEnabled);
    els.maxChars.value = data.settings.maxChars;
    els.timeoutSec.value = Math.round((data.settings.timeoutMs || 60000) / 1000);
    els.temperature.value = data.settings.temperature;
    els.customSystemPrompt.value = data.settings.customSystemPrompt || '';

    if (els.provider.options.length === 0) {
      for (const [id, p] of Object.entries(data.presets)) {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = p.label;
        els.provider.appendChild(opt);
      }
    }
    els.provider.value = data.settings.provider;

    if (els.quickChips.children.length === 0 && Array.isArray(data.quickTemplates)) {
      for (const tpl of data.quickTemplates) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chip';
        btn.textContent = tpl.label;
        btn.addEventListener('click', () => {
          els.provider.value = tpl.provider;
          applyProviderFields(tpl.provider);
          els.baseUrl.value = tpl.baseUrl;
          els.model.value = tpl.model;
          hideMsg(els.configMsg);
        });
        els.quickChips.appendChild(btn);
      }
    }

    applyProviderFields(data.settings.provider);
    renderLogs(data.logs);
    renderVersionInfo(data.version, false);
    apiFetch('/api/version', { force: false })
      .then(v => renderVersionInfo(v, false))
      .catch(() => {});
  }

  els.checkUpdateBtn.addEventListener('click', async () => {
    els.checkUpdateBtn.disabled = true;
    hideMsg(els.versionMsg);
    try {
      const ver = await apiFetch('/api/version', { force: true });
      renderVersionInfo(ver, true);
    } catch (err) {
      showMsg(els.versionMsg, '检查更新失败：' + (err?.message || err), false);
    } finally {
      els.checkUpdateBtn.disabled = false;
    }
  });

  els.copyUpdateCmd.addEventListener('click', async () => {
    if (!latestUpdatePrompt) return;
    try {
      await navigator.clipboard.writeText(latestUpdatePrompt);
      showMsg(els.updateCopyMsg, '已复制！在 Antigravity 新开对话粘贴发送即可更新。', true);
    } catch {
      showMsg(els.updateCopyMsg, '请手动复制并在对话发送： ' + latestUpdatePrompt, true);
    }
  });

  els.provider.addEventListener('change', () => {
    applyProviderFields(els.provider.value);
    hideMsg(els.configMsg);
  });
  els.apiKey.addEventListener('input', () => { keyDirty = true; });
  els.toggleKeyVis.addEventListener('click', () => {
    const isPwd = els.apiKey.type === 'password';
    els.apiKey.type = isPwd ? 'text' : 'password';
    els.toggleKeyVis.textContent = isPwd ? '隐藏' : '显示';
  });

  els.enabledToggle.addEventListener('change', async () => {
    const res = await apiFetch('/api/config', { enabled: els.enabledToggle.checked });
    if (res.settings) {
      stateCache.settings = res.settings;
      renderCdpStatus(res.cdp);
    }
  });

  els.saveBtn.addEventListener('click', async () => {
    els.saveBtn.disabled = true;
    try {
      const res = await apiFetch('/api/config', collectPayload());
      if (res.ok) {
        stateCache.settings = res.settings;
        renderCdpStatus(res.cdp);
        applyProviderFields(res.settings.provider);
        showMsg(els.configMsg, '配置已保存并同步到输入框。', true);
      } else {
        showMsg(els.configMsg, res.error || '保存失败', false);
      }
    } catch (err) {
      showMsg(els.configMsg, err.message || '保存失败', false);
    } finally {
      els.saveBtn.disabled = false;
    }
  });

  els.testBtn.addEventListener('click', async () => {
    els.testBtn.disabled = true;
    showMsg(els.configMsg, '正在发送测试请求…', true);
    try {
      const res = await apiFetch('/api/test', collectPayload());
      if (res.ok) {
        showMsg(els.configMsg, '连接成功（耗时 ' + res.durationMs + 'ms，模型回复：' + res.reply + '）', true);
      } else {
        showMsg(els.configMsg, '连接失败 [' + (res.code || 'error') + ']：' + (res.error || '未知错误'), false);
      }
    } catch (err) {
      showMsg(els.configMsg, err.message || '测试请求异常', false);
    } finally {
      els.testBtn.disabled = false;
    }
  });

  els.resetPromptBtn.addEventListener('click', () => {
    if (stateCache?.defaultSystemPrompt) {
      els.customSystemPrompt.value = stateCache.defaultSystemPrompt;
    }
  });
  els.clearPromptBtn.addEventListener('click', () => {
    els.customSystemPrompt.value = '';
  });

  els.sandboxRun.addEventListener('click', async () => {
    const text = els.sandboxInput.value.trim();
    if (!text) {
      showMsg(els.sandboxMsg, '请先输入一段需要试测的提示词', false);
      return;
    }
    els.sandboxRun.disabled = true;
    hideMsg(els.sandboxMsg);
    try {
      const res = await apiFetch('/api/enhance', { text, overrideConfig: collectPayload() });
      if (res.ok) {
        els.sandboxOutput.value = res.text;
        els.sandboxCopy.disabled = false;
        showMsg(els.sandboxMsg, '试测成功（耗时 ' + res.durationMs + 'ms）', true);
      } else {
        showMsg(els.sandboxMsg, '试测失败 [' + res.code + ']：' + res.error, false);
      }
      const logsRes = await apiFetch('/api/logs', {});
      renderLogs(logsRes.logs);
    } catch (err) {
      showMsg(els.sandboxMsg, err.message || '试测请求失败', false);
    } finally {
      els.sandboxRun.disabled = false;
    }
  });

  els.sandboxCopy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(els.sandboxOutput.value);
      showMsg(els.sandboxMsg, '已复制到剪贴板', true);
    } catch {
      els.sandboxOutput.select();
      document.execCommand('copy');
      showMsg(els.sandboxMsg, '已复制到剪贴板', true);
    }
  });

  els.refreshLogs.addEventListener('click', async () => {
    const res = await apiFetch('/api/logs', {});
    renderLogs(res.logs);
  });
  els.clearLogs.addEventListener('click', async () => {
    const res = await apiFetch('/api/logs', { clear: true });
    renderLogs(res.logs);
  });

  refreshStatus().catch(err => {
    showMsg(els.configMsg, '初始化面板失败：' + (err?.message || err), false);
  });
  setInterval(() => {
    apiFetch('/api/status').then(d => renderCdpStatus(d.cdp)).catch(() => {});
  }, 5000);
})();
</script>
</body>
</html>`;
}
