import { test, before, after } from 'node:test';
import { FIT_STYLE } from '../src/routes.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PHONE_KEY, MCP_KEY, startServer, VALID_HTML } from './helpers.mjs';

let srv;
let seq = 0;

before(async () => {
  srv = await startServer();
});

after(async () => {
  await srv.cleanup();
});

function nextName(prefix) {
  seq += 1;
  return `${prefix} ${seq}`;
}

async function createApp(name, html = VALID_HTML) {
  const res = await srv.tool('app_create', { name, icon: '🛒', description: 'test app', html });
  assert.equal(res.isError, false, res.text);
  return res.data.app;
}

async function addItem(appId, fields, extra = {}) {
  return srv.request(`/api/apps/${appId}/items`, { method: 'POST', body: { collection: 'items', fields, ...extra } });
}

test('both keys on both sides: right, wrong, missing, swapped', async () => {
  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
  assert.equal((await srv.request('/api/apps')).status, 200);
  assert.equal((await srv.request('/api/apps', { key: null })).status, 401);
  assert.equal((await srv.request('/api/apps', { key: 'wrong-key-1234567890' })).status, 401);
  assert.equal((await srv.request('/api/apps', { key: MCP_KEY })).status, 403);

  assert.equal((await srv.mcp(ping, { key: MCP_KEY })).status, 200);
  assert.equal((await srv.mcp(ping, { key: null })).status, 401);
  assert.equal((await srv.mcp(ping, { key: 'wrong-key-1234567890' })).status, 401);
  assert.equal((await srv.mcp(ping, { key: PHONE_KEY })).status, 403);

  assert.equal((await srv.request('/api/reminders', { key: null })).status, 401);
  assert.equal((await srv.request('/api/changes?since=0', { key: null })).status, 401);
  assert.equal((await srv.request('/api/changes?since=0', { key: MCP_KEY })).status, 403);

  const wrong = await srv.request('/api/apps', { key: MCP_KEY });
  assert.equal(typeof wrong.body.error, 'string');
  const mcpWrong = await srv.mcp(ping, { key: 'wrong-key-1234567890' });
  assert.equal(typeof mcpWrong.body.error, 'string');
});

test('MCP takes POST only; GET and DELETE answer 405', async () => {
  assert.equal((await srv.request('/mcp', { method: 'GET', key: MCP_KEY })).status, 405);
  assert.equal((await srv.request('/mcp', { method: 'DELETE', key: MCP_KEY })).status, 405);
  assert.equal((await srv.request('/mcp', { method: 'PUT', key: MCP_KEY })).status, 405);
});

test('requests with an Origin header are refused', async () => {
  const headers = { origin: 'https://example.com' };
  const health = await srv.request('/health', { key: null, headers });
  assert.equal(health.status, 403);
  assert.equal(typeof health.body.error, 'string');
  const api = await srv.request('/api/apps', { headers });
  assert.equal(api.status, 403);
  const mcp = await srv.request('/mcp', {
    method: 'POST', key: MCP_KEY, headers, body: { jsonrpc: '2.0', id: 1, method: 'ping' },
  });
  assert.equal(mcp.status, 403);
});

test('paths work under /my-apps for /health and /api, but not /mcp', async () => {
  assert.equal((await srv.request('/my-apps/health', { key: null })).status, 200);
  const prefixed = await srv.request('/my-apps/api/apps');
  assert.equal(prefixed.status, 200);
  assert.ok(Array.isArray(prefixed.body.apps));
  assert.equal((await srv.request('/my-apps/api/apps', { key: null })).status, 401);
  assert.equal((await srv.request('/my-apps/api/apps', { key: MCP_KEY })).status, 403);
  const prefixedChanges = await srv.request('/my-apps/api/changes?since=0');
  assert.equal(prefixedChanges.status, 200);
  assert.ok(prefixedChanges.body.revision > 0);

  const mcpPrefixed = await srv.request('/my-apps/mcp', {
    method: 'POST', key: MCP_KEY, body: { jsonrpc: '2.0', id: 1, method: 'ping' },
  });
  assert.equal(mcpPrefixed.status, 404);
  assert.equal((await srv.request('/my-apps/mcp', { method: 'GET', key: MCP_KEY })).status, 404);
  assert.equal((await srv.request('/my-apps/nope')).status, 404);
  assert.equal((await srv.request('/my-apps', { key: null })).status, 404);
});

