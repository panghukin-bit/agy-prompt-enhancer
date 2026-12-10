import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {
  createProxyFetch,
  parseWindowsProxyRegistry,
  readWindowsSystemProxy,
  resolveProxyForUrl,
} from '../plugin/sidecars/prompt_enhancer/proxy_fetch.mjs';

function listenServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(addr.port);
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });
}

test('parseWindowsProxyRegistry 解析启用/禁用、单一代理、分协议代理与绕过规则', () => {
  const singleOut = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
    ProxyOverride    REG_SZ    localhost;127.*;<local>
`;
  assert.deepEqual(parseWindowsProxyRegistry(singleOut), {
    enabled: true,
    server: '127.0.0.1:7890',
    override: 'localhost;127.*;<local>',
  });

  const disabledOut = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x0
    ProxyServer    REG_SZ    127.0.0.1:10090
`;
  assert.deepEqual(parseWindowsProxyRegistry(disabledOut), {
    enabled: false,
    server: '127.0.0.1:10090',
    override: '',
  });

  const multiOut = `
    ProxyEnable    REG_DWORD    1
    ProxyServer    REG_SZ    http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080
    ProxyOverride    REG_SZ    *.internal;10.*
`;
  assert.deepEqual(parseWindowsProxyRegistry(multiOut), {
    enabled: true,
    server: 'http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080',
    override: '*.internal;10.*',
  });

  // 非 win32 平台安全返回关闭状态
  assert.deepEqual(readWindowsSystemProxy({ platform: 'linux' }), {
    enabled: false,
    server: '',
    override: '',
  });
});

test('resolveProxyForUrl 严格遵循回环直连、环境变量优先、Windows 系统代理与绕过回退规则', () => {
  const winProxy = {
    enabled: true,
    server: '127.0.0.1:7890',
    override: '127.*;*.corp.local;<local>',
  };

  // 1. 本地回环强制直连（即使同时配置了环境变量和系统代理）
  for (const loopbackUrl of [
    'http://localhost:11434/api/chat',
    'http://127.0.0.1:11434/api/chat',
    'http://[::1]:11434/api/chat',
  ]) {
    const res = resolveProxyForUrl(loopbackUrl, {
      env: { HTTP_PROXY: 'http://127.0.0.1:9999', HTTPS_PROXY: 'http://127.0.0.1:9999' },
      platform: 'win32',
      windowsProxy: winProxy,
    });
    assert.deepEqual(res, { proxyUrl: null, source: 'direct', bypassed: true });
  }

  // 2. 环境变量代理优先于 Windows 系统代理（且无协议前缀自动补全 http://）
  const envFirst = resolveProxyForUrl('https://api.openai.com/v1/chat/completions', {
    env: { HTTPS_PROXY: '127.0.0.1:9000' },
    platform: 'win32',
    windowsProxy: winProxy,
  });
  assert.deepEqual(envFirst, {
    proxyUrl: 'http://127.0.0.1:9000/',
    source: 'env',
    bypassed: false,
  });

  // 3. NO_PROXY 命中时直接回退直连，不再使用 Windows 系统代理
  const noProxyRes = resolveProxyForUrl('https://api.deepseek.com/v1/chat/completions', {
    env: { NO_PROXY: '.deepseek.com,example.org' },
    platform: 'win32',
    windowsProxy: winProxy,
  });
  assert.deepEqual(noProxyRes, { proxyUrl: null, source: 'direct', bypassed: true });

  // 4. 未设置环境变量时，自动跟随 Windows 系统代理
  const winFallback = resolveProxyForUrl('https://agy-enhance-proxy.panghukin.workers.dev/v1/chat/completions', {
    env: {},
    platform: 'win32',
    windowsProxy: winProxy,
  });
  assert.deepEqual(winFallback, {
    proxyUrl: 'http://127.0.0.1:7890/',
    source: 'windows_system',
    bypassed: false,
  });

  // 5. Windows ProxyOverride 命中 <local> 与 *.corp.local 时回退直连
  assert.deepEqual(
    resolveProxyForUrl('http://intranet/api', { env: {}, platform: 'win32', windowsProxy: winProxy }),
    { proxyUrl: null, source: 'direct', bypassed: true },
  );
  assert.deepEqual(
    resolveProxyForUrl('https://git.corp.local/api', { env: {}, platform: 'win32', windowsProxy: winProxy }),
    { proxyUrl: null, source: 'direct', bypassed: true },
  );

  // 6. 分协议系统代理按目标协议选取（https 优先 https=，其次 http=）
  const multiWin = {
    enabled: true,
    server: 'http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080',
    override: '',
  };
  assert.equal(
    resolveProxyForUrl('https://api.github.com/repos', { env: {}, platform: 'win32', windowsProxy: multiWin }).proxyUrl,
    'http://127.0.0.1:8443/',
  );
  assert.equal(
    resolveProxyForUrl('http://example.com/test', { env: {}, platform: 'win32', windowsProxy: multiWin }).proxyUrl,
    'http://127.0.0.1:8080/',
  );

  // 7. 不支持的 socks5:// 环境变量安全回退为直连（无可用 HTTP 代理时）
  const socksRes = resolveProxyForUrl('https://api.openai.com/v1', {
    env: { ALL_PROXY: 'socks5://127.0.0.1:1080' },
    platform: 'linux',
  });
  assert.deepEqual(socksRes, { proxyUrl: null, source: 'direct', bypassed: false });
});

