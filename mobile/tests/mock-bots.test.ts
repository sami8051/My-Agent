import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';

const port = 31000 + Math.floor(Math.random() * 1000);
const token = 'mock-token-4311';
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
let server: ChildProcess | null = null;

async function waitFor(p: number): Promise<void> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${p}/my-apps/health`, { headers });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The mock server did not start.');
}

async function req<T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers ?? {}) },
  });
  const body = (await response.json().catch(() => ({}))) as T;
  return { status: response.status, body };
}

before(async () => {
  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000' },
    stdio: 'ignore',
  });
  await waitFor(port);
});

after(() => {
  server?.kill();
});

test('seeded chats cover pictures, emoji, no picture, Persian, every state and a gone model', async () => {
  const state = await req<{ bots: Array<{ id: string; name: string; avatar: string; status: string; model: { connectionId: string; modelId: string } }> }>('/api/state');
  assert.equal(state.status, 200);
  const bots = state.body.bots;
  assert.ok(bots.some((bot) => bot.avatar.startsWith('/api/artifacts/')));
  assert.ok(bots.some((bot) => bot.avatar === '✈️'));
  assert.ok(bots.some((bot) => bot.avatar === ''));
  assert.ok(bots.some((bot) => bot.name === 'آشپزی'));
  for (const status of ['idle', 'working', 'needs_you', 'failed']) {
    assert.ok(bots.some((bot) => bot.status === status), `missing state ${status}`);
  }
  const models = await req<{ connections: Array<{ id: string; status: string; models: Array<{ id: string }> }> }>('/api/models');
  const gone = bots.find((bot) => bot.id === 'bot-old-model-1');
  assert.ok(gone);
  const connection = models.body.connections.find((c) => c.id === gone.model.connectionId);
  const known = connection?.status === 'connected' && connection.models.some((m) => m.id === gone.model.modelId);
  assert.equal(known, false, 'the old model chat points at a model that is no longer offered');

  const avatar = bots.find((bot) => bot.avatar.startsWith('/api/artifacts/'))!.avatar;
  const response = await fetch(`http://127.0.0.1:${port}${avatar}`, { headers });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
});

test('POST /api/bots takes an optional model and leaves it out cleanly', async () => {
  const plain = await req<{ id: string; model: { modelId: string } }>('/api/bots', {
    method: 'POST',
    body: JSON.stringify({ name: 'Plain chat' }),
  });
  assert.equal(plain.status, 200);
  assert.equal(plain.body.model.modelId, 'openai/gpt-5-mini');

  const chosen = await req<{ id: string; model: { modelId: string; effort: string } }>('/api/bots', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Chosen model chat',
      model: { connectionId: 'conn-openai-1', modelId: 'openai/gpt-5', effort: 'high' },
    }),
  });
  assert.equal(chosen.status, 200);
  assert.equal(chosen.body.model.modelId, 'openai/gpt-5');
  assert.equal(chosen.body.model.effort, 'high');

  const unknown = await req<{ error: string }>('/api/bots', {
    method: 'POST',
    body: JSON.stringify({ name: 'Extra', extra: 1 }),
  });
  assert.equal(unknown.status, 400);
  const badModel = await req<{ error: string }>('/api/bots', {
    method: 'POST',
    body: JSON.stringify({ name: 'Bad model', model: { connectionId: 'conn-openai-1', modelId: 'no/such', effort: 'low' } }),
  });
  assert.equal(badModel.status, 400);
  const notConnected = await req<{ error: string }>('/api/bots', {
    method: 'POST',
    body: JSON.stringify({ name: 'Offline model', model: { connectionId: 'conn-openrouter-1', modelId: 'x', effort: 'low' } }),
  });
  assert.equal(notConnected.status, 409);
});

test('PATCH /api/bots/:id changes fields and refuses bad values', async () => {
  const ok = await req<{ id: string; name: string; instructions: string; avatar: string; model: { modelId: string; effort: string } }>(
    '/api/bots/bot-inbox-1',
    {
      method: 'PATCH',
      body: JSON.stringify({
        name: 'Inbox helper 2',
        instructions: 'Keep replies short.',
        avatar: '🧾',
        model: { connectionId: 'conn-openai-1', modelId: 'openai/gpt-5', effort: 'low' },
      }),
    },
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.body.name, 'Inbox helper 2');
  assert.equal(ok.body.instructions, 'Keep replies short.');
  assert.equal(ok.body.avatar, '🧾');
  assert.equal(ok.body.model.modelId, 'openai/gpt-5');
  assert.equal(ok.body.model.effort, 'low');

  const taken = await req<{ error: string }>('/api/bots/bot-inbox-1', {
    method: 'PATCH',
    body: JSON.stringify({ name: 'Trip planner' }),
  });
  assert.equal(taken.status, 409);
  assert.match(taken.body.error, /taken/i);

  const unknownField = await req<{ error: string }>('/api/bots/bot-inbox-1', {
    method: 'PATCH',
    body: JSON.stringify({ something: true }),
  });
  assert.equal(unknownField.status, 400);

  const badModel = await req<{ error: string }>('/api/bots/bot-inbox-1', {
    method: 'PATCH',
    body: JSON.stringify({ model: { connectionId: 'conn-openai-1', modelId: 'openai/gpt-5', effort: 'max' } }),
  });
  assert.equal(badModel.status, 400);

  const notConnected = await req<{ error: string }>('/api/bots/bot-inbox-1', {
    method: 'PATCH',
    body: JSON.stringify({ model: { connectionId: 'conn-openrouter-1', modelId: 'openai/gpt-5', effort: 'low' } }),
  });
  assert.equal(notConnected.status, 409);

  const tooLong = await req<{ error: string }>('/api/bots/bot-inbox-1', {
    method: 'PATCH',
    body: JSON.stringify({ instructions: 'x'.repeat(2001) }),
  });
  assert.equal(tooLong.status, 400);

  const badAvatar = await req<{ error: string }>('/api/bots/bot-inbox-1', {
    method: 'PATCH',
    body: JSON.stringify({ avatar: '/api/artifacts/not-a-uuid' }),
  });
  assert.equal(badAvatar.status, 400);

  const missing = await req<{ error: string }>('/api/bots/no-such-bot', {
    method: 'PATCH',
    body: JSON.stringify({ name: 'Nope' }),
  });
  assert.equal(missing.status, 404);
});
