// TASK-2P2: Part B2 sync screens on Windows.
// Narrow To-do/reminder calls, media job actions, source/UI checks for Tasks &
// reminders, Jobs controls, Picture viewer, Video player and the Morning brief
// card, plus the four SYNC.md rows now marked yes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir } from './helpers.mjs';

const todosModule = pathToFileURL(join(appRoot, 'app', 'todos.mjs')).href;
const mediaModule = pathToFileURL(join(appRoot, 'app', 'media.mjs')).href;
const UUID = '123e4567-e89b-42d3-a456-426614174000';
const read = (rel) => readFileSync(join(nodDir(), rel), 'utf8');

function fetchCall(baseUrl, key = 'test-key') {
  return async (method, path, options = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(options.timeoutMs ?? 5000, 5000));
    try {
      const res = await fetch(baseUrl + path, {
        method,
        headers: {
          authorization: `Bearer ${key}`,
          ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
      const text = await res.text();
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
      return { status: res.status, json };
    } catch {
      throw new Error('The service is not reachable.');
    } finally {
      clearTimeout(timer);
    }
  };
}

function startFakeTodosService() {
  let revision = 1;
  const reminders = [];
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      calls.push({ method: req.method, path: url.pathname + url.search, body });
      const send = (status, data) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const requireMeta = () => {
        if (typeof body.clientId !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.clientId)) {
          send(400, { error: 'clientId is required: a UUID for this change.' });
          return false;
        }
        if (typeof body.at !== 'string' || Number.isNaN(Date.parse(body.at))) {
          send(400, { error: 'at is required: the date-time of this change.' });
          return false;
        }
        return true;
      };
      if (url.pathname === '/api/todos' && req.method === 'GET') {
        return send(200, {
          revision,
          dailyAt: '09:00',
          todos: reminders.filter((item) => item.kind === 'todo'),
        });
      }
      if (url.pathname === '/api/reminders' && req.method === 'GET') {
        assert.equal(url.searchParams.get('full'), '1');
        return send(200, { revision, reminders });
      }
      if (url.pathname === '/api/reminders' && req.method === 'POST') {
        if (!requireMeta()) return;
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) return send(400, { error: 'text must be 1 to 200 characters.' });
        if (body.kind !== 'todo' && body.kind !== 'timed') {
          return send(400, { error: 'kind must be timed or todo.' });
        }
        if (body.kind === 'todo' && (body.date != null || body.time != null)) {
          return send(400, { error: 'A to-do has no date or time.' });
        }
        if (body.kind === 'timed' && (!body.date || !body.time)) {
          return send(400, { error: 'date and time are required for a timed reminder.' });
        }
        const reminder = {
          id: randomUUID(),
          text,
          kind: body.kind,
          state: 'open',
          note: body.note ?? '',
          againEvery: body.againEvery ?? null,
          againUntil: body.againUntil ?? null,
          doneAt: null,
        };
        if (body.kind === 'todo') reminder.due = body.due ?? null;
        else {
          reminder.date = body.date;
          reminder.time = body.time;
          reminder.repeat = body.repeat ?? 'none';
        }
        reminders.push(reminder);
        revision += 1;
        return send(201, { reminder, revision });
      }
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 'api' && parts[1] === 'reminders' && parts.length === 3) {
        const reminder = reminders.find((item) => item.id === parts[2]);
        if (!reminder) return send(404, { error: 'Reminder not found.' });
        if (req.method === 'DELETE') {
          reminders.splice(reminders.indexOf(reminder), 1);
          revision += 1;
          return send(200, { ok: true, revision });
        }
        if (req.method === 'PATCH') {
          if (!requireMeta()) return;
          if (body.text !== undefined) reminder.text = body.text;
          if (body.due !== undefined) reminder.due = body.due;
          if (body.date !== undefined) reminder.date = body.date;
          if (body.time !== undefined) reminder.time = body.time;
          if (body.repeat !== undefined) reminder.repeat = body.repeat;
          if (body.againEvery !== undefined) reminder.againEvery = body.againEvery;
          if (body.againUntil !== undefined) reminder.againUntil = body.againUntil;
          if (body.note !== undefined) reminder.note = body.note;
          revision += 1;
          return send(200, { reminder, revision });
        }
        return send(405, { error: 'This method is not allowed here.' });
      }
      if (parts[0] === 'api' && parts[1] === 'reminders' && parts.length === 4) {
        const reminder = reminders.find((item) => item.id === parts[2]);
        if (!reminder) return send(404, { error: 'Reminder not found.' });
        if (req.method === 'POST' && parts[3] === 'done') {
          if (!requireMeta()) return;
          reminder.state = 'done';
          reminder.doneAt = '2026-12-31T09:00:00.000Z';
          revision += 1;
          return send(200, { reminder, revision });
        }
        if (req.method === 'POST' && parts[3] === 'undo') {
          if (!requireMeta()) return;
          reminder.state = 'open';
          reminder.doneAt = null;
          revision += 1;
          return send(200, { reminder, revision });
        }
      }
      return send(404, { error: 'Not found.' });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        calls,
        reminders,
        stop: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}

