// The desktop engine accepts its key only in x-nod-desktop-token and only with
// Host 127.0.0.1:<port>. These tests run the gateway and My apps service
// against a fake engine that applies exactly that rule, for plain HTTP, event
// streams and My apps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startGateway } from '../gateway.mjs';
import { startMyAppsService } from '../my-apps-service.mjs';
import { createPhones } from '../phones.mjs';
import { pathToFileURL } from 'node:url';
import { freePort, nodDir } from './helpers.mjs';
import { startFakeDesktopEngine } from './fake-engine.mjs';

const ENGINE_KEY = 'engine-secret-key-for-access-rule-tests-0123456';

function request(port, { method = 'GET', path: urlPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? null : JSON.stringify(body);
    const finalHeaders = { ...headers };
    if (text !== null) {
      finalHeaders['content-type'] = 'application/json';
      finalHeaders['content-length'] = Buffer.byteLength(text);
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: finalHeaders, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(raw); } catch { json = null; }
          resolve({ status: res.statusCode, headers: res.headers, text: raw, json });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    if (text !== null) req.end(text);
    else req.end();
  });
}

function makePhones() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-rule-phones-'));
  const phones = createPhones({ file: path.join(dir, 'phones.json'), log: () => {} });
  const added = phones.add('Rule phone');
  phones.authenticate(added.token, 'setup');
  return {
    phones,
    token: added.token,
    cleanup() {
      phones.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('fixture check: the fake engine refuses a bearer token and a wrong host, like the real desktop engine', async () => {
  const engine = await startFakeDesktopEngine({ key: ENGINE_KEY });
  try {
    const bearer = await request(engine.port, {
      path: '/api/state',
      headers: { authorization: `Bearer ${ENGINE_KEY}`, host: `127.0.0.1:${engine.port}` },
    });
    assert.equal(bearer.status, 401, 'Authorization: Bearer is not accepted by the desktop engine');
    const wrongHost = await request(engine.port, {
      path: '/api/state',
      headers: { 'x-nod-desktop-token': ENGINE_KEY, host: 'engine-host.example:4310' },
    });
    assert.equal(wrongHost.status, 403);
    const right = await request(engine.port, {
      path: '/api/state',
      headers: { 'x-nod-desktop-token': ENGINE_KEY, host: `127.0.0.1:${engine.port}` },
    });
    assert.equal(right.status, 200);
  } finally {
    await engine.close();
  }
});

test('the real engine access rule refuses a bearer token and a wrong host, and accepts its own loopback address', async () => {
  const { registerLocalAccess } = await import(
    pathToFileURL(path.join(nodDir(), 'src', 'server', 'access.ts')).href
  );
  const { ownerAddress } = await import(
    pathToFileURL(path.join(nodDir(), 'src', 'providers', 'discovered', 'remote.ts')).href
  );
  const { default: Fastify } = await import(
    pathToFileURL(path.join(nodDir(), 'node_modules', 'fastify', 'fastify.js')).href
  );
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const app = Fastify({ logger: false });
  app.get('/api/state', async (request) => ({
    ok: true,
    host: request.headers.host,
    tokenHeader: request.headers['x-nod-desktop-token'] === ENGINE_KEY,
    authorization: request.headers.authorization ?? null,
  }));
  app.get('/mcp', async () => ({ ok: true }));
  registerLocalAccess(app, port, { key: ENGINE_KEY, desktop: true });
  await app.listen({ host: '127.0.0.1', port });
  try {
    const bearer = await request(port, {
      path: '/api/state',
      headers: { authorization: `Bearer ${ENGINE_KEY}`, host: `127.0.0.1:${port}` },
    });
    assert.equal(bearer.status, 401, 'Authorization: Bearer is not accepted by the real engine');
    const wrongHost = await request(port, {
      path: '/api/state',
      headers: { 'x-nod-desktop-token': ENGINE_KEY, host: 'engine-host.example:4310' },
    });
    assert.equal(wrongHost.status, 403);
    const wrongOrigin = await request(port, {
      path: '/api/state',
      headers: {
        'x-nod-desktop-token': ENGINE_KEY,
        host: `127.0.0.1:${port}`,
        origin: 'http://localhost:3000',
      },
    });
    assert.equal(wrongOrigin.status, 403);
    const right = await request(port, {
      path: '/api/state',
      headers: {
        'x-nod-desktop-token': ENGINE_KEY,
        host: `127.0.0.1:${port}`,
        origin,
      },
    });
    assert.equal(right.status, 200, right.text);
    assert.equal(right.json.tokenHeader, true);
    assert.equal(right.json.authorization, null);
    const mcp = await request(port, {
      path: '/mcp',
      headers: { 'x-nod-desktop-token': ENGINE_KEY, host: `127.0.0.1:${port}`, origin },
    });
    assert.equal(mcp.status, 200, mcp.text);
    const checked = await ownerAddress(origin)(`${origin}/mcp`);
    assert.equal(checked.url.href, `${origin}/mcp`, 'the engine address check accepts its own loopback address');
    assert.equal(checked.address, '127.0.0.1');
    await assert.rejects(
      ownerAddress(origin)(`http://127.0.0.1:${port + 1}/mcp`),
      /saved address/,
    );
  } finally {
    await app.close();
  }
});

test('gateway HTTP requests reach the desktop engine with x-nod-desktop-token and its loopback host', async () => {
  const engine = await startFakeDesktopEngine({ key: ENGINE_KEY });
  const store = makePhones();
  const port = await freePort();
  const gateway = await startGateway({
    port,
    engine: () => engine.info(),
    myApps: () => null,
    phones: store.phones,
    log: () => {},
  });
  try {
    const answer = await request(gateway.port, {
      path: '/api/state',
      headers: {
        authorization: `Bearer ${store.token}`,
        'x-nod-desktop-token': 'from-the-phone',
      },
    });
    assert.equal(answer.status, 200, answer.text);
    assert.equal(answer.json.host, `127.0.0.1:${engine.port}`);
    assert.equal(answer.json.tokenHeader, true);
    assert.equal(answer.json.authorization, null, 'no authorization header reaches the engine');
    const seen = engine.requests.at(-1);
    assert.equal(seen.headers.authorization, undefined);
    assert.equal(seen.headers['x-nod-desktop-token'], ENGINE_KEY, 'the phone header was replaced');
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('gateway event streams pass through to the desktop engine without holding', async () => {
  const engine = await startFakeDesktopEngine({ key: ENGINE_KEY });
  const store = makePhones();
  const port = await freePort();
  const gateway = await startGateway({
    port,
    engine: () => engine.info(),
    myApps: () => null,
    phones: store.phones,
    log: () => {},
  });
  try {
    const stream = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: gateway.port,
          path: '/api/events',
          headers: { authorization: `Bearer ${store.token}`, accept: 'text/event-stream' },
          agent: false,
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => {
            chunks.push(chunk);
            if (Buffer.concat(chunks).toString('utf8').includes('data: one') && chunks.length === 1) {
              // The first event arrived before the stream ended.
              resolve({ res, chunks, gotFirst: true });
            }
          });
          res.on('end', () => {
            resolve({ res, chunks, text: Buffer.concat(chunks).toString('utf8') });
          });
          res.on('error', reject);
        },
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(stream.res.statusCode, 200);
    assert.ok(String(stream.res.headers['content-type']).startsWith('text/event-stream'));
    if (!stream.text) {
      await new Promise((resolve) => stream.res.on('end', resolve));
      stream.text = Buffer.concat(stream.chunks).toString('utf8');
    }
    assert.ok(stream.text.includes('data: one'));
    assert.ok(stream.text.includes('data: two'));
    assert.equal(engine.requests.at(-1).headers['x-nod-desktop-token'], ENGINE_KEY);
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('My apps registers with the desktop engine using x-nod-desktop-token and is reachable through the gateway', async () => {
  const engine = await startFakeDesktopEngine({ key: ENGINE_KEY });
  const store = makePhones();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-rule-apps-'));
  const appsPort = await freePort();
  const gatewayPort = await freePort();
  let service = null;
  let gateway = null;
  try {
    service = await startMyAppsService({
      dataDir,
      port: appsPort,
      engine: () => engine.info(),
      registerRetryMs: 60000,
      log: () => {},
    });
    assert.equal(service.status().registered, true, 'registration succeeded against the access rule');
    assert.equal(engine.requests[0].headers['x-nod-desktop-token'], ENGINE_KEY);
    assert.equal(engine.requests[0].headers.authorization, undefined);
    assert.equal(engine.requests[0].headers.host, `127.0.0.1:${engine.port}`);
    assert.ok(engine.requests.every((entry) => entry.headers.authorization === undefined));

    gateway = await startGateway({
      port: gatewayPort,
      engine: () => engine.info(),
      myApps: () => service.myApps(),
      phones: store.phones,
      log: () => {},
    });
    const read = await request(gateway.port, {
      path: '/my-apps/api/apps',
      headers: { authorization: `Bearer ${store.token}` },
    });
    assert.equal(read.status, 200, read.text);
    assert.ok(Array.isArray(read.json.apps));
    const api = await request(gateway.port, {
      path: '/api/state',
      headers: { authorization: `Bearer ${store.token}` },
    });
    assert.equal(api.status, 200, api.text);
    assert.equal(api.json.tokenHeader, true);
  } finally {
    if (gateway) await gateway.close();
    if (service) await service.stop().catch(() => {});
    await engine.close();
    store.cleanup();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
