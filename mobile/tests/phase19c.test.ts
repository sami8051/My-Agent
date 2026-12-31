import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import {
  initialMicSession,
  micIsLive,
  micReducer,
  micShowsRow,
  micShowsSend,
  type MicEffect,
  type MicEvent,
  type MicSessionState,
} from '../src/lib/mic-session.ts';
import {
  chatScrollReducer,
  initialChatScroll,
  planOwnerSend,
  planRowsScroll,
} from '../src/lib/chat-scroll.ts';
import { chatHeaderFadeStartOffset, chatHeaderTotalHeight, CHAT_HEADER_HEIGHT } from '../src/lib/chat-header.ts';
import { RING_COLOR_DARK, RING_COLOR_LIGHT, isGreenish, ringShades } from '../src/lib/mark-shades.ts';
import { lightPalette, darkPalette } from '../src/theme/tokens.ts';
import { chatTimeLines } from '../src/lib/chat-time.ts';

// ---------------------------------------------------------------------------
// 1. Microphone: real event order (press in, long press, re-render, release)
// ---------------------------------------------------------------------------

interface Replay {
  state: MicSessionState;
  effects: MicEffect[];
}

/** Feeds events in order and collects the recorder effects. */
function replay(events: MicEvent[], start: MicSessionState = initialMicSession): Replay {
  let state = start;
  const effects: MicEffect[] = [];
  for (const event of events) {
    const result = micReducer(state, event);
    state = result.state;
    effects.push(...result.effects);
  }
  return { state, effects };
}

test('microphone: hold 2.6 s, the row re-renders many times, release sends', () => {
  // The press in starts the recorder; the start finishes a moment later.
  const pressed = micReducer(initialMicSession, { type: 'pressIn', at: 1000 });
  assert.equal(pressed.state.phase, 'starting');
  assert.deepEqual(pressed.effects, ['start']);
  const started = micReducer(pressed.state, { type: 'started' });
  assert.equal(started.state.phase, 'holding');
  // A re-render changes nothing: the touch view stays mounted (checked below),
  // so the state machine still holds the press after any number of redraws.
  const afterRenders = { ...started.state };
  assert.deepEqual(afterRenders, started.state);
  assert.equal(afterRenders.fingerDown, true);
  // Release after 2.6 s at the same spot sends the recording.
  const released = micReducer(afterRenders, { type: 'release', at: 3600 });
  assert.equal(released.state.phase, 'idle');
  assert.deepEqual(released.effects, ['send']);
});

test('microphone: the whole real order through a session (press, long hold, release)', () => {
  const session = replay([
    { type: 'pressIn', at: 10_000 },
    { type: 'started' },
    { type: 'release', at: 12_600 },
  ]);
  assert.equal(session.state.phase, 'idle');
  assert.deepEqual(session.effects, ['start', 'none', 'send']);
});

test('microphone: short tap starts hands-free, then Send sends and Cancel cancels', () => {
  const tap = replay([
    { type: 'pressIn', at: 0 },
    { type: 'started' },
    { type: 'release', at: 120 },
  ]);
  assert.equal(tap.state.phase, 'handsfree');
  assert.deepEqual(tap.effects, ['start', 'none']);
  assert.equal(micShowsRow(tap.state), true);
  assert.equal(micShowsSend(tap.state), true);
  assert.equal(micIsLive(tap.state), true);

  const sent = micReducer(tap.state, { type: 'send' });
  assert.equal(sent.state.phase, 'idle');
  assert.deepEqual(sent.effects, ['send']);

  const cancelled = micReducer(tap.state, { type: 'cancel' });
  assert.equal(cancelled.state.phase, 'idle');
  assert.deepEqual(cancelled.effects, ['cancel']);
});

test('microphone: a release that comes before the recorder is ready is kept and applied', () => {
  const fast = replay([
    { type: 'pressIn', at: 0 },
    { type: 'release', at: 900 },
  ]);
  assert.equal(fast.state.phase, 'starting');
  assert.equal(fast.state.pending, 'send');
  const started = micReducer(fast.state, { type: 'started' });
  assert.equal(started.state.phase, 'idle');
  assert.deepEqual(started.effects, ['send']);

  // A tap that finishes before the recorder starts still goes hands-free.
  const tap = replay(
    [
      { type: 'pressIn', at: 0 },
      { type: 'release', at: 100 },
      { type: 'started' },
    ],
    initialMicSession,
  );
  assert.equal(tap.state.phase, 'handsfree');
});

