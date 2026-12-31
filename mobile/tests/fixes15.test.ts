import test from 'node:test';
import assert from 'node:assert/strict';

import { mainChatRingState, chatOwnRingState, chatEntryRingState } from '../src/lib/status.ts';
import { chatReducer, initialChatState } from '../src/lib/chat-state.ts';
import type { AppState, Bot, ModelsResponse } from '../src/api/types.ts';
import {
  botAvatarKind,
  botChangeBody,
  botInitial,
  bulkModelReport,
  bulkModelSentence,
  chatsNeedingModel,
  composerPlaceholder,
  findModelSelection,
  isChatModelGone,
  modelShortName,
  newChatBody,
  shortModelName,
} from '../src/lib/chat-avatar.ts';
import { FSI, PDI } from '../src/lib/bidi.ts';

function state(overrides: Partial<AppState> = {}): AppState {
  return {
    threadId: 't1',
    messages: [],
    turns: [],
    tasks: [],
    activity: [],
    configuration: {
      provider: 'openai',
      model: 'm',
      llmReady: true,
      modelReconnect: false,
      integrationsReady: true,
      conversationResetEnabled: false,
    },
    ...overrides,
  };
}

function bot(id: string, overrides: Partial<Bot> = {}): Bot {
  return {
    id,
    name: id,
    job: '',
    status: 'idle',
    question: null,
    lastMessage: null,
    latestReply: null,
    ...overrides,
  };
}

const SELECTION = { connectionId: 'c1', modelId: 'openai/gpt-5-mini', effort: 'medium' as const };

const MODELS: ModelsResponse = {
  connections: [
    {
      id: 'c1',
      provider: 'openai',
      method: 'api_key',
      label: 'OpenAI',
      status: 'connected',
      managed: false,
      models: [
        { id: 'openai/gpt-5-mini', name: 'GPT-5 mini', efforts: ['low', 'medium', 'high'], images: true, contextWindow: 128000 },
      ],
    },
    {
      id: 'c2',
      provider: 'openrouter',
      method: 'oauth',
      label: 'OpenRouter',
      status: 'reconnect',
      managed: true,
      models: [],
    },
  ],
  selection: SELECTION,
  routes: {},
  backups: [],
  light: null,
};

test('main chat row ignores bot work, background tasks and bot decisions', () => {
  const chat = chatReducer(initialChatState, {
    type: 'state',
    state: state({
      bots: [bot('b1', { status: 'working', question: 'Which city?' })],
      tasks: [{ id: 't', title: 'T', doneWhen: '', now: '', result: '', status: 'working', question: null, waitingFor: [], nextCheck: null, createdAt: '', updatedAt: '', closedAt: null, botId: 'b1' }],
      turns: [{ id: 'tb', status: 'running', source: 'user', createdAt: '', botId: 'b1' }],
      activity: [{ turnId: 'tb', taskId: null, title: null, step: 'x', site: null, since: '', doing: 'tool', quietSince: '', botId: 'b1' }],
    }),
  });
  assert.equal(mainChatRingState({ appState: state({ bots: chat.bots }), chat }), 'done');
});

test('main chat row shows its own decision, running turn and failure', () => {
  const approval = {
    id: 'm1',
    role: 'assistant' as const,
    text: 'Send?',
    turnId: 't1',
    createdAt: '',
    attachments: [],
    approval: { id: 'a1', state: 'pending' as const, title: 'Send', app: 'Gmail', slug: 'gmail' },
  };
  const pending = state({ messages: [approval] });
  const chatPending = chatReducer(initialChatState, { type: 'state', state: pending });
  assert.equal(mainChatRingState({ appState: pending, chat: chatPending }), 'needs_you');

  const running = state({ turns: [{ id: 't1', status: 'running', source: 'user', createdAt: '' }] });
  assert.equal(mainChatRingState({ appState: running, chat: chatReducer(initialChatState, { type: 'state', state: running }) }), 'working');

  const failed = state({ turns: [{ id: 't1', status: 'failed', source: 'user', createdAt: '' }] });
  assert.equal(mainChatRingState({ appState: failed, chat: chatReducer(initialChatState, { type: 'state', state: failed }) }), 'failed');
});

