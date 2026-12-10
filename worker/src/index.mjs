/**
 * Cloudflare Workers 轻量云端代理（面向 DeepSeek / OpenAI 兼容上游）
 * 特点：单文件自包含、零外部依赖、可直接粘贴到 Cloudflare Workers 网页编辑器或通过 wrangler 部署。
 *
 * 环境变量（Secrets / Vars）：
 * - DEEPSEEK_API_KEY（Secret，必填）：真实的 DeepSeek API Key（或使用 UPSTREAM_API_KEY）
 * - ACCESS_TOKENS（Secret，必填）：允许调用的访问码/邀请码，多个用英文逗号分隔
 * - UPSTREAM_URL（Var，可选）：默认 https://api.deepseek.com/v1/chat/completions
 * - UPSTREAM_MODEL（Var，可选）：默认 deepseek-chat
 * - DAILY_LIMIT_PER_TOKEN（Var，可选）：每个访问码每日上限次数，默认 50（需绑定 RATE_LIMIT_KV 生效）
 * - MAX_INPUT_CHARS（Var，可选）：单次输入字符上限，默认 3500
 * - MAX_OUTPUT_TOKENS（Var，可选）：单次输出 token 上限，默认 1000
 * - RATE_LIMIT_KV（KV Binding，可选）：绑定后自动按日限流
 */

const DEFAULT_UPSTREAM_URL = 'https://api.deepseek.com/v1/chat/completions';
const DEFAULT_UPSTREAM_MODEL = 'deepseek-chat';
const DEFAULT_DAILY_LIMIT = 50;
const DEFAULT_PUBLIC_DAILY_LIMIT_PER_IP = 50;
const DEFAULT_PUBLIC_DAILY_GLOBAL_LIMIT = 500;
const DEFAULT_MAX_INPUT_CHARS = 3500;
const DEFAULT_MAX_OUTPUT_TOKENS = 1000;
const KV_TTL_SECONDS = 172800; // 保留 48 小时以覆盖跨时区日期边界
const DEFAULT_RELEASE_REPO = 'panghukin-bit/agy-prompt-enhancer';
const VERSION_CACHE_TTL_SECONDS = 600; // 10 分钟缓存，彻底避免触发 GitHub API 限流

// 服务端写死的提示词增强规则（复刻 WorkBuddy 约束），彻底隔离普通聊天滥用
const LOCKED_SYSTEM_PROMPT = `You are a Prompt Engineering Expert specializing in improving user prompts for a development code assistant.

Strict prohibitions:
- DO NOT ask for tutorials, guides, or code snippets unless explicitly requested.
- DO NOT recommend, introduce, or assume any tech stack, framework, or tool not mentioned by the user.
- DO NOT explain "how to do" the task or answer the user's question directly; only expand and refine the prompt.

Hard constraints:
1. Language consistency (HIGHEST PRIORITY): Output MUST match the exact language (or mixed style) of USER INPUT.
2. Keep the enhanced prompt concise and within approximately 600 characters.
3. Output ONLY the enhanced prompt text itself, without preambles, quotes, code fences, or explanations.`;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function errorResponse(message, status = 400, code = 'bad_request') {
  return jsonResponse({ error: { message, code } }, status);
}

/**
 * 恒定时间字符串比对，避免通过响应时延推测邀请码前缀
 */
function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0;
    const cb = i < b.length ? b.charCodeAt(i) : 0;
    diff |= ca ^ cb;
  }
  return diff === 0;
}

/**
 * 校验访问码是否在 ACCESS_TOKENS 白名单内
 */
function isAuthorizedToken(token, rawAllowList) {
  if (!token) return false;
  const allowList = String(rawAllowList || '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
  let matched = false;
  for (const candidate of allowList) {
    if (timingSafeEqualStr(token, candidate)) {
      matched = true;
    }
  }
  return matched;
}

/**
 * 使用 Web Crypto API 计算访问码短哈希，作为 KV 计数键避免存明文访问码
 */
async function sha256HexPrefix(text, length = 16) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, length);
}

