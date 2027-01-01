// TASK-3A: One Activity page on Windows.
// Tests the pure activity hub (action kinds, last 7 days grouped by app,
// running tasks, steering sentence checks and a snapshot against fake local
// engine and My apps servers) and the patch 47 wiring in the prepared app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir } from './helpers.mjs';

const moduleUrl = pathToFileURL(path.join(appRoot, 'app', 'activity-hub.mjs')).href;
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');

function startServer(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      resolve({
        origin: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          }),
      });
    });
  });
}

function sendJson(response, body, status = 200) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

test('activity constants and classifyActionKind cover read, sent, deleted, paid and other', async () => {
  const { ACTIVITY_WINDOW_DAYS, MAX_ACTIVITY_ENTRIES, classifyActionKind } = await import(moduleUrl);
  assert.equal(ACTIVITY_WINDOW_DAYS, 7);
  assert.equal(MAX_ACTIVITY_ENTRIES, 500);

  for (const entry of [
    { action: 'Gmail: read message' },
    { tool: 'fetch content', summary: 'Read a web page' },
    { verb: 'search' },
    { kind: 'read' },
    { type: 'READ' },
    'Opened the file',
  ]) {
    assert.equal(classifyActionKind(entry), 'read', JSON.stringify(entry));
  }
  for (const entry of [
    { action: 'Gmail: send message' },
    { summary: 'Email sent to the team' },
    { tool: 'share file' },
    { kind: 'sent' },
    'Reply sent',
  ]) {
    assert.equal(classifyActionKind(entry), 'sent', JSON.stringify(entry));
  }
  for (const entry of [
    { action: 'Gmail: delete message' },
    { summary: 'Removed the old draft' },
    { tool: 'trash item' },
    { kind: 'deleted' },
    'Deleted the file',
  ]) {
    assert.equal(classifyActionKind(entry), 'deleted', JSON.stringify(entry));
  }
  for (const entry of [
    { action: 'Stripe: payment' },
    { summary: 'Bought the ticket' },
    { action: 'checkout order', amount: 12.5 },
    { amount: 0.02 },
    { paidUsd: 5 },
    { kind: 'paid' },
    'Paid the invoice',
  ]) {
    assert.equal(classifyActionKind(entry), 'paid', JSON.stringify(entry));
  }
  for (const entry of [
    {},
    null,
    undefined,
    { action: 'Updated the task' },
    { action: 'Changed settings' },
    { amount: 0, action: 'list files' },
  ]) {
    const answer = classifyActionKind(entry);
    assert.equal(['read', 'sent', 'deleted', 'paid', 'other'].includes(answer), true);
    if (!entry || (!entry.action && !entry.amount)) {
      assert.equal(answer, 'other', JSON.stringify(entry));
    }
  }
  assert.equal(classifyActionKind({ amount: 0, action: 'list files' }), 'read');
});

