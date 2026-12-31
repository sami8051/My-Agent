import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startGateway } from '../gateway.mjs';
import { createPhones } from '../phones.mjs';
import { freePort, sleep, waitFor } from './helpers.mjs';

const ENGINE_KEY = 'engine-key-secret-0123456789-abcdefghijkl';
const APPS_KEY = 'my-apps-phone-key-secret-0123456789-abcdefgh';

async function startFake(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const record = { method: req.method, url: req.url, headers: { ...req.headers }, bodyBytes: 0 };
    requests.push(record);
    Promise.resolve(handler(req, res, record)).catch(() => {
      try { res.destroy(); } catch { /* gone */ }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
    server,
    requests,
    origin: `http://127.0.0.1:${port}`,
    address: `127.0.0.1:${port}`,
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      });
    },
  };
}

function readAll(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

async function echoHandler(req, res, record) {
  if (req.url.startsWith('/api/head')) {
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '10' });
    res.end(req.method === 'HEAD' ? undefined : '0123456789');
    return;
  }
  if (req.url.startsWith('/api/file')) {
    if (req.headers.range) {
      res.writeHead(206, {
        'content-type': 'text/plain',
        'content-range': 'bytes 2-5/10',
        'content-length': '4',
      });
      res.end('2345');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '10' });
    res.end('0123456789');
    return;
  }
  if (req.url.startsWith('/api/slow')) {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.write('part');
    setTimeout(() => {
      try { req.socket.destroy(); } catch { /* gone */ }
    }, 25);
    return;
  }
  const body = await readAll(req);
  record.bodyBytes = body.length;
  record.bodyText = body.toString('utf8');
  const answer = JSON.stringify({
    method: req.method,
    url: req.url,
    headers: req.headers,
    bodyLength: body.length,
    bodyText: record.bodyText,
  });
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(answer) });
  res.end(answer);
}

function request(port, { method = 'GET', path: urlPath = '/', headers = {}, body, timeoutMs = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers, agent: false }, (res) => {
      const chunks = [];
      let aborted = false;
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('aborted', () => { aborted = true; });
      res.on('error', () => { aborted = true; });
      res.on('close', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const buffer = Buffer.concat(chunks);
        const text = buffer.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: buffer,
          text,
          json,
          aborted,
          complete: res.complete,
        });
      });
    });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      req.destroy(new Error('test client timeout'));
      reject(new Error('test client timeout'));
    }, timeoutMs);
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    if (body !== undefined && body !== null) req.write(body);
    req.end();
  });
}

