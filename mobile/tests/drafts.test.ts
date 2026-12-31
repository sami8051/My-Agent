import test from 'node:test';
import assert from 'node:assert/strict';
import { draftKey, moveDraft, updateDraft, type DraftMap } from '../src/lib/drafts.ts';

test('draft keys separate chats and threads', () => {
  assert.equal(draftKey('t1', null), 'main:t1');
  assert.equal(draftKey('t1', 'bot1'), 'bot1:t1');
  assert.equal(draftKey('', null), 'main:');
});

test('clearing the text and then the reply target removes the record in both orders', () => {
  const start: DraftMap = {
    'main:t1': { text: 'Hello', replyToId: 'm1' },
    'bot1:t1': { text: 'Other chat', replyToId: null },
  };

  const textFirst = updateDraft(start, 'main:t1', { text: '' });
  assert.deepEqual(textFirst['main:t1'], { text: '', replyToId: 'm1' });
  const bothTextFirst = updateDraft(textFirst, 'main:t1', { replyToId: null });
  assert.equal('main:t1' in bothTextFirst, false);
  assert.deepEqual(bothTextFirst['bot1:t1'], { text: 'Other chat', replyToId: null });

  const replyFirst = updateDraft(start, 'main:t1', { replyToId: null });
  assert.deepEqual(replyFirst['main:t1'], { text: 'Hello', replyToId: null });
  const bothReplyFirst = updateDraft(replyFirst, 'main:t1', { text: '' });
  assert.equal('main:t1' in bothReplyFirst, false);
  assert.deepEqual(bothReplyFirst['bot1:t1'], { text: 'Other chat', replyToId: null });
});

test('setting a reply keeps the typed text', () => {
  const start: DraftMap = { 'main:t1': { text: 'Half typed', replyToId: null } };
  const next = updateDraft(start, 'main:t1', { replyToId: 'm5' });
  assert.deepEqual(next['main:t1'], { text: 'Half typed', replyToId: 'm5' });

  const fromEmpty = updateDraft({}, 'main:t1', { replyToId: 'm5' });
  assert.deepEqual(fromEmpty['main:t1'], { text: '', replyToId: 'm5' });
});

test('other chats drafts are untouched and drafts are not mutated', () => {
  const start: DraftMap = {
    'main:t1': { text: 'Mine', replyToId: null },
    'bot1:t1': { text: 'Theirs', replyToId: 'm2' },
  };
  const next = updateDraft(start, 'main:t1', { text: 'Changed' });
  assert.deepEqual(next['bot1:t1'], { text: 'Theirs', replyToId: 'm2' });
  assert.deepEqual(next['main:t1'], { text: 'Changed', replyToId: null });
  assert.equal(start['main:t1']?.text, 'Mine');
  assert.deepEqual(updateDraft({}, 'main:t1', { text: '' }), {});
});

test('a draft typed before the thread id is known moves to the thread key and survives a reload', () => {
  let drafts = updateDraft({}, draftKey('', null), { text: 'Typed early' });
  assert.deepEqual(drafts['main:'], { text: 'Typed early', replyToId: null });

  drafts = moveDraft(drafts, draftKey('', null), draftKey('t1', null));
  assert.equal('main:' in drafts, false);
  assert.deepEqual(drafts['main:t1'], { text: 'Typed early', replyToId: null });

  const restored = JSON.parse(JSON.stringify(drafts)) as DraftMap;
  assert.deepEqual(restored['main:t1'], { text: 'Typed early', replyToId: null });
  assert.equal(moveDraft(drafts, 'main:t1', 'main:t1'), drafts);
});
