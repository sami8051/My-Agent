import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startGateway } from '../gateway.mjs';
import { createPhones } from '../phones.mjs';
import { freePort, sleep } from './helpers.mjs';

const ENGINE_KEY = 'engine-key-stream-secret-0123456789-abcdef';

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
    requests,
    origin: `http://127.0.0.1:${port}`,
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      });
    },
  };
}

function makePhones() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-stream-phones-'));
  const phones = createPhones({ file: path.join(dir, 'phones.json'), log: () => {} });
  return {
    phones,
    cleanup() {
      phones.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function confirmedPhone(phones, name) {
  const added = phones.add(name);
  phones.authenticate(added.token, 'setup');
  return { id: added.id, token: added.token };
}

async function startTestGateway({ phones, engine, options = {} }) {
  const port = await freePort();
  const logs = [];
  const gateway = await startGateway({
    port,
    engine,
    myApps: () => null,
    phones,
    log: (line) => logs.push(line),
    ...options,
  });
  return { gateway, port, logs };
}

test('a 25 MB upload streams through and is not held in memory', async (t) => {
  const store = makePhones();
  const uploadSize = 25 * 1024 * 1024;
  let firstSeenResolve;
  const firstSeen = new Promise((resolve) => { firstSeenResolve = resolve; });
  const engine = await startFake((req, res, record) => {
    if (req.url === '/api/upload') {
      let said = false;
      req.on('data', (chunk) => {
        record.bodyBytes += chunk.length;
        if (!said) {
          said = true;
          firstSeenResolve();
        }
      });
      req.on('end', () => {
        const text = JSON.stringify({ bytes: record.bodyBytes });
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
        res.end(text);
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' });
    res.end('ok');
  });
  const { token } = confirmedPhone(store.phones, 'Upload phone');
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
  });
  try {
    const chunk = Buffer.alloc(1024 * 1024, 0x61);
    const baseline = process.memoryUsage().rss;
    let peak = baseline;
    const sampler = setInterval(() => {
      const rss = process.memoryUsage().rss;
      if (rss > peak) peak = rss;
    }, 5);
    const responsePromise = new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/upload',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/octet-stream',
          'content-length': String(uploadSize),
        },
        agent: false,
      }, (res) => {
        const chunks = [];
        res.on('data', (part) => chunks.push(part));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, json: JSON.parse(text) });
        });
        res.on('error', reject);
      });
      req.on('error', reject);
      (async () => {
        let sent = 0;
        req.write(chunk);
        sent += chunk.length;
        await Promise.race([
          firstSeen,
          sleep(2000).then(() => { throw new Error('the engine saw no bytes before the client finished: the upload was held'); }),
        ]);
        while (sent < uploadSize) {
          const part = Math.min(chunk.length, uploadSize - sent);
          const piece = part === chunk.length ? chunk : chunk.subarray(0, part);
          if (!req.write(piece)) await once(req, 'drain');
          sent += part;
        }
        req.end();
      })().catch(reject);
    });
    const result = await responsePromise;
    clearInterval(sampler);
    assert.equal(result.status, 200);
    assert.equal(result.json.bytes, uploadSize);
    const deltaMb = (peak - baseline) / 1024 / 1024;
    t.diagnostic(`25 MB upload memory delta: ${deltaMb.toFixed(1)} MB`);
    assert.ok(deltaMb < 90, `the 25 MB upload must not be held in memory (delta ${deltaMb.toFixed(1)} MB)`);
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('memory of a 200 MB pass-through is measured', async (t) => {
  const store = makePhones();
  const total = 200 * 1024 * 1024;
  const chunk = Buffer.alloc(1024 * 1024, 0x62);
  const engine = await startFake(async (req, res) => {
    if (req.url === '/api/big') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(total) });
      for (let sent = 0; sent < total; sent += chunk.length) {
        if (!res.write(chunk)) await once(res, 'drain');
      }
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' });
    res.end('ok');
  });
  const { token } = confirmedPhone(store.phones, 'Large phone');
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
  });
  try {
    // Warm up one small pass-through before the measurement.
    await new Promise((resolve, reject) => {
      const req = http.get({
        host: '127.0.0.1',
        port,
        path: '/api/small',
        headers: { authorization: `Bearer ${token}` },
        agent: false,
      }, (res) => {
        res.resume();
        res.on('end', resolve);
        res.on('error', reject);
      });
      req.on('error', reject);
    });
    const baseline = process.memoryUsage().rss;
    let peak = baseline;
    const sampler = setInterval(() => {
      const rss = process.memoryUsage().rss;
      if (rss > peak) peak = rss;
    }, 5);
    const result = await new Promise((resolve, reject) => {
      const req = http.get({
        host: '127.0.0.1',
        port,
        path: '/api/big',
        headers: { authorization: `Bearer ${token}` },
        agent: false,
      }, (res) => {
        let bytes = 0;
        let badByte = false;
        res.on('data', (part) => {
          bytes += part.length;
          if (part.length > 0 && (part[0] !== 0x62 || part[part.length - 1] !== 0x62)) badByte = true;
        });
        res.on('end', () => resolve({ status: res.statusCode, bytes, badByte }));
        res.on('error', reject);
      });
      req.on('error', reject);
    });
    clearInterval(sampler);
    assert.equal(result.status, 200);
    assert.equal(result.bytes, total);
    assert.equal(result.badByte, false);
    const deltaMb = (peak - baseline) / 1024 / 1024;
    t.diagnostic(`200 MB pass-through memory delta: ${deltaMb.toFixed(1)} MB (baseline ${(baseline / 1024 / 1024).toFixed(1)} MB, peak ${(peak / 1024 / 1024).toFixed(1)} MB)`);
    assert.ok(deltaMb < 150, `a 200 MB pass-through must stream, not buffer (delta ${deltaMb.toFixed(1)} MB)`);
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('an open stream survives idle time, ends at once when the phone is removed, and ends at the engine when the phone goes away', async () => {
  const store = makePhones();
  const engineCloses = [];
  const engine = await startFake((req, res) => {
    if (req.url === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write('data: hello\n\n');
      engineCloses.push(new Promise((resolve) => res.on('close', () => resolve(Date.now()))));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' });
    res.end('ok');
  });
  const phoneA = confirmedPhone(store.phones, 'Phone A');
  const phoneB = confirmedPhone(store.phones, 'Phone B');
  const { gateway, port, logs } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
    options: { idleMs: 100 },
  });

  function openSse(token) {
    return new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: '/api/events',
        headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
        agent: false,
      }, (res) => {
        let data = '';
        let opened = false;
        let closed = false;
        res.on('data', (part) => {
          data += part.toString('utf8');
          if (!opened && data.includes('data: hello')) {
            opened = true;
            resolve({
              req,
              res,
              isClosed: () => closed,
              closed: new Promise((done) => res.on('close', () => { closed = true; done(true); })),
            });
          }
        });
        res.on('error', () => {});
      });
      req.on('error', (err) => reject(err));
      req.end();
    });
  }

  try {
    const streamA = await openSse(phoneA.token);
    await sleep(260);
    assert.equal(streamA.isClosed(), false, 'an open stream is not closed by the idle limit');
    store.phones.remove(phoneA.id);
    const closed = await Promise.race([streamA.closed, sleep(1200).then(() => false)]);
    assert.equal(closed, true, 'removing the phone ends the open stream at once');
    const engineClosed = await Promise.race([engineCloses[0], sleep(1200).then(() => false)]);
    assert.notEqual(engineClosed, false, 'the engine request is ended when the phone is removed');
    assert.equal(engine.requests.filter((item) => item.url === '/api/events').length, 1);

    const streamB = await openSse(phoneB.token);
    streamB.req.destroy();
    const engineGone = await Promise.race([engineCloses[1], sleep(1200).then(() => false)]);
    assert.notEqual(engineGone, false, 'a phone that goes away ends the request at the engine');
    assert.ok(!logs.join('\n').includes(phoneA.token));
    assert.ok(!logs.join('\n').includes(phoneB.token));
    assert.ok(!logs.join('\n').includes(ENGINE_KEY));
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});

