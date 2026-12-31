// Task 10: app links for cards, the open page without auth, and lastChange on app answers.
// Tests go through the real HTTP server and the MCP tools.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, VALID_HTML } from './helpers.mjs';

const PUBLIC = 'https://pc.example.ts.net';

async function boot(env = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-task10-'));
  const srv = await startServer({ dir, env });
  async function close() {
    await srv.cleanup();
    rmSync(dir, { recursive: true, force: true });
  }
  return { srv, dir, close };
}

let seq = 0;
function nextName(prefix) {
  seq += 1;
  return `${prefix} ${seq}`;
}

function assertLinkSentence(text, name, link) {
  const sentence = `Put this link on its own line at the end of your answer, as [${name}](${link}); the owner sees it as a card.`;
  assert.ok(text.includes(sentence), `missing card sentence for ${name}: ${text}`);
}

test('with PUBLIC_URL: app tools answer link and the card sentence; lastChange is created then updated', async () => {
  const { srv, close } = await boot({ PUBLIC_URL: PUBLIC });
  try {
    const name = nextName('Card List');
    const created = await srv.tool('app_create', { name, icon: '🛒', description: 'a list', html: VALID_HTML });
    assert.equal(created.isError, false, created.text);
    const app = created.data.app;
    const link = `${PUBLIC}/my-apps/open/${app.id}`;
    assert.equal(app.link, link, 'app_create app has the public link');
    assert.equal(created.data.link, link, 'app_create answer has link');
    assertLinkSentence(created.text, name, link);
    assert.equal(app.lastChange, 'created');
    assert.equal(typeof app.createdAt, 'string');
    assert.equal(typeof app.updatedAt, 'string');
    assert.equal(app.version, 1);

    const got = await srv.tool('app_get', { appId: app.id });
    assert.equal(got.isError, false, got.text);
    assert.equal(got.data.app.link, link);
    assert.equal(got.data.link, link);
    assert.equal(got.data.app.lastChange, 'created');
    assert.equal(got.data.app.createdAt, app.createdAt);
    assert.equal(got.data.app.updatedAt, app.updatedAt);
    assert.equal(got.data.app.version, 1);

    const list = await srv.tool('apps_list', {});
    assert.equal(list.isError, false, list.text);
    const listed = list.data.apps.find((one) => one.id === app.id);
    assert.equal(listed.link, link);
    assert.equal(listed.lastChange, 'created');

    const updated = await srv.tool('app_update', { appId: app.id, description: 'a better list' });
    assert.equal(updated.isError, false, updated.text);
    assert.equal(updated.data.app.link, link);
    assert.equal(updated.data.link, link);
    assertLinkSentence(updated.text, name, link);
    assert.equal(updated.data.app.lastChange, 'updated');
    assert.equal(updated.data.app.version, 1);
    assert.ok(Date.parse(updated.data.app.updatedAt) >= Date.parse(app.updatedAt));

    const newHtml = VALID_HTML.replace('Add', 'Save');
    const changed = await srv.tool('app_update', { appId: app.id, html: newHtml });
    assert.equal(changed.isError, false, changed.text);
    assert.equal(changed.data.app.version, 2);
    assert.equal(changed.data.app.lastChange, 'updated');
    assertLinkSentence(changed.text, name, link);

    const undone = await srv.tool('app_undo', { appId: app.id });
    assert.equal(undone.isError, false, undone.text);
    assert.equal(undone.data.app.link, link);
    assert.equal(undone.data.link, link);
    assert.equal(undone.data.app.version, 3);
    assert.equal(undone.data.app.lastChange, 'updated');

    // Phone app answers carry the same dates, version and lastChange.
    const phoneList = await srv.request('/api/apps');
    assert.equal(phoneList.status, 200, phoneList.text);
    const phoneApp = phoneList.body.apps.find((one) => one.id === app.id);
    assert.equal(phoneApp.lastChange, 'updated');
    assert.equal(typeof phoneApp.createdAt, 'string');
    assert.equal(typeof phoneApp.updatedAt, 'string');
    assert.equal(phoneApp.version, 3);
    assert.equal(phoneApp.link, link);

    const phoneOne = await srv.request(`/api/apps/${app.id}`);
    assert.equal(phoneOne.status, 200, phoneOne.text);
    assert.equal(phoneOne.body.lastChange, 'updated');
    assert.equal(phoneOne.body.version, 3);

    const patched = await srv.request(`/api/apps/${app.id}`, {
      method: 'PATCH', body: { appears: { days: [1], from: '09:00', to: '17:00' } },
    });
    assert.equal(patched.status, 200, patched.text);
    assert.equal(patched.body.lastChange, 'updated');

    const secondName = nextName('Fresh One');
    const second = await srv.tool('app_create', { name: secondName, icon: '📝', html: VALID_HTML });
    assert.equal(second.isError, false, second.text);
    assert.equal(second.data.app.lastChange, 'created');
    const phoneSecond = await srv.request(`/api/apps/${second.data.app.id}`);
    assert.equal(phoneSecond.status, 200, phoneSecond.text);
    assert.equal(phoneSecond.body.lastChange, 'created');
    assert.equal(phoneSecond.body.version, 1);
    assert.equal(phoneSecond.body.createdAt, phoneSecond.body.updatedAt);
  } finally {
    await close();
  }
});

