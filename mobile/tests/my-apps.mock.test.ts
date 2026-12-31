import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const port = 30000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${port}/my-apps`;
const token = 'mock-token-4311';
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
let server: ChildProcess | null = null;

async function request<T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  const body = (await response.json().catch(() => ({}))) as T;
  return { status: response.status, body };
}

before(async () => {
  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000' },
    stdio: 'ignore',
  });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/state`, { headers });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The mock server did not start.');
});

after(() => {
  server?.kill();
});

test('the mock My apps service needs the token and answers health', async () => {
  const noAuth = await fetch(`${base}/health`);
  assert.equal(noAuth.status, 401);
  const health = await request<{ ok: boolean }>('/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);
});

test('the list holds the shopping list and the page follows the page contract', async () => {
  const list = await request<{ revision: number; apps: Array<{ id: string; name: string; itemCount: number; icon: string }> }>(
    '/api/apps',
  );
  assert.equal(list.status, 200);
  assert.ok(list.body.apps.length >= 1);
  const app = list.body.apps[0];
  assert.ok(app);
  assert.equal(app.name, 'Shopping list');
  assert.equal(app.itemCount, 2);

  const detail = await request<{ html: string; actions: Array<{ id: string; label: string; prompt: string }>; version: number }>(
    `/api/apps/${app.id}`,
  );
  assert.equal(detail.status, 200);
  assert.ok(detail.body.html.includes('window.myApp'));
  assert.ok(detail.body.html.includes('myApp.items'));
  assert.ok(detail.body.html.includes('myApp.onChange'));
  assert.ok(detail.body.html.includes('dir="auto"'));
  assert.ok(detail.body.html.includes('textContent'));
  assert.equal(detail.body.actions[0]?.id, 'tidy');
});

test('two reminders exist: one two minutes from start, once, and one weekly', async () => {
  const answer = await request<{
    reminders: Array<{ id: string; text: string; date: string; time: string; repeat: string; appName?: string; days?: number[] }>;
  }>('/api/reminders');
  assert.equal(answer.status, 200);
  const timed = answer.body.reminders.filter((reminder) => (reminder as { kind?: string }).kind !== 'todo');
  assert.equal(timed.length, 2);
  const once = timed.find((reminder) => reminder.repeat === 'none');
  const weekly = timed.find((reminder) => reminder.repeat === 'weekly');
  assert.ok(once);
  assert.ok(weekly);
  assert.equal(once.appName, 'Shopping list');
  const when = new Date(`${once.date}T${once.time}:00`);
  const minutes = (when.getTime() - Date.now()) / 60000;
  assert.ok(minutes > 0.5 && minutes <= 3, `reminder is ${minutes} minutes away`);
  assert.deepEqual(weekly.days, [1]);
});

test('items can be added, updated with merge and null removal, and deleted', async () => {
  const list = await request<{ apps: Array<{ id: string }> }>('/api/apps');
  const appId = list.body.apps[0]?.id ?? '';
  const created = await request<{ item: { id: string; name: string; done: boolean; note?: string }; revision: number }>(
    `/api/apps/${appId}/items`,
    { method: 'POST', body: JSON.stringify({ collection: 'shopping', fields: { name: 'Eggs', done: false, note: 'six' } }) },
  );
  assert.equal(created.status, 201);
  const itemId = created.body.item.id;
  assert.equal(created.body.item.name, 'Eggs');

  const updated = await request<{ item: { done: boolean; note?: string }; revision: number }>(
    `/api/apps/${appId}/items/${itemId}`,
    { method: 'PATCH', body: JSON.stringify({ fields: { done: true, note: null } }) },
  );
  assert.equal(updated.status, 200);
  assert.equal(updated.body.item.done, true);
  assert.equal('note' in updated.body.item, false);
  assert.ok(updated.body.revision > created.body.revision);

  const removed = await request<{ ok: boolean; revision: number }>(`/api/apps/${appId}/items/${itemId}`, {
    method: 'DELETE',
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.ok, true);

  const again = await request<{ ok: boolean }>(`/api/apps/${appId}/items/${itemId}`, { method: 'DELETE' });
  assert.equal(again.status, 200);
});

test('the assistant add-item endpoint adds to the list and wakes /api/changes', async () => {
  const before = await request<{ revision: number }>('/api/changes?since=0');
  assert.equal(before.status, 200);
  const current = before.body.revision;
  const waiting = request<{ revision: number }>(`/api/changes?since=${current}`);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const addedResponse = await fetch(`http://127.0.0.1:${port}/mock/my-apps/add-item`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'Coffee' }),
  });
  const added = {
    status: addedResponse.status,
    body: (await addedResponse.json()) as { item: { name: string }; revision: number },
  };
  assert.equal(added.status, 201);
  assert.equal(added.body.item.name, 'Coffee');
  const woken = await waiting;
  assert.ok(woken.body.revision > current);

  const immediate = await request<{ revision: number }>(`/api/changes?since=${current}`);
  assert.equal(immediate.body.revision, woken.body.revision);
});

