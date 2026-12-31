import test from 'node:test';
import assert from 'node:assert/strict';

import { TABS_BACK_BEHAVIOR, chatBackResult, type ChatOpenSource } from '../src/lib/back-rule.ts';
import {
  BAR_HEIGHT,
  BAR_RIGHT_SLOT_EMPTY,
  BOTTOM_FADE_HEIGHT,
  BOTTOM_FADE_STEPS,
  FIELD_HEIGHT,
  barPillMargins,
  bottomFadeOpacities,
  bottomFadeSolidHeight,
  bottomFadeTotalHeight,
  fieldAboveBarBottom,
} from '../src/lib/bottom-bar.ts';
import { CHAT_END_GAP, chatListEndPadding } from '../src/lib/chat-scroll.ts';
import { libraryTime, libraryUnfiltered, withoutChanged } from '../src/lib/library.ts';
import { barOrderTabs } from '../src/lib/my-apps-layout.ts';
import { taskChatName } from '../src/lib/new-chat-name.ts';
import { SUGGESTED_START_HEIGHT, SUGGESTED_START_HIT_SLOP, addChipsVisible } from '../src/lib/tasks.ts';

test('item 3: Back returns to the page a chat came from, and leaves the app from Chat first', () => {
  assert.equal(TABS_BACK_BEHAVIOR, 'history');
  const exit: ChatOpenSource[] = [null, 'chat'];
  for (const source of exit) assert.equal(chatBackResult(source), 'exit');
  const previous: ChatOpenSource[] = ['tasks', 'goals', 'library', 'menu', 'apps', 'search', 'notification'];
  for (const source of previous) assert.equal(chatBackResult(source), 'previous');
});

test('item 5: agent task chat name is the first typed words, at most 24 characters', () => {
  assert.equal(taskChatName('Buy milk and bread', []), 'Buy milk and bread');
  const long = taskChatName('Plan the summer holiday for the whole family in Italy', []);
  assert.ok(Array.from(long).length <= 24);
  assert.equal(long, 'Plan the summer holiday');
  assert.equal(taskChatName('Buy milk', ['Buy milk']), 'Buy milk 2');
  assert.equal(taskChatName('Buy milk', ['Buy milk', 'Buy milk 2']), 'Buy milk 3');
  assert.equal(taskChatName('', [], 24, true), 'Voice task');
  assert.equal(taskChatName('', ['Voice task'], 24, true), 'Voice task 2');
  // Typed text never takes the voice name.
  assert.equal(taskChatName('Call mom', [], 24), 'Call mom');
  assert.equal(taskChatName('   ', [], 24), 'New chat');
});

test('item 8: the Date, Time, Repeat and Keep reminding chips show only for a task being typed', () => {
  assert.equal(addChipsVisible({ mode: 'todo', focused: true, text: '' }), true);
  assert.equal(addChipsVisible({ mode: 'todo', focused: false, text: 'Buy milk' }), true);
  assert.equal(addChipsVisible({ mode: 'todo', focused: false, text: '   ' }), false);
  assert.equal(addChipsVisible({ mode: 'agent', focused: true, text: 'Do this' }), false);
});

test('item 9: the pill leaves its right slot for the round browser button (TASK-18C B1)', () => {
  assert.equal(BAR_RIGHT_SLOT_EMPTY, false);
  assert.deepEqual(barPillMargins(), { left: 12, right: 12 + 64 + 8 });
  assert.deepEqual(barPillMargins(true), { left: 12, right: 12 + 64 + 8 });
  assert.deepEqual(barPillMargins(false), { left: 12, right: 12 });
});

test('item 7: the bottom fade is solid from the middle of the field down to the edge', () => {
  for (const inset of [0, 16, 34]) {
    assert.equal(bottomFadeSolidHeight(inset), fieldAboveBarBottom(inset) + Math.round(FIELD_HEIGHT / 2));
    assert.equal(bottomFadeTotalHeight(inset), bottomFadeSolidHeight(inset) + BOTTOM_FADE_HEIGHT);
    assert.ok(bottomFadeSolidHeight(inset) > 12 + BAR_HEIGHT);
  }
  assert.equal(FIELD_HEIGHT, 52);
  assert.equal(BOTTOM_FADE_HEIGHT, 56);
  const stops = bottomFadeOpacities();
  assert.equal(stops.length, BOTTOM_FADE_STEPS);
  assert.equal(stops[0], 1 / BOTTOM_FADE_STEPS);
  assert.equal(stops[stops.length - 1], 1);
  for (let i = 1; i < stops.length; i += 1) assert.ok(stops[i]! > stops[i - 1]!);
});

test('item 6: chat list end padding follows the measured lower area', () => {
  assert.equal(CHAT_END_GAP, 8);
  assert.equal(chatListEndPadding(120), 128);
  assert.equal(chatListEndPadding(0), 8);
  assert.equal(chatListEndPadding(-5), 8);
  assert.equal(chatListEndPadding(120, 20), 140);
});

test('item 10: changed today leaves the list only when the Library is unfiltered', () => {
  assert.equal(libraryUnfiltered({ segment: 'all', type: '', query: '' }), true);
  assert.equal(libraryUnfiltered({ segment: 'all', type: '', query: '  ' }), true);
  assert.equal(libraryUnfiltered({ segment: 'all', type: 'docs', query: '' }), false);
  assert.equal(libraryUnfiltered({ segment: 'all', type: '', query: 'plan' }), false);
  assert.equal(libraryUnfiltered({ segment: 'files', type: '', query: '' }), false);
  assert.equal(libraryUnfiltered({ segment: 'media', type: '', query: '' }), false);
  assert.equal(libraryUnfiltered({ segment: 'apps', type: '', query: '' }), false);

  const entries = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepEqual(withoutChanged(entries, ['a', 'c'], true), [{ id: 'b' }]);
  assert.deepEqual(withoutChanged(entries, ['a', 'c'], false), entries);
  assert.deepEqual(withoutChanged(entries, [], true), entries);
});

test('item 11: Library time uses the same relative text as the rest of the app', () => {
  const now = Date.parse('2026-12-31T12:00:00Z');
  assert.equal(libraryTime('2026-12-31T11:59:40Z', now), 'Just now');
  assert.equal(libraryTime('2026-12-31T11:58:00Z', now), '2 min ago');
  assert.equal(libraryTime('2026-12-31T11:00:00Z', now), '1 h ago');
  assert.equal(libraryTime('2026-12-30T11:00:00Z', now), 'Yesterday');
});

test('item 14: the side menu tab rows follow the bottom bar order', () => {
  const id = '11111111-1111-1111-1111-111111111111';
  assert.deepEqual(barOrderTabs(['app:' + id, 'library', 'todo']), ['todo', 'library', 'app:' + id]);
  assert.deepEqual(barOrderTabs(['library', 'todo']), ['todo', 'library']);
  assert.deepEqual(barOrderTabs(['app:' + id, 'todo']), ['todo', 'app:' + id]);
  // Legacy entries and goals are gone already.
  assert.deepEqual(barOrderTabs(['library', 'goals' as never, 'todo']), ['todo', 'library']);
});

test('item 12: the Suggested Start button is 36 dp high with a 48 dp touch area', () => {
  assert.equal(SUGGESTED_START_HEIGHT, 36);
  assert.equal(SUGGESTED_START_HIT_SLOP, 6);
  assert.equal(SUGGESTED_START_HEIGHT + SUGGESTED_START_HIT_SLOP * 2, 48);
});
