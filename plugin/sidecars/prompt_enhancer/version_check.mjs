/**
 * 版本检测与更新提醒模块
 * 优先查询云端代理缓存接口（彻底规避共享代理触发 GitHub API 403 限流），
 * 不可用时自动降级 GitHub 网页 302 重定向与 GitHub Releases API
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { proxyFetch } from './proxy_fetch.mjs';

export const REPO_SLUG = 'panghukin-bit/agy-prompt-enhancer';
export const WORKER_VERSION_URL = 'https://agy-enhance-proxy.panghukin.workers.dev/version';
export const RELEASES_LATEST_PAGE_URL = `https://github.com/${REPO_SLUG}/releases/latest`;
export const RELEASES_API_URL = `https://api.github.com/repos/${REPO_SLUG}/releases/latest`;
export const RELEASES_PAGE_URL = `https://github.com/${REPO_SLUG}/releases`;
export const AI_UPDATE_PROMPT = `请按 https://github.com/${REPO_SLUG}/blob/main/README.md 帮我把 agy-prompt-enhancer 更新到最新版。`;

const DEFAULT_TIMEOUT_MS = 12000;
const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_MANIFEST_PATH = join(__dirname, '..', '..', 'plugin.json');

/**
 * 读取当前已安装插件的版本号
 * @returns {string}
 */
export function readCurrentVersion(manifestPath = PLUGIN_MANIFEST_PATH) {
  try {
    const raw = JSON.parse(readFileSync(manifestPath, 'utf-8'));
    const ver = String(raw?.version || '').trim().replace(/^v/i, '');
    if (ver) return ver;
  } catch {}
  return '1.2.4';
}

/**
 * 解析版本号为三段数字 [major, minor, patch]
 */
function parseSemverParts(version) {
  const cleaned = String(version ?? '').trim().replace(/^v/i, '').split('-')[0];
  const nums = cleaned.split('.').map(part => {
    const m = String(part).match(/^\d+/);
    return m ? Number.parseInt(m[0], 10) : 0;
  });
  return [nums[0] || 0, nums[1] || 0, nums[2] || 0];
}

/**
 * 比较两个语义化版本号，返回 1（a > b）、0（相等）或 -1（a < b）
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareVersions(a, b) {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

/**
 * 构造可读的超时错误与网络异常信息
 */
function formatFetchError(err, timeoutMs) {
  if (err?.code === 'TIMEOUT') {
    return err.message;
  }
  if (err?.name === 'AbortError' || err?.name === 'TimeoutError') {
    return `检查更新超时（>${Math.round(timeoutMs / 1000)}s），请确认代理可正常访问网络`;
  }
  const cause = err?.cause?.code || err?.cause?.message || '';
  const detail = err?.message || '网络请求失败';
  return cause ? `${detail} (${cause})` : detail;
}

/**
 * 带独立超时控制与中文超时提示的请求封装
 */
