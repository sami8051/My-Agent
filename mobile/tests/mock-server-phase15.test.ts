import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const basePort = 32000 + Math.floor(Math.random() * 1000);
const newPort = basePort;
const oldPort = basePort + 1;
const token = 'mock-token-4311';
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
let newServer: ChildProcess | null = null;
let oldServer: ChildProcess | null = null;

async function waitFor(port: number): Promise<void> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/my-apps/health`, { headers });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`The mock server on ${port} did not start.`);
}

async function req<T>(port: number, path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers ?? {}) },
  });
  const body = (await response.json().catch(() => ({}))) as T;
  return { status: response.status, body };
}

before(async () => {
  newServer = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(newPort), MOCK_KEEPALIVE_MS: '60000' },
    stdio: 'ignore',
  });
  oldServer = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(oldPort), MOCK_KEEPALIVE_MS: '60000', MOCK_OLD: '1' },
    stdio: 'ignore',
  });
  await Promise.all([waitFor(newPort), waitFor(oldPort)]);
});

after(() => {
  newServer?.kill();
  oldServer?.kill();
});

test('todos list, add through reminders, finish and undo, and daily line setting', async () => {
  const list = await req<{ todos: Array<{ id: string; kind: string; state: string }>; dailyAt: string | null }>(newPort, '/my-apps/api/todos');
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.body.todos));
  assert.equal(list.body.dailyAt, '09:00');
  // Only to-dos belong in /todos; a timed reminder is in /reminders?full=1 only (item 3).
  for (const todo of list.body.todos) assert.equal(todo.kind, 'todo');
  assert.ok(!list.body.todos.some((todo) => todo.id === 'bbbb0000-1111-4111-8111-111111111111'));

  const clientId = randomUUID();
  const created = await req<{ reminder: { id: string; kind: string; due: string | null; state: string; doneDates: string[] } }>(
    newPort,
    '/my-apps/api/reminders',
    { method: 'POST', body: JSON.stringify({ kind: 'todo', text: 'Call the dentist', due: '2026-12-31', clientId, at: new Date().toISOString() }) },
  );
  assert.equal(created.status, 201);
  assert.equal(created.body.reminder.kind, 'todo');
  assert.equal(created.body.reminder.due, '2026-12-31');
  assert.equal(created.body.reminder.state, 'open');
  const id = created.body.reminder.id;

  const done = await req<{ reminder: { state: string; doneDates: string[] } }>(newPort, `/my-apps/api/reminders/${id}/done`, {
    method: 'POST',
    body: JSON.stringify({ clientId: randomUUID(), at: new Date().toISOString(), date: '2026-12-30' }),
  });
  assert.equal(done.status, 200);
  assert.equal(done.body.reminder.state, 'done');
  assert.ok(done.body.reminder.doneDates.includes('2026-12-30'));

  const undone = await req<{ reminder: { state: string; doneDates: string[] } }>(newPort, `/my-apps/api/reminders/${id}/undo`, {
    method: 'POST',
    body: JSON.stringify({ clientId: randomUUID(), at: new Date().toISOString(), date: '2026-12-30' }),
  });
  assert.equal(undone.body.reminder.state, 'open');
  assert.ok(!undone.body.reminder.doneDates.includes('2026-12-30'));

  const patched = await req<{ reminder: { note: string; text: string } }>(newPort, `/my-apps/api/reminders/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ note: 'Ask about Friday', clientId: randomUUID(), at: new Date().toISOString() }),
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.reminder.note, 'Ask about Friday');

  const settings = await req<{ dailyAt: string | null }>(newPort, '/my-apps/api/todos/settings', {
    method: 'PATCH',
    body: JSON.stringify({ dailyAt: '08:30' }),
  });
  assert.equal(settings.status, 200);
  assert.equal(settings.body.dailyAt, '08:30');

  const removed = await req<{ ok: boolean }>(newPort, `/my-apps/api/reminders/${id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
});

test('Done on a repeating reminder keeps only that day done and leaves it open', async () => {
  const id = 'bbbb0000-2222-4111-8111-111111111111';
  const done = await req<{ reminder: { state: string; doneDates: string[] } }>(newPort, `/my-apps/api/reminders/${id}/done`, {
    method: 'POST',
    body: JSON.stringify({ clientId: randomUUID(), at: new Date().toISOString(), date: '2026-12-30' }),
  });
  assert.equal(done.status, 200);
  assert.equal(done.body.reminder.state, 'open', 'a repeating reminder stays open after Done');
  assert.ok(done.body.reminder.doneDates.includes('2026-12-30'));
  const undone = await req<{ reminder: { state: string; doneDates: string[] } }>(newPort, `/my-apps/api/reminders/${id}/undo`, {
    method: 'POST',
    body: JSON.stringify({ clientId: randomUUID(), at: new Date().toISOString(), date: '2026-12-30' }),
  });
  assert.equal(undone.status, 200);
  assert.equal(undone.body.reminder.state, 'open');
  assert.ok(!undone.body.reminder.doneDates.includes('2026-12-30'));
});

test('full reminders carry kind, state and doneDates', async () => {
  const { status, body } = await req<{ reminders: Array<{ kind: string; state: string; doneDates: string[] }> }>(
    newPort,
    '/my-apps/api/reminders?full=1',
  );
  assert.equal(status, 200);
  assert.ok(body.reminders.length >= 2);
  for (const reminder of body.reminders) {
    assert.ok(reminder.kind === 'timed' || reminder.kind === 'todo');
    assert.equal(typeof reminder.state, 'string');
    assert.ok(Array.isArray(reminder.doneDates));
  }
});

test('media key, models, settings, estimate and upload', async () => {
  const initial = await req<{ set: boolean }>(newPort, '/my-apps/api/media/key');
  assert.equal(initial.status, 200);
  assert.equal(initial.body.set, false);

  const badKey = await req<{ error: string }>(newPort, '/my-apps/api/media/key', { method: 'PUT', body: JSON.stringify({ key: 'short' }) });
  assert.equal(badKey.status, 400);

  const saved = await req<{ set: boolean; checkedAt: string | null }>(newPort, '/my-apps/api/media/key', {
    method: 'PUT',
    body: JSON.stringify({ key: 'sk-or-mock-123456' }),
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.set, true);
  assert.ok(saved.body.checkedAt);

  const pictures = await req<{ kind: string; stale: boolean; models: Array<{ id: string; price: { known: boolean }; choices: { maxCount: number }; new?: boolean }> }>(
    newPort,
    '/my-apps/api/media/models?kind=picture',
  );
  assert.equal(pictures.status, 200);
  assert.equal(pictures.body.kind, 'picture');
  assert.ok(pictures.body.models.length >= 2);
  assert.ok(pictures.body.models.some((entry) => entry.new));
  assert.ok(pictures.body.models.some((entry) => entry.price.known === false));
  assert.equal(pictures.body.models[0].choices.maxCount, 4);

  const videos = await req<{ models: Array<{ id: string; choices: { durations: number[]; generateAudio: boolean } }> }>(
    newPort,
    '/my-apps/api/media/models?kind=video',
  );
  assert.equal(videos.status, 200);
  assert.equal(videos.body.models[0].choices.generateAudio, true);
  assert.ok(videos.body.models[0].choices.durations.length >= 2);

  const settings = await req<{ dailyLimitUsd: number; monthlyLimitUsd: number; spentToday: number }>(newPort, '/my-apps/api/media/settings');
  assert.equal(settings.status, 200);
  assert.equal(typeof settings.body.spentToday, 'number');
  const patched = await req<{ dailyLimitUsd: number }>(newPort, '/my-apps/api/media/settings', {
    method: 'PATCH',
    body: JSON.stringify({ dailyLimitUsd: 7 }),
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.dailyLimitUsd, 7);

  const estimate = await req<{ known: boolean; estimateUsd: number; needsConfirm: boolean; waitReason: string | null }>(
    newPort,
    '/my-apps/api/media/estimate',
    { method: 'POST', body: JSON.stringify({ kind: 'picture', model: 'meta/muse-image-2', prompt: 'A cat', count: 1, shape: '1:1', size: '1K' }) },
  );
  assert.equal(estimate.status, 200);
  assert.equal(estimate.body.known, true);
  assert.equal(estimate.body.estimateUsd, 0.01);
  assert.equal(estimate.body.needsConfirm, false);
  assert.equal(estimate.body.waitReason, null);

  const videoEstimate = await req<{ needsConfirm: boolean; waitReason: string; estimateUsd: number }>(
    newPort,
    '/my-apps/api/media/estimate',
    { method: 'POST', body: JSON.stringify({ kind: 'video', model: 'meta/muse-video-2', prompt: 'A cat', seconds: 8 }) },
  );
  assert.equal(videoEstimate.body.needsConfirm, true);
  assert.equal(videoEstimate.body.waitReason, 'video');
  assert.equal(videoEstimate.body.estimateUsd, 0.64);

  const unknown = await req<{ known: boolean; needsConfirm: boolean; waitReason: string }>(
    newPort,
    '/my-apps/api/media/estimate',
    { method: 'POST', body: JSON.stringify({ kind: 'picture', model: 'mock/unknown-price', prompt: 'A cat' }) },
  );
  assert.equal(unknown.body.known, false);
  assert.equal(unknown.body.needsConfirm, true);
  assert.equal(unknown.body.waitReason, 'unknownPrice');

  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const upload = await req<{ upload: { id: string; type: string } }>(newPort, '/my-apps/api/media/uploads', {
    method: 'POST',
    headers: { 'Content-Type': 'image/png' },
    body: png,
  });
  assert.equal(upload.status, 201);
  assert.equal(upload.body.upload.type, 'image/png');

  const tooBig = await req<{ error: string }>(newPort, '/my-apps/api/media/uploads', {
    method: 'POST',
    headers: { 'Content-Type': 'image/png' },
    body: Buffer.concat([png, Buffer.alloc(15 * 1024 * 1024 + 10)]),
  });
  assert.equal(tooBig.status, 413);

  const removed = await req<{ ok: boolean }>(newPort, '/my-apps/api/media/key', { method: 'DELETE' });
  assert.equal(removed.status, 200);
  const afterRemove = await req<{ set: boolean }>(newPort, '/my-apps/api/media/key');
  assert.equal(afterRemove.body.set, false);
  // Put the key back for the job tests.
  await req(newPort, '/my-apps/api/media/key', { method: 'PUT', body: JSON.stringify({ key: 'sk-or-mock-123456' }) });
});

test('jobs cover every state, one job for two taps, confirm 409 on a price change, and stop rules', async () => {
  const list = await req<{ jobs: Array<{ id: string; status: string; canStop: boolean; canConfirm: boolean; files: unknown[] }> }>(
    newPort,
    '/my-apps/api/media/jobs',
  );
  assert.equal(list.status, 200);
  const statuses = new Set(list.body.jobs.map((job) => job.status));
  for (const status of ['waiting', 'running', 'done', 'failed']) assert.ok(statuses.has(status), `missing ${status}`);
  const runningVideo = list.body.jobs.find((job) => job.id === 'mock-job-running-video');
  assert.equal(runningVideo?.canStop, false);
  const waiting = list.body.jobs.find((job) => job.id === 'mock-job-waiting');
  assert.equal(waiting?.canConfirm, true);

  // A picture inside the limit starts at once and finishes as done.
  const clientId = randomUUID();
  const body = JSON.stringify({ clientId, kind: 'picture', model: 'meta/muse-image-2', prompt: 'A blue chair', count: 1, shape: '1:1', size: '1K' });
  const created = await req<{ job: { id: string; status: string; files: Array<{ id: string }> } }>(newPort, '/my-apps/api/media/jobs', { method: 'POST', body });
  assert.ok(created.status === 200 || created.status === 201);
  assert.equal(created.body.job.status, 'done');
  assert.equal(created.body.job.files.length, 1);

  // Sending the same tap twice gives the same job.
  const again = await req<{ job: { id: string } }>(newPort, '/my-apps/api/media/jobs', { method: 'POST', body });
  assert.equal(again.body.job.id, created.body.job.id);

  // A video waits for a yes; a wrong number answers 409; the exact number works.
  const video = await req<{ job: { id: string; status: string; estimateUsd: number } }>(newPort, '/my-apps/api/media/jobs', {
    method: 'POST',
    body: JSON.stringify({ clientId: randomUUID(), kind: 'video', model: 'meta/muse-video-2', prompt: 'A paper plane', seconds: 8 }),
  });
  assert.equal(video.body.job.status, 'waiting');
  const wrong = await req<{ error: string }>(newPort, `/my-apps/api/media/jobs/${video.body.job.id}/confirm`, {
    method: 'POST',
    body: JSON.stringify({ estimate: 0.5 }),
  });
  assert.equal(wrong.status, 409);
  assert.match(wrong.body.error, /price changed/i);
  const yes = await req<{ job: { status: string; files: Array<{ id: string; type: string }> } }>(
    newPort,
    `/my-apps/api/media/jobs/${video.body.job.id}/confirm`,
    { method: 'POST', body: JSON.stringify({ estimate: 0.64 }) },
  );
  assert.equal(yes.status, 200);
  assert.equal(yes.body.job.status, 'done');
  assert.equal(yes.body.job.files[0].type, 'video/mp4');

  // A running video cannot be stopped.
  const stop = await req<{ error: string }>(newPort, '/my-apps/api/media/jobs/mock-job-running-video/stop', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  assert.equal(stop.status, 409);

  // A waiting job can be stopped (No).
  const no = await req<{ job: { status: string } }>(newPort, '/my-apps/api/media/jobs/mock-job-waiting/stop', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  assert.equal(no.status, 200);
  assert.equal(no.body.job.status, 'stopped');
});

test('media files support Range, a broken video, and delete', async () => {
  const full = await fetch(`http://127.0.0.1:${newPort}/my-apps/api/media/mock-video-file-1/file`, { headers });
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'video/mp4');
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  const bytes = Buffer.from(await full.arrayBuffer());
  assert.equal(bytes.subarray(4, 8).toString('ascii'), 'ftyp');
  assert.ok(bytes.length > 1000);

  const part = await fetch(`http://127.0.0.1:${newPort}/my-apps/api/media/mock-video-file-1/file`, {
    headers: { ...headers, Range: 'bytes=0-99' },
  });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get('content-range'), `bytes 0-99/${bytes.length}`);
  assert.equal((await part.arrayBuffer()).byteLength, 100);

  const badRange = await fetch(`http://127.0.0.1:${newPort}/my-apps/api/media/mock-video-file-1/file`, {
    headers: { ...headers, Range: `bytes=${bytes.length + 10}-` },
  });
  assert.equal(badRange.status, 416);

  const broken = await fetch(`http://127.0.0.1:${newPort}/my-apps/api/media/mock-broken-video-file-1/file`, { headers });
  assert.equal(broken.status, 200);
  assert.equal(broken.headers.get('content-type'), 'video/mp4');
  const brokenBytes = Buffer.from(await broken.arrayBuffer());
  assert.notEqual(brokenBytes.subarray(4, 8).toString('ascii'), 'ftyp');

  const deleted = await req<{ ok: boolean }>(newPort, '/my-apps/api/media/mock-picture-file-1', { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  const gone = await fetch(`http://127.0.0.1:${newPort}/my-apps/api/media/mock-picture-file-1/file`, { headers });
  assert.equal(gone.status, 404);
});