test('remove save failure still ends the open stream and refuses the phone', async () => {
  const store = makePhones();
  const engine = await startFake((req, res) => {
    if (req.url === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write('data: hello\n\n');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'content-length': '2' });
    res.end('ok');
  });
  const phone = confirmedPhone(store.phones, 'Save fail phone');
  const { gateway, port } = await startTestGateway({
    phones: store.phones,
    engine: () => ({ address: engine.origin, key: ENGINE_KEY }),
  });
  try {
    const stream = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: '/api/events',
        headers: { authorization: `Bearer ${phone.token}`, accept: 'text/event-stream' },
        agent: false,
      }, (res) => {
        let data = '';
        let closed = false;
        res.on('data', (part) => {
          data += part.toString('utf8');
          if (data.includes('data: hello')) {
            resolve({
              req,
              isClosed: () => closed,
              closed: new Promise((done) => res.on('close', () => { closed = true; done(true); })),
            });
          }
        });
        res.on('error', () => {});
      });
      req.on('error', reject);
      req.end();
    });
    store.phones.persist = () => { throw new Error('disk full'); };
    assert.throws(
      () => store.phones.remove(phone.id),
      (err) => /blocked now|could not be changed/i.test(err.message),
    );
    const ended = await Promise.race([stream.closed, sleep(1200).then(() => false)]);
    assert.equal(ended, true, 'the open stream is cut even when the save fails');
    const refused = await new Promise((resolve, reject) => {
      const req = http.request({
        host: '127.0.0.1',
        port,
        path: '/api/state',
        headers: { authorization: `Bearer ${phone.token}` },
        agent: false,
      }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
      req.end();
    });
    assert.equal(refused, 401, 'the phone stays refused until the app closes');
  } finally {
    await gateway.close();
    await engine.close();
    store.cleanup();
  }
});
