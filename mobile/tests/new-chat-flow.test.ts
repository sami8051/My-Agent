import test from 'node:test';
import assert from 'node:assert/strict';

import {
  firstChatName,
  initialNewChatState,
  reduceNewChat,
  type NewChatEffect,
  type NewChatFirstMessage,
  type NewChatState,
} from '../src/lib/new-chat-flow.ts';

function message(overrides: Partial<NewChatFirstMessage> = {}): NewChatFirstMessage {
  return { text: '', hasVoice: false, hasPictures: false, ...overrides };
}

function start(): NewChatState {
  return reduceNewChat(initialNewChatState, { type: 'start' }).state;
}

function submit(state: NewChatState, msg: NewChatFirstMessage, existingNames: string[] = []) {
  return reduceNewChat(state, { type: 'submit', message: msg, existingNames });
}

test('two quick taps on send make one chat and send once', () => {
  const composing = start();
  assert.equal(composing.phase, 'composing');
  const first = submit(composing, message({ text: 'Make a shopping list for the kitchen' }));
  assert.equal(first.state.phase, 'creating');
  assert.equal(first.effects.length, 1);
  assert.deepEqual(first.effects[0], {
    type: 'create',
    name: 'Make a shopping list for',
    message: message({ text: 'Make a shopping list for the kitchen' }),
  });
  const second = submit(first.state, message({ text: 'Second tap' }));
  assert.equal(second.effects.length, 0, 'the second tap does not make another chat');
  assert.equal(second.state.phase, 'creating');
  assert.equal(second.state.name, 'Make a shopping list for');
  const created = reduceNewChat(second.state, { type: 'created', botId: 'bot-1' });
  assert.equal(created.state.phase, 'open');
  assert.equal(created.state.botId, 'bot-1');
  assert.equal(created.effects.length, 1);
  assert.equal(created.effects[0]?.type, 'send');
  assert.equal((created.effects[0] as Extract<NewChatEffect, { type: 'send' }>).botId, 'bot-1');
});

test('creating fails: the message waits in the new chat, with Try again, never in main', () => {
  const first = submit(start(), message({ text: 'Plan my trip' }));
  const failed = reduceNewChat(first.state, { type: 'createFailed', message: 'Your PC is not reachable.' });
  assert.equal(failed.effects.length, 0);
  assert.equal(failed.state.phase, 'composing');
  assert.equal(failed.state.botId, null);
  assert.equal(failed.state.failed?.error, 'Your PC is not reachable.');
  assert.equal(failed.state.failed?.message.text, 'Plan my trip');
  assert.notEqual(failed.state.phase === 'composing' ? 'new-chat' : 'bot', 'main');
  const retry = reduceNewChat(failed.state, { type: 'retry', existingNames: ['Plan my trip'] });
  assert.equal(retry.state.phase, 'creating');
  assert.equal(retry.effects.length, 1);
  assert.equal(retry.effects[0]?.type, 'create');
  assert.equal((retry.effects[0] as Extract<NewChatEffect, { type: 'create' }>).name, 'Plan my trip 2');
  assert.equal((retry.effects[0] as Extract<NewChatEffect, { type: 'create' }>).message.text, 'Plan my trip');
});

test('sending fails after creation: Try again sends only, it makes no second chat', () => {
  const first = submit(start(), message({ text: 'Plan my trip' }));
  const created = reduceNewChat(first.state, { type: 'created', botId: 'bot-1' });
  const sendFailed = reduceNewChat(created.state, { type: 'sendFailed', message: 'Your PC is not reachable.' });
  assert.equal(sendFailed.effects.length, 0);
  assert.equal(sendFailed.state.botId, 'bot-1');
  assert.equal(sendFailed.state.failed?.error, 'Your PC is not reachable.');
  const retry = reduceNewChat(sendFailed.state, { type: 'retry', existingNames: [] });
  assert.equal(retry.effects.length, 1);
  assert.equal(retry.effects[0]?.type, 'send');
  assert.equal((retry.effects[0] as Extract<NewChatEffect, { type: 'send' }>).botId, 'bot-1');
  assert.equal(retry.state.failed, null);
  assert.equal(retry.state.sending, true);
  assert.equal(retry.effects.some((effect) => effect.type === 'create'), false);
});

test('leaving an empty new chat leaves nothing behind', () => {
  const composing = start();
  const left = reduceNewChat(composing, { type: 'leave' });
  assert.equal(left.state.phase, 'idle');
  assert.equal(left.effects.length, 0);
  // Tapping start twice does nothing the second time.
  const again = reduceNewChat(composing, { type: 'start' });
  assert.equal(again.effects.length, 0);
  assert.equal(again.state.phase, 'composing');
  // A submit while idle is ignored.
  const ignored = submit(left.state, message({ text: 'Hello' }));
  assert.equal(ignored.effects.length, 0);
  assert.equal(ignored.state.phase, 'idle');
});

