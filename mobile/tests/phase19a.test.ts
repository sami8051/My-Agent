import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';

import {
  TIME_LINE_GAP_MS,
  chatTimeLines,
  clockWithCycle,
  exactMessageTime,
  shouldShowTimeLine,
  timeLineLabel,
} from '../src/lib/chat-time.ts';
import { TIGHT_GAP_DP, WIDE_GAP_DP, planChatGroups, userBubbleRadii } from '../src/lib/chat-groups.ts';
import {
  BLINK_MAX_GAP_MS,
  BLINK_MIN_GAP_MS,
  BLINK_MS,
  nextRestDelay,
  nextRestStep,
  restEventFor,
  restEventOffsets,
  showsEyes,
} from '../src/lib/mark-blink.ts';
import {
  MIC_CANCEL_DP,
  MIC_HANDSFREE_DP,
  isMicTap,
  micHoldMove,
  micHoldRelease,
  micLevelBars,
} from '../src/lib/mic-gesture.ts';
import { THINKING_WORD, headerLine, headerPictureLabel, statusWords } from '../src/lib/status-words.ts';
import {
  PRESS_MS,
  PRESS_SCALE,
  TICK_HOLD_MS,
  badgeShouldPop,
  hapticFor,
  messageEntrance,
  newMessagesLabel,
  pressDuration,
  pressScaleValue,
  sheetCloseDecision,
} from '../src/lib/feel.ts';
import { TYPING_GLANCE_THROTTLE_MS, noteTyping, resetTypingSignal, subscribeTyping } from '../src/lib/living-signal.ts';
import { EMPTY_CHAT_NOTE } from '../src/lib/chat-view.ts';
import { CHAT_HEADER_CONTENT_PADDING, chatHeaderFadeOpacities, chatHeaderTotalHeight } from '../src/lib/chat-header.ts';

// ---------------------------------------------------------------------------
// 3. Time lines
// ---------------------------------------------------------------------------

const at = (iso: string) => new Date(iso).getTime();

test('time lines: Today, Yesterday, weekday and another year in 24 and 12 hour clocks', () => {
  const now = new Date(2026, 11, 31, 12, 0, 0);
  assert.equal(clockWithCycle(new Date(2026, 11, 31, 8, 30), 'h23'), '8:30');
  assert.equal(clockWithCycle(new Date(2026, 11, 31, 21, 10), 'h23'), '21:10');
  assert.equal(clockWithCycle(new Date(2026, 11, 31, 21, 10), 'h12'), '9:10 PM');
  assert.equal(clockWithCycle(new Date(2026, 11, 31, 0, 5), 'h12'), '12:05 AM');
  assert.equal(clockWithCycle(new Date(2026, 11, 31, 12, 5), 'h12'), '12:05 PM');

  assert.equal(timeLineLabel(new Date(2026, 11, 31, 8, 30), now, 'h23'), 'Today, 8:30');
  assert.equal(timeLineLabel(new Date(2026, 11, 30, 21, 10), now, 'h23'), 'Yesterday, 21:10');
  assert.equal(timeLineLabel(new Date(2026, 11, 28, 9, 5), now, 'h23'), 'Mon 28 Dec, 9:05');
  assert.equal(timeLineLabel(new Date(2026, 11, 31, 8, 30), now, 'h12'), 'Today, 8:30 AM');
  assert.equal(timeLineLabel(new Date(2025, 11, 29, 9, 5), now, 'h23'), 'Mon 29 Dec 2025, 9:05');
});

test('time lines: before the first message, after an hour, on a new day, not inside a gap under an hour', () => {
  const now = new Date(2026, 11, 31, 12, 0, 0);
  const base = now.getTime();
  assert.equal(shouldShowTimeLine(null, base, now), true);
  assert.equal(shouldShowTimeLine(base, base + 59 * 60_000, now), false);
  assert.equal(shouldShowTimeLine(base, base + TIME_LINE_GAP_MS, now), true);
  // A new day shows even after a short gap (23:50 to 00:10).
  const late = new Date(2026, 11, 30, 23, 50, 0).getTime();
  const early = new Date(2026, 11, 31, 0, 10, 0).getTime();
  assert.equal(shouldShowTimeLine(late, early, now), true);
});

