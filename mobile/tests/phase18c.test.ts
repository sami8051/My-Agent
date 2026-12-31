import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BROWSER_FRAME_MAX_BYTES,
  BROWSER_INPUT_BATCH,
  BROWSER_MAX_ATTEMPTS,
  BROWSER_MAX_ZOOM,
  BROWSER_MIN_ZOOM,
  BROWSER_TEXT_PIECE,
  BrowserFrameParser,
  browserAddress,
  browserDragScroll,
  browserFailureMessage,
  browserFrameMime,
  browserKeyInput,
  browserMoveInput,
  browserPinchZoom,
  browserPictureRect,
  browserPresence,
  browserReconnectDelay,
  browserScrollInput,
  browserStateLine,
  browserTapInputs,
  browserTextInputs,
  browserUnavailable,
  clampBrowserZoom,
  isBrowserHandoffMessage,
  openBrowserHandoff,
  splitBrowserText,
  touchDistance,
  touchToPagePoint,
} from '../src/lib/browser.ts';
import {
  BAR_HEIGHT,
  BAR_RIGHT_SLOT_EMPTY,
  BAR_ROUND_RESERVE,
  CHIPS_FADE_HEIGHT,
  CHIPS_FADE_STEPS,
  barPillMargins,
  bottomFadeOpacities,
} from '../src/lib/bottom-bar.ts';
import { composerChatName } from '../src/lib/chat-view.ts';
import {
  REACTION_BADGE_EMOJI,
  REACTION_BADGE_OFFSET,
  REACTION_BADGE_RING,
  REACTION_BADGE_SIZE,
} from '../src/lib/message-actions.ts';
import { TODO_SCROLL_RETRIES_MS } from '../src/lib/tasks.ts';

// ---------------------------------------------------------------------------
// Address
// ---------------------------------------------------------------------------

test('address parts: host in bold, rest after it, secure flag', () => {
  assert.deepEqual(browserAddress('https://example.com/inbox?x=1#top'), {
    host: 'example.com',
    rest: '/inbox?x=1#top',
    secure: true,
  });
  assert.deepEqual(browserAddress('http://example.com'), {
    host: 'example.com',
    rest: '',
    secure: false,
  });
  assert.deepEqual(browserAddress('example.com/login'), {
    host: 'example.com',
    rest: '/login',
    secure: true,
  });
  assert.deepEqual(browserAddress('https://example.com/'), {
    host: 'example.com',
    rest: '',
    secure: true,
  });
  assert.equal(browserAddress(''), null);
  assert.equal(browserAddress(null), null);
  assert.equal(browserAddress('   '), null);
  assert.equal(browserAddress('not a url'), null);
  assert.equal(browserAddress('javascript:alert(1)'), null);
  assert.equal(browserAddress('ftp://example.com/file'), null);
});

// ---------------------------------------------------------------------------
// Picture rectangle, touch and zoom
// ---------------------------------------------------------------------------

test('picture rectangle: contain fit, zoom and rotation', () => {
  const fit = browserPictureRect({ imageWidth: 800, imageHeight: 400, viewWidth: 400, viewHeight: 400 });
  assert.deepEqual(fit, { left: 0, top: 100, width: 400, height: 200, scale: 0.5 });
  const zoomed = browserPictureRect({ imageWidth: 800, imageHeight: 400, viewWidth: 400, viewHeight: 400, zoom: 2 });
  assert.deepEqual(zoomed, { left: -200, top: 0, width: 800, height: 400, scale: 1 });
  const turned = browserPictureRect({ imageWidth: 800, imageHeight: 400, viewWidth: 400, viewHeight: 400, rotation: 90 });
  assert.deepEqual(turned, { left: 100, top: 0, width: 200, height: 400, scale: 0.5 });
  const panned = browserPictureRect({ imageWidth: 800, imageHeight: 400, viewWidth: 400, viewHeight: 400, zoom: 2, panX: 10, panY: -5 });
  assert.deepEqual(panned, { left: -190, top: -5, width: 800, height: 400, scale: 1 });
  assert.equal(browserPictureRect({ imageWidth: 0, imageHeight: 400, viewWidth: 400, viewHeight: 400 }), null);
  assert.equal(browserPictureRect({ imageWidth: 800, imageHeight: 400, viewWidth: 0, viewHeight: 400 }), null);
});

