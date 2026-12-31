import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const port = 4600 + Math.floor(Math.random() * 300);
const base = `http://127.0.0.1:${port}`;
const token = 'mock-token-4311';
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
const threadId = '11111111-1111-4111-8111-111111111111';
let server: ChildProcess | null = null;

async function request<T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${base}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
  const body = (await response.json().catch(() => ({}))) as T;
  return { status: response.status, body };
}

async function waitForServer(): Promise<void> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/api/state`, { headers });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The mock server did not start.');
}

async function sendMessage(text: string, extra: Record<string, unknown> = {}) {
  const { status, body } = await request<{ turnId: string; messageId: string }>('/api/messages', {
    method: 'POST',
    body: JSON.stringify({
      text,
      threadId,
      clientMessageId: randomUUID(),
      ...extra,
    }),
  });
  assert.equal(status, 200);
  return body;
}

before(async () => {
  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000' },
    stdio: 'ignore',
  });
  await waitForServer();
});

after(() => {
  server?.kill();
});

test('state lists the bot chats with their last message and status', async () => {
  const { status, body } = await request<{
    bots: Array<{ id: string; name: string; status: string; question: string | null; lastMessage: { text: string } | null; latestReply: { id: string } | null }>;
  }>('/api/state');
  assert.equal(status, 200);
  const inbox = body.bots.find((bot) => bot.id === 'bot-inbox-1');
  const trip = body.bots.find((bot) => bot.id === 'bot-trip-1');
  assert.ok(inbox);
  assert.ok(trip);
  assert.equal(inbox.name, 'Inbox helper');
  assert.equal(inbox.status, 'idle');
  assert.match(inbox.lastMessage?.text ?? '', /two messages need a reply/i);
  assert.ok(inbox.latestReply);
  assert.equal(trip.status, 'needs_you');
  assert.equal(trip.question, 'Which city should I plan for?');
});

test('bot history is separate from the main chat and supports older pages', async () => {
  const main = await request<{ messages: Array<{ text: string }> }>('/api/state');
  assert.equal(main.status, 200);
  assert.ok(!main.body.messages.some((message) => message.text.includes('Tidy my inbox')));
  const page = await request<{ messages: Array<{ id: string; role: string; text: string }>; hasMore: boolean }>(
    '/api/bots/bot-inbox-1/messages',
  );
  assert.equal(page.status, 200);
  assert.equal(page.body.hasMore, false);
  assert.deepEqual(page.body.messages.map((message) => message.role), ['user', 'assistant']);
  const oldest = page.body.messages[0]!;
  const older = await request<{ messages: unknown[]; hasMore: boolean }>(
    `/api/bots/bot-inbox-1/messages?before=${encodeURIComponent((oldest as { createdAt: string }).createdAt ?? '')}&beforeId=${encodeURIComponent(oldest.id)}`,
  );
  assert.equal(older.status, 200);
  assert.equal(older.body.messages.length, 0);
  assert.equal(older.body.hasMore, false);
  const missing = await request<{ error: string }>('/api/bots/bot-missing/messages');
  assert.equal(missing.status, 404);
});

test('a message sent to a bot gets its reply in that bot chat only', async () => {
  const sent = await sendMessage('Hello inbox bot', { botId: 'bot-inbox-1' });
  const deadline = Date.now() + 4000;
  let reply: { role: string; text: string; turnId?: string; botId?: string } | undefined;
  while (Date.now() < deadline) {
    const page = await request<{ messages: Array<{ role: string; text: string; turnId?: string; botId?: string }> }>(
      '/api/bots/bot-inbox-1/messages',
    );
    const saved = page.body.messages.find((message) => message.role === 'user' && message.text === 'Hello inbox bot');
    assert.ok(saved);
    reply = page.body.messages.find((message) => message.role === 'assistant' && message.turnId === sent.turnId);
    if (reply) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(reply, 'the bot reply was saved');
  assert.equal(reply.botId ?? 'bot-inbox-1', 'bot-inbox-1');
  const state = await request<{
    messages: Array<{ text: string }>;
    bots: Array<{ id: string; status: string; lastMessage: { from: string; text: string } | null }>;
  }>('/api/state');
  assert.ok(!state.body.messages.some((message) => message.text === 'Hello inbox bot'));
  const inbox = state.body.bots.find((bot) => bot.id === 'bot-inbox-1');
  assert.equal(inbox?.status, 'idle');
  assert.equal(inbox?.lastMessage?.from, 'bot');
});

test('stop for one bot cancels only that chat', async () => {
  const botTurn = await sendMessage('Plan the weekend', { botId: 'bot-trip-1' });
  const mainTurn = await sendMessage('Plan the weekend');
  // Wait until the bot task exists so the stop has work to cancel.
  const waitDeadline = Date.now() + 2500;
  let started = false;
  while (Date.now() < waitDeadline) {
    const current = await request<{ tasks: Array<{ status: string; botId?: string | null }> }>('/api/state');
    if (current.body.tasks.some((task) => task.botId === 'bot-trip-1' && task.status === 'working')) {
      started = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(started, true, 'the bot task started');
  const stopped = await request<{ ok: boolean }>('/api/thread/stop', {
    method: 'POST',
    body: JSON.stringify({ botId: 'bot-trip-1' }),
  });
  assert.equal(stopped.status, 200);
  const state = await request<{
    turns: Array<{ id: string; status: string; botId?: string | null }>;
    tasks: Array<{ id: string; status: string; botId?: string | null }>;
  }>('/api/state');
  const bot = state.body.turns.find((turn) => turn.id === botTurn.turnId);
  const main = state.body.turns.find((turn) => turn.id === mainTurn.turnId);
  assert.equal(bot?.status, 'cancelled');
  assert.ok(main && (main.status === 'queued' || main.status === 'running'), 'the main turn is still running');
  assert.ok(state.body.tasks.some((task) => task.status === 'cancelled' && task.botId === 'bot-trip-1'));
  const stopMain = await request<{ ok: boolean }>('/api/thread/stop', { method: 'POST', body: '{}' });
  assert.equal(stopMain.status, 200);
  const afterMain = await request<{ turns: Array<{ id: string; status: string }> }>('/api/state');
  assert.equal(afterMain.body.turns.find((turn) => turn.id === mainTurn.turnId)?.status, 'cancelled');
});

test('apps for the orbit include five connected apps with logos', async () => {
  const { status, body } = await request<
    Array<{ slug: string; name: string; status: string; logoUrl?: string }>
  >('/api/apps');
  assert.equal(status, 200);
  const connected = body.filter((app) => app.status === 'connected');
  assert.equal(connected.length, 5);
  for (const app of connected) {
    assert.ok(app.name);
    assert.match(app.logoUrl ?? '', /^\/api\/apps\/[^/]+\/logo$/);
  }
  const logo = await fetch(`${base}${connected[0]!.logoUrl}`, { headers });
  assert.equal(logo.status, 200);
  assert.match(logo.headers.get('content-type') ?? '', /image\/png/);
  const bytes = Buffer.from(await logo.arrayBuffer());
  assert.deepEqual([...bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  const unknown = await fetch(`${base}/api/apps/unknown-app/logo`, { headers });
  assert.equal(unknown.status, 404);
  const state = await request<{ ownerName?: string }>('/api/state');
  assert.equal(state.body.ownerName, 'Alex');
});

test('MOCK_EMPTY starts with empty feed, goals, library and memory', async () => {
  const emptyPort = port + 401;
  const emptyBase = `http://127.0.0.1:${emptyPort}`;
  const child = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: {
      ...process.env,
      PORT: String(emptyPort),
      MOCK_KEEPALIVE_MS: '60000',
      MOCK_EMPTY: '1',
      MOCK_NO_APPS: '1',
      MOCK_OWNER_NAME: '',
    },
    stdio: 'ignore',
  });
  try {
    const deadline = Date.now() + 8000;
    let ready = false;
    while (Date.now() < deadline && !ready) {
      try {
        const response = await fetch(`${emptyBase}/api/state`, { headers });
        ready = response.ok;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    assert.equal(ready, true, 'the empty mock server started');
    const stateResponse = await fetch(`${emptyBase}/api/state`, { headers });
    const state = (await stateResponse.json()) as {
      messages: unknown[];
      tasks: unknown[];
      ownerName?: string;
    };
    assert.equal(stateResponse.status, 200);
    assert.equal(state.messages.length, 0);
    assert.equal(state.tasks.length, 0);
    assert.equal(state.ownerName, undefined);
    const schedules = await fetch(`${emptyBase}/api/schedules`, { headers }).then((r) => r.json());
    assert.equal(schedules.length, 0);
    const runs = await fetch(`${emptyBase}/api/schedule-runs`, { headers }).then((r) => r.json());
    assert.equal(runs.runs.length, 0);
    const artifacts = await fetch(`${emptyBase}/api/artifacts`, { headers }).then((r) => r.json());
    assert.equal(artifacts.artifacts.length, 0);
    const memory = await fetch(`${emptyBase}/api/memory`, { headers }).then((r) => r.json());
    assert.equal(memory.notes.length, 0);
    assert.equal(memory.archive.length, 0);
    const apps = await fetch(`${emptyBase}/api/apps`, { headers }).then((r) => r.json());
    assert.equal(apps.length, 0);
  } finally {
    child.kill();
  }
});

