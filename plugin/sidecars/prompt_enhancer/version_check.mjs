/**
 * 版本检测与更新提醒模块
 * 从 GitHub Releases API 查询最新版本，带内存缓存（默认 12 小时）避免频繁请求
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { proxyFetch } from './proxy_fetch.mjs';

export const REPO_SLUG = 'panghukin-bit/agy-prompt-enhancer';
export const RELEASES_API_URL = `https://api.github.com/repos/${REPO_SLUG}/releases/latest`;
export const RELEASES_PAGE_URL = `https://github.com/${REPO_SLUG}/releases`;
export const AI_UPDATE_PROMPT = `请按 https://github.com/${REPO_SLUG}/blob/main/README.md 帮我把 agy-prompt-enhancer 更新到最新版。`;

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
  return '1.2.3';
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
 * 创建带缓存的版本检查器
 * @param {object} [options]
 */
export function createVersionChecker({
  currentVersion = readCurrentVersion(),
  fetchImpl = proxyFetch,
  cacheTtlMs = 12 * 60 * 60 * 1000,
  now = Date.now,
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

  async function check({ force = false } = {}) {
    const ts = now();
    if (!force && cached.checked && cached.ok && (ts - cached.checkedAt) < cacheTtlMs) {
      return getCachedState();
    }
    if (inFlightPromise) return inFlightPromise;

    inFlightPromise = (async () => {
      const checkedAt = now();
      try {
        const res = await fetchImpl(RELEASES_API_URL, {
          method: 'GET',
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `agy-prompt-enhancer/${currentVersion}`,
            Connection: 'close',
          },
          signal: AbortSignal.timeout(8000),
        });

        // 仓库尚未发布任何 Release 时按已是最新处理，不报红错
        if (res.status === 404) {
          cached = {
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
          return getCachedState();
        }

        if (!res.ok) {
          const errText = res.status === 403
            ? 'GitHub API 访问受限，请稍后再试或直接前往 Releases 页面查看'
            : `检查更新失败 (HTTP ${res.status})`;
          cached = {
            ...cached,
            ok: false,
            checked: true,
            checkedAt,
            error: errText,
          };
          return getCachedState();
        }

        const data = await res.json();
        const tag = String(data?.tag_name || '').trim();
        const latestVersion = tag.replace(/^v/i, '') || currentVersion;
        const rawBody = String(data?.body || '').trim();
        const notes = rawBody.length > 600 ? `${rawBody.slice(0, 600)}…` : rawBody;
        const hasUpdate = compareVersions(latestVersion, currentVersion) > 0;

        cached = {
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
        return getCachedState();
      } catch (err) {
        const cause = err?.cause?.code || err?.cause?.message || '';
        const detail = err?.message || '网络请求失败';
        cached = {
          ...cached,
          ok: false,
          checked: true,
          checkedAt,
          error: cause ? `${detail} (${cause})` : detail,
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
