/**
 * 插件配置存储模块
 * 负责读取、持久化各服务商（OpenAI 兼容 / Gemini API / Ollama）的配置与前端脱敏视图
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * 默认内置免费体验通道（经 Cloudflare Workers 代理，带防刷限流，开箱即用）
 */
export const PUBLIC_CLOUD_ENDPOINT = 'https://agy-enhance-proxy.panghukin.workers.dev/v1';
export const PUBLIC_CLOUD_TOKEN = 'agy-public-trial-v1';
export const PUBLIC_CLOUD_MODEL = 'deepseek-chat';

/**
 * 支持的大模型服务商默认预设
 */
export const PROVIDER_PRESETS = {
  public_cloud: {
    id: 'public_cloud',
    label: '免费体验通道（开箱即用，免配 Key）',
    baseUrl: PUBLIC_CLOUD_ENDPOINT,
    model: PUBLIC_CLOUD_MODEL,
    needsKey: false,
    managed: true,
  },
  openai: {
    id: 'openai',
    label: 'OpenAI 兼容接口（DeepSeek / OpenAI / 中转等）',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    needsKey: true,
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini API',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'gemini-2.5-flash',
    needsKey: true,
  },
  ollama: {
    id: 'ollama',
    label: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434',
    model: 'qwen2.5:7b',
    needsKey: false,
  },
};

/**
 * 常用服务商快捷模板（用于侧栏一键填充）
 */
export const QUICK_TEMPLATES = [
  { id: 'public_cloud', label: '✨ 免费体验', provider: 'public_cloud', baseUrl: PUBLIC_CLOUD_ENDPOINT, model: PUBLIC_CLOUD_MODEL },
  { id: 'deepseek', label: 'DeepSeek', provider: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'openai', label: 'OpenAI', provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'gemini', label: 'Gemini Flash', provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-2.5-flash' },
  { id: 'ollama', label: 'Ollama 本地', provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:7b' },
];

/**
 * 默认设置（默认启用内置免费体验通道，安装即可用）
 */
export const DEFAULT_SETTINGS = {
  enabled: true,
  provider: 'public_cloud',
  baseUrl: PUBLIC_CLOUD_ENDPOINT,
  apiKey: '',
  model: PUBLIC_CLOUD_MODEL,
  maxChars: 800,
  timeoutMs: 60000,
  temperature: 0.3,
  shortcutEnabled: true,
  customSystemPrompt: '',
  providerProfiles: {
    public_cloud: {
      baseUrl: PUBLIC_CLOUD_ENDPOINT,
      apiKey: '',
      model: PUBLIC_CLOUD_MODEL,
    },
    openai: {
      baseUrl: PROVIDER_PRESETS.openai.baseUrl,
      apiKey: '',
      model: PROVIDER_PRESETS.openai.model,
    },
    gemini: {
      baseUrl: PROVIDER_PRESETS.gemini.baseUrl,
      apiKey: '',
      model: PROVIDER_PRESETS.gemini.model,
    },
    ollama: {
      baseUrl: PROVIDER_PRESETS.ollama.baseUrl,
      apiKey: '',
      model: PROVIDER_PRESETS.ollama.model,
    },
  },
};

/**
 * 保留既有密钥的占位标记
 */
export const KEEP_SECRET_SENTINEL = '__KEEP__';

/**
 * 解析默认持久化数据目录
 * @returns {string}
 */
export function resolveDefaultDataDir() {
  if (process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR?.trim()) {
    return process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR.trim();
  }
  return join(homedir(), '.gemini', 'antigravity', 'sidecar_data', 'agy-prompt-enhancer', 'prompt_enhancer', 'data');
}

function clampNumber(val, min, max, fallback) {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function normalizeProvider(provider) {
  return Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, provider) ? provider : 'public_cloud';
}

function cloneDefaultProfiles() {
  return {
    public_cloud: { ...DEFAULT_SETTINGS.providerProfiles.public_cloud },
    openai: { ...DEFAULT_SETTINGS.providerProfiles.openai },
    gemini: { ...DEFAULT_SETTINGS.providerProfiles.gemini },
    ollama: { ...DEFAULT_SETTINGS.providerProfiles.ollama },
  };
}

/**
 * 脱敏预览密钥，避免在日志或非编辑展示时泄露完整 Key
 * @param {string} key
 * @returns {string}
 */
export function maskApiKey(key) {
  const raw = String(key || '').trim();
  if (!raw) return '';
  if (raw.length <= 8) return `${raw.slice(0, 2)}***${raw.slice(-2)}`;
  return `${raw.slice(0, 4)}****${raw.slice(-4)}`;
}

/**
 * 合并原始 JSON 与默认结构
 * @param {object} raw
 * @returns {object}
 */
function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const provider = normalizeProvider(src.provider);
  const profiles = cloneDefaultProfiles();

  if (src.providerProfiles && typeof src.providerProfiles === 'object') {
    for (const key of Object.keys(PROVIDER_PRESETS)) {
      const p = src.providerProfiles[key];
      if (p && typeof p === 'object') {
        profiles[key] = {
          baseUrl: typeof p.baseUrl === 'string' && p.baseUrl.trim() ? p.baseUrl.trim() : profiles[key].baseUrl,
          apiKey: typeof p.apiKey === 'string' ? p.apiKey.trim() : profiles[key].apiKey,
          model: typeof p.model === 'string' && p.model.trim() ? p.model.trim() : profiles[key].model,
        };
      }
    }
  }

  const activePreset = PROVIDER_PRESETS[provider];
  const activeProfile = profiles[provider];
  const isManaged = provider === 'public_cloud';
  const baseUrl = isManaged
    ? PUBLIC_CLOUD_ENDPOINT
    : (typeof src.baseUrl === 'string' && src.baseUrl.trim() ? src.baseUrl.trim() : (activeProfile.baseUrl || activePreset.baseUrl));
  const apiKey = isManaged
    ? ''
    : (typeof src.apiKey === 'string' ? src.apiKey.trim() : (activeProfile.apiKey || ''));
  const model = isManaged
    ? PUBLIC_CLOUD_MODEL
    : (typeof src.model === 'string' && src.model.trim() ? src.model.trim() : (activeProfile.model || activePreset.model));

  profiles.public_cloud = {
    baseUrl: PUBLIC_CLOUD_ENDPOINT,
    apiKey: '',
    model: PUBLIC_CLOUD_MODEL,
  };
  profiles[provider] = { baseUrl, apiKey, model };

  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : DEFAULT_SETTINGS.enabled,
    provider,
    baseUrl,
    apiKey,
    model,
    maxChars: Math.round(clampNumber(src.maxChars, 100, 4000, DEFAULT_SETTINGS.maxChars)),
    timeoutMs: Math.round(clampNumber(src.timeoutMs, 5000, 300000, DEFAULT_SETTINGS.timeoutMs)),
    temperature: Number(clampNumber(src.temperature, 0, 1.5, DEFAULT_SETTINGS.temperature).toFixed(2)),
    shortcutEnabled: typeof src.shortcutEnabled === 'boolean' ? src.shortcutEnabled : DEFAULT_SETTINGS.shortcutEnabled,
    customSystemPrompt: typeof src.customSystemPrompt === 'string' ? src.customSystemPrompt : '',
    providerProfiles: profiles,
  };
}