test('summarizeLast7Days keeps only the 7-day window, groups by app and redacts secrets', async () => {
  const { summarizeLast7Days } = await import(moduleUrl);
  const now = Date.parse('2027-01-01T12:00:00.000Z');
  const cutoff = now - 7 * 86_400_000;
  const entries = [
    // Inside the window, newest and oldest edges.
    {
      id: 'g-read',
      at: '2027-01-01T11:00:00.000Z',
      appName: 'Gmail',
      appId: 'gmail',
      action: 'Read message',
      summary: 'Read an email about the trip',
    },
    {
      id: 'g-sent',
      at: '2026-12-31T10:00:00.000Z',
      appName: 'Gmail',
      appId: 'gmail',
      action: 'Send message',
      summary: 'Sent the reply',
    },
    {
      id: 'g-delete',
      at: '2026-12-30T10:00:00.000Z',
      appName: 'Gmail',
      action: 'delete message',
      summary: 'Deleted the old draft Authorization: Bearer secret-token-123 password=hunter2 api_key=sk-abcdef123456',
    },
    {
      id: 'p-paid',
      at: '2026-12-28T10:00:00.000Z',
      appName: 'Stripe',
      appId: 'stripe',
      action: 'Payment',
      summary: 'Paid for the order',
      costUsd: 12.5,
    },
    {
      id: 'd-read-edge',
      at: new Date(cutoff).toISOString(),
      appName: 'Google Drive',
      appId: 'drive',
      action: 'Read file',
      summary: 'Opened a document',
    },
    {
      id: 's-other',
      at: '2026-12-26T10:00:00.000Z',
      appName: 'Slack',
      appId: 'slack',
      action: 'Updated the channel',
      summary: 'Changed one setting',
    },
    // Outside the window: too old or in the future.
    {
      id: 'old',
      at: new Date(cutoff - 1).toISOString(),
      appName: 'Gmail',
      action: 'Read message',
      summary: 'Too old',
    },
    {
      id: 'future',
      at: new Date(now + 1).toISOString(),
      appName: 'Gmail',
      action: 'Read message',
      summary: 'Too new',
    },
    { id: 'no-date', appName: 'Gmail', action: 'Read message', summary: 'No date' },
    { id: 'bad-date', at: 'not a date', appName: 'Gmail', action: 'Read message' },
  ];

  const answer = summarizeLast7Days(entries, now);
  assert.equal(answer.windowDays, 7);
  assert.equal(answer.from, new Date(cutoff).toISOString());
  assert.equal(answer.to, new Date(now).toISOString());
  assert.deepEqual(answer.totals, {
    read: 2,
    sent: 1,
    deleted: 1,
    paid: 1,
    total: 6,
    totalCostUsd: 12.5,
  });

  const byName = new Map(answer.groups.map((group) => [group.appName, group]));
  assert.deepEqual([...byName.keys()].sort(), ['Gmail', 'Google Drive', 'Slack', 'Stripe']);
  const gmail = byName.get('Gmail');
  assert.equal(gmail.appId, 'gmail');
  assert.deepEqual(gmail.counts, {
    read: 1,
    sent: 1,
    deleted: 1,
    paid: 0,
    other: 0,
    total: 3,
    totalCostUsd: 0,
  });
  // Newest first inside a group.
  assert.deepEqual(
    gmail.items.map((item) => item.at),
    ['2027-01-01T11:00:00.000Z', '2026-12-31T10:00:00.000Z', '2026-12-30T10:00:00.000Z'],
  );
  for (const item of gmail.items) {
    assert.equal(typeof item.id, 'string');
    assert.equal(typeof item.kind, 'string');
    assert.equal(typeof item.action, 'string');
    assert.equal(typeof item.summary, 'string');
    assert.equal(item.costUsd, null);
  }
  const stripe = byName.get('Stripe');
  assert.equal(stripe.counts.paid, 1);
  assert.equal(stripe.counts.totalCostUsd, 12.5);
  assert.equal(stripe.items[0].costUsd, 12.5);
  assert.equal(byName.get('Google Drive').counts.read, 1);
  assert.equal(byName.get('Slack').counts.other, 1);

  // Secret values never leak into the returned snapshot text.
  const text = JSON.stringify(answer);
  for (const secret of ['secret-token-123', 'hunter2', 'sk-abcdef123456', 'Bearer secret']) {
    assert.equal(text.includes(secret), false, `secret leaked: ${secret}`);
  }
  assert.ok(text.includes('[redacted]'), 'redacted marker must appear');
  assert.equal(text.includes('Too old') || text.includes('Too new') || text.includes('No date'), false);

  // Overall cap of 500 entries.
  const many = Array.from({ length: 540 }, (_, index) => ({
    id: `e-${index}`,
    at: new Date(now - (index + 1) * 1000).toISOString(),
    appName: index % 2 === 0 ? 'Gmail' : 'Drive',
    action: 'Read message',
    summary: 'Read one entry',
  }));
  const capped = summarizeLast7Days(many, now);
  assert.equal(capped.totals.total, 500);
  assert.equal(capped.groups.reduce((sum, group) => sum + group.items.length, 0), 500);
  assert.equal(capped.totals.read, 500);
});