test('voice-only first message starts as New chat, numbered when taken, then is renamed once from the words', () => {
  const first = submit(start(), message({ hasVoice: true }), ['New chat']);
  assert.equal(first.effects.length, 1);
  assert.equal(first.effects[0]?.type, 'create');
  assert.equal((first.effects[0] as Extract<NewChatEffect, { type: 'create' }>).name, 'New chat 2');
  assert.equal(first.state.awaitingWords, true);
  const created = reduceNewChat(first.state, { type: 'created', botId: 'bot-v' });
  assert.equal(created.effects[0]?.type, 'send');
  const sent = reduceNewChat(created.state, { type: 'sent' });
  assert.equal(sent.effects.length, 0);
  assert.equal(sent.state.name, 'New chat 2');
  const words = reduceNewChat(sent.state, {
    type: 'wordsKnown',
    text: 'Buy milk and bread for dinner tomorrow',
    existingNames: ['New chat 2'],
  });
  assert.equal(words.effects.length, 1);
  assert.deepEqual(words.effects[0], { type: 'rename', botId: 'bot-v', name: 'Buy milk and bread for' });
  assert.equal(words.state.name, 'Buy milk and bread for');
  assert.equal(words.state.namedFromWords, true);
  const again = reduceNewChat(words.state, {
    type: 'wordsKnown',
    text: 'Another title',
    existingNames: [],
  });
  assert.equal(again.effects.length, 0, 'renamed only once');
  assert.equal(again.state.name, 'Buy milk and bread for');
});

test('the first words do not rename a chat the owner renamed first', () => {
  const first = submit(start(), message({ hasVoice: true }));
  const created = reduceNewChat(first.state, { type: 'created', botId: 'bot-v' });
  const sent = reduceNewChat(created.state, { type: 'sent' });
  const renamed = reduceNewChat(sent.state, { type: 'ownerRenamed' });
  assert.equal(renamed.state.ownerRenamed, true);
  const words = reduceNewChat(renamed.state, {
    type: 'wordsKnown',
    text: 'Buy milk',
    existingNames: [],
  });
  assert.equal(words.effects.length, 0);
  assert.equal(words.state.name, 'New chat');
});

test('picture-only first message starts as New chat and is never renamed from words', () => {
  const first = submit(start(), message({ hasPictures: true }), ['New chat', 'New chat 2']);
  assert.equal(first.effects[0]?.type, 'create');
  assert.equal((first.effects[0] as Extract<NewChatEffect, { type: 'create' }>).name, 'New chat 3');
  assert.equal(first.state.awaitingWords, false);
  const created = reduceNewChat(first.state, { type: 'created', botId: 'bot-p' });
  const sent = reduceNewChat(created.state, { type: 'sent' });
  const words = reduceNewChat(sent.state, {
    type: 'wordsKnown',
    text: 'Not from the pictures',
    existingNames: [],
  });
  assert.equal(words.effects.length, 0);
  assert.equal(words.state.name, 'New chat 3');
});

test('text first message takes the name from the first words and is not renamed later', () => {
  const msg = message({ text: 'یک برنامه خرید برای من بساز', hasPictures: true });
  const first = submit(start(), msg);
  assert.equal(first.effects[0]?.type, 'create');
  assert.equal(
    (first.effects[0] as Extract<NewChatEffect, { type: 'create' }>).name,
    'یک برنامه خرید برای من',
  );
  assert.equal(first.state.namedFromWords, true);
  const created = reduceNewChat(first.state, { type: 'created', botId: 'b' });
  const sent = reduceNewChat(created.state, { type: 'sent' });
  const words = reduceNewChat(sent.state, { type: 'wordsKnown', text: 'Something else', existingNames: [] });
  assert.equal(words.effects.length, 0);
});

test('firstChatName helper returns unique names for every kind of first message', () => {
  assert.deepEqual(firstChatName(message({ text: 'Hello there' }), ['Hello there']), {
    name: 'Hello there 2',
    fromWords: true,
  });
  assert.deepEqual(firstChatName(message({ hasVoice: true }), ['New chat']), {
    name: 'New chat 2',
    fromWords: false,
  });
  assert.deepEqual(firstChatName(message({ hasPictures: true }), []), {
    name: 'New chat',
    fromWords: false,
  });
  assert.deepEqual(firstChatName(message({ text: '   \n  ', hasPictures: true }), []), {
    name: 'New chat',
    fromWords: false,
  });
});
