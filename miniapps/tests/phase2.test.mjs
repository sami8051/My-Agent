import { test, before, after } from 'node:test';
import { FIT_STYLE } from '../src/routes.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ROOT, PHONE_KEY, PHONE_KEY_SHA256, MCP_KEY, startServer, freePort, baseEnv, VALID_HTML,
} from './helpers.mjs';
import { readSettings } from '../server.mjs';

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

async function createApp(name, extra = {}) {
  const res = await srv.tool('app_create', { name, icon: '🧪', description: 'test app', html: VALID_HTML, ...extra });
  assert.equal(res.isError, false, res.text);
  return res.data.app;
}

test('layout: default, PUT with revision, 409 on old revision and validation', async () => {
  const initial = await srv.request('/api/layout');
  assert.equal(initial.status, 200);
  assert.equal(initial.body.revision, 1);
  assert.deepEqual(initial.body.tabs, ['feed', 'goals', 'library', 'ideas']);
  assert.deepEqual(initial.body.hidden, []);

  const a = await createApp(nextName('Layout A'));
  const b = await createApp(nextName('Layout B'));
  const beforeRevision = (await srv.request('/api/changes?since=0')).body.revision;

  const put = await srv.request('/api/layout', {
    method: 'PUT',
    body: { revision: 1, tabs: ['feed', `app:${a.id}`], hidden: [b.id] },
  });
  assert.equal(put.status, 200, put.text);
  assert.equal(put.body.revision, 2);
  assert.deepEqual(put.body.tabs, ['feed', `app:${a.id}`]);
  assert.deepEqual(put.body.hidden, [b.id]);
  const changed = await srv.request(`/api/changes?since=${beforeRevision}`);
  assert.ok(changed.body.revision > beforeRevision, 'a layout change raises the store revision');

  const stale = await srv.request('/api/layout', {
    method: 'PUT',
    body: { revision: 1, tabs: ['ideas'], hidden: [] },
  });
  assert.equal(stale.status, 409);
  assert.match(stale.body.error, /layout/);

  const both = await srv.request('/api/layout', {
    method: 'PUT',
    body: { revision: 2, tabs: [`app:${a.id}`], hidden: [a.id] },
  });
  assert.equal(both.status, 400);

  const duplicate = await srv.request('/api/layout', {
    method: 'PUT',
    body: { revision: 2, tabs: ['feed', 'feed'], hidden: [] },
  });
  assert.equal(duplicate.status, 400);

  const tooManyTabs = ['feed', 'ideas', 'goals', 'library', ...Array.from({ length: 9 }, () => `app:${randomUUID()}`)];
  assert.equal(tooManyTabs.length, 13);
  assert.equal((await srv.request('/api/layout', {
    method: 'PUT', body: { revision: 2, tabs: tooManyTabs, hidden: [] },
  })).status, 400);

  for (const badEntry of ['nope', 'app:not-a-uuid', 5]) {
    assert.equal((await srv.request('/api/layout', {
      method: 'PUT', body: { revision: 2, tabs: [badEntry], hidden: [] },
    })).status, 400);
  }
  assert.equal((await srv.request('/api/layout', {
    method: 'PUT', body: { revision: 2, tabs: [], hidden: ['not-a-uuid'] },
  })).status, 400);
  assert.equal((await srv.request('/api/layout', {
    method: 'PUT', body: { revision: 2, tabs: [`app:${randomUUID()}`], hidden: [] },
  })).status, 404);
  assert.equal((await srv.request('/api/layout', {
    method: 'PUT', body: { revision: 2, tabs: [], hidden: [randomUUID()] },
  })).status, 404);
  assert.equal((await srv.request('/api/layout', {
    method: 'PUT', body: { revision: 2, tabs: [] },
  })).status, 400);
  assert.equal((await srv.request('/api/layout', {
    method: 'PUT', body: { revision: 2, tabs: [], hidden: [], extra: 1 },
  })).status, 400);
  assert.equal((await srv.request('/api/layout', {
    method: 'PUT', body: { tabs: [], hidden: [] },
  })).status, 400);

  const layout = await srv.request('/api/layout');
  assert.equal(layout.body.revision, 2);
  assert.deepEqual(layout.body.tabs, ['feed', `app:${a.id}`]);
  assert.deepEqual(layout.body.hidden, [b.id]);
});