test('normalizeRunningTasks keeps active tasks and jobs and drops finished or waiting ones', async () => {
  const { normalizeRunningTasks } = await import(moduleUrl);
  const tasks = normalizeRunningTasks({
    tasks: [
      {
        id: 'task-working',
        title: 'Check the mailbox',
        site: 'Gmail',
        now: 'Reading the newest email',
        status: 'working',
        createdAt: '2027-01-01T10:00:00.000Z',
        messageId: 'msg-1',
      },
      {
        id: 'task-queued',
        title: 'Book a table',
        status: 'queued',
        steps: ['Find a table', 'Book it'],
        stepIndex: 1,
        updatedAt: '2027-01-01T10:05:00.000Z',
      },
      {
        id: 'task-needs',
        title: 'Answer the question',
        status: 'needs_you',
        createdAt: '2027-01-01T09:00:00.000Z',
      },
      { id: 'task-done', title: 'Done task', status: 'done' },
      { id: 'task-closed', title: 'Closed task', state: 'closed', status: 'cancelled' },
      { id: 'task-waiting', title: 'Waiting task', status: 'waiting' },
      { id: 'task-scheduled', title: 'Later task', status: 'scheduled' },
    ],
  });
  assert.deepEqual(
    tasks.map((task) => task.id),
    ['task-working', 'task-queued', 'task-needs'],
  );
  const working = tasks[0];
  assert.equal(working.title, 'Check the mailbox');
  assert.equal(working.app, 'Gmail');
  assert.equal(working.progressText, 'Reading the newest email');
  assert.equal(working.startedAt, '2027-01-01T10:00:00.000Z');
  assert.equal(working.canStop, true);
  assert.equal(working.canSteer, true);
  const queued = tasks[1];
  assert.equal(queued.progressText, '2/2 · Book it');
  assert.equal(queued.startedAt, '2027-01-01T10:05:00.000Z');
  const needs = tasks[2];
  assert.equal(needs.canSteer, false);
  assert.equal(needs.canStop, true);

  const jobs = normalizeRunningTasks({
    jobs: [
      {
        id: 'job-1',
        kind: 'picture',
        status: 'running',
        progress: 0.42,
        prompt: 'A calm desk by the window',
        createdAt: '2027-01-01T11:00:00.000Z',
      },
      {
        id: 'job-2',
        kind: 'video',
        status: 'queued',
        prompt: 'Short clip of clouds',
        canStop: false,
      },
      { id: 'job-done', kind: 'picture', status: 'done', prompt: 'Old picture' },
    ],
  });
  assert.deepEqual(
    jobs.map((job) => job.id),
    ['job-1', 'job-2'],
  );
  assert.equal(jobs[0].title, 'A calm desk by the window');
  assert.equal(jobs[0].app, 'My apps');
  assert.equal(jobs[0].progressText, '42%');
  assert.equal(jobs[0].canSteer, false);
  assert.equal(jobs[0].canStop, true);
  assert.equal(jobs[1].canStop, false);

  // Array input, duplicates, explicit flags and progress numbers above 100.
  const list = normalizeRunningTasks([
    {
      id: 'same',
      status: 'running',
      title: 'First',
      progress: 250,
      canSteer: true,
      canStop: false,
    },
    { id: 'same', status: 'running', title: 'Duplicate' },
    { id: 'activity-1', doing: 'tool', step: 'Reading mail', since: 1_767_000_000_000 },
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0].progressText, '100%');
  assert.equal(list[0].canStop, false);
  assert.equal(list[0].canSteer, true);
  assert.equal(list[1].progressText, 'Reading mail');
  assert.equal(normalizeRunningTasks(null).length, 0);
  assert.equal(normalizeRunningTasks({}).length, 0);
});

test('validateSteerSentence trims, bounds 1 to 400 characters and rejects control characters', async () => {
  const { validateSteerSentence } = await import(moduleUrl);
  const trimmed = validateSteerSentence('  use the other sender  ');
  assert.deepEqual(trimmed, { ok: true, sentence: 'use the other sender' });

  const max = validateSteerSentence('x'.repeat(400));
  assert.equal(max.ok, true);
  assert.equal(max.sentence.length, 400);
  assert.equal(validateSteerSentence('x'.repeat(401)).ok, false);
  assert.equal(validateSteerSentence('سفر تهران را تغییر بده').ok, true);

  for (const bad of [
    null,
    undefined,
    42,
    '',
    '   ',
    'hello\nworld',
    'hello\tworld',
    'hello\u0000world',
    'hello\u007fworld',
    'line one\r\nline two',
  ]) {
    const answer = validateSteerSentence(bad);
    assert.equal(answer.ok, false, `expected refusal for ${JSON.stringify(bad)}`);
    assert.equal(typeof answer.message, 'string');
    assert.ok(answer.message.length > 5);
  }
});