function rawExchange(port, text, { timeoutMs = 1500 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let data = '';
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch { /* gone */ }
      resolve(data);
    };
    const timer = setTimeout(finish, timeoutMs);
    socket.on('connect', () => socket.write(text));
    socket.on('data', (chunk) => { data += chunk.toString('utf8'); });
    socket.on('end', finish);
    socket.on('close', finish);
    socket.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

function makePhones(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-phones-'));
  const phones = createPhones({ file: path.join(dir, 'phones.json'), log: () => {}, ...options });
  return {
    phones,
    dir,
    cleanup() {
      phones.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function confirmedPhone(phones, name = 'Test phone') {
  const added = phones.add(name);
  phones.authenticate(added.token, 'setup-sender');
  return { id: added.id, token: added.token };
}

async function startTestGateway({ phones, engine, myApps, options = {} }) {
  const port = await freePort();
  const logs = [];
  const gateway = await startGateway({
    port,
    engine,
    myApps,
    phones,
    log: (line) => logs.push(line),
    publicHost: () => 'pc.tail1234.ts.net',
    ...options,
  });
  return { gateway, port, logs };
}

test('right key passes to the engine with the engine key and host, and strips outside headers', async () => {
  const store = makePhones();
  const engine = await startFake(echoHandler);
  const apps = await startFake(echoHandler);
  const { token } = confirmedPhone(store.phones);
  const engineInfo = { address: engine.origin, key: ENGINE_KEY, host: 'engine-host.example:4310' };
  const appsInfo = { address: apps.origin, key: APPS_KEY };
  const { gateway, port, logs } = await startTestGateway({
    phones: store.phones,
    engine: () => engineInfo,
    myApps: () => appsInfo,
  });
  try {
    assert.equal(gateway.address, '127.0.0.1');
    assert.equal(gateway.server.address().address, '127.0.0.1');
    const result = await request(port, {
      method: 'POST',
      path: '/api/state?x=1',
      headers: {
        authorization: `Bearer ${token}`,
        host: 'pc.tail1234.ts.net',
        cookie: 'a=b',
        'proxy-connection': 'keep-alive',
        'x-forwarded-for': '203.0.113.5',
        'x-forwarded-proto': 'https',
        'x-nod-internal': 'secret',
        'x-nod-foo': 'bar',
        'x-custom': 'ok',
        'content-type': 'application/json',
        range: 'bytes=0-3',
      },
      body: '{"a":1}',
    });
    assert.equal(result.status, 200);
    assert.equal(engine.requests.length, 1);
    const seen = engine.requests[0];
    assert.equal(seen.method, 'POST');
    assert.equal(seen.url, '/api/state?x=1');
    assert.equal(seen.headers.host, 'engine-host.example:4310');
    assert.equal(seen.headers['x-nod-desktop-token'], ENGINE_KEY);
    assert.equal(seen.headers.authorization, undefined, 'the engine never gets a bearer token');
    assert.equal(seen.headers.origin, undefined);
    assert.equal(seen.headers.cookie, undefined);
    assert.equal(seen.headers['proxy-connection'], undefined);
    assert.equal(seen.headers['x-forwarded-for'], undefined);
    assert.equal(seen.headers['x-forwarded-proto'], undefined);
    assert.equal(seen.headers['x-nod-internal'], undefined);
    assert.equal(seen.headers['x-nod-foo'], undefined);
    assert.equal(seen.headers['x-custom'], 'ok');
    assert.equal(seen.headers.range, 'bytes=0-3');
    assert.equal(seen.bodyBytes, 7);
    assert.equal(result.json.headers['x-nod-desktop-token'], ENGINE_KEY);
    assert.equal(result.json.headers.authorization, undefined);
    assert.ok(!JSON.stringify(result.json.headers).includes(token));
    const allLogs = logs.join('\n');
    assert.ok(!allLogs.includes(token));
    assert.ok(!allLogs.includes(ENGINE_KEY));
    assert.ok(!allLogs.includes(APPS_KEY));
  } finally {
    await gateway.close();
    await engine.close();
    await apps.close();
    store.cleanup();
  }
});

test('missing, wrong, removed, cancelled and expired keys are refused; a pending key confirms at first use', async () => {
  let clock = Date.now();
  const store = makePhones({
    codeTtlMs: 10000,
    wrongPauseBaseMs: 0,
    wrongPauseMaxMs: 0,
    now: () => clock,
  });
  const engine = await startFake(echoHandler);
  const { token } = confirmedPhone(store.phones);
  const removed = confirmedPhone(store.phones, 'Removed phone');
  store.phones.remove(removed.id);
  const cancelled = store.phones.add('Cancelled phone');
  cancelled.cancel();
  const pending = store.phones.add('Pending phone');
  const expired = store.phones.add('Expired phone');
  const { gateway, port, logs } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => null,
  });
  try {
    const missing = await request(port, { path: '/api/state' });
    assert.equal(missing.status, 401);
    const wrong = await request(port, { path: '/api/state', headers: { authorization: 'Bearer not-a-real-key' } });
    assert.equal(wrong.status, 401);
    const removedResult = await request(port, { path: '/api/state', headers: { authorization: `Bearer ${removed.token}` } });
    assert.equal(removedResult.status, 401);
    const cancelledResult = await request(port, { path: '/api/state', headers: { authorization: `Bearer ${cancelled.token}` } });
    assert.equal(cancelledResult.status, 401);
    assert.equal(engine.requests.length, 0);

    const pendingResult = await request(port, { path: '/api/state', headers: { authorization: `Bearer ${pending.token}` } });
    assert.equal(pendingResult.status, 200, 'the first right use confirms the pending key');
    assert.ok(store.phones.list().some((phone) => phone.name === 'Pending phone'));
    assert.equal(engine.requests.length, 1);

    clock += 10001;
    const expiredResult = await request(port, { path: '/api/state', headers: { authorization: `Bearer ${expired.token}` } });
    assert.equal(expiredResult.status, 401);
    assert.equal(engine.requests.length, 1);

    for (const result of [missing, wrong, removedResult, cancelledResult, expiredResult]) {
      assert.ok(result.text.length > 0);
      assert.ok(!result.text.includes(token));
      assert.ok(!result.text.includes(ENGINE_KEY));
    }
    const allLogs = logs.join('\n');
    assert.ok(!allLogs.includes(token));
    assert.ok(!allLogs.includes(removed.token));
    assert.ok(!allLogs.includes(pending.token));
    assert.ok(!allLogs.includes(ENGINE_KEY));
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('engine null gives 503 with text and Retry-After, and My apps goes to its own service with its own key', async () => {
  const store = makePhones();
  const engine = await startFake(echoHandler);
  const apps = await startFake((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, url: req.url, authorization: req.headers.authorization, host: req.headers.host }));
  });
  const { token } = confirmedPhone(store.phones);
  let engineInfo = null;
  let appsInfo = null;
  const { gateway, port, logs } = await startTestGateway({
    phones: store.phones,
    engine: () => engineInfo,
    myApps: () => appsInfo,
  });
  try {
    const starting = await request(port, { path: '/api/state', headers: { authorization: `Bearer ${token}` } });
    assert.equal(starting.status, 503);
    assert.ok(starting.text.trim().length > 0);
    assert.ok(Number(starting.headers['retry-after']) >= 1);
    assert.ok(String(starting.headers['content-type']).startsWith('text/plain'));

    const appsStarting = await request(port, { path: '/my-apps/health', headers: { authorization: `Bearer ${token}` } });
    assert.equal(appsStarting.status, 503);
    assert.ok(appsStarting.text.trim().length > 0);
    assert.ok(Number(appsStarting.headers['retry-after']) >= 1);

    engineInfo = { address: engine.origin, key: ENGINE_KEY };
    const engineReady = await request(port, { path: '/api/state', headers: { authorization: `Bearer ${token}` } });
    assert.equal(engineReady.status, 200);
    const appsStillStarting = await request(port, { path: '/my-apps/health', headers: { authorization: `Bearer ${token}` } });
    assert.equal(appsStillStarting.status, 503);

    appsInfo = { address: apps.origin, key: APPS_KEY };
    const appsReady = await request(port, { path: '/my-apps/health?x=1', headers: { authorization: `Bearer ${token}` } });
    assert.equal(appsReady.status, 200);
    assert.equal(appsReady.json.authorization, `Bearer ${APPS_KEY}`);
    assert.equal(appsReady.json.url, '/my-apps/health?x=1');
    assert.equal(apps.requests.length, 1);
    assert.ok(!JSON.stringify(apps.requests[0].headers).includes(token));
    assert.equal(engine.requests.filter((item) => item.url.startsWith('/my-apps')).length, 0);
    assert.ok(!logs.join('\n').includes(token));
    assert.ok(!logs.join('\n').includes(APPS_KEY));
  } finally {
    await gateway.close();
    await engine.close();
    await apps.close();
    store.cleanup();
  }
});

test('paths outside /api/* and /my-apps/* answer 404', async () => {
  const store = makePhones();
  const engine = await startFake(echoHandler);
  const apps = await startFake(echoHandler);
  const { token } = confirmedPhone(store.phones);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => ({ address: apps.origin, key: APPS_KEY }),
  });
  try {
    for (const urlPath of ['/', '/api', '/my-apps', '/apiary/x', '/my-appsx/health', '/foo', '/index.html']) {
      const result = await request(port, { path: urlPath, headers: { authorization: `Bearer ${token}` } });
      assert.equal(result.status, 404, urlPath);
      assert.ok(result.text.length > 0);
    }
    assert.equal(engine.requests.length, 0);
    assert.equal(apps.requests.length, 0);
  } finally {
    await gateway.close();
    await engine.close();
    await apps.close();
    store.cleanup();
  }
});