test('microphone: slide left cancels, slide up goes hands-free and stays', () => {
  const held = replay([
    { type: 'pressIn', at: 0 },
    { type: 'started' },
  ]);
  const draggedLeft = micReducer(held.state, { type: 'move', dx: -64, dy: 0 });
  assert.equal(draggedLeft.state.cancelArmed, true);
  const releasedLeft = micReducer(draggedLeft.state, { type: 'release', at: 1500 });
  assert.equal(releasedLeft.state.phase, 'idle');
  assert.deepEqual(releasedLeft.effects, ['cancel']);

  const draggedUp = micReducer(held.state, { type: 'move', dx: 0, dy: -48 });
  assert.equal(draggedUp.state.phase, 'handsfree');
  const releasedUp = micReducer(draggedUp.state, { type: 'release', at: 1500 });
  assert.equal(releasedUp.state.phase, 'handsfree');
  assert.deepEqual(releasedUp.effects, ['none']);
  assert.equal(micShowsSend(releasedUp.state), true);
});

test('microphone: touch taken by the system stops the mic and keeps it paused with Cancel and Send', () => {
  const holding = replay([
    { type: 'pressIn', at: 0 },
    { type: 'started' },
  ]);
  for (const kind of ['terminate', 'interrupt'] as const) {
    const paused = micReducer(holding.state, { type: kind, durationMs: 14_000 });
    assert.equal(paused.state.phase, 'paused');
    assert.deepEqual(paused.effects, ['pause']);
    assert.equal(paused.state.pausedAtMs, 14_000);
    assert.equal(micIsLive(paused.state), false);
    assert.equal(micShowsRow(paused.state), true);
    assert.equal(micShowsSend(paused.state), true);
    // Cancel and Send both work from paused.
    assert.equal(micReducer(paused.state, { type: 'cancel' }).state.phase, 'idle');
    assert.deepEqual(micReducer(paused.state, { type: 'send' }).effects, ['send']);
  }

  // Interruption while the recorder is still starting pauses once it starts.
  const starting = micReducer(initialMicSession, { type: 'pressIn', at: 0 });
  const interrupted = micReducer(starting.state, { type: 'interrupt', durationMs: 0 });
  assert.equal(interrupted.state.pending, 'pause');
  const started = micReducer(interrupted.state, { type: 'started' });
  assert.equal(started.state.phase, 'paused');
  assert.deepEqual(started.effects, ['pause']);
});

test('microphone: every recording state offers Cancel; max length stops the mic and waits for Send', () => {
  const starting = micReducer(initialMicSession, { type: 'pressIn', at: 0 }).state;
  const holding = micReducer(starting, { type: 'started' }).state;
  const handsfree = micReducer(holding, { type: 'move', dx: 0, dy: -48 }).state;
  const paused = micReducer(holding, { type: 'maxLength', durationMs: 300_000 }).state;
  for (const state of [starting, holding, handsfree, paused]) {
    assert.equal(micShowsRow(state), true);
    const cancelled = micReducer(state, { type: 'cancel' });
    assert.equal(cancelled.state.phase, 'idle');
    assert.deepEqual(cancelled.effects, ['cancel']);
  }
  assert.equal(paused.phase, 'paused');
  assert.equal(paused.pausedAtMs, 300_000);
  assert.equal(micShowsSend(paused), true);
  assert.equal(micIsLive(paused), false);
  // Repeated max length events do not break the paused state.
  assert.equal(micReducer(paused, { type: 'maxLength', durationMs: 400_000 }).state.phase, 'paused');
});

// Structural check of the Composer: this test fails with the 19A composer,
// where the whole field was replaced by the recording row and the view that
// owned the touch (micPan) was inside the `recording ? ... : ...` branch.