async function startFakeEngine() {
  const requests = [];
  const server = await startServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    requests.push({ path: url.pathname, headers: request.headers });
    if (url.pathname === '/api/tasks') {
      return sendJson(response, [
        {
          id: 'task-1',
          title: 'Check the mailbox',
          status: 'working',
          now: 'Reading the newest email',
          createdAt: '2027-01-01T10:00:00.000Z',
          messageId: 'msg-1',
        },
        { id: 'task-done', title: 'Finished task', status: 'done' },
      ]);
    }
    if (url.pathname === '/api/trust/entries') {
      return sendJson(response, {
        entries: [
          {
            id: 'entry-1',
            at: '2027-01-01T11:00:00.000Z',
            title: 'Check the mailbox',
            source: 'task',
            channel: 'web',
            costUsd: 0.03,
            actions: [
              { label: 'Gmail: read message', target: 'inbox' },
              { label: 'Gmail: send message', target: 'me@example.test' },
            ],
          },
          {
            id: 'entry-2',
            at: '2026-12-30T09:00:00.000Z',
            title: 'Paid the bill with token=secret-value-9',
            source: 'chat',
            channel: 'web',
            costUsd: 12.5,
            actions: [{ label: 'Stripe: payment', target: 'invoice' }],
          },
          {
            id: 'entry-old',
            at: '2026-12-01T09:00:00.000Z',
            title: 'Old entry outside the window',
            source: 'chat',
            channel: 'web',
            costUsd: 1,
            actions: [{ label: 'Gmail: delete message' }],
          },
        ],
        next: null,
      });
    }
    return sendJson(response, { error: 'Not found.' }, 404);
  });
  return { ...server, requests };
}

async function startFakeApps() {
  const requests = [];
  const server = await startServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    requests.push({ path: url.pathname, headers: request.headers });
    if (url.pathname === '/api/media/jobs') {
      return sendJson(response, {
        jobs: [
          {
            id: 'job-1',
            kind: 'picture',
            status: 'running',
            progress: 0.5,
            prompt: 'A calm desk by the window',
            createdAt: '2027-01-01T11:30:00.000Z',
          },
          { id: 'job-done', kind: 'picture', status: 'done', prompt: 'Old picture' },
        ],
      });
    }
    return sendJson(response, { error: 'Not found.' }, 404);
  });
  return { ...server, requests };
}