test('bad paths are refused once and never reach the engine', async () => {
  const store = makePhones();
  const engine = await startFake(echoHandler);
  const { token } = confirmedPhone(store.phones);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => null,
  });
  try {
    const badPaths = [
      '/api/%2e%2e/x',
      '/api/../x',
      '/api/%2e/x',
      '/api/./x',
      '/api//x',
      '/api\\x',
      '/api/%2f',
      '/api/a%2fb',
      '/api/%5c',
      '/api/%252e%252e/x',
      '/api/%252E%252E/x',
      '/api/a%252fb',
      '/api/%255c',
      '/api/%252E%252F',
      '/api/%00',
      '/api/%0a',
      '/api/%zz',
      '/api/state/..',
      '/my-apps/%2e%2e/api',
      '/my-apps/%252e%252e/api',
    ];
    for (const urlPath of badPaths) {
      const result = await request(port, { path: urlPath, headers: { authorization: `Bearer ${token}` } });
      assert.equal(result.status, 400, urlPath);
    }
    assert.equal(engine.requests.length, 0);
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('a port already in use gives a clear error object and no other port', async () => {
  const store = makePhones();
  const blocked = net.createServer();
  await new Promise((resolve) => blocked.listen(0, '127.0.0.1', resolve));
  const port = blocked.address().port;
  try {
    await assert.rejects(
      () => startGateway({
        port,
        engine: () => null,
        myApps: () => null,
        phones: store.phones,
        log: () => {},
      }),
      (err) => {
        assert.equal(err.code, 'PORT_IN_USE');
        assert.equal(err.port, port);
        assert.ok(err.message.includes(String(port)));
        assert.ok(/in use/i.test(err.message));
        return true;
      },
    );
  } finally {
    await new Promise((resolve) => blocked.close(resolve));
    store.cleanup();
  }
});

test('Range and HEAD pass through', async () => {
  const store = makePhones();
  const engine = await startFake(echoHandler);
  const { token } = confirmedPhone(store.phones);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => null,
  });
  try {
    const range = await request(port, {
      path: '/api/file',
      headers: { authorization: `Bearer ${token}`, range: 'bytes=2-5' },
    });
    assert.equal(range.status, 206);
    assert.equal(range.headers['content-range'], 'bytes 2-5/10');
    assert.equal(range.headers['content-length'], '4');
    assert.equal(range.text, '2345');
    assert.equal(engine.requests[0].headers.range, 'bytes=2-5');

    const head = await request(port, {
      method: 'HEAD',
      path: '/api/head',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-length'], '10');
    assert.equal(head.body.length, 0);
    assert.equal(engine.requests[1].method, 'HEAD');
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('the engine not ready, gone in the middle, and back on another port', async () => {
  const store = makePhones();
  const engine = await startFake(echoHandler);
  const { token } = confirmedPhone(store.phones);
  let engineInfo = null;
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => engineInfo,
    myApps: () => null,
  });
  let second = null;
  try {
    const notReady = await request(port, { path: '/api/state', headers: { authorization: `Bearer ${token}` } });
    assert.equal(notReady.status, 503);

    engineInfo = { address: engine.origin, key: ENGINE_KEY };
    const ready = await request(port, { path: '/api/state', headers: { authorization: `Bearer ${token}` } });
    assert.equal(ready.status, 200);

    const gone = await request(port, { path: '/api/slow', headers: { authorization: `Bearer ${token}` } });
    assert.equal(gone.status, 200, 'the stream started before the engine went away');
    assert.ok(gone.text.startsWith('part'), 'the first part reached the phone');
    assert.equal(gone.complete, false, 'the phone response ends early when the engine goes away');
    assert.ok(gone.aborted || gone.complete === false, 'the phone sees a premature end');

    const closedPort = await freePort();
    engineInfo = { address: `127.0.0.1:${closedPort}`, key: ENGINE_KEY };
    const unreachable = await request(port, { path: '/api/state', headers: { authorization: `Bearer ${token}` } });
    assert.equal(unreachable.status, 502);
    assert.ok(unreachable.text.trim().length > 0);

    second = await startFake(echoHandler);
    engineInfo = { address: second.address, key: ENGINE_KEY };
    const back = await request(port, { path: '/api/state', headers: { authorization: `Bearer ${token}` } });
    assert.equal(back.status, 200);
    assert.equal(second.requests.length, 1);
  } finally {
    await gateway.close();
    await engine.close();
    if (second) await second.close();
    store.cleanup();
  }
});

test('WebSocket upgrades answer 404', async () => {
  const store = makePhones();
  const { token } = confirmedPhone(store.phones);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => null,
    myApps: () => null,
  });
  try {
    const raw = await rawExchange(port, [
      'GET /api/state HTTP/1.1',
      'Host: pc.tail1234.ts.net',
      `Authorization: Bearer ${token}`,
      'Connection: Upgrade',
      'Upgrade: websocket',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      'Sec-WebSocket-Version: 13',
      '',
      '',
    ].join('\r\n'));
    assert.ok(raw.startsWith('HTTP/1.1 404'), raw.split('\r\n')[0]);
  } finally {
    await gateway.close();
    store.cleanup();
  }
});

