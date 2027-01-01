import test from 'node:test';
import assert from 'node:assert/strict';

import { jobsForActiveChat, type MediaJob } from '../src/lib/make.ts';
import type { Message } from '../src/api/types.ts';

type Msg = Pick<Message, 'role' | 'createdAt' | 'attachments' | 'text' | 'displayText'>;

const at = (minute: string) => `2026-12-31T16:${minute}:00.000Z`;

function say(role: 'user' | 'assistant', minute: string, extra: Partial<Msg> = {}): Msg {
  return { role, createdAt: at(minute), attachments: [], text: '', ...extra };
}

function job(overrides: Partial<MediaJob> = {}): MediaJob {
  return {
    id: 'job-1',
    kind: 'picture',
    status: 'done',
    model: 'meta/muse-image-2',
    prompt: 'A cat',
    choices: { count: 1 },
    inputs: [],
    firstFrame: null,
    estimateUsd: 0.01,
    estimateKnown: true,
    priceText: 'about 0.01 USD a picture',
    realCostUsd: 0.01,
    mayHaveCost: false,
    failure: null,
    note: null,
    progress: null,
    waitReason: null,
    files: [{ id: 'file-1', kind: 'picture', type: 'image/png', size: 100, name: 'A cat.png', createdAt: at('10') }],
    createdAt: at('10'),
    updatedAt: at('11'),
    confirmedAt: at('10'),
    startedAt: at('10'),
    finishedAt: at('11'),
    canStop: false,
    canConfirm: false,
    ...overrides,
  };
}

type ChatInput = {
  botId: string | null;
  messages?: Msg[];
  lastActivityAt?: string | null;
};

function chat(botId: string | null, messages?: Msg[], lastActivityAt?: string | null): ChatInput {
  return { botId, messages, lastActivityAt };
}

test('image made in Bot A while Bot B and Main also had recent messages appears ONLY in Bot A', () => {
  const image = job({ createdAt: at('10'), files: [{ id: 'file-a', kind: 'picture', type: 'image/png', size: 100, name: 'A.png', createdAt: at('10') }] });
  const allChats: ChatInput[] = [
    chat(null, [say('assistant', '00')]),
    chat('bot-a', [say('user', '09')]),
    chat('bot-b', [say('user', '05')]),
  ];
  const inA = jobsForActiveChat({ jobs: [image], activeBotId: 'bot-a', activeMessages: allChats[1]!.messages!, allChats });
  assert.deepEqual(inA.map((item) => item.id), ['job-1']);
  const inB = jobsForActiveChat({
    jobs: [image],
    activeBotId: 'bot-b',
    activeMessages: allChats[2]!.messages!,
    allChats: allChats.map((item) => (item.botId === 'bot-b' ? item : { ...item, messages: item.botId === null ? [say('assistant', '00')] : item.messages })),
  });
  assert.deepEqual(inB.map((item) => item.id), []);
  // Main has no message within 15 minutes before the job, so it gets nothing.
  const inMain = jobsForActiveChat({
    jobs: [image],
    activeBotId: null,
    activeMessages: [say('assistant', '00')],
    allChats: [chat(null, [say('assistant', '00')]), chat('bot-a', undefined, at('09')), chat('bot-b', undefined, at('05'))],
  });
  assert.deepEqual(inMain.map((item) => item.id), []);
});

test('image made in Main chat while Bot A had an earlier message appears ONLY in Main chat', () => {
  const image = job({
    createdAt: at('06'),
    files: [{ id: 'file-m', kind: 'picture', type: 'image/png', size: 100, name: 'M.png', createdAt: at('06') }],
  });
  const allChats: ChatInput[] = [chat(null, [say('user', '05')]), chat('bot-a', [say('user', '00')]), chat('bot-b', [say('user', '01')])];
  const inMain = jobsForActiveChat({ jobs: [image], activeBotId: null, activeMessages: allChats[0]!.messages!, allChats });
  assert.deepEqual(inMain.map((item) => item.id), ['job-1']);
  const inA = jobsForActiveChat({ jobs: [image], activeBotId: 'bot-a', activeMessages: allChats[1]!.messages!, allChats });
  assert.deepEqual(inA.map((item) => item.id), []);
  const inB = jobsForActiveChat({ jobs: [image], activeBotId: 'bot-b', activeMessages: allChats[2]!.messages!, allChats });
  assert.deepEqual(inB.map((item) => item.id), []);
});