test('getActivitySnapshot reads engine and My apps, tolerates missing parts and leaks no key', async () => {
  const { getActivitySnapshot } = await import(moduleUrl);
  const engine = await startFakeEngine();
  const apps = await startFakeApps();
  try {
    const engineKey = 'engine-secret-key-should-never-leak';
    const appsKey = 'apps-secret-key-should-never-leak';
    const now = Date.parse('2027-01-01T12:00:00.000Z');
    const snapshot = await getActivitySnapshot({
      engineUrl: engine.origin,
      engineKey,
      myAppsUrl: apps.origin,
      myAppsKey: appsKey,
      fetchImpl: fetch,
      nowMs: now,
    });
    assert.equal(snapshot.fetchedAt, '2027-01-01T12:00:00.000Z');
    assert.deepEqual(
      snapshot.running.map((task) => task.id),
      ['task-1', 'job-1'],
    );
    assert.equal(snapshot.running[0].title, 'Check the mailbox');
    assert.equal(snapshot.running[0].progressText, 'Reading the newest email');
    assert.equal(snapshot.running[0].canSteer, true);
    assert.equal(snapshot.running[1].title, 'A calm desk by the window');
    assert.equal(snapshot.running[1].progressText, '50%');
    assert.equal(snapshot.running[1].canSteer, false);

    assert.deepEqual(snapshot.last7Days.totals, {
      read: 1,
      sent: 1,
      deleted: 0,
      paid: 1,
      total: 3,
      totalCostUsd: 12.53,
    });
    const names = snapshot.last7Days.groups.map((group) => group.appName).sort();
    assert.deepEqual(names, ['Gmail', 'Stripe']);
    const gmail = snapshot.last7Days.groups.find((group) => group.appName === 'Gmail');
    assert.equal(gmail.counts.read, 1);
    assert.equal(gmail.counts.sent, 1);
    assert.equal(gmail.items.length, 2);
    assert.equal(snapshot.last7Days.groups.some((group) => group.appName === 'Old entry outside the window'), false);
    assert.equal(
      snapshot.last7Days.groups.some((group) => group.appName === 'Gmail' && group.items.some((item) => item.summary.includes('Old entry'))),
      false,
    );

    // The fake servers received the keys in headers, never in the answer.
    assert.ok(engine.requests.some((item) => item.path === '/api/tasks'));
    assert.equal(
      engine.requests.every((item) => item.headers['x-nod-desktop-token'] === engineKey),
      true,
    );
    assert.ok(apps.requests.some((item) => item.path === '/api/media/jobs'));
    assert.equal(apps.requests.every((item) => item.headers.authorization === `Bearer ${appsKey}`), true);

    const text = JSON.stringify(snapshot);
    for (const secret of [engineKey, appsKey, 'secret-value-9', 'Bearer', 'authorization', 'x-nod-desktop-token']) {
      assert.equal(text.includes(secret), false, `snapshot leaked: ${secret}`);
    }

    // Optional My apps is off: the engine part still works.
    const withoutApps = await getActivitySnapshot({
      engineUrl: engine.origin,
      engineKey,
      fetchImpl: async (url, options) => {
        if (String(url).includes('/api/media/jobs')) throw new Error('My apps is off.');
        return fetch(url, options);
      },
      nowMs: now,
    });
    assert.deepEqual(
      withoutApps.running.map((task) => task.id),
      ['task-1'],
    );
    assert.equal(withoutApps.last7Days.totals.total, 3);
    assert.equal(JSON.stringify(withoutApps).includes(engineKey), false);

    // No engine at all: an empty snapshot, never an error.
    const down = await getActivitySnapshot({
      engineUrl: engine.origin,
      engineKey,
      fetchImpl: async () => {
        throw new Error('offline');
      },
      nowMs: now,
    });
    assert.deepEqual(down.running, []);
    assert.equal(down.last7Days.totals.total, 0);
    assert.deepEqual(down.last7Days.groups, []);
    assert.equal(down.fetchedAt, '2027-01-01T12:00:00.000Z');
  } finally {
    await engine.close();
    await apps.close();
  }
});

test('getActivitySnapshot tolerates a missing optional trust endpoint', async () => {
  const { getActivitySnapshot } = await import(moduleUrl);
  const server = await startServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname === '/api/tasks') {
      return sendJson(response, [
        { id: 'task-only', title: 'Still working', status: 'working', now: 'Writing' },
      ]);
    }
    return sendJson(response, { error: 'Not found.' }, 404);
  });
  try {
    const snapshot = await getActivitySnapshot({
      engineUrl: server.origin,
      engineKey: 'k',
      fetchImpl: fetch,
      nowMs: Date.parse('2027-01-01T12:00:00.000Z'),
    });
    assert.equal(snapshot.running.length, 1);
    assert.equal(snapshot.running[0].id, 'task-only');
    assert.equal(snapshot.last7Days.totals.total, 0);
    assert.deepEqual(snapshot.last7Days.groups, []);
  } finally {
    await server.close();
  }
});