test('header size and header count limits', async () => {
  const store = makePhones();
  const engine = await startFake(echoHandler);
  const { token } = confirmedPhone(store.phones);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => null,
    options: { headerLimitBytes: 4096, maxHeaderCount: 5 },
  });
  try {
    const big = await rawExchange(port, [
      'GET /api/state HTTP/1.1',
      'Host: pc.tail1234.ts.net',
      `Authorization: Bearer ${token}`,
      `X-Big: ${'a'.repeat(6000)}`,
      '',
      '',
    ].join('\r\n'));
    assert.ok(big.includes('431'), big.split('\r\n')[0]);
    const many = await rawExchange(port, [
      'GET /api/state HTTP/1.1',
      'Host: pc.tail1234.ts.net',
      `Authorization: Bearer ${token}`,
      'X-A: 1',
      'X-B: 2',
      'X-C: 3',
      'X-D: 4',
      '',
      '',
    ].join('\r\n'));
    assert.ok(many.includes('431'), many.split('\r\n')[0]);
    assert.equal(engine.requests.length, 0);
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('connections per phone are limited and closing one frees a place', async () => {
  const store = makePhones();
  const engine = await startFake(async (req, res) => {
    if (req.url.startsWith('/api/stream')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write('data: open\n\n');
      return;
    }
    const body = await readAll(req);
    const text = `ok${body.length}`;
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(Buffer.byteLength(text)) });
    res.end(text);
  });
  const { token } = confirmedPhone(store.phones);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => null,
    options: { maxConnectionsPerPhone: 2 },
  });
  const openSockets = [];
  const openStream = () => new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let data = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`stream did not open: ${data}`));
    }, 2000);
    socket.on('connect', () => {
      socket.write([
        'GET /api/stream HTTP/1.1',
        'Host: pc.tail1234.ts.net',
        `Authorization: Bearer ${token}`,
        'Connection: close',
        '',
        '',
      ].join('\r\n'));
    });
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (!settled && data.includes('data: open')) {
        settled = true;
        clearTimeout(timer);
        resolve({ socket, data });
      }
    });
    socket.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    socket.on('close', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`stream closed early: ${data}`));
    });
  });
  try {
    const first = await openStream();
    openSockets.push(first.socket);
    assert.ok(first.data.startsWith('HTTP/1.1 200'));
    const second = await openStream();
    openSockets.push(second.socket);
    const third = await request(port, {
      method: 'POST',
      path: '/api/echo',
      headers: { authorization: `Bearer ${token}` },
      body: 'hi',
    });
    assert.equal(third.status, 429);
    assert.ok(third.text.trim().length > 0);

    first.socket.destroy();
    await sleep(100);
    const allowed = await request(port, {
      method: 'POST',
      path: '/api/echo',
      headers: { authorization: `Bearer ${token}` },
      body: 'hi',
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.text, 'ok2');
  } finally {
    for (const socket of openSockets) {
      try { socket.destroy(); } catch { /* gone */ }
    }
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('idle time closes idle sockets but not an open stream', async () => {
  const store = makePhones();
  const engine = await startFake(async (req, res) => {
    if (req.url.startsWith('/api/stream')) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write('data: open\n\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' });
    res.end('ok');
  });
  const { token } = confirmedPhone(store.phones);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => null,
    options: { idleMs: 120 },
  });
  try {
    const idleSocket = net.connect(port, '127.0.0.1');
    const idleClosed = new Promise((resolve) => idleSocket.on('close', () => resolve(true)));
    idleSocket.on('error', () => {});
    const closed = await Promise.race([idleClosed, sleep(1000).then(() => false)]);
    assert.equal(closed, true, 'a socket with no request is closed by the idle limit');

    const streamSocket = net.connect(port, '127.0.0.1');
    let received = '';
    const streamOpened = new Promise((resolve, reject) => {
      streamSocket.on('connect', () => {
        streamSocket.write([
          'GET /api/stream HTTP/1.1',
          'Host: pc.tail1234.ts.net',
          `Authorization: Bearer ${token}`,
          '',
          '',
        ].join('\r\n'));
      });
      streamSocket.on('data', (chunk) => {
        received += chunk.toString('utf8');
        if (received.includes('data: open')) resolve(true);
      });
      streamSocket.on('error', () => {});
      setTimeout(() => resolve(received.includes('data: open')), 1000);
    });
    assert.equal(await streamOpened, true, 'the stream opened');
    let streamClosed = false;
    streamSocket.on('close', () => { streamClosed = true; });
    await sleep(350);
    assert.equal(streamClosed, false, 'an open stream is not closed by the idle limit');
    assert.ok(received.includes('data: open'));
    streamSocket.destroy();

    const agent = new http.Agent({ keepAlive: true });
    const keepSocket = await new Promise((resolve, reject) => {
      const req = http.get({
        host: '127.0.0.1',
        port,
        path: '/api/state',
        headers: { authorization: `Bearer ${token}` },
        agent,
      }, (res) => {
        res.resume();
        res.on('end', () => resolve(req.socket));
      });
      req.on('error', reject);
    });
    const keepClosed = new Promise((resolve) => keepSocket.on('close', () => resolve(true)));
    const keepaliveClosed = await Promise.race([keepClosed, sleep(1000).then(() => false)]);
    assert.equal(keepaliveClosed, true, 'an idle keep-alive socket is closed by the idle limit');
    agent.destroy();
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

function openRawSocket(port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    const info = { socket, closed: false };
    socket.on('error', () => {});
    socket.on('close', () => { info.closed = true; });
    socket.once('connect', () => resolve(info));
    socket.once('error', reject);
  });
}