test('chatTimeLines gives one line per needed row and skips rows without time', () => {
  const now = new Date(2026, 11, 31, 12, 0, 0);
  const lines = chatTimeLines(
    [
      { key: 'a', at: new Date(2026, 11, 30, 21, 10) },
      { key: 'b', at: new Date(2026, 11, 30, 21, 12) },
      { key: 'no-time', at: null },
      { key: 'c', at: new Date(2026, 11, 30, 22, 40) },
      { key: 'd', at: new Date(2026, 11, 31, 8, 30) },
    ],
    now,
    'h23',
  );
  assert.deepEqual(lines, {
    a: 'Yesterday, 21:10',
    c: 'Yesterday, 22:40',
    d: 'Today, 8:30',
  });
});

test('exactMessageTime for the long press menu', () => {
  const time = new Date(2026, 11, 28, 9, 5);
  assert.equal(exactMessageTime(time, 'h23'), 'Mon 28 Dec 2026, 9:05');
  assert.equal(exactMessageTime(time, 'h12'), 'Mon 28 Dec 2026, 9:05 AM');
});

// ---------------------------------------------------------------------------
// 3. Grouping
// ---------------------------------------------------------------------------

test('grouping: same side within 2 minutes is tight (4 dp) and shares corners; else 16 dp', () => {
  const t0 = at('2026-12-31T10:00:00Z');
  const plans = planChatGroups([
    { key: 'a', role: 'user', at: t0 },
    { key: 'b', role: 'user', at: t0 + 120_000 },
    { key: 'c', role: 'user', at: t0 + 120_000 + 120_001 },
    { key: 'd', role: 'assistant', at: t0 + 300_000 },
    { key: 'e', role: 'assistant', at: t0 + 320_000 },
    { key: 'f', role: 'other', at: t0 + 330_000 },
    { key: 'g', role: 'user', at: t0 + 340_000 },
  ]);
  assert.deepEqual(
    plans.map((plan) => plan.gapBefore),
    [WIDE_GAP_DP, TIGHT_GAP_DP, WIDE_GAP_DP, WIDE_GAP_DP, TIGHT_GAP_DP, WIDE_GAP_DP, WIDE_GAP_DP],
  );
  assert.deepEqual(
    plans.map((plan) => plan.tightNext),
    [true, false, false, true, false, false, false],
  );
  const radii = userBubbleRadii(true, false);
  assert.equal(radii.topRight, 6);
  assert.equal(radii.topLeft, 20);
  const lone = userBubbleRadii(false, false);
  assert.equal(lone.topRight, 20);
  assert.equal(lone.bottomRight, 6);
});

// ---------------------------------------------------------------------------
// 2. Blink schedule
// ---------------------------------------------------------------------------

test('blink schedule: uneven gaps of 4 to 9 s, blink or double blink or glance', () => {
  assert.equal(nextRestDelay(() => 0), BLINK_MIN_GAP_MS);
  assert.equal(nextRestDelay(() => 1), BLINK_MAX_GAP_MS);
  assert.ok(nextRestDelay(() => 0.5) > 6000 && nextRestDelay(() => 0.5) < 7000);
  assert.equal(nextRestDelay(() => Number.NaN), BLINK_MIN_GAP_MS);

  assert.equal(restEventFor(() => 0.05), 'glance');
  assert.equal(restEventFor(() => 0.3), 'double');
  assert.equal(restEventFor(() => 0.9), 'blink');

  assert.deepEqual(restEventOffsets('blink'), [0]);
  assert.equal(restEventOffsets('double').length, 2);
  assert.ok(restEventOffsets('double')[1]! > BLINK_MS);
  assert.deepEqual(restEventOffsets('glance'), []);

  const step = nextRestStep(() => 0.5);
  assert.ok(step.delayMs >= BLINK_MIN_GAP_MS && step.delayMs <= BLINK_MAX_GAP_MS);

  assert.equal(showsEyes(44), true);
  assert.equal(showsEyes(28), true);
  assert.equal(showsEyes(27.9), false);
});

// ---------------------------------------------------------------------------
// 4. Microphone gesture
// ---------------------------------------------------------------------------