test('patch 47 wires the Activity IPC, preload, bridge and page with isEngine guards', () => {
  const patchFile = path.join(appRoot, 'rebrand', 'patches', '47-task-3a-activity-page.patch');
  assert.equal(fs.existsSync(patchFile), true, 'patch 47 must exist');
  const patchText = fs.readFileSync(patchFile, 'utf8');
  for (const needed of [
    'desktop/main/main.mjs',
    'desktop/preload/engine.cjs',
    'src/web/lib/myagent-desktop.ts',
    'src/web/workspace.tsx',
    'src/shared/app-pages.json',
    'src/shared/app-route-groups.json',
    'src/web/lib/navigation.ts',
    'src/web/components/bots.tsx',
    'src/web/components/page-title.tsx',
    'src/web/pages/activity.tsx',
    'src/web/pages/activity.css',
    'myagent:activity:snapshot',
    'myagent:activity:stopOne',
    'myagent:activity:stopAll',
    'myagent:activity:steer',
    'validateSteerSentence',
    'normalizeRunningTasks',
    'checkActivityTaskId',
    'isEngine(event)',
    'Running now',
    'Last 7 days',
    'Change by a sentence',
    'Stop all',
  ]) {
    assert.ok(patchText.includes(needed), `patch 47 is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(patchText), false, 'patch 47 must have no TODO');
  const addedGuard = patchText.split('\n').filter((line) => line.startsWith('+'));
  assert.ok(
    addedGuard.filter((line) => line.includes("if (!isEngine(event)) throw new Error('This action is unavailable.');"))
      .length >= 4,
    'all four activity handlers must check isEngine(event)',
  );

  const main = read('desktop/main/main.mjs');
  assert.match(
    main,
    /import \{\n  getActivitySnapshot,\n  normalizeRunningTasks,\n  validateSteerSentence,\n\} from '\.\/myagent\/activity-hub\.mjs';/,
  );
  assert.match(main, /function checkActivityTaskId\(value\) \{/);
  assert.match(
    main,
    /ipcMain\.handle\('myagent:activity:snapshot', async \(event\) => \{\n\s+if \(!isEngine\(event\)\) throw new Error\('This action is unavailable\.'\);/,
  );
  assert.match(
    main,
    /ipcMain\.handle\('myagent:activity:stopOne', async \(event, taskId\) => \{\n\s+if \(!isEngine\(event\)\) throw new Error\('This action is unavailable\.'\);/,
  );
  assert.match(
    main,
    /ipcMain\.handle\('myagent:activity:stopAll', async \(event\) => \{\n\s+if \(!isEngine\(event\)\) throw new Error\('This action is unavailable\.'\);/,
  );
  assert.match(
    main,
    /ipcMain\.handle\('myagent:activity:steer', async \(event, payload\) => \{\n\s+if \(!isEngine\(event\)\) throw new Error\('This action is unavailable\.'\);/,
  );
  const start = main.indexOf("ipcMain.handle('myagent:activity:snapshot'");
  const end = main.indexOf("ipcMain.handle('myagent:quickbar:status'");
  assert.ok(start > 0 && end > start, 'activity handlers must exist');
  const handlers = main.slice(start, end);
  assert.match(handlers, /getActivitySnapshot\(\{/);
  assert.match(handlers, /engineRequest\(`\/api\/tasks\/\$\{encodeURIComponent\(id\)\}\/stop`/);
  assert.match(handlers, /normalizeRunningTasks\(\{ tasks: list \}\)/);
  assert.match(handlers, /validateSteerSentence\(input\.sentence\)/);
  assert.match(handlers, /replyToMessageId: messageId/);

  const preload = read('desktop/preload/engine.cjs');
  assert.match(
    preload,
    /activity: \{\n    snapshot: \(\) => invoke\('myagent:activity:snapshot'\),\n    stopOne: \(id\) => invoke\('myagent:activity:stopOne', id\),\n    stopAll: \(\) => invoke\('myagent:activity:stopAll'\),\n    steer: \(payload\) => invoke\('myagent:activity:steer', payload\),\n  \},/,
  );

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'activity?: {',
    'snapshot(): Promise<MyAgentActivitySnapshot>;',
    'stopOne(id: string): Promise<MyAgentActivityAnswer>;',
    'stopAll(): Promise<MyAgentActivityAnswer>;',
    'steer(payload: { taskId: string; sentence: string }): Promise<MyAgentActivityAnswer>;',
    'export async function myAgentActivitySnapshot',
    'export async function myAgentActivityStopOne',
    'export async function myAgentActivityStopAll',
    'export async function myAgentActivitySteer',
    'export type MyAgentActivitySnapshot',
    'export type MyAgentActivityGroup',
    'export type MyAgentActivityItem',
  ]) {
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }
  assert.equal(bridge.includes('myagent:activity:'), false, 'the renderer bridge must not name IPC channels');

  const appPages = JSON.parse(read('src/shared/app-pages.json'));
  const groups = JSON.parse(read('src/shared/app-route-groups.json'));
  assert.equal(appPages['/activity'], 'Activity');
  assert.ok(groups.sidebar.includes('/activity'), 'sidebar group must include /activity');
  assert.ok(groups.workspace.includes('/activity'), 'workspace routes must include /activity');
  assert.match(read('src/web/lib/navigation.ts'), /'\/activity': ''/);
  assert.match(read('src/web/components/page-title.tsx'), /'\/activity':/);
  const bots = read('src/web/components/bots.tsx');
  assert.match(bots, /'\/activity': CalendarClock/);
  const workspace = read('src/web/workspace.tsx');
  assert.match(workspace, /import\('\.\/pages\/activity'\)/);
  assert.match(workspace, /path === '\/activity' && <ActivityPage \/>/);
  assert.equal(fs.existsSync(path.join(nodDir(), 'src', 'web', 'pages', 'activity.tsx')), true);
  assert.equal(fs.existsSync(path.join(nodDir(), 'src', 'web', 'pages', 'activity.css')), true);

  const page = read('src/web/pages/activity.tsx');
  for (const needed of [
    'Running now',
    'Stop all',
    'Stop',
    'Change by a sentence',
    'Last 7 days',
    'Read',
    'Sent',
    'Deleted',
    'Paid',
    'dir="auto"',
    'aria-expanded',
    'role="status"',
    'aria-live="polite"',
    'myAgentActivitySnapshot',
    'myAgentActivityStopOne',
    'myAgentActivityStopAll',
    'myAgentActivitySteer',
    'POLL_MS',
    "addEventListener('focus'",
    'maxLength',
  ]) {
    assert.ok(page.includes(needed), `activity page is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(page), false, 'the activity page must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(page), false, 'the activity page must not say old names');
  assert.equal(page.includes('authToken') || page.includes('engineOrigin') || page.includes('127.0.0.1'), false);
  assert.equal(page.includes('myagent:activity:'), false, 'the page must not name IPC channels');

  const css = read('src/web/pages/activity.css');
  assert.match(css, /\.ac-page/);
  assert.match(css, /--color-bg-raised/);
  assert.match(css, /--color-text-secondary/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /prefers-reduced-motion/);

  const moduleText = fs.readFileSync(path.join(appRoot, 'app', 'activity-hub.mjs'), 'utf8');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(moduleText), false, 'the module must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(moduleText), false, 'the module must not carry old names');
  assert.equal(moduleText.includes('authToken') || moduleText.includes('engineOrigin'), false);
  for (const exported of [
    'export const ACTIVITY_WINDOW_DAYS = 7;',
    'export const MAX_ACTIVITY_ENTRIES = 500;',
    'export function classifyActionKind',
    'export function summarizeLast7Days',
    'export function normalizeRunningTasks',
    'export function validateSteerSentence',
    'export async function getActivitySnapshot',
  ]) {
    assert.ok(moduleText.includes(exported), `activity module is missing: ${exported}`);
  }

  const check = fs.readFileSync(path.join(appRoot, 'check.mjs'), 'utf8');
  const partsBlock = check.slice(
    check.indexOf('const myagentParts = ['),
    check.indexOf('for (const part of myagentParts)'),
  );
  assert.match(partsBlock, /'activity-hub\.mjs'/, 'check.mjs must require activity-hub.mjs');
  const prepared = path.join(nodDir(), 'desktop', 'main', 'myagent', 'activity-hub.mjs');
  assert.equal(fs.existsSync(prepared), true, 'activity-hub.mjs must be copied into the prepared main process');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(fs.readFileSync(prepared, 'utf8')), false);
});
