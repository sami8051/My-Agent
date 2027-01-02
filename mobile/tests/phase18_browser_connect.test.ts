import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BROWSER_IDLE_POLL_MS,
  BROWSER_NOT_SHOWING_LINE,
  BROWSER_SCREEN_MISS_LIMIT,
  BROWSER_TICK_TIMEOUT_MS,
  browserScreenStep,
  browserStateLine,
  type BrowserScreenStepResult,
} from '../src/lib/browser.ts';

function lineFor(result: BrowserScreenStepResult, open: boolean): string {
  return browserStateLine({
    open,
    control: false,
    live: result.live,
    connecting: result.connecting,
    returning: false,
    reconnecting: false,
    unavailable: false,
    paused: false,
    notShowing: result.idle,
  });
}

test('poll constants: 8 s tick timeout, 2.5 s calm poll, 3 misses', () => {
  assert.equal(BROWSER_TICK_TIMEOUT_MS, 8000);
  assert.equal(BROWSER_IDLE_POLL_MS, 2500);
  assert.equal(BROWSER_SCREEN_MISS_LIMIT, 3);
});

test('present + one or two 404 misses keeps connecting true briefly', () => {
  let result = browserScreenStep({
    present: true,
    connecting: true,
    live: false,
    screenMisses: 0,
    event: 'missing',
  });
  assert.equal(result.connecting, true);
  assert.equal(result.idle, false);
  assert.equal(result.live, false);
  assert.equal(result.screenMisses, 1);
  assert.equal(lineFor(result, true), 'Connecting…');

  result = browserScreenStep({
    present: true,
    connecting: result.connecting,
    live: result.live,
    screenMisses: result.screenMisses,
    event: 'missing',
  });
  assert.equal(result.connecting, true);
  assert.equal(result.idle, false);
  assert.equal(result.screenMisses, 2);
  assert.equal(lineFor(result, true), 'Connecting…');
});

test('present + 3 404 misses clears connecting and shows the calm line', () => {
  let result: BrowserScreenStepResult = { connecting: true, live: false, screenMisses: 0, idle: false };
  for (let step = 0; step < BROWSER_SCREEN_MISS_LIMIT; step += 1) {
    result = browserScreenStep({
      present: true,
      connecting: result.connecting,
      live: result.live,
      screenMisses: result.screenMisses,
      event: 'missing',
    });
  }
  assert.equal(result.connecting, false);
  assert.equal(result.live, false);
  assert.equal(result.screenMisses, 3);
  assert.equal(result.idle, true);
  const line = lineFor(result, true);
  assert.equal(line, BROWSER_NOT_SHOWING_LINE);
  assert.equal(line, 'The browser is not showing a page right now.');
  assert.notEqual(line, 'Connecting…');
});

test('timeouts count as misses like a 404', () => {
  let result: BrowserScreenStepResult = { connecting: true, live: false, screenMisses: 0, idle: false };
  for (let step = 0; step < BROWSER_SCREEN_MISS_LIMIT; step += 1) {
    result = browserScreenStep({
      present: true,
      connecting: result.connecting,
      live: result.live,
      screenMisses: result.screenMisses,
      event: 'timeout',
    });
  }
  assert.equal(result.connecting, false);
  assert.equal(result.idle, true);
  assert.equal(result.screenMisses, 3);
  assert.equal(lineFor(result, true), BROWSER_NOT_SHOWING_LINE);
});

test('!present + 404 immediately clears connecting', () => {
  const result = browserScreenStep({
    present: false,
    connecting: true,
    live: false,
    screenMisses: 0,
    event: 'missing',
  });
  assert.equal(result.connecting, false);
  assert.notEqual(lineFor(result, false), 'Connecting…');
});

test('receiving a frame resets misses to 0 and sets live true', () => {
  // Already missed three times and left "Connecting…".
  const missed = browserScreenStep({
    present: true,
    connecting: true,
    live: false,
    screenMisses: 2,
    event: 'missing',
  });
  assert.equal(missed.connecting, false);
  assert.equal(missed.screenMisses, 3);

  const frame = browserScreenStep({
    present: true,
    connecting: missed.connecting,
    live: missed.live,
    screenMisses: missed.screenMisses,
    event: 'frame',
  });
  assert.equal(frame.screenMisses, 0);
  assert.equal(frame.live, true);
  assert.equal(frame.connecting, false);
  assert.equal(frame.idle, false);
  assert.equal(lineFor(frame, true), 'My Agent is reading the page');
});