test('POST /api/bots creates a chat with a greeting and follows the name rules', async () => {
  const created = await request<{ id: string; name: string; status: string }>('/api/bots', {
    method: 'POST',
    body: JSON.stringify({ name: '  Cooking   club  ' }),
  });
  assert.equal(created.status, 200);
  assert.equal(created.body.name, 'Cooking club');
  assert.ok(created.body.id);
  assert.equal(created.body.status, 'idle');

  const state = await request<{ bots: Array<{ id: string; name: string }> }>('/api/state');
  assert.ok(state.body.bots.some((bot) => bot.id === created.body.id && bot.name === 'Cooking club'));

  const page = await request<{ messages: Array<{ role: string; text: string }>; hasMore: boolean }>(
    `/api/bots/${encodeURIComponent(created.body.id)}/messages`,
  );
  assert.equal(page.status, 200);
  assert.ok(page.body.messages.length >= 1);
  assert.equal(page.body.messages[0]!.role, 'assistant');
  assert.match(page.body.messages[0]!.text, /Cooking club/);

  for (const takenName of ['cooking CLUB', 'Nod', 'nod']) {
    const taken = await request<{ error: string }>('/api/bots', {
      method: 'POST',
      body: JSON.stringify({ name: takenName }),
    });
    assert.equal(taken.status, 409);
    assert.ok(taken.body.error);
  }

  for (const bad of ['', '   ', 'x'.repeat(25)]) {
    const refused = await request<{ error: string }>('/api/bots', {
      method: 'POST',
      body: JSON.stringify({ name: bad }),
    });
    assert.equal(refused.status, 400);
    assert.ok(refused.body.error);
  }

  const extra = await request<{ error: string }>('/api/bots', {
    method: 'POST',
    body: JSON.stringify({ name: 'Books', somethingElse: 'x' }),
  });
  assert.equal(extra.status, 400);
  const after = await request<{ bots: Array<{ name: string }> }>('/api/state');
  assert.ok(!after.body.bots.some((bot) => bot.name === 'Books'));
  // The engine allows a job on create (../nod/src/server/bots.ts botCreate).
  const withJob = await request<{ job: string }>('/api/bots', {
    method: 'POST',
    body: JSON.stringify({ name: 'Goal test', job: 'Goal: Health' }),
  });
  assert.equal(withJob.status, 200);
  assert.equal(withJob.body.job, 'Goal: Health');
});

test('the sign-in scenario writes an angle-bracket markdown link', async () => {
  const sent = await sendMessage('sign in to gmail');
  const deadline = Date.now() + 3000;
  let text = '';
  while (Date.now() < deadline) {
    const state = await request<{ messages: Array<{ replyToMessageId?: string; text: string }> }>('/api/state');
    const reply = state.body.messages.find((message) => message.replyToMessageId === sent.messageId);
    if (reply) {
      text = reply.text;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.match(text, /\[Sign in to Gmail\]\(<http:\/\/[^>]+\/mock-signin\/gmail>\)/);
});
