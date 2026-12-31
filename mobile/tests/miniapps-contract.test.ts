// Contract tests: the phone's real ApiClient against the real ../miniapps service.
// The service runs on a free port with its own temporary data folder, and a
// local fake OpenRouter so that the media routes answer without the network.

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { ApiClient, MyAppsError } from '../src/api/client.ts';
import { layoutForServer, sanitizeLayout } from '../src/lib/my-apps-layout.ts';
// The service's own test fake; only its HTTP server on 127.0.0.1 is used.
// @ts-expect-error plain .mjs test helper of the service
import { startFakeOpenRouter, TEST_KEY } from '../../miniapps/tests/openrouter-fake.mjs';

const MINIAPPS_ROOT = path.resolve(import.meta.dirname, '..', '..', 'miniapps');
const PHONE_KEY = 'phone-key-for-contract-0123456789';
const MCP_KEY = 'mcp-key-for-contract-0123456789-abcdef';
const PHONE_KEY_SHA256 = createHash('sha256').update(PHONE_KEY, 'utf8').digest('hex');
const VALID_HTML =
  '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<style>body{background:var(--bg);color:var(--ink);font-family:var(--font)}</style></head><body>' +
  '<button id="b" type="button">Add</button>' +
  '<script>window.myApp.items("items").then(function(){});</script></body></html>';

let server: ChildProcess | null = null;
let dataDir = '';
let baseUrl = '';
let fake: { origin: string; close: () => Promise<void> } | null = null;
let client: ApiClient;
let rpcId = 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

async function mcpTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${MCP_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: ++rpcId,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const body = (await response.json()) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
  const result = body.result;
  assert.ok(result && !result.isError, `MCP ${name} failed: ${JSON.stringify(body).slice(0, 400)}`);
  const text = result.content?.[0]?.text ?? '';
  return JSON.parse(text) as unknown;
}

before(async () => {
  fake = (await startFakeOpenRouter()) as { origin: string; close: () => Promise<void> };
  const port = await freePort();
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-contract-'));
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    HOST: '127.0.0.1',
    PORT: String(port),
    DATA_FILE: path.join(dataDir, 'my-apps.db'),
    PHONE_KEY_SHA256,
    MCP_KEY,
    CHANGES_WAIT_MS: '300',
    OPENROUTER_ORIGIN: fake.origin,
    TZ: 'Europe/London',
  };
  server = spawn(process.execPath, ['server.mjs'], {
    cwd: MINIAPPS_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 12000;
  let up = false;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) break;
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.status === 200) {
        up = true;
        break;
      }
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!up) throw new Error('The real My apps service did not start.');
  client = new ApiClient(() => ({ baseUrl, token: PHONE_KEY }), (target, init) => fetch(target, init));
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill('SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (server.exitCode === null) server.kill('SIGKILL');
  }
  await fake?.close().catch(() => undefined);
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

test('health, list, one app and its lastChange work against the real service', async () => {
  await client.myAppsHealth();
  const created = (await mcpTool('app_create', {
    name: 'Contract list',
    icon: '🛒',
    description: 'Made for the contract test.',
    html: VALID_HTML,
    actions: [{ id: 'tidy', label: 'Tidy the list', prompt: 'Tidy the shopping list.' }],
  })) as { app: { id: string } };
  const appId = created.app.id;

  const list = await client.getMyApps();
  assert.ok(list.revision > 0);
  const summary = list.apps.find((app) => app.id === appId);
  assert.ok(summary, 'the new app is in the list');
  assert.equal(summary.name, 'Contract list');
  assert.equal(summary.lastChange, 'created');
  assert.equal(summary.appears, null);

  const detail = await client.getMyApp(appId);
  assert.equal(detail.app.id, appId);
  assert.ok(detail.app.html.includes('window.myApp'));
  assert.equal(detail.app.actions[0]?.id, 'tidy');
  assert.ok(detail.revision > 0);
});