function parsePositiveInt(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/**
 * 识别访问码归属模式：private（私人邀请码）| public（公共体验码）| null
 */
function resolveAuthMode(token, env) {
  if (!token) return null;
  if (isAuthorizedToken(token, env.ACCESS_TOKENS)) {
    return 'private';
  }
  const publicToken = String(env.PUBLIC_ACCESS_TOKEN || '').trim();
  if (publicToken && timingSafeEqualStr(token, publicToken)) {
    return 'public';
  }
  return null;
}

/**
 * 提取请求客户端 IP（优先 Cloudflare 真实访客头）
 */
function resolveClientIp(request) {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp && cfIp.trim()) return cfIp.trim();
  const xff = request.headers.get('X-Forwarded-For');
  if (xff && xff.trim()) return xff.split(',')[0].trim();
  return 'unknown';
}

/**
 * 读取 KV 中的整数计数
 */
async function readKvCount(kv, key) {
  const raw = await kv.get(key);
  return Number.parseInt(raw || '0', 10) || 0;
}

/**
 * 校验并递增限流计数（私人通道按 token 限流；公共体验通道按单 IP + 全站双限流）
 */
async function checkAndApplyRateLimit(request, env, authMode, token) {
  const kv = env.RATE_LIMIT_KV;
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') {
    return { allowed: true };
  }

  const day = new Date().toISOString().slice(0, 10);

  if (authMode === 'private') {
    const dailyLimit = parsePositiveInt(env.DAILY_LIMIT_PER_TOKEN, DEFAULT_DAILY_LIMIT);
    const tokenHash = await sha256HexPrefix(token, 16);
    const tokenKey = `quota:token:${day}:${tokenHash}`;
    const used = await readKvCount(kv, tokenKey);
    if (used >= dailyLimit) {
      return {
        allowed: false,
        code: 'rate_limited',
        message: `当前访问码今日调用次数已达上限（${dailyLimit} 次/天）`,
      };
    }
    await kv.put(tokenKey, String(used + 1), { expirationTtl: KV_TTL_SECONDS });
    return { allowed: true };
  }

  // 公共体验通道：单 IP 每日限额 + 全站每日总熔断
  const perIpLimit = parsePositiveInt(env.PUBLIC_DAILY_LIMIT_PER_IP, DEFAULT_PUBLIC_DAILY_LIMIT_PER_IP);
  const globalLimit = parsePositiveInt(env.PUBLIC_DAILY_GLOBAL_LIMIT, DEFAULT_PUBLIC_DAILY_GLOBAL_LIMIT);
  const clientIp = resolveClientIp(request);
  const ipHash = await sha256HexPrefix(clientIp, 16);
  const ipKey = `quota:ip:${day}:${ipHash}`;
  const globalKey = `quota:public:${day}`;

  const [ipUsed, globalUsed] = await Promise.all([
    readKvCount(kv, ipKey),
    readKvCount(kv, globalKey),
  ]);

  if (ipUsed >= perIpLimit) {
    return {
      allowed: false,
      code: 'ip_rate_limited',
      message: `您今日免费体验次数已达上限（${perIpLimit} 次/天），请明天再试或在插件侧栏改用您自己的 API Key`,
    };
  }
  if (globalUsed >= globalLimit) {
    return {
      allowed: false,
      code: 'global_rate_limited',
      message: `今日全站公共免费额度已用完（${globalLimit} 次/天），请明天再试或在插件侧栏改用您自己的 API Key`,
    };
  }

  await Promise.all([
    kv.put(ipKey, String(ipUsed + 1), { expirationTtl: KV_TTL_SECONDS }),
    kv.put(globalKey, String(globalUsed + 1), { expirationTtl: KV_TTL_SECONDS }),
  ]);
  return { allowed: true };
}

/**
 * 从客户端 OpenAI 请求体中提取最后一条用户消息纯文本
 */
function extractLastUserText(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg?.role !== 'user') continue;
    if (typeof msg.content === 'string') return msg.content.trim();
    if (Array.isArray(msg.content)) {
      return msg.content
        .map(part => (typeof part === 'string' ? part : part?.text || ''))
        .join('')
        .trim();
    }
  }
  return '';
}

/**
 * 从 GitHub Releases 重定向链接中提取 tag 名称
 */
function extractTagFromRedirectUrl(locationUrl) {
  const m = String(locationUrl || '').match(/\/releases\/tag\/([^/?#]+)/i);
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]).trim();
  } catch {
    return m[1].trim();
  }
}

/**
 * 查询仓库最新 Release（优先 GitHub API；遇 403/限流或失败时自动降级网页 302 重定向）
 */
