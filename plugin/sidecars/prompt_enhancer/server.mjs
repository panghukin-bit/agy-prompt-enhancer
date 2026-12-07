/**
 * 提示词增强插件 Sidecar 主入口
 * 负责启动后台 CDP 注入器、侧栏 Web UI 服务、模型调用与文件变更自动重载
 */

import { existsSync, readdirSync, statSync, watch } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startCdpInjector } from './cdp_injector.mjs';
import { createLogStore, enhancePromptText, testConnection } from './llm_client.mjs';
import { DEFAULT_SYSTEM_PROMPT } from './prompts.mjs';
import { createSettingsStore, KEEP_SECRET_SENTINEL, PROVIDER_PRESETS, QUICK_TEMPLATES } from './settings.mjs';
import { createSidebarHtml } from './sidebar_ui.mjs';
import { createVersionChecker } from './version_check.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const settingsStore = createSettingsStore();
const logStore = createLogStore(50);
const versionChecker = createVersionChecker();

/**
 * 安装 EPIPE 与未捕获异常保护，防止宿主关闭管道导致 Sidecar 异常崩溃
 */
function installProcessGuards(proc = process) {
  const isEpipe = err => err?.code === 'EPIPE';
  for (const stream of [proc.stdout, proc.stderr]) {
    stream?.on?.('error', err => {
      if (!isEpipe(err)) throw err;
    });
  }
  const onFatal = (err) => {
    if (isEpipe(err)) return;
    try { console.error('[agy-prompt-enhancer] fatal:', err); } catch {}
    proc.exit(1);
  };
  proc.on('uncaughtException', onFatal);
  proc.on('unhandledRejection', onFatal);
}

/**
 * 合并临时覆写配置（用于在未点击“保存”前支持测试连接与试测沙盒）
 */
function mergeTempConfig(base, override) {
  if (!override || typeof override !== 'object') return base;
  const provider = Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, override.provider)
    ? override.provider
    : base.provider;
  const savedKey = base.providerProfiles?.[provider]?.apiKey ?? (provider === base.provider ? base.apiKey : '');
  const apiKey = typeof override.apiKey === 'string' && override.apiKey !== KEEP_SECRET_SENTINEL
    ? override.apiKey.trim()
    : savedKey;
  return {
    ...base,
    ...override,
    provider,
    apiKey,
  };
}

/**
 * 统一执行增强并写入日志
 */
async function handleEnhance({ text, signal, overrideConfig }) {
  const base = settingsStore.read();
  const config = mergeTempConfig(base, overrideConfig);
  const res = await enhancePromptText({ text, config, signal });
  logStore.add({
    provider: config.provider,
    model: config.model,
    ok: res.ok,
    code: res.code,
    durationMs: res.durationMs,
    inputChars: String(text || '').trim().length,
    outputChars: res.text ? res.text.length : 0,
    error: res.error || '',
  });
  return res;
}

/**
 * 监听 .mjs 代码文件实际内容变更，防止宿主周期性触碰 sidecar.json 引发每小时误重启
 */
function snapshotMjsFiles(dir) {
  const map = new Map();
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue;
      const st = statSync(join(dir, entry.name), { throwIfNoEntry: false });
      if (st) map.set(entry.name, `${st.size}:${Math.trunc(st.mtimeMs)}`);
    }
  } catch {}
  return map;
}

function mapsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const [k, v] of a.entries()) {
    if (b.get(k) !== v) return false;
  }
  return true;
}

function startSelfReloadWatcher(dir, onChange) {
  let timer = null;
  let watcher = null;
  let baseline = snapshotMjsFiles(dir);
  const updateMarker = join(dir, '..', '..', '.update-in-progress');

  const evaluateChanges = (triggerName) => {
    if (existsSync(updateMarker)) {
      timer = setTimeout(() => evaluateChanges(triggerName), 400);
      return;
    }
    const current = snapshotMjsFiles(dir);
    if (!mapsEqual(baseline, current)) {
      baseline = current;
      onChange(`code changed: ${triggerName}`);
    }
  };

  try {
    watcher = watch(dir, { persistent: false }, (_eventType, filename) => {
      if (!filename || !filename.endsWith('.mjs')) return;
      clearTimeout(timer);
      timer = setTimeout(() => evaluateChanges(filename), 450);
    });
  } catch {
    return () => {};
  }
  return () => {
    clearTimeout(timer);
    try { watcher?.close(); } catch {}
  };
}

/**
 * 启动 Sidecar Web UI 服务（用于右侧扩展栏配置面板）
 */
async function startWebPanel(injector) {
  if (!process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || !process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim()) {
    console.warn('[agy-prompt-enhancer] 未提供 SIDECAR_WEB_PORT 或 UI_TOKEN，跳过侧栏 UI 启动');
    return null;
  }

  const { SidecarApp } = await import('sidecar_sdk');
  const app = new SidecarApp();
  const html = createSidebarHtml();

  app.page('/', () => html);
  app.page('/ui.html', () => html);

  app.api('/api/status', () => ({
    ok: true,
    settings: settingsStore.toPublicView(),
    cdp: injector.status(),
    version: versionChecker.getCachedState(),
    presets: PROVIDER_PRESETS,
    quickTemplates: QUICK_TEMPLATES,
    defaultSystemPrompt: DEFAULT_SYSTEM_PROMPT,
    logs: logStore.list(),
  }), 'POST');

  app.api('/api/version', async (data) => {
    return versionChecker.check({ force: Boolean(data?.force) });
  }, 'POST');

  app.api('/api/config', async (data) => {
    const next = settingsStore.update(data || {});
    await injector.pushConfig();
    return {
      ok: true,
      settings: settingsStore.toPublicView(next),
      cdp: injector.status(),
    };
  }, 'POST');

  app.api('/api/test', async (data) => {
    const config = mergeTempConfig(settingsStore.read(), data);
    const res = await testConnection({ config });
    logStore.add({
      provider: config.provider,
      model: config.model,
      ok: res.ok,
      code: res.code || (res.ok ? 'test_ok' : 'llm_error'),
      durationMs: res.durationMs,
      inputChars: 18,
      outputChars: res.reply ? res.reply.length : 0,
      error: res.error || '',
    });
    return res;
  }, 'POST');

  app.api('/api/enhance', async (data) => {
    return handleEnhance({
      text: data?.text,
      overrideConfig: data?.overrideConfig,
    });
  }, 'POST');

  app.api('/api/logs', (data) => {
    if (data?.clear) logStore.clear();
    return { ok: true, logs: logStore.list() };
  }, 'POST');

  await app.run();
  console.log('[agy-prompt-enhancer] Sidecar Web UI 已就绪');
  return app;
}

const isMain = process.argv[1] && join(process.argv[1]) === join(fileURLToPath(import.meta.url));
if (isMain) {
  installProcessGuards(process);

  const injector = startCdpInjector({
    getSettings: () => settingsStore.read(),
    onEnhance: ({ text, signal }) => handleEnhance({ text, signal }),
  });

  let stopping = false;
  const shutdown = async (reason) => {
    if (stopping) return;
    stopping = true;
    stopWatch();
    console.log('[agy-prompt-enhancer] 正在关闭:', reason);
    try { await injector.stop(); }
    finally { process.exit(0); }
  };

  const stopWatch = startSelfReloadWatcher(__dirname, (why) => {
    void shutdown(why);
  });

  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.once(sig, () => void shutdown(sig));
  }

  await startWebPanel(injector);
}
