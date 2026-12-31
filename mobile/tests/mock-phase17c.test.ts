import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';

import { ApiClient, ApiError } from '../src/api/client.ts';
import { goalJob, readGoalJob } from '../src/lib/goals.ts';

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

test('goals: the mock has goal chats in every state and schedules, one that fails to pause', async () => {
  const client = makeClient();
  const state = await client.getState();
  const goals = (state.bots ?? []).map((bot) => ({ bot, mark: readGoalJob(bot.job) })).filter((entry) => entry.mark);
  assert.ok(goals.length >= 5, 'several goals');
  assert.ok(goals.some((entry) => entry.mark?.done === true), 'one done goal');
  assert.ok(goals.some((entry) => entry.bot.question), 'one goal that needs you');
  assert.ok(goals.some((entry) => entry.mark?.area === 'Interests' && entry.bot.name.match(/[\u0600-\u06FF]/)), 'one Persian goal');

  const schedules = await client.getSchedules();
  assert.ok(schedules.some((schedule) => schedule.botId === 'bot-goal-health-1' && schedule.enabled), 'goal schedule');
  const failing = schedules.find((schedule) => schedule.id === 'goal-schedule-finance-1');
  assert.ok(failing, 'the failing schedule exists');
  await assert.rejects(
    () => client.updateSchedule(failing!.id, { enabled: false, expectedRevision: failing!.revision }),
    (error: unknown) => error instanceof ApiError && error.status === 503,
  );
});

test('goals: a chat is created with its goal mark in job, and the mark can be read and changed', async () => {
  const client = makeClient();
  const job = goalJob('Health', false);
  const created = await client.createBot('Goal chat 17c', null, job);
  assert.equal(created.job, job);
  assert.deepEqual(readGoalJob(created.job), { area: 'Health', done: false });
  const done = await client.updateBot(created.id, { job: goalJob('Health', true) });
  assert.deepEqual(readGoalJob(done.job), { area: 'Health', done: true });
  const cleared = await client.updateBot(created.id, { job: '' });
  assert.equal(readGoalJob(cleared.job), null);
  // A new goal message is accepted in its new chat.
  const page = await client.getBotMessages(created.id);
  assert.ok(page.messages.length > 0);
});