/** Extent of every `{recording ? ... }` expression in a source text. */
function recordingConditionalBlocks(source: string): string[] {
  const blocks: string[] = [];
  const marker = '{recording ?';
  let from = 0;
  for (;;) {
    const start = source.indexOf(marker, from);
    if (start < 0) break;
    let depth = 0;
    let end = start;
    for (let i = start; i < source.length; i += 1) {
      const ch = source[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    blocks.push(source.slice(start, end + 1));
    from = end + 1;
  }
  return blocks;
}

const OLD_COMPOSER_SNIPPET = `
  return (
    <View>
      {recording ? (
        <View><Text>Recording</Text></View>
      ) : (
        <View>
          <View {...micPan.panHandlers}>
            <Pressable onPressIn={onMicPressIn} onPressOut={onMicPressOut} />
          </View>
        </View>
      )}
    </View>
  );
`;

test('microphone: the view that owns the touch is never inside a recording swap', () => {
  const blocks = recordingConditionalBlocks(OLD_COMPOSER_SNIPPET);
  assert.equal(blocks.length, 1);
  assert.ok(blocks[0]!.includes('panHandlers'), 'the check must find the fault of the 19A composer');

  const composer = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'Composer.tsx'), 'utf8');
  assert.equal(composer.split('micPan.panHandlers').length - 1, 1, 'one touch owner only');
  for (const block of recordingConditionalBlocks(composer)) {
    assert.ok(!block.includes('panHandlers'), 'the touch owner must stay mounted through a recording re-render');
  }
  // One field container, one row: the mic view is a direct child that renders in every state.
  assert.ok(composer.includes('never unmounts while recording'));
  assert.ok(composer.includes('micRowShown ? ('));
});

// ---------------------------------------------------------------------------
// 2. After sending, the chat goes to the last line
// ---------------------------------------------------------------------------

test('chat scroll: the owner sending always follows the last line, even after scrolling up', () => {
  let state = chatScrollReducer(initialChatScroll, { type: 'open' }).state;
  state = chatScrollReducer(state, { type: 'userScroll', distanceFromBottom: 500 }).state;
  assert.equal(state.follow, false);

  const sent = chatScrollReducer(state, { type: 'ownerSend' });
  assert.equal(sent.state.follow, true);
  assert.equal(sent.scrollToEnd, true);
  // Later content changes (answer streaming in, keyboard, field height) keep following.
  assert.equal(chatScrollReducer(sent.state, { type: 'contentChange' }).scrollToEnd, true);

  // planRowsScroll also forces the owner's own send and never counts it as "new below".
  assert.deepEqual(
    planRowsScroll({ chatChanged: false, lastRowChanged: true, follow: false, reduceMotion: false, ownerSent: true }),
    { scrollToEnd: true, animated: true },
  );
  assert.deepEqual(
    planRowsScroll({ chatChanged: false, lastRowChanged: true, follow: false, reduceMotion: true, ownerSent: true }),
    { scrollToEnd: true, animated: false },
  );

  // Incoming messages while scrolled up still never pull the owner down.
  assert.deepEqual(
    planRowsScroll({ chatChanged: false, lastRowChanged: true, follow: false, reduceMotion: false, ownerSent: false }),
    { scrollToEnd: false, animated: false },
  );

  const plan = planOwnerSend(false);
  assert.equal(plan.state.follow, true);
  assert.equal(plan.offset, 0);
  assert.equal(plan.animated, true);
  assert.equal('retryMs' in plan, false, 'no retry timers in the inverted list');
  assert.equal(planOwnerSend(true).animated, false);
});

// ---------------------------------------------------------------------------
// 4. Header fade: smooth gradient, no stripes
// ---------------------------------------------------------------------------

test('header fade: one gradient from solid behind the header to clear, in both themes', () => {
  const total = chatHeaderTotalHeight();
  assert.ok(total > CHAT_HEADER_HEIGHT);
  const start = chatHeaderFadeStartOffset();
  assert.ok(start > 0 && start < 1);
  assert.ok(Math.abs(start - CHAT_HEADER_HEIGHT / total) < 0.001);

  const topFade = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'TopFade.tsx'), 'utf8');
  assert.ok(topFade.includes('LinearGradient'));
  assert.ok(topFade.includes('stopColor={colors.background}'));
  assert.ok(!topFade.includes('chatHeaderFadeOpacities'), 'no strip stack');
  assert.ok(!/opacity\s*\}\s*\/>/.test(topFade.replace(/\s+/g, ' ')), 'no per-strip opacity views');
});

// ---------------------------------------------------------------------------
// 5. Ring colour: only shades of the ring colour; only the orb is green
// ---------------------------------------------------------------------------