test('layout reads and writes the flat form the real service uses', async () => {
  const answer = await client.getMyAppsLayout();
  assert.ok(answer.revision >= 1);
  assert.ok(answer.layout.tabs.includes('todo'));
  assert.ok(Array.isArray(answer.layout.hidden));

  const clean = sanitizeLayout({
    tabs: ['todo', 'library', 'app:11111111-2222-4333-8444-555555555555'],
    hidden: [],
  });
  // The app id above does not exist on the service: save a layout with real builtins only.
  const safe = sanitizeLayout({ tabs: ['todo', 'library'], hidden: [] });
  const body = layoutForServer(safe);
  for (const builtin of ['feed', 'todo', 'ideas', 'goals', 'library']) {
    assert.ok(body.tabs.includes(builtin), `the server layout needs ${builtin}`);
  }
  void clean;
  const saved = await client.putMyAppsLayout(body, answer.revision);
  assert.ok(saved && typeof saved === 'object');
  const again = await client.getMyAppsLayout();
  assert.equal(again.revision, answer.revision + 1);
  assert.ok(again.layout.tabs.includes('todo'));
  assert.ok(again.layout.tabs.includes('library'));
  // A stale revision is a conflict, not a silent overwrite.
  await assert.rejects(() => client.putMyAppsLayout(body, answer.revision));
});

test('changes, items and pictures work against the real service', async () => {
  const list = await client.getMyApps();
  const appId = list.apps[0]?.id ?? '';
  assert.ok(appId);
  const revision = await client.getMyAppsChanges(0);
  assert.ok(revision >= list.revision);

  const added = (await client.addMyAppItem(appId, {
    collection: 'shopping',
    fields: { name: 'Milk', done: false },
  })) as { item: { id: string } };
  const itemId = added.item.id;
  const items = await client.getMyAppItems(appId);
  assert.ok(items.items.some((item) => item.id === itemId && item.collection === 'shopping'));
  await client.updateMyAppItem(appId, itemId, { done: true });
  const afterUpdate = await client.getMyAppItems(appId);
  assert.equal(afterUpdate.items.find((item) => item.id === itemId)?.done, true);
  await client.deleteMyAppItem(appId, itemId);

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const reference = await client.uploadMyAppPicture(appId, png, 'image/png');
  assert.match(reference, /^picture:[0-9a-f-]{36}$/);
  const picture = await client.getMyAppPicture(appId, reference.slice('picture:'.length));
  assert.equal(picture.type, 'image/png');
  assert.equal(picture.base64.length > 0, true);

  await client.patchMyApp(appId, { appears: { days: [1, 2, 3, 4, 5], from: '08:00', to: '16:00' } });
  const detail = await client.getMyApp(appId);
  assert.deepEqual(detail.app.appears, { days: [1, 2, 3, 4, 5], from: '08:00', to: '16:00' });
});

test('reminders, to-dos and their actions work against the real service', async () => {
  const meta = () => ({ clientId: randomUUID(), at: new Date().toISOString() });
  const timed = await client.createMyAppReminder(
    { text: 'Call the bank', date: '2027-01-05', time: '09:00', repeat: 'none' },
    meta(),
  );
  const reminderId = timed.reminder.id;
  assert.equal(timed.reminder.kind, 'timed');

  const legacy = await client.getMyAppReminders();
  assert.ok(legacy.reminders.some((reminder) => reminder.id === reminderId));
  const full = await client.getMyAppsRemindersFull();
  assert.ok(full.reminders.some((reminder) => reminder.id === reminderId));

  await client.updateMyAppReminderFull(reminderId, { text: 'Call the bank at noon', time: '12:00' }, meta());
  await client.doneMyAppReminder(reminderId, meta());
  await client.doneMyAppReminder(reminderId, meta(), true);
  await client.snoozeMyAppReminder(reminderId, { date: '2027-01-06', time: '10:00' }, meta());
  await client.deleteMyAppReminder(reminderId);

  const todo = await client.createMyAppsTodo({ text: 'Buy bread', due: '2027-01-05' }, meta());
  const todoId = todo.reminder.id;
  assert.equal(todo.reminder.kind, 'todo');
  await client.patchMyAppsTodo(todoId, { note: 'From the bakery' }, meta());
  await client.doneMyAppsTodo(todoId, meta());
  await client.doneMyAppsTodo(todoId, meta(), true);
  const todos = await client.getMyAppsTodos();
  assert.ok(todos.todos.some((entry) => entry.id === todoId));
  await client.patchMyAppsTodoSettings({ dailyAt: '08:30' });
  const settings = await client.getMyAppsTodos();
  assert.equal(settings.dailyAt, '08:30');
  await client.deleteMyAppsTodo(todoId);
});