test('MCP layout_get and app_place; hidden apps keep working; delete takes an app out', async () => {
  const layoutStart = await srv.tool('layout_get', {});
  assert.equal(layoutStart.isError, false, layoutStart.text);
  assert.ok(Array.isArray(layoutStart.data.tabs));
  assert.equal((await srv.tool('layout_get', { extra: 1 })).isError, true);

  const app = await createApp(nextName('Place App'));
  const before = (await srv.tool('layout_get', {})).data;

  const toTab = await srv.tool('app_place', { appId: app.id, place: 'tab', position: 1 });
  assert.equal(toTab.isError, false, toTab.text);
  assert.equal(toTab.data.tabs[0], `app:${app.id}`);
  assert.ok(toTab.data.revision > before.revision);

  const hidden = await srv.tool('app_place', { appId: app.id, place: 'hidden' });
  assert.equal(hidden.isError, false, hidden.text);
  assert.ok(hidden.data.hidden.includes(app.id));
  assert.equal(hidden.data.tabs.includes(`app:${app.id}`), false);

  const still = await srv.tool('app_get', { appId: app.id });
  assert.equal(still.isError, false);
  const added = await srv.tool('items_add', { appId: app.id, collection: 'items', items: [{ name: 'works while hidden' }] });
  assert.equal(added.isError, false, added.text);
  const reminder = await srv.tool('reminder_set', { text: 'Hidden reminder', date: '2026-12-31', time: '09:00', appId: app.id });
  assert.equal(reminder.isError, false, reminder.text);

  const menu = await srv.tool('app_place', { appId: app.id, place: 'menu' });
  assert.equal(menu.isError, false, menu.text);
  assert.equal(menu.data.tabs.includes(`app:${app.id}`), false);
  assert.equal(menu.data.hidden.includes(app.id), false);

  await srv.tool('app_place', { appId: app.id, place: 'tab' });
  const layoutWithTab = (await srv.tool('layout_get', {})).data;
  assert.ok(layoutWithTab.tabs.includes(`app:${app.id}`));
  const deleted = await srv.tool('app_delete', { appId: app.id });
  assert.equal(deleted.isError, false, deleted.text);
  const afterDelete = (await srv.tool('layout_get', {})).data;
  assert.equal(afterDelete.tabs.includes(`app:${app.id}`), false);
  assert.ok(afterDelete.revision > layoutWithTab.revision);

  const hiddenApp = await createApp(nextName('Hidden Delete'));
  await srv.tool('app_place', { appId: hiddenApp.id, place: 'hidden' });
  const revBeforeDelete = (await srv.tool('layout_get', {})).data.revision;
  await srv.tool('app_delete', { appId: hiddenApp.id });
  const afterHiddenDelete = (await srv.tool('layout_get', {})).data;
  assert.equal(afterHiddenDelete.hidden.includes(hiddenApp.id), false);
  assert.ok(afterHiddenDelete.revision > revBeforeDelete);

  assert.equal((await srv.tool('app_place', {})).isError, true);
  assert.equal((await srv.tool('app_place', { appId: app.id, place: 'nope' })).isError, true);
  assert.equal((await srv.tool('app_place', { appId: app.id, place: 'tab', position: 0 })).isError, true);
  assert.equal((await srv.tool('app_place', { appId: app.id, place: 'tab', position: 14 })).isError, true);
  assert.equal((await srv.tool('app_place', { appId: app.id, place: 'menu', position: 1 })).isError, true);
  assert.equal((await srv.tool('app_place', { appId: randomUUID(), place: 'tab' })).isError, true);
  assert.equal((await srv.tool('app_place', { appId: app.id, place: 'tab', extra: 1 })).isError, true);

  const full = await startServer();
  try {
    const apps = [];
    for (let i = 0; i < 9; i++) {
      const res = await full.tool('app_create', { name: `Full ${i}`, icon: '📦', html: VALID_HTML });
      assert.equal(res.isError, false, res.text);
      apps.push(res.data.app);
    }
    const tabs = ['feed', 'ideas', 'goals', 'library', ...apps.slice(0, 8).map((one) => `app:${one.id}`)];
    const layout = await full.request('/api/layout');
    const put = await full.request('/api/layout', {
      method: 'PUT', body: { revision: layout.body.revision, tabs, hidden: [] },
    });
    assert.equal(put.status, 200, put.text);
    assert.equal(put.body.tabs.length, 12);
    const over = await full.tool('app_place', { appId: apps[8].id, place: 'tab' });
    assert.equal(over.isError, true);
    assert.match(over.text, /12/);
    const badPosition = await full.tool('app_place', { appId: apps[8].id, place: 'tab', position: 14 });
    assert.equal(badPosition.isError, true);
    const positionTooHigh = await full.tool('app_place', { appId: apps[8].id, place: 'tab', position: 13 });
    assert.equal(positionTooHigh.isError, true);
  } finally {
    await full.cleanup();
  }
});

