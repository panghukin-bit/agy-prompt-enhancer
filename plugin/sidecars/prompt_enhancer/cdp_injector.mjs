/**
 * CDP 注入器与客户端前端运行时模块
 * 负责：
 * 1. 通过 Antigravity 的 DevToolsActivePort 连接页面并注册双向 IPC Binding；
 * 2. 向输入框底栏注入 Shadow DOM 增强按钮、撤销按钮、Toast 提示与快捷键；
 * 3. 读取/回填/无损撤销 Lexical 编辑器内容，并在用户手改后自动清除撤销标记。
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BRIDGE_BINDING = '__agyPromptEnhancerBridge';
const POLL_INTERVAL_MS = 1500;

/**
 * 解析 Antigravity 的 DevToolsActivePort 文件默认路径
 * @returns {string}
 */
export function resolveDefaultPortFile() {
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');
    return join(appData, 'Antigravity', 'DevToolsActivePort');
  }
  const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(xdg, 'Antigravity', 'DevToolsActivePort');
}

/**
 * 从 Lexical EditorState JSON 中提取纯文本，并识别是否包含非文本原子节点（如 @引用 芯片）
 * 去除零宽空格 \u200B
 * @param {object} json
 * @returns {{ text: string, hasNonTextNodes: boolean }}
 */
export function extractTextFromLexicalJson(json) {
  let hasNonTextNodes = false;
  const BLOCK_TYPES = new Set(['root', 'paragraph', 'heading', 'quote', 'list', 'listitem', 'code']);

  function readNode(node) {
    if (!node || typeof node !== 'object') return '';
    const type = node.type || '';

    if (type === 'text') {
      return String(node.text ?? '').replace(/\u200B/g, '');
    }
    if (type === 'linebreak') {
      return '\n';
    }
    if (type === 'tab') {
      return '\t';
    }

    const children = Array.isArray(node.children) ? node.children : null;
    if (!BLOCK_TYPES.has(type)) {
      hasNonTextNodes = true;
      // 对于自定义容器节点（如有子节点则遍历，没有则忽略内部序列化标识）
      if (!children) return '';
    }

    if (!children || children.length === 0) return '';

    if (type === 'root' || type === 'list') {
      return children.map(readNode).join('\n');
    }
    return children.map(readNode).join('');
  }

  const rawText = readNode(json?.root);
  return {
    text: rawText.replace(/\u200B/g, ''),
    hasNonTextNodes,
  };
}

/**
 * 收集 Lexical JSON 中所有的非文本原子行内节点（如 @引用 芯片），用于增强改写时保留上下文引用
 * @param {object} json
 * @returns {object[]}
 */
export function collectNonTextInlineNodes(json) {
  const SKIP_INLINE = new Set(['root', 'paragraph', 'heading', 'quote', 'list', 'listitem', 'code', 'text', 'linebreak', 'tab', 'ghost-text', 'artificial']);
  const results = [];

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    const type = node.type || '';
    if (type && !SKIP_INLINE.has(type)) {
      results.push(JSON.parse(JSON.stringify(node)));
      return;
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child);
    }
  }

  walk(json?.root);
  return results;
}

/**
 * 从 Lexical 序列化 JSON 重建单个节点及其子节点（用于恢复快照与构建段落）
 * @param {object} editor
 * @param {object} nodeJson
 * @returns {object|null}
 */
export function reconstructLexicalNode(editor, nodeJson) {
  if (!editor || !nodeJson || typeof nodeJson !== 'object') return null;
  const type = nodeJson.type;
  const reg = editor._nodes?.get?.(type);
  let node = null;

  if (reg?.klass && typeof reg.klass.importJSON === 'function') {
    node = reg.klass.importJSON(nodeJson);
  } else if (typeof nodeJson.text === 'string') {
    const textReg = editor._nodes?.get?.('text');
    if (textReg?.klass && typeof textReg.klass.importJSON === 'function') {
      node = textReg.klass.importJSON({
        type: 'text',
        version: 1,
        text: nodeJson.text,
        detail: 0,
        format: 0,
        mode: 'normal',
        style: '',
      });
    }
  }

  if (!node) return null;
  if (Array.isArray(nodeJson.children) && typeof node.append === 'function') {
    if (typeof node.clear === 'function') {
      try { node.clear(); } catch {}
    }
    for (const childJson of nodeJson.children) {
      const childNode = reconstructLexicalNode(editor, childJson);
      if (childNode) node.append(childNode);
    }
  }
  return node;
}

/**
 * 在 Lexical editor.update() 内原子替换全部文本，彻底清空原输入并按需要保留 @引用 芯片
 * @param {object} editor
 * @param {string} nextText
 * @param {object[]} [preservedInlineNodes=[]]
 * @returns {boolean}
 */