test('every non-empty Origin and unknown Host are refused before the engine is called', async () => {
  const store = makePhones();
  const engine = await startFake(echoHandler);
  const { token } = confirmedPhone(store.phones);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => null,
  });
  try {
    const badHost = await request(port, {
      path: '/api/state',
      headers: { authorization: `Bearer ${token}`, host: 'evil.example' },
    });
    assert.equal(badHost.status, 403);
    const badOrigin = await request(port, {
      path: '/api/state',
      headers: { authorization: `Bearer ${token}`, host: 'pc.tail1234.ts.net', origin: 'https://evil.example' },
    });
    assert.equal(badOrigin.status, 403);
    const sameOrigin = await request(port, {
      path: '/api/state',
      headers: { authorization: `Bearer ${token}`, host: 'pc.tail1234.ts.net', origin: `http://127.0.0.1:${port}` },
    });
    assert.equal(sameOrigin.status, 403, 'the phone app sends no Origin, so every non-empty Origin is refused');
    const noHost = await rawExchange(port, `GET /api/state HTTP/1.0\r\nAuthorization: Bearer ${token}\r\n\r\n`);
    assert.ok(noHost.includes(' 403 '), noHost.split('\r\n')[0]);
    assert.equal(engine.requests.length, 0, 'refused requests never reach the engine');

    const viaPublic = await request(port, {
      path: '/api/state',
      headers: { authorization: `Bearer ${token}`, host: 'pc.tail1234.ts.net' },
    });
    assert.equal(viaPublic.status, 200);
    const viaLocal = await request(port, {
      path: '/api/state',
      headers: { authorization: `Bearer ${token}`, host: `127.0.0.1:${port}` },
    });
    assert.equal(viaLocal.status, 200);
    const viaLocalhost = await request(port, {
      path: '/api/state',
      headers: { authorization: `Bearer ${token}`, host: `localhost:${port}` },
    });
    assert.equal(viaLocalhost.status, 200);
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('publicHost null refuses the Tailscale host until it is connected', async () => {
  const store = makePhones();
  const engine = await startFake(echoHandler);
  const { token } = confirmedPhone(store.phones);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => null,
    options: { publicHost: () => null },
  });
  try {
    const refused = await request(port, {
      path: '/api/state',
      headers: { authorization: `Bearer ${token}`, host: 'pc.tail1234.ts.net' },
    });
    assert.equal(refused.status, 403);
    assert.equal(engine.requests.length, 0);
    const local = await request(port, {
      path: '/api/state',
      headers: { authorization: `Bearer ${token}`, host: `127.0.0.1:${port}` },
    });
    assert.equal(local.status, 200);
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('an upstream that accepts and never sends headers times out', async () => {
  const store = makePhones();
  const hanging = await startFake(() => new Promise(() => {}));
  const { token } = confirmedPhone(store.phones);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: hanging.origin, key: ENGINE_KEY }),
    myApps: () => null,
    options: { connectTimeoutMs: 5000, headersTimeoutMs: 120 },
  });
  try {
    const started = Date.now();
    const result = await request(port, {
      path: '/api/state',
      headers: { authorization: `Bearer ${token}` },
      timeoutMs: 3000,
    });
    assert.equal(result.status, 502);
    assert.ok(Date.now() - started < 1500, 'the headers time limit settles the request');
  } finally {
    await gateway.close();
    await hanging.close();
    store.cleanup();
  }
});

