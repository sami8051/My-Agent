import test from 'node:test';
import assert from 'node:assert/strict';

import {
  NEW_CHAT_NAME_LIMIT,
  newChatNameFromText,
  uniqueChatName,
} from '../src/lib/new-chat-name.ts';

test('chat names come from the first words, without markdown or line breaks, at most 24 characters', () => {
  assert.equal(NEW_CHAT_NAME_LIMIT, 24);
  assert.equal(newChatNameFromText('Make me a shopping list app for the kitchen'), 'Make me a shopping list');
  assert.equal(newChatNameFromText('## Plan my **trip** to\nShiraz'), 'Plan my trip to Shiraz');
  assert.equal(newChatNameFromText('   \n  '), 'New chat');
  assert.equal(newChatNameFromText(''), 'New chat');
});

test('Persian and emoji names keep whole words and characters', () => {
  assert.equal(newChatNameFromText('یک برنامه خرید برای من بساز لطفا'), 'یک برنامه خرید برای من');
  const emoji = newChatNameFromText('🚀 Launch plan for the new app today');
  assert.ok([...emoji].length <= 24);
  assert.ok(emoji.startsWith('🚀 Launch'));
  assert.equal(newChatNameFromText('Supercalifragilisticexpialidocious'), 'Supercalifragilisticexpi');
});

test('the same name twice gets a number', () => {
  assert.equal(uniqueChatName('Shopping', []), 'Shopping');
  assert.equal(uniqueChatName('Shopping', ['Shopping']), 'Shopping 2');
  assert.equal(uniqueChatName('Shopping', ['Shopping', 'Shopping 2']), 'Shopping 3');
  assert.equal(uniqueChatName('Shopping', ['shopping']), 'Shopping 2');
  const long = uniqueChatName('A'.repeat(24), ['A'.repeat(24)]);
  assert.ok([...long].length <= 24);
  assert.ok(long.endsWith(' 2'));
});