test('a bot chat keeps its own state and does not take the main chat failure', () => {
  const answer = state({
    messages: [],
    turns: [
      { id: 't1', status: 'failed', source: 'user', createdAt: '' },
      { id: 't2', status: 'running', source: 'user', createdAt: '', botId: 'b1' },
    ],
  });
  const base = chatReducer(initialChatState, { type: 'state', state: answer });
  const botChat = chatReducer(base, { type: 'switchChat', botId: 'b1' });
  const botState = chatOwnRingState({
    messages: [],
    turns: answer.turns,
    activity: [],
    outgoing: [],
    queue: [],
    decisions: {},
    botId: 'b1',
  });
  assert.equal(botState, 'working');
  assert.equal(mainChatRingState({ appState: answer, chat: botChat }), 'failed');
});

test('avatar kinds: uploaded picture, emoji and first letter (Persian kept)', () => {
  assert.equal(botAvatarKind('/api/artifacts/123e4567-e89b-12d3-a456-426614174000', 'Cooking').kind, 'upload');
  assert.deepEqual(botAvatarKind('✈️', 'Trip'), { kind: 'emoji', emoji: '✈️' });
  assert.deepEqual(botAvatarKind('', 'cooking'), { kind: 'letter', letter: 'C' });
  assert.deepEqual(botAvatarKind('', 'آشپزی'), { kind: 'letter', letter: 'آ' });
  assert.equal(botInitial(''), '?');
});

test('model name, gone model and chat payloads', () => {
  assert.equal(modelShortName(MODELS, SELECTION), 'GPT-5 mini');
  assert.equal(isChatModelGone(MODELS, SELECTION), false);
  assert.equal(isChatModelGone(MODELS, { connectionId: 'c1', modelId: 'gone', effort: 'low' }), true);
  assert.equal(isChatModelGone(MODELS, { connectionId: 'c2', modelId: 'x', effort: 'low' }), true);
  assert.ok(findModelSelection(MODELS, SELECTION).model);
  assert.deepEqual(newChatBody('Cooking', null), { name: 'Cooking' });
  assert.deepEqual(newChatBody('Cooking', SELECTION), { name: 'Cooking', model: SELECTION });

  const current = bot('b1', { name: 'Old', instructions: '', avatar: '', model: SELECTION });
  assert.deepEqual(botChangeBody(current, { name: 'Old', instructions: 'Do X' }), { instructions: 'Do X' });
  assert.deepEqual(botChangeBody(current, { model: { ...SELECTION, effort: 'high' } }), {
    model: { ...SELECTION, effort: 'high' },
  });
  assert.deepEqual(botChangeBody(current, {}), {});
});

test('Use in all chats names how many and reports which failed', () => {
  const bots = [bot('a', { name: 'A', model: SELECTION }), bot('b', { name: 'B' })];
  assert.deepEqual(chatsNeedingModel(bots, SELECTION).map((b) => b.name), ['B']);
  const sentence = bulkModelSentence(2, {
    changed: ['B'],
    unchanged: [],
    failed: [{ name: 'A', reason: 'No model is connected.' }],
  });
  assert.match(sentence, /Saved in 1 of 2/);
  assert.match(sentence, /A: No model is connected/);
  assert.equal(
    bulkModelSentence(1, { changed: ['A'], unchanged: [], failed: [] }),
    'Saved in 1 chat.',
  );
});