async function fetchLatestReleaseInfo(repo, env, fetchImpl) {
  const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
  const pageLatestUrl = `https://github.com/${repo}/releases/latest`;
  const releasesListUrl = `https://github.com/${repo}/releases`;

  const apiHeaders = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'agy-enhance-proxy-version-check',
  };
  const ghToken = String(env?.GITHUB_TOKEN || '').trim();
  if (ghToken) {
    apiHeaders.Authorization = `Bearer ${ghToken}`;
  }

  let apiErr = null;
  try {
    const apiRes = await fetchImpl(apiUrl, {
      method: 'GET',
      headers: apiHeaders,
    });
    if (apiRes.status === 404) {
      return {
        ok: true,
        notFound: true,
        tag_name: '',
        version: '',
        name: '',
        body: '',
        html_url: releasesListUrl,
        published_at: '',
        source: 'github_api',
      };
    }
    if (apiRes.ok) {
      const data = await apiRes.json();
      const tagName = String(data?.tag_name || '').trim();
      const rawBody = String(data?.body || '').trim();
      return {
        ok: true,
        notFound: false,
        tag_name: tagName,
        version: tagName.replace(/^v/i, ''),
        name: String(data?.name || tagName),
        body: rawBody.length > 600 ? `${rawBody.slice(0, 600)}…` : rawBody,
        html_url: String(data?.html_url || releasesListUrl),
        published_at: String(data?.published_at || ''),
        source: 'github_api',
      };
    }
    apiErr = new Error(`GitHub API HTTP ${apiRes.status}`);
  } catch (err) {
    apiErr = err;
  }

  // 降级方案：通过普通网页 302 重定向获取 tag（不消耗 GitHub API 匿名额度）
  try {
    const redirectRes = await fetchImpl(pageLatestUrl, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': 'agy-enhance-proxy-version-check',
      },
    });
    const loc = redirectRes.headers.get('location') || redirectRes.url || '';
    const tagName = extractTagFromRedirectUrl(loc);
    if (tagName) {
      return {
        ok: true,
        notFound: false,
        tag_name: tagName,
        version: tagName.replace(/^v/i, ''),
        name: tagName,
        body: '',
        html_url: `${releasesListUrl}/tag/${encodeURIComponent(tagName)}`,
        published_at: '',
        source: 'github_redirect',
      };
    }
  } catch (redirectErr) {
    throw apiErr || redirectErr;
  }

  throw apiErr || new Error('无法解析最新版本信息');
}

/**
 * 创建 Worker 请求处理器（支持注入 fetchImpl 以便单元测试）
 * @param {typeof fetch} [fetchImpl=fetch]
 */