test('appearing: create, update, PATCH /api/apps/:id and validation', async () => {
  const appears = { days: [5, 1, 3], from: '09:00', to: '17:00' };
  const created = await srv.tool('app_create', {
    name: nextName('Appearing'), icon: '⏰', description: 'planner', html: VALID_HTML, appears,
  });
  assert.equal(created.isError, false, created.text);
  assert.deepEqual(created.data.app.appears, { days: [1, 3, 5], from: '09:00', to: '17:00' });
  const appId = created.data.app.id;

  const list = await srv.request('/api/apps');
  const inList = list.body.apps.find((one) => one.id === appId);
  assert.deepEqual(inList.appears, { days: [1, 3, 5], from: '09:00', to: '17:00' });

  const full = await srv.request(`/api/apps/${appId}`);
  assert.deepEqual(full.body.appears, { days: [1, 3, 5], from: '09:00', to: '17:00' });

  const patched = await srv.request(`/api/apps/${appId}`, {
    method: 'PATCH', body: { appears: { days: [6, 7] } },
  });
  assert.equal(patched.status, 200, patched.text);
  assert.deepEqual(patched.body.appears, { days: [6, 7] });
  assert.equal(patched.body.id, appId);
  assert.ok(patched.body.revision > created.data.revision);

  const night = await srv.request(`/api/apps/${appId}`, {
    method: 'PATCH', body: { appears: { days: [1], from: '22:00', to: '02:30' } },
  });
  assert.equal(night.status, 200, night.text);
  assert.deepEqual(night.body.appears, { days: [1], from: '22:00', to: '02:30' });

  const cleared = await srv.request(`/api/apps/${appId}`, { method: 'PATCH', body: { appears: null } });
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(cleared.body.appears, null);

  const updated = await srv.tool('app_update', { appId, appears: { days: [2], from: '08:00', to: '12:00' } });
  assert.equal(updated.isError, false, updated.text);
  assert.deepEqual((await srv.tool('app_get', { appId })).data.app.appears, { days: [2], from: '08:00', to: '12:00' });

  for (const bad of [
    { days: [] },
    { days: [0] },
    { days: [8] },
    { days: [1, 1] },
    { days: ['1'] },
    { days: [1], from: '09:00' },
    { days: [1], to: '17:00' },
    { days: [1], from: '9:00', to: '17:00' },
    { days: [1], from: '09:00', to: '24:00' },
    { days: [1], from: '09:00', to: '09:00' },
    { days: [1], extra: 1 },
    'workdays',
    5,
  ]) {
    const res = await srv.tool('app_update', { appId, appears: bad });
    assert.equal(res.isError, true, `appears must refuse ${JSON.stringify(bad)}`);
  }
  assert.equal((await srv.request(`/api/apps/${appId}`, { method: 'PATCH', body: {} })).status, 400);
  assert.equal((await srv.request(`/api/apps/${appId}`, { method: 'PATCH', body: { appears: { days: [] } } })).status, 400);
  assert.equal((await srv.request(`/api/apps/${appId}`, { method: 'PATCH', body: { appears: null, extra: 1 } })).status, 400);
  assert.equal((await srv.request(`/api/apps/${randomUUID()}`, { method: 'PATCH', body: { appears: null } })).status, 404);
  assert.equal((await srv.request('/api/apps/not-a-uuid', { method: 'PATCH', body: { appears: null } })).status, 404);
});

