import { test } from 'node:test';
import { FIT_STYLE } from '../src/routes.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ROOT, PHONE_KEY, MCP_KEY, PHONE_KEY_SHA256, baseEnv, freePort, startServer, VALID_HTML,
} from './helpers.mjs';

async function expectRefusal(overrides, text) {
  const port = await freePort();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-bad-'));
  const env = baseEnv({
    PORT: String(port),
    DATA_FILE: path.join(dir, 'bad.db'),
    PHONE_KEY_SHA256,
    MCP_KEY,
    ...overrides,
  });
  const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += chunk.toString(); });
  child.stderr.on('data', (chunk) => { out += chunk.toString(); });
  const code = await new Promise((resolve) => {
    const timer = setTimeout(() => { child.kill(); resolve('timeout'); }, 4000);
    child.on('exit', (value) => { clearTimeout(timer); resolve(value); });
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  rmSync(dir, { recursive: true, force: true });
  assert.notEqual(code, 0, `must refuse to start; output: ${out}`);
  assert.ok(out.includes(text), `output must include ${text}; output: ${out}`);
  return out;
}

test('health needs no key and unknown paths answer 404', async () => {
  const srv = await startServer();
  try {
    const health = await srv.request('/health', { key: null });
    assert.equal(health.status, 200);
    assert.deepEqual(health.body, { ok: true });
    assert.equal(health.headers.get('access-control-allow-origin'), null);
    const missing = await srv.request('/nope', { key: null });
    assert.equal(missing.status, 404);
    assert.equal(typeof missing.body.error, 'string');
  } finally {
    await srv.cleanup();
  }
});

test('refuses to start when a setting is missing or malformed', async () => {
  await expectRefusal({ PHONE_KEY_SHA256: undefined }, 'PHONE_KEY_SHA256');
  await expectRefusal({ PHONE_KEY_SHA256: 'abc' }, 'PHONE_KEY_SHA256');
  await expectRefusal({ PHONE_KEY_SHA256: 'z'.repeat(64) }, 'PHONE_KEY_SHA256');
  await expectRefusal({ PHONE_KEY_SHA256: 'a'.repeat(63) }, 'PHONE_KEY_SHA256');
  await expectRefusal({ MCP_KEY: undefined }, 'MCP_KEY');
  const out = await expectRefusal({ MCP_KEY: 'short-key-value' }, 'MCP_KEY');
  assert.ok(!out.includes('short-key-value'));
  await expectRefusal({ PORT: 'abc' }, 'PORT');
  await expectRefusal({ PORT: '70000' }, 'PORT');
  await expectRefusal({ CHANGES_WAIT_MS: '0' }, 'CHANGES_WAIT_MS');
  await expectRefusal({ HOST: 'bad host' }, 'HOST');
  await expectRefusal({ HOST: 'a/b' }, 'HOST');
});

test('stops cleanly on the stop message and when the parent disconnects', async () => {
  async function startWithIpc() {
    const port = await freePort();
    const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-ipc-'));
    const env = baseEnv({
      PORT: String(port),
      DATA_FILE: path.join(dir, 'ipc.db'),
      PHONE_KEY_SHA256,
      MCP_KEY,
    });
    const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk.toString(); });
    child.stderr.on('data', (chunk) => { out += chunk.toString(); });
    const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
    const started = Date.now();
    let up = false;
    while (Date.now() - started < 10000) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`);
        if (res.status === 200) { up = true; break; }
      } catch {
        // Not listening yet.
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.ok(up, `server did not start: ${out}`);
    return { child, exited, dir, out: () => out };
  }

  const first = await startWithIpc();
  first.child.send('stop');
  const firstExit = await Promise.race([
    first.exited,
    new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);
  assert.ok(firstExit !== null, 'the stop message must stop the server');
  assert.equal(firstExit.code, 0);
  assert.ok(first.out().includes('My apps stopped.'));
  rmSync(first.dir, { recursive: true, force: true });

  const second = await startWithIpc();
  second.child.disconnect();
  const secondExit = await Promise.race([
    second.exited,
    new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
  ]);
  assert.ok(secondExit !== null, 'a parent disconnect must stop the server');
  assert.equal(secondExit.code, 0);
  assert.ok(second.out().includes('My apps stopped.'));
  rmSync(second.dir, { recursive: true, force: true });
});

test('data is still there after a restart', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-restart-'));
  const port = await freePort();
  const first = await startServer({ port, dir });
  let revision;
  let appId;
  let itemId;
  let reminderId;
  try {
    const created = await first.tool('app_create', { name: 'Restart List', icon: '🔁', description: 'keeps data', html: VALID_HTML });
    assert.equal(created.isError, false, created.text);
    appId = created.data.app.id;
    const added = await first.request(`/api/apps/${appId}/items`, {
      method: 'POST', body: { collection: 'items', fields: { name: 'Milk', done: false } },
    });
    assert.equal(added.status, 201, added.text);
    itemId = added.body.item.id;
    const set = await first.tool('reminder_set', { text: 'Buy milk', date: '2026-12-31', time: '09:30', repeat: 'daily', appId });
    assert.equal(set.isError, false, set.text);
    reminderId = set.data.reminder.id;
    const changes = await first.request('/api/changes?since=0');
    revision = changes.body.revision;
    assert.ok(revision > 1);
  } finally {
    await first.stop();
  }
  const second = await startServer({ port, dir });
  try {
    const list = await second.request('/api/apps');
    assert.equal(list.status, 200);
    assert.equal(list.body.revision, revision);
    assert.equal(list.body.apps.length, 1);
    assert.equal(list.body.apps[0].id, appId);
    assert.equal(list.body.apps[0].itemCount, 1);
    const app = await second.request(`/api/apps/${appId}`);
    assert.equal(app.body.html, FIT_STYLE + VALID_HTML);
    assert.equal(app.body.name, 'Restart List');
    const items = await second.request(`/api/apps/${appId}/items`);
    assert.equal(items.body.items.length, 1);
    assert.equal(items.body.items[0].id, itemId);
    assert.equal(items.body.items[0].name, 'Milk');
    const reminders = await second.request('/api/reminders');
    assert.equal(reminders.body.reminders.length, 1);
    assert.equal(reminders.body.reminders[0].id, reminderId);
    assert.equal(reminders.body.reminders[0].appName, 'Restart List');
  } finally {
    await second.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no key, HTML or item text appears in the process output', async () => {
  const srv = await startServer();
  const secretHtml = '<!doctype html><html><body><p>SECRET_HTML_MARKER_12345</p><script>window.myApp.items("items");</script></body></html>';
  const secretName = 'SECRET_APP_NAME_111';
  const secretItem = 'SECRET_ITEM_TEXT_67890';
  try {
    const created = await srv.tool('app_create', { name: secretName, icon: '🔒', html: secretHtml });
    assert.equal(created.isError, false, created.text);
    const appId = created.data.app.id;
    const added = await srv.request(`/api/apps/${appId}/items`, {
      method: 'POST', body: { collection: 'items', fields: { name: secretItem } },
    });
    assert.equal(added.status, 201, added.text);
    await srv.request('/api/apps', { key: 'wrong-key' });
    await srv.request('/api/apps/not-a-uuid');
    await srv.request(`/api/apps/${appId}/items`, {
      method: 'POST', body: { collection: 'items', fields: { name: secretItem }, bogus: 'x' },
    });
    const createdAgain = await srv.tool('app_create', { name: secretName, icon: '🔒', html: secretHtml });
    assert.equal(createdAgain.isError, true);
    const mcpError = await srv.mcp({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'app_create', arguments: { name: 'Bad page', icon: '🔒', html: `<p>${secretItem}</p><img src="x.png">` } } });
    assert.ok(mcpError.body.result);
  } finally {
    await srv.stop();
  }
  try {
    const out = srv.output().toLowerCase();
    assert.ok(out.includes('listening'));
    assert.ok(!out.includes(PHONE_KEY.toLowerCase()), 'phone key must not be in the output');
    assert.ok(!out.includes(MCP_KEY.toLowerCase()), 'MCP key must not be in the output');
    assert.ok(!out.includes(PHONE_KEY_SHA256.toLowerCase()), 'phone key hash must not be in the output');
    assert.ok(!out.includes('secret_html_marker_12345'), 'HTML must not be in the output');
    assert.ok(!out.includes('secret_item_text_67890'), 'item text must not be in the output');
    assert.ok(!out.includes('secret_app_name_111'), 'app name must not be in the output');
  } finally {
    await srv.cleanup();
  }
});