test('body limit, bad JSON, unknown fields and wrong methods', async () => {
  const app = await createApp(nextName('Limits'));
  const huge = JSON.stringify({ collection: 'items', fields: { blob: 'x'.repeat(2 * 1024 * 1024 + 10) } });
  const tooBig = await srv.request(`/api/apps/${app.id}/items`, {
    method: 'POST', raw: huge, headers: { 'content-type': 'application/json' },
  });
  assert.equal(tooBig.status, 413);
  assert.equal(typeof tooBig.body.error, 'string');
  const mcpHuge = await srv.request('/mcp', {
    method: 'POST', key: MCP_KEY, raw: huge, headers: { 'content-type': 'application/json' },
  });
  assert.equal(mcpHuge.status, 413);

  const badJson = await srv.request(`/api/apps/${app.id}/items`, {
    method: 'POST', raw: '{nope', headers: { 'content-type': 'application/json' },
  });
  assert.equal(badJson.status, 400);
  const arrayBody = await srv.request(`/api/apps/${app.id}/items`, { method: 'POST', body: [] });
  assert.equal(arrayBody.status, 400);

  const unknown = await addItem(app.id, { name: 'a' }, { extra: 1 });
  assert.equal(unknown.status, 400);
  assert.match(unknown.body.error, /Unknown field "extra"/);
  assert.match(unknown.body.error, /Allowed fields: id, collection, fields/);

  const patchUnknown = await srv.request(`/api/apps/${app.id}/items/${randomUUID()}`, {
    method: 'PATCH', body: { fields: { name: 'b' }, other: true },
  });
  assert.equal(patchUnknown.status, 400);
  assert.match(patchUnknown.body.error, /Unknown field "other"/);

  assert.equal((await srv.request('/api/apps', { method: 'POST', body: {} })).status, 405);
  assert.equal((await srv.request('/health', { method: 'POST', key: null })).status, 405);
});