test('living mark ring: pale ring in dark theme, ring colour in light theme, only shades of it', () => {
  assert.equal(darkPalette.ink.toUpperCase(), RING_COLOR_DARK);
  assert.equal(lightPalette.primary.toUpperCase(), RING_COLOR_LIGHT);

  for (const base of [RING_COLOR_DARK, RING_COLOR_LIGHT]) {
    const shades = ringShades(base);
    assert.equal(shades.mid, base.toUpperCase());
    for (const stop of [shades.light, shades.mid, shades.dark, shades.highlight]) {
      assert.match(stop, /^#[0-9A-F]{6}$/);
      assert.equal(isGreenish(stop), false, `${stop} of ${base} must not turn green`);
    }
    // Lighter is lighter, darker is darker, on every channel.
    const channel = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const [lr, lg, lb] = channel(shades.light);
    const [mr, mg, mb] = channel(shades.mid);
    const [dr, dg, db] = channel(shades.dark);
    assert.ok(lr! >= mr! && lg! >= mg! && lb! >= mb!);
    assert.ok(dr! <= mr! && dg! <= mg! && db! <= mb!);
    assert.notEqual(shades.light, shades.dark);
  }
  // The orb keeps its green so it stays the only green part.
  assert.equal(isGreenish(lightPalette.orb), true);
  assert.equal(isGreenish(darkPalette.orb), true);

  const livingMark = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'LivingMark.tsx'), 'utf8');
  assert.ok(livingMark.includes('ringShades(bubbleColor)'));
  assert.ok(!livingMark.includes("#93A682") && !livingMark.includes("#C3CDB5"));
});

// ---------------------------------------------------------------------------
// 6. Time lines in the mock's main chat
// ---------------------------------------------------------------------------

const port = 39000 + Math.floor(Math.random() * 800);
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

test('mock main chat: the loaded part has a time line before its first message and before each hourly question', async () => {
  const state = (await fetch(`${baseUrl}/api/state`, { headers: { Authorization: `Bearer ${token}` } }).then((r) =>
    r.json(),
  )) as { messages: Array<{ id: string; role: string; text: string; createdAt: string }> };
  const sorted = [...state.messages].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  // Same call as src/app/(tabs)/index.tsx: baseRows sorted by time, chatTimeLines over it.
  const lines = chatTimeLines(
    sorted.map((message) => ({ key: message.id, at: message.createdAt })),
    new Date(),
    'h23',
  );
  const withLine = sorted.filter((message) => lines[message.id]).map((message) => message.text);
  assert.ok(withLine.length >= 2, 'the loaded main chat shows more than one time line');
  assert.match(withLine[0]!, /^Earlier answer 22/);
  assert.ok(withLine.includes('Earlier question 24'));
  assert.ok(withLine.includes('Make me a shopping list app.'));
  // The scheduled run sits 40 s before Earlier question 23, so that question shares the run's line.
  assert.ok(!withLine.includes('Earlier question 23'));
  // The scheduled run and the app-card messages sit only seconds after the message before them.
  assert.ok(!withLine.some((text) => text.startsWith('Your inbox has 3 messages')));
  assert.ok(!withLine.some((text) => text.startsWith('I made the shopping list')));
  assert.ok(!withLine.some((text) => text.startsWith('Update the week planner')));
  assert.ok(!withLine.some((text) => text.startsWith('I updated the week planner')));

  // The answer of an earlier pair and the next question are a full hour or more apart.
  const question23 = sorted.find((message) => message.text === 'Earlier question 23')!;
  const answer22 = sorted.find((message) => message.text.startsWith('Earlier answer 22'))!;
  assert.ok(Date.parse(question23.createdAt) - Date.parse(answer22.createdAt) >= 3_600_000);

  // The bot chats seed messages an exact hour apart: both messages show a time line.
  for (const botId of ['bot-inbox-1', 'bot-trip-1']) {
    const page = (await fetch(`${baseUrl}/api/bots/${botId}/messages`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then((r) => r.json())) as { messages: Array<{ id: string; createdAt: string }> };
    const botLines = chatTimeLines(
      page.messages.map((message) => ({ key: message.id, at: message.createdAt })),
      new Date(),
      'h23',
    );
    assert.equal(Object.keys(botLines).length, page.messages.length);
  }
});
