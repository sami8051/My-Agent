import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startGateway } from '../gateway.mjs';
import { startMyAppsService } from '../my-apps-service.mjs';
import { createPhones } from '../phones.mjs';
import { freePort } from './helpers.mjs';

function request(port, { method = 'GET', path: urlPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? null : JSON.stringify(body);
    const finalHeaders = { ...headers };
    if (text !== null) {
      finalHeaders['content-type'] = 'application/json';
      finalHeaders['content-length'] = Buffer.byteLength(text);
    }
    const req = http.request({
      host: '127.0.0.1',
      port,
      method,
      path: urlPath,
      headers: finalHeaders,
      agent: false,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch { json = null; }
        resolve({ status: res.statusCode, headers: res.headers, text: raw, json });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    if (text !== null) req.end(text);
    else req.end();
  });
}

test('a phone from phones.add() reads and writes through the gateway and the real My apps service, then is refused after remove()', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-flow-data-'));
  const phonesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-flow-phones-'));
  const phones = createPhones({ file: path.join(phonesDir, 'phones.json'), log: () => {} });
  const myAppsPort = await freePort();
  const gatewayPort = await freePort();
  const logs = [];
  let service = null;
  let gateway = null;
  try {
    service = await startMyAppsService({
      dataDir,
      port: myAppsPort,
      engine: () => null,
      registerRetryMs: 60000,
      log: () => {},
    });
    gateway = await startGateway({
      port: gatewayPort,
      engine: () => null,
      myApps: () => service.myApps(),
      phones,
      log: (line) => logs.push(line),
    });
    const added = phones.add('Flow phone');
    const auth = { authorization: `Bearer ${added.token}` };

    const read = await request(gateway.port, { path: '/my-apps/api/apps', headers: auth });
    assert.equal(read.status, 200, read.text);
    assert.ok(Array.isArray(read.json.apps), 'the phone reads the app list through the gateway');
    assert.ok(phones.list().some((phone) => phone.id === added.id && phone.name === 'Flow phone'));

    const write = await request(gateway.port, {
      method: 'PATCH',
      path: '/my-apps/api/todos/settings',
      headers: auth,
      body: { dailyAt: '09:00' },
    });
    assert.equal(write.status, 200, write.text);
    assert.equal(write.json.ok, true);
    assert.equal(write.json.dailyAt, '09:00');

    const readBack = await request(gateway.port, { path: '/my-apps/api/todos', headers: auth });
    assert.equal(readBack.status, 200, readBack.text);

    assert.equal(phones.remove(added.id), true);
    const refused = await request(gateway.port, { path: '/my-apps/api/apps', headers: auth });
    assert.equal(refused.status, 401, 'a removed phone is refused at once');
    assert.ok(!logs.join('\n').includes(added.token), 'the phone key is never logged');
    assert.ok(!logs.join('\n').includes(service.myApps().key), 'the My apps phone key is never logged');
  } finally {
    if (gateway) await gateway.close();
    if (service) await service.stop().catch(() => {});
    phones.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(phonesDir, { recursive: true, force: true });
  }
});