export function replaceLexicalWithText(editor, nextText, preservedInlineNodes = []) {
  if (!editor || typeof editor.update !== 'function') return false;
  const paraKlass = editor._nodes?.get?.('paragraph')?.klass;
  const textKlass = editor._nodes?.get?.('text')?.klass;
  if (!paraKlass?.importJSON || !textKlass?.importJSON) return false;

  let applied = false;
  editor.update(() => {
    const pendingRoot = editor._pendingEditorState?._nodeMap?.get?.('root')
      || editor._editorState?._nodeMap?.get?.('root');
    if (!pendingRoot) return;
    const root = typeof pendingRoot.getWritable === 'function' ? pendingRoot.getWritable() : pendingRoot;
    if (typeof root.clear !== 'function' || typeof root.append !== 'function') return;

    root.clear();
    const lines = String(nextText ?? '').replace(/\r\n/g, '\n').split('\n');
    if (lines.length === 0) lines.push('');

    lines.forEach((line, idx) => {
      const p = paraKlass.importJSON({
        type: 'paragraph',
        version: 1,
        children: [],
        direction: null,
        format: '',
        indent: 0,
        textFormat: 0,
        textStyle: '',
      });
      if (idx === 0 && Array.isArray(preservedInlineNodes) && preservedInlineNodes.length > 0) {
        let addedInline = false;
        for (const inlineJson of preservedInlineNodes) {
          const inlineNode = reconstructLexicalNode(editor, inlineJson);
          if (inlineNode) {
            p.append(inlineNode);
            addedInline = true;
          }
        }
        if (addedInline && line.length > 0) {
          p.append(textKlass.importJSON({
            type: 'text',
            version: 1,
            text: ' ',
            detail: 0,
            format: 0,
            mode: 'normal',
            style: '',
          }));
        }
      }
      if (line.length > 0) {
        p.append(textKlass.importJSON({
          type: 'text',
          version: 1,
          text: line,
          detail: 0,
          format: 0,
          mode: 'normal',
          style: '',
        }));
      }
      root.append(p);
    });

    if (typeof root.selectEnd === 'function') {
      try { root.selectEnd(); } catch {}
    }
    applied = true;
  }, { discrete: true });

  return applied;
}

/**
 * 根据增强前保存的 Lexical JSON 快照原子重建编辑器完整内容（实现可靠无损撤销）
 * @param {object} editor
 * @param {object} snapshotJson
 * @returns {boolean}
 */
export function restoreLexicalFromJson(editor, snapshotJson) {
  if (!editor || typeof editor.update !== 'function' || !snapshotJson?.root) return false;
  const paraKlass = editor._nodes?.get?.('paragraph')?.klass;
  if (!paraKlass?.importJSON) return false;

  let restored = false;
  editor.update(() => {
    const pendingRoot = editor._pendingEditorState?._nodeMap?.get?.('root')
      || editor._editorState?._nodeMap?.get?.('root');
    if (!pendingRoot) return;
    const root = typeof pendingRoot.getWritable === 'function' ? pendingRoot.getWritable() : pendingRoot;
    if (typeof root.clear !== 'function' || typeof root.append !== 'function') return;

    root.clear();
    const rawChildren = Array.isArray(snapshotJson.root.children) ? snapshotJson.root.children : [];
    let count = 0;
    for (const childJson of rawChildren) {
      const childNode = reconstructLexicalNode(editor, childJson);
      if (childNode) {
        root.append(childNode);
        count++;
      }
    }
    if (count === 0) {
      root.append(paraKlass.importJSON({
        type: 'paragraph',
        version: 1,
        children: [],
        direction: null,
        format: '',
        indent: 0,
        textFormat: 0,
        textStyle: '',
      }));
    }
    if (typeof root.selectEnd === 'function') {
      try { root.selectEnd(); } catch {}
    }
    restored = true;
  }, { discrete: true });

  return restored;
}

/**
 * 注入到 Antigravity 渲染页面上下文的前端控制器安装函数（将被序列化执行）
 */