test('actions: stored, checked, returned by app answers only and replaced as a whole', async () => {
  const actions = [
    { id: 'check-prices', label: 'Check prices', prompt: 'Check prices for all items and write what changed.' },
    { id: 'clear_done', label: 'Clear done', prompt: 'Remove every item that is done.' },
  ];
  const created = await srv.tool('app_create', { name: nextName('Actions'), icon: '🔘', html: VALID_HTML, actions });
  assert.equal(created.isError, false, created.text);
  assert.ok(typeof created.data.nextSteps === 'string' && created.data.nextSteps.length > 20);
  assert.match(created.data.nextSteps, /app_place/);
  assert.match(created.data.nextSteps, /fresh data/i);
  const appId = created.data.app.id;

  const full = await srv.tool('app_get', { appId });
  assert.deepEqual(full.data.app.actions, actions);
  const phoneFull = await srv.request(`/api/apps/${appId}`);
  assert.deepEqual(phoneFull.body.actions, actions);
  const list = await srv.request('/api/apps');
  const entry = list.body.apps.find((one) => one.id === appId);
  assert.equal('actions' in entry, false, 'apps list has no actions');
  assert.equal(entry.refreshedAt, null);

  const replaced = await srv.tool('app_update', {
    appId,
    actions: [{ id: 'new-action', label: 'New', prompt: 'Do the new thing.' }],
  });
  assert.equal(replaced.isError, false, replaced.text);
  assert.deepEqual((await srv.tool('app_get', { appId })).data.app.actions, [{ id: 'new-action', label: 'New', prompt: 'Do the new thing.' }]);

  const cleared = await srv.tool('app_update', { appId, actions: [] });
  assert.equal(cleared.isError, false, cleared.text);
  assert.deepEqual((await srv.tool('app_get', { appId })).data.app.actions, []);

  const tooMany = Array.from({ length: 11 }, (_, i) => ({ id: `a${i}`, label: `L${i}`, prompt: `P${i}` }));
  for (const bad of [
    tooMany,
    [{ id: 'Bad', label: 'x', prompt: 'y' }],
    [{ id: '1bad', label: 'x', prompt: 'y' }],
    [{ id: 'a', label: 'x', prompt: 'y' }, { id: 'a', label: 'z', prompt: 'w' }],
    [{ id: 'a', label: '', prompt: 'y' }],
    [{ id: 'a', label: 'x'.repeat(41), prompt: 'y' }],
    [{ id: 'a', label: 'x', prompt: '' }],
    [{ id: 'a', label: 'x', prompt: 'y'.repeat(1001) }],
    [{ id: 'a', label: 'x', prompt: 'y', extra: 1 }],
    [{ id: 'a', label: 5, prompt: 'y' }],
    'nope',
  ]) {
    const res = await srv.tool('app_update', { appId, actions: bad });
    assert.equal(res.isError, true, `actions must refuse ${JSON.stringify(bad).slice(0, 60)}`);
  }
  assert.equal((await srv.tool('app_create', {
    name: nextName('Bad actions'), icon: '🔘', html: VALID_HTML, actions: tooMany,
  })).isError, true);
  assert.deepEqual((await srv.tool('app_get', { appId })).data.app.actions, []);
});

