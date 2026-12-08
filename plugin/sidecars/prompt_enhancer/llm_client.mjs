/**
 * 多模型调用客户端、错误分类与日志记录模块
 * 零外部依赖，支持 OpenAI 兼容接口 / Google Gemini API / 本地 Ollama
 */

import { buildSystemPrompt, renderUserPrompt, stripWrappingQuotes } from './prompts.mjs';
import { proxyFetch } from './proxy_fetch.mjs';
import { PROVIDER_PRESETS, PUBLIC_CLOUD_ENDPOINT, PUBLIC_CLOUD_MODEL, PUBLIC_CLOUD_TOKEN } from './settings.mjs';

export const AGENT_NAME = 'enhance-prompt';
export const LOG_SCOPE = 'enhancePrompt';

/**
 * 规范化不同服务商的请求地址
 * @param {'openai'|'gemini'|'ollama'} provider
 * @param {string} baseUrl
 * @param {string} model
 * @returns {string}
 */
export function normalizeEndpointUrl(provider, baseUrl, model) {
  const effectiveBase = provider === 'public_cloud' ? PUBLIC_CLOUD_ENDPOINT : baseUrl;
  const trimmed = String(effectiveBase ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';

  if (provider === 'openai' || provider === 'public_cloud') {
    if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
    return `${trimmed}/chat/completions`;
  }

  if (provider === 'gemini') {
    if (/:generateContent$/i.test(trimmed)) return trimmed;
    const cleanModel = String(model ?? '').trim().replace(/^models\//, '');
    return `${trimmed}/models/${encodeURIComponent(cleanModel)}:generateContent`;
  }

  if (provider === 'ollama') {
    if (/\/api\/chat$/i.test(trimmed)) return trimmed;
    return `${trimmed}/api/chat`;
  }

  return trimmed;
}

/**
 * 从不同服务商响应 JSON 中提取纯文本内容
 * @param {'openai'|'gemini'|'ollama'} provider
 * @param {object} data
 * @returns {string}
 */
function extractReplyText(provider, data) {
  if (!data || typeof data !== 'object') return '';

  if (provider === 'openai' || provider === 'public_cloud') {
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .map(part => (typeof part === 'string' ? part : part?.text || ''))
        .join('');
    }
    return '';
  }

  if (provider === 'gemini') {
    const parts = data?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return '';
    return parts.map(part => (typeof part?.text === 'string' ? part.text : '')).join('');
  }

  if (provider === 'ollama') {
    return typeof data?.message?.content === 'string' ? data.message.content : '';
  }

  return '';
}

function extractApiErrorDetail(status, rawText) {
  let detail = '';
  try {
    const parsed = JSON.parse(rawText);
    detail = parsed?.error?.message || parsed?.message || parsed?.error || '';
    if (typeof detail !== 'string') detail = JSON.stringify(detail);
  } catch {
    detail = String(rawText || '').trim();
  }
  const clipped = detail.slice(0, 220);
  return clipped ? `HTTP ${status}: ${clipped}` : `HTTP ${status}`;
}

/**
 * 校验模型配置是否完整
 * @param {object} config
 * @returns {{ ok: boolean, code?: string, error?: string }}
 */
export function validateLlmConfig(config) {
  const provider = Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, config?.provider)
    ? config.provider
    : 'public_cloud';
  if (provider === 'public_cloud') {
    return { ok: true };
  }
  const preset = PROVIDER_PRESETS[provider];
  if (!String(config?.baseUrl ?? '').trim()) {
    return { ok: false, code: 'not_configured', error: '请先在右侧「提示词增强」面板填写接口地址（Base URL）' };
  }
  if (!String(config?.model ?? '').trim()) {
    return { ok: false, code: 'not_configured', error: '请先在右侧「提示词增强」面板填写模型名称' };
  }
  if (preset.needsKey && !String(config?.apiKey ?? '').trim()) {
    return { ok: false, code: 'not_configured', error: '请先在右侧「提示词增强」面板配置 API Key' };
  }
  return { ok: true };
}

/**
 * 发起单次文本补全请求（供增强与连通性测试复用）
 */