test('short model name drops a maker prefix the name already starts with', () => {
  assert.equal(shortModelName('DeepSeek: DeepSeek Flash Latest'), 'DeepSeek Flash Latest');
  assert.equal(shortModelName('OpenAI: GPT-5 mini'), 'OpenAI: GPT-5 mini');
  assert.equal(shortModelName('GPT-5 mini'), 'GPT-5 mini');
  const models: ModelsResponse = {
    ...MODELS,
    connections: [
      {
        ...MODELS.connections[0]!,
        models: [
          { id: 'deepseek/flash', name: 'DeepSeek: DeepSeek Flash Latest', efforts: ['low'], images: false, contextWindow: 128000 },
        ],
      },
    ],
  };
  assert.equal(modelShortName(models, { connectionId: 'c1', modelId: 'deepseek/flash', effort: 'low' }), 'DeepSeek Flash Latest');
});

test('Use in all chats reports changed, unchanged and failed separately', () => {
  const same = bot('a', { name: 'A', model: SELECTION });
  const diff = bot('b', { name: 'B', model: { ...SELECTION, modelId: 'other' } });
  const bad = bot('c', { name: 'C' });
  const report = bulkModelReport([same, diff, bad], SELECTION, [
    { bot: same, changed: false },
    { bot: diff, changed: true },
    { bot: bad, error: 'No model is connected.' },
  ]);
  assert.deepEqual(report, {
    changed: ['B'],
    unchanged: ['A'],
    failed: [{ name: 'C', reason: 'No model is connected.' }],
  });
  const sentence = bulkModelSentence(3, report);
  assert.match(sentence, /Saved in 1 of 3/);
  assert.match(sentence, /already had it/);
  assert.match(sentence, /C: No model is connected/);
});

test('the chat list row and the chat header use one status function', () => {
  // bot.status working alone can come from a background job: the row is not working.
  const working = bot('b1', { name: 'B', status: 'working' });
  const s1 = state({ bots: [working] });
  const chat1 = chatReducer(initialChatState, { type: 'state', state: s1 });
  assert.equal(chatEntryRingState({ bot: working, appState: s1, chat: chat1, busy: false }), 'done');
  const s1Turn = state({
    bots: [working],
    turns: [{ id: 'tb1', status: 'running', source: 'user', createdAt: '', botId: 'b1' }],
  });
  let chat1b = chatReducer(initialChatState, { type: 'state', state: s1Turn });
  chat1b = chatReducer(chat1b, { type: 'switchChat', botId: 'b1' });
  chat1b = chatReducer(chat1b, { type: 'state', state: s1Turn });
  assert.equal(chatEntryRingState({ bot: working, appState: s1Turn, chat: chat1b, busy: false }), 'working');

  const needs = bot('b2', { name: 'Needs', status: 'needs_you', question: 'Which?' });
  const s2 = state({ bots: [needs] });
  const chat2 = chatReducer(initialChatState, { type: 'state', state: s2 });
  assert.equal(chatEntryRingState({ bot: needs, appState: s2, chat: chat2, busy: false }), 'needs_you');

  const mainRunning = state({ turns: [{ id: 't1', status: 'running', source: 'user', createdAt: '' }] });
  const chat3 = chatReducer(initialChatState, { type: 'state', state: mainRunning });
  assert.equal(chatEntryRingState({ bot: null, appState: mainRunning, chat: chat3, busy: false }), 'working');

  const idle = bot('b3', { name: 'Idle', status: 'idle' });
  const s4 = state({ bots: [idle], turns: [{ id: 'tb', status: 'failed', source: 'user', createdAt: '', botId: 'b3' }] });
  let chat4 = chatReducer(initialChatState, { type: 'state', state: s4 });
  chat4 = chatReducer(chat4, { type: 'switchChat', botId: 'b3' });
  chat4 = chatReducer(chat4, { type: 'state', state: s4 });
  assert.equal(chatEntryRingState({ bot: idle, appState: s4, chat: chat4, busy: false }), 'failed');
});

test('the message field uses the name of the open chat', () => {
  assert.equal(composerPlaceholder('Trip planner'), `Message ${FSI}Trip planner${PDI}`);
  assert.equal(composerPlaceholder('آشپزی'), `Message ${FSI}آشپزی${PDI}`);
  assert.equal(composerPlaceholder(''), 'Message My Agent');
  assert.equal(composerPlaceholder(null), 'Message My Agent');
});
