import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, MCP_KEY, startServer, VALID_HTML } from './helpers.mjs';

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

async function createApp(name, html = VALID_HTML, icon = '🧪') {
  const res = await srv.tool('app_create', { name, icon, description: 'test app', html });
  assert.equal(res.isError, false, res.text);
  return res.data.app;
}

const TOOL_NAMES = [
  'apps_list', 'app_get', 'app_create', 'app_update', 'app_undo', 'app_delete',
  'layout_get', 'app_place', 'app_refreshed', 'picture_add',
  'items_list', 'items_add', 'items_update', 'items_remove',
  'reminder_set', 'reminder_update', 'reminder_done', 'reminder_snooze', 'reminders_list', 'reminder_cancel',
  'media_attached', 'picture_make', 'video_make', 'media_status', 'media_get', 'media_models',
  'studio_join', 'studio_caption', 'studio_text_on_picture', 'studio_cutout', 'studio_enlarge', 'studio_check_video',
  'toolbox_find', 'toolbox_add', 'toolbox_call', 'toolbox_read_skill', 'toolbox_list', 'toolbox_remove',
  'handoff_request', 'handoff_trace', 'handoff_rules_list',
  'obsidian_search', 'obsidian_read', 'obsidian_write',
  'trigger_list', 'trigger_create', 'trigger_delete', 'trigger_history',
  'computer_audit_list', 'teach_skill_compile', 'teach_skill_list',
  'space_profile_list', 'space_share_grant', 'space_share_revoke', 'space_shared_with_me',
  'peer_agent_send', 'peer_agent_inbox',
  'shared_space_create', 'shared_space_list', 'shared_space_invite', 'shared_space_post',
  'lc_workflow_create', 'lc_workflow_list', 'lc_workflow_run', 'lc_workflow_resume', 'lc_workflow_rewind',
  'lc_memory_put', 'lc_memory_recall', 'lc_memory_list', 'lc_memory_delete',
  'lc_rag_index', 'lc_rag_retrieve', 'lc_rag_list', 'lc_rag_delete',
  'lc_middleware_list', 'lc_middleware_set', 'lc_middleware_check',
  'lc_trace_list', 'lc_trace_get', 'lc_trace_eval',
];

