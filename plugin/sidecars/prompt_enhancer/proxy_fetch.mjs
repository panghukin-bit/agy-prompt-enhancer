/**
 * 自动系统代理与环境变量代理适配模块（零外部依赖）
 * 支持优先级：本地回环强制直连 -> 环境变量代理 -> Windows 系统代理 -> 原生直连回退
 */

import { execFileSync } from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

const REGISTRY_PATH = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const WINDOWS_PROXY_CACHE_TTL_MS = 5000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);
const MAX_REDIRECTS = 3;

let cachedWindowsProxy = {
  expiresAt: 0,
  value: { enabled: false, server: '', override: '' },
};

/**
 * 解析 Windows `reg query` 输出中的代理配置字段
 * @param {string} stdout
 * @returns {{ enabled: boolean, server: string, override: string }}
 */
export function parseWindowsProxyRegistry(stdout) {
  const result = { enabled: false, server: '', override: '' };
  const text = String(stdout ?? '');
  if (!text) return result;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(ProxyEnable|ProxyServer|ProxyOverride)\s+REG_\w+\s+(.*)$/i);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const val = match[2].trim();
    if (key === 'proxyenable') {
      result.enabled = val === '0x1' || val === '1';
    } else if (key === 'proxyserver') {
      result.server = val;
    } else if (key === 'proxyoverride') {
      result.override = val;
    }
  }
  return result;
}

/**
 * 读取当前 Windows 系统代理（带 5000ms 内存缓存）
 * @param {object} [options]
 * @returns {{ enabled: boolean, server: string, override: string }}
 */
export function readWindowsSystemProxy({
  execFileSyncImpl = execFileSync,
  platform = process.platform,
  now = Date.now,
  force = false,
} = {}) {
  if (platform !== 'win32') {
    return { enabled: false, server: '', override: '' };
  }

  const useSharedCache = execFileSyncImpl === execFileSync && now === Date.now;
  const ts = now();
  if (useSharedCache && !force && ts < cachedWindowsProxy.expiresAt) {
    return { ...cachedWindowsProxy.value };
  }

  let parsed = { enabled: false, server: '', override: '' };
  try {
    const stdout = execFileSyncImpl('reg.exe', ['query', REGISTRY_PATH], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 1500,
    });
    parsed = parseWindowsProxyRegistry(stdout);
  } catch {
    parsed = { enabled: false, server: '', override: '' };
  }

  if (useSharedCache) {
    cachedWindowsProxy = {
      expiresAt: ts + WINDOWS_PROXY_CACHE_TTL_MS,
      value: parsed,
    };
  }
  return { ...parsed };
}

/**
 * 清除 Windows 系统代理内存缓存（供测试或主动刷新使用）
 */
export function resetWindowsProxyCache() {
  cachedWindowsProxy = {
    expiresAt: 0,
    value: { enabled: false, server: '', override: '' },
  };
}

function stripIpv6Brackets(hostname) {
  const host = String(hostname || '').trim().toLowerCase();
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
}

function isLoopbackHostname(hostname) {
  const bare = stripIpv6Brackets(hostname);
  return bare === 'localhost' || bare === '127.0.0.1' || bare === '::1';
}

function getEffectivePort(urlObj) {
  if (urlObj.port) return urlObj.port;
  return urlObj.protocol === 'https:' ? '443' : '80';
}

function splitRuleHostAndPort(rule) {
  const trimmed = String(rule || '').trim().toLowerCase();
  if (!trimmed) return { host: '', port: '' };

  if (trimmed.startsWith('[')) {
    const endIdx = trimmed.indexOf(']');
    if (endIdx !== -1) {
      const host = trimmed.slice(1, endIdx);
      const rest = trimmed.slice(endIdx + 1);
      const portMatch = rest.match(/^:(\d+)$/);
      return { host, port: portMatch ? portMatch[1] : '' };
    }
  }

  const colonIdx = trimmed.lastIndexOf(':');
  if (colonIdx > 0 && trimmed.indexOf(':') === colonIdx) {
    const portPart = trimmed.slice(colonIdx + 1);
    if (/^\d+$/.test(portPart)) {
      return { host: trimmed.slice(0, colonIdx), port: portPart };
    }
  }

  return { host: trimmed, port: '' };
}

