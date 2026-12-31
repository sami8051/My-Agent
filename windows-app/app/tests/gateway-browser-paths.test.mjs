// The two My apps pages a browser opens without a key: the OpenRouter callback
// and the app open page. Exact paths, GET only, no key added; everything else
// stays 401.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startGateway } from '../gateway.mjs';
import { createPhones } from '../phones.mjs';
import { freePort } from './helpers.mjs';

const ENGINE_KEY = 'engine-key-secret-0123456789-abcdefghijkl';
const APPS_KEY = 'my-apps-phone-key-secret-0123456789-abcdefgh';
const APP_ID = '123e4567-e89b-12d3-a456-426614174000';
const TS_HOST = 'pc.tail1234.ts.net';

async function startFake(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const record = { method: req.method, url: req.url, headers: { ...req.headers } };
    requests.push(record);
    Promise.resolve(handler(req, res, record)).catch(() => {
      try { res.destroy(); } catch { /* gone */ }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    port,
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

function request(port, { method = 'GET', path: urlPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, headers: res.headers, text });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-browser-'));
  const phones = createPhones({ file: path.join(dir, 'phones.json'), log: () => {} });
  const engine = await startFake((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  const apps = await startFake((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`page ${req.method} ${req.url}`);
  });
  const port = await freePort();
  const logs = [];
  const gateway = await startGateway({
    port,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    myApps: () => ({ address: apps.origin, key: APPS_KEY }),
    phones,
    log: (line) => logs.push(line),
    publicHost: () => TS_HOST,
  });
  return {
    gateway,
    port,
    logs,
    engine,
    apps,
    phones,
    async cleanup() {
      await gateway.close();
      await engine.close();
      await apps.close();
      phones.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('GET callback and app open page pass without a key and without the My apps key added', async () => {
  const ctx = await setup();
  try {
    const callback = await request(ctx.port, {
      path: '/my-apps/openrouter/callback?code=abc&state=xyz',
      headers: { host: TS_HOST },
    });
    assert.equal(callback.status, 200);
    assert.equal(callback.text, 'page GET /my-apps/openrouter/callback?code=abc&state=xyz');
    const seenCallback = ctx.apps.requests.at(-1);
    assert.equal(seenCallback.url, '/my-apps/openrouter/callback?code=abc&state=xyz');
    assert.equal(seenCallback.headers.authorization, undefined, 'no My apps key is added');
    assert.equal(seenCallback.headers['x-nod-desktop-token'], undefined);
    assert.ok(!JSON.stringify(seenCallback.headers).includes(APPS_KEY));

    const open = await request(ctx.port, {
      path: `/my-apps/open/${APP_ID}`,
      headers: { host: TS_HOST },
    });
    assert.equal(open.status, 200);
    assert.equal(open.text, `page GET /my-apps/open/${APP_ID}`);
    const seenOpen = ctx.apps.requests.at(-1);
    assert.equal(seenOpen.url, `/my-apps/open/${APP_ID}`);
    assert.equal(seenOpen.headers.authorization, undefined, 'no My apps key is added');
    assert.ok(!JSON.stringify(seenOpen.headers).includes(APPS_KEY));

    // A browser may carry a stray or wrong Authorization header; it never reaches My apps.
    const withWrong = await request(ctx.port, {
      path: `/my-apps/open/${APP_ID.toUpperCase()}`,
      headers: { host: TS_HOST, authorization: 'Bearer wrong-key' },
    });
    assert.equal(withWrong.status, 200);
    assert.equal(ctx.apps.requests.at(-1).headers.authorization, undefined);
    assert.equal(ctx.engine.requests.length, 0, 'browser pages never reach the engine');
    assert.ok(!ctx.logs.join('\n').includes(APPS_KEY));
  } finally {
    await ctx.cleanup();
  }
});

test('near misses of the two browser paths stay 401 and reach no service', async () => {
  const ctx = await setup();
  try {
    const nearMisses = [
      '/my-apps/open/x',
      '/my-apps/open/123e4567-e89b-12d3-a456-42661417400',
      `/my-apps/open/${APP_ID}/`,
      `/my-apps/open/${APP_ID}/extra`,
      `/my-apps/open/../open/${APP_ID}`,
      `/my-apps/open/%2e%2e/open/${APP_ID}`,
      `/my-apps/open/${APP_ID}%2f`,
      `/my-apps/open/a%2fb`,
      `/my-apps%2fopen%2f${APP_ID}`,
      `/my-apps//open/${APP_ID}`,
      `/my-apps/open//${APP_ID}`,
      `/my-apps/open/${APP_ID}/.`,
      `/api/../my-apps/open/${APP_ID}`,
      '/my-apps/openrouter/callback/',
      '/my-apps/openrouter/callback/extra',
      '/my-apps/openrouter/callback%2f',
      '/my-apps/openrouter/callback%20',
      '/x/my-apps/openrouter/callback',
      '/my-apps/openrouter',
      '/my-apps/openrouter/callback2',
      `/my-apps/open/${APP_ID}x`,
    ];
    for (const urlPath of nearMisses) {
      const result = await request(ctx.port, { path: urlPath, headers: { host: TS_HOST } });
      assert.equal(result.status, 401, `${urlPath} must stay 401, got ${result.status}`);
    }
    assert.equal(ctx.apps.requests.length, 0, 'near misses never reach My apps');
    assert.equal(ctx.engine.requests.length, 0, 'near misses never reach the engine');

    for (const urlPath of ['/my-apps/openrouter/callback', `/my-apps/open/${APP_ID}`]) {
      for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD']) {
        const result = await request(ctx.port, { method, path: urlPath, headers: { host: TS_HOST } });
        assert.equal(result.status, 401, `${method} ${urlPath} must stay 401, got ${result.status}`);
      }
    }
    assert.equal(ctx.apps.requests.length, 0, 'other methods never reach My apps');

    const other = await request(ctx.port, { path: '/api/state', headers: { host: TS_HOST } });
    assert.equal(other.status, 401);
    const otherApps = await request(ctx.port, { path: '/my-apps/api/apps', headers: { host: TS_HOST } });
    assert.equal(otherApps.status, 401);
    assert.equal(ctx.apps.requests.length, 0);
  } finally {
    await ctx.cleanup();
  }
});

test('normal limits stay: wrong host, Origin, header count and wrong key on other paths', async () => {
  const ctx = await setup();
  try {
    const badHost = await request(ctx.port, {
      path: '/my-apps/openrouter/callback',
      headers: { host: 'evil.example' },
    });
    assert.equal(badHost.status, 403);
    const badOrigin = await request(ctx.port, {
      path: `/my-apps/open/${APP_ID}`,
      headers: { host: TS_HOST, origin: 'https://evil.example' },
    });
    assert.equal(badOrigin.status, 403);
    const wrongKey = await request(ctx.port, {
      path: '/api/state',
      headers: { host: TS_HOST, authorization: 'Bearer wrong-key' },
    });
    assert.equal(wrongKey.status, 401);
    assert.equal(ctx.apps.requests.length, 0);
    assert.equal(ctx.engine.requests.length, 0);
  } finally {
    await ctx.cleanup();
  }
});