test('older server answers 404 for todos and media and keeps legacy reminders', async () => {
  const todos = await req<{ error: string }>(oldPort, '/my-apps/api/todos');
  assert.equal(todos.status, 404);
  const media = await req<{ error: string }>(oldPort, '/my-apps/api/media/key');
  assert.equal(media.status, 404);
  const jobs = await req<{ error: string }>(oldPort, '/my-apps/api/media/jobs');
  assert.equal(jobs.status, 404);

  const legacy = await req<{ reminders: Array<Record<string, unknown>> }>(oldPort, '/my-apps/api/reminders?full=1');
  assert.equal(legacy.status, 200);
  assert.ok(legacy.body.reminders.length >= 2);
  assert.equal(legacy.body.reminders[0].kind, undefined);
  assert.equal(legacy.body.reminders[0].state, undefined);
});

test('OpenRouter one-tap connect and pretend callback set the key', async () => {
  const status = await req<{ set: boolean; connect?: boolean }>(newPort, '/my-apps/api/media/key');
  assert.equal(status.status, 200);
  assert.equal(status.body.connect, true);
  const connect = await req<{ url: string }>(newPort, '/my-apps/api/media/key/connect', { method: 'POST', body: '{}' });
  assert.equal(connect.status, 200);
  assert.ok(connect.body.url.startsWith('https://openrouter.ai/auth'));
  const page = await fetch(`http://127.0.0.1:${newPort}/openrouter/auth`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /OpenRouter/);
  const callback = await fetch(`http://127.0.0.1:${newPort}/my-apps/openrouter/callback?code=mock`, { redirect: 'manual' });
  assert.equal(callback.status, 302);
  assert.match(callback.headers.get('location') ?? '', /myagent:\/\/\/media-settings\?openrouter=connected/);
  const after = await req<{ set: boolean; checkedAt: string | null }>(newPort, '/my-apps/api/media/key');
  assert.equal(after.body.set, true);
  assert.ok(after.body.checkedAt);
});

test('chat uploads carry the attached header and the free file retry works once', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const attached = await req<{ upload: { id: string; attachedInChat?: boolean } }>(newPort, '/my-apps/api/media/uploads', {
    method: 'POST',
    headers: { 'Content-Type': 'image/png', 'X-Attached-In-Chat': '1' },
    body: png,
  });
  assert.equal(attached.status, 201);
  assert.equal(attached.body.upload.attachedInChat, true);
  const plain = await req<{ upload: { id: string; attachedInChat?: boolean } }>(newPort, '/my-apps/api/media/uploads', {
    method: 'POST',
    headers: { 'Content-Type': 'image/png' },
    body: png,
  });
  assert.equal(plain.status, 201);
  assert.equal(plain.body.upload.attachedInChat, undefined);

  const retried = await req<{ job: { status: string; files: Array<{ id: string }> } }>(
    newPort,
    '/my-apps/api/media/jobs/mock-job-paid-video-failed/retry',
    { method: 'POST', body: '{}' },
  );
  assert.equal(retried.status, 200);
  assert.equal(retried.body.job.status, 'done');
  assert.equal(retried.body.job.files.length, 1);
});