test('proxyFetch 支持经 HTTP 代理转发 POST 请求及 CONNECT 鉴权与错误处理', async () => {
  const seenUpstream = [];
  const upstreamServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      seenUpstream.push({
        method: req.method,
        url: req.url,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, relayed: true }));
    });
  });
  const upstreamPort = await listenServer(upstreamServer);

  const seenConnects = [];
  let nextConnectStatus = 200;
  const proxyServer = http.createServer((req, res) => {
    // 处理 HTTP 绝对 URI 代理转发
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const targetUrl = new URL(req.url);
      const fwd = http.request({
        host: '127.0.0.1',
        port: upstreamPort,
        method: req.method,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        headers: { 'Content-Type': req.headers['content-type'] || 'application/json' },
      }, (upRes) => {
        res.writeHead(upRes.statusCode || 200, upRes.headers);
        upRes.pipe(res);
      });
      fwd.write(Buffer.concat(chunks));
      fwd.end();
    });
  });

  proxyServer.on('connect', (req, clientSocket) => {
    seenConnects.push({
      url: req.url,
      proxyAuth: req.headers['proxy-authorization'] || '',
    });
    if (nextConnectStatus !== 200) {
      clientSocket.write(`HTTP/1.1 ${nextConnectStatus} Proxy Auth Required\r\nConnection: close\r\n\r\n`);
      clientSocket.destroy();
      return;
    }
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    clientSocket.destroy();
  });

  const proxyPort = await listenServer(proxyServer);

  try {
    // 1. 验证 Windows 系统代理路径下的 HTTP 正向代理 POST JSON
    const pFetchWin = createProxyFetch({
      env: {},
      platform: 'win32',
      getWindowsProxy: () => ({
        enabled: true,
        server: `127.0.0.1:${proxyPort}`,
        override: '<local>',
      }),
      directFetch: async () => {
        throw new Error('不应走直连');
      },
    });

    const resp = await pFetchWin('http://upstream.example.test/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '优化登录页' }),
    });
    assert.equal(resp.status, 200);
    const json = await resp.json();
    assert.deepEqual(json, { ok: true, relayed: true });
    assert.equal(seenUpstream.length, 1);
    assert.equal(seenUpstream[0].url, '/v1/chat/completions');
    assert.match(seenUpstream[0].body, /优化登录页/);

    // 2. 验证 HTTPS 目标发起 CONNECT 隧道并携带 Basic Proxy-Authorization（且 407 报错不静默吞掉）
    nextConnectStatus = 407;
    const pFetchAuth = createProxyFetch({
      env: { HTTPS_PROXY: `http://alice:s3cr3t@127.0.0.1:${proxyPort}` },
      platform: 'win32',
      directFetch: async () => {
        throw new Error('代理返回 407 时不应静默回退直连');
      },
    });

    await assert.rejects(
      () => pFetchAuth('https://api.example.test/v1/models', { method: 'GET' }),
      /代理隧道建立失败 \(HTTP 407/,
    );
    assert.equal(seenConnects.length, 1);
    assert.equal(seenConnects[0].url, 'api.example.test:443');
    assert.equal(
      seenConnects[0].proxyAuth,
      `Basic ${Buffer.from('alice:s3cr3t').toString('base64')}`,
    );
  } finally {
    await closeServer(proxyServer);
    await closeServer(upstreamServer);
  }
});