test('touch to page point: letterbox, zoom, rotation, clamp', () => {
  const base = { imageWidth: 800, imageHeight: 400, viewWidth: 400, viewHeight: 400 };
  assert.deepEqual(touchToPagePoint({ ...base, touchX: 0, touchY: 100 }), { x: 0, y: 0 });
  assert.deepEqual(touchToPagePoint({ ...base, touchX: 200, touchY: 200 }), { x: 0.5, y: 0.5 });
  assert.deepEqual(touchToPagePoint({ ...base, touchX: 400, touchY: 300 }), { x: 1, y: 1 });
  // A touch in the letterbox above the picture is outside.
  assert.equal(touchToPagePoint({ ...base, touchX: 200, touchY: 50 }), null);
  assert.deepEqual(touchToPagePoint({ ...base, touchX: 200, touchY: 50, clamp: true }), { x: 0.5, y: 0 });
  // With zoom 2 the picture fills the view width; the view edges are not the page edges.
  assert.deepEqual(touchToPagePoint({ ...base, zoom: 2, touchX: 0, touchY: 0 }), { x: 0.25, y: 0 });
  assert.deepEqual(touchToPagePoint({ ...base, zoom: 2, touchX: 400, touchY: 400 }), { x: 0.75, y: 1 });
  // Rotation: the displayed corners map back to the page corners.
  const turned = { ...base, rotation: 90 as const };
  assert.deepEqual(touchToPagePoint({ ...turned, touchX: 100, touchY: 0 }), { x: 0, y: 1 });
  assert.deepEqual(touchToPagePoint({ ...turned, touchX: 200, touchY: 0 }), { x: 0, y: 0.5 });
  assert.deepEqual(touchToPagePoint({ ...turned, touchX: 300, touchY: 400 }), { x: 1, y: 0 });
  const half = { ...base, rotation: 180 as const };
  assert.deepEqual(touchToPagePoint({ ...half, touchX: 0, touchY: 100 }), { x: 1, y: 1 });
  assert.deepEqual(touchToPagePoint({ ...half, touchX: 400, touchY: 300 }), { x: 0, y: 0 });
  const three = { ...base, rotation: 270 as const };
  assert.deepEqual(touchToPagePoint({ ...three, touchX: 100, touchY: 0 }), { x: 1, y: 0 });
  assert.deepEqual(touchToPagePoint({ ...three, touchX: 300, touchY: 400 }), { x: 0, y: 1 });
  // A zero size picture has no point.
  assert.equal(touchToPagePoint({ imageWidth: 0, imageHeight: 0, viewWidth: 400, viewHeight: 400, touchX: 1, touchY: 1 }), null);
});

