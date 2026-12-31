import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';

import { ApiClient, ApiError, MyAppsError } from '../src/api/client.ts';

const port = 37000 + Math.floor(Math.random() * 800);
const token = 'mock-token-4311';
const baseUrl = `http://127.0.0.1:${port}`;
let server: ChildProcess | null = null;

async function waitForPort(p: number): Promise<void> {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${p}/my-apps/health`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The mock server did not start.');
}

function makeClient(useToken: string, base = baseUrl): ApiClient {
  return new ApiClient(
    () => ({ baseUrl: base, token: useToken }),
    (target, init) => fetch(target, init),
  );
}

before(async () => {
  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000', MOCK_RESET: '1' },
    stdio: 'ignore',
  });
  await waitForPort(port);
});

after(() => {
  server?.kill();
});

test('a paused key: the old key gets 429 "Too many wrong keys" and is a refused key', async () => {
  const oldClient = makeClient(token);
  const before = await oldClient.getState();
  assert.ok(before.threadId);

  const rotate = await fetch(`${baseUrl}/mock/key`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'paused-key-18e', paused: true }),
  });
  assert.equal(rotate.status, 200);

  const paused = await oldClient.getState().then(
    () => null,
    (error: unknown) => error,
  );
  assert.ok(paused instanceof ApiError);
  assert.equal(paused.kind, 'auth');
  assert.equal(paused.status, 429);
  assert.match(paused.message, /Too many wrong keys/);

  await assert.rejects(
    () =>
      oldClient.postMessage({
        text: 'hello',
        clientMessageId: '11111111-2222-4333-8444-555555555555',
        threadId: before.threadId,
      }),
    (error: unknown) =>
      error instanceof ApiError &&
      error.kind === 'auth' &&
      error.status === 429 &&
      /Too many wrong keys/.test(error.message),
  );

  // The event stream answers the same way for the old key.
  const controller = new AbortController();
  await assert.rejects(
    () => oldClient.openEvents(controller.signal),
    (error: unknown) => error instanceof ApiError && error.kind === 'auth' && error.status === 429,
  );

  // My apps keeps its own rule: wrong My apps key, not a My Agent auth error.
  await assert.rejects(
    () => oldClient.getMyAppsTodos(),
    (error: unknown) => error instanceof MyAppsError && error.kind === 'wrong_key',
  );

  // The new key works.
  const fresh = makeClient('paused-key-18e');
  const afterPaused = await fresh.getState();
  assert.ok(afterPaused.threadId);
});

test('a key change without paused still answers 401 as before', async () => {
  const currentClient = makeClient('paused-key-18e');
  await currentClient.getState();

  const rotate = await fetch(`${baseUrl}/mock/key`, {
    method: 'POST',
    headers: { Authorization: 'Bearer paused-key-18e', 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'plain-key-18e' }),
  });
  assert.equal(rotate.status, 200);

  await assert.rejects(
    () => currentClient.getState(),
    (error: unknown) =>
      error instanceof ApiError &&
      error.kind === 'auth' &&
      error.status === 401 &&
      /Wrong access token/.test(error.message),
  );

  const fresh = makeClient('plain-key-18e');
  const state = await fresh.getState();
  assert.ok(state.threadId);
});