test('without PUBLIC_URL: app tools answer the myagent link and the card sentence', async () => {
  const { srv, close } = await boot();
  try {
    const name = nextName('No Public');
    const created = await srv.tool('app_create', { name, icon: '🧪', html: VALID_HTML });
    assert.equal(created.isError, false, created.text);
    const id = created.data.app.id;
    const link = `myagent:///my-app/${id}`;
    assert.equal(created.data.app.link, link);
    assert.equal(created.data.link, link);
    assertLinkSentence(created.text, name, link);

    const got = await srv.tool('app_get', { appId: id });
    assert.equal(got.data.app.link, link);
    assert.equal(got.data.link, link);
    const updated = await srv.tool('app_update', { appId: id, icon: '🧫' });
    assert.equal(updated.data.app.link, link);
    assertLinkSentence(updated.text, name, link);
    const undone = await srv.tool('app_undo', { appId: id });
    assert.equal(undone.isError, true, 'no earlier page to undo');
    const list = await srv.tool('apps_list', {});
    assert.equal(list.data.apps.find((one) => one.id === id).link, link);
    const phone = await srv.request(`/api/apps/${id}`);
    assert.equal(phone.body.link, link);
  } finally {
    await close();
  }
});

test('tool descriptions and the guide teach the card link and app_create over HTML files', async () => {
  const { srv, close } = await boot({ PUBLIC_URL: PUBLIC });
  try {
    const init = await srv.mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
    const guide = init.body.result.instructions;
    assert.ok(guide.length <= 8893, `the guide grew to ${guide.length} characters`);
    for (const needle of [
      /app_create/, /not as an HTML file/, /in the chat and in the Library/, /never tell the owner to look in "My apps"/i,
      /on its own line at the end of your answer/, /\[<app name>\]\(<link>\)/, /sees it as a card/,
      /link/, /\/my-apps\/open\//, /myagent:\/\/\/my-app\//,
      /a list, a tracker, a planner or a small tool/,
    ]) {
      assert.match(guide, needle, `the guide must include ${needle}`);
    }

    const tools = await srv.mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const byName = Object.fromEntries(tools.body.result.tools.map((one) => [one.name, one]));
    for (const name of ['apps_list', 'app_get', 'app_create', 'app_update', 'app_undo']) {
      const text = byName[name].description;
      assert.match(text, /link/, `${name} description names link`);
      assert.match(text, /on its own line at the end of your answer/, `${name} description has the card rule`);
      assert.match(text, /\[<app name>\]\(<link>\)/, `${name} description shows the card form`);
      assert.match(text, /sees it as a card/, `${name} description says it is a card`);
      assert.match(text, /in the chat and in the Library/, `${name} description says where the app is`);
      assert.match(text, /never tell the owner to look in "My apps"/i, `${name} description forbids "My apps"`);
    }
    for (const name of ['app_create', 'app_update', 'app_get', 'apps_list']) {
      assert.match(byName[name].description, /not as an HTML file/, `${name} description forbids an HTML file`);
      assert.match(byName[name].description, /a list, a tracker, a planner or a small tool/, `${name} description lists example asks`);
    }
    assert.ok(byName.app_create.description.includes('window.myApp'));
    assert.ok(byName.app_create.description.includes('Page contract'));

    const created = await srv.tool('app_create', { name: nextName('Next Steps'), icon: '🛒', html: VALID_HTML });
    assert.equal(created.isError, false, created.text);
    assert.equal(typeof created.data.nextSteps, 'string');
    assert.match(created.data.nextSteps, /in the chat and in the Library/);
    assert.doesNotMatch(created.data.nextSteps, /tell the owner where the app is/i);
  } finally {
    await close();
  }
});

function assertSmallPageHeaders(res) {
  assert.match(res.headers.get('content-type') ?? '', /^text\/html; charset=utf-8/i);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const csp = res.headers.get('content-security-policy') ?? '';
  assert.ok(csp.includes("default-src 'none'"), csp);
  assert.ok(csp.includes("style-src 'nonce-"), csp);
  assert.ok(csp.includes("script-src 'nonce-"), csp);
  assert.ok(csp.includes("base-uri 'none'"), csp);
  assert.ok(csp.includes("form-action 'none'"), csp);
  assert.ok(csp.includes("frame-ancestors 'none'"), csp);
  return csp;
}