async function fetchWithTimeout(fetchImpl, url, init = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut || err?.name === 'AbortError' || err?.name === 'TimeoutError') {
      const timeoutErr = new Error(`检查更新超时（>${Math.round(timeoutMs / 1000)}s），请确认代理可正常访问网络`);
      timeoutErr.code = 'TIMEOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function extractTagFromRedirectUrl(locationUrl) {
  const m = String(locationUrl || '').match(/\/releases\/tag\/([^/?#]+)/i);
  if (!m) return '';
  try {
    return decodeURIComponent(m[1]).trim();
  } catch {
    return m[1].trim();
  }
}

function buildSuccessState(currentVersion, checkedAt, data) {
  if (data?.notFound) {
    return {
      ok: true,
      checked: true,
      currentVersion,
      latestVersion: currentVersion,
      hasUpdate: false,
      releaseTitle: '',
      notes: '',
      htmlUrl: RELEASES_PAGE_URL,
      releasesUrl: RELEASES_PAGE_URL,
      updatePrompt: AI_UPDATE_PROMPT,
      publishedAt: '',
      checkedAt,
      error: '',
    };
  }

  const tag = String(data?.tag_name || '').trim();
  const latestVersion = tag.replace(/^v/i, '') || currentVersion;
  const rawBody = String(data?.body || '').trim();
  const notes = rawBody.length > 600 ? `${rawBody.slice(0, 600)}…` : rawBody;
  const hasUpdate = compareVersions(latestVersion, currentVersion) > 0;

  return {
    ok: true,
    checked: true,
    currentVersion,
    latestVersion,
    hasUpdate,
    releaseTitle: String(data?.name || tag || latestVersion),
    notes,
    htmlUrl: String(data?.html_url || RELEASES_PAGE_URL),
    releasesUrl: RELEASES_PAGE_URL,
    updatePrompt: AI_UPDATE_PROMPT,
    publishedAt: String(data?.published_at || ''),
    checkedAt,
    error: '',
  };
}

/**
 * 创建带缓存的版本检查器
 * @param {object} [options]
 */
export function createVersionChecker({
  currentVersion = readCurrentVersion(),
  fetchImpl = proxyFetch,
  cacheTtlMs = 12 * 60 * 60 * 1000,
  now = Date.now,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  workerVersionUrl = WORKER_VERSION_URL,
  latestPageUrl = RELEASES_LATEST_PAGE_URL,
  releasesApiUrl = RELEASES_API_URL,
} = {}) {
  let cached = {
    ok: true,
    checked: false,
    currentVersion,
    latestVersion: currentVersion,
    hasUpdate: false,
    releaseTitle: '',
    notes: '',
    htmlUrl: RELEASES_PAGE_URL,
    releasesUrl: RELEASES_PAGE_URL,
    updatePrompt: AI_UPDATE_PROMPT,
    publishedAt: '',
    checkedAt: 0,
    error: '',
  };

  let inFlightPromise = null;

  function getCachedState() {
    return { ...cached };
  }

  async function queryWorkerPrimary() {
    if (!workerVersionUrl) return { fallback: true, error: '' };
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchWithTimeout(fetchImpl, workerVersionUrl, {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': `agy-prompt-enhancer/${currentVersion}`,
            Connection: 'close',
          },
        }, timeoutMs);

        if (res.status === 404) {
          let errCode = '';
          try {
            const errJson = await res.json();
            errCode = errJson?.error?.code || '';
          } catch {}
          if (errCode === 'not_found') {
            return { fallback: true, error: '检查更新失败 (HTTP 404)' };
          }
          return { data: { notFound: true } };
        }

        if (!res.ok) {
          return {
            fallback: true,
            error: res.status === 403
              ? 'GitHub API 访问受限，请稍后再试或直接前往 Releases 页面查看'
              : `检查更新失败 (HTTP ${res.status})`,
          };
        }

        const data = await res.json();
        if (data?.notFound || data?.tag_name) {
          return { data };
        }
        return { fallback: true, error: '云端版本接口返回格式异常' };
      } catch (err) {
        lastErr = err;
        if (attempt === 0 && err?.code !== 'TIMEOUT') {
          await new Promise(resolve => setTimeout(resolve, 250));
          continue;
        }
        return { fallback: true, error: formatFetchError(lastErr, timeoutMs) };
      }
    }
    return { fallback: true, error: formatFetchError(lastErr, timeoutMs) };
  }

  async function queryGithubRedirectFallback() {
    if (!latestPageUrl) return { fallback: true, error: '' };
    try {
      const res = await fetchWithTimeout(fetchImpl, latestPageUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': `agy-prompt-enhancer/${currentVersion}`,
          Connection: 'close',
        },
      }, timeoutMs);
      const location = res.headers?.get?.('location') || res.url || '';
      const tag = extractTagFromRedirectUrl(location);
      if (tag) {
        return {
          data: {
            tag_name: tag,
            name: tag,
            body: '',
            html_url: `${RELEASES_PAGE_URL}/tag/${encodeURIComponent(tag)}`,
            published_at: '',
          },
        };
      }
      return { fallback: true, error: `检查更新失败 (HTTP ${res.status})` };
    } catch (err) {
      return { fallback: true, error: formatFetchError(err, timeoutMs) };
    }
  }

  async function queryGithubApiFallback() {
    if (!releasesApiUrl) return { error: '' };
    try {
      const res = await fetchWithTimeout(fetchImpl, releasesApiUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `agy-prompt-enhancer/${currentVersion}`,
          Connection: 'close',
        },
      }, timeoutMs);

      if (res.status === 404) {
        return { data: { notFound: true } };
      }
      if (!res.ok) {
        return {
          error: res.status === 403
            ? 'GitHub API 访问受限，请稍后再试或直接前往 Releases 页面查看'
            : `检查更新失败 (HTTP ${res.status})`,
        };
      }
      const data = await res.json();
      return { data };
    } catch (err) {
      return { error: formatFetchError(err, timeoutMs) };
    }
  }

  async function check({ force = false } = {}) {
    const ts = now();
    if (!force && cached.checked && cached.ok && (ts - cached.checkedAt) < cacheTtlMs) {
      return getCachedState();
    }
    if (inFlightPromise) return inFlightPromise;

    inFlightPromise = (async () => {
      const checkedAt = now();
      try {
        const errors = [];

        const primary = await queryWorkerPrimary();
        if (primary.data) {
          cached = buildSuccessState(currentVersion, checkedAt, primary.data);
          return getCachedState();
        }
        if (primary.error) errors.push(primary.error);

        const redirectRes = await queryGithubRedirectFallback();
        if (redirectRes.data) {
          cached = buildSuccessState(currentVersion, checkedAt, redirectRes.data);
          return getCachedState();
        }
        if (redirectRes.error) errors.push(redirectRes.error);

        const apiRes = await queryGithubApiFallback();
        if (apiRes.data) {
          cached = buildSuccessState(currentVersion, checkedAt, apiRes.data);
          return getCachedState();
        }
        if (apiRes.error) errors.push(apiRes.error);

        cached = {
          ...cached,
          ok: false,
          checked: true,
          checkedAt,
          error: errors[errors.length - 1] || '检查更新失败，请稍后重试',
        };
        return getCachedState();
      } finally {
        inFlightPromise = null;
      }
    })();

    return inFlightPromise;
  }

  return { getCachedState, check };
}