test('fresh data: refreshedAt, app_refreshed, items_list search and updatedSince', async () => {
  const app = await createApp(nextName('Fresh'));
  const phoneItemAdded = await srv.request(`/api/apps/${app.id}/items`, {
    method: 'POST', body: { collection: 'items', fields: { name: 'From phone' } },
  });
  assert.equal(phoneItemAdded.status, 201, phoneItemAdded.text);
  assert.equal((await srv.tool('app_get', { appId: app.id })).data.app.refreshedAt, null);

  const added = await srv.tool('items_add', {
    appId: app.id, collection: 'items', items: [{ name: 'Milk', note: 'fresh' }, { name: 'Eggs' }],
  });
  assert.equal(added.isError, false, added.text);
  const firstRefresh = (await srv.tool('app_get', { appId: app.id })).data.app.refreshedAt;
  assert.ok(typeof firstRefresh === 'string' && !Number.isNaN(Date.parse(firstRefresh)));
  const phoneApp = await srv.request(`/api/apps/${app.id}`);
  assert.equal(phoneApp.body.refreshedAt, firstRefresh);

  const phonePatch = await srv.request(`/api/apps/${app.id}/items/${added.data.items[0].id}`, {
    method: 'PATCH', body: { fields: { name: 'Milk 2' } },
  });
  assert.equal(phonePatch.status, 200);
  assert.equal((await srv.tool('app_get', { appId: app.id })).data.app.refreshedAt, firstRefresh, 'phone changes do not set refreshedAt');

  await new Promise((resolve) => setTimeout(resolve, 15));
  const updated = await srv.tool('items_update', {
    appId: app.id, changes: [{ itemId: added.data.items[0].id, fields: { name: 'Milk 2', done: false } }],
  });
  assert.equal(updated.isError, false, updated.text);
  const secondRefresh = (await srv.tool('app_get', { appId: app.id })).data.app.refreshedAt;
  assert.notEqual(secondRefresh, firstRefresh);

  await new Promise((resolve) => setTimeout(resolve, 15));
  const removed = await srv.tool('items_remove', { appId: app.id, itemIds: [added.data.items[1].id] });
  assert.equal(removed.isError, false, removed.text);
  const thirdRefresh = (await srv.tool('app_get', { appId: app.id })).data.app.refreshedAt;
  assert.notEqual(thirdRefresh, secondRefresh);

  await new Promise((resolve) => setTimeout(resolve, 15));
  const marked = await srv.tool('app_refreshed', { appId: app.id });
  assert.equal(marked.isError, false, marked.text);
  assert.equal(marked.data.ok, true);
  assert.ok(Date.parse(marked.data.refreshedAt) > Date.parse(thirdRefresh));

  const searchMilk = await srv.tool('items_list', { appId: app.id, search: 'MILK' });
  assert.equal(searchMilk.isError, false, searchMilk.text);
  assert.equal(searchMilk.data.total, 1);
  assert.equal(searchMilk.data.items[0].name, 'Milk 2');
  const searchNote = await srv.tool('items_list', { appId: app.id, search: 'FROM PHONE' });
  assert.equal(searchNote.data.total, 1);
  assert.equal(searchNote.data.items[0].name, 'From phone');
  const searchDone = await srv.tool('items_list', { appId: app.id, search: 'true' });
  assert.equal(searchDone.isError, false);
  for (const bad of [{ search: '' }, { search: 'x'.repeat(101) }, { search: 5 }, { updatedSince: 'nope' }, { updatedSince: 5 }]) {
    assert.equal((await srv.tool('items_list', { appId: app.id, ...bad })).isError, true, `must refuse ${JSON.stringify(bad)}`);
  }
  assert.equal((await srv.tool('app_refreshed', {})).isError, true);
  assert.equal((await srv.tool('app_refreshed', { appId: randomUUID() })).isError, true);
  assert.equal((await srv.tool('app_refreshed', { appId: app.id, extra: 1 })).isError, true);

  const since = new Date().toISOString();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const late = await srv.tool('items_add', { appId: app.id, collection: 'items', items: [{ name: 'Later item' }] });
  assert.equal(late.isError, false, late.text);
  const newer = await srv.tool('items_list', { appId: app.id, updatedSince: since });
  assert.equal(newer.isError, false, newer.text);
  assert.deepEqual(newer.data.items.map((one) => one.name), ['Later item']);
});

