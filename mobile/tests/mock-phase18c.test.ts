import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

import { ApiClient, ApiError } from '../src/api/client.ts';
import type { AppState } from '../src/api/types.ts';
import {
  BrowserFrameParser,
  browserFrameMime,
  browserKeyInput,
  browserMoveInput,
  browserPresence,
  browserScrollInput,
  browserTapInputs,
  browserTextInputs,
  openBrowserHandoff,
} from '../src/lib/browser.ts';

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

function makeClient(url: string = baseUrl): ApiClient {
  return new ApiClient(
    () => ({ baseUrl: url, token }),
    (target, init) => fetch(target, init),
  );
}

async function waitForState(client: ApiClient, pick: (state: AppState) => boolean): Promise<AppState> {
  const deadline = Date.now() + 6000;
  let last: AppState | null = null;
  while (Date.now() < deadline) {
    last = await client.getState();
    if (pick(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error('The mock state did not reach the expected shape.');
}

interface BrowserDebug {
  currentBrowser: { browserId: string; title: string; status: string; lastActivityAt: string } | null;
  handoff: {
    turnId: string;
    messageId: string;
    taskId: string;
    closed: boolean;
    frames: number;
    acked: number;
    loginSaved: boolean;
    navigation: string[];
  } | null;
  inputs: Array<{ at: string; inputs: Array<Record<string, unknown>> }>;
}

async function debugBrowser(url: string = baseUrl): Promise<BrowserDebug> {
  const response = await fetch(`${url}/mock/browser`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  return (await response.json()) as BrowserDebug;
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

test('browser handoff: card opens it, stream sends a fake picture, inputs and done work', async () => {
  const client = makeClient();
  const initial = await client.getState();
  await client.postMessage({
    text: 'please open the browser for the pharmacy',
    clientMessageId: randomUUID(),
    threadId: initial.threadId,
  });
  const state = await waitForState(client, (s) => s.turns.some((turn) => Boolean(turn.handoffMessageId)));
  const handoff = openBrowserHandoff(state.turns);
  assert.ok(handoff, 'an open browser handoff exists');
  const turn = state.turns.find((row) => row.id === handoff!.turnId);
  assert.equal(turn?.status, 'waiting');
  const card = (state.messages ?? []).find((message) => message.id === handoff!.messageId);
  assert.ok(card, 'the assistant message of the handoff is in the chat');
  assert.equal(card?.role, 'assistant');
  const task = (state.tasks ?? []).find((row) => row.browserHandoff);
  assert.ok(task, 'a browser handoff task exists');
  assert.equal(task?.status, 'needs_you');

  const current = await client.getCurrentBrowser();
  assert.ok(current.currentBrowser);
  assert.equal(current.currentBrowser?.status, 'waiting');
  assert.equal(browserPresence({ currentBrowser: current.currentBrowser, turns: state.turns, tasks: state.tasks }), 'needs');

  // The single screen picture stays with the handoff while the owner has it.
  await assert.rejects(
    () => client.getBrowserScreen(),
    (error: unknown) => error instanceof ApiError && error.status === 423,
  );

  // The live stream sends length-prefixed PNG frames.
  const controller = new AbortController();
  const stream = await client.openBrowserHandoffStream(handoff!.turnId, 'view-1', controller.signal);
  assert.equal(stream.status, 200);
  const reader = stream.body!.getReader();
  const parser = new BrowserFrameParser();
  const frames: Uint8Array[] = [];
  const deadline = Date.now() + 5000;
  while (frames.length === 0 && Date.now() < deadline) {
    const next = await reader.read();
    if (next.done) break;
    if (next.value && next.value.length > 0) frames.push(...parser.push(next.value));
  }
  assert.ok(frames.length >= 1, 'at least one frame arrived');
  assert.equal(browserFrameMime(frames[0]!), 'image/png');
  assert.deepEqual(Array.from(frames[0]!.subarray(0, 4)), [0x89, 0x50, 0x4e, 0x47]);
  await reader.cancel().catch(() => undefined);
  controller.abort();

  const ack = await client.ackBrowserHandoffFrame(handoff!.turnId, 'view-1');
  assert.equal(ack.ok, true);
  assert.equal(ack.origin, 'https://example.com/inbox');

  // Tap, drag scroll, key and typed text all go to the page.
  const wheel = browserScrollInput({ deltaX: 0, deltaY: 120 });
  const key = browserKeyInput('Enter');
  assert.ok(wheel);
  assert.ok(key);
  const inputs = [
    ...browserTapInputs({ x: 0.5, y: 0.25 }),
    browserMoveInput({ x: 0.1, y: 0.2 }),
    wheel!,
    key!,
    ...browserTextInputs('code 1234'),
  ];
  const accepted = await client.browserHandoffInputs(handoff!.turnId, inputs);
  assert.equal(accepted.ok, true);

  // Bad inputs are refused with the server rules.
  await assert.rejects(
    () =>
      client.browserHandoffInputs(handoff!.turnId, [
        { type: 'key', key: 'Ctrl-A' },
      ]),
    (error: unknown) => error instanceof ApiError && error.status === 400 && error.code === 'invalid_input',
  );
  await assert.rejects(
    () => client.browserHandoffInputs(handoff!.turnId, []),
    (error: unknown) => error instanceof ApiError && error.status === 400,
  );

  assert.equal((await client.navigateBrowserHandoff(handoff!.turnId, 'back')).ok, true);
  assert.equal((await client.navigateBrowserHandoff(handoff!.turnId, 'reload')).ok, true);

  const debug = await debugBrowser();
  assert.ok(debug.handoff);
  assert.equal(debug.handoff?.frames >= 1, true);
  assert.equal(debug.handoff?.acked, 1);
  assert.deepEqual(debug.handoff?.navigation, ['back', 'reload']);
  const received = debug.inputs.flatMap((entry) => entry.inputs);
  assert.ok(received.some((input) => input.type === 'mouse' && input.event === 'down' && input.x === 0.5 && input.y === 0.25));
  assert.ok(received.some((input) => input.type === 'wheel' && input.deltaY === 120));
  assert.ok(received.some((input) => input.type === 'key' && input.key === 'Enter'));
  assert.ok(received.some((input) => input.type === 'text' && input.text === 'code 1234'));

  // Done gives control back and offers a saved login.
  const done = await client.finishBrowserHandoff(handoff!.turnId);
  assert.equal(done.ok, true);
  assert.deepEqual(done.savableLogin, { host: 'example.com' });
  const saved = await client.saveBrowserHandoffLogin(handoff!.turnId);
  assert.equal(saved.ok, true);

  const doneDebug = await debugBrowser();
  assert.equal(doneDebug.handoff?.closed, true);
  assert.equal(doneDebug.handoff?.loginSaved, true);

  // The turn no longer waits for the owner and the task is done.
  const after = await client.getState();
  const doneTurn = after.turns.find((row) => row.id === handoff!.turnId);
  assert.equal(doneTurn?.handoffMessageId, null);
  assert.equal(doneTurn?.status, 'succeeded');
  const doneTask = (after.tasks ?? []).find((row) => row.id === doneDebug.handoff?.taskId);
  assert.equal(doneTask?.status, 'done');
  assert.equal(openBrowserHandoff(after.turns), null);

  // After Done the stream and inputs are closed.
  await assert.rejects(
    () => client.openBrowserHandoffStream(handoff!.turnId, 'view-2', AbortSignal.timeout(3000)),
    (error: unknown) => error instanceof ApiError && error.status === 423,
  );
  await assert.rejects(
    () => client.browserHandoffInputs(handoff!.turnId, browserTapInputs({ x: 0.5, y: 0.5 })),
    (error: unknown) => error instanceof ApiError && error.status === 423,
  );
  await assert.rejects(
    () => client.finishBrowserHandoff(handoff!.turnId),
    (error: unknown) => error instanceof ApiError && error.status === 423,
  );
});

test('agent uses the browser alone: green presence and one screen picture per call', async () => {
  const client = makeClient();
  const initial = await client.getState();
  await client.postMessage({
    text: 'browse an example page for me',
    clientMessageId: randomUUID(),
    threadId: initial.threadId,
  });
  const state = await waitForState(client, (s) =>
    (s.messages ?? []).some((message) => message.role === 'assistant' && message.text.includes('reading the example page')),
  );
  const lastTurn = state.turns[state.turns.length - 1];
  assert.equal(lastTurn?.status, 'succeeded');
  assert.equal(openBrowserHandoff(state.turns), null);

  const current = await client.getCurrentBrowser();
  assert.equal(current.currentBrowser?.status, 'running');
  assert.equal(browserPresence({ currentBrowser: current.currentBrowser, turns: state.turns, tasks: state.tasks }), 'using');

  const screen = await client.getBrowserScreen();
  assert.equal(screen.type, 'image/png');
  assert.ok(screen.base64.length > 20);
  assert.ok(screen.capturedAt);
  assert.equal(screen.screenState, 'active');
  const bytes = Buffer.from(screen.base64, 'base64');
  assert.deepEqual(Array.from(bytes.subarray(0, 4)), [0x89, 0x50, 0x4e, 0x47]);

  // No handoff is open, so the handoff stream refuses.
  await assert.rejects(
    () => client.openBrowserHandoffStream('no-hand-off', 'view-x', AbortSignal.timeout(3000)),
    (error: unknown) => error instanceof ApiError && error.status === 423,
  );
});

test('clear words when the server has no browser or is not reachable', async () => {
  const oldPort = port + 1;
  const oldServer = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(oldPort), MOCK_NO_BROWSER: '1', MOCK_KEEPALIVE_MS: '60000' },
    stdio: 'ignore',
  });
  try {
    await waitForPort(oldPort);
    const oldClient = makeClient(`http://127.0.0.1:${oldPort}`);
    await assert.rejects(
      () => oldClient.getCurrentBrowser(),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
    await assert.rejects(
      () => oldClient.getBrowserScreen(),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
    await assert.rejects(
      () => oldClient.openBrowserHandoffStream('turn-x', 'view-x', AbortSignal.timeout(3000)),
      (error: unknown) => error instanceof ApiError && error.status === 404,
    );
  } finally {
    oldServer.kill();
  }

  const offline = makeClient('http://127.0.0.1:1');
  await assert.rejects(
    () => offline.getBrowserScreen(),
    (error: unknown) => error instanceof ApiError && error.kind === 'not_reachable',
  );
  await assert.rejects(
    () => offline.openBrowserHandoffStream('turn-x', 'view-x', AbortSignal.timeout(3000)),
    (error: unknown) => error instanceof ApiError && error.kind === 'not_reachable',
  );
});
