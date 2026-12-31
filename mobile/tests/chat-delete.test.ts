import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHAT_DELETED_NOTICE,
  MAIN_CHAT_DELETE_LINE,
  bulkDeleteQuestion,
  bulkDeleteSummary,
  createChatDeleter,
  deleteChatQuestion,
} from '../src/lib/chat-delete.ts';
import { FSI, PDI } from '../src/lib/bidi.ts';

const name = (text: string) => `${FSI}${text}${PDI}`;

test('delete question names the chat, says what stays and that it cannot be undone', () => {
  const q = deleteChatQuestion('Trip planner', false);
  assert.equal(q.title, `Delete “${name('Trip planner')}”?`);
  assert.match(q.body, /disappears from My Agent/);
  assert.match(q.body, /schedules are switched off/);
  assert.match(q.body, /Files, apps and notes it saved stay/);
  assert.match(q.body, /cannot be undone/);
  assert.doesNotMatch(q.body, /messages are erased/i);
  assert.equal(q.cancelLabel, 'Cancel');
  assert.equal(q.deleteLabel, 'Delete');
  assert.equal(deleteChatQuestion('Trip planner', true).body.includes('its work stops'), true);
  assert.equal(MAIN_CHAT_DELETE_LINE, 'This is your main chat. It cannot be deleted.');
  assert.equal(CHAT_DELETED_NOTICE, 'Chat deleted');
});

test('bulk delete question lists five names and "and n more"', () => {
  const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
  const q = bulkDeleteQuestion(names);
  assert.match(q.title, /Delete 7 chats/);
  assert.ok(q.body.includes(`${name('A')}, ${name('B')}, ${name('C')}, ${name('D')}, ${name('E')} and 2 more`));
  assert.doesNotMatch(q.body, /\bF\b/);
  assert.ok(bulkDeleteQuestion(['A', 'B', 'C']).body.includes(`${name('A')}, ${name('B')}, ${name('C')}`));
});

test('bulk result says what was deleted and what failed', () => {
  assert.equal(bulkDeleteSummary(['A', 'B'], []), 'Deleted 2 chats.');
  assert.match(bulkDeleteSummary(['A'], [{ name: 'B', reason: 'Your PC is not reachable.' }]), /Deleted 1 chat/);
  assert.match(bulkDeleteSummary(['A', 'B', 'C', 'D', 'E'], [{ name: 'X', reason: 'Your PC is not reachable.' }]), /Deleted 5 chats/);
  assert.ok(bulkDeleteSummary(['A'], [{ name: 'B', reason: 'Your PC is not reachable.' }]).includes(`${name('B')}: Your PC is not reachable.`));
});

test('one of three deletes fails: the result says what was deleted and what failed', async () => {
  const calls: string[] = [];
  const deleter = createChatDeleter(async (id) => {
    calls.push(id);
    if (id === 'b') return { ok: false, message: 'The server could not do that.' };
    return { ok: true };
  });
  const result = await deleter.deleteMany([
    { id: 'a', name: 'Alpha' },
    { id: 'b', name: 'Beta' },
    { id: 'c', name: 'Gamma' },
  ]);
  assert.deepEqual(calls, ['a', 'b', 'c']);
  assert.deepEqual(result.deleted, ['Alpha', 'Gamma']);
  assert.deepEqual(result.failed, [{ name: 'Beta', reason: 'The server could not do that.' }]);
  const summary = bulkDeleteSummary(result.deleted, result.failed);
  assert.match(summary, /Deleted 2 chats\./);
  assert.ok(summary.includes(`${name('Beta')}: The server could not do that.`));
});

test('a 404 answer is treated as already deleted', async () => {
  const deleter = createChatDeleter(async () => ({ ok: false, status: 404, message: 'Chat not found.' }));
  assert.deepEqual(await deleter.deleteOne('gone'), { ok: true });
});

test('offline: delete fails and says the PC is not reachable', async () => {
  const deleter = createChatDeleter(async () => ({
    ok: false,
    offline: true,
    message: 'Your PC is not reachable. Check that My Agent is running on your PC.',
  }));
  const result = await deleter.deleteOne('a');
  assert.equal(result.ok, false);
  assert.match(result.message ?? '', /not reachable/);
  const many = await deleter.deleteMany([
    { id: 'a', name: 'Alpha' },
    { id: 'b', name: 'Beta' },
  ]);
  assert.deepEqual(many.deleted, []);
  assert.equal(many.failed.length, 2);
  assert.equal(many.failed[0]?.name, 'Alpha');
});

test('two quick taps on delete ask the server only once', async () => {
  let calls = 0;
  let release: ((answer: { ok: true }) => void) | null = null;
  const deleter = createChatDeleter(() => {
    calls += 1;
    return new Promise((resolve) => {
      release = resolve;
    });
  });
  const first = deleter.deleteOne('a');
  const second = deleter.deleteOne('a');
  assert.equal(calls, 1);
  release?.({ ok: true });
  assert.deepEqual(await Promise.all([first, second]), [{ ok: true }, { ok: true }]);
  assert.equal(calls, 1);
});

test('an unanswered delete can be tried again later', async () => {
  let calls = 0;
  const deleter = createChatDeleter(async () => {
    calls += 1;
    return { ok: true };
  });
  await deleter.deleteOne('a');
  await deleter.deleteOne('a');
  assert.equal(calls, 2);
});

test('delete text says "its work stops" only once', () => {
  for (const working of [false, true]) {
    const q = deleteChatQuestion('Trip planner', working);
    const matches = q.body.match(/its work stops/gi) ?? [];
    assert.equal(matches.length, 1, `working=${working}: ${q.body}`);
  }
});