test('reminders can be deleted and the layout checks its own revision', async () => {
  const reminders = await request<{ reminders: Array<{ id: string }> }>('/api/reminders');
  const id = reminders.body.reminders[0]?.id ?? '';
  const deleted = await request<{ ok: boolean; revision: number }>(`/api/reminders/${id}`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.ok, true);

  const layout = await request<{ revision: number; tabs: string[]; hidden: string[] }>('/api/layout?builtins=2');
  assert.equal(layout.status, 200);
  assert.equal(layout.body.revision, 1);
  assert.deepEqual(layout.body.tabs, ['feed', 'todo', 'goals', 'library', 'ideas']);
  const allBuiltins = ['feed', 'todo', 'ideas', 'goals', 'library'];
  const conflict = await request<{ error: string }>('/api/layout?builtins=2', {
    method: 'PUT',
    body: JSON.stringify({ revision: 0, tabs: allBuiltins, hidden: [] }),
  });
  assert.equal(conflict.status, 409);
  const saved = await request<{ revision: number; tabs: string[]; hidden: string[] }>('/api/layout?builtins=2', {
    method: 'PUT',
    body: JSON.stringify({ revision: layout.body.revision, tabs: ['library', 'feed', 'todo', 'ideas', 'goals'], hidden: [] }),
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.revision, 2);
  assert.deepEqual(saved.body.tabs, ['library', 'feed', 'todo', 'ideas', 'goals']);
});

test('a picture goes up and comes back, with its bytes checked', async () => {
  const list = await request<{ apps: Array<{ id: string }> }>('/api/apps');
  const appId = list.body.apps[0]?.id ?? '';
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const upload = await fetch(`${base}/api/apps/${appId}/pictures`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png' },
    body: png,
  });
  assert.equal(upload.status, 201);
  const answer = (await upload.json()) as { picture: { id: string }; reference: string };
  assert.equal(answer.reference, `picture:${answer.picture.id}`);
  const download = await fetch(`${base}/api/apps/${appId}/pictures/${answer.picture.id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'image/png');
  const bytes = new Uint8Array(await download.arrayBuffer());
  assert.deepEqual([...bytes], [...png]);

  const bad = await fetch(`${base}/api/apps/${appId}/pictures`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png' },
    body: new TextEncoder().encode('not a picture'),
  });
  assert.equal(bad.status, 400);
});

test('an item with a reserved field is refused with a clear text', async () => {
  const list = await request<{ apps: Array<{ id: string }> }>('/api/apps');
  const appId = list.body.apps[0]?.id ?? '';
  const result = await request<{ error: string }>(`/api/apps/${appId}/items`, {
    method: 'POST',
    body: JSON.stringify({ id: randomUUID(), collection: 'shopping', fields: { id: 'x' } }),
  });
  assert.equal(result.status, 400);
  assert.ok(result.body.error.includes('reserved'));
});