test('MCP JSON-RPC answers odd input without throwing', async () => {
  const oddInputs = [
    [{ jsonrpc: '2.0', id: 1, method: 'ping' }],
    [],
    null,
    'text',
    5,
    true,
    { jsonrpc: '2.0', id: 7 },
    { jsonrpc: '2.0' },
    { jsonrpc: '2.0', id: { a: 1 }, method: 'ping' },
    { jsonrpc: '2.0', id: [1], method: 'ping' },
    { jsonrpc: '2.0', id: false, method: 'ping' },
    { jsonrpc: '2.0', id: 8, method: 42 },
    { jsonrpc: '2.0', id: 9, method: 'tools/call', params: 'nope' },
    { jsonrpc: '2.0', id: 10, method: 'tools/call', params: [] },
    { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 5, arguments: {} } },
    { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'apps_list', arguments: [] } },
    { jsonrpc: '2.0', id: 13, method: 'initialize', params: 'nope' },
    { jsonrpc: '2.0', id: 14, method: 'initialize', params: [] },
  ];
  for (const message of oddInputs) {
    const res = await srv.mcp(message);
    assert.equal(res.status, 200, `odd input answered ${res.status}: ${JSON.stringify(message)}`);
    assert.equal(res.body.jsonrpc, '2.0');
    assert.ok(res.body.error || res.body.result, `odd input must answer a result or an error: ${JSON.stringify(message)}`);
  }
  const batch = await srv.mcp([{ jsonrpc: '2.0', id: 1, method: 'ping' }]);
  assert.equal(batch.body.error.code, -32600);
  assert.equal(batch.body.id, null);
  const badId = await srv.mcp({ jsonrpc: '2.0', id: { a: 1 }, method: 'ping' });
  assert.equal(badId.body.error.code, -32600);
  assert.equal(badId.body.id, null);
  const missingMethod = await srv.mcp({ jsonrpc: '2.0', id: 7 });
  assert.equal(missingMethod.body.error.code, -32600);
  assert.equal(missingMethod.body.id, 7);
  const badParams = await srv.mcp({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: 'nope' });
  assert.equal(badParams.body.error.code, -32602);
  const initBadParams = await srv.mcp({ jsonrpc: '2.0', id: 14, method: 'initialize', params: [] });
  assert.equal(initBadParams.body.result.protocolVersion, '2025-06-18');
  const notification = await srv.mcp({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notification.status, 202);
  assert.equal(notification.text, '');
});