/**
 * 创建配置存储实例
 * @param {string} [dataDir]
 */
export function createSettingsStore(dataDir = resolveDefaultDataDir()) {
  const filePath = join(dataDir, 'settings.json');
  let cached = null;

  function read() {
    if (cached) return structuredClone(cached);
    try {
      if (existsSync(filePath)) {
        const parsed = JSON.parse(readFileSync(filePath, 'utf-8'));
        cached = normalizeSettings(parsed);
        return structuredClone(cached);
      }
    } catch {
      // 损坏时退回默认配置，防止 sidecar 崩溃
    }
    cached = normalizeSettings({});
    return structuredClone(cached);
  }

  function persist(next) {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(next, null, 2), 'utf-8');
    cached = next;
  }

  /**
   * 增量更新配置；切换 provider 时会自动记忆旧 provider 参数并加载目标 provider 已存参数
   * @param {object} patch
   * @returns {object}
   */
  function update(patch = {}) {
    const current = read();
    const input = patch && typeof patch === 'object' ? patch : {};
    const profiles = current.providerProfiles || cloneDefaultProfiles();

    // 先保存当前正在使用的服务商配置
    profiles[current.provider] = {
      baseUrl: current.baseUrl,
      apiKey: current.apiKey,
      model: current.model,
    };

    const nextProvider = input.provider !== undefined ? normalizeProvider(input.provider) : current.provider;
    const switchedProvider = nextProvider !== current.provider;
    const targetProfile = profiles[nextProvider] || PROVIDER_PRESETS[nextProvider];
    const isManaged = nextProvider === 'public_cloud';

    const resolvedBaseUrl = isManaged
      ? PUBLIC_CLOUD_ENDPOINT
      : (typeof input.baseUrl === 'string' && input.baseUrl.trim()
          ? input.baseUrl.trim()
          : (switchedProvider ? targetProfile.baseUrl : current.baseUrl));

    let resolvedApiKey = isManaged ? '' : (switchedProvider ? targetProfile.apiKey : current.apiKey);
    if (!isManaged && typeof input.apiKey === 'string' && input.apiKey !== KEEP_SECRET_SENTINEL) {
      resolvedApiKey = input.apiKey.trim();
    }

    const resolvedModel = isManaged
      ? PUBLIC_CLOUD_MODEL
      : (typeof input.model === 'string' && input.model.trim()
          ? input.model.trim()
          : (switchedProvider ? targetProfile.model : current.model));

    profiles[nextProvider] = {
      baseUrl: resolvedBaseUrl,
      apiKey: resolvedApiKey,
      model: resolvedModel,
    };

    const next = normalizeSettings({
      ...current,
      ...input,
      provider: nextProvider,
      baseUrl: resolvedBaseUrl,
      apiKey: resolvedApiKey,
      model: resolvedModel,
      providerProfiles: profiles,
    });

    persist(next);
    return structuredClone(next);
  }

  /**
   * 导出给侧栏 UI 的安全视图（隐藏明文 Key，仅提供已配置标记和脱敏摘要）
   * @param {object} [settings]
   * @returns {object}
   */
  function toPublicView(settings = read()) {
    const profileStatus = {};
    for (const [k, v] of Object.entries(settings.providerProfiles || {})) {
      profileStatus[k] = {
        baseUrl: v.baseUrl,
        model: v.model,
        hasApiKey: Boolean(v.apiKey),
        apiKeyPreview: maskApiKey(v.apiKey),
      };
    }
    return {
      enabled: settings.enabled,
      provider: settings.provider,
      baseUrl: settings.baseUrl,
      model: settings.model,
      hasApiKey: Boolean(settings.apiKey),
      apiKeyPreview: maskApiKey(settings.apiKey),
      maxChars: settings.maxChars,
      timeoutMs: settings.timeoutMs,
      temperature: settings.temperature,
      shortcutEnabled: settings.shortcutEnabled,
      customSystemPrompt: settings.customSystemPrompt,
      providerProfiles: profileStatus,
    };
  }

  return { filePath, read, update, toPublicView };
}