test('media settings, key, uploads and jobs work against the real service', async () => {
  const key = await client.getMediaKeyStatus();
  assert.equal(key.set, false);
  assert.equal(key.connect, false);

  await client.putMediaKey(TEST_KEY);
  const connected = await client.getMediaKeyStatus();
  assert.equal(connected.set, true);
  await client.deleteMediaKey();
  assert.equal((await client.getMediaKeyStatus()).set, false);

  const models = await client.getMediaModels('picture');
  assert.ok(models.models.length > 0);
  const settings = await client.getMediaSettings();
  assert.ok(typeof settings.dailyLimitUsd === 'number');
  const patched = await client.patchMediaSettings({ dailyLimitUsd: 7 });
  assert.ok(patched && typeof patched === 'object');
  assert.equal((await client.getMediaSettings()).dailyLimitUsd, 7);

  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const upload = await client.uploadMediaPicture(png, 'image/png');
  assert.ok(upload.upload.id);
  await client.deleteMediaItem(upload.upload.id);

  const jobs = await client.getMediaJobs();
  assert.ok(Array.isArray(jobs));

  // A daily limit of zero holds a new picture job in "waiting", so confirm and stop can be checked.
  await client.patchMediaSettings({ dailyLimitUsd: 0 });
  await client.putMediaKey(TEST_KEY);
  const makePictureJob = async (prompt: string): Promise<{ id: string; status: string }> => {
    const response = await fetch(`${baseUrl}/my-apps/api/media/jobs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${PHONE_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: randomUUID(),
        kind: 'picture',
        model: 'meta/muse-image-2',
        prompt,
        count: 1,
      }),
    });
    const text = await response.text();
    assert.ok(response.status === 201 || response.status === 200, `the service refused a picture job: ${response.status} ${text}`);
    return (JSON.parse(text) as { job: { id: string; status: string } }).job;
  };
  const toConfirm = await makePictureJob('A blue mug on a table');
  const listed = await client.getMediaJobs();
  assert.ok(listed.some((job) => job.id === toConfirm.id));
  const one = await client.getMediaJob(toConfirm.id);
  assert.equal(one.id, toConfirm.id);
  assert.equal(one.status, 'waiting');
  const confirmed = await client.confirmMediaJob(toConfirm.id, { estimate: one.estimateKnown ? one.estimateUsd : null });
  assert.equal(confirmed.id, toConfirm.id);
  await client.deleteMediaItem(toConfirm.id);

  const toStop = await makePictureJob('A red cup on a shelf');
  const waiting = await client.getMediaJob(toStop.id);
  assert.equal(waiting.canStop, true);
  const stopped = await client.stopMediaJob(toStop.id);
  assert.equal(stopped.id, toStop.id);
  assert.equal(stopped.status, 'stopped');
  // Service rule: only a failed video with a download link can be tried again.
  await assert.rejects(
    () => client.retryMediaJob(toStop.id),
    (error: unknown) => error instanceof MyAppsError && error.kind === 'conflict' && error.status === 409,
  );
  await client.deleteMediaItem(toStop.id);
  await client.patchMediaSettings({ dailyLimitUsd: 7 });
  await client.deleteMediaKey();
});

test('delete of an app removes it from the list and from a fresh detail read', async () => {
  const created = (await mcpTool('app_create', {
    name: 'Contract delete',
    icon: '📝',
    description: '',
    html: VALID_HTML,
  })) as { app: { id: string } };
  const appId = created.app.id;
  const answer = await client.deleteMyApp(appId);
  assert.equal(answer.ok, true);
  const list = await client.getMyApps();
  assert.equal(list.apps.some((app) => app.id === appId), false);
  await assert.rejects(() => client.getMyApp(appId));
});
