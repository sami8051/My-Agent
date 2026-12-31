import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CHAT_END_OFFSET,
  chatScrollReducer,
  initialChatScroll,
  planChatOpen,
  planRowsScroll,
} from '../src/lib/chat-scroll.ts';

test('opening a chat follows the end and stays there when later content makes the list longer', () => {
  let state = chatScrollReducer(initialChatScroll, { type: 'open' }).state;
  assert.equal(state.follow, true);
  const first = chatScrollReducer(state, { type: 'contentChange' });
  assert.equal(first.scrollToEnd, true);
  state = first.state;
  // Cards, pictures or tiles load later and add height.
  const later = chatScrollReducer(state, { type: 'contentChange' });
  assert.equal(later.scrollToEnd, true);
  assert.equal(later.state.follow, true);
});

test('a programmatic scroll does not stop following, only the owner scrolling up does', () => {
  let state = chatScrollReducer(initialChatScroll, { type: 'open' }).state;
  state = chatScrollReducer(state, { type: 'programmaticScroll' }).state;
  assert.equal(chatScrollReducer(state, { type: 'contentChange' }).scrollToEnd, true);

  const up = chatScrollReducer(state, { type: 'userScroll', distanceFromBottom: 420 });
  assert.equal(up.state.follow, false);
  assert.equal(up.scrollToEnd, false);
  state = up.state;

  // A later taller list must not pull the owner back down.
  assert.equal(chatScrollReducer(state, { type: 'contentChange' }).scrollToEnd, false);

  // Back at the bottom follows again.
  const near = chatScrollReducer(state, { type: 'userScroll', distanceFromBottom: 20 });
  assert.equal(near.state.follow, true);
  assert.equal(chatScrollReducer(near.state, { type: 'contentChange' }).scrollToEnd, true);
});

test('a new opened chat follows again after the owner scrolled up in the old one', () => {
  let state = chatScrollReducer(initialChatScroll, { type: 'open' }).state;
  state = chatScrollReducer(state, { type: 'userScroll', distanceFromBottom: 500 }).state;
  assert.equal(state.follow, false);
  state = chatScrollReducer(state, { type: 'open' }).state;
  assert.equal(state.follow, true);
  assert.equal(chatScrollReducer(state, { type: 'contentChange' }).scrollToEnd, true);
});

test('opening any chat goes to the last line (inverted offset 0) at once, without retries', () => {
  const plan = planChatOpen();
  assert.equal(plan.state.follow, true);
  assert.equal(plan.offset, CHAT_END_OFFSET);
  assert.equal(CHAT_END_OFFSET, 0);
  assert.equal(plan.animated, false);
  assert.equal('retryMs' in plan, false, 'no retry timers');
});

test('a new message in the chat already open scrolls with animation, unless reduced motion is on', () => {
  const added = planRowsScroll({
    chatChanged: false,
    lastRowChanged: true,
    follow: true,
    reduceMotion: false,
  });
  assert.deepEqual(added, { scrollToEnd: true, animated: true });

  const reduced = planRowsScroll({
    chatChanged: false,
    lastRowChanged: true,
    follow: true,
    reduceMotion: true,
  });
  assert.deepEqual(reduced, { scrollToEnd: true, animated: false });
});

test('opening another chat never uses the animated last-row scroll', () => {
  const switched = planRowsScroll({
    chatChanged: true,
    lastRowChanged: true,
    follow: true,
    reduceMotion: false,
  });
  assert.deepEqual(switched, { scrollToEnd: false, animated: false });
});

test('loading earlier messages, an unchanged last row, or an owner scrolled up never scrolls here', () => {
  const earlier = planRowsScroll({
    chatChanged: false,
    lastRowChanged: false,
    follow: true,
    reduceMotion: false,
  });
  assert.deepEqual(earlier, { scrollToEnd: false, animated: false });

  const scrolledUp = planRowsScroll({
    chatChanged: false,
    lastRowChanged: true,
    follow: false,
    reduceMotion: false,
  });
  assert.deepEqual(scrolledUp, { scrollToEnd: false, animated: false });
});
