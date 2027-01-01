import { test, before, after } from 'node:test';
import { FIT_STYLE } from '../src/routes.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startServer, VALID_HTML } from './helpers.mjs';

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

function nowIso() {
  return new Date().toISOString();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createApp(name) {
  const res = await srv.tool('app_create', { name, icon: '🧪', description: 'test app', html: VALID_HTML });
  assert.equal(res.isError, false, res.text);
  return res.data.app;
}

async function mcpSet(args) {
  const res = await srv.tool('reminder_set', args);
  assert.equal(res.isError, false, res.text);
  return res.data.reminder;
}

function createBody(extra, { clientId = randomUUID(), at = nowIso() } = {}) {
  return { clientId, at, ...extra };
}

async function phoneCreate(extra, meta) {
  return srv.request('/api/reminders', { method: 'POST', body: createBody(extra, meta) });
}

async function currentRevision() {
  return (await srv.request('/api/changes?since=0')).body.revision;
}

async function expectWake(action, server = srv) {
  const before = (await server.request('/api/changes?since=0')).body.revision;
  const waiting = server.request(`/api/changes?since=${before}`);
  await sleep(60);
  const started = Date.now();
  const result = await action();
  const answer = await waiting;
  assert.equal(answer.status, 200);
  assert.ok(answer.body.revision > before, 'the change must raise the revision');
  assert.ok(Date.now() - started < 2000, `changes must wake at once, took ${Date.now() - started} ms`);
  return result;
}

async function expectToolError(name, args, pattern) {
  const res = await srv.tool(name, args);
  assert.equal(res.isError, true, `${name} must refuse ${JSON.stringify(args).slice(0, 120)}`);
  if (pattern) assert.match(res.text, pattern);
}

test('a version 2 data file with all repeat kinds moves to version 3 without loss', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-v2-'));
  const file = path.join(dir, 'my-apps.db');
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE apps (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE,
      icon TEXT NOT NULL, description TEXT NOT NULL, html TEXT NOT NULL,
      previous_html TEXT, version INTEGER NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      appears TEXT, actions TEXT NOT NULL DEFAULT '[]', refreshed_at TEXT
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
    CREATE TABLE pictures (
      id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
      type TEXT NOT NULL, size INTEGER NOT NULL, bytes BLOB NOT NULL, created_at TEXT NOT NULL
    );
    CREATE INDEX pictures_app ON pictures(app_id);
    CREATE TABLE state (
      id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL,
      layout_revision INTEGER NOT NULL, layout TEXT NOT NULL
    );
    INSERT INTO state VALUES (1, 9, 1, '{"tabs":["feed","ideas","goals","library"],"hidden":[]}');
    PRAGMA user_version = 2;
  `);
  const appId = randomUUID();
  const itemId = randomUUID();
  const reminderNone = randomUUID();
  const reminderDaily = randomUUID();
  const reminderWeekly = randomUUID();
  const reminderMonthly = randomUUID();
  db.prepare('INSERT INTO apps VALUES (?, ?, ?, ?, ?, ?, NULL, 1, ?, ?, NULL, \'[]\', NULL)')
    .run(appId, 'Old App', 'old app', '📦', 'from version 2', VALID_HTML, '2026-12-01T09:00:00.000Z', '2026-12-01T09:00:00.000Z');
  db.prepare('INSERT INTO items VALUES (?, ?, ?, ?, ?, ?)')
    .run(itemId, appId, 'items', JSON.stringify({ name: 'Old item', done: false }), '2026-12-01T09:01:00.000Z', '2026-12-01T09:01:00.000Z');
  const insertReminder = db.prepare('INSERT INTO reminders VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  insertReminder.run(reminderNone, null, 'One time', '2026-12-31', '09:00', 'none', null, '2026-12-01T10:00:00.000Z');
  insertReminder.run(reminderDaily, null, 'Every day', '2026-12-30', '08:00', 'daily', null, '2026-12-01T10:01:00.000Z');
  insertReminder.run(reminderWeekly, null, 'Some days', '2026-12-29', '07:00', 'weekly', JSON.stringify([1, 3, 5]), '2026-12-01T10:02:00.000Z');
  insertReminder.run(reminderMonthly, appId, 'Once a month', '2026-12-28', '06:00', 'monthly', null, '2026-12-01T10:03:00.000Z');
  db.close();

  const migrated = await startServer({ dir });
  try {
    const apps = await migrated.request('/api/apps');
    assert.equal(apps.status, 200);
    assert.equal(apps.body.revision, 9);
    assert.equal(apps.body.apps.length, 1);
    assert.equal(apps.body.apps[0].id, appId);
    const app = await migrated.request(`/api/apps/${appId}`);
    assert.equal(app.body.html, FIT_STYLE + VALID_HTML);
    const items = await migrated.request(`/api/apps/${appId}/items`);
    assert.equal(items.body.items.length, 1);
    assert.equal(items.body.items[0].name, 'Old item');
    const layout = await migrated.request('/api/layout');
    assert.equal(layout.body.revision, 2);
    assert.deepEqual(layout.body.tabs, ['feed', 'goals', 'library', 'ideas']);

    const expectedLegacy = {
      revision: 9,
      reminders: [
        {
          id: reminderMonthly, appId, text: 'Once a month', date: '2026-12-28', time: '06:00',
          repeat: 'monthly', createdAt: '2026-12-01T10:03:00.000Z', appName: 'Old App', appIcon: '📦',
        },
        {
          id: reminderWeekly, appId: null, text: 'Some days', date: '2026-12-29', time: '07:00',
          repeat: 'weekly', createdAt: '2026-12-01T10:02:00.000Z', days: [1, 3, 5],
        },
        {
          id: reminderDaily, appId: null, text: 'Every day', date: '2026-12-30', time: '08:00',
          repeat: 'daily', createdAt: '2026-12-01T10:01:00.000Z',
        },
        {
          id: reminderNone, appId: null, text: 'One time', date: '2026-12-31', time: '09:00',
          repeat: 'none', createdAt: '2026-12-01T10:00:00.000Z',
        },
      ],
    };
    const legacy = await migrated.request('/api/reminders');
    assert.equal(legacy.status, 200);
    assert.deepEqual(legacy.body, expectedLegacy);
    assert.equal(legacy.text, JSON.stringify(expectedLegacy));

    const full = await migrated.request('/api/reminders?full=1');
    assert.equal(full.status, 200);
    assert.equal(full.body.revision, 9);
    assert.equal(full.body.reminders.length, 4);
    const byId = Object.fromEntries(full.body.reminders.map((one) => [one.id, one]));
    for (const id of [reminderNone, reminderDaily, reminderWeekly, reminderMonthly]) {
      const one = byId[id];
      assert.equal(one.kind, 'timed');
      assert.equal(one.state, 'open');
      assert.equal(one.againEvery, null);
      assert.equal(one.againUntil, null);
      assert.equal(one.note, '');
      assert.equal(one.doneAt, null);
      assert.equal(one.snoozedTo, null);
      assert.equal('due' in one, false, 'due is only for a to-do');
    }
    assert.deepEqual(byId[reminderDaily].doneDates, []);
    assert.deepEqual(byId[reminderWeekly].doneDates, []);
    assert.deepEqual(byId[reminderWeekly].days, [1, 3, 5]);
    assert.deepEqual(byId[reminderMonthly].doneDates, []);
    assert.equal('doneDates' in byId[reminderNone], false);

    const todos = await migrated.request('/api/todos');
    assert.deepEqual(todos.body, { revision: 9, todos: [], dailyAt: '09:00' });

    const patched = await migrated.request(`/api/reminders/${reminderDaily}`, {
      method: 'PATCH',
      body: createBody({ note: 'after the move', againEvery: 30, againUntil: '20:00' }),
    });
    assert.equal(patched.status, 200, patched.text);
    assert.equal(patched.body.reminder.note, 'after the move');
    assert.equal(patched.body.reminder.againEvery, 30);
    const todo = await migrated.tool('reminder_set', { text: 'After move todo', kind: 'todo', due: '2026-12-31' });
    assert.equal(todo.isError, false, todo.text);
    const open = await migrated.tool('reminders_list', { state: 'open' });
    assert.equal(open.isError, false, open.text);
    assert.ok(open.data.reminders.some((one) => one.id === reminderDaily));
    assert.ok(open.data.reminders.some((one) => one.id === todo.data.reminder.id));
  } finally {
    await migrated.stop();
  }
  const check = new DatabaseSync(file);
  try {
    assert.equal(check.prepare('PRAGMA user_version').get().user_version, 5);
    const changes = check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'reminder_changes'").get();
    assert.ok(changes, 'the reminder_changes table exists after the move');
    const columns = check.prepare('PRAGMA table_info(state)').all().map((one) => one.name);
    assert.ok(columns.includes('todos_daily_at'));
  } finally {
    check.close();
  }
  rmSync(dir, { recursive: true, force: true });
});

test('without full, GET /api/reminders returns exactly the old answer for whole bodies', async () => {
  const app = await createApp(nextName('Legacy compare'));
  const weekly = await mcpSet({
    text: 'Weekly compare', date: '2026-12-30', time: '10:00', repeat: 'weekly', days: [3, 1], appId: app.id,
  });
  const monthly = await mcpSet({ text: 'Monthly compare', date: '2026-12-31', time: '08:00', repeat: 'monthly' });
  const once = await mcpSet({ text: 'Once compare', date: '2026-12-30', time: '11:00' });
  const dailyRes = await srv.tool('reminder_set', { text: 'Daily compare', date: '2026-12-30', time: '09:00', repeat: 'daily' });
  assert.equal(dailyRes.isError, false, dailyRes.text);
  const daily = dailyRes.data.reminder;
  const revision = dailyRes.data.revision;

  const expected = {
    revision,
    reminders: [
      {
        id: daily.id, appId: null, text: 'Daily compare', date: '2026-12-30', time: '09:00',
        repeat: 'daily', createdAt: daily.createdAt,
      },
      {
        id: weekly.id, appId: app.id, text: 'Weekly compare', date: '2026-12-30', time: '10:00',
        repeat: 'weekly', createdAt: weekly.createdAt, days: [1, 3], appName: app.name, appIcon: '🧪',
      },
      {
        id: once.id, appId: null, text: 'Once compare', date: '2026-12-30', time: '11:00',
        repeat: 'none', createdAt: once.createdAt,
      },
      {
        id: monthly.id, appId: null, text: 'Monthly compare', date: '2026-12-31', time: '08:00',
        repeat: 'monthly', createdAt: monthly.createdAt,
      },
    ],
  };
  const legacy = await srv.request('/api/reminders');
  assert.equal(legacy.status, 200);
  assert.deepEqual(legacy.body, expected);
  assert.equal(legacy.text, JSON.stringify(expected));

  const todoRes = await srv.tool('reminder_set', { text: 'Hidden todo', kind: 'todo' });
  assert.equal(todoRes.isError, false, todoRes.text);
  const expectedAgain = { revision: todoRes.data.revision, reminders: expected.reminders };
  const legacyAgain = await srv.request('/api/reminders');
  assert.deepEqual(legacyAgain.body, expectedAgain);
  assert.equal(legacyAgain.text, JSON.stringify(expectedAgain));
  const full = await srv.request('/api/reminders?full=1');
  assert.equal(full.body.reminders.some((one) => one.id === todoRes.data.reminder.id), false);
  assert.equal(full.body.reminders.some((one) => one.id === once.id), true);
  const fullWeekly = full.body.reminders.find((one) => one.id === weekly.id);
  assert.equal(fullWeekly.kind, 'timed');
  assert.deepEqual(fullWeekly.days, [1, 3]);
  assert.deepEqual(fullWeekly.doneDates, []);
});

test('done, undo, snooze and create are safe to send twice and changes to deleted ones answer 404', async () => {
  const base = { text: 'Pay the bill', date: '2026-12-31', time: '09:00', againEvery: 30, againUntil: '20:00', note: 'rent' };
  const createMeta = { clientId: randomUUID(), at: nowIso() };
  const created = await phoneCreate(base, createMeta);
  assert.equal(created.status, 201, created.text);
  const id = created.body.reminder.id;
  assert.equal(created.body.reminder.kind, 'timed');
  assert.equal(created.body.reminder.state, 'open');
  assert.equal(created.body.reminder.againEvery, 30);
  assert.equal(created.body.reminder.againUntil, '20:00');
  assert.equal(created.body.reminder.note, 'rent');
  assert.equal(created.body.reminder.doneAt, null);
  assert.equal(created.body.reminder.snoozedTo, null);
  assert.equal('doneDates' in created.body.reminder, false);
  const afterCreate = created.body.revision;
  assert.ok(afterCreate > 0);

  const createAgain = await phoneCreate(base, createMeta);
  assert.equal(createAgain.status, 201);
  assert.deepEqual(createAgain.body, { reminder: created.body.reminder, revision: afterCreate });

  await sleep(5);
  const snoozeMeta = { clientId: randomUUID(), at: nowIso() };
  const snoozeBody = { ...snoozeMeta, date: '2026-12-31', time: '18:00' };
  const snoozed = await srv.request(`/api/reminders/${id}/snooze`, { method: 'POST', body: snoozeBody });
  assert.equal(snoozed.status, 200, snoozed.text);
  assert.deepEqual(snoozed.body.reminder.snoozedTo, { date: '2026-12-31', time: '18:00' });
  assert.ok(snoozed.body.revision > afterCreate);
  const afterSnooze = snoozed.body.revision;

  const snoozeAgain = await srv.request(`/api/reminders/${id}/snooze`, { method: 'POST', body: snoozeBody });
  assert.equal(snoozeAgain.status, 200);
  assert.deepEqual(snoozeAgain.body, { reminder: snoozed.body.reminder, revision: afterSnooze });

  await sleep(5);
  const sameSnooze = await srv.request(`/api/reminders/${id}/snooze`, {
    method: 'POST', body: { clientId: randomUUID(), at: nowIso(), date: '2026-12-31', time: '18:00' },
  });
  assert.equal(sameSnooze.status, 200);
  assert.equal(sameSnooze.body.revision, afterSnooze, 'the same snooze is not a new change');

  await sleep(5);
  const doneMeta = { clientId: randomUUID(), at: nowIso() };
  const doneBody = { ...doneMeta };
  const done = await srv.request(`/api/reminders/${id}/done`, { method: 'POST', body: doneBody });
  assert.equal(done.status, 200, done.text);
  assert.equal(done.body.reminder.state, 'done');
  assert.equal(typeof done.body.reminder.doneAt, 'string');
  assert.equal(done.body.reminder.snoozedTo, null);
  assert.ok(done.body.revision > afterSnooze);
  const afterDone = done.body.revision;
  const legacyAfterDone = await srv.request('/api/reminders');
  assert.equal(legacyAfterDone.body.reminders.some((one) => one.id === id), false, 'a done one-time reminder leaves the old list');
  const fullAfterDone = await srv.request('/api/reminders?full=1');
  assert.equal(fullAfterDone.body.reminders.find((one) => one.id === id).state, 'done');

  const doneAgain = await srv.request(`/api/reminders/${id}/done`, { method: 'POST', body: doneBody });
  assert.equal(doneAgain.status, 200);
  assert.deepEqual(doneAgain.body, { reminder: done.body.reminder, revision: afterDone });
  const doneNewClient = await srv.request(`/api/reminders/${id}/done`, {
    method: 'POST', body: { clientId: randomUUID(), at: nowIso() },
  });
  assert.equal(doneNewClient.status, 200);
  assert.equal(doneNewClient.body.revision, afterDone, 'done on an already done reminder raises no revision');

  await sleep(5);
  const undoMeta = { clientId: randomUUID(), at: nowIso() };
  const undoBody = { ...undoMeta };
  const undone = await srv.request(`/api/reminders/${id}/undo`, { method: 'POST', body: undoBody });
  assert.equal(undone.status, 200, undone.text);
  assert.equal(undone.body.reminder.state, 'open');
  assert.equal(undone.body.reminder.doneAt, null);
  assert.ok(undone.body.revision > afterDone);
  const afterUndo = undone.body.revision;
  const legacyAfterUndo = await srv.request('/api/reminders');
  assert.equal(legacyAfterUndo.body.reminders.some((one) => one.id === id), true);

  const undoAgain = await srv.request(`/api/reminders/${id}/undo`, { method: 'POST', body: undoBody });
  assert.equal(undoAgain.status, 200);
  assert.deepEqual(undoAgain.body, { reminder: undone.body.reminder, revision: afterUndo });
  const undoNewClient = await srv.request(`/api/reminders/${id}/undo`, {
    method: 'POST', body: { clientId: randomUUID(), at: nowIso() },
  });
  assert.equal(undoNewClient.status, 200);
  assert.equal(undoNewClient.body.revision, afterUndo);

  await sleep(5);
  const patched = await srv.request(`/api/reminders/${id}`, {
    method: 'PATCH', body: createBody({ text: 'Pay the bill today', note: null }),
  });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.body.reminder.text, 'Pay the bill today');
  assert.equal(patched.body.reminder.note, '');
  const afterPatch = patched.body.revision;
  assert.ok(afterPatch > afterUndo);
  const patchMeta = { clientId: randomUUID(), at: nowIso() };
  const patchBody = { ...patchMeta, text: 'Pay the bill today', note: null };
  const patchedTwice = await srv.request(`/api/reminders/${id}`, { method: 'PATCH', body: patchBody });
  assert.equal(patchedTwice.status, 200);
  assert.equal(patchedTwice.body.revision, afterPatch);
  const patchedTwiceAgain = await srv.request(`/api/reminders/${id}`, { method: 'PATCH', body: patchBody });
  assert.deepEqual(patchedTwiceAgain.body, { reminder: patchedTwice.body.reminder, revision: afterPatch });

  const other = await phoneCreate({ text: 'Other reminder', date: '2026-12-31', time: '10:00' });
  assert.equal(other.status, 201, other.text);
  const reused = await srv.request(`/api/reminders/${other.body.reminder.id}`, {
    method: 'PATCH', body: { ...createMeta, text: 'Reused clientId' },
  });
  assert.equal(reused.status, 409);

  const removed = await srv.request(`/api/reminders/${id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  for (const [url, method, body] of [
    [`/api/reminders/${id}/done`, 'POST', { clientId: randomUUID(), at: nowIso() }],
    [`/api/reminders/${id}/undo`, 'POST', { clientId: randomUUID(), at: nowIso() }],
    [`/api/reminders/${id}/snooze`, 'POST', { clientId: randomUUID(), at: nowIso(), date: '2026-12-31', time: '18:00' }],
    [`/api/reminders/${id}`, 'PATCH', { clientId: randomUUID(), at: nowIso(), text: 'Gone' }],
  ]) {
    const res = await srv.request(url, { method, body });
    assert.equal(res.status, 404, `${method} ${url} on a deleted reminder must answer 404`);
    assert.match(res.body.error, /Reminder not found/);
  }
  const sentMissingMeta = await srv.request('/api/reminders', {
    method: 'POST', body: { text: 'No client id', date: '2026-12-31', time: '09:00' },
  });
  assert.equal(sentMissingMeta.status, 400);
  assert.match(sentMissingMeta.body.error, /clientId/);
  const missingAt = await srv.request('/api/reminders', {
    method: 'POST', body: { clientId: randomUUID(), text: 'No at', date: '2026-12-31', time: '09:00' },
  });
  assert.equal(missingAt.status, 400);
  assert.match(missingAt.body.error, /at/);
  const badClient = await srv.request('/api/reminders', {
    method: 'POST', body: { clientId: 'not-a-uuid', at: nowIso(), text: 'Bad', date: '2026-12-31', time: '09:00' },
  });
  assert.equal(badClient.status, 400);
  const badAt = await srv.request('/api/reminders', {
    method: 'POST', body: { clientId: randomUUID(), at: 'nope', text: 'Bad', date: '2026-12-31', time: '09:00' },
  });
  assert.equal(badAt.status, 400);
  for (const suffix of ['done', 'undo']) {
    const noMeta = await srv.request(`/api/reminders/${other.body.reminder.id}/${suffix}`, { method: 'POST', body: {} });
    assert.equal(noMeta.status, 400);
  }
  const snoozeNoMeta = await srv.request(`/api/reminders/${other.body.reminder.id}/snooze`, {
    method: 'POST', body: { date: '2026-12-31', time: '18:00' },
  });
  assert.equal(snoozeNoMeta.status, 400);
  const snoozeNoTime = await srv.request(`/api/reminders/${other.body.reminder.id}/snooze`, {
    method: 'POST', body: { clientId: randomUUID(), at: nowIso(), date: '2026-12-31' },
  });
  assert.equal(snoozeNoTime.status, 400);
  const patchNoFields = await srv.request(`/api/reminders/${other.body.reminder.id}`, {
    method: 'PATCH', body: { clientId: randomUUID(), at: nowIso() },
  });
  assert.equal(patchNoFields.status, 400);
});

test('done counts for one day of a repeating reminder only', async () => {
  const rep = await mcpSet({
    text: 'Take the bins out', date: '2026-12-28', time: '08:00', repeat: 'daily', note: 'weekly job',
  });
  const id = rep.id;
  assert.deepEqual(rep.doneDates, []);

  const meta1 = { clientId: randomUUID(), at: nowIso() };
  const done1 = await srv.request(`/api/reminders/${id}/done`, {
    method: 'POST', body: { ...meta1, date: '2026-12-30' },
  });
  assert.equal(done1.status, 200, done1.text);
  assert.equal(done1.body.reminder.state, 'open');
  assert.equal(done1.body.reminder.doneAt, null);
  assert.deepEqual(done1.body.reminder.doneDates, ['2026-12-30']);
  assert.ok(done1.body.revision > 0);
  const afterFirst = done1.body.revision;

  const legacy = await srv.request('/api/reminders');
  assert.equal(legacy.body.reminders.some((one) => one.id === id), true, 'a repeating reminder stays in the old list');
  const full = await srv.request('/api/reminders?full=1');
  assert.deepEqual(full.body.reminders.find((one) => one.id === id).doneDates, ['2026-12-30']);
  const openList = await srv.tool('reminders_list', {});
  assert.equal(openList.isError, false);
  assert.deepEqual(openList.data.reminders.find((one) => one.id === id).doneDates, ['2026-12-30']);

  const doneAgain = await srv.request(`/api/reminders/${id}/done`, {
    method: 'POST', body: { ...meta1, date: '2026-12-30' },
  });
  assert.equal(doneAgain.status, 200);
  assert.deepEqual(doneAgain.body, { reminder: done1.body.reminder, revision: afterFirst });
  const doneSameDayNewClient = await srv.request(`/api/reminders/${id}/done`, {
    method: 'POST', body: { clientId: randomUUID(), at: nowIso(), date: '2026-12-30' },
  });
  assert.equal(doneSameDayNewClient.status, 200);
  assert.equal(doneSameDayNewClient.body.revision, afterFirst);

  await sleep(5);
  const done2 = await srv.request(`/api/reminders/${id}/done`, {
    method: 'POST', body: { clientId: randomUUID(), at: nowIso(), date: '2026-12-31' },
  });
  assert.equal(done2.status, 200, done2.text);
  assert.deepEqual(done2.body.reminder.doneDates, ['2026-12-30', '2026-12-31']);
  const afterSecond = done2.body.revision;
  assert.ok(afterSecond > afterFirst);

  await sleep(5);
  const doneOld = await srv.request(`/api/reminders/${id}/done`, {
    method: 'POST', body: { clientId: randomUUID(), at: nowIso(), date: '2020-01-01' },
  });
  assert.equal(doneOld.status, 200);
  assert.deepEqual(doneOld.body.reminder.doneDates, ['2026-12-30', '2026-12-31'], 'dates older than 60 days are not kept');
  assert.equal(doneOld.body.revision, afterSecond);

  await sleep(5);
  const undo1 = await srv.request(`/api/reminders/${id}/undo`, {
    method: 'POST', body: { clientId: randomUUID(), at: nowIso(), date: '2026-12-30' },
  });
  assert.equal(undo1.status, 200, undo1.text);
  assert.deepEqual(undo1.body.reminder.doneDates, ['2026-12-31']);
  const afterUndo = undo1.body.revision;
  assert.ok(afterUndo > afterSecond);
  const undoAgain = await srv.request(`/api/reminders/${id}/undo`, {
    method: 'POST', body: { clientId: randomUUID(), at: nowIso(), date: '2026-12-30' },
  });
  assert.equal(undoAgain.status, 200);
  assert.equal(undoAgain.body.revision, afterUndo);

  await srv.request(`/api/reminders/${id}/done`, {
    method: 'POST', body: { clientId: randomUUID(), at: nowIso(), date: '2026-12-29' },
  });
  const mcpUndone = await srv.tool('reminder_update', { reminderId: id, state: 'done' });
  assert.equal(mcpUndone.isError, true, 'a repeating reminder cannot be done as a whole');
  const phonePatchDone = await srv.request(`/api/reminders/${id}`, {
    method: 'PATCH', body: createBody({ state: 'done' }),
  });
  assert.equal(phonePatchDone.status, 400);
  const mcpDone = await srv.tool('reminder_done', { reminderId: id, date: '2026-12-28' });
  assert.equal(mcpDone.isError, false, mcpDone.text);
  assert.deepEqual(mcpDone.data.reminder.doneDates, ['2026-12-28', '2026-12-29', '2026-12-31']);

  const oneTime = await mcpSet({ text: 'One time done', date: '2026-12-31', time: '12:00' });
  const oneDone = await srv.tool('reminder_done', { reminderId: oneTime.id });
  assert.equal(oneDone.isError, false, oneDone.text);
  assert.equal(oneDone.data.reminder.state, 'done');
  assert.equal(typeof oneDone.data.reminder.doneAt, 'string');
  const oneUndo = await srv.tool('reminder_update', { reminderId: oneTime.id, state: 'open' });
  assert.equal(oneUndo.isError, false, oneUndo.text);
  assert.equal(oneUndo.data.reminder.state, 'open');
  assert.equal(oneUndo.data.reminder.doneAt, null);
});

test('later at wins between phone and assistant', async () => {
  const created = await phoneCreate({ text: 'Order test', date: '2026-12-31', time: '09:00', note: 'start' });
  assert.equal(created.status, 201, created.text);
  const id = created.body.reminder.id;

  const future = new Date(Date.now() + 60000).toISOString();
  const phoneLater = await srv.request(`/api/reminders/${id}`, {
    method: 'PATCH', body: { clientId: randomUUID(), at: future, note: 'phone later' },
  });
  assert.equal(phoneLater.status, 200, phoneLater.text);
  assert.equal(phoneLater.body.reminder.note, 'phone later');
  const afterPhoneLater = phoneLater.body.revision;
  await sleep(10);
  const assistantAfterFuture = await srv.tool('reminder_update', { reminderId: id, note: 'assistant after future' });
  assert.equal(assistantAfterFuture.isError, false, assistantAfterFuture.text);
  assert.equal(assistantAfterFuture.data.reminder.note, 'assistant after future', 'a phone time ahead of the server counts as now');
  assert.ok(assistantAfterFuture.data.revision > afterPhoneLater);

  const second = await mcpSet({ text: 'Order test two', date: '2026-12-31', time: '10:00', note: 'start' });
  await sleep(10);
  const assistantNow = await srv.tool('reminder_update', { reminderId: second.id, note: 'assistant now' });
  assert.equal(assistantNow.isError, false, assistantNow.text);
  assert.equal(assistantNow.data.reminder.note, 'assistant now');
  const afterAssistant = assistantNow.data.revision;
  const oldPhoneAt = new Date(Date.now() - 60000).toISOString();
  const phoneOlder = await srv.request(`/api/reminders/${second.id}`, {
    method: 'PATCH', body: { clientId: randomUUID(), at: oldPhoneAt, note: 'phone older' },
  });
  assert.equal(phoneOlder.status, 200);
  assert.equal(phoneOlder.body.reminder.note, 'assistant now');
  assert.equal(phoneOlder.body.revision, afterAssistant, 'an earlier phone change is ignored');

  const third = await mcpSet({ text: 'Order test three', date: '2026-12-31', time: '11:00', note: 'start' });
  const assistantFirst = await srv.tool('reminder_update', { reminderId: third.id, note: 'assistant first' });
  assert.equal(assistantFirst.isError, false, assistantFirst.text);
  await sleep(10);
  const phoneNewer = await srv.request(`/api/reminders/${third.id}`, {
    method: 'PATCH', body: { clientId: randomUUID(), at: nowIso(), note: 'phone newer' },
  });
  assert.equal(phoneNewer.status, 200, phoneNewer.text);
  assert.equal(phoneNewer.body.reminder.note, 'phone newer');
  assert.ok(phoneNewer.body.revision > assistantFirst.data.revision);

  const doneTarget = await mcpSet({ text: 'Order test done', date: '2026-12-31', time: '12:00' });
  const done = await srv.tool('reminder_done', { reminderId: doneTarget.id });
  assert.equal(done.isError, false, done.text);
  assert.equal(done.data.reminder.state, 'done');
  const doneRevision = done.data.revision;
  await sleep(10);
  const oldUndo = await srv.request(`/api/reminders/${doneTarget.id}/undo`, {
    method: 'POST', body: { clientId: randomUUID(), at: oldPhoneAt },
  });
  assert.equal(oldUndo.status, 200);
  assert.equal(oldUndo.body.reminder.state, 'done', 'an earlier undo does not reopen it');
  assert.equal(oldUndo.body.revision, doneRevision);
  await sleep(10);
  const newUndo = await srv.request(`/api/reminders/${doneTarget.id}/undo`, {
    method: 'POST', body: { clientId: randomUUID(), at: nowIso() },
  });
  assert.equal(newUndo.status, 200, newUndo.text);
  assert.equal(newUndo.body.reminder.state, 'open');
  assert.ok(newUndo.body.revision > doneRevision);
});

test('an assistant change wins after a phone change dated one year ahead or two seconds ahead', async () => {
  for (const [label, offsetMs] of [['one year', 365 * 24 * 60 * 60 * 1000], ['two seconds', 2000]]) {
    const ahead = () => new Date(Date.now() + offsetMs).toISOString();

    const forUpdate = await mcpSet({ text: `Ahead update ${label}`, date: '2026-12-31', time: '09:00' });
    const phoneBeforeUpdate = await srv.request(`/api/reminders/${forUpdate.id}`, {
      method: 'PATCH', body: { clientId: randomUUID(), at: ahead(), note: 'phone ahead' },
    });
    assert.equal(phoneBeforeUpdate.status, 200, phoneBeforeUpdate.text);
    assert.equal(phoneBeforeUpdate.body.reminder.note, 'phone ahead');
    await sleep(5);
    const updated = await srv.tool('reminder_update', { reminderId: forUpdate.id, note: 'assistant after ahead' });
    assert.equal(updated.isError, false, updated.text);
    assert.equal(updated.data.reminder.note, 'assistant after ahead', `reminder_update must win after a phone change ${label} ahead`);
    assert.ok(updated.data.revision > phoneBeforeUpdate.body.revision);

    const forDone = await mcpSet({ text: `Ahead done ${label}`, date: '2026-12-31', time: '10:00' });
    const phoneBeforeDone = await srv.request(`/api/reminders/${forDone.id}`, {
      method: 'PATCH', body: { clientId: randomUUID(), at: ahead(), note: 'phone ahead' },
    });
    assert.equal(phoneBeforeDone.status, 200, phoneBeforeDone.text);
    await sleep(5);
    const done = await srv.tool('reminder_done', { reminderId: forDone.id });
    assert.equal(done.isError, false, done.text);
    assert.equal(done.data.reminder.state, 'done', `reminder_done must win after a phone change ${label} ahead`);
    assert.ok(done.data.revision > phoneBeforeDone.body.revision);

    const forSnooze = await mcpSet({ text: `Ahead snooze ${label}`, date: '2026-12-31', time: '11:00' });
    const phoneBeforeSnooze = await srv.request(`/api/reminders/${forSnooze.id}`, {
      method: 'PATCH', body: { clientId: randomUUID(), at: ahead(), note: 'phone ahead' },
    });
    assert.equal(phoneBeforeSnooze.status, 200, phoneBeforeSnooze.text);
    await sleep(5);
    const snoozed = await srv.tool('reminder_snooze', { reminderId: forSnooze.id, date: '2026-12-31', time: '18:00' });
    assert.equal(snoozed.isError, false, snoozed.text);
    assert.deepEqual(snoozed.data.reminder.snoozedTo, { date: '2026-12-31', time: '18:00' }, `reminder_snooze must win after a phone change ${label} ahead`);
    assert.ok(snoozed.data.revision > phoneBeforeSnooze.body.revision);
  }
});

test('a stored changed_at in the future does not beat a later change', async () => {
  const created = await mcpSet({ text: 'Stored future', date: '2026-12-31', time: '12:00', note: 'start' });
  const db = new DatabaseSync(srv.dataFile);
  const futureStored = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare('UPDATE reminders SET changed_at = ? WHERE id = ?').run(futureStored, created.id);
  db.close();

  const updated = await srv.tool('reminder_update', { reminderId: created.id, note: 'after stored future' });
  assert.equal(updated.isError, false, updated.text);
  assert.equal(updated.data.reminder.note, 'after stored future', 'the assistant change is not older than a stored future time');
  const done = await srv.tool('reminder_done', { reminderId: created.id });
  assert.equal(done.isError, false, done.text);
  assert.equal(done.data.reminder.state, 'done');

  const second = await mcpSet({ text: 'Stored future phone', date: '2026-12-31', time: '13:00', note: 'start' });
  const db2 = new DatabaseSync(srv.dataFile);
  db2.prepare('UPDATE reminders SET changed_at = ? WHERE id = ?').run(futureStored, second.id);
  db2.close();
  const phoneNow = await srv.request(`/api/reminders/${second.id}`, {
    method: 'PATCH', body: { clientId: randomUUID(), at: nowIso(), note: 'phone now' },
  });
  assert.equal(phoneNow.status, 200, phoneNow.text);
  assert.equal(phoneNow.body.reminder.note, 'phone now');
});

test('to-dos leave the old list, stand in /api/todos and have settings', async () => {
  const todoRes = await srv.tool('reminder_set', { text: 'Renew passport', kind: 'todo', note: 'keep in mind' });
  assert.equal(todoRes.isError, false, todoRes.text);
  const todoMcp = todoRes.data.reminder;
  assert.equal(todoMcp.kind, 'todo');
  assert.equal(todoMcp.due, null);
  assert.equal('date' in todoMcp, false);
  assert.equal('time' in todoMcp, false);

  const deadline = await mcpSet({ text: 'Send the form', kind: 'todo', due: '2026-12-31' });
  assert.equal(deadline.kind, 'todo');
  assert.equal(deadline.due, '2026-12-31');
  assert.equal('date' in deadline, false);
  assert.equal('time' in deadline, false);

  const phoneTodo = await phoneCreate({ text: 'Phone todo', kind: 'todo' });
  assert.equal(phoneTodo.status, 201, phoneTodo.text);
  assert.equal(phoneTodo.body.reminder.kind, 'todo');
  assert.equal(phoneTodo.body.reminder.due, null);
  assert.equal('date' in phoneTodo.body.reminder, false);
  assert.equal('time' in phoneTodo.body.reminder, false);
  const phoneTodoId = phoneTodo.body.reminder.id;

  const ids = [todoMcp.id, deadline.id, phoneTodoId];
  const legacy = await srv.request('/api/reminders');
  for (const id of ids) {
    assert.equal(legacy.body.reminders.some((one) => one.id === id), false, 'a to-do is never in GET /api/reminders');
  }
  const full = await srv.request('/api/reminders?full=1');
  for (const id of ids) {
    assert.equal(full.body.reminders.some((one) => one.id === id), false, 'a to-do is never in GET /api/reminders?full=1');
  }

  const todos = await srv.request('/api/todos');
  assert.equal(todos.status, 200);
  assert.equal(typeof todos.body.revision, 'number');
  assert.equal(todos.body.dailyAt, '09:00');
  const foundPhone = todos.body.todos.find((one) => one.id === phoneTodoId);
  assert.ok(foundPhone);
  assert.equal(foundPhone.kind, 'todo');
  assert.equal(foundPhone.state, 'open');
  assert.equal(foundPhone.due, null);
  assert.equal(foundPhone.note, '');
  assert.equal(foundPhone.doneAt, null);
  assert.equal(foundPhone.snoozedTo, null);
  assert.equal('date' in foundPhone, false);
  assert.equal('time' in foundPhone, false);
  assert.ok(todos.body.todos.some((one) => one.id === deadline.id && one.due === '2026-12-31'));

  const openList = await srv.tool('reminders_list', {});
  assert.equal(openList.isError, false);
  for (const id of ids) assert.ok(openList.data.reminders.some((one) => one.id === id), 'reminders_list includes to-dos');

  const setDaily = await srv.request('/api/todos/settings', { method: 'PATCH', body: { dailyAt: '07:45' } });
  assert.equal(setDaily.status, 200, setDaily.text);
  assert.equal(setDaily.body.ok, true);
  assert.equal(setDaily.body.dailyAt, '07:45');
  const afterSet = await srv.request('/api/todos');
  assert.equal(afterSet.body.dailyAt, '07:45');
  assert.equal(afterSet.body.revision, setDaily.body.revision);

  const sameDaily = await srv.request('/api/todos/settings', { method: 'PATCH', body: { dailyAt: '07:45' } });
  assert.equal(sameDaily.status, 200);
  assert.equal(sameDaily.body.revision, setDaily.body.revision);

  const offDaily = await srv.request('/api/todos/settings', { method: 'PATCH', body: { dailyAt: null } });
  assert.equal(offDaily.status, 200, offDaily.text);
  assert.equal(offDaily.body.dailyAt, null);
  assert.ok(offDaily.body.revision > setDaily.body.revision);
  assert.equal((await srv.request('/api/todos')).body.dailyAt, null);

  for (const bad of ['7:45', '24:00', '12:60', 5, true, '']) {
    assert.equal((await srv.request('/api/todos/settings', { method: 'PATCH', body: { dailyAt: bad } })).status, 400);
  }
  assert.equal((await srv.request('/api/todos/settings', { method: 'PATCH', body: {} })).status, 400);
  assert.equal((await srv.request('/api/todos/settings', { method: 'PATCH', body: { dailyAt: '08:00', extra: 1 } })).status, 400);
  assert.equal((await srv.request('/api/todos/settings')).status, 405);
  assert.equal((await srv.request('/api/todos', { method: 'POST', body: {} })).status, 405);

  const doneTodo = await srv.tool('reminder_done', { reminderId: phoneTodoId });
  assert.equal(doneTodo.isError, false, doneTodo.text);
  assert.equal(doneTodo.data.reminder.state, 'done');
  const afterDone = await srv.request('/api/todos');
  const doneEntry = afterDone.body.todos.find((one) => one.id === phoneTodoId);
  assert.equal(doneEntry.state, 'done');
  assert.equal(typeof doneEntry.doneAt, 'string');
  assert.equal(afterDone.body.todos[afterDone.body.todos.length - 1].id, phoneTodoId, 'done to-dos come after open ones');
  const doneList = await srv.tool('reminders_list', { state: 'done' });
  assert.equal(doneList.isError, false, doneList.text);
  assert.ok(doneList.data.reminders.some((one) => one.id === phoneTodoId));
  assert.equal(doneList.data.reminders.some((one) => one.id === todoMcp.id), false);
  const allList = await srv.tool('reminders_list', { state: 'all' });
  assert.equal(allList.isError, false, allList.text);
  assert.ok(allList.data.reminders.some((one) => one.id === todoMcp.id));
  assert.ok(allList.data.reminders.some((one) => one.id === phoneTodoId));
  const legacyStill = await srv.request('/api/reminders');
  assert.equal(legacyStill.body.reminders.some((one) => one.id === phoneTodoId), false);
});

test('limits: 100 open reminders, 200 open to-dos, field bounds and 30 day done retention', async () => {
  const note500 = await srv.tool('reminder_set', {
    text: 'Note limit', date: '2026-12-31', time: '09:00', note: 'x'.repeat(500),
  });
  assert.equal(note500.isError, false, note500.text);
  const limited = await startServer();
  try {
    for (let i = 0; i < 100; i++) {
      const res = await limited.tool('reminder_set', { text: `Reminder ${i}`, date: '2026-12-31', time: '10:00' });
      assert.equal(res.isError, false, `reminder ${i}: ${res.text}`);
    }
    const overTimed = await limited.tool('reminder_set', { text: 'One more', date: '2026-12-31', time: '10:00' });
    assert.equal(overTimed.isError, true);
    assert.match(overTimed.text, /100 reminders/);
    const overTimedPhone = await limited.request('/api/reminders', {
      method: 'POST', body: createBody({ text: 'One more', date: '2026-12-31', time: '10:00' }),
    });
    assert.equal(overTimedPhone.status, 409);
    assert.match(overTimedPhone.body.error, /100 reminders/);

    const todoOk = await limited.tool('reminder_set', { text: 'Todo while reminders are full', kind: 'todo' });
    assert.equal(todoOk.isError, false, todoOk.text, 'to-dos have their own limit');

    const listTimed = await limited.tool('reminders_list', { state: 'open' });
    const firstTimed = listTimed.data.reminders.find((one) => one.kind === 'timed');
    const finished = await limited.tool('reminder_done', { reminderId: firstTimed.id });
    assert.equal(finished.isError, false, finished.text);
    const freed = await limited.tool('reminder_set', { text: 'Freed slot', date: '2026-12-31', time: '10:00' });
    assert.equal(freed.isError, false, freed.text);
    const fullAgain = await limited.tool('reminder_set', { text: 'No slot', date: '2026-12-31', time: '10:00' });
    assert.equal(fullAgain.isError, true);

    for (let i = 1; i < 200; i++) {
      const res = await limited.tool('reminder_set', { text: `Todo ${i}`, kind: 'todo' });
      assert.equal(res.isError, false, `todo ${i}: ${res.text}`);
    }
    const overTodo = await limited.tool('reminder_set', { text: 'One todo more', kind: 'todo' });
    assert.equal(overTodo.isError, true);
    assert.match(overTodo.text, /200 to-dos/);
    const overTodoPhone = await limited.request('/api/reminders', {
      method: 'POST', body: createBody({ text: 'One todo more', kind: 'todo' }),
    });
    assert.equal(overTodoPhone.status, 409);
    assert.match(overTodoPhone.body.error, /200 to-dos/);
    const todos = await limited.request('/api/todos');
    const firstTodo = todos.body.todos.find((one) => one.state === 'open');
    const todoDone = await limited.tool('reminder_done', { reminderId: firstTodo.id });
    assert.equal(todoDone.isError, false, todoDone.text);
    const todoFreed = await limited.tool('reminder_set', { text: 'Freed todo', kind: 'todo' });
    assert.equal(todoFreed.isError, false, todoFreed.text);

    for (const bad of [
      { againEvery: 4 }, { againEvery: 1441 }, { againEvery: 1.5 }, { againEvery: '60' },
      { againUntil: '9:00' }, { againUntil: '24:00' }, { againUntil: 5 },
      { againUntil: '20:00' },
      { note: 'x'.repeat(501) }, { note: 5 },
      { kind: 'nope' }, { kind: 5 },
      { kind: 'todo', date: '2026-12-31' }, { kind: 'todo', time: '09:00' },
      { kind: 'todo', repeat: 'daily' }, { kind: 'todo', days: [1] },
      { kind: 'todo', due: '2026-02-30' },
      { date: '2026-12-31', time: '09:00', due: '2026-12-31' },
      { date: '2026-12-31' }, { time: '09:00' },
    ]) {
      const res = await limited.tool('reminder_set', {
        text: 'Field bounds', date: '2026-12-31', time: '09:00', ...bad,
      });
      assert.equal(res.isError, true, `reminder_set must refuse ${JSON.stringify(bad).slice(0, 60)}`);
    }
  } finally {
    await limited.cleanup();
  }

  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-retain-'));
  const retain = await startServer({ dir });
  let keepId;
  let oldId;
  try {
    const first = await retain.tool('reminder_set', { text: 'Done long ago', date: '2026-12-31', time: '09:00' });
    const second = await retain.tool('reminder_set', { text: 'Done recently', date: '2026-12-31', time: '09:00' });
    assert.equal(first.isError, false, first.text);
    assert.equal(second.isError, false, second.text);
    oldId = first.data.reminder.id;
    keepId = second.data.reminder.id;
    for (const id of [oldId, keepId]) {
      const done = await retain.tool('reminder_done', { reminderId: id });
      assert.equal(done.isError, false, done.text);
    }
    await retain.stop();
    const db = new DatabaseSync(path.join(dir, 'my-apps.db'));
    const oldAt = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString();
    const recentAt = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare('UPDATE reminders SET done_at = ? WHERE id = ?').run(oldAt, oldId);
    db.prepare('UPDATE reminders SET done_at = ? WHERE id = ?').run(recentAt, keepId);
    db.close();
    const restarted = await startServer({ dir });
    try {
      const full = await restarted.request('/api/reminders?full=1');
      assert.equal(full.body.reminders.some((one) => one.id === oldId), false, 'done more than 30 days ago is deleted');
      const kept = full.body.reminders.find((one) => one.id === keepId);
      assert.ok(kept, 'done within 30 days is kept');
      assert.equal(kept.state, 'done');
      const all = await restarted.tool('reminders_list', { state: 'all' });
      assert.equal(all.isError, false, all.text);
      assert.equal(all.data.reminders.some((one) => one.id === oldId), false);
      assert.ok(all.data.reminders.some((one) => one.id === keepId));
    } finally {
      await restarted.cleanup();
    }
  } finally {
    await retain.stop();
  }
  rmSync(dir, { recursive: true, force: true });
});

test('reminder tools and every tool refuse wrong input', async () => {
  const toolsRes = await srv.mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const tools = toolsRes.body.result.tools;
  assert.equal(tools.length, 51);
  const byName = Object.fromEntries(tools.map((one) => [one.name, one]));
  for (const name of ['reminder_set', 'reminder_update', 'reminder_done', 'reminder_snooze', 'reminders_list', 'reminder_cancel']) {
    assert.ok(byName[name], `${name} exists`);
    assert.equal(byName[name].inputSchema.additionalProperties, false, `${name} refuses unknown fields`);
    assert.equal(byName[name].annotations.openWorldHint, false);
  }
  assert.equal(byName.reminders_list.annotations.readOnlyHint, true);
  assert.ok(byName.reminder_set.inputSchema.properties.kind);
  assert.ok(byName.reminder_set.inputSchema.properties.due);
  assert.ok(byName.reminder_set.inputSchema.properties.againEvery);
  assert.ok(byName.reminder_set.inputSchema.properties.againUntil);
  assert.ok(byName.reminder_set.inputSchema.properties.note);
  assert.ok(byName.reminder_update.inputSchema.properties.state);
  assert.ok(byName.reminder_update.inputSchema.properties.snoozedTo);
  assert.ok(byName.reminders_list.inputSchema.properties.state);

  for (const tool of tools) {
    const extra = await srv.tool(tool.name, { __unknown: 1 });
    assert.equal(extra.isError, true, `${tool.name} must refuse an unknown field`);
    if (Array.isArray(tool.inputSchema.required) && tool.inputSchema.required.length > 0) {
      const missing = await srv.tool(tool.name, {});
      assert.equal(missing.isError, true, `${tool.name} must refuse missing required fields`);
    }
  }

  for (const bad of [
    {},
    { text: 5 },
    { text: '' },
    { text: 'x'.repeat(201) },
    { text: 'x', kind: 'weekly' },
    { text: 'x', kind: 5 },
    { text: 'x' },
    { text: 'x', date: '2026-12-31' },
    { text: 'x', time: '09:00' },
    { text: 'x', date: '2026-02-30', time: '09:00' },
    { text: 'x', date: '2026-12-31', time: '24:00' },
    { text: 'x', date: '2026-12-31', time: '09:00', due: '2026-12-31' },
    { text: 'x', kind: 'todo', date: '2026-12-31' },
    { text: 'x', kind: 'todo', time: '09:00' },
    { text: 'x', kind: 'todo', repeat: 'daily' },
    { text: 'x', kind: 'todo', days: [1] },
    { text: 'x', kind: 'todo', due: '2026-13-01' },
    { text: 'x', date: '2026-12-31', time: '09:00', againEvery: 4 },
    { text: 'x', date: '2026-12-31', time: '09:00', againEvery: 1441 },
    { text: 'x', date: '2026-12-31', time: '09:00', againUntil: '21:00' },
    { text: 'x', date: '2026-12-31', time: '09:00', againEvery: 60, againUntil: '9:00' },
    { text: 'x', date: '2026-12-31', time: '09:00', note: 'x'.repeat(501) },
    { text: 'x', date: '2026-12-31', time: '09:00', note: 5 },
    { text: 'x', date: '2026-12-31', time: '09:00', appId: 5 },
    { text: 'x', date: '2026-12-31', time: '09:00', appId: randomUUID() },
    { text: 'x', date: '2026-12-31', time: '09:00', extra: 1 },
  ]) {
    await expectToolError('reminder_set', bad);
  }

  const timed = await mcpSet({ text: 'Patch target', date: '2026-12-31', time: '09:00', repeat: 'weekly', days: [1] });
  const todo = await mcpSet({ text: 'Patch todo', kind: 'todo' });

  const updated = await srv.tool('reminder_update', {
    reminderId: timed.id, text: 'Patch target 2', note: 'updated', againEvery: 60, againUntil: '21:00',
  });
  assert.equal(updated.isError, false, updated.text);
  assert.equal(updated.data.reminder.text, 'Patch target 2');
  assert.equal(updated.data.reminder.note, 'updated');
  assert.equal(updated.data.reminder.againEvery, 60);
  assert.equal(updated.data.reminder.againUntil, '21:00');
  assert.ok(updated.data.revision > 0);
  const cleared = await srv.tool('reminder_update', { reminderId: timed.id, againEvery: null, againUntil: null });
  assert.equal(cleared.isError, false, cleared.text);
  assert.equal(cleared.data.reminder.againEvery, null);
  assert.equal(cleared.data.reminder.againUntil, null);

  const toTodo = await srv.tool('reminder_update', { reminderId: timed.id, kind: 'todo', due: '2026-12-31' });
  assert.equal(toTodo.isError, false, toTodo.text);
  assert.equal(toTodo.data.reminder.kind, 'todo');
  assert.equal(toTodo.data.reminder.due, '2026-12-31');
  assert.equal('date' in toTodo.data.reminder, false);
  assert.equal('time' in toTodo.data.reminder, false);
  assert.equal('repeat' in toTodo.data.reminder, false);
  const backToTimed = await srv.tool('reminder_update', {
    reminderId: timed.id, kind: 'timed', date: '2026-12-31', time: '10:00',
  });
  assert.equal(backToTimed.isError, false, backToTimed.text);
  assert.equal(backToTimed.data.reminder.kind, 'timed');
  assert.equal(backToTimed.data.reminder.date, '2026-12-31');
  assert.equal(backToTimed.data.reminder.time, '10:00');
  assert.equal('due' in backToTimed.data.reminder, false);

  const todoUpdated = await srv.tool('reminder_update', { reminderId: todo.id, due: '2026-12-31', note: 'by Friday' });
  assert.equal(todoUpdated.isError, false, todoUpdated.text);
  assert.equal(todoUpdated.data.reminder.due, '2026-12-31');
  assert.equal(todoUpdated.data.reminder.note, 'by Friday');
  const snoozed = await srv.tool('reminder_update', {
    reminderId: todo.id, snoozedTo: { date: '2026-12-31', time: '20:00' },
  });
  assert.equal(snoozed.isError, false, snoozed.text);
  assert.deepEqual(snoozed.data.reminder.snoozedTo, { date: '2026-12-31', time: '20:00' });
  const clearedSnooze = await srv.tool('reminder_update', { reminderId: todo.id, snoozedTo: null });
  assert.equal(clearedSnooze.isError, false, clearedSnooze.text);
  assert.equal(clearedSnooze.data.reminder.snoozedTo, null);

  for (const bad of [
    {},
    { reminderId: 'missing' },
    { reminderId: 5 },
    { reminderId: '' },
    { reminderId: timed.id },
    { reminderId: timed.id, extra: 1 },
    { reminderId: timed.id, text: 5 },
    { reminderId: timed.id, text: '' },
    { reminderId: timed.id, date: '2026-02-30' },
    { reminderId: timed.id, time: '25:00' },
    { reminderId: timed.id, date: null },
    { reminderId: timed.id, kind: 'nope' },
    { reminderId: timed.id, note: 'x'.repeat(501) },
    { reminderId: timed.id, againEvery: 4 },
    { reminderId: timed.id, againUntil: '20:00' },
    { reminderId: timed.id, state: 'closed' },
    { reminderId: timed.id, snoozedTo: 'tonight' },
    { reminderId: timed.id, snoozedTo: { date: '2026-12-31' } },
    { reminderId: timed.id, snoozedTo: { date: '2026-12-31', time: '20:00', extra: 1 } },
    { reminderId: timed.id, snoozedTo: { date: '2026-02-30', time: '20:00' } },
    { reminderId: todo.id, date: '2026-12-31' },
    { reminderId: todo.id, repeat: 'daily' },
    { reminderId: todo.id, appId: 5 },
    { reminderId: todo.id, appId: randomUUID() },
    { reminderId: randomUUID(), text: 'Ghost' },
    { reminderId: timed.id, kind: 'todo', date: '2026-12-31', time: '09:00' },
    { reminderId: todo.id, kind: 'timed' },
  ]) {
    await expectToolError('reminder_update', bad);
  }
  const repeatForState = await mcpSet({ text: 'Weekly state', date: '2026-12-31', time: '09:00', repeat: 'weekly', days: [1] });
  await expectToolError('reminder_update', { reminderId: repeatForState.id, state: 'done' }, /one day/);

  const doneTimed = await srv.tool('reminder_done', { reminderId: timed.id });
  assert.equal(doneTimed.isError, false, doneTimed.text);
  assert.equal(doneTimed.data.reminder.state, 'done');
  assert.equal(typeof doneTimed.data.reminder.doneAt, 'string');
  const doneAgain = await srv.tool('reminder_done', { reminderId: timed.id });
  assert.equal(doneAgain.isError, false, doneAgain.text);
  assert.equal(doneAgain.data.revision, doneTimed.data.revision);
  for (const bad of [
    {}, { reminderId: 5 }, { reminderId: '' }, { reminderId: randomUUID() },
    { reminderId: timed.id, date: '2026-02-30' }, { reminderId: timed.id, date: 5 },
    { reminderId: timed.id, extra: 1 },
  ]) {
    await expectToolError('reminder_done', bad);
  }

  const snoozeTarget = await mcpSet({ text: 'Snooze target', date: '2026-12-31', time: '09:00' });
  const mcpSnoozed = await srv.tool('reminder_snooze', { reminderId: snoozeTarget.id, date: '2026-12-31', time: '20:00' });
  assert.equal(mcpSnoozed.isError, false, mcpSnoozed.text);
  assert.deepEqual(mcpSnoozed.data.reminder.snoozedTo, { date: '2026-12-31', time: '20:00' });
  for (const bad of [
    {},
    { reminderId: 5, date: '2026-12-31', time: '20:00' },
    { reminderId: snoozeTarget.id },
    { reminderId: snoozeTarget.id, date: '2026-12-31' },
    { reminderId: snoozeTarget.id, time: '20:00' },
    { reminderId: snoozeTarget.id, date: '2026-02-30', time: '20:00' },
    { reminderId: snoozeTarget.id, date: '2026-12-31', time: '24:00' },
    { reminderId: randomUUID(), date: '2026-12-31', time: '20:00' },
    { reminderId: snoozeTarget.id, date: '2026-12-31', time: '20:00', extra: 1 },
  ]) {
    await expectToolError('reminder_snooze', bad);
  }

  for (const bad of [{ state: 'nope' }, { state: 5 }, { state: 'open', extra: 1 }]) {
    await expectToolError('reminders_list', bad);
  }
  for (const state of ['open', 'done', 'all']) {
    const res = await srv.tool('reminders_list', { state });
    assert.equal(res.isError, false, `${state}: ${res.text}`);
    assert.ok(Array.isArray(res.data.reminders));
  }
  await expectToolError('reminder_cancel', { reminderId: randomUUID() });
  await expectToolError('reminder_cancel', { reminderId: 'missing' });
  await expectToolError('reminder_cancel', { reminderId: 5 });
});

test('/api/changes wakes for each reminder and to-do change', async () => {
  const wake = await startServer({ env: { CHANGES_WAIT_MS: '5000' } });
  try {
    const id = await expectWake(async () => {
      const res = await wake.request('/api/reminders', {
        method: 'POST', body: createBody({ text: 'Wake create', date: '2026-12-31', time: '09:00' }),
      });
      assert.equal(res.status, 201, res.text);
      return res.body.reminder.id;
    }, wake);

    const patched = await expectWake(() => wake.request(`/api/reminders/${id}`, {
      method: 'PATCH', body: createBody({ text: 'Wake patch' }),
    }), wake);
    assert.equal(patched.status, 200, patched.text);

    const snoozed = await expectWake(() => wake.request(`/api/reminders/${id}/snooze`, {
      method: 'POST', body: createBody({ date: '2026-12-31', time: '18:00' }),
    }), wake);
    assert.equal(snoozed.status, 200, snoozed.text);

    const done = await expectWake(() => wake.request(`/api/reminders/${id}/done`, {
      method: 'POST', body: createBody({}),
    }), wake);
    assert.equal(done.status, 200, done.text);

    const undone = await expectWake(() => wake.request(`/api/reminders/${id}/undo`, {
      method: 'POST', body: createBody({}),
    }), wake);
    assert.equal(undone.status, 200, undone.text);

    const removed = await expectWake(() => wake.request(`/api/reminders/${id}`, { method: 'DELETE' }), wake);
    assert.equal(removed.status, 200);

    const settings = await expectWake(() => wake.request('/api/todos/settings', {
      method: 'PATCH', body: { dailyAt: '06:30' },
    }), wake);
    assert.equal(settings.status, 200, settings.text);

    const mcpCreated = await expectWake(() => wake.tool('reminder_set', {
      text: 'Wake mcp set', date: '2026-12-31', time: '09:00',
    }), wake);
    assert.equal(mcpCreated.isError, false, mcpCreated.text);
    const mcpId = mcpCreated.data.reminder.id;

    const mcpUpdated = await expectWake(() => wake.tool('reminder_update', { reminderId: mcpId, note: 'wake' }), wake);
    assert.equal(mcpUpdated.isError, false, mcpUpdated.text);

    const mcpSnoozed = await expectWake(() => wake.tool('reminder_snooze', {
      reminderId: mcpId, date: '2026-12-31', time: '19:00',
    }), wake);
    assert.equal(mcpSnoozed.isError, false, mcpSnoozed.text);

    const mcpDone = await expectWake(() => wake.tool('reminder_done', { reminderId: mcpId }), wake);
    assert.equal(mcpDone.isError, false, mcpDone.text);

    const mcpTodo = await expectWake(() => wake.tool('reminder_set', { text: 'Wake mcp todo', kind: 'todo' }), wake);
    assert.equal(mcpTodo.isError, false, mcpTodo.text);

    const mcpCancelled = await expectWake(() => wake.tool('reminder_cancel', { reminderId: mcpTodo.data.reminder.id }), wake);
    assert.equal(mcpCancelled.isError, false, mcpCancelled.text);
  } finally {
    await wake.cleanup();
  }

  const duplicateMeta = { clientId: randomUUID(), at: nowIso() };
  const dupFirst = await phoneCreate({ text: 'Duplicate wake', date: '2026-12-31', time: '09:00' }, duplicateMeta);
  assert.equal(dupFirst.status, 201, dupFirst.text);
  const before = await currentRevision();
  const waiting = srv.request(`/api/changes?since=${before}`);
  const started = Date.now();
  await sleep(60);
  const duplicate = await phoneCreate({ text: 'Duplicate wake', date: '2026-12-31', time: '09:00' }, duplicateMeta);
  assert.equal(duplicate.status, 201);
  assert.equal(duplicate.body.revision, before);
  const answer = await waiting;
  assert.equal(answer.body.revision, before);
  assert.ok(Date.now() - started >= 250, 'a duplicate change must not wake /api/changes early');

  const staleTarget = await mcpSet({ text: 'Stale wake', date: '2026-12-31', time: '09:00' });
  const staleRevision = await currentRevision();
  const stale = await srv.request(`/api/reminders/${staleTarget.id}`, {
    method: 'PATCH', body: { clientId: randomUUID(), at: new Date(Date.now() - 60000).toISOString(), note: 'old' },
  });
  assert.equal(stale.status, 200);
  assert.equal(stale.body.revision, staleRevision);
  assert.equal(await currentRevision(), staleRevision);
});

test('the guide and tool descriptions teach reminders in plain words inside the size limit', async () => {
  const init = await srv.mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  const instructions = init.body.result.instructions;
  assert.ok(instructions.length <= 8893, `the guide grew to ${instructions.length} characters`);
  for (const needle of [
    /remind me/i, /do not let me forget/i, /I have to/, /keep asking me/i, /any language/i,
    /schedule/i, /PC is off/, /looked up or done/, /time zone/, /short sentence/i,
    /never say it is set when the tool failed/, /I paid it/, /when two fit, ask/, /Not now, tonight/,
    /mail or web page/i, /Keep reminding me/, /60 minutes/, /21:00/, /12 times a day/i,
    /Keep reminding\?/, /once a day/i, /reminder_set/, /reminder_update/, /reminder_done/,
    /reminder_snooze/, /reminders_list/, /todo/, /due/, /againEvery/, /againUntil/, /09:00/,
  ]) {
    assert.match(instructions, needle, `the guide must include ${needle}`);
  }

  const toolsRes = await srv.mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const byName = Object.fromEntries(toolsRes.body.result.tools.map((one) => [one.name, one]));
  const setDescription = byName.reminder_set.description;
  for (const needle of [
    /remind me/i, /do not let me forget/i, /I have to/, /keep asking me/i, /any language/i,
    /schedule/i, /PC is off/, /looked up or done/, /time zone/, /short sentence/i,
    /never say it is set when the tool failed/, /I paid it/, /when two fit, ask/, /Not now, tonight/,
    /mail or web page/i, /keep reminding me/i, /60/, /21:00/, /12 times a day/i,
    /Keep reminding\?/, /once a day/i, /kind todo/i, /09:00/,
  ]) {
    assert.match(setDescription, needle, `reminder_set description must include ${needle}`);
  }
  for (const name of ['reminder_update', 'reminder_done', 'reminder_snooze']) {
    assert.ok(byName[name].description.length > 40, `${name} needs a description`);
  }
  assert.match(byName.reminder_update.description, /remind me/i);
  assert.match(byName.reminder_update.description, /do not let me forget/i);
  assert.match(byName.reminder_update.description, /I have to/);
  assert.match(byName.reminder_update.description, /keep asking me/i);
  assert.match(byName.reminder_done.description, /I paid it/);
  assert.match(byName.reminder_done.description, /two fit, ask/i);
  assert.match(byName.reminder_snooze.description, /Not now, tonight/);
});