test('MCP handshake: initialize, notifications, ping and instructions', async () => {
  for (const version of ['2025-06-18', '2025-03-26', '2024-11-05']) {
    const res = await srv.mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    assert.equal(res.status, 200);
    assert.equal(res.body.jsonrpc, '2.0');
    assert.equal(res.body.id, 1);
    assert.equal(res.body.result.protocolVersion, version);
    assert.ok(res.body.result.capabilities.tools);
    assert.equal(res.body.result.serverInfo.name, 'my-apps');
  }
  const unknown = await srv.mcp({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
  assert.equal(unknown.body.result.protocolVersion, '2025-06-18');
  const noParams = await srv.mcp({ jsonrpc: '2.0', id: 3, method: 'initialize' });
  assert.equal(noParams.body.result.protocolVersion, '2025-06-18');

  const instructions = unknown.body.result.instructions;
  assert.equal(typeof instructions, 'string');
  assert.ok(instructions.toLowerCase().includes('read the data with items_list before you answer about it'));
  assert.ok(instructions.includes('window.myApp'));
  assert.ok(instructions.includes('window.myApp = {'));
  assert.ok(instructions.includes('data-theme'));
  assert.ok(instructions.includes('textContent'));
  assert.ok(instructions.includes('dir="auto"'));
  assert.ok(instructions.includes('48 px'));
  assert.ok(instructions.includes('360 px'));
  assert.ok(instructions.includes('onChange'));
  assert.ok(instructions.includes('myApp.onChange(refresh)'));
  assert.ok(instructions.includes('never innerHTML'));
  assert.ok(instructions.includes('reminder_set'));
  for (const variable of ['--bg', '--surface', '--ink', '--muted', '--line', '--accent', '--on-accent', '--danger', '--radius', '--font']) {
    assert.ok(instructions.includes(variable), `instructions must name ${variable}`);
  }

  const notification = await srv.mcp({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(notification.status, 202);
  assert.equal(notification.text, '');
  const otherNotification = await srv.mcp({ jsonrpc: '2.0', method: 'notifications/cancelled', params: {} });
  assert.equal(otherNotification.status, 202);
  assert.equal(otherNotification.text, '');

  const ping = await srv.mcp({ jsonrpc: '2.0', id: 4, method: 'ping' });
  assert.equal(ping.status, 200);
  assert.deepEqual(ping.body, { jsonrpc: '2.0', id: 4, result: {} });

  const missing = await srv.mcp({ jsonrpc: '2.0', id: 5, method: 'resources/list' });
  assert.equal(missing.body.error.code, -32601);
  const invalid = await srv.mcp({ jsonrpc: '2.0', id: 6 });
  assert.equal(invalid.body.error.code, -32600);
  const parseError = await srv.request('/mcp', { method: 'POST', key: MCP_KEY, raw: '{broken', headers: { 'content-type': 'application/json' } });
  assert.equal(parseError.status, 400);
  assert.equal(parseError.body.error.code, -32700);
});

test('tools/list has every tool with descriptions, closed schemas and hints', async () => {
  const res = await srv.mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(res.status, 200);
  const tools = res.body.result.tools;
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [...TOOL_NAMES].sort());
  assert.equal(tools.length, 80);
  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 20, `${tool.name} needs a description`);
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} must refuse unknown fields`);
    assert.equal(tool.annotations.openWorldHint, false, `${tool.name} must be closed world`);
    for (const [name, property] of Object.entries(tool.inputSchema.properties)) {
      assert.equal(typeof property.description, 'string', `${tool.name}.${name} needs a description`);
      assert.ok(property.description.length > 0);
    }
  }
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  for (const name of ['apps_list', 'app_get', 'items_list', 'reminders_list', 'layout_get']) {
    assert.equal(byName[name].annotations.readOnlyHint, true, `${name} is read only`);
  }
  for (const name of ['app_delete', 'items_remove']) {
    assert.equal(byName[name].annotations.destructiveHint, true, `${name} is destructive`);
  }
  for (const name of ['app_create', 'app_update']) {
    assert.ok(byName[name].description.includes('window.myApp'));
    assert.ok(byName[name].description.includes('Page contract'));
    assert.ok(byName[name].description.includes('data-theme'));
    assert.ok(byName[name].description.includes('textContent'));
    assert.ok(byName[name].description.includes('never innerHTML'));
  }
  const unknownTool = await srv.mcp({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'nope', arguments: {} } });
  assert.equal(unknownTool.body.error.code, -32602);
  const badArgs = await srv.tool('apps_list', []);
  assert.equal(badArgs.isError, true);
});

test('apps_list, app_get and app_create: good and bad input', async () => {
  const app = await createApp(nextName('Create'), VALID_HTML, '🛒');
  assert.equal(app.version, 1);
  assert.equal(app.itemCount, 0);
  assert.equal(app.description, 'test app');

  const list = await srv.tool('apps_list', {});
  assert.equal(list.isError, false);
  assert.ok(list.data.revision > 0);
  assert.ok(list.data.apps.some((item) => item.id === app.id));
  assert.equal(list.data.apps.find((item) => item.id === app.id).html, undefined);

  const got = await srv.tool('app_get', { appId: app.id });
  assert.equal(got.isError, false);
  assert.equal(got.data.app.html, VALID_HTML);
  assert.equal(got.text, JSON.stringify(JSON.parse(got.text)), 'results are compact JSON text');

  assert.equal((await srv.tool('apps_list', { x: 1 })).isError, true);
  assert.equal((await srv.tool('app_get', {})).isError, true);
  assert.equal((await srv.tool('app_get', { appId: randomUUID() })).isError, true);
  assert.equal((await srv.tool('app_get', { appId: app.id, extra: 1 })).isError, true);

  assert.equal((await srv.tool('app_create', { icon: '🛒', html: VALID_HTML })).isError, true);
  assert.equal((await srv.tool('app_create', { name: nextName('No icon'), html: VALID_HTML })).isError, true);
  assert.equal((await srv.tool('app_create', { name: nextName('Bad icon'), icon: 'ab', html: VALID_HTML })).isError, true);
  assert.equal((await srv.tool('app_create', { name: nextName('Emoji'), icon: '🛒🎉', html: VALID_HTML })).isError, true);
  assert.equal((await srv.tool('app_create', { name: 'x'.repeat(41), icon: '🛒', html: VALID_HTML })).isError, true);
  assert.equal((await srv.tool('app_create', { name: nextName('No html'), icon: '🛒' })).isError, true);
  assert.equal((await srv.tool('app_create', { name: nextName('Empty html'), icon: '🛒', html: '' })).isError, true);
  assert.equal((await srv.tool('app_create', { name: nextName('Big desc'), icon: '🛒', description: 'x'.repeat(201), html: VALID_HTML })).isError, true);
  assert.equal((await srv.tool('app_create', { name: app.name.toUpperCase(), icon: '🛒', html: VALID_HTML })).isError, true);
  assert.equal((await srv.tool('app_create', { name: nextName('Unknown'), icon: '🛒', html: VALID_HTML, extra: true })).isError, true);

  const badPages = [
    ['<img src="https://example.com/a.png">', /external src/],
    ['<script src="app.js"></script>', /external src/],
    ['<link rel="stylesheet" href="style.css">', /stylesheet/],
    ['<style>@import url(x.css);</style>', /@import/],
    ['<script>fetch("/api/x")</script>', /fetch\(\)/],
    ['<script>var x = new XMLHttpRequest();</script>', /XMLHttpRequest/],
    ['<script>localStorage.setItem("a","b");</script>', /localStorage/],
    ['<script>sessionStorage.setItem("a","b");</script>', /sessionStorage/],
    ['<script>indexedDB.open("a");</script>', /indexedDB/],
    ['<iframe></iframe>', /<iframe/],
    ['<form action="/send"><button>Go</button></form>', /<form action/],
  ];
  for (const [fragment, expected] of badPages) {
    const res = await srv.tool('app_create', { name: nextName('Bad page'), icon: '🛒', html: `<!doctype html><html><body>${fragment}</body></html>` });
    assert.equal(res.isError, true, `must refuse ${fragment}`);
    assert.match(res.text, expected);
    assert.match(res.text, /instead|use |put |add |show |save |write /i);
  }
  const combined = await srv.tool('app_create', { name: nextName('Many problems'), icon: '🛒', html: '<html><body><iframe></iframe><form action="x"></form><script>fetch("y")</script></body></html>' });
  assert.equal(combined.isError, true);
  assert.ok(combined.text.split('\n').length >= 4, 'each problem is listed');
});

test('app_update, app_undo and app_delete: good and bad input', async () => {
  const pageOne = VALID_HTML;
  const pageTwo = VALID_HTML.replace('Add', 'Add item');
  const app = await createApp(nextName('Update'), pageOne);

  const undoNothing = await srv.tool('app_undo', { appId: app.id });
  assert.equal(undoNothing.isError, true);

  const nameOnly = await srv.tool('app_update', { appId: app.id, name: nextName('Renamed') });
  assert.equal(nameOnly.isError, false, nameOnly.text);
  assert.equal(nameOnly.data.app.version, 1);

  const newHtml = await srv.tool('app_update', { appId: app.id, html: pageTwo });
  assert.equal(newHtml.isError, false, newHtml.text);
  assert.equal(newHtml.data.app.version, 2);
  assert.equal((await srv.tool('app_get', { appId: app.id })).data.app.html, pageTwo);

  const undone = await srv.tool('app_undo', { appId: app.id });
  assert.equal(undone.isError, false, undone.text);
  assert.equal(undone.data.app.version, 3);
  assert.equal((await srv.tool('app_get', { appId: app.id })).data.app.html, pageOne);
  const redone = await srv.tool('app_undo', { appId: app.id });
  assert.equal(redone.isError, false, redone.text);
  assert.equal(redone.data.app.version, 4);
  assert.equal((await srv.tool('app_get', { appId: app.id })).data.app.html, pageTwo);

  assert.equal((await srv.tool('app_update', { appId: app.id })).isError, true);
  assert.equal((await srv.tool('app_update', { appId: app.id, html: '<p>fetch("x")</p>' })).isError, true);
  assert.equal((await srv.tool('app_update', { appId: app.id, name: 5 })).isError, true);
  assert.equal((await srv.tool('app_update', { appId: app.id, html: 5 })).isError, true);
  assert.equal((await srv.tool('app_update', { appId: app.id, extra: 1 })).isError, true);
  assert.equal((await srv.tool('app_update', { appId: randomUUID(), name: nextName('Ghost') })).isError, true);
  assert.equal((await srv.tool('app_undo', { appId: randomUUID() })).isError, true);
  assert.equal((await srv.tool('app_undo', {})).isError, true);
  assert.equal((await srv.tool('app_delete', {})).isError, true);
  assert.equal((await srv.tool('app_delete', { appId: randomUUID() })).isError, true);

  const other = await createApp(nextName('Taken'));
  const renameClash = await srv.tool('app_update', { appId: app.id, name: other.name.toUpperCase() });
  assert.equal(renameClash.isError, true);
  assert.match(renameClash.text, /already exists/);

  const deleted = await srv.tool('app_delete', { appId: app.id });
  assert.equal(deleted.isError, false, deleted.text);
  assert.equal(deleted.data.ok, true);
  assert.ok(deleted.data.revision > redone.data.revision);
  assert.equal((await srv.tool('app_get', { appId: app.id })).isError, true);
});

test('items tools: list, add, update, remove with good and bad input', async () => {
  const app = await createApp(nextName('Items tools'));
  const other = await createApp(nextName('Other tools'));

  const added = await srv.tool('items_add', {
    appId: app.id,
    collection: 'items',
    items: [{ name: 'Milk', done: false, note: 'full' }, { name: 'Bread', done: false }, { name: 'Eggs', done: true }],
  });
  assert.equal(added.isError, false, added.text);
  assert.equal(added.data.items.length, 3);
  const [milk, bread, eggs] = added.data.items;
  await srv.tool('items_add', { appId: app.id, collection: 'notes', items: [{ body: 'call mom' }] });

  const all = await srv.tool('items_list', { appId: app.id });
  assert.equal(all.isError, false);
  assert.equal(all.data.total, 4);
  assert.deepEqual(all.data.items.map((item) => item.name || item.body), ['Milk', 'Bread', 'Eggs', 'call mom']);
  const onlyItems = await srv.tool('items_list', { appId: app.id, collection: 'items' });
  assert.equal(onlyItems.data.total, 3);
  const page = await srv.tool('items_list', { appId: app.id, collection: 'items', limit: 2, offset: 1 });
  assert.equal(page.data.total, 3);
  assert.deepEqual(page.data.items.map((item) => item.name), ['Bread', 'Eggs']);
  assert.equal(page.text, JSON.stringify(JSON.parse(page.text)));

  for (const bad of [
    { appId: app.id, limit: 0 },
    { appId: app.id, limit: 501 },
    { appId: app.id, limit: 1.5 },
    { appId: app.id, limit: '10' },
    { appId: app.id, offset: -1 },
    { appId: app.id, collection: 'Bad Name' },
    { appId: app.id, extra: 1 },
    { appId: randomUUID() },
    {},
  ]) {
    assert.equal((await srv.tool('items_list', bad)).isError, true, `items_list must refuse ${JSON.stringify(bad)}`);
  }

  const tooMany = Array.from({ length: 101 }, (_, index) => ({ n: index }));
  assert.equal((await srv.tool('items_add', { appId: app.id, collection: 'items', items: [] })).isError, true);
  assert.equal((await srv.tool('items_add', { appId: app.id, collection: 'items', items: tooMany })).isError, true);
  assert.equal((await srv.tool('items_add', { appId: app.id, collection: 'items', items: ['no'] })).isError, true);
  assert.equal((await srv.tool('items_add', { appId: app.id, collection: 'items', items: [{ ok: 1 }, { id: 'bad' }] })).isError, true);
  assert.equal((await srv.tool('items_add', { appId: app.id, collection: 'items', items: [{ blob: 'x'.repeat(17 * 1024) }] })).isError, true);
  assert.equal((await srv.tool('items_add', { appId: app.id, collection: 'Bad', items: [{ n: 1 }] })).isError, true);
  assert.equal((await srv.tool('items_add', { appId: app.id, collection: 'items', items: [{ n: 1 }], extra: 1 })).isError, true);
  assert.equal((await srv.tool('items_add', { appId: randomUUID(), collection: 'items', items: [{ n: 1 }] })).isError, true);
  const afterBadAdd = await srv.tool('items_list', { appId: app.id });
  assert.equal(afterBadAdd.data.total, 4, 'a bad batch adds nothing');

  const updated = await srv.tool('items_update', {
    appId: app.id,
    changes: [
      { itemId: milk.id, fields: { done: true, note: null, qty: 2 } },
      { itemId: bread.id, fields: { shop: 'bakery' } },
    ],
  });
  assert.equal(updated.isError, false, updated.text);
  assert.equal(updated.data.items[0].done, true);
  assert.equal(updated.data.items[0].qty, 2);
  assert.equal('note' in updated.data.items[0], false);
  assert.equal(updated.data.items[0].name, 'Milk');
  assert.equal(updated.data.items[1].shop, 'bakery');

  const snapshot = await srv.tool('items_list', { appId: app.id, collection: 'items' });
  const batchFail = await srv.tool('items_update', {
    appId: app.id,
    changes: [
      { itemId: milk.id, fields: { name: 'Changed' } },
      { itemId: randomUUID(), fields: { name: 'Missing' } },
    ],
  });
  assert.equal(batchFail.isError, true);
  const afterBatchFail = await srv.tool('items_list', { appId: app.id, collection: 'items' });
  assert.equal(afterBatchFail.data.items[0].name, 'Milk', 'all or none: the first change is rolled back');
  assert.equal(afterBatchFail.data.revision, snapshot.data.revision);

  for (const bad of [
    { appId: app.id, changes: [] },
    { appId: app.id, changes: Array.from({ length: 101 }, () => ({ itemId: milk.id, fields: { a: 1 } })) },
    { appId: app.id, changes: [{ itemId: milk.id, fields: {} }] },
    { appId: app.id, changes: [{ itemId: milk.id }] },
    { appId: app.id, changes: [{ itemId: milk.id, fields: { collection: 'x' } }] },
    { appId: app.id, changes: [{ itemId: milk.id, fields: { blob: 'x'.repeat(17 * 1024) } }] },
    { appId: app.id, changes: [{ itemId: milk.id, fields: { a: 1 }, extra: 1 }] },
    { appId: app.id, changes: [{ itemId: 5, fields: { a: 1 } }] },
    { appId: app.id, changes: 'no' },
    { appId: other.id, changes: [{ itemId: milk.id, fields: { name: 'Steal' } }] },
    { appId: app.id, changes: [{ itemId: milk.id, fields: { a: 1 } }], extra: 1 },
    { appId: randomUUID(), changes: [{ itemId: milk.id, fields: { a: 1 } }] },
  ]) {
    assert.equal((await srv.tool('items_update', bad)).isError, true, `items_update must refuse ${JSON.stringify(bad).slice(0, 80)}`);
  }
  assert.equal((await srv.tool('items_list', { appId: app.id, collection: 'items' })).data.items[0].name, 'Milk');

  const removeBatchFail = await srv.tool('items_remove', { appId: app.id, itemIds: [eggs.id, randomUUID()] });
  assert.equal(removeBatchFail.isError, true);
  const removeCrossApp = await srv.tool('items_remove', { appId: other.id, itemIds: [eggs.id] });
  assert.equal(removeCrossApp.isError, true);
  assert.equal((await srv.tool('items_list', { appId: app.id, collection: 'items' })).data.total, 3, 'a failed remove deletes nothing');

  const removed = await srv.tool('items_remove', { appId: app.id, itemIds: [eggs.id, bread.id] });
  assert.equal(removed.isError, false, removed.text);
  assert.equal(removed.data.ok, true);
  assert.equal(removed.data.removed, 2);
  const left = await srv.tool('items_list', { appId: app.id, collection: 'items' });
  assert.deepEqual(left.data.items.map((item) => item.name), ['Milk']);

  for (const bad of [
    { appId: app.id, itemIds: [] },
    { appId: app.id, itemIds: Array.from({ length: 101 }, () => milk.id) },
    { appId: app.id, itemIds: [5] },
    { appId: app.id, itemIds: 'no' },
    { appId: app.id, itemIds: [milk.id], extra: 1 },
    { appId: randomUUID(), itemIds: [milk.id] },
  ]) {
    assert.equal((await srv.tool('items_remove', bad)).isError, true, `items_remove must refuse ${JSON.stringify(bad).slice(0, 80)}`);
  }
});

test('reminder tools: set, list and cancel with good and bad input', async () => {
  const app = await createApp(nextName('Reminder tools'));

  const set = await srv.tool('reminder_set', {
    text: '  Call the plumber  ', date: '2026-12-30', time: '18:00', repeat: 'weekly', days: [7, 1], appId: app.id,
  });
  assert.equal(set.isError, false, set.text);
  assert.equal(set.data.reminder.text, 'Call the plumber');
  assert.deepEqual(set.data.reminder.days, [1, 7]);
  assert.equal(set.data.reminder.appIcon, '🧪');
  assert.equal(set.text, JSON.stringify(JSON.parse(set.text)));
  const reminderId = set.data.reminder.id;

  const list = await srv.tool('reminders_list', {});
  assert.equal(list.isError, false);
  const found = list.data.reminders.find((reminder) => reminder.id === reminderId);
  assert.ok(found);
  assert.equal(found.appName, app.name);
  assert.equal(found.date, '2026-12-30');
  assert.equal(found.time, '18:00');
  assert.equal((await srv.tool('reminders_list', { extra: 1 })).isError, true);

  for (const bad of [
    { date: '2026-12-30', time: '10:00' },
    { text: 5, date: '2026-12-30', time: '10:00' },
    { text: '', date: '2026-12-30', time: '10:00' },
    { text: 'x', date: '2026-02-29', time: '10:00' },
    { text: 'x', date: '2026-12-30', time: '10:00', repeat: 'hourly' },
    { text: 'x', date: '2026-12-30', time: '10:00', repeat: 'weekly', days: [1, 1] },
    { text: 'x', date: '2026-12-30', time: '10:00', days: [1] },
    { text: 'x', date: '2026-12-30', time: '10:00', appId: 5 },
    { text: 'x', date: '2026-12-30', time: '10:00', appId: randomUUID() },
    { text: 'x', date: '2026-12-30', time: '10:00', extra: 1 },
  ]) {
    assert.equal((await srv.tool('reminder_set', bad)).isError, true, `reminder_set must refuse ${JSON.stringify(bad)}`);
  }

  const cancelled = await srv.tool('reminder_cancel', { reminderId });
  assert.equal(cancelled.isError, false, cancelled.text);
  assert.equal(cancelled.data.ok, true);
  assert.ok(cancelled.data.revision > set.data.revision);
  assert.equal((await srv.tool('reminder_cancel', { reminderId })).isError, true);
  for (const bad of [{}, { reminderId: 5 }, { reminderId: '' }, { reminderId, extra: 1 }]) {
    assert.equal((await srv.tool('reminder_cancel', bad)).isError, true);
  }
  const after = await srv.tool('reminders_list', {});
  assert.equal(after.data.reminders.some((reminder) => reminder.id === reminderId), false);
});

test('example page is complete and accepted by app_create', async () => {
  const html = readFileSync(path.join(ROOT, 'example', 'shopping-list.html'), 'utf8');
  for (const needle of [
    '<!doctype html>', 'viewport', 'width=device-width',
    'var(--bg)', 'var(--surface)', 'var(--ink)', 'var(--muted)', 'var(--line)', 'var(--accent)', 'var(--on-accent)', 'var(--danger)', 'var(--radius)', 'var(--font)',
    'prefers-color-scheme: dark', 'data-theme', 'dir="auto"', 'textContent', 'window.myApp',
    'api.items', 'api.add', 'api.update', 'api.remove', 'api.onChange',
    'min-height: 48px', 'prefers-reduced-motion',
  ]) {
    assert.ok(html.includes(needle), `example must include ${needle}`);
  }
  assert.ok(!html.includes('innerHTML'), 'example must never use innerHTML');
  for (const forbidden of ['fetch(', 'XMLHttpRequest', 'localStorage', 'sessionStorage', 'indexedDB', '<iframe', '<form', '@import', '<link']) {
    assert.ok(!html.includes(forbidden), `example must not include ${forbidden}`);
  }
  const created = await srv.tool('app_create', { name: nextName('Example page'), icon: '🛒', description: 'shopping list', html });
  assert.equal(created.isError, false, created.text);
  const got = await srv.tool('app_get', { appId: created.data.app.id });
  assert.equal(got.data.app.html, html);
  const added = await srv.tool('items_add', { appId: created.data.app.id, collection: 'items', items: [{ name: 'Milk', done: false }] });
  assert.equal(added.isError, false, added.text);
});

test('app limit and duplicate names', async () => {
  const limited = await startServer();
  try {
    const first = await limited.tool('app_create', { name: 'App 0', icon: '📦', html: VALID_HTML });
    assert.equal(first.isError, false, first.text);
    const duplicate = await limited.tool('app_create', { name: 'app 0', icon: '📦', html: VALID_HTML });
    assert.equal(duplicate.isError, true);
    assert.match(duplicate.text, /already exists/);
    for (let i = 1; i < 100; i++) {
      const res = await limited.tool('app_create', { name: `App ${i}`, icon: '📦', html: VALID_HTML });
      assert.equal(res.isError, false, `app ${i}: ${res.text}`);
    }
    const over = await limited.tool('app_create', { name: 'App 100', icon: '📦', html: VALID_HTML });
    assert.equal(over.isError, true);
    assert.match(over.text, /100 apps/);
    const list = await limited.tool('apps_list', {});
    assert.equal(list.data.apps.length, 100);
    const rename = await limited.tool('app_update', { appId: list.data.apps[0].id, name: list.data.apps[1].name.toUpperCase() });
    assert.equal(rename.isError, true);
    const deleted = await limited.tool('app_delete', { appId: list.data.apps[0].id });
    assert.equal(deleted.isError, false, deleted.text);
    const again = await limited.tool('app_create', { name: 'App 100', icon: '📦', html: VALID_HTML });
    assert.equal(again.isError, false, again.text);
  } finally {
    await limited.cleanup();
  }
});
