import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';

import { ApiClient, ApiError } from '../src/api/client.ts';
import { chatReducer, initialChatState } from '../src/lib/chat-state.ts';

const port = 33000 + Math.floor(Math.random() * 1000);
const token = 'mock-token-4311';
const baseUrl = `http://127.0.0.1:${port}`;
let server: ChildProcess | null = null;

async function waitFor(p: number): Promise<void> {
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
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000' },
    stdio: 'ignore',
  });
  await waitFor(port);
});

after(() => {
  server?.kill();
});

test('DELETE /api/bots/:id through the real ApiClient removes the chat, its messages and answers 404 the second time', async () => {
  const client = makeClient();
  const created = await client.createBot('Delete me now');
  const page = await client.getBotMessages(created.id);
  assert.ok((page.messages ?? []).length >= 1, 'the new chat has its greeting message');

  const beforeState = await client.getState();
  assert.ok((beforeState.bots ?? []).some((bot) => bot.id === created.id));

  const answer = await client.deleteBot(created.id);
  assert.ok(answer === undefined || answer.ok === true, 'the answer is 204 or {ok:true}');

  const afterState = await client.getState();
  assert.equal((afterState.bots ?? []).some((bot) => bot.id === created.id), false);

  await assert.rejects(
    () => client.getBotMessages(created.id),
    (error: unknown) => error instanceof ApiError && error.status === 404,
    'the chat messages are gone',
  );
  await assert.rejects(
    () => client.deleteBot(created.id),
    (error: unknown) => error instanceof ApiError && error.status === 404,
    'the second delete answers 404',
  );
});

test('a state answer from the real server that was already on its way when the chat was deleted does not bring it back', async () => {
  const client = makeClient();
  const created = await client.createBot('Race chat');
  const oldAnswer = await client.getState();
  assert.ok((oldAnswer.bots ?? []).some((bot) => bot.id === created.id));

  await client.deleteBot(created.id);

  let state = chatReducer(initialChatState, { type: 'state', state: oldAnswer, seq: 5 });
  assert.ok(state.bots.some((bot) => bot.id === created.id));
  state = chatReducer(state, { type: 'botDeleted', botId: created.id, seq: 5 });
  assert.equal(state.bots.some((bot) => bot.id === created.id), false);

  // The late answer of the request that started before the delete arrives now.
  state = chatReducer(state, { type: 'state', state: oldAnswer, seq: 5 });
  assert.equal(state.bots.some((bot) => bot.id === created.id), false);

  const fresh = await client.getState();
  state = chatReducer(state, { type: 'state', state: fresh, seq: 6 });
  assert.equal(state.bots.some((bot) => bot.id === created.id), false);
  assert.equal(state.deletedBots.length, 0);
});

test('the mock three apps give one card per change across the seeded chat answers', async () => {
  const client = makeClient();
  const state = await client.getState();
  const apps = (await client.getMyApps()).apps;
  assert.equal(apps.length, 3, 'the mock has three apps');
  const answers: Array<{ id: string; text: string; answerAt: string; ownerAt: string | null }> = [];
  let owner: { createdAt: string } | null = null;
  for (const message of state.messages ?? []) {
    if (message.role === 'user') {
      owner = message;
      continue;
    }
    answers.push({
      id: message.id,
      text: message.displayText || message.text || '',
      answerAt: message.createdAt,
      ownerAt: owner?.createdAt ?? null,
    });
  }
  const { planAppCardsForAnswers } = await import('../src/lib/app-cards.ts');
  const cards = planAppCardsForAnswers({
    answers,
    apps,
    otherChatWorking: () => false,
    serverUrl: `http://localhost:${port}`,
  });
  const all = [...cards.values()].flat();
  const shopping = apps.find((app) => app.name === 'Shopping list')!;
  const planner = apps.find((app) => app.name === 'Week planner')!;
  const notes = apps.find((app) => app.name === 'Notes')!;
  assert.equal(all.filter((card) => card.appId === shopping.id && card.change === 'created').length, 1);
  assert.equal(all.filter((card) => card.appId === planner.id && card.change === 'updated').length, 1);
  assert.equal(all.filter((card) => card.appId === notes.id && card.change === 'created').length, 1);
  const second = cards.get(answers[answers.length - 1]?.id ?? '') ?? [];
  assert.equal(second.some((card) => card.appId === shopping.id), false);
});