test('zoom stays between 1 and 4 and pinch scales from the start distance', () => {
  assert.equal(BROWSER_MIN_ZOOM, 1);
  assert.equal(BROWSER_MAX_ZOOM, 4);
  assert.equal(clampBrowserZoom(0.2), 1);
  assert.equal(clampBrowserZoom(9), 4);
  assert.equal(clampBrowserZoom(Number.NaN), 1);
  assert.equal(clampBrowserZoom(2.5), 2.5);
  assert.equal(browserPinchZoom({ startZoom: 1, startDistance: 100, currentDistance: 250 }), 2.5);
  assert.equal(browserPinchZoom({ startZoom: 2, startDistance: 100, currentDistance: 400 }), 4);
  assert.equal(browserPinchZoom({ startZoom: 2, startDistance: 100, currentDistance: 10 }), 1);
  assert.equal(browserPinchZoom({ startZoom: 3, startDistance: 0, currentDistance: 100 }), 3);
  assert.equal(touchDistance({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
});

test('drag becomes wheel scroll in page pixels, with rotation and zoom', () => {
  assert.deepEqual(browserDragScroll({ deltaViewX: 10, deltaViewY: -20, scale: 0.5 }), { deltaX: 20, deltaY: -40 });
  assert.deepEqual(browserDragScroll({ deltaViewX: 10, deltaViewY: -20, scale: 1, rotation: 90 }), { deltaX: -20, deltaY: -10 });
  assert.deepEqual(browserDragScroll({ deltaViewX: 10, deltaViewY: -20, scale: 1, rotation: 180 }), { deltaX: -10, deltaY: 20 });
  assert.deepEqual(browserDragScroll({ deltaViewX: 10, deltaViewY: -20, scale: 1, rotation: 270 }), { deltaX: 20, deltaY: 10 });
  assert.deepEqual(browserDragScroll({ deltaViewX: 5, deltaViewY: 5, scale: 0 }), { deltaX: 5, deltaY: 5 });
});

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

test('inputs: tap, move, scroll, keys and text', () => {
  const tap = browserTapInputs({ x: 0.25, y: 0.5 });
  assert.deepEqual(tap, [
    { type: 'mouse', event: 'move', x: 0.25, y: 0.5 },
    { type: 'mouse', event: 'down', x: 0.25, y: 0.5, button: 'left' },
    { type: 'mouse', event: 'up', x: 0.25, y: 0.5, button: 'left' },
  ]);
  assert.deepEqual(browserMoveInput({ x: 0.1, y: 0.9 }), { type: 'mouse', event: 'move', x: 0.1, y: 0.9 });
  assert.equal(browserScrollInput({ deltaX: 0, deltaY: 0 }), null);
  assert.deepEqual(browserScrollInput({ deltaX: 0, deltaY: 120 }), { type: 'wheel', deltaX: 0, deltaY: 120 });
  assert.deepEqual(browserKeyInput('Enter'), { type: 'key', key: 'Enter' });
  assert.deepEqual(browserKeyInput('Tab'), { type: 'key', key: 'Tab' });
  assert.deepEqual(browserKeyInput('Backspace'), { type: 'key', key: 'Backspace' });
  assert.deepEqual(browserKeyInput('Control+A'), { type: 'key', key: 'Control+A' });
  assert.equal(browserKeyInput('Ctrl-A'), null);
  assert.equal(browserKeyInput('A B'), null);
  assert.equal(browserKeyInput(''), null);
  assert.equal(BROWSER_INPUT_BATCH, 12);
  assert.equal(BROWSER_TEXT_PIECE, 2000);
  assert.deepEqual(browserTextInputs('code 1234'), [{ type: 'text', text: 'code 1234' }]);
  assert.equal(browserTextInputs('').length, 0);
  // A long text is split into pieces of at most the piece size.
  const long = 'a'.repeat(4500);
  const pieces = browserTextInputs(long);
  assert.equal(pieces.length, 3);
  assert.deepEqual(pieces.map((input) => (input.type === 'text' ? input.text.length : 0)), [2000, 2000, 500]);
  // A character is never cut in half.
  assert.deepEqual(splitBrowserText('😀😀😀', 2), ['😀😀', '😀']);
});

// ---------------------------------------------------------------------------
// Frame stream
// ---------------------------------------------------------------------------

function frameOf(bytes: number[]): Uint8Array {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(bytes.length, 0);
  return new Uint8Array(Buffer.concat([header, Buffer.from(bytes)]));
}

test('frame parser reads split headers, split pictures, keep-alives and several frames', () => {
  const png = [0x89, 0x50, 0x4e, 0x47, 1, 2, 3];
  const jpg = [0xff, 0xd8, 0xff, 4, 5];
  const zero = Buffer.from([0, 0, 0, 0]);
  const stream = Buffer.concat([frameOf(png), zero, frameOf(jpg)]);
  const parser = new BrowserFrameParser();
  const frames: Uint8Array[] = [];
  // One byte at a time is the worst split.
  for (const byte of stream) {
    frames.push(...parser.push(new Uint8Array([byte])));
  }
  assert.equal(frames.length, 2);
  assert.deepEqual(Array.from(frames[0]!), png);
  assert.deepEqual(Array.from(frames[1]!), jpg);
  assert.equal(browserFrameMime(frames[0]!), 'image/png');
  assert.equal(browserFrameMime(frames[1]!), 'image/jpeg');
  assert.equal(browserFrameMime(new Uint8Array([1, 2, 3])), 'image/jpeg');
});

test('frame parser refuses a frame larger than 4 MB', () => {
  const parser = new BrowserFrameParser();
  const header = Buffer.alloc(4);
  header.writeUInt32BE(BROWSER_FRAME_MAX_BYTES + 1, 0);
  assert.throws(() => parser.push(new Uint8Array(header)), /Invalid browser frame/);
});

// ---------------------------------------------------------------------------
// States, reconnect and clear words
// ---------------------------------------------------------------------------

test('the state line uses the words of the task', () => {
  const base = {
    open: false,
    control: false,
    live: false,
    connecting: false,
    returning: false,
    reconnecting: false,
    unavailable: false,
    paused: false,
  };
  assert.equal(browserStateLine(base), 'Nothing open');
  assert.equal(browserStateLine({ ...base, open: true }), 'My Agent is reading the page');
  assert.equal(browserStateLine({ ...base, open: true, connecting: true }), 'Connecting…');
  assert.equal(browserStateLine({ ...base, open: true, reconnecting: true }), 'Reconnecting…');
  assert.equal(browserStateLine({ ...base, open: true, paused: true }), 'The view is paused while My Agent signs in.');
  assert.equal(browserStateLine({ ...base, open: true, live: true, control: true }), 'You have control');
  assert.equal(browserStateLine({ ...base, open: true, returning: true }), 'Returning control to My Agent…');
  assert.equal(browserStateLine({ ...base, open: true, unavailable: true }), 'The browser view could not connect.');
  // Priority: returning, unavailable, control, paused, reconnecting, connecting, open, nothing.
  assert.equal(
    browserStateLine({ ...base, open: true, control: true, returning: true, unavailable: true }),
    'Returning control to My Agent…',
  );
  assert.equal(browserStateLine({ ...base, open: true, control: true, unavailable: true }), 'The browser view could not connect.');
});

test('reconnect waits 1 s, 2 s, 4 s and stops after 3 failed tries', () => {
  assert.equal(BROWSER_MAX_ATTEMPTS, 3);
  assert.equal(browserReconnectDelay(0), 1000);
  assert.equal(browserReconnectDelay(1), 2000);
  assert.equal(browserReconnectDelay(2), 4000);
  assert.equal(browserReconnectDelay(4), 10000);
  assert.equal(browserReconnectDelay(99), 10000);
  assert.equal(browserReconnectDelay(-2), 1000);
  assert.equal(browserUnavailable(0), false);
  assert.equal(browserUnavailable(2), false);
  assert.equal(browserUnavailable(3), true);
});

test('clear words for a failed browser call', () => {
  assert.equal(
    browserFailureMessage({ status: 404 }),
    'This server has no browser. Update My Agent on your PC to use it.',
  );
  assert.match(browserFailureMessage({ status: 423 }), /ended/);
  assert.match(browserFailureMessage({ status: 401 }), /Wrong access key/);
  assert.match(browserFailureMessage({ status: 403 }), /does not allow/);
  assert.match(browserFailureMessage({ notReachable: true }), /not reachable/);
  assert.equal(browserFailureMessage({ status: 500, serverText: 'Server is busy.' }), 'Server is busy.');
  assert.match(browserFailureMessage({ status: 409 }), /not ready/);
  assert.match(browserFailureMessage({}), /not available/);
});

// ---------------------------------------------------------------------------
// Presence and handoff
// ---------------------------------------------------------------------------

test('the bar button presence: green while using, amber when it needs the owner', () => {
  const running = { browserId: 'b', title: 'Page', status: 'running', lastActivityAt: '2026-12-31T00:00:00Z' };
  const queued = { ...running, status: 'queued' };
  const done = { ...running, status: 'succeeded' };
  assert.equal(browserPresence({ currentBrowser: null, turns: [] }), 'none');
  assert.equal(browserPresence({ currentBrowser: done, turns: [] }), 'none');
  assert.equal(browserPresence({ currentBrowser: running, turns: [] }), 'using');
  assert.equal(browserPresence({ currentBrowser: queued, turns: [] }), 'using');
  const handoffTurn = {
    id: 'turn-1',
    status: 'waiting' as const,
    source: 'user' as const,
    createdAt: '2026-12-31T00:00:00Z',
    handoffMessageId: 'msg-1',
  };
  assert.equal(browserPresence({ currentBrowser: running, turns: [handoffTurn] }), 'needs');
  assert.equal(
    browserPresence({
      currentBrowser: null,
      turns: [],
      tasks: [
        {
          id: 't1',
          title: 'Order',
          doneWhen: 'placed',
          now: '',
          result: '',
          status: 'needs_you',
          question: null,
          waitingFor: [],
          nextCheck: null,
          createdAt: '',
          updatedAt: '',
          closedAt: null,
          browserHandoff: true,
        },
      ],
    }),
    'needs',
  );
});

test('open handoff is the last turn with a handoff message; the chat card matches it', () => {
  const turns = [
    { id: 'a', status: 'succeeded' as const, source: 'user' as const, createdAt: '', handoffMessageId: null },
    { id: 'b', status: 'waiting' as const, source: 'user' as const, createdAt: '', handoffMessageId: 'msg-b' },
    { id: 'c', status: 'waiting' as const, source: 'user' as const, createdAt: '', handoffMessageId: 'msg-c' },
  ];
  assert.deepEqual(openBrowserHandoff(turns), { turnId: 'c', messageId: 'msg-c' });
  assert.equal(openBrowserHandoff([]), null);
  assert.equal(openBrowserHandoff([turns[0]!]), null);
  assert.equal(isBrowserHandoffMessage(turns, 'msg-b'), true);
  assert.equal(isBrowserHandoffMessage(turns, 'msg-c'), true);
  assert.equal(isBrowserHandoffMessage(turns, 'msg-other'), false);
  assert.equal(isBrowserHandoffMessage([turns[0]!], 'msg-b'), false);
});

// ---------------------------------------------------------------------------
// Leftovers (A) and bar numbers (B1)
// ---------------------------------------------------------------------------

test('leftovers: bar button slot, chips fade, reaction badge, todo scroll retries, chat placeholder', () => {
  assert.equal(BAR_RIGHT_SLOT_EMPTY, false);
  assert.equal(BAR_ROUND_RESERVE, BAR_HEIGHT);
  assert.equal(BAR_HEIGHT, 64);
  // Pill leaves room for the round button at the right: 12 + 64 + 8.
  assert.deepEqual(barPillMargins(), { left: 12, right: 12 + 64 + 8 });
  assert.deepEqual(barPillMargins(false), { left: 12, right: 12 });

  assert.equal(CHIPS_FADE_HEIGHT, 24);
  assert.equal(CHIPS_FADE_STEPS, 4);
  assert.deepEqual(bottomFadeOpacities(CHIPS_FADE_STEPS), [0.25, 0.5, 0.75, 1]);

  // The reaction badge sits half outside the bubble with the page colour ring.
  assert.equal(REACTION_BADGE_SIZE, 26);
  assert.equal(REACTION_BADGE_RING, 2);
  assert.equal(REACTION_BADGE_OFFSET, REACTION_BADGE_SIZE / 2);
  assert.equal(REACTION_BADGE_EMOJI, 14);

  assert.ok(TODO_SCROLL_RETRIES_MS.length >= 2);
  assert.equal(TODO_SCROLL_RETRIES_MS[0], 220);
  for (let index = 1; index < TODO_SCROLL_RETRIES_MS.length; index += 1) {
    assert.ok(TODO_SCROLL_RETRIES_MS[index]! > TODO_SCROLL_RETRIES_MS[index - 1]!);
  }
  assert.equal(TODO_SCROLL_RETRIES_MS[TODO_SCROLL_RETRIES_MS.length - 1], 1500);

  // The placeholder uses the chat name; the main chat and a new chat use My Agent.
  assert.equal(composerChatName({ composingChat: false, activeBotName: 'Trip planner' }), 'Trip planner');
  assert.equal(composerChatName({ composingChat: false, activeBotName: '  Trip planner  ' }), 'Trip planner');
  assert.equal(composerChatName({ composingChat: true, activeBotName: 'Trip planner' }), 'My Agent');
  assert.equal(composerChatName({ composingChat: false, activeBotName: null }), 'My Agent');
});
