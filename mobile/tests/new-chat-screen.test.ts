import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NEW_CHAT_EMPTY_LINE,
  composerChatName,
  showChatModelGone,
} from '../src/lib/chat-view.ts';

test('the message field says My Agent in the main chat and the chat name in a named chat', () => {
  assert.equal(composerChatName({ composingChat: true, activeBotName: 'Old model chat' }), 'My Agent');
  assert.equal(composerChatName({ composingChat: false, activeBotName: 'Old model chat' }), 'Old model chat');
  assert.equal(composerChatName({ composingChat: false, activeBotName: 'Plan my week please' }), 'Plan my week please');
  assert.equal(composerChatName({ composingChat: false, activeBotName: 'Trip planner' }), 'Trip planner');
  assert.equal(composerChatName({ composingChat: false, activeBotName: '  Trip planner  ' }), 'Trip planner');
  assert.equal(composerChatName({ composingChat: false, activeBotName: null }), 'My Agent');
  assert.equal(composerChatName({ composingChat: false, activeBotName: '   ' }), 'My Agent');
});

test('the old chat model notice is hidden while a new chat is being composed', () => {
  assert.equal(showChatModelGone({ composingChat: true, modelGone: true }), false);
  assert.equal(showChatModelGone({ composingChat: false, modelGone: true }), true);
  assert.equal(showChatModelGone({ composingChat: false, modelGone: false }), false);
});

test('the empty new chat screen has one short line', () => {
  assert.equal(NEW_CHAT_EMPTY_LINE, 'What can I do for you?');
});