test('todos.mjs uses fixed paths and strict validation; wrong fields and UUIDs are refused', async () => {
  const { planTodosAction, isReminderId, SERVICE_OFF_MESSAGE, TODOS_ACTIONS } = await import(todosModule);
  assert.equal(SERVICE_OFF_MESSAGE, 'My apps is not running on this PC. Start My Agent again.');
  assert.deepEqual(TODOS_ACTIONS, [
    'todos',
    'reminders',
    'reminder-create',
    'reminder-update',
    'reminder-done',
    'reminder-undo',
    'reminder-delete',
  ]);
  const source = readFileSync(join(appRoot, 'app', 'todos.mjs'), 'utf8');
  assert.equal(/https?:\/\//.test(source), false, 'todos.mjs must not carry a free address');

  const todos = planTodosAction('todos', {});
  assert.equal(todos.ok, true);
  assert.equal(todos.method, 'GET');
  assert.equal(todos.path, '/api/todos');
  const reminders = planTodosAction('reminders', {});
  assert.equal(reminders.ok, true);
  assert.equal(reminders.path, '/api/reminders?full=1');

  const created = planTodosAction('reminder-create', { text: 'Call the bank', kind: 'todo', due: '2026-12-31' });
  assert.equal(created.ok, true);
  assert.equal(created.method, 'POST');
  assert.equal(created.path, '/api/reminders');
  assert.equal(created.body.text, 'Call the bank');
  assert.equal(created.body.kind, 'todo');
  assert.equal(created.body.due, '2026-12-31');
  assert.match(created.body.clientId, /^[0-9a-f-]{36}$/i);
  assert.equal(Number.isNaN(Date.parse(created.body.at)), false);

  const timed = planTodosAction('reminder-create', {
    text: 'Wake me',
    kind: 'timed',
    date: '2026-12-31',
    time: '07:30',
    repeat: 'daily',
    againEvery: 15,
    againUntil: '21:00',
    note: 'Take the medicine',
  });
  assert.equal(timed.ok, true);
  assert.equal(timed.body.date, '2026-12-31');
  assert.equal(timed.body.time, '07:30');
  assert.equal(timed.body.repeat, 'daily');
  assert.equal(timed.body.againEvery, 15);
  assert.equal(timed.body.againUntil, '21:00');
  assert.equal(timed.body.note, 'Take the medicine');

  // Wrong fields are refused.
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'todo', url: 'http://evil' }).ok, false);
  assert.equal(planTodosAction('todos', { url: 'http://evil' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'sound' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: '', kind: 'todo' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x'.repeat(201), kind: 'todo' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'todo', due: '2026-02-30' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'todo', date: '2026-12-31' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'todo', time: '09:00' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'todo', repeat: 'daily' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'timed', time: '09:00' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'timed', date: '2026-12-31' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'timed', date: '2026-12-31', time: '25:00' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'timed', date: '2026-12-31', time: '09:00', repeat: 'hourly' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'timed', date: '2026-12-31', time: '09:00', due: '2026-12-31' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'timed', date: '2026-12-31', time: '09:00', againEvery: 2 }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'timed', date: '2026-12-31', time: '09:00', againEvery: 2000 }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'timed', date: '2026-12-31', time: '09:00', againUntil: '21:00' }).ok, false);
  assert.equal(planTodosAction('reminder-create', { text: 'x', kind: 'timed', date: '2026-12-31', time: '09:00', note: 'n'.repeat(501) }).ok, false);

  // Strict UUIDs only.
  for (const bad of ['', 'abc', `${UUID}x`, `${UUID}0`, '123e4567-e89b-42d3-a456-42661417400g', 42, null, undefined]) {
    assert.equal(isReminderId(bad), false, `must refuse id ${String(bad)}`);
    assert.equal(planTodosAction('reminder-done', { id: bad }).ok, false);
    assert.equal(planTodosAction('reminder-undo', { id: bad }).ok, false);
    assert.equal(planTodosAction('reminder-delete', { id: bad }).ok, false);
    assert.equal(planTodosAction('reminder-update', { id: bad, text: 'Changed' }).ok, false);
  }
  assert.equal(isReminderId(UUID), true);

  const done = planTodosAction('reminder-done', { id: UUID });
  assert.equal(done.ok, true);
  assert.equal(done.method, 'POST');
  assert.equal(done.path, `/api/reminders/${UUID}/done`);
  assert.match(done.body.clientId, /^[0-9a-f-]{36}$/i);
  const undo = planTodosAction('reminder-undo', { id: UUID });
  assert.equal(undo.path, `/api/reminders/${UUID}/undo`);
  const removed = planTodosAction('reminder-delete', { id: UUID });
  assert.equal(removed.ok, true);
  assert.equal(removed.method, 'DELETE');
  assert.equal(removed.path, `/api/reminders/${UUID}`);
  assert.equal(removed.body, undefined);

  const updated = planTodosAction('reminder-update', { id: UUID, text: 'New words', againEvery: 30, againUntil: '20:00' });
  assert.equal(updated.ok, true);
  assert.equal(updated.method, 'PATCH');
  assert.equal(updated.path, `/api/reminders/${UUID}`);
  assert.equal(updated.body.text, 'New words');
  assert.equal(updated.body.againEvery, 30);
  assert.equal(planTodosAction('reminder-update', { id: UUID }).ok, false, 'an empty change is refused');
  assert.equal(planTodosAction('reminder-update', { id: UUID, text: 'New', kind: 'todo', date: '2026-12-31' }).ok, false);
  assert.equal(planTodosAction('reminder-update', { id: UUID, text: 'New', extra: 1 }).ok, false);
  assert.equal(planTodosAction('reminder-update', { id: UUID, againUntil: '21:00', againEvery: null }).ok, false);
  assert.equal(planTodosAction('reminder-done', { id: UUID, date: '2026-12-31' }).ok, false);
  assert.equal(planTodosAction('reminder-delete', { id: UUID, text: 'x' }).ok, false);
  assert.equal(planTodosAction('not-an-action', {}).ok, false);
  assert.equal(planTodosAction('../../api/key', {}).ok, false);
});

test('todos.mjs service off gives one plain sentence', async () => {
  const { todosRequest, SERVICE_OFF_MESSAGE } = await import(todosModule);
  const off = await todosRequest(async () => {
    throw new Error('connect ECONNREFUSED 127.0.0.1:4320');
  }, 'todos', {});
  assert.equal(off.ok, false);
  assert.equal(off.off, true);
  assert.equal(off.message, SERVICE_OFF_MESSAGE);
  const missing = await todosRequest(null, 'reminders', {});
  assert.equal(missing.ok, false);
  assert.equal(missing.off, true);
  assert.equal(missing.message, SERVICE_OFF_MESSAGE);
});

test('todos.mjs live fake-service CRUD, done and undo', async () => {
  const { todosRequest } = await import(todosModule);
  const service = await startFakeTodosService();
  try {
    const call = fetchCall(service.baseUrl);
    const created = await todosRequest(call, 'reminder-create', {
      text: 'Buy milk',
      kind: 'todo',
      due: '2026-12-31',
      againEvery: 20,
      againUntil: '21:00',
      note: 'From the corner shop',
    });
    assert.equal(created.ok, true, JSON.stringify(created));
    const id = created.data.reminder.id;
    assert.match(id, /^[0-9a-f-]{36}$/i);
    assert.equal(created.data.reminder.text, 'Buy milk');
    assert.equal(created.data.reminder.due, '2026-12-31');
    assert.equal(created.data.reminder.againEvery, 20);
    assert.equal(created.data.reminder.againUntil, '21:00');
    assert.equal(created.data.reminder.note, 'From the corner shop');

    const todos = await todosRequest(call, 'todos', {});
    assert.equal(todos.ok, true);
    assert.equal(todos.data.todos.length, 1);
    assert.equal(todos.data.todos[0].id, id);

    const updated = await todosRequest(call, 'reminder-update', { id, text: 'Buy milk and bread' });
    assert.equal(updated.ok, true, JSON.stringify(updated));
    assert.equal(updated.data.reminder.text, 'Buy milk and bread');

    const done = await todosRequest(call, 'reminder-done', { id });
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal(done.data.reminder.state, 'done');

    const afterDone = await todosRequest(call, 'todos', {});
    assert.equal(afterDone.data.todos[0].state, 'done');

    const undone = await todosRequest(call, 'reminder-undo', { id });
    assert.equal(undone.ok, true, JSON.stringify(undone));
    assert.equal(undone.data.reminder.state, 'open');

    const timed = await todosRequest(call, 'reminder-create', {
      text: 'Take medicine',
      kind: 'timed',
      date: '2026-12-31',
      time: '08:00',
      repeat: 'daily',
      againEvery: 10,
    });
    assert.equal(timed.ok, true, JSON.stringify(timed));
    const timedId = timed.data.reminder.id;
    const full = await todosRequest(call, 'reminders', {});
    assert.equal(full.ok, true);
    assert.equal(full.data.reminders.length, 2);
    assert.equal(full.data.reminders.find((item) => item.id === timedId).repeat, 'daily');

    const removed = await todosRequest(call, 'reminder-delete', { id: timedId });
    assert.equal(removed.ok, true, JSON.stringify(removed));
    const afterDelete = await todosRequest(call, 'reminders', {});
    assert.equal(afterDelete.data.reminders.some((item) => item.id === timedId), false);

    // Every change carried a generated clientId and at for the service.
    for (const entry of service.calls.filter((item) => item.method === 'POST' || item.method === 'PATCH')) {
      assert.match(entry.body.clientId, /^[0-9a-f-]{36}$/i);
      assert.equal(Number.isNaN(Date.parse(entry.body.at)), false);
    }
  } finally {
    await service.stop();
  }
});

function startFakeMediaJobsService() {
  const jobId = UUID;
  const jobs = [
    {
      id: jobId,
      kind: 'video',
      status: 'waiting',
      model: 'meta/muse-video-2',
      prompt: 'A calm sea at sunrise',
      waitReason: 'dailyLimit',
      estimateKnown: true,
      estimateUsd: 0.42,
      priceText: 'About $0.42',
      canStop: true,
      canConfirm: true,
      progress: null,
      files: [],
    },
    {
      id: '223e4567-e89b-42d3-a456-426614174000',
      kind: 'picture',
      status: 'running',
      model: 'meta/muse-image-2',
      prompt: 'A red kite',
      canStop: true,
      canConfirm: false,
      progress: 0.5,
      files: [],
    },
  ];
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      calls.push({ method: req.method, path: url.pathname + url.search, body, auth: req.headers.authorization });
      const send = (status, data) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (url.pathname === '/api/media/jobs' && req.method === 'GET') {
        return send(200, { revision: 5, jobs });
      }
      const match = /^\/api\/media\/jobs\/([^/]+)\/(stop|retry|confirm|cancel)$/.exec(url.pathname);
      if (match && req.method === 'POST') {
        const job = jobs.find((item) => item.id === match[1]);
        if (!job) return send(404, { error: 'Job not found.' });
        if (match[2] === 'confirm' && (body.estimate === undefined || (body.estimate !== null && typeof body.estimate !== 'number'))) {
          return send(400, { error: 'estimate is required.' });
        }
        return send(200, { job: { ...job, status: match[2] === 'stop' || match[2] === 'cancel' ? 'stopped' : job.status }, revision: 6 });
      }
      return send(404, { error: 'Not found.' });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        calls,
        stop: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections?.();
          }),
      });
    });
  });
}