function wildcardMatch(pattern, value) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`, 'i').test(value);
}

/**
 * 判断单个绕过规则是否命中目标主机与端口
 * 支持 `<local>`、`*`、精确匹配、`.domain`/`*.domain` 与 `*` 通配符（如 `127.*`）及 `:port`
 * @param {string} hostname
 * @param {string} port
 * @param {string} rawRule
 * @returns {boolean}
 */
export function matchesBypassRule(hostname, port, rawRule) {
  const rule = String(rawRule || '').trim();
  if (!rule) return false;
  if (rule === '*') return true;

  const bareHost = stripIpv6Brackets(hostname);
  if (rule.toLowerCase() === '<local>') {
    return Boolean(bareHost) && !bareHost.includes('.') && !bareHost.includes(':');
  }

  // 忽略可能附带的协议前缀（如 http://example.com）
  const normalizedRule = rule.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const { host: ruleHost, port: rulePort } = splitRuleHostAndPort(normalizedRule);
  if (!ruleHost) return false;
  if (rulePort && String(port) !== rulePort) return false;

  if (ruleHost.startsWith('.')) {
    const suffix = ruleHost.slice(1);
    return bareHost === suffix || bareHost.endsWith(`.${suffix}`);
  }
  if (ruleHost.startsWith('*.')) {
    const suffix = ruleHost.slice(2);
    return bareHost === suffix || bareHost.endsWith(`.${suffix}`);
  }
  if (ruleHost.includes('*')) {
    return wildcardMatch(ruleHost, bareHost);
  }
  return bareHost === ruleHost;
}

/**
 * 检查目标 URL 是否命中绕过列表
 * @param {URL|string} targetUrl
 * @param {string} bypassList
 * @param {RegExp} [delimiter]
 * @returns {boolean}
 */
export function shouldBypassProxy(targetUrl, bypassList, delimiter = /[,;]/) {
  const rawList = String(bypassList || '').trim();
  if (!rawList) return false;

  let urlObj;
  try {
    urlObj = targetUrl instanceof URL ? targetUrl : new URL(String(targetUrl));
  } catch {
    return false;
  }

  const port = getEffectivePort(urlObj);
  const rules = rawList.split(delimiter).map(s => s.trim()).filter(Boolean);
  return rules.some(rule => matchesBypassRule(urlObj.hostname, port, rule));
}

/**
 * 规范化代理 URL，仅接受 http: 与 https:，不合法或 socks* 返回 null
 * @param {string} rawProxy
 * @returns {string|null}
 */
function normalizeHttpProxyUrl(rawProxy) {
  const text = String(rawProxy || '').trim();
  if (!text) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * 解析环境变量代理（HTTPS 优先 HTTPS_PROXY -> https_proxy -> ALL_PROXY -> all_proxy）
 */
function resolveEnvProxy(protocol, env) {
  const keys = protocol === 'https:'
    ? ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']
    : ['HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];

  for (const key of keys) {
    const normalized = normalizeHttpProxyUrl(env?.[key]);
    if (normalized) return normalized;
  }
  return null;
}

/**
 * 从 Windows ProxyServer 字符串提取对应协议代理地址
 * 支持单一格式（127.0.0.1:7890）与分协议格式（http=...;https=...;socks=...）
 */
function pickWindowsProxyServer(serverRaw, protocol) {
  const raw = String(serverRaw || '').trim();
  if (!raw) return null;

  if (!raw.includes('=')) {
    return normalizeHttpProxyUrl(raw);
  }

  const byProto = new Map();
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim().toLowerCase();
    const v = part.slice(idx + 1).trim();
    if (v) byProto.set(k, v);
  }

  const candidates = protocol === 'https:'
    ? [byProto.get('https'), byProto.get('http')]
    : [byProto.get('http')];

  for (const candidate of candidates) {
    const normalized = normalizeHttpProxyUrl(candidate);
    if (normalized) return normalized;
  }
  return null;
}

/**
 * 根据优先级解析目标 URL 应使用的代理配置
 * 优先级：本地回环强制直连 -> 环境变量（含 NO_PROXY） -> Windows 系统代理（含 ProxyOverride） -> 直连
 * @param {string} targetUrl
 * @param {object} [options]
 * @returns {{ proxyUrl: string|null, source: 'env'|'windows_system'|'direct', bypassed: boolean }}
 */
export function resolveProxyForUrl(targetUrl, {
  env = process.env,
  platform = process.platform,
  windowsProxy,
} = {}) {
  let urlObj;
  try {
    urlObj = targetUrl instanceof URL ? targetUrl : new URL(String(targetUrl));
  } catch {
    return { proxyUrl: null, source: 'direct', bypassed: false };
  }

  if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
    return { proxyUrl: null, source: 'direct', bypassed: false };
  }

  // 1. 本地回环强制直连（防止误代理本地 Ollama 等服务）
  if (isLoopbackHostname(urlObj.hostname)) {
    return { proxyUrl: null, source: 'direct', bypassed: true };
  }

  // 2. 环境变量代理优先（先检查 NO_PROXY / no_proxy）
  const noProxy = env?.NO_PROXY ?? env?.no_proxy ?? '';
  if (shouldBypassProxy(urlObj, noProxy, /[,;]/)) {
    return { proxyUrl: null, source: 'direct', bypassed: true };
  }

  const envProxyUrl = resolveEnvProxy(urlObj.protocol, env);
  if (envProxyUrl) {
    return { proxyUrl: envProxyUrl, source: 'env', bypassed: false };
  }

  // 3. Windows 系统代理作为次级回退
  if (platform === 'win32') {
    const sysProxy = windowsProxy ?? readWindowsSystemProxy({ platform });
    if (sysProxy?.enabled && sysProxy?.server) {
      if (shouldBypassProxy(urlObj, sysProxy.override || '', /;/)) {
        return { proxyUrl: null, source: 'direct', bypassed: true };
      }
      const winProxyUrl = pickWindowsProxyServer(sysProxy.server, urlObj.protocol);
      if (winProxyUrl) {
        return { proxyUrl: winProxyUrl, source: 'windows_system', bypassed: false };
      }
    }
  }

  // 4. 默认直连
  return { proxyUrl: null, source: 'direct', bypassed: false };
}

function buildAbortError() {
  return new DOMException('Aborted', 'AbortError');
}

function toHeadersRecord(headersInit) {
  const out = {};
  if (!headersInit) return out;
  const h = headersInit instanceof Headers ? headersInit : new Headers(headersInit);
  for (const [k, v] of h.entries()) {
    const lower = k.toLowerCase();
    if (lower === 'host' || lower === 'content-length' || lower === 'proxy-authorization') continue;
    out[k] = v;
  }
  return out;
}

async function normalizeBodyBuffer(body) {
  if (body == null) return null;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(new Uint8Array(body));
  return Buffer.from(String(body), 'utf8');
}

function makeProxyConnectError(err) {
  const wrapped = err instanceof Error ? err : new Error(String(err || '代理连接失败'));
  wrapped.isProxyConnectError = true;
  return wrapped;
}

function buildProxyAuthHeader(proxyObj) {
  if (!proxyObj.username && !proxyObj.password) return '';
  const user = decodeURIComponent(proxyObj.username || '');
  const pass = decodeURIComponent(proxyObj.password || '');
  return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
}

function buildResponseFromIncoming(res, chunks) {
  const status = res.statusCode || 500;
  const headers = new Headers();
  for (const [k, v] of Object.entries(res.headers)) {
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else if (v !== undefined) {
      headers.set(k, String(v));
    }
  }
  const body = NULL_BODY_STATUSES.has(status) ? null : Buffer.concat(chunks);
  return new Response(body, {
    status,
    statusText: res.statusMessage || '',
    headers,
  });
}

function attachSocketConnectTracker(req, onRawError) {
  let socketConnected = false;
  req.on('socket', (sock) => {
    if (!sock.connecting) {
      socketConnected = true;
    } else {
      sock.once('connect', () => { socketConnected = true; });
    }
  });
  req.on('error', (err) => {
    onRawError(socketConnected ? err : makeProxyConnectError(err));
  });
}

function sendHttpViaProxy({ target, proxy, method, headers, bodyBuffer, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(buildAbortError());
      return;
    }

    const proxyTransport = proxy.protocol === 'https:' ? https : http;
    const proxyHost = stripIpv6Brackets(proxy.hostname);
    const proxyPort = Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80));
    const reqHeaders = { ...headers, Host: target.host, Connection: 'close' };
    const auth = buildProxyAuthHeader(proxy);
    if (auth) reqHeaders['Proxy-Authorization'] = auth;

    let settled = false;
    let activeReq = null;

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    const finishResolve = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };
    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onAbort = () => {
      try { activeReq?.destroy(); } catch {}
      finishReject(buildAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    activeReq = proxyTransport.request({
      host: proxyHost,
      port: proxyPort,
      method,
      path: target.href,
      headers: reqHeaders,
      agent: false,
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => finishResolve(buildResponseFromIncoming(res, chunks)));
      res.on('error', err => finishReject(err));
    });

    attachSocketConnectTracker(activeReq, finishReject);
    if (bodyBuffer) activeReq.write(bodyBuffer);
    activeReq.end();
  });
}

function sendHttpsViaConnectTunnel({ target, proxy, method, headers, bodyBuffer, signal }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(buildAbortError());
      return;
    }

    const proxyTransport = proxy.protocol === 'https:' ? https : http;
    const proxyHost = stripIpv6Brackets(proxy.hostname);
    const proxyPort = Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80));
    const targetHostname = stripIpv6Brackets(target.hostname);
    const targetPort = Number(target.port || 443);
    const authorityHost = targetHostname.includes(':') ? `[${targetHostname}]` : targetHostname;
    const authority = `${authorityHost}:${targetPort}`;

    const connectHeaders = {
      Host: authority,
      Connection: 'close',
    };
    const auth = buildProxyAuthHeader(proxy);
    if (auth) connectHeaders['Proxy-Authorization'] = auth;

    let settled = false;
    let connectReq = null;
    let tunnelSocket = null;
    let tlsSocket = null;
    let tunnelAgent = null;
    let targetReq = null;

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    const destroyAll = () => {
      try { targetReq?.destroy(); } catch {}
      try { tunnelAgent?.destroy(); } catch {}
      try { tlsSocket?.destroy(); } catch {}
      try { tunnelSocket?.destroy(); } catch {}
      try { connectReq?.destroy(); } catch {}
    };
    const finishResolve = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };
    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      destroyAll();
      reject(err);
    };
    const onAbort = () => {
      destroyAll();
      finishReject(buildAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    connectReq = proxyTransport.request({
      host: proxyHost,
      port: proxyPort,
      method: 'CONNECT',
      path: authority,
      headers: connectHeaders,
      agent: false,
    });

    attachSocketConnectTracker(connectReq, finishReject);

    connectReq.on('connect', (connectRes, socket, head) => {
      tunnelSocket = socket;
      if (signal?.aborted) {
        finishReject(buildAbortError());
        return;
      }

      if (connectRes.statusCode !== 200) {
        const msg = connectRes.statusMessage ? ` ${connectRes.statusMessage}` : '';
        finishReject(new Error(`代理隧道建立失败 (HTTP ${connectRes.statusCode}${msg})`));
        return;
      }

      if (head && head.length > 0) {
        socket.unshift(head);
      }

      const tlsOptions = { socket };
      if (!net.isIP(targetHostname)) {
        tlsOptions.servername = targetHostname;
      }
      tlsSocket = tls.connect(tlsOptions);
      tlsSocket.on('error', err => finishReject(err));

      tunnelAgent = new https.Agent({ keepAlive: false, maxSockets: 1 });
      tunnelAgent.createConnection = () => tlsSocket;

      const reqHeaders = { ...headers, Host: target.host, Connection: 'close' };
      targetReq = https.request({
        hostname: targetHostname,
        port: targetPort,
        path: `${target.pathname}${target.search}`,
        method,
        headers: reqHeaders,
        agent: tunnelAgent,
      }, (res) => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          try { tunnelAgent?.destroy(); } catch {}
          finishResolve(buildResponseFromIncoming(res, chunks));
        });
        res.on('error', err => finishReject(err));
      });

      targetReq.on('error', err => finishReject(err));
      if (bodyBuffer) targetReq.write(bodyBuffer);
      targetReq.end();
    });

    connectReq.end();
  });
}

/**
 * 经指定 HTTP/HTTPS 代理发送请求并封装为标准 Response
 * @param {string} targetUrl
 * @param {RequestInit} [init]
 * @param {string} proxyUrl
 * @returns {Promise<Response>}
 */
export async function requestViaHttpProxy(targetUrl, init = {}, proxyUrl) {
  const target = new URL(String(targetUrl));
  const proxy = new URL(String(proxyUrl));
  if (proxy.protocol !== 'http:' && proxy.protocol !== 'https:') {
    throw new Error(`不支持的代理协议: ${proxy.protocol}`);
  }

  const method = String(init?.method || 'GET').toUpperCase();
  const headers = toHeadersRecord(init?.headers);
  if (!Object.keys(headers).some(k => k.toLowerCase() === 'accept-encoding')) {
    headers['Accept-Encoding'] = 'identity';
  }
  const bodyBuffer = await normalizeBodyBuffer(init?.body);
  if (bodyBuffer && method !== 'GET' && method !== 'HEAD') {
    headers['Content-Length'] = String(bodyBuffer.length);
  }

  if (target.protocol === 'https:') {
    return sendHttpsViaConnectTunnel({
      target,
      proxy,
      method,
      headers,
      bodyBuffer: method === 'GET' || method === 'HEAD' ? null : bodyBuffer,
      signal: init?.signal,
    });
  }

  return sendHttpViaProxy({
    target,
    proxy,
    method,
    headers,
    bodyBuffer: method === 'GET' || method === 'HEAD' ? null : bodyBuffer,
    signal: init?.signal,
  });
}

/**
 * 创建支持自动代理与直连回退的 fetch 实例
 * @param {object} [options]
 */
export function createProxyFetch({
  env = process.env,
  platform = process.platform,
  getWindowsProxy,
  directFetch = fetch,
} = {}) {
  async function executeRequest(url, init = {}, redirectCount = 0) {
    const targetStr = String(url);
    const windowsProxy = getWindowsProxy
      ? getWindowsProxy()
      : (platform === 'win32' ? readWindowsSystemProxy({ platform }) : undefined);

    const resolved = resolveProxyForUrl(targetStr, { env, platform, windowsProxy });
    if (!resolved.proxyUrl) {
      return directFetch(targetStr, init);
    }

    let response;
    try {
      response = await requestViaHttpProxy(targetStr, init, resolved.proxyUrl);
    } catch (err) {
      if (err?.isProxyConnectError && !init?.signal?.aborted) {
        return directFetch(targetStr, init);
      }
      throw err;
    }

    if (
      REDIRECT_STATUSES.has(response.status)
      && init?.redirect !== 'manual'
      && redirectCount < MAX_REDIRECTS
    ) {
      const location = response.headers.get('location');
      if (location) {
        const nextUrl = new URL(location, targetStr).href;
        const origMethod = String(init?.method || 'GET').toUpperCase();
        const downgradeToGet = response.status === 303
          || ((response.status === 301 || response.status === 302) && origMethod !== 'GET' && origMethod !== 'HEAD');
        const nextInit = downgradeToGet
          ? { ...init, method: 'GET', body: undefined }
          : init;
        return executeRequest(nextUrl, nextInit, redirectCount + 1);
      }
    }

    return response;
  }

  return (url, init = {}) => executeRequest(url, init, 0);
}

/**
 * 默认导出实例：自动跟随环境变量与 Windows 系统代理
 */
export const proxyFetch = createProxyFetch();