test('proxyFetch 在 AbortController 中止时立即退出，且在代理建连失败时自动回退直连', async () => {
  // 1. 验证 AbortSignal 及时中止代理请求
  const hangingProxy = http.createServer(() => {
    // 故意挂起响应，等待客户端 AbortController 中止
  });
  const hangingPort = await listenServer(hangingProxy);

  try {
    const pFetchAbort = createProxyFetch({
      env: { HTTP_PROXY: `http://127.0.0.1:${hangingPort}` },
      platform: 'win32',
    });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 30);

    await assert.rejects(
      () => pFetchAbort('http://slow.example.test/v1', { signal: ac.signal }),
      (err) => err?.name === 'AbortError',
    );
  } finally {
    await closeServer(hangingProxy);
  }

  // 2. 验证代理端口不可达（ECONNREFUSED）时自动静默回退直连
  const unusedServer = http.createServer();
  const deadPort = await listenServer(unusedServer);
  await closeServer(unusedServer);

  let directCalled = 0;
  const pFetchFallback = createProxyFetch({
    env: {},
    platform: 'win32',
    getWindowsProxy: () => ({
      enabled: true,
      server: `127.0.0.1:${deadPort}`,
      override: '',
    }),
    directFetch: async (url) => {
      directCalled++;
      return new Response(JSON.stringify({ ok: true, fallbackFrom: url }), { status: 200 });
    },
  });

  const fallbackRes = await pFetchFallback('https://api.deepseek.com/v1/chat/completions', {
    method: 'POST',
    body: '{}',
  });
  assert.equal(directCalled, 1);
  assert.equal(fallbackRes.status, 200);
  const body = await fallbackRes.json();
  assert.equal(body.ok, true);
});

test('proxyFetch 在 HTTPS CONNECT 200 后真正通过隧道发送 TLS ClientHello（不绕过代理直连）', async () => {
  let receivedClientHello = false;
  const tunnelSockets = [];
  const connectProxy = http.createServer();

  connectProxy.on('connect', (req, clientSocket) => {
    assert.equal(req.url, 'nonexistent.invalid.test:443');
    tunnelSockets.push(clientSocket);
    clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    clientSocket.once('data', (chunk) => {
      // TLS Record: ContentType=0x16 (Handshake), LegacyVersion=0x03 0x01..0x03
      if (chunk.length >= 2 && chunk[0] === 0x16 && chunk[1] === 0x03) {
        receivedClientHello = true;
      }
      clientSocket.destroy();
    });
  });

  const proxyPort = await listenServer(connectProxy);
  try {
    const pFetchHttps = createProxyFetch({
      env: {},
      platform: 'win32',
      getWindowsProxy: () => ({
        enabled: true,
        server: `127.0.0.1:${proxyPort}`,
        override: '<local>',
      }),
      directFetch: async () => {
        throw new Error('不应绕过代理走直连');
      },
    });

    await assert.rejects(
      () => pFetchHttps('https://nonexistent.invalid.test/v1/chat/completions', {
        method: 'POST',
        body: '{}',
      }),
      (err) => err?.code !== 'ENOTFOUND',
    );
    assert.equal(receivedClientHello, true, '必须向代理隧道写入 TLS ClientHello，而非绕过代理直接发起直连');
  } finally {
    for (const s of tunnelSockets) {
      try { s.destroy(); } catch {}
    }
    await closeServer(connectProxy);
  }
});