test('GET /my-apps/open/<id> and /open/<id>: no bearer, same answer for any UUID, one app try, no name or content', async () => {
  const { srv, close } = await boot({ PUBLIC_URL: PUBLIC });
  try {
    const name = nextName('Hidden Secret Name');
    const created = await srv.tool('app_create', { name, icon: '🔒', html: VALID_HTML });
    assert.equal(created.isError, false, created.text);
    const id = created.data.app.id;
    const missing = randomUUID();

    for (const base of ['/my-apps/open', '/open']) {
      const existing = await srv.request(`${base}/${id}`, { key: null });
      assert.equal(existing.status, 200, existing.text);
      const cspExisting = assertSmallPageHeaders(existing);
      assert.ok(existing.text.includes('Open in My Agent'), existing.text);
      assert.ok(existing.text.includes(`href="myagent:///my-app/${id}"`), existing.text);
      assert.equal((existing.text.match(/location\.href\s*=/g) ?? []).length, 1, 'it tries the app address once');
      assert.ok(existing.text.includes(`myagent:///my-app/${id}`));
      assert.ok(existing.text.includes('prefers-color-scheme: dark'), 'light and dark styles');
      assert.ok(existing.text.includes('class="button"'), 'same small page style');
      assert.ok(!/<script[^>]*\ssrc=|<link\b|\bsrc=/i.test(existing.text), 'no outside files');
      assert.ok(!/https?:\/\//.test(existing.text), 'no outside address');
      assert.ok(!existing.text.includes(name), 'no app name in the page');
      assert.ok(!existing.text.includes('Hidden Secret'), 'no app name in the page');
      assert.ok(!existing.text.includes(VALID_HTML), 'no app content in the page');
      assert.ok(!existing.text.includes('data:'), 'no app content in the page');

      const absent = await srv.request(`${base}/${missing}`, { key: null });
      assert.equal(absent.status, 200, absent.text);
      const cspAbsent = assertSmallPageHeaders(absent);
      assert.equal(cspAbsent.replace(/nonce-[^']+/g, 'nonce-X'), cspExisting.replace(/nonce-[^']+/g, 'nonce-X'), 'same CSP shape');
      const normalizedExisting = existing.text.split(id).join('<ID>').replace(/nonce="[^"]+"/g, 'nonce="X"');
      const normalizedAbsent = absent.text.split(missing).join('<ID>').replace(/nonce="[^"]+"/g, 'nonce="X"');
      assert.equal(normalizedAbsent, normalizedExisting, 'the same page whether or not the app exists');
    }

    // The callback page has the same headers, CSP shape and style markers.
    const callback = await srv.request('/my-apps/openrouter/callback?code=x&state=y', { key: null });
    assert.equal(callback.status, 400, callback.text);
    const cspCallback = assertSmallPageHeaders(callback);
    const openPage = await srv.request(`/my-apps/open/${id}`, { key: null });
    const cspOpen = assertSmallPageHeaders(openPage);
    assert.equal(cspOpen.replace(/nonce-[^']+/g, 'nonce-X'), cspCallback.replace(/nonce-[^']+/g, 'nonce-X'), 'same CSP as the callback page');
    assert.ok(openPage.text.includes('prefers-color-scheme: dark'));
    assert.ok(callback.text.includes('prefers-color-scheme: dark'));

    // UUID check, exact path and GET only.
    for (const bad of ['not-a-uuid', '1234', `${id}x`, '<script>alert(1)<%2Fscript>'.replace('/', '')]) {
      const res = await srv.request(`/my-apps/open/${encodeURIComponent(bad)}`, { key: null });
      assert.equal(res.status, 404, `${bad}: ${res.text}`);
      assert.ok(!res.text.includes('Open in My Agent'), 'no page for a bad id');
      assert.ok(!res.text.includes('<script>alert'), 'the bad id is not echoed');
    }
    assert.equal((await srv.request(`/my-apps/open/${id}/`, { key: null })).status, 404);
    assert.equal((await srv.request(`/my-apps/open/${id}/extra`, { key: null })).status, 404);
    assert.equal((await srv.request('/my-apps/open', { key: null })).status, 404);
    assert.equal((await srv.request('/open', { key: null })).status, 404);
    const post = await srv.request(`/my-apps/open/${id}`, { method: 'POST', key: null });
    assert.equal(post.status, 405, post.text);
    const wrongBearer = await srv.request(`/my-apps/open/${id}`, { key: 'wrong-key-01234567890123456789' });
    assert.equal(wrongBearer.status, 200, 'a bearer token changes nothing');
  } finally {
    await close();
  }
});