test('microphone: short tap starts hands-free, hold and release sends', () => {
  assert.equal(isMicTap(100, 2, 2), true);
  assert.equal(isMicTap(500, 2, 2), false);
  assert.equal(isMicTap(100, 40, 0), false);

  assert.equal(micHoldRelease({ dx: 0, dy: 0, elapsedMs: 900, mode: 'holding' }), 'send');
  assert.equal(micHoldRelease({ dx: 3, dy: -4, elapsedMs: 120, mode: 'holding' }), 'handsfree');
  assert.equal(micHoldRelease({ dx: 0, dy: 0, elapsedMs: 900, mode: 'handsfree' }), 'handsfree');
});

test('microphone: slide left cancels, slide up goes hands-free', () => {
  assert.equal(micHoldMove({ dx: -MIC_CANCEL_DP, dy: 0, mode: 'holding' }), 'cancel');
  assert.equal(micHoldMove({ dx: -20, dy: -MIC_HANDSFREE_DP, mode: 'holding' }), 'handsfree');
  assert.equal(micHoldMove({ dx: 0, dy: 0, mode: 'holding' }), 'none');
  assert.equal(micHoldMove({ dx: -MIC_CANCEL_DP, dy: 0, mode: 'handsfree' }), 'none');

  assert.equal(micHoldRelease({ dx: -MIC_CANCEL_DP, dy: 0, elapsedMs: 900, mode: 'holding' }), 'cancel');
  assert.equal(
    micHoldRelease({ dx: 50, dy: 0, elapsedMs: 900, mode: 'holding', cancelArmed: true }),
    'cancel',
  );
  assert.equal(micHoldRelease({ dx: 0, dy: -MIC_HANDSFREE_DP, elapsedMs: 900, mode: 'holding' }), 'handsfree');
});

test('live level bars stay in range and follow the meter', () => {
  const quiet = micLevelBars(-55, 1);
  const loud = micLevelBars(-5, 1);
  assert.equal(quiet.length, 5);
  assert.equal(loud.length, 5);
  for (const bar of [...quiet, ...loud, ...micLevelBars(undefined, 3)]) {
    assert.ok(bar >= 0.18 && bar <= 1);
  }
  const average = (bars: number[]) => bars.reduce((sum, value) => sum + value, 0) / bars.length;
  assert.ok(average(loud) > average(quiet));
});

// ---------------------------------------------------------------------------
// 1. Status words
// ---------------------------------------------------------------------------

test('status words come from real activity, Thinking when nothing is known', () => {
  assert.equal(statusWords([{ step: 'Reading your mail' }], true), 'Reading your mail');
  assert.equal(statusWords([{ step: 'searching the web' }], true), 'Searching the web');
  assert.equal(statusWords([{ title: 'Reading your calendar' }], true), 'Reading your calendar');
  assert.equal(statusWords([{ doing: 'tool', tool: 'web_search' }], true), 'Searching the web');
  assert.equal(statusWords([{ doing: 'tool', site: 'example.com' }], true), 'Reading example.com');
  assert.equal(statusWords([{ doing: 'model' }], true), THINKING_WORD);
  assert.equal(statusWords([], true), THINKING_WORD);
  assert.equal(statusWords(null, true), THINKING_WORD);
  assert.equal(statusWords([{ step: 'Reading your mail' }], false), '');
});

test('header line: at rest name and model, while working name and what it does now', () => {
  assert.equal(headerLine({ name: 'My Agent', model: 'GPT-5 mini', working: false }), 'My Agent · GPT-5 mini');
  assert.equal(headerLine({ name: 'Trip planner', working: false }), 'Trip planner');
  assert.equal(
    headerLine({ name: 'My Agent', model: 'GPT-5 mini', working: true, words: 'Reading your mail' }),
    'My Agent · Reading your mail',
  );
  assert.equal(headerLine({ name: 'My Agent', working: true, words: '' }), `My Agent · ${THINKING_WORD}`);
  assert.equal(
    headerPictureLabel({ name: 'My Agent', line: 'My Agent · Searching the web' }),
    'My Agent · Searching the web. Show what My Agent is doing',
  );
});

// ---------------------------------------------------------------------------
// 5. Feel
// ---------------------------------------------------------------------------