test('an upload that stops making progress is ended', async () => {
  const store = makePhones();
  const engine = await startFake(echoHandler);
  const { token } = confirmedPhone(store.phones);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => null,
    options: { uploadIdleMs: 120, headersTimeoutMs: 5000 },
  });
  try {
    const result = await new Promise((resolve) => {
      const started = Date.now();
      const req = http.request({
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/upload',
        headers: { authorization: `Bearer ${token}`, 'content-length': '1000' },
        agent: false,
      }, (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode, elapsed: Date.now() - started }));
        res.on('error', () => resolve({ error: true, elapsed: Date.now() - started }));
      });
      req.on('error', () => resolve({ error: true, elapsed: Date.now() - started }));
      req.flushHeaders();
      const stop = setTimeout(() => { try { req.destroy(); } catch { /* gone */ } }, 2000);
      if (typeof stop.unref === 'function') stop.unref();
    });
    assert.ok(result.status === 408 || result.error, 'the stalled upload is ended');
    assert.ok(result.elapsed < 1500, 'the upload idle limit acts quickly');
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('at most 32 connections without a right key, and the oldest gives way', async () => {
  const store = makePhones();
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => null,
    myApps: () => null,
  });
  const sockets = [];
  try {
    for (let i = 0; i < 33; i += 1) {
      const info = await openRawSocket(port);
      sockets.push(info);
    }
    assert.ok(await waitFor(() => sockets[0].closed, 1000), 'the oldest socket without a key gives way');
    assert.equal(sockets[32].closed, false, 'the newest socket stays open');
    for (const info of sockets) info.socket.destroy();
    assert.ok(await waitFor(() => sockets.every((info) => info.closed), 1000));
    const fresh = await openRawSocket(port);
    sockets.push(fresh);
    await sleep(120);
    assert.equal(fresh.closed, false, 'cleanup frees connection places');
  } finally {
    for (const info of sockets) {
      try { info.socket.destroy(); } catch { /* gone */ }
    }
    await gateway.close();
    store.cleanup();
  }
});