test('items: add, list oldest first, validation, merge, null removes, delete is idempotent', async () => {
  const app = await createApp(nextName('Items'));
  const first = await addItem(app.id, { name: 'Milk', done: false, note: 'full fat' });
  assert.equal(first.status, 201, first.text);
  assert.equal(first.body.item.collection, 'items');
  assert.equal(first.body.item.name, 'Milk');
  assert.ok(first.body.revision > 0);
  const second = await addItem(app.id, { name: 'Bread', done: false });
  assert.equal(second.status, 201, second.text);

  const list = await srv.request(`/api/apps/${app.id}/items`);
  assert.equal(list.status, 200);
  assert.equal(list.body.revision, second.body.revision);
  assert.deepEqual(list.body.items.map((item) => item.name), ['Milk', 'Bread']);

  const appInfo = await srv.request(`/api/apps/${app.id}`);
  assert.equal(appInfo.status, 200);
  assert.equal(appInfo.body.itemCount, 2);
  assert.equal(appInfo.body.html, FIT_STYLE + VALID_HTML);
  assert.equal(appInfo.body.revision, second.body.revision);

  const patch = await srv.request(`/api/apps/${app.id}/items/${first.body.item.id}`, {
    method: 'PATCH', body: { fields: { done: true, note: null, qty: 2 } },
  });
  assert.equal(patch.status, 200, patch.text);
  assert.equal(patch.body.item.done, true);
  assert.equal(patch.body.item.qty, 2);
  assert.equal('note' in patch.body.item, false);
  assert.equal(patch.body.item.name, 'Milk');
  assert.ok(patch.body.revision > second.body.revision);

  assert.equal((await srv.request(`/api/apps/${app.id}/items/${first.body.item.id}`, { method: 'PATCH', body: { fields: {} } })).status, 400);
  assert.equal((await srv.request(`/api/apps/${app.id}/items/${first.body.item.id}`, { method: 'PATCH', body: {} })).status, 400);
  assert.equal((await addItem(app.id, { id: 'x', name: 'Bad' })).status, 400);
  for (const key of ['collection', 'createdAt', 'updatedAt']) {
    assert.equal((await addItem(app.id, { [key]: 'x' })).status, 400);
  }
  assert.equal((await srv.request(`/api/apps/${app.id}/items/${first.body.item.id}`, { method: 'PATCH', body: { fields: { collection: 'other' } } })).status, 400);
  assert.equal((await srv.request(`/api/apps/${app.id}/items`, { method: 'POST', body: { collection: 'Items', fields: { name: 'x' } } })).status, 400);
  assert.equal((await srv.request(`/api/apps/${app.id}/items`, { method: 'POST', body: { fields: { name: 'x' } } })).status, 400);
  assert.equal((await addItem(app.id, { blob: 'x'.repeat(17 * 1024) })).status, 400);
  assert.equal((await srv.request(`/api/apps/${app.id}/items`, { method: 'POST', body: { collection: 'items', fields: 'no' } })).status, 400);

  const del = await srv.request(`/api/apps/${app.id}/items/${second.body.item.id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal(del.body.ok, true);
  assert.ok(del.body.revision > patch.body.revision);
  const delAgain = await srv.request(`/api/apps/${app.id}/items/${second.body.item.id}`, { method: 'DELETE' });
  assert.equal(delAgain.status, 200);
  assert.equal(delAgain.body.ok, true);
  assert.equal(delAgain.body.revision, del.body.revision);
  const after = await srv.request(`/api/apps/${app.id}/items`);
  assert.equal(after.body.items.length, 1);
});

test('POST item with an id is a safe retry', async () => {
  const app = await createApp(nextName('Retry'));
  const id = randomUUID();
  const one = await addItem(app.id, { name: 'Eggs' }, { id });
  assert.equal(one.status, 201, one.text);
  const two = await addItem(app.id, { name: 'Different' }, { id });
  assert.equal(two.status, 201, two.text);
  assert.equal(two.body.item.id, id);
  assert.equal(two.body.item.name, 'Eggs');
  assert.equal(two.body.item.createdAt, one.body.item.createdAt);
  assert.equal(two.body.revision, one.body.revision);
  const list = await srv.request(`/api/apps/${app.id}/items`);
  assert.equal(list.body.items.length, 1);
  assert.equal((await addItem(app.id, { name: 'x' }, { id: 'not-a-uuid' })).status, 400);
});

test('an item is only reachable through its own app', async () => {
  const a = await createApp(nextName('Owner A'));
  const b = await createApp(nextName('Other B'));
  const added = await addItem(a.id, { name: 'Secret A' });
  assert.equal(added.status, 201, added.text);
  const itemId = added.body.item.id;

  const viaB = await srv.request(`/api/apps/${b.id}/items`);
  assert.equal(viaB.body.items.length, 0);
  const patchViaB = await srv.request(`/api/apps/${b.id}/items/${itemId}`, { method: 'PATCH', body: { fields: { name: 'Hacked' } } });
  assert.equal(patchViaB.status, 404);
  const deleteViaB = await srv.request(`/api/apps/${b.id}/items/${itemId}`, { method: 'DELETE' });
  assert.equal(deleteViaB.status, 200);
  assert.equal(deleteViaB.body.ok, true);
  const stillA = await srv.request(`/api/apps/${a.id}/items`);
  assert.equal(stillA.body.items.length, 1);
  assert.equal(stillA.body.items[0].name, 'Secret A');
  const postWithOtherId = await addItem(b.id, { name: 'Clone' }, { id: itemId });
  assert.equal(postWithOtherId.status, 409);
  assert.equal(typeof postWithOtherId.body.error, 'string');
  assert.equal((await srv.request(`/api/apps/${randomUUID()}/items`)).status, 404);
});

test('changes returns at once when revision is already above since', async () => {
  const app = await createApp(nextName('Changes immediate'));
  await addItem(app.id, { name: 'one' });
  const current = (await srv.request('/api/changes?since=0')).body.revision;
  const start = Date.now();
  const immediate = await srv.request(`/api/changes?since=${current - 1}`);
  assert.equal(immediate.status, 200);
  assert.equal(immediate.body.revision, current);
  assert.ok(Date.now() - start < 300);
  const zero = await srv.request('/api/changes?since=0');
  assert.equal(zero.body.revision, current);
  assert.equal((await srv.request('/api/changes')).status, 400);
  assert.equal((await srv.request('/api/changes?since=abc')).status, 400);
  assert.equal((await srv.request('/api/changes?since=-1')).status, 400);
});

test('changes answers on a change', async () => {
  const app = await createApp(nextName('Changes live'));
  const before = (await srv.request('/api/changes?since=0')).body.revision;
  const waiting = srv.request(`/api/changes?since=${before}`);
  await new Promise((resolve) => setTimeout(resolve, 80));
  const added = await addItem(app.id, { name: 'fresh' });
  const changedAt = Date.now();
  const answer = await waiting;
  assert.equal(answer.status, 200);
  assert.equal(answer.body.revision, added.body.revision);
  assert.ok(answer.body.revision > before);
  assert.ok(Date.now() - changedAt < 300);
});

test('changes answers after the wait with the same revision', async () => {
  const current = (await srv.request('/api/changes?since=0')).body.revision;
  const start = Date.now();
  const answer = await srv.request(`/api/changes?since=${current}`);
  const elapsed = Date.now() - start;
  assert.equal(answer.status, 200);
  assert.equal(answer.body.revision, current);
  assert.ok(elapsed >= 300, `waited ${elapsed} ms`);
  assert.ok(elapsed < 2000, `waited ${elapsed} ms`);
});

test('at most 20 waiting changes calls; the oldest is answered early', async () => {
  const slow = await startServer({ env: { CHANGES_WAIT_MS: '1500' } });
  try {
    const current = (await slow.request('/api/changes?since=0')).body.revision;
    const started = Date.now();
    const calls = [];
    for (let i = 0; i < 21; i++) {
      calls.push(slow.request(`/api/changes?since=${current}`).then((res) => ({ res, elapsed: Date.now() - started })));
    }
    const first = await Promise.race(calls);
    const firstElapsed = Date.now() - started;
    assert.equal(first.res.status, 200);
    assert.equal(first.res.body.revision, current);
    assert.ok(firstElapsed < 1200, `oldest waiter must answer early, got ${firstElapsed} ms`);
    const all = await Promise.all(calls);
    assert.equal(all.length, 21);
    for (const one of all) {
      assert.equal(one.res.status, 200);
      assert.equal(one.res.body.revision, current);
    }
    assert.ok(Math.max(...all.map((one) => one.elapsed)) >= 1300);
  } finally {
    await slow.cleanup();
  }
});

test('reminders: list with app name, cancel, impossible dates and weekly days', async () => {
  const app = await createApp(nextName('Reminders'));
  const badDates = ['2026-02-30', '2025-02-29', '2026-13-01', '2026-04-31', '2026-00-10', '2026-1-1', '26-01-01', '2026-01-32'];
  for (const date of badDates) {
    const bad = await srv.tool('reminder_set', { text: 'Bad date', date, time: '10:00' });
    assert.equal(bad.isError, true, `date should be impossible: ${date}`);
    assert.match(bad.text, /date/);
  }
  for (const time of ['24:00', '12:60', '9:00', '25:10', 'noon']) {
    const bad = await srv.tool('reminder_set', { text: 'Bad time', date: '2026-12-31', time });
    assert.equal(bad.isError, true, `time should be bad: ${time}`);
  }
  const leap = await srv.tool('reminder_set', { text: 'Leap day', date: '2024-02-29', time: '08:05' });
  assert.equal(leap.isError, false, leap.text);
  assert.equal(leap.data.reminder.days, undefined);
  assert.equal(leap.data.reminder.repeat, 'none');

  const linked = await srv.tool('reminder_set', { text: 'Weekly shop', date: '2026-12-31', time: '09:30', repeat: 'weekly', days: [5, 1, 3], appId: app.id });
  assert.equal(linked.isError, false, linked.text);
  assert.deepEqual(linked.data.reminder.days, [1, 3, 5]);
  const reminderId = linked.data.reminder.id;

  const badWeekly = [
    { repeat: 'weekly' },
    { repeat: 'weekly', days: [] },
    { repeat: 'weekly', days: [0] },
    { repeat: 'weekly', days: [8] },
    { repeat: 'weekly', days: [1, 1] },
    { repeat: 'weekly', days: [1, 2, 3, 4, 5, 6, 7, 1] },
    { repeat: 'weekly', days: ['1'] },
    { repeat: 'daily', days: [1] },
    { repeat: 'monthly', days: [] },
    { repeat: 'yearly' },
  ];
  for (const extra of badWeekly) {
    const bad = await srv.tool('reminder_set', { text: 'Bad weekly', date: '2026-12-31', time: '09:00', ...extra });
    assert.equal(bad.isError, true, `should refuse ${JSON.stringify(extra)}`);
  }
  const unknownApp = await srv.tool('reminder_set', { text: 'Ghost', date: '2026-12-31', time: '09:00', appId: randomUUID() });
  assert.equal(unknownApp.isError, true);
  assert.equal((await srv.tool('reminder_set', { text: '   ', date: '2026-12-31', time: '09:00' })).isError, true);
  assert.equal((await srv.tool('reminder_set', { text: 'x'.repeat(201), date: '2026-12-31', time: '09:00' })).isError, true);

  const list = await srv.request('/api/reminders');
  assert.equal(list.status, 200);
  const found = list.body.reminders.find((reminder) => reminder.id === reminderId);
  assert.ok(found);
  assert.equal(found.appName, app.name);
  assert.equal(found.appIcon, '🛒');
  assert.deepEqual(found.days, [1, 3, 5]);
  assert.equal(found.repeat, 'weekly');
  const unlinked = list.body.reminders.find((reminder) => reminder.id === leap.data.reminder.id);
  assert.equal(unlinked.appId, null);
  assert.equal('appName' in unlinked, false);
  assert.equal('appIcon' in unlinked, false);

  const del = await srv.request(`/api/reminders/${reminderId}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal(del.body.ok, true);
  assert.equal((await srv.request(`/api/reminders/${reminderId}`, { method: 'DELETE' })).status, 404);
  const after = await srv.request('/api/reminders');
  assert.equal(after.body.reminders.some((reminder) => reminder.id === reminderId), false);
  await srv.request(`/api/reminders/${leap.data.reminder.id}`, { method: 'DELETE' });
});

test('deleting an app deletes its items and reminders', async () => {
  const app = await createApp(nextName('Cascade'));
  const added = await addItem(app.id, { name: 'Will go' });
  assert.equal(added.status, 201, added.text);
  const reminder = await srv.tool('reminder_set', { text: 'Goes too', date: '2026-12-30', time: '12:00', appId: app.id });
  assert.equal(reminder.isError, false, reminder.text);
  const removed = await srv.request(`/api/apps/${app.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.ok, true);
  assert.equal((await srv.request(`/api/apps/${app.id}`)).status, 404);
  assert.equal((await srv.request(`/api/apps/${app.id}/items`)).status, 404);
  assert.equal((await srv.request(`/api/apps/${app.id}`, { method: 'DELETE' })).status, 404);
  const reminders = await srv.request('/api/reminders');
  assert.equal(reminders.body.reminders.some((item) => item.id === reminder.data.reminder.id), false);
  const apps = await srv.request('/api/apps');
  assert.equal(apps.body.apps.some((item) => item.id === app.id), false);
  assert.ok(removed.body.revision >= added.body.revision);
});

test('app list has newest change first', async () => {
  const first = await createApp(nextName('Order First'));
  await new Promise((resolve) => setTimeout(resolve, 10));
  const second = await createApp(nextName('Order Second'));
  let list = await srv.request('/api/apps');
  assert.ok(list.body.apps.findIndex((app) => app.id === second.id) < list.body.apps.findIndex((app) => app.id === first.id));
  await new Promise((resolve) => setTimeout(resolve, 10));
  const changed = await srv.tool('app_update', { appId: first.id, description: 'changed now' });
  assert.equal(changed.isError, false, changed.text);
  list = await srv.request('/api/apps');
  assert.ok(list.body.apps.findIndex((app) => app.id === first.id) < list.body.apps.findIndex((app) => app.id === second.id));
});

test('at most 5000 items per app', async () => {
  const limited = await startServer();
  try {
    const created = await limited.tool('app_create', { name: 'Big list', icon: '📋', html: VALID_HTML });
    assert.equal(created.isError, false, created.text);
    const appId = created.data.app.id;
    const batch = Array.from({ length: 100 }, (_, index) => ({ n: index }));
    for (let i = 0; i < 50; i++) {
      const res = await limited.tool('items_add', { appId, collection: 'items', items: batch });
      assert.equal(res.isError, false, `batch ${i}: ${res.text}`);
    }
    const over = await limited.tool('items_add', { appId, collection: 'items', items: [{ n: 'over' }] });
    assert.equal(over.isError, true);
    assert.match(over.text, /5000/);
    const phone = await limited.request(`/api/apps/${appId}/items`, { method: 'POST', body: { collection: 'items', fields: { n: 'over' } } });
    assert.equal(phone.status, 409);
    const listed = await limited.tool('items_list', { appId, collection: 'items', limit: 500, offset: 0 });
    assert.equal(listed.data.total, 5000);
    assert.equal(listed.data.items.length, 500);
  } finally {
    await limited.cleanup();
  }
});

test('at most 100 reminders', async () => {
  const limited = await startServer();
  try {
    for (let i = 0; i < 100; i++) {
      const res = await limited.tool('reminder_set', { text: `Reminder ${i}`, date: '2026-12-31', time: '10:00' });
      assert.equal(res.isError, false, `reminder ${i}: ${res.text}`);
    }
    const over = await limited.tool('reminder_set', { text: 'One more', date: '2026-12-31', time: '10:00' });
    assert.equal(over.isError, true);
    assert.match(over.text, /100 reminders/);
    const list = await limited.request('/api/reminders');
    assert.equal(list.body.reminders.length, 100);
    const cancelled = await limited.request(`/api/reminders/${list.body.reminders[0].id}`, { method: 'DELETE' });
    assert.equal(cancelled.status, 200);
    const again = await limited.tool('reminder_set', { text: 'One more', date: '2026-12-31', time: '10:00' });
    assert.equal(again.isError, false, again.text);
  } finally {
    await limited.cleanup();
  }
});