test('explicit job.botId wins even when Main chat has a newer message', () => {
  const image = job({
    botId: 'bot-2',
    createdAt: at('05'),
    files: [{ id: 'file-2', kind: 'picture', type: 'image/png', size: 100, name: 'B.png', createdAt: at('05') }],
  });
  const allChats: ChatInput[] = [chat(null, [say('user', '04')]), chat('bot-1', [say('user', '10')]), chat('bot-2', [say('user', '01')])];
  for (const [activeBotId, expected] of [
    ['bot-2', 1],
    ['bot-1', 0],
    [null, 0],
  ] as Array<[string | null, number]>) {
    const activeChat = allChats.find((item) => item.botId === activeBotId)!;
    const shown = jobsForActiveChat({
      jobs: [image],
      activeBotId,
      activeMessages: activeChat.messages ?? [],
      allChats,
    });
    assert.equal(shown.length, expected, `chat ${String(activeBotId)} sees ${expected} job(s)`);
  }
});

test('job referenced by /media/<fileId>/ in Bot B message belongs ONLY to Bot B', () => {
  const image = job({
    createdAt: at('10'),
    files: [{ id: 'file-b', kind: 'picture', type: 'image/png', size: 100, name: 'B.png', createdAt: at('10') }],
  });
  const allChats: ChatInput[] = [
    chat(null, [say('user', '30')]),
    chat('bot-a', [say('user', '20')]),
    chat('bot-b', [say('assistant', '12', { text: 'Here it is /media/file-b/' })]),
  ];
  const inB = jobsForActiveChat({ jobs: [image], activeBotId: 'bot-b', activeMessages: allChats[2]!.messages!, allChats });
  assert.deepEqual(inB.map((item) => item.id), ['job-1']);
  const inMain = jobsForActiveChat({ jobs: [image], activeBotId: null, activeMessages: allChats[0]!.messages!, allChats });
  assert.deepEqual(inMain.map((item) => item.id), []);
  const inA = jobsForActiveChat({ jobs: [image], activeBotId: 'bot-a', activeMessages: allChats[1]!.messages!, allChats });
  assert.deepEqual(inA.map((item) => item.id), []);
});

test('orphaned job with no recent chat turn appears ONLY in Main chat, never in side chats', () => {
  const image = job({
    createdAt: at('59'),
    files: [{ id: 'file-o', kind: 'picture', type: 'image/png', size: 100, name: 'O.png', createdAt: at('59') }],
  });
  const allChats: ChatInput[] = [chat(null, [say('assistant', '00')]), chat('bot-a', [say('user', '01')]), chat('bot-b')];
  const inMain = jobsForActiveChat({ jobs: [image], activeBotId: null, activeMessages: allChats[0]!.messages!, allChats });
  assert.deepEqual(inMain.map((item) => item.id), ['job-1']);
  const inA = jobsForActiveChat({ jobs: [image], activeBotId: 'bot-a', activeMessages: allChats[1]!.messages!, allChats });
  assert.deepEqual(inA.map((item) => item.id), []);
  const inB = jobsForActiveChat({ jobs: [image], activeBotId: 'bot-b', activeMessages: [], allChats });
  assert.deepEqual(inB.map((item) => item.id), []);
});

test('job.chatId main belongs only to Main chat; every job belongs to at most one chat', () => {
  const image = job({
    chatId: 'main',
    createdAt: at('10'),
    files: [{ id: 'file-m', kind: 'picture', type: 'image/png', size: 100, name: 'M.png', createdAt: at('10') }],
  });
  const allChats: ChatInput[] = [
    chat(null, []),
    chat('bot-a', [say('user', '09')]),
    chat('bot-b', [say('user', '08')]),
  ];
  const owners = [null, 'bot-a', 'bot-b'].filter((activeBotId) => {
    const activeChat = allChats.find((item) => item.botId === activeBotId)!;
    return (
      jobsForActiveChat({
        jobs: [image],
        activeBotId,
        activeMessages: activeChat.messages ?? [],
        allChats,
      }).length === 1
    );
  });
  assert.deepEqual(owners, [null]);
});