test('quotes, <, U+2028 and emoji come back exactly the same through phone API and MCP', async () => {
  const nameText = `App "quoted" <tag> \u2028 😀 ${seq + 1}`;
  const descText = `Desc "q" <x> \u2028 🚀 ${seq + 2}`;
  const itemText = `He said "hi" <ok> \u2028 😀 ${seq + 3}`;
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{background:var(--bg);color:var(--ink);font-family:var(--font)}</style></head><body><p dir="auto">${itemText.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p><script>window.myApp.items("items");</script></body></html>`;
  const created = await srv.tool('app_create', { name: nameText, icon: '🧪', description: descText, html });
  assert.equal(created.isError, false, created.text);
  const appId = created.data.app.id;
  assert.equal(created.data.app.name, nameText);

  const viaMcp = await srv.tool('app_get', { appId });
  assert.equal(viaMcp.data.app.name, nameText);
  assert.equal(viaMcp.data.app.description, descText);
  assert.equal(viaMcp.data.app.html, html);
  const viaPhone = await srv.request(`/api/apps/${appId}`);
  assert.equal(viaPhone.body.name, nameText);
  assert.equal(viaPhone.body.description, descText);
  assert.equal(viaPhone.body.html, FIT_STYLE + html);
  const list = await srv.request('/api/apps');
  assert.equal(list.body.apps.find((one) => one.id === appId).name, nameText);

  const addedByPhone = await srv.request(`/api/apps/${appId}/items`, {
    method: 'POST', body: { collection: 'items', fields: { name: itemText } },
  });
  assert.equal(addedByPhone.status, 201, addedByPhone.text);
  assert.equal(addedByPhone.body.item.name, itemText);
  const phoneItems = await srv.request(`/api/apps/${appId}/items`);
  assert.equal(phoneItems.body.items[0].name, itemText);

  const listedByMcp = await srv.tool('items_list', { appId, search: 'SAID' });
  assert.equal(listedByMcp.isError, false, listedByMcp.text);
  assert.equal(listedByMcp.data.items[0].name, itemText);

  const mcpText = `MCP "q" <x> \u2028 🚀 ${seq + 4}`;
  const addedByMcp = await srv.tool('items_add', { appId, collection: 'items', items: [{ name: mcpText }] });
  assert.equal(addedByMcp.isError, false, addedByMcp.text);
  assert.equal(addedByMcp.data.items[0].name, mcpText);
  const allPhone = await srv.request(`/api/apps/${appId}/items`);
  assert.equal(allPhone.body.items[1].name, mcpText);
  const allMcp = await srv.tool('items_list', { appId });
  assert.equal(allMcp.data.items[1].name, mcpText);
});

test('a version 1 data file moves to version 3 without losing data', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-v1-'));
  const file = path.join(dir, 'my-apps.db');
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE apps (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
      icon TEXT NOT NULL, description TEXT NOT NULL, html TEXT NOT NULL,
      previous_html TEXT, version INTEGER NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE items (
      id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
      collection TEXT NOT NULL, fields TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX items_app_created ON items(app_id, created_at);
    CREATE TABLE reminders (
      id TEXT PRIMARY KEY, app_id TEXT REFERENCES apps(id) ON DELETE CASCADE,
      text TEXT NOT NULL, date TEXT NOT NULL, time TEXT NOT NULL,
      repeat TEXT NOT NULL, days TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE state (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL);
    INSERT INTO state (id, revision) VALUES (1, 7);
    PRAGMA user_version = 1;
  `);
  const appId = randomUUID();
  const itemId = randomUUID();
  const reminderId = randomUUID();
  const at = '2026-12-01T10:00:00.000Z';
  db.prepare('INSERT INTO apps VALUES (?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)')
    .run(appId, 'Old App', 'old app', '📦', 'from version 1', VALID_HTML, at, at);
  db.prepare('INSERT INTO items VALUES (?, ?, ?, ?, ?, ?)')
    .run(itemId, appId, 'items', JSON.stringify({ name: 'Old item', done: false }), at, at);
  db.prepare('INSERT INTO reminders VALUES (?, ?, ?, ?, ?, ?, NULL, ?)')
    .run(reminderId, appId, 'Old reminder', '2026-12-31', '09:00', 'daily', at);
  db.close();

  const migrated = await startServer({ dir });
  try {
    const apps = await migrated.request('/api/apps');
    assert.equal(apps.status, 200);
    assert.equal(apps.body.revision, 7);
    assert.equal(apps.body.apps.length, 1);
    assert.equal(apps.body.apps[0].id, appId);
    assert.equal(apps.body.apps[0].name, 'Old App');
    assert.equal(apps.body.apps[0].appears, null);
    assert.equal(apps.body.apps[0].refreshedAt, null);
    const app = await migrated.request(`/api/apps/${appId}`);
    assert.equal(app.body.html, FIT_STYLE + VALID_HTML);
    assert.deepEqual(app.body.actions, []);
    const items = await migrated.request(`/api/apps/${appId}/items`);
    assert.equal(items.body.items.length, 1);
    assert.equal(items.body.items[0].name, 'Old item');
    const reminders = await migrated.request('/api/reminders');
    assert.equal(reminders.body.reminders[0].id, reminderId);
    const layout = await migrated.request('/api/layout');
    assert.equal(layout.body.revision, 1);
    assert.deepEqual(layout.body.tabs, ['feed', 'goals', 'library', 'ideas']);
    assert.deepEqual(layout.body.hidden, []);

    const patched = await migrated.request(`/api/apps/${appId}`, { method: 'PATCH', body: { appears: { days: [1] } } });
    assert.equal(patched.status, 200, patched.text);
    assert.deepEqual(patched.body.appears, { days: [1] });
    const newItem = await migrated.request(`/api/apps/${appId}/items`, {
      method: 'POST', body: { collection: 'items', fields: { name: 'New item' } },
    });
    assert.equal(newItem.status, 201, newItem.text);
  } finally {
    await migrated.stop();
  }
  const check = new DatabaseSync(file);
  const version = check.prepare('PRAGMA user_version').get().user_version;
  const pictures = check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pictures'").get();
  const changes = check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'reminder_changes'").get();
  check.close();
  assert.equal(version, 4);
  assert.ok(pictures, 'the pictures table exists after the move');
  assert.ok(changes, 'the reminder_changes table exists after the move');
  rmSync(dir, { recursive: true, force: true });
});