test('feel: press scale, light vibrations only for the listed moments', () => {
  assert.equal(PRESS_SCALE, 0.98);
  assert.equal(PRESS_MS, 90);
  assert.equal(pressScaleValue(false), PRESS_SCALE);
  assert.equal(pressScaleValue(true), 1);
  assert.equal(pressDuration(false), PRESS_MS);
  assert.equal(pressDuration(true), 0);

  assert.equal(hapticFor('send'), 'light');
  assert.equal(hapticFor('cancel'), 'light');
  assert.equal(hapticFor('reaction'), 'selection');
  assert.equal(hapticFor('tick'), 'light');
  assert.equal(hapticFor('start'), 'light');
  assert.equal(hapticFor('decline'), 'light');
  assert.equal(hapticFor('longPress'), 'light');
  assert.equal(hapticFor('none'), 'none');
});

test('feel: sheet drag closes on a long drag or fast flick, else springs back', () => {
  assert.equal(sheetCloseDecision({ dy: 100, vy: 0 }), 'close');
  assert.equal(sheetCloseDecision({ dy: 30, vy: 0.8 }), 'close');
  assert.equal(sheetCloseDecision({ dy: 20, vy: 0.1 }), 'back');
  assert.equal(sheetCloseDecision({ dy: 200, vy: 2, canClose: false }), 'back');
  assert.equal(sheetCloseDecision({ dy: Number.NaN, vy: 0 }), 'back');
});

test('feel: badge pops only when the count grows; new message rises only when new', () => {
  assert.equal(badgeShouldPop(null, 3), false);
  assert.equal(badgeShouldPop(1, 2), true);
  assert.equal(badgeShouldPop(2, 2), false);
  assert.equal(badgeShouldPop(3, 1), false);
  assert.equal(badgeShouldPop(1, 0), false);

  assert.deepEqual(messageEntrance({ isNew: true, opening: false, reduceMotion: false }), {
    animate: true,
    rise: true,
  });
  assert.deepEqual(messageEntrance({ isNew: true, opening: true, reduceMotion: false }), {
    animate: false,
    rise: false,
  });
  assert.deepEqual(messageEntrance({ isNew: true, opening: false, reduceMotion: true }), {
    animate: false,
    rise: false,
  });
  assert.deepEqual(messageEntrance({ isNew: false, opening: false, reduceMotion: false }), {
    animate: false,
    rise: false,
  });

  assert.equal(TICK_HOLD_MS, 600);
  assert.equal(newMessagesLabel(0), '0 new messages');
  assert.equal(newMessagesLabel(1), '1 new message');
  assert.equal(newMessagesLabel(4), '4 new messages');
});

test('empty chat note and chat header fade numbers', () => {
  assert.equal(EMPTY_CHAT_NOTE, 'My Agent can make mistakes.');
  const fade = chatHeaderFadeOpacities();
  assert.ok(fade.length > 0);
  assert.ok(fade[0]! > fade[fade.length - 1]!);
  assert.equal(fade[fade.length - 1], 0);
  assert.equal(chatHeaderTotalHeight(), chatHeaderTotalHeight());
  assert.ok(CHAT_HEADER_CONTENT_PADDING > 0);
});

test('typing glance signal is throttled', () => {
  resetTypingSignal();
  let count = 0;
  const unsubscribe = subscribeTyping(() => {
    count += 1;
  });
  noteTyping(1000);
  noteTyping(1100);
  noteTyping(1000 + TYPING_GLANCE_THROTTLE_MS);
  unsubscribe();
  noteTyping(5000);
  assert.equal(count, 2);
  resetTypingSignal();
});

// ---------------------------------------------------------------------------
// Mock server: speech-to-text state
// ---------------------------------------------------------------------------

const port = 38000 + Math.floor(Math.random() * 800);
const token = 'mock-token-4311';
const baseUrl = `http://127.0.0.1:${port}`;
let server: ChildProcess | null = null;

async function waitForPort(p: number): Promise<void> {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${p}/my-apps/health`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The mock server did not start.');
}

before(async () => {
  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000', MOCK_RESET: '1' },
    stdio: 'ignore',
  });
  await waitForPort(port);
});

after(() => {
  server?.kill();
});

test('mock server: speechReady in configuration and its toggle', async () => {
  const state = await fetch(`${baseUrl}/api/state`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
  assert.equal(state.configuration.speechReady, true);

  const toggle = await fetch(`${baseUrl}/mock/speech`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ready: false }),
  });
  assert.equal(toggle.status, 200);

  const off = await fetch(`${baseUrl}/api/state`, { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
  assert.equal(off.configuration.speechReady, false);

  await fetch(`${baseUrl}/mock/speech`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ready: true }),
  });
});
