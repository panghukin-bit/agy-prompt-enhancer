/**
 * 提示词增强插件单元测试套件
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  buildClientBundle,
  collectNonTextInlineNodes,
  extractTextFromLexicalJson,
  replaceLexicalWithText,
  restoreLexicalFromJson,
} from '../plugin/sidecars/prompt_enhancer/cdp_injector.mjs';
import { enhancePromptText, testConnection } from '../plugin/sidecars/prompt_enhancer/llm_client.mjs';
import { buildSystemPrompt, renderUserPrompt, stripWrappingQuotes } from '../plugin/sidecars/prompt_enhancer/prompts.mjs';
import {
  createSettingsStore,
  DEFAULT_SETTINGS,
  KEEP_SECRET_SENTINEL,
  PUBLIC_CLOUD_ENDPOINT,
  PUBLIC_CLOUD_MODEL,
  PUBLIC_CLOUD_TOKEN,
} from '../plugin/sidecars/prompt_enhancer/settings.mjs';
import { compareVersions, createVersionChecker } from '../plugin/sidecars/prompt_enhancer/version_check.mjs';

test('stripWrappingQuotes 剥离英中引号与代码围栏并保留正常文本', () => {
  assert.equal(stripWrappingQuotes('"请优化登录页"'), '请优化登录页');
  assert.equal(stripWrappingQuotes('“请优化登录页”'), '请优化登录页');
  assert.equal(stripWrappingQuotes("‘hello world’"), 'hello world');
  assert.equal(stripWrappingQuotes('「"嵌套引号"」'), '嵌套引号');
  assert.equal(stripWrappingQuotes('```markdown\n“优化后文本”\n```'), '优化后文本');
  assert.equal(stripWrappingQuotes('普通文本带"内部引号"结束'), '普通文本带"内部引号"结束');
  assert.equal(stripWrappingQuotes('   '), '');
});

test('buildSystemPrompt 与 renderUserPrompt 包含核心规则与防越界约束', () => {
  const sys = buildSystemPrompt(600);
  assert.match(sys, /600 characters/);
  assert.match(sys, /DO NOT recommend, introduce, or assume any tech stack/);
  assert.match(sys, /DO NOT answer the user's question/);
  assert.match(sys, /Language consistency/);

  const usr = renderUserPrompt('帮我修一下列表滚动闪烁的 bug', 600);
  assert.match(usr, /USER INPUT:\s*帮我修一下列表滚动闪烁的 bug/);
  assert.match(usr, /BAD OUTPUT/);
  assert.match(usr, /600 characters/);
});

test('settingsStore 默认使用免配置公共体验通道，支持切换服务商记忆与 __KEEP__ 密钥保留', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ape-settings-'));
  try {
    const store = createSettingsStore(dir);
    const init = store.read();
    assert.equal(init.provider, 'public_cloud');
    assert.equal(DEFAULT_SETTINGS.provider, 'public_cloud');
    assert.equal(init.baseUrl, PUBLIC_CLOUD_ENDPOINT);
    assert.equal(init.model, PUBLIC_CLOUD_MODEL);
    assert.equal(init.enabled, true);
    assert.equal(init.maxChars, 600);
    assert.equal(init.timeoutMs, 60000);
    assert.equal(init.temperature, 0.3);

    // 尝试修改固定参数时应被强制固定为 600 / 60000 / 0.3
    const fixedCheck = store.update({
      maxChars: 400,
      timeoutMs: 15000,
      temperature: 0.9,
    });
    assert.equal(fixedCheck.maxChars, 600);
    assert.equal(fixedCheck.timeoutMs, 60000);
    assert.equal(fixedCheck.temperature, 0.3);

    store.update({
      provider: 'openai',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-deepseek-secret-1234',
      model: 'deepseek-chat',
    });

    // 切换到 gemini 并配置 key
    store.update({
      provider: 'gemini',
      apiKey: 'AIza-gemini-key-9999',
      model: 'gemini-2.5-flash',
    });

    // 切回 openai 且传入 __KEEP__，应当保留之前的 deepseek 地址与密钥
    const back = store.update({
      provider: 'openai',
      apiKey: KEEP_SECRET_SENTINEL,
    });
    assert.equal(back.baseUrl, 'https://api.deepseek.com/v1');
    assert.equal(back.model, 'deepseek-chat');
    assert.equal(back.apiKey, 'sk-deepseek-secret-1234');

    // 重新实例读取磁盘验证持久化及脱敏视图
    const store2 = createSettingsStore(dir);
    const pub = store2.toPublicView();
    assert.equal(pub.hasApiKey, true);
    assert.equal(pub.apiKey, undefined);
    assert.match(pub.apiKeyPreview, /^sk-d\*\*\*\*1234$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('enhancePromptText 校验空输入与缺失配置错误码', async () => {
  const emptyRes = await enhancePromptText({
    text: ' \u200B  ',
    config: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'k', model: 'gpt-4o-mini' },
  });
  assert.equal(emptyRes.ok, false);
  assert.equal(emptyRes.code, 'empty_input');

  const noKeyRes = await enhancePromptText({
    text: '写个脚本',
    config: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: '', model: 'gpt-4o-mini' },
  });
  assert.equal(noKeyRes.ok, false);
  assert.equal(noKeyRes.code, 'not_configured');
});

test('enhancePromptText 支持默认免费体验通道（免手填 Key）并发送标准请求', async () => {
  let captured;
  const resPublic = await enhancePromptText({
    text: '写个登录页',
    config: { provider: 'public_cloud', maxChars: 800 },
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify({
        choices: [{ message: { content: '请设计一个现代简洁的登录页面。' } }],
      }), { status: 200 });
    },
  });
  assert.equal(resPublic.ok, true);
  assert.equal(resPublic.text, '请设计一个现代简洁的登录页面。');
  assert.equal(captured.url, `${PUBLIC_CLOUD_ENDPOINT}/chat/completions`);
  assert.equal(captured.init.headers.Authorization, `Bearer ${PUBLIC_CLOUD_TOKEN}`);
  const parsedBody = JSON.parse(captured.init.body);
  assert.equal(parsedBody.temperature, 0.3);
  assert.match(parsedBody.messages[0].content, /600 characters/);
  assert.match(parsedBody.messages[1].content, /600 characters/);
});

test('enhancePromptText 支持 OpenAI / Gemini / Ollama 请求适配与清洗', async () => {
  // 1. OpenAI 兼容
  let captured;
  const resOpenAI = await enhancePromptText({
    text: '优化登录页',
    config: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-123', model: 'gpt-4o-mini', maxChars: 800 },
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify({
        choices: [{ message: { content: '“请为当前项目设计一个现代清晰的登录页。”' } }],
      }), { status: 200 });
    },
  });
  assert.equal(resOpenAI.ok, true);
  assert.equal(resOpenAI.text, '请为当前项目设计一个现代清晰的登录页。');
  assert.equal(captured.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(captured.init.headers.Authorization, 'Bearer sk-123');

  // 2. Gemini API
  const resGemini = await enhancePromptText({
    text: 'fix scroll flicker',
    config: { provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'g-key', model: 'gemini-2.5-flash' },
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: '"Investigate and fix list scroll flickering."' }] } }],
      }), { status: 200 });
    },
  });
  assert.equal(resGemini.ok, true);
  assert.equal(resGemini.text, 'Investigate and fix list scroll flickering.');
  assert.equal(captured.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
  assert.equal(captured.init.headers['x-goog-api-key'], 'g-key');

  // 3. 本地 Ollama（免 Key）
  const resOllama = await enhancePromptText({
    text: '加个限流',
    config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', apiKey: '', model: 'qwen2.5:7b' },
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return new Response(JSON.stringify({
        message: { content: '请为接口增加限流保护。' },
      }), { status: 200 });
    },
  });
  assert.equal(resOllama.ok, true);
  assert.equal(resOllama.text, '请为接口增加限流保护。');
  assert.equal(captured.url, 'http://127.0.0.1:11434/api/chat');
});

test('enhancePromptText 正确处理中止与服务端异常', async () => {
  const controller = new AbortController();
  controller.abort();
  const aborted = await enhancePromptText({
    text: 'test',
    config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:7b' },
    signal: controller.signal,
    fetchImpl: async () => new Response('{}', { status: 200 }),
  });
  assert.equal(aborted.ok, false);
  assert.equal(aborted.code, 'aborted');

  const httpErr = await enhancePromptText({
    text: 'test',
    config: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-1', model: 'gpt-4o-mini' },
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'Invalid API key' } }), { status: 401 }),
  });
  assert.equal(httpErr.ok, false);
  assert.equal(httpErr.code, 'llm_error');
  assert.match(httpErr.error, /401.*Invalid API key/);

  const testOk = await testConnection({
    config: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:7b' },
    fetchImpl: async () => new Response(JSON.stringify({ message: { content: 'OK' } }), { status: 200 }),
  });
  assert.equal(testOk.ok, true);
  assert.equal(testOk.reply, 'OK');
});

test('extractTextFromLexicalJson 与 buildClientBundle 正常提取文本并检测非文本引用节点', () => {
  const plain = extractTextFromLexicalJson({
    root: {
      type: 'root',
      children: [
        { type: 'paragraph', children: [{ type: 'text', text: '第一行\u200B' }] },
        { type: 'paragraph', children: [{ type: 'text', text: '第二行' }] },
      ],
    },
  });
  assert.equal(plain.text, '第一行\n第二行');
  assert.equal(plain.hasNonTextNodes, false);

  const withMention = extractTextFromLexicalJson({
    root: {
      type: 'root',
      children: [
        {
          type: 'paragraph',
          children: [
            { type: 'mention', value: 'app.js' },
            { type: 'text', text: ' 帮我重构这里' },
          ],
        },
      ],
    },
  });
  assert.equal(withMention.text, ' 帮我重构这里');
  assert.equal(withMention.hasNonTextNodes, true);

  const bundle = buildClientBundle(12345, { enabled: true, shortcutEnabled: true });
  assert.equal(typeof bundle.hash, 'string');
  assert.ok(bundle.hash.length === 16);
  assert.match(bundle.code, /installEnhancerRuntime/);
});

function createMockLexicalEditor(initialJson) {
  function makeNode(raw) {
    const node = {
      ...raw,
      children: Array.isArray(raw.children) ? raw.children.map(makeNode) : undefined,
      clear() {
        this.children = [];
      },
      append(child) {
        if (!Array.isArray(this.children)) this.children = [];
        this.children.push(child);
      },
      getWritable() {
        return this;
      },
      selectEnd() {
        editor.selectedEndCount++;
      },
      toJSON() {
        return {
          ...raw,
          ...(Array.isArray(this.children) ? { children: this.children.map(c => c.toJSON()) } : {}),
        };
      },
    };
    return node;
  }

  let currentRoot = makeNode(initialJson.root);
  const nodeRegistry = new Map([
    ['paragraph', { klass: { importJSON: (j) => makeNode({ ...j, children: [] }) } }],
    ['text', { klass: { importJSON: (j) => makeNode(j) } }],
    ['beautifulMention', { klass: { importJSON: (j) => makeNode(j) } }],
  ]);

  const editor = {
    selectedEndCount: 0,
    _nodes: nodeRegistry,
    _pendingEditorState: {
      _nodeMap: new Map([['root', currentRoot]]),
    },
    _editorState: {
      _nodeMap: new Map([['root', currentRoot]]),
    },
    getEditorState() {
      return {
        toJSON: () => ({ root: currentRoot.toJSON() }),
      };
    },
    update(fn) {
      editor._pendingEditorState._nodeMap.set('root', currentRoot);
      fn();
      editor._editorState._nodeMap.set('root', currentRoot);
    },
  };
  return editor;
}

test('replaceLexicalWithText 彻底清空原输入且不残留旧文本，restoreLexicalFromJson 完整还原', () => {
  const beforeJson = {
    root: {
      type: 'root',
      version: 1,
      children: [
        { type: 'paragraph', version: 1, children: [{ type: 'text', version: 1, text: '帮我写个登录页' }] },
        { type: 'paragraph', version: 1, children: [{ type: 'text', version: 1, text: '要简洁' }] },
      ],
    },
  };
  const editor = createMockLexicalEditor(beforeJson);

  const ok = replaceLexicalWithText(editor, '请实现现代简约的登录页面\n支持表单校验');
  assert.equal(ok, true);
  assert.equal(editor.selectedEndCount, 1);

  const afterText = extractTextFromLexicalJson(editor.getEditorState().toJSON()).text;
  assert.equal(afterText, '请实现现代简约的登录页面\n支持表单校验');
  assert.doesNotMatch(afterText, /帮我写个登录页/);
  assert.doesNotMatch(afterText, /要简洁/);

  // 撤销还原增强前原文
  const restored = restoreLexicalFromJson(editor, beforeJson);
  assert.equal(restored, true);
  assert.deepEqual(editor.getEditorState().toJSON(), beforeJson);
  assert.equal(extractTextFromLexicalJson(editor.getEditorState().toJSON()).text, '帮我写个登录页\n要简洁');
});

test('replaceLexicalWithText 保留 @mention 引用节点并清空原文本，撤销可完全复原', () => {
  const beforeJson = {
    root: {
      type: 'root',
      version: 1,
      children: [
        {
          type: 'paragraph',
          version: 1,
          children: [
            { type: 'beautifulMention', version: 1, trigger: '@', value: 'Quote' },
            { type: 'text', version: 1, text: ' 帮我改一下这个' },
          ],
        },
      ],
    },
  };
  const editor = createMockLexicalEditor(beforeJson);
  const mentions = collectNonTextInlineNodes(beforeJson);
  assert.equal(mentions.length, 1);
  assert.equal(mentions[0].type, 'beautifulMention');

  const ok = replaceLexicalWithText(editor, '请重构所引用的代码并补充边界处理', mentions);
  assert.equal(ok, true);
  const replacedJson = editor.getEditorState().toJSON();
  assert.equal(replacedJson.root.children[0].children[0].type, 'beautifulMention');
  const replacedParsed = extractTextFromLexicalJson(replacedJson);
  assert.equal(replacedParsed.hasNonTextNodes, true);
  assert.equal(replacedParsed.text.trim(), '请重构所引用的代码并补充边界处理');
  assert.doesNotMatch(replacedParsed.text, /帮我改一下这个/);

  // 撤销后完全还原原始段落与原文本
  assert.equal(restoreLexicalFromJson(editor, beforeJson), true);
  assert.deepEqual(editor.getEditorState().toJSON(), beforeJson);
});

test('enhancePromptText 携带 Connection: close 且遇瞬时断连自动重试 1 次（中止不重试）', async () => {
  let calls = 0;
  let capturedHeaders = null;
  const retryRes = await enhancePromptText({
    text: '优化接口报错',
    config: { provider: 'public_cloud', timeoutMs: 15000 },
    fetchImpl: async (_url, init) => {
      calls++;
      capturedHeaders = init.headers;
      if (calls === 1) {
        const err = new TypeError('fetch failed');
        err.cause = { code: 'ECONNRESET' };
        throw err;
      }
      return new Response(JSON.stringify({
        choices: [{ message: { content: '请优化接口的异常捕获与错误码返回。' } }],
      }), { status: 200 });
    },
  });
  assert.equal(calls, 2);
  assert.equal(capturedHeaders.Connection, 'close');
  assert.equal(retryRes.ok, true);
  assert.equal(retryRes.text, '请优化接口的异常捕获与错误码返回。');

  // 两次全部断连时返回附带 cause 的可读报错
  let failCalls = 0;
  const failRes = await enhancePromptText({
    text: '优化接口报错',
    config: { provider: 'public_cloud', timeoutMs: 15000 },
    fetchImpl: async () => {
      failCalls++;
      const err = new TypeError('fetch failed');
      err.cause = { code: 'ECONNRESET' };
      throw err;
    },
  });
  assert.equal(failCalls, 2);
  assert.equal(failRes.ok, false);
  assert.equal(failRes.code, 'unknown');
  assert.match(failRes.error, /ECONNRESET/);

  // 外部中止时不重试
  const ac = new AbortController();
  let abortCalls = 0;
  const abortRes = await enhancePromptText({
    text: 'test',
    config: { provider: 'public_cloud', timeoutMs: 15000 },
    signal: ac.signal,
    fetchImpl: async () => {
      abortCalls++;
      ac.abort();
      throw new DOMException('Aborted', 'AbortError');
    },
  });
  assert.equal(abortCalls, 1);
  assert.equal(abortRes.ok, false);
  assert.equal(abortRes.code, 'aborted');
});

test('compareVersions 正确比较语义化版本号', () => {
  assert.equal(compareVersions('1.1.0', '1.1.1'), -1);
  assert.equal(compareVersions('v1.10.0', 'v1.2.0'), 1);
  assert.equal(compareVersions('1.1.0', 'v1.1.0'), 0);
  assert.equal(compareVersions('2.0.0-beta.1', '1.9.9'), 1);
});

test('createVersionChecker 检测新版本、处理 404 与 12 小时缓存机制', async () => {
  let fakeNow = 1000;
  let fetchCount = 0;
  let nextStatus = 200;
  let nextPayload = {
    tag_name: 'v1.2.0',
    name: 'v1.2.0',
    body: '- 修复问题\n- 优化性能',
    html_url: 'https://github.com/panghukin-bit/agy-prompt-enhancer/releases/tag/v1.2.0',
    published_at: '2026-12-08T10:00:00Z',
  };

  const checker = createVersionChecker({
    currentVersion: '1.1.0',
    cacheTtlMs: 10000,
    now: () => fakeNow,
    fetchImpl: async () => {
      fetchCount++;
      return new Response(JSON.stringify(nextPayload), { status: nextStatus });
    },
  });

  // 初次检查发现新版
  const r1 = await checker.check();
  assert.equal(fetchCount, 1);
  assert.equal(r1.ok, true);
  assert.equal(r1.hasUpdate, true);
  assert.equal(r1.latestVersion, '1.2.0');
  assert.match(r1.notes, /修复问题/);

  // 缓存期内不重复请求
  fakeNow += 5000;
  const r2 = await checker.check();
  assert.equal(fetchCount, 1);
  assert.equal(r2.hasUpdate, true);

  // force=true 强制重新请求，同版本则 hasUpdate=false
  nextPayload = { tag_name: 'v1.1.0', body: '' };
  const r3 = await checker.check({ force: true });
  assert.equal(fetchCount, 2);
  assert.equal(r3.ok, true);
  assert.equal(r3.hasUpdate, false);

  // 404（尚未发 Release）不报错
  nextStatus = 404;
  const r4 = await checker.check({ force: true });
  assert.equal(fetchCount, 3);
  assert.equal(r4.ok, true);
  assert.equal(r4.hasUpdate, false);
});

test('createVersionChecker 在 Worker 不可用或遇 403 时自动降级网页 302 重定向，并在超时时返回中文提示', async () => {
  // 1. Worker 返回 502/404(not_found) 时自动降级到 GitHub 网页 302 重定向，绕过 403 API 限流
  const calledUrls = [];
  const fallbackChecker = createVersionChecker({
    currentVersion: '1.2.3',
    workerVersionUrl: 'https://worker.example.test/version',
    latestPageUrl: 'https://github.com/panghukin-bit/agy-prompt-enhancer/releases/latest',
    releasesApiUrl: 'https://api.github.com/repos/panghukin-bit/agy-prompt-enhancer/releases/latest',
    fetchImpl: async (url, init) => {
      calledUrls.push({ url: String(url), redirect: init?.redirect });
      if (String(url).includes('worker.example.test')) {
        return new Response(JSON.stringify({ error: { code: 'not_found' } }), { status: 404 });
      }
      if (String(url).includes('github.com/panghukin-bit')) {
        return new Response('', {
          status: 302,
          headers: {
            Location: 'https://github.com/panghukin-bit/agy-prompt-enhancer/releases/tag/v1.2.4',
          },
        });
      }
      return new Response('', { status: 403 });
    },
  });

  const resFallback = await fallbackChecker.check({ force: true });
  assert.equal(resFallback.ok, true);
  assert.equal(resFallback.hasUpdate, true);
  assert.equal(resFallback.latestVersion, '1.2.4');
  assert.equal(calledUrls.length, 2);
  assert.equal(calledUrls[1].redirect, 'manual');

  // 2. 所有通道超时时返回可读中文超时提示，而非裸 Aborted
  const timeoutChecker = createVersionChecker({
    currentVersion: '1.2.3',
    timeoutMs: 40,
    workerVersionUrl: 'https://worker.example.test/version',
    latestPageUrl: '',
    releasesApiUrl: '',
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    }),
  });

  const resTimeout = await timeoutChecker.check({ force: true });
  assert.equal(resTimeout.ok, false);
  assert.match(resTimeout.error, /检查更新超时/);
  assert.doesNotMatch(resTimeout.error, /^Aborted$/);
});