test('a body that is too large gets 413 at once and the connection closes without reading the rest', async () => {
  const app = await createApp(nextName('Too large early'));
  const socket = net.createConnection({ host: '127.0.0.1', port: srv.port });
  let response = '';
  socket.on('data', (chunk) => { response += chunk.toString('utf8'); });
  socket.on('error', () => {});
  const closed = new Promise((resolve) => socket.on('close', resolve));
  await new Promise((resolve) => socket.on('connect', resolve));
  socket.write(
    `POST /api/apps/${app.id}/items HTTP/1.1\r\n`
    + 'Host: 127.0.0.1\r\n'
    + `Authorization: Bearer ${PHONE_KEY}\r\n`
    + 'Content-Type: application/json\r\n'
    + 'Content-Length: 6000000\r\n'
    + '\r\n'
  );
  const chunk = Buffer.alloc(2 * 1024 * 1024 + 10, 0x61);
  socket.write(chunk);
  const timer = setTimeout(() => { socket.destroy(); }, 3000);
  await closed;
  clearTimeout(timer);
  assert.match(response, /^HTTP\/1\.1 413/);
  assert.match(response, /connection: close/i);
  assert.match(response, /at most 2 MB/);
});

test('the guide and example page cover the new page contract', async () => {
  const init = await srv.mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  const instructions = init.body.result.instructions;
  for (const needle of [
    'myApp.run', 'myApp.info', 'myApp.picture', 'myApp.addPicture', 'myApp.open',
    'refreshedAt', 'appears', 'actions', 'schedule', 'app_place', 'app_refreshed', 'picture_add',
    'Updated ...', 'picture:<uuid>', 'https, tel, mailto or geo',
  ]) {
    assert.ok(instructions.includes(needle), `instructions must include ${needle}`);
  }
  const tools = await srv.mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const byName = Object.fromEntries(tools.body.result.tools.map((one) => [one.name, one]));
  assert.ok(byName.app_create.inputSchema.properties.appears);
  assert.ok(byName.app_create.inputSchema.properties.actions);
  assert.ok(byName.app_update.inputSchema.properties.appears);
  assert.ok(byName.app_update.inputSchema.properties.actions);
  assert.ok(byName.items_list.inputSchema.properties.search);
  assert.ok(byName.items_list.inputSchema.properties.updatedSince);

  const html = readFileSync(path.join(ROOT, 'example', 'shopping-list.html'), 'utf8');
  for (const needle of ['Check prices', 'api.run', 'api.picture', 'api.info', 'Updated ', 'picture:', 'Working']) {
    assert.ok(html.includes(needle), `example must include ${needle}`);
  }
  const created = await srv.tool('app_create', { name: nextName('Example new'), icon: '🛒', html });
  assert.equal(created.isError, false, created.text);
});

test('HOST is used by listen and defaults to 127.0.0.1', async () => {
  const port = await freePort();
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-host-'));
  const custom = await startServer({
    port, dir, env: { HOST: '127.0.0.1' },
  });
  try {
    const health = await custom.request('/health', { key: null });
    assert.equal(health.status, 200);
  } finally {
    await custom.cleanup();
  }
  rmSync(dir, { recursive: true, force: true });
  const envCheck = baseEnv({
    PORT: String(port), DATA_FILE: path.join(os.tmpdir(), 'host-default.db'), PHONE_KEY_SHA256, MCP_KEY,
  });
  assert.equal(envCheck.HOST, undefined);
  const settings = readSettings(envCheck);
  assert.equal(settings.host, '127.0.0.1', 'the listen host default is read as 127.0.0.1');
  assert.equal(readSettings({ ...envCheck, HOST: '0.0.0.0' }).host, '0.0.0.0', 'HOST is used');
});