function installEnhancerRuntime(instanceTs, bundleHash, initialConfig, bridgeName) {
  const existing = globalThis.__agyPromptEnhancer;
  if (existing && existing.ownerTs > instanceTs) return 'superseded';
  if (existing && existing.hash === bundleHash) {
    existing.setConfig(initialConfig);
    existing.scan();
    return 'already-mounted';
  }
  if (existing) {
    try { existing.dispose(); } catch {}
  }

  let config = {
    enabled: Boolean(initialConfig?.enabled ?? true),
    shortcutEnabled: Boolean(initialConfig?.shortcutEnabled ?? true),
  };

  const sessions = new Map(); // sessionId -> 状态桶
  const boxRegistry = new WeakMap(); // editable/box -> 挂载记录
  const mountedBoxes = new Set();
  const inFlightReqs = new Map(); // reqId -> { sessionId, box }
  let reqSeq = 0;
  let disposed = false;

  const NON_MAIN_SELECTOR = '[data-side-panel-composer], [data-testid="side-question-tab-content"], [data-testid="subagent-tab-composer"], [data-testid="voice-dock-composer"]';

  const HOST_CSS = `
:host {
  display: inline-flex;
  align-items: center;
  position: relative;
  flex-shrink: 0;
  font-family: inherit;
}
.ape-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  position: relative;
}
.ape-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  min-width: 26px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--foreground, #888) 14%, transparent);
  background: color-mix(in srgb, var(--foreground, #888) 5%, transparent);
  color: var(--muted-foreground, var(--foreground, #71717a));
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  user-select: none;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease, transform 120ms ease, opacity 140ms ease;
}
.ape-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--foreground, #888) 11%, transparent);
  color: var(--foreground, inherit);
  border-color: color-mix(in srgb, var(--foreground, #888) 26%, transparent);
}
.ape-btn:active:not(:disabled) {
  transform: scale(0.96);
}
.ape-btn:disabled {
  opacity: 0.36;
  cursor: not-allowed;
}
.ape-btn.is-loading {
  color: #818cf8;
  border-color: rgba(129, 140, 248, 0.45);
  background: rgba(129, 140, 248, 0.12);
}
.ape-btn.is-revert {
  color: #38bdf8;
  border-color: rgba(56, 189, 248, 0.35);
  background: rgba(56, 189, 248, 0.08);
}
.ape-btn.is-revert:hover:not(:disabled) {
  color: #0284c7;
  background: rgba(56, 189, 248, 0.18);
  border-color: rgba(56, 189, 248, 0.55);
}
.ape-icon {
  width: 13px;
  height: 13px;
  flex-shrink: 0;
}
.ape-spin {
  animation: ape-rotate 0.85s linear infinite;
}
@keyframes ape-rotate {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.ape-toast {
  position: absolute;
  bottom: calc(100% + 10px);
  right: 0;
  z-index: 9999;
  min-width: 180px;
  max-width: 310px;
  padding: 7px 11px;
  border-radius: 9px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--foreground, #f4f4f5);
  background: var(--popover, var(--card, #1f2430));
  border: 1px solid color-mix(in srgb, var(--foreground, #888) 18%, transparent);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
  pointer-events: none;
  opacity: 0;
  transform: translateY(4px);
  transition: opacity 160ms ease, transform 160ms ease;
  white-space: pre-wrap;
  word-break: break-word;
}
.ape-toast.is-visible {
  opacity: 1;
  transform: translateY(0);
}
.ape-toast.is-error {
  border-color: rgba(248, 113, 113, 0.55);
  color: #fca5a5;
}
.ape-toast.is-success {
  border-color: rgba(74, 222, 128, 0.45);
}
`;

  function normalizeCompareText(str) {
    return String(str ?? '').replace(/\u200B/g, '').replace(/\r\n/g, '\n').trim();
  }

  function getSessionBucket(sessionId) {
    const key = sessionId || '__new__';
    if (!sessions.has(key)) {
      sessions.set(key, {
        sessionId: key,
        isEnhancing: false,
        hasEnhanced: false,
        isApplying: false,
        activeReqId: null,
        activeSeq: 0,
        beforeJson: null,
        beforeText: '',
        preservedInlineNodes: [],
        afterText: '',
      });
    }
    return sessions.get(key);
  }

  function resolveSessionId(box) {
    const view = box.closest('[data-testid="conversation-view"]');
    const id = view?.getAttribute('data-cascade-id');
    return id || '__new__';
  }

  function readEditorInfo(editable) {
    const editor = editable?.__lexicalEditor;
    if (editor && typeof editor.getEditorState === 'function') {
      try {
        const state = editor.getEditorState();
        const json = state.toJSON();
        const parsed = extractTextFromLexicalJson(json);
        return { editor, state, text: parsed.text, hasNonTextNodes: parsed.hasNonTextNodes };
      } catch {}
    }
    const raw = (editable?.innerText || editable?.textContent || '').replace(/\u200B/g, '');
    return { editor: null, state: null, text: raw, hasNonTextNodes: false };
  }

  function selectAllEditableNodes(editable) {
    const sel = window.getSelection();
    if (!sel) return false;
    const range = document.createRange();
    range.selectNodeContents(editable);
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  }

  /**
   * 尝试只选中纯文本节点区域（避开 contentEditable="false" 的原子 @引用 芯片），失败时返回 false
   */
  function writeTextIntoEditable(editable, nextText, preservedInlineNodes = []) {
    if (!editable) return false;
    const editor = editable.__lexicalEditor;
    if (editor && typeof editor.update === 'function') {
      try {
        const replaced = replaceLexicalWithText(editor, nextText, preservedInlineNodes);
        if (replaced) {
          editor.focus?.();
          const current = normalizeCompareText(readEditorInfo(editable).text);
          const expected = normalizeCompareText(nextText);
          if (current === expected) {
            return true;
          }
        }
      } catch {}
    }

    // 仅在非 Lexical 编辑器（或 Lexical API 不可用）时降级走 DOM 替换
    editable.focus();
    if (!selectAllEditableNodes(editable)) return false;

    const beforeCheck = normalizeCompareText(readEditorInfo(editable).text);
    let inserted = false;
    try {
      inserted = document.execCommand('insertText', false, nextText);
    } catch {
      inserted = false;
    }

    const afterCheck = normalizeCompareText(readEditorInfo(editable).text);
    const expected = normalizeCompareText(nextText);
    if (inserted && afterCheck === expected) {
      return true;
    }

    try {
      selectAllEditableNodes(editable);
      const dt = new DataTransfer();
      dt.setData('text/plain', nextText);
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      editable.dispatchEvent(pasteEvent);
      const afterPaste = normalizeCompareText(readEditorInfo(editable).text);
      if (afterPaste === expected && afterPaste !== beforeCheck) {
        return true;
      }
    } catch {}

    return false;
  }

  function showToast(record, message, kind = 'info') {
    const toast = record?.toastEl;
    if (!toast) return;
    clearTimeout(record.toastTimer);
    toast.textContent = message;
    toast.className = 'ape-toast is-visible' + (kind === 'error' ? ' is-error' : kind === 'success' ? ' is-success' : '');
    record.toastTimer = setTimeout(() => {
      toast.classList.remove('is-visible');
    }, kind === 'error' ? 4500 : 2800);
  }

  function renderRecord(record) {
    if (!record || !record.host) return;
    const { box, editable, host, enhanceBtn, revertBtn } = record;
    if (!config.enabled) {
      host.style.display = 'none';
      return;
    }
    host.style.display = 'inline-flex';

    const sessionId = resolveSessionId(box);
    record.sessionId = sessionId;
    const bucket = getSessionBucket(sessionId);
    const info = readEditorInfo(editable);
    const hasText = info.text.trim().length >= 1;

    if (bucket.isEnhancing) {
      enhanceBtn.disabled = false;
      enhanceBtn.className = 'ape-btn is-loading';
      enhanceBtn.title = '正在增强提示词，点击取消';
      enhanceBtn.setAttribute('aria-label', '正在增强提示词，点击取消');
      enhanceBtn.innerHTML = `<svg class="ape-icon ape-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg><span>取消</span>`;
    } else {
      enhanceBtn.disabled = !hasText;
      enhanceBtn.className = 'ape-btn';
      const tip = config.shortcutEnabled ? '一键增强提示词 (Alt+E)' : '一键增强提示词';
      enhanceBtn.title = hasText ? tip : '请先输入内容后再增强';
      enhanceBtn.setAttribute('aria-label', tip);
      enhanceBtn.innerHTML = `<svg class="ape-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 3l1.4 4.1L16.5 8.5l-4.1 1.4L11 14l-1.4-4.1L5.5 8.5l4.1-1.4L11 3z"/><path d="M18.5 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z"/></svg>`;
    }

    if (bucket.hasEnhanced && !bucket.isEnhancing) {
      revertBtn.hidden = false;
      revertBtn.disabled = false;
      revertBtn.title = '撤销增强，还原为增强前原文';
    } else {
      revertBtn.hidden = true;
    }
  }

  function renderAllRecords() {
    for (const box of [...mountedBoxes]) {
      if (!document.contains(box)) {
        const rec = boxRegistry.get(box);
        try { rec?.dispose?.(); } catch {}
        mountedBoxes.delete(box);
        continue;
      }
      renderRecord(boxRegistry.get(box));
    }
  }

  function sendBridge(payload) {
    const fn = globalThis[bridgeName];
    if (typeof fn !== 'function') return false;
    fn(JSON.stringify(payload));
    return true;
  }

  function triggerEnhance(record) {
    const sessionId = resolveSessionId(record.box);
    const bucket = getSessionBucket(sessionId);

    // 若当前正在增强，再次点击则中止请求
    if (bucket.isEnhancing) {
      const reqId = bucket.activeReqId;
      bucket.isEnhancing = false;
      bucket.activeReqId = null;
      inFlightReqs.delete(reqId);
      sendBridge({ type: 'cancel', reqId });
      renderAllRecords();
      return;
    }

    const info = readEditorInfo(record.editable);
    const cleanText = info.text.replace(/\u200B/g, '').trim();
    if (!cleanText) {
      showToast(record, '请先输入需要增强的提示词', 'error');
      return;
    }

    const seq = ++reqSeq;
    const reqId = `req_${instanceTs}_${seq}`;
    let snapshotJson = null;
    try { snapshotJson = info.state ? info.state.toJSON() : null; } catch {}

    bucket.isEnhancing = true;
    bucket.activeReqId = reqId;
    bucket.activeSeq = seq;
    bucket.beforeJson = snapshotJson;
    bucket.beforeText = info.text;
    bucket.preservedInlineNodes = snapshotJson ? collectNonTextInlineNodes(snapshotJson) : [];

    inFlightReqs.set(reqId, { sessionId, seq, record });
    renderAllRecords();

    const sent = sendBridge({
      type: 'enhance',
      reqId,
      seq,
      sessionId,
      text: cleanText,
    });
    if (!sent) {
      bucket.isEnhancing = false;
      bucket.activeReqId = null;
      inFlightReqs.delete(reqId);
      renderAllRecords();
      showToast(record, '后台插件通道未就绪，请稍后重试', 'error');
    }
  }

  function triggerRevert(record) {
    const sessionId = resolveSessionId(record.box);
    const bucket = getSessionBucket(sessionId);
    if (!bucket.hasEnhanced) return;

    const editor = record.editable?.__lexicalEditor;
    const expectedBefore = normalizeCompareText(bucket.beforeText);
    bucket.isApplying = true;
    let reverted = false;

    if (editor && bucket.beforeJson) {
      try {
        if (restoreLexicalFromJson(editor, bucket.beforeJson)) {
          editor.focus?.();
          const cur = normalizeCompareText(readEditorInfo(record.editable).text);
          if (cur === expectedBefore) reverted = true;
        }
      } catch {
        reverted = false;
      }
    }

    if (!reverted) {
      reverted = writeTextIntoEditable(record.editable, bucket.beforeText, []);
    }

    setTimeout(() => { bucket.isApplying = false; }, 150);

    if (reverted) {
      bucket.hasEnhanced = false;
      bucket.beforeJson = null;
      bucket.beforeText = '';
      bucket.preservedInlineNodes = [];
      bucket.afterText = '';
      renderAllRecords();
    } else {
      renderAllRecords();
      showToast(record, '还原失败，请使用 Ctrl+Z 撤销', 'error');
    }
  }

  function findRecordForSession(sessionId, fallbackRecord) {
    if (fallbackRecord && document.contains(fallbackRecord.box) && resolveSessionId(fallbackRecord.box) === sessionId) {
      return fallbackRecord;
    }
    for (const box of mountedBoxes) {
      if (document.contains(box) && resolveSessionId(box) === sessionId) {
        return boxRegistry.get(box);
      }
    }
    return fallbackRecord || null;
  }

  function onResult(payload) {
    if (!payload || !payload.reqId) return;
    const inflight = inFlightReqs.get(payload.reqId);
    if (!inflight) return;
    inFlightReqs.delete(payload.reqId);

    const bucket = getSessionBucket(inflight.sessionId);
    if (bucket.activeReqId !== payload.reqId || bucket.activeSeq !== inflight.seq) {
      return;
    }

    bucket.isEnhancing = false;
    bucket.activeReqId = null;
    const record = findRecordForSession(inflight.sessionId, inflight.record);

    if (!payload.ok) {
      renderAllRecords();
      if (payload.code !== 'aborted') {
        showToast(record, payload.error || '增强失败，请检查模型配置', 'error');
      }
      return;
    }

    const editable = record?.editable;
    if (!editable || !document.contains(editable)) {
      renderAllRecords();
      return;
    }

    // seq / 内容一致性校验：避免用户等待期间已经改写输入框后被覆盖
    const currentInfo = readEditorInfo(editable);
    if (normalizeCompareText(currentInfo.text) !== normalizeCompareText(bucket.beforeText)) {
      renderAllRecords();
      showToast(record, '检测到您已修改输入内容，已跳过自动覆盖');
      return;
    }

    bucket.isApplying = true;
    const wrote = writeTextIntoEditable(editable, payload.text, bucket.preservedInlineNodes);
    const updatedInfo = readEditorInfo(editable);
    setTimeout(() => {
      bucket.isApplying = false;
    }, 150);

    if (wrote) {
      bucket.hasEnhanced = true;
      bucket.afterText = updatedInfo.text || payload.text;
      renderAllRecords();
    } else {
      renderAllRecords();
      showToast(record, '写回输入框失败，请重试', 'error');
    }
  }

  function mountBox(box) {
    if (!box || boxRegistry.has(box)) return;
    if (box.closest(NON_MAIN_SELECTOR)) return;

    const footerRight = box.querySelector('.agy-composer-footer > div:last-child');
    const editable = box.querySelector('[data-lexical-editor="true"], [contenteditable="true"], textarea');
    if (!footerRight || !editable) return;

    // 清理可能残留的旧宿主元素
    for (const stale of footerRight.querySelectorAll(':scope > [data-agy-prompt-enhancer]')) {
      stale.remove();
    }

    const host = document.createElement('div');
    host.setAttribute('data-agy-prompt-enhancer', '');
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = HOST_CSS;

    const wrap = document.createElement('div');
    wrap.className = 'ape-wrap';

    const revertBtn = document.createElement('button');
    revertBtn.type = 'button';
    revertBtn.className = 'ape-btn is-revert';
    revertBtn.hidden = true;
    revertBtn.innerHTML = `<svg class="ape-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg><span>撤销</span>`;

    const enhanceBtn = document.createElement('button');
    enhanceBtn.type = 'button';
    enhanceBtn.className = 'ape-btn';

    const toastEl = document.createElement('div');
    toastEl.className = 'ape-toast';

    wrap.append(revertBtn, enhanceBtn, toastEl);
    shadow.append(style, wrap);

    // 挂载到右侧按钮组最前面，避免占用左侧 agy-capsule 空间
    footerRight.insertBefore(host, footerRight.firstChild);

    const record = {
      box,
      editable,
      host,
      enhanceBtn,
      revertBtn,
      toastEl,
      toastTimer: null,
      sessionId: resolveSessionId(box),
      dispose: null,
    };

    const onPreventFocusLoss = (e) => {
      e.preventDefault();
    };
    const onEnhanceClick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      triggerEnhance(record);
    };
    const onRevertClick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      triggerRevert(record);
    };

    enhanceBtn.addEventListener('mousedown', onPreventFocusLoss);
    revertBtn.addEventListener('mousedown', onPreventFocusLoss);
    enhanceBtn.addEventListener('click', onEnhanceClick);
    revertBtn.addEventListener('click', onRevertClick);

    const onKeyDown = (e) => {
      if (!config.enabled) return;
      if (config.shortcutEnabled && e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'e' || e.key === 'E')) {
        e.preventDefault();
        e.stopPropagation();
        triggerEnhance(record);
        return;
      }
      if (e.key === 'Escape') {
        const bucket = getSessionBucket(resolveSessionId(box));
        if (bucket.isEnhancing) {
          e.preventDefault();
          e.stopPropagation();
          triggerEnhance(record);
        }
      }
    };
    editable.addEventListener('keydown', onKeyDown, true);

    const onEditorChanged = () => {
      const sid = resolveSessionId(box);
      const bucket = getSessionBucket(sid);
      if (bucket.isApplying) {
        renderRecord(record);
        return;
      }
      if (bucket.hasEnhanced) {
        const cur = normalizeCompareText(readEditorInfo(editable).text);
        if (cur !== normalizeCompareText(bucket.afterText)) {
          bucket.hasEnhanced = false;
        }
      }
      renderRecord(record);
    };

    let unregisterLexical = null;
    const editor = editable.__lexicalEditor;
    if (editor && typeof editor.registerUpdateListener === 'function') {
      unregisterLexical = editor.registerUpdateListener(() => onEditorChanged());
    }
    editable.addEventListener('input', onEditorChanged);

    record.dispose = () => {
      clearTimeout(record.toastTimer);
      enhanceBtn.removeEventListener('mousedown', onPreventFocusLoss);
      revertBtn.removeEventListener('mousedown', onPreventFocusLoss);
      enhanceBtn.removeEventListener('click', onEnhanceClick);
      revertBtn.removeEventListener('click', onRevertClick);
      editable.removeEventListener('keydown', onKeyDown, true);
      editable.removeEventListener('input', onEditorChanged);
      try { unregisterLexical?.(); } catch {}
      host.remove();
    };

    boxRegistry.set(box, record);
    mountedBoxes.add(box);
    renderRecord(record);
  }

  function scan() {
    if (disposed) return;
    for (const box of document.querySelectorAll('[data-testid="agent-input-box"]')) {
      if (box.closest(NON_MAIN_SELECTOR)) continue;
      if (!boxRegistry.has(box)) {
        mountBox(box);
      } else {
        const rec = boxRegistry.get(box);
        if (!rec.host.isConnected) {
          try { rec.dispose(); } catch {}
          boxRegistry.delete(box);
          mountedBoxes.delete(box);
          mountBox(box);
        }
      }
    }
    renderAllRecords();
  }

  let scanRaf = 0;
  const observer = new MutationObserver(() => {
    if (scanRaf || disposed) return;
    scanRaf = requestAnimationFrame(() => {
      scanRaf = 0;
      scan();
    });
  });
  observer.observe(document.body, { childList: true, subtree: true });

  const heartbeat = setInterval(scan, 1800);

  globalThis.__agyPromptEnhancer = {
    ownerTs: instanceTs,
    hash: bundleHash,
    scan,
    onResult,
    setConfig(next) {
      config = {
        enabled: Boolean(next?.enabled ?? true),
        shortcutEnabled: Boolean(next?.shortcutEnabled ?? true),
      };
      renderAllRecords();
    },
    dispose() {
      disposed = true;
      clearInterval(heartbeat);
      if (scanRaf) cancelAnimationFrame(scanRaf);
      observer.disconnect();
      for (const box of [...mountedBoxes]) {
        const rec = boxRegistry.get(box);
        try { rec?.dispose?.(); } catch {}
        boxRegistry.delete(box);
      }
      mountedBoxes.clear();
      if (globalThis.__agyPromptEnhancer?.ownerTs === instanceTs) {
        delete globalThis.__agyPromptEnhancer;
      }
    },
  };

  scan();
  return 'mounted';
}