export function createWorkerHandler(fetchImpl = fetch) {
  let memoryVersionCache = { key: '', expiresAt: 0, data: null };

  return async function handleRequest(request, env = {}) {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (request.method === 'GET' && (pathname === '/' || pathname === '/health')) {
      return jsonResponse({
        ok: true,
        service: 'agy-enhance-proxy',
        upstream: 'deepseek',
      });
    }

    if (request.method === 'GET' && (pathname === '/version' || pathname === '/v1/version')) {
      const repo = String(env.RELEASE_REPO || DEFAULT_RELEASE_REPO).trim();
      const cacheKey = `cache:version:${repo}`;
      const now = Date.now();

      if (memoryVersionCache.key === cacheKey && memoryVersionCache.data && now < memoryVersionCache.expiresAt) {
        return jsonResponse(memoryVersionCache.data, 200, { 'Cache-Control': 'public, max-age=300' });
      }

      const kv = env.RATE_LIMIT_KV;
      if (kv && typeof kv.get === 'function') {
        try {
          const cachedRaw = await kv.get(cacheKey);
          if (cachedRaw) {
            const parsed = JSON.parse(cachedRaw);
            memoryVersionCache = {
              key: cacheKey,
              expiresAt: now + VERSION_CACHE_TTL_SECONDS * 1000,
              data: parsed,
            };
            return jsonResponse(parsed, 200, { 'Cache-Control': 'public, max-age=300' });
          }
        } catch {}
      }

      try {
        const latest = await fetchLatestReleaseInfo(repo, env, fetchImpl);
        memoryVersionCache = {
          key: cacheKey,
          expiresAt: now + VERSION_CACHE_TTL_SECONDS * 1000,
          data: latest,
        };
        if (kv && typeof kv.put === 'function') {
          try {
            await kv.put(cacheKey, JSON.stringify(latest), { expirationTtl: VERSION_CACHE_TTL_SECONDS });
          } catch {}
        }
        return jsonResponse(latest, 200, { 'Cache-Control': 'public, max-age=300' });
      } catch {
        return errorResponse('获取最新版本信息失败', 502, 'version_fetch_failed');
      }
    }

    if (request.method !== 'POST') {
      return errorResponse('不支持的请求方法，请使用 POST', 405, 'method_not_allowed');
    }

    if (pathname !== '/' && pathname !== '/chat/completions' && pathname !== '/v1/chat/completions') {
      return errorResponse('未找到接口路径，请使用 /v1/chat/completions', 404, 'not_found');
    }

    // 1. 校验访问码归属通道（私人邀请码或公共体验码；绝不暴露上游真实 API Key）
    const authHeader = request.headers.get('Authorization') || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    const authMode = resolveAuthMode(token, env);
    if (!authMode) {
      return errorResponse('访问码无效或已停用，请检查配置或向管理员确认访问码', 401, 'unauthorized');
    }

    // 2. 校验服务端是否已配置上游 DeepSeek Key
    const upstreamKey = String(env.DEEPSEEK_API_KEY || env.UPSTREAM_API_KEY || '').trim();
    if (!upstreamKey) {
      return errorResponse('服务端尚未配置 DEEPSEEK_API_KEY Secret', 500, 'server_misconfigured');
    }

    // 3. 解析并校验用户输入长度
    let body;
    try {
      body = await request.json();
    } catch {
      return errorResponse('请求体不是合法的 JSON', 400, 'invalid_json');
    }

    const userText = extractLastUserText(body);
    const maxInputChars = parsePositiveInt(env.MAX_INPUT_CHARS, DEFAULT_MAX_INPUT_CHARS);
    if (!userText) {
      return errorResponse('输入文本不能为空', 400, 'empty_input');
    }
    if (userText.length > maxInputChars) {
      return errorResponse(`输入超过长度上限（最多 ${maxInputChars} 字符）`, 400, 'input_too_long');
    }

    // 4. 每日限流校验（仅在绑定 RATE_LIMIT_KV 时生效）
    const quota = await checkAndApplyRateLimit(request, env, authMode, token);
    if (!quota.allowed) {
      return errorResponse(quota.message, 429, quota.code);
    }

    // 5. 组装发往 DeepSeek 的受控请求：强制锁死模型、System Prompt 与输出上限
    const upstreamUrl = String(env.UPSTREAM_URL || DEFAULT_UPSTREAM_URL).trim();
    const upstreamModel = String(env.UPSTREAM_MODEL || DEFAULT_UPSTREAM_MODEL).trim();
    const maxOutputTokens = parsePositiveInt(env.MAX_OUTPUT_TOKENS, DEFAULT_MAX_OUTPUT_TOKENS);
    const isHealthProbe = userText === 'Reply with OK only.';

    const upstreamPayload = isHealthProbe
      ? {
          model: upstreamModel,
          temperature: 0,
          max_tokens: 16,
          stream: false,
          messages: [{ role: 'user', content: 'Reply with OK only.' }],
        }
      : {
          model: upstreamModel,
          temperature: 0.3,
          max_tokens: maxOutputTokens,
          stream: false,
          messages: [
            { role: 'system', content: LOCKED_SYSTEM_PROMPT },
            { role: 'user', content: userText },
          ],
        };

    try {
      const upstreamRes = await fetchImpl(upstreamUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${upstreamKey}`,
        },
        body: JSON.stringify(upstreamPayload),
      });

      const rawText = await upstreamRes.text();
      if (!upstreamRes.ok) {
        let msg = `上游接口返回 HTTP ${upstreamRes.status}`;
        try {
          const parsedErr = JSON.parse(rawText);
          if (parsedErr?.error?.message) {
            msg = `上游模型错误 (${upstreamRes.status}): ${String(parsedErr.error.message).slice(0, 200)}`;
          }
        } catch {}
        return errorResponse(msg, upstreamRes.status >= 400 && upstreamRes.status < 600 ? upstreamRes.status : 502, 'upstream_error');
      }

      return new Response(rawText, {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          ...CORS_HEADERS,
        },
      });
    } catch (err) {
      return errorResponse(`请求上游模型失败: ${err?.message || 'network error'}`, 502, 'upstream_unreachable');
    }
  };
}

export default {
  fetch: createWorkerHandler(fetch),
};