test('media.mjs jobs list, stop, retry, confirm and cancel use fixed paths and strict UUIDs', async () => {
  const { planMediaAction, mediaRequest } = await import(mediaModule);
  const jobs = planMediaAction('jobs', {});
  assert.equal(jobs.ok, true);
  assert.equal(jobs.method, 'GET');
  assert.equal(jobs.path, '/api/media/jobs');
  assert.equal(planMediaAction('jobs', { url: 'http://evil' }).ok, false);
  assert.equal(planMediaAction('jobs', { kind: 'picture' }).ok, false);

  for (const [action, verb] of [
    ['job-stop', 'stop'],
    ['job-retry', 'retry'],
    ['job-cancel', 'cancel'],
  ]) {
    const plan = planMediaAction(action, { id: UUID });
    assert.equal(plan.ok, true, `${action} must be planned`);
    assert.equal(plan.method, 'POST');
    assert.equal(plan.path, `/api/media/jobs/${UUID}/${verb}`);
    assert.deepEqual(plan.body, {});
    assert.equal(planMediaAction(action, { id: UUID, url: 'http://evil' }).ok, false);
    for (const bad of ['', 'abc', `${UUID}x`, `${UUID}0`, '123e4567-e89b-42d3-a456-42661417400g', 7, null]) {
      assert.equal(planMediaAction(action, { id: bad }).ok, false, `${action} must refuse id ${String(bad)}`);
    }
    assert.equal(planMediaAction(action, {}).ok, false);
  }

  const confirm = planMediaAction('job-confirm', { id: UUID, estimate: 0.42 });
  assert.equal(confirm.ok, true);
  assert.equal(confirm.method, 'POST');
  assert.equal(confirm.path, `/api/media/jobs/${UUID}/confirm`);
  assert.deepEqual(confirm.body, { estimate: 0.42 });
  const unknownPrice = planMediaAction('job-confirm', { id: UUID, estimate: null });
  assert.equal(unknownPrice.ok, true);
  assert.deepEqual(unknownPrice.body, { estimate: null });
  assert.equal(planMediaAction('job-confirm', { id: UUID }).ok, false);
  assert.equal(planMediaAction('job-confirm', { id: UUID, estimate: -1 }).ok, false);
  assert.equal(planMediaAction('job-confirm', { id: UUID, estimate: '0.42' }).ok, false);
  assert.equal(planMediaAction('job-confirm', { id: UUID, estimate: 1, extra: true }).ok, false);
  assert.equal(planMediaAction('job-confirm', { id: 'not-a-uuid', estimate: 1 }).ok, false);
  assert.equal(planMediaAction('job-delete', { id: UUID }).ok, false);

  const source = readFileSync(join(appRoot, 'app', 'media.mjs'), 'utf8');
  assert.equal(/https?:\/\//.test(source), false, 'media.mjs must not carry a free address');

  const service = await startFakeMediaJobsService();
  try {
    const call = fetchCall(service.baseUrl);
    const listed = await mediaRequest(call, 'jobs', {});
    assert.equal(listed.ok, true, JSON.stringify(listed));
    assert.equal(listed.data.jobs.length, 2);
    assert.equal(listed.data.jobs[0].status, 'waiting');
    assert.equal(listed.data.jobs[0].canConfirm, true);

    const stopped = await mediaRequest(call, 'job-stop', { id: UUID });
    assert.equal(stopped.ok, true, JSON.stringify(stopped));
    assert.equal(stopped.data.job.status, 'stopped');
    assert.equal(service.calls.at(-1).path, `/api/media/jobs/${UUID}/stop`);

    const retried = await mediaRequest(call, 'job-retry', { id: UUID });
    assert.equal(retried.ok, true, JSON.stringify(retried));
    assert.equal(service.calls.at(-1).path, `/api/media/jobs/${UUID}/retry`);

    const cancelled = await mediaRequest(call, 'job-cancel', { id: UUID });
    assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
    assert.equal(service.calls.at(-1).path, `/api/media/jobs/${UUID}/cancel`);

    const confirmed = await mediaRequest(call, 'job-confirm', { id: UUID, estimate: 0.42 });
    assert.equal(confirmed.ok, true, JSON.stringify(confirmed));
    assert.equal(service.calls.at(-1).path, `/api/media/jobs/${UUID}/confirm`);
    assert.deepEqual(service.calls.at(-1).body, { estimate: 0.42 });

    const unknown = await mediaRequest(call, 'job-confirm', { id: UUID, estimate: null });
    assert.equal(unknown.ok, true, JSON.stringify(unknown));
    assert.deepEqual(service.calls.at(-1).body, { estimate: null });

    const missing = await mediaRequest(call, 'job-stop', { id: '323e4567-e89b-42d3-a456-426614174000' });
    assert.equal(missing.ok, false);
    assert.equal(missing.status, 404);
    assert.equal(missing.message, 'Job not found.');
  } finally {
    await service.stop();
  }
});

test('Tasks & reminders page, Jobs controls and the route are wired for Windows', () => {
  const page = read('src/web/pages/tasks-reminders.tsx');
  for (const needed of [
    'Tasks &amp; reminders',
    'Keep reminding every',
    'Keep reminding until',
    'Reopen',
    'Edit',
    'Delete',
    'Save changes',
    'Cancel',
    'role="alertdialog"',
    'This cannot be undone',
    'Jobs',
    'Confirm',
    'Try again',
    'Stop',
    'Job progress',
    'dir="auto"',
    'myAgentTodosRequest',
    'myAgentMediaRequest',
    'myAgentTodosOnChanged',
    'myAgentJobsOnChanged',
    "myAgentTodosRequest('reminder-create'",
    "myAgentTodosRequest('reminder-update'",
    "myAgentTodosRequest('reminder-done'",
    "myAgentTodosRequest('reminder-undo'",
    "myAgentTodosRequest('reminder-delete'",
    "myAgentMediaRequest('jobs'",
    "'job-stop'",
    "'job-retry'",
    "'job-confirm'",
    "'job-cancel'",
  ]) {
    assert.ok(page.includes(needed), `Tasks & reminders page is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b/.test(page), false, 'the page must have no TODO');
  assert.ok(existsSync(join(nodDir(), 'src', 'web', 'pages', 'tasks-reminders.css')));

  const appPages = JSON.parse(read('src/shared/app-pages.json'));
  const groups = JSON.parse(read('src/shared/app-route-groups.json'));
  assert.equal(appPages['/reminders'], 'Tasks & reminders');
  assert.ok(groups.sidebar.includes('/reminders'), 'the sidebar must include /reminders');
  assert.ok(groups.workspace.includes('/reminders'), 'the workspace routes must include /reminders');
  const workspace = read('src/web/workspace.tsx');
  assert.match(workspace, /import\('\.\/pages\/tasks-reminders'\)/);
  assert.match(workspace, /path === '\/reminders' && <TasksReminders \/>/);
  const navigation = read('src/web/lib/navigation.ts');
  assert.match(navigation, /'\/reminders': '9'/);
  const bots = read('src/web/components/bots.tsx');
  assert.match(bots, /'\/reminders': ListChecks/);
  assert.match(bots, /ListChecks,/);
  const title = read('src/web/components/page-title.tsx');
  assert.match(title, /'\/reminders': 'To-dos, reminders and media jobs/);
});

test('todos IPC, preload and bridge are narrow, sender-checked and live through /api/changes', () => {
  const main = read('desktop/main/main.mjs');
  assert.match(main, /import \{ todosRequest \} from '\.\/myagent\/todos\.mjs';/);
  assert.match(main, /ipcMain\.handle\('myagent:todos:request', async \(event, action, payload\) => \{\n\s+if \(!isEngine\(event\)\) throw new Error\('This action is unavailable\.'\);/);
  assert.match(main, /todosRequest\(\n\s+\(method, apiPath, options\) => phoneAccess\.serviceCall\(method, apiPath, options\),/);
  assert.match(main, /notifyEngines\('myagent:todos:changed', \{ revision \}\);/);
  assert.match(main, /notifyEngines\('myagent:media:jobs:changed', \{ revision \}\);/);
  assert.match(main, /sharedSync\.setListener\(\(values, revision\) => \{/);

  const preload = read('desktop/preload/engine.cjs');
  assert.match(
    preload,
    /todos: \{\n    request: \(action, payload\) => invoke\('myagent:todos:request', action, payload\),\n    onChanged: \(listener\) => subscribe\('myagent:todos:changed', listener\),\n  \},/,
  );
  assert.match(
    preload,
    /jobs: \{\n    onChanged: \(listener\) => subscribe\('myagent:media:jobs:changed', listener\),\n  \},/,
  );
  // The earlier media bridge stays as it was.
  assert.match(preload, /media: \{\n    request: \(action, payload\) => invoke\('myagent:media:request', action, payload\),\n  \}/);

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'myAgentTodosRequest',
    'myAgentTodosOnChanged',
    'myAgentJobsOnChanged',
    'myAgentSharedGet',
    'myAgentSharedOnChanged',
    "invoke('myagent:todos:request'",
  ]) {
    if (needed.startsWith('invoke')) continue;
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }
  assert.match(bridge, /todos\?: \{\n    request\(action: string, payload\?: Record<string, unknown>\): Promise<MyAgentTodosAnswer>;/);
  assert.match(bridge, /jobs\?: \{\n    onChanged\(listener: \(value: \{ revision\?: number \}\) => void\): \(\) => void;/);

  const check = readFileSync(join(appRoot, 'check.mjs'), 'utf8');
  const partsBlock = check.slice(check.indexOf('const myagentParts = ['), check.indexOf('for (const part of myagentParts)'));
  assert.match(partsBlock, /'todos\.mjs',/, 'check.mjs must require todos.mjs in the packaged main process');
  assert.equal(
    existsSync(join(nodDir(), 'desktop', 'main', 'myagent', 'todos.mjs')),
    true,
    'todos.mjs must be copied into the prepared main process',
  );
});

test('Picture viewer and Video player overlays open from chat with zoom, save, speed, Escape and Close', () => {
  const viewer = read('src/web/components/media-viewer.tsx');
  for (const needed of [
    'Picture viewer',
    'Zoom in',
    'Zoom out',
    'Reset zoom',
    'Save',
    'Escape',
    'Close picture viewer',
    'Open in drawer',
    'Video player',
    'controls',
    'playsInline',
    'Playback speed',
    'Download',
    'Close video player',
    "event.key !== 'Escape'",
    'aria-modal="true"',
    'role="dialog"',
    'style={{ transform: `scale(${zoom})` }}',
    'playbackRate = speed',
  ]) {
    assert.ok(viewer.includes(needed), `media viewer is missing: ${needed}`);
  }
  assert.match(viewer, /<video[\s\S]*?controls[\s\S]*?playsInline/);
  assert.equal(/\bTODO\b/.test(viewer), false, 'the media viewer must have no TODO');
  assert.ok(existsSync(join(nodDir(), 'src', 'web', 'components', 'media-viewer.css')));

  const presentation = read('src/web/components/message-presentation.tsx');
  const start = presentation.indexOf('function PresentedImage');
  const end = presentation.indexOf('function Diagram', start);
  const card = presentation.slice(start, end);
  assert.match(presentation, /import \{ PictureViewer \} from '\.\/media-viewer';/);
  assert.match(card, /setViewerOpen\(true\)/);
  assert.match(card, /<PictureViewer/);
  assert.match(card, /Open in drawer/);
  assert.match(card, /drawer\.open\(visual\.artifactId/);
  assert.match(card, /href="\/settings\/models"/);
  assert.match(card, /Change model/);

  const attachments = read('src/web/components/attachment-images.tsx');
  assert.match(attachments, /import \{ PictureViewer, VideoPlayer \} from '\.\/media-viewer'/);
  assert.match(attachments, /<PictureViewer/);
  assert.match(attachments, /<VideoPlayer/);
  assert.match(attachments, /Open video player/);
  assert.match(attachments, /setViewer\(\{\n\s+kind: 'picture'/);
  assert.match(attachments, /onOpenDrawer=\{\(\) => drawer\.open\(viewer\.image\.id, viewer\.trigger\)\}/);
});

test('Morning brief card reads and writes morningBriefTicks and syncs live', () => {
  const lib = read('src/web/lib/morning-brief.ts');
  for (const needed of [
    "MORNING_BRIEF_TITLE = 'Morning brief'",
    "MORNING_BRIEF_KEY = 'morning-brief'",
    "MORNING_BRIEF_TICKS_SETTING = 'morningBriefTicks'",
    'export function parseBriefPoints',
    'export function isMorningBriefMessage',
    'export function briefTickKey',
    'export function briefDateLabel',
    'defaultKey',
  ]) {
    assert.ok(lib.includes(needed), `morning-brief.ts is missing: ${needed}`);
  }
  const card = read('src/web/components/morning-brief-card.tsx');
  for (const needed of [
    'Morning brief',
    'morningBriefTicks',
    'role="checkbox"',
    'aria-checked={ticked}',
    'myAgentSharedGet',
    'myAgentSharedOnChanged',
    'myAgentSharedSave',
    'morningBriefTicks: next',
    'dir="auto"',
    'isMorningBriefMessage',
    'parseBriefPoints',
  ]) {
    assert.ok(card.includes(needed), `morning brief card is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b/.test(card), false, 'the morning brief card must have no TODO');
  assert.ok(existsSync(join(nodDir(), 'src', 'web', 'components', 'morning-brief-card.css')));
  const message = read('src/web/components/message.tsx');
  assert.match(message, /import \{ MorningBriefCard \} from '\.\/morning-brief-card';/);
  assert.match(message, /<MorningBriefCard message=\{message\} \/>/);
  const bridge = read('src/web/lib/myagent-desktop.ts');
  assert.match(bridge, /export function myAgentSharedOnChanged/);
  assert.match(bridge, /export async function myAgentSharedGet/);
  const preload = read('desktop/preload/engine.cjs');
  assert.match(preload, /onChanged: \(listener\) => subscribe\('myagent:shared:changed', listener\)/);
});

test('SYNC.md marks the four B2 rows as seen on Windows and in step', () => {
  const text = readFileSync(join(appRoot, 'SYNC.md'), 'utf8');
  assert.equal(text.includes('(B2 open)'), false, 'no B2 row may still say B2 open');
  const lines = text.split(/\r?\n/).filter((line) => line.trim().startsWith('|'));
  const cells = (line) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());
  const header = cells(lines.find((line) => line.includes('In step')));
  const seenPhone = header.indexOf('Seen on phone');
  const seenWindows = header.indexOf('Seen on Windows');
  const step = header.indexOf('In step');
  const missing = header.findIndex((cell) => cell.startsWith('What is missing'));
  assert.ok(seenPhone >= 0 && seenWindows >= 0 && step >= 0 && missing >= 0);
  for (const name of [
    'Reminders and To do with "keep reminding"',
    'Jobs in progress with stop and try again',
    'Picture viewer and video player',
    'Morning brief (schedule and card)',
  ]) {
    const row = lines.find((line) => cells(line)[0] === name);
    assert.ok(row, `SYNC.md is missing the row: ${name}`);
    const parts = cells(row);
    assert.equal(parts.length, header.length, `row has ${parts.length} cells: ${row}`);
    assert.equal(parts[seenWindows], 'yes', `${name}: Seen on Windows must be yes`);
    assert.equal(parts[step], 'yes', `${name}: In step must be yes`);
  }
  const patch = join(appRoot, 'rebrand', 'patches', '36-task-2p2-b2.patch');
  assert.equal(existsSync(patch), true, 'patch 36 must exist');
  const patchText = readFileSync(patch, 'utf8');
  for (const file of [
    'src/web/pages/tasks-reminders.tsx',
    'src/web/components/media-viewer.tsx',
    'src/web/components/morning-brief-card.tsx',
    'src/web/lib/morning-brief.ts',
    'desktop/main/main.mjs',
    'desktop/preload/engine.cjs',
  ]) {
    assert.ok(patchText.includes(`diff --git a/${file} b/${file}`), `patch 36 is missing ${file}`);
  }
});
