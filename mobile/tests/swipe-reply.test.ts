import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SWIPE_REPLY_DP,
  isSwipeToReply,
  swipeFill,
  swipeStartsReply,
  swipeTranslate,
} from '../src/lib/swipe-reply.ts';

test('swipe reply: only rightward, mostly horizontal drags on answerable messages count', () => {
  assert.equal(isSwipeToReply({ dx: 20, dy: 4 }), true);
  assert.equal(isSwipeToReply({ dx: -20, dy: 0 }), false);
  assert.equal(isSwipeToReply({ dx: 4, dy: 0 }), false);
  assert.equal(isSwipeToReply({ dx: 20, dy: 30 }), false);
  assert.equal(isSwipeToReply({ dx: 20, dy: 4, disabled: true }), false);
});

test('swipe reply: bubble movement is capped and the arrow fills to one', () => {
  assert.equal(swipeTranslate(-10), 0);
  assert.equal(swipeTranslate(30), 30);
  assert.equal(swipeTranslate(500), 96);
  assert.equal(swipeFill(-1), 0);
  assert.equal(swipeFill(SWIPE_REPLY_DP / 2), 0.5);
  assert.equal(swipeFill(500), 1);
});

test('swipe reply: letting go past the threshold starts the reply', () => {
  assert.equal(swipeStartsReply(SWIPE_REPLY_DP - 1), false);
  assert.equal(swipeStartsReply(SWIPE_REPLY_DP), true);
  assert.equal(swipeStartsReply(SWIPE_REPLY_DP + 20, true), false);
});