async function callCompletion({ systemPrompt, userPrompt, config, signal, fetchImpl = proxyFetch, timeoutOverrideMs }) {
  const provider = Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, config?.provider)
    ? config.provider
    : 'public_cloud';
  const effectiveModel = provider === 'public_cloud' ? PUBLIC_CLOUD_MODEL : String(config.model || '').trim();
  const effectiveBase = provider === 'public_cloud' ? PUBLIC_CLOUD_ENDPOINT : config.baseUrl;
  const effectiveKey = provider === 'public_cloud' ? PUBLIC_CLOUD_TOKEN : String(config.apiKey || '').trim();
  const url = normalizeEndpointUrl(provider, effectiveBase, effectiveModel);
  const timeoutMs = Number(timeoutOverrideMs || config.timeoutMs || 60000);
  const temperature = Number.isFinite(Number(config.temperature)) ? Number(config.temperature) : 0.3;

  const headers = {
    'Content-Type': 'application/json',
    Connection: 'close',
  };
  let body;

  if (provider === 'openai' || provider === 'public_cloud') {
    headers.Authorization = `Bearer ${effectiveKey}`;
    body = JSON.stringify({
      model: effectiveModel,
      messages: [
        ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
        { role: 'user', content: userPrompt },
      ],
      temperature,
    });
  } else if (provider === 'gemini') {
    headers['x-goog-api-key'] = effectiveKey;
    body = JSON.stringify({
      ...(systemPrompt ? { systemInstruction: { parts: [{ text: systemPrompt }] } } : {}),
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: { temperature },
    });
  } else {
    body = JSON.stringify({
      model: effectiveModel,
      stream: false,
      messages: [
        ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
        { role: 'user', content: userPrompt },
      ],
      options: { temperature },
    });
  }

  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      return { ok: false, code: 'aborted', error: '已取消增强' };
    }
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  const deadline = Date.now() + timeoutMs;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const sleepAbortable = (ms) => new Promise((resolve) => {
    if (controller.signal.aborted) { resolve(); return; }
    const id = setTimeout(() => {
      controller.signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(id);
      resolve();
    };
    controller.signal.addEventListener('abort', onAbort, { once: true });
  });

  try {
    let res = null;
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          headers,
          body,
          signal: controller.signal,
        });
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        const isAbort = err?.name === 'AbortError' || controller.signal.aborted || signal?.aborted;
        const hasBudget = (deadline - Date.now()) > 3000;
        if (attempt === 0 && !isAbort && hasBudget) {
          // 遇到空闲长连接断连（如 fetch failed / ECONNRESET）时短暂等待后静默重连一次
          await sleepAbortable(250);
          continue;
        }
        throw err;
      }
    }
    if (lastErr) throw lastErr;

    const rawText = await res.text();
    if (!res.ok) {
      return { ok: false, code: 'llm_error', error: extractApiErrorDetail(res.status, rawText) };
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return { ok: false, code: 'llm_error', error: '模型返回了非 JSON 响应' };
    }

    const reply = extractReplyText(provider, parsed);
    return { ok: true, text: reply };
  } catch (err) {
    if (err?.name === 'AbortError' || controller.signal.aborted) {
      if (timedOut && !signal?.aborted) {
        return { ok: false, code: 'llm_error', error: `请求超时（>${Math.round(timeoutMs / 1000)}s）` };
      }
      return { ok: false, code: 'aborted', error: '已取消增强' };
    }
    const cause = err?.cause?.code || err?.cause?.message || '';
    const detail = err?.message || '网络请求失败';
    return { ok: false, code: 'unknown', error: cause ? `${detail} (${cause})` : detail };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * 增强用户输入提示词
 * @param {object} params
 * @returns {Promise<{ ok: boolean, text?: string, code?: string, error?: string, durationMs: number }>}
 */
export async function enhancePromptText({ text, config, signal, fetchImpl = proxyFetch }) {
  const startedAt = Date.now();
  const cleanInput = String(text ?? '').replace(/\u200B/g, '').trim();
  if (!cleanInput) {
    return { ok: false, code: 'empty_input', error: '请先输入需要增强的提示词', durationMs: 0 };
  }

  const check = validateLlmConfig(config);
  if (!check.ok) {
    return { ...check, durationMs: Date.now() - startedAt };
  }

  const maxChars = config?.maxChars || 800;
  const customSys = String(config?.customSystemPrompt ?? '').trim();
  const systemPrompt = customSys || buildSystemPrompt(maxChars);
  const userPrompt = renderUserPrompt(cleanInput, maxChars);

  const result = await callCompletion({
    systemPrompt,
    userPrompt,
    config,
    signal,
    fetchImpl,
  });

  const durationMs = Date.now() - startedAt;
  if (!result.ok) {
    return { ok: false, code: result.code, error: result.error, durationMs };
  }

  const cleaned = stripWrappingQuotes(result.text);
  if (!cleaned) {
    return { ok: false, code: 'llm_error', error: '模型未返回有效文本', durationMs };
  }

  return { ok: true, text: cleaned, durationMs };
}

/**
 * 测试接口连通性
 * @param {object} params
 * @returns {Promise<{ ok: boolean, reply?: string, code?: string, error?: string, durationMs: number }>}
 */
export async function testConnection({ config, signal, fetchImpl = proxyFetch }) {
  const startedAt = Date.now();
  const check = validateLlmConfig(config);
  if (!check.ok) {
    return { ...check, durationMs: Date.now() - startedAt };
  }

  const result = await callCompletion({
    systemPrompt: '',
    userPrompt: 'Reply with OK only.',
    config,
    signal,
    fetchImpl,
    timeoutOverrideMs: Math.min(Number(config?.timeoutMs || 60000), 20000),
  });

  const durationMs = Date.now() - startedAt;
  if (!result.ok) {
    return { ok: false, code: result.code, error: result.error, durationMs };
  }

  return {
    ok: true,
    reply: stripWrappingQuotes(result.text) || 'OK',
    durationMs,
  };
}

/**
 * 创建内存日志存储（不落盘明文提示词与任何密钥）
 * @param {number} [maxEntries=50]
 */
export function createLogStore(maxEntries = 50) {
  const entries = [];

  function add(record) {
    const entry = {
      ts: new Date().toISOString(),
      scope: LOG_SCOPE,
      agentName: AGENT_NAME,
      provider: String(record.provider || ''),
      model: String(record.model || ''),
      ok: Boolean(record.ok),
      code: record.code || (record.ok ? 'ok' : 'unknown'),
      durationMs: Number(record.durationMs || 0),
      inputChars: Number(record.inputChars || 0),
      outputChars: Number(record.outputChars || 0),
      error: record.error ? String(record.error).slice(0, 200) : '',
    };
    entries.unshift(entry);
    if (entries.length > maxEntries) entries.length = maxEntries;
    return entry;
  }

  function list() {
    return entries.map(e => ({ ...e }));
  }

  function clear() {
    entries.length = 0;
  }

  return { add, list, clear };
}