/**
 * 打包注入客户端的独立可执行 JS 字符串
 */
export function buildClientBundle(instanceTs, initialConfig) {
  const source = [
    extractTextFromLexicalJson.toString(),
    collectNonTextInlineNodes.toString(),
    reconstructLexicalNode.toString(),
    replaceLexicalWithText.toString(),
    restoreLexicalFromJson.toString(),
    installEnhancerRuntime.toString(),
  ].join('\n');
  const hash = createHash('sha256').update(source).digest('hex').slice(0, 16);
  const code = `(()=>{try{${source}\nreturn installEnhancerRuntime(${Number(instanceTs)},${JSON.stringify(hash)},${JSON.stringify(initialConfig)},${JSON.stringify(BRIDGE_BINDING)});}catch(e){return 'error:'+(e&&e.message||e);}})()`;
  return { code, hash };
}

/**
 * 启动后台 CDP 注入管理器
 * @param {object} options
 * @param {() => object} options.getSettings 获取最新配置
 * @param {(req: { text: string, signal: AbortSignal }) => Promise<object>} options.onEnhance
 * @param {string} [options.portFile]
 */
export function startCdpInjector(options = {}) {
  const portFile = options.portFile || resolveDefaultPortFile();
  const instanceTs = Date.now();
  const sockets = new Map(); // targetId -> { ws, idSeq, pending, closed }
  const inFlight = new Map(); // reqId -> { controller, targetId }
  let stopped = false;
  let busy = false;
  let cdpState = 'starting';
  let mountedCount = 0;
  let lastError = '';

  function publicConfig() {
    const s = options.getSettings?.() || {};
    return {
      enabled: Boolean(s.enabled ?? true),
      shortcutEnabled: Boolean(s.shortcutEnabled ?? true),
    };
  }

  function sendCommand(entry, method, params = {}) {
    if (!entry || entry.closed || entry.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP socket closed'));
    }
    const id = ++entry.idSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        entry.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 6000);
      entry.pending.set(id, {
        resolve: (val) => { clearTimeout(timer); resolve(val); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      entry.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  function evaluate(entry, expression) {
    return sendCommand(entry, 'Runtime.evaluate', { expression, returnByValue: true })
      .then(res => res?.result?.value);
  }

  async function handleBindingCall(targetId, entry, params) {
    if (params?.name !== BRIDGE_BINDING) return;
    let msg;
    try {
      msg = JSON.parse(params.payload || '{}');
    } catch {
      return;
    }

    if (msg.type === 'cancel' && msg.reqId) {
      const task = inFlight.get(msg.reqId);
      if (task) {
        task.controller.abort();
        inFlight.delete(msg.reqId);
      }
      return;
    }

    if (msg.type === 'enhance' && msg.reqId) {
      const controller = new AbortController();
      inFlight.set(msg.reqId, { controller, targetId });
      let result;
      try {
        result = await options.onEnhance({
          text: msg.text,
          signal: controller.signal,
          sessionId: msg.sessionId,
        });
      } catch (err) {
        result = { ok: false, code: 'unknown', error: err?.message || '未知异常' };
      } finally {
        inFlight.delete(msg.reqId);
      }

      if (!stopped && !entry.closed) {
        const payload = { reqId: msg.reqId, ...result };
        await evaluate(entry, `globalThis.__agyPromptEnhancer?.onResult(${JSON.stringify(payload)})`).catch(() => {});
      }
    }
  }

  function retireSocket(targetId) {
    const entry = sockets.get(targetId);
    if (!entry) return;
    entry.closed = true;
    for (const [reqId, task] of inFlight.entries()) {
      if (task.targetId === targetId) {
        task.controller.abort();
        inFlight.delete(reqId);
      }
    }
    for (const waiter of entry.pending.values()) {
      waiter.reject(new Error('CDP connection retired'));
    }
    entry.pending.clear();
    try { entry.ws.close(); } catch {}
    sockets.delete(targetId);
  }

  async function ensureSocket(target) {
    if (sockets.has(target.id)) return sockets.get(target.id);
    if (!target.webSocketDebuggerUrl) return null;

    const ws = new WebSocket(target.webSocketDebuggerUrl);
    const entry = { ws, idSeq: 0, pending: new Map(), closed: false };
    sockets.set(target.id, entry);

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WebSocket connect timeout')), 5000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = (err) => { clearTimeout(timer); reject(new Error(err?.message || 'WebSocket error')); };
    }).catch((err) => {
      retireSocket(target.id);
      throw err;
    });

    ws.onmessage = (ev) => {
      let data;
      try { data = JSON.parse(ev.data); } catch { return; }
      if (data.id && entry.pending.has(data.id)) {
        const waiter = entry.pending.get(data.id);
        entry.pending.delete(data.id);
        if (data.error) waiter.reject(new Error(data.error.message || 'CDP error'));
        else waiter.resolve(data.result);
        return;
      }
      if (data.method === 'Runtime.bindingCalled') {
        void handleBindingCall(target.id, entry, data.params);
      }
    };
    ws.onclose = () => retireSocket(target.id);
    ws.onerror = () => retireSocket(target.id);

    await sendCommand(entry, 'Runtime.enable');
    await sendCommand(entry, 'Runtime.addBinding', { name: BRIDGE_BINDING });
    return entry;
  }

  async function tick() {
    if (stopped || busy) return;
    busy = true;
    try {
      if (!existsSync(portFile)) {
        cdpState = 'no-port-file';
        mountedCount = 0;
        lastError = `未找到调试端口文件 ${portFile}（请从带 --remote-debugging-port=0 的快捷方式启动 Antigravity）`;
        return;
      }

      const portLine = readFileSync(portFile, 'utf-8').trim().split(/\r?\n/)[0];
      const port = Number(portLine);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        cdpState = 'bad-port';
        mountedCount = 0;
        lastError = `无效调试端口: ${portLine}`;
        return;
      }

      const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) {
        cdpState = 'unreachable';
        mountedCount = 0;
        lastError = `CDP 端点响应异常 (${res.status})`;
        return;
      }

      const targets = await res.json();
      const pages = Array.isArray(targets)
        ? targets.filter(t => t?.type === 'page' && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(t.url || ''))
        : [];

      const activeIds = new Set(pages.map(p => p.id));
      for (const oldId of [...sockets.keys()]) {
        if (!activeIds.has(oldId)) retireSocket(oldId);
      }

      if (pages.length === 0) {
        cdpState = 'no-page';
        mountedCount = 0;
        lastError = '未发现可注入的 Antigravity 主窗口页面';
        return;
      }

      const cfg = publicConfig();
      const { code, hash } = buildClientBundle(instanceTs, cfg);
      let okCount = 0;

      for (const page of pages) {
        try {
          const entry = await ensureSocket(page);
          if (!entry) continue;
          const currentHash = await evaluate(entry, 'globalThis.__agyPromptEnhancer?.hash ?? ""');
          if (currentHash !== hash) {
            const mountRes = await evaluate(entry, code);
            if (mountRes && !String(mountRes).startsWith('error:')) okCount++;
          } else {
            okCount++;
          }
        } catch (err) {
          retireSocket(page.id);
          lastError = err?.message || '页面注入失败';
        }
      }

      mountedCount = okCount;
      cdpState = okCount > 0 ? 'ok' : 'inject-failed';
      if (okCount > 0) lastError = '';
    } catch (err) {
      cdpState = 'unreachable';
      mountedCount = 0;
      lastError = err?.message || '连接 CDP 失败';
    } finally {
      busy = false;
    }
  }

  async function pushConfig() {
    const cfg = JSON.stringify(publicConfig());
    for (const [targetId, entry] of [...sockets.entries()]) {
      await evaluate(entry, `globalThis.__agyPromptEnhancer?.setConfig(${cfg})`).catch(() => {
        retireSocket(targetId);
      });
    }
  }

  async function stop() {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    for (const task of inFlight.values()) {
      task.controller.abort();
    }
    inFlight.clear();
    for (const [targetId, entry] of [...sockets.entries()]) {
      await evaluate(entry, 'globalThis.__agyPromptEnhancer?.dispose()').catch(() => {});
      retireSocket(targetId);
    }
  }

  const timer = setInterval(() => { void tick(); }, POLL_INTERVAL_MS);
  timer.unref?.();
  void tick();

  return {
    tick,
    pushConfig,
    stop,
    status: () => ({
      state: cdpState,
      mountedCount,
      portFile,
      error: lastError,
    }),
  };
}