test('the total connection cap refuses a new socket with 429 when every open socket has a key', async () => {
  const store = makePhones();
  const engine = await startFake(async (req, res) => {
    if (req.url === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write('data: open\n\n');
      return;
    }
    const body = await readAll(req);
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': String(2 + body.length) });
    res.end(`ok${body.length}`);
  });
  const { token } = confirmedPhone(store.phones);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => null,
    options: { maxConnections: 2 },
  });
  const opened = [];
  const openStream = () => new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let data = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`stream did not open: ${data}`));
    }, 2000);
    socket.on('connect', () => {
      socket.write([
        'GET /api/stream HTTP/1.1',
        `Host: 127.0.0.1:${port}`,
        `Authorization: Bearer ${token}`,
        '',
        '',
      ].join('\r\n'));
    });
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (!settled && data.includes('data: open')) {
        settled = true;
        clearTimeout(timer);
        resolve({ socket, data });
      }
    });
    socket.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
  try {
    const first = await openStream();
    opened.push(first.socket);
    const second = await openStream();
    opened.push(second.socket);
    const third = await openRawSocket(port);
    opened.push(third.socket);
    const reply = await new Promise((resolve) => {
      let text = '';
      third.socket.on('data', (chunk) => {
        text += chunk.toString('utf8');
        if (text.includes('\r\n\r\n')) resolve(text);
      });
      setTimeout(() => resolve(text), 300);
    });
    assert.ok(reply.includes('429') || third.closed, 'over the total cap is refused or closed');
    first.socket.destroy();
    await waitFor(() => first.socket.destroyed, 1000);
    await sleep(80);
    const allowed = await request(port, {
      method: 'POST',
      path: '/api/echo',
      headers: { authorization: `Bearer ${token}` },
      body: 'hi',
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.text, 'ok2');
  } finally {
    for (const socket of opened) {
      try { socket.destroy(); } catch { /* gone */ }
    }
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('a HEAD response handles an upstream reset after its headers safely', async () => {
  const store = makePhones();
  const engine = await startFake((req, res) => {
    if (req.url === '/api/head-reset') {
      res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '100' });
      res.flushHeaders();
      setImmediate(() => {
        try { res.destroy(); } catch { /* gone */ }
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' });
    res.end('ok');
  });
  const { token } = confirmedPhone(store.phones);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => null,
  });
  try {
    const head = await request(port, {
      method: 'HEAD',
      path: '/api/head-reset',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(head.status, 200);
    await sleep(60);
    const after = await request(port, {
      path: '/api/state',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(after.status, 200, 'the gateway still works after the upstream error');
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('a bad path without a key is refused as 401 before path validation', async () => {
  const store = makePhones();
  const engine = await startFake(echoHandler);
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => null,
  });
  try {
    const noKey = await request(port, { path: '/api/%2e%2e/x' });
    assert.equal(noKey.status, 401);
    const wrongKey = await request(port, {
      path: '/api/%2e%2e/x',
      headers: { authorization: 'Bearer wrong-key' },
    });
    assert.equal(wrongKey.status, 401);
    const { token } = confirmedPhone(store.phones);
    const rightKey = await request(port, {
      path: '/api/%2e%2e/x',
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(rightKey.status, 400);
    assert.equal(engine.requests.length, 0);
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});
