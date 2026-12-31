import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';

import { ApiClient } from '../src/api/client.ts';
import { layoutForServer } from '../src/lib/my-apps-layout.ts';
import { connectedChannels } from '../src/lib/side-menu.ts';

const port = 35000 + Math.floor(Math.random() * 1000);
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

function makeClient(): ApiClient {
  return new ApiClient(
    () => ({ baseUrl, token }),
    (url, init) => fetch(url, init),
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

test('channels: GET /api/channels uses the engine shape and only connected channels count', async () => {
  const client = makeClient();
  const answer = await client.getChannels();
  assert.equal(Array.isArray(answer.channels.channels), true);
  const telegram = answer.channels.channels.find((entry) => entry.provider === 'telegram');
  assert.equal(telegram?.status, 'configured');
  const connected = connectedChannels(answer);
  assert.deepEqual(connected.map((entry) => entry.name), ['Telegram']);
});

test('layout write: feed and ideas stay at the end for the server of today', async () => {
  const client = makeClient();
  const answer = await client.getMyAppsLayout();
  const layout = layoutForServer({ tabs: ['todo', 'goals', 'library'], hidden: [] });
  const saved = (await client.putMyAppsLayout(layout, answer.revision)) as {
    revision: number;
    tabs: string[];
    hidden: string[];
  };
  assert.deepEqual(saved.tabs, ['todo', 'library', 'feed', 'ideas', 'goals']);
  assert.ok(saved.revision > answer.revision);
});

test('slow answer: a tool step comes in the middle, then the answer ends the work', async () => {
  const client = makeClient();
  const state = await client.getState();
  await client.postMessage({ text: 'give me a slow answer', clientMessageId: crypto.randomUUID(), threadId: state.threadId });
  let sawTool = false;
  let sawWorking = false;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const next = await client.getState();
    if ((next.activity ?? []).some((item) => item.step === 'Searching the web' && item.doing === 'tool')) sawTool = true;
    if (next.turns.some((turn) => turn.status === 'running')) sawWorking = true;
    if (sawTool && next.turns.every((turn) => turn.status !== 'running' && turn.status !== 'queued')) {
      assert.equal((next.activity ?? []).length, 0);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.ok(sawWorking, 'the turn was running');
  assert.ok(sawTool, 'the tool step appeared');
});
