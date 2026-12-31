import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';

import { ApiClient, ApiError } from '../src/api/client.ts';

const port = 36000 + Math.floor(Math.random() * 800);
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

function makeClient(useToken: string): ApiClient {
  return new ApiClient(
    () => ({ baseUrl, token: useToken }),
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

test('the key changes while the app is open: saved key is refused with 401, new key works', async () => {
  const client = makeClient(token);
  const before = await client.getState();
  assert.ok(before.threadId);

  // Change the PC key while the app is open, as My Agent does when the owner adds a phone.
  const rotate = await fetch(`${baseUrl}/mock/key`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'new-mock-key-18d' }),
  });
  assert.equal(rotate.status, 200);

  // The old saved key now gets 401 and the client reports it as a refused key.
  await assert.rejects(
    () => client.getState(),
    (error: unknown) =>
      error instanceof ApiError &&
      error.kind === 'auth' &&
      error.status === 401 &&
      /Wrong access token/.test(error.message),
  );
  await assert.rejects(
    () =>
      client.postMessage({
        text: 'hello',
        clientMessageId: '11111111-2222-4333-8444-555555555555',
        threadId: before.threadId,
      }),
    (error: unknown) => error instanceof ApiError && error.kind === 'auth' && error.status === 401,
  );

  // A phone connected with the new key works again.
  const fresh = makeClient('new-mock-key-18d');
  const after = await fresh.getState();
  assert.ok(after.threadId);

  // The key endpoint needs the current key.
  const denied = await fetch(`${baseUrl}/mock/key`, {
    method: 'POST',
    headers: { Authorization: 'Bearer wrong', 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'another' }),
  });
  assert.equal(denied.status, 401);
});
