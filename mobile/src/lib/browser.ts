// Pure rules of the agent's browser (TASK-18C B): the round button of the bar,
// the open handoff and the chat card, the live picture state line, touch to
// page coordinates with zoom and rotation, the frame stream parser,
// reconnecting, address parts and the clear words for failures.
// No React Native imports, so Node tests can check them.

import type { CurrentBrowser, Task, Turn } from '../api/types.ts';

// ---------------------------------------------------------------------------
// Bar button and chat handoff
// ---------------------------------------------------------------------------

export type BrowserPresence = 'none' | 'using' | 'needs';

/** The dot on the round bar button: green while My Agent uses the browser, amber when it needs the owner. */
export function browserPresence(input: {
  currentBrowser: CurrentBrowser | null;
  turns: readonly Turn[];
  tasks?: readonly Task[];
}): BrowserPresence {
  if (input.turns.some((turn) => Boolean(turn.handoffMessageId))) return 'needs';
  if ((input.tasks ?? []).some((task) => task.browserHandoff && task.status === 'needs_you')) return 'needs';
  const current = input.currentBrowser;
  if (current && (current.status === 'running' || current.status === 'queued')) return 'using';
  return 'none';
}

export interface BrowserHandoff {
  turnId: string;
  messageId: string;
}

/** The latest open browser handoff: a turn that waits for the owner in the browser. */
export function openBrowserHandoff(turns: readonly Turn[]): BrowserHandoff | null {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (turn && turn.handoffMessageId) return { turnId: turn.id, messageId: turn.handoffMessageId };
  }
  return null;
}

/** True when this assistant message carries an open browser handoff (the card in the chat). */
export function isBrowserHandoffMessage(turns: readonly Turn[], messageId: string): boolean {
  return turns.some((turn) => Boolean(turn.handoffMessageId) && turn.handoffMessageId === messageId);
}

// ---------------------------------------------------------------------------
// Address
// ---------------------------------------------------------------------------

export interface BrowserAddressParts {
  /** Host in bold (for example example.com). */
  host: string;
  /** Path, query and fragment after the host. */
  rest: string;
  secure: boolean;
}

/** Splits a page address into the bold host and the rest. Accepts a bare host too. */
export function browserAddress(value: string | null | undefined): BrowserAddressParts | null {
  const raw = (value ?? '').trim();
  if (!raw) return null;
  let candidate = raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    if (/\s/.test(candidate)) return null;
    candidate = `https://${candidate}`;
  }
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.host) return null;
    const path = url.pathname === '/' ? '' : url.pathname;
    return {
      host: url.host,
      rest: `${path}${url.search}${url.hash}`,
      secure: url.protocol === 'https:',
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Touch to page coordinates with zoom and rotation
// ---------------------------------------------------------------------------

export type BrowserRotation = 0 | 90 | 180 | 270;

export interface BrowserPoint {
  x: number;
  y: number;
}

export interface BrowserPictureRect {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Displayed pixels per natural pixel before rotation. */
  scale: number;
}

export interface BrowserPictureBox {
  imageWidth: number;
  imageHeight: number;
  viewWidth: number;
  viewHeight: number;
  zoom?: number;
  rotation?: BrowserRotation;
  panX?: number;
  panY?: number;
}

/** Where the page picture sits in the view: contain fit, then zoom, then pan. */
export function browserPictureRect(box: BrowserPictureBox): BrowserPictureRect | null {
  const { imageWidth, imageHeight, viewWidth, viewHeight } = box;
  if (
    !Number.isFinite(imageWidth) ||
    !Number.isFinite(imageHeight) ||
    !Number.isFinite(viewWidth) ||
    !Number.isFinite(viewHeight) ||
    imageWidth <= 0 ||
    imageHeight <= 0 ||
    viewWidth <= 0 ||
    viewHeight <= 0
  ) {
    return null;
  }
  const rotation = box.rotation ?? 0;
  const zoom = clampBrowserZoom(box.zoom ?? 1);
  const rotatedWidth = rotation === 90 || rotation === 270 ? imageHeight : imageWidth;
  const rotatedHeight = rotation === 90 || rotation === 270 ? imageWidth : imageHeight;
  const base = Math.min(viewWidth / rotatedWidth, viewHeight / rotatedHeight);
  const scale = base * zoom;
  const width = rotatedWidth * scale;
  const height = rotatedHeight * scale;
  return {
    left: (viewWidth - width) / 2 + (box.panX ?? 0),
    top: (viewHeight - height) / 2 + (box.panY ?? 0),
    width,
    height,
    scale,
  };
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function clampUnit(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Maps a displayed rotation back to page fractions (0..1 on the unrotated page). */
function unrotate(u: number, v: number, rotation: BrowserRotation): BrowserPoint {
  switch (rotation) {
    case 90:
      return { x: v, y: 1 - u };
    case 180:
      return { x: 1 - u, y: 1 - v };
    case 270:
      return { x: 1 - v, y: u };
    case 0:
    default:
      return { x: u, y: v };
  }
}

export interface BrowserTouchBox extends BrowserPictureBox {
  touchX: number;
  touchY: number;
  /** Clamp a touch outside the picture to its edge (mouse up, wheel). */
  clamp?: boolean;
}

/** Touch or pointer position in the view to page fractions (0..1), or null when outside the picture. */
export function touchToPagePoint(box: BrowserTouchBox): BrowserPoint | null {
  const rect = browserPictureRect(box);
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  const u = (box.touchX - rect.left) / rect.width;
  const v = (box.touchY - rect.top) / rect.height;
  const inside = u >= 0 && u <= 1 && v >= 0 && v <= 1;
  if (!inside && !box.clamp) return null;
  const mapped = unrotate(clampUnit(u), clampUnit(v), box.rotation ?? 0);
  return { x: round6(clampUnit(mapped.x)), y: round6(clampUnit(mapped.y)) };
}

export const BROWSER_MIN_ZOOM = 1;
export const BROWSER_MAX_ZOOM = 4;

/** Zoom of the picture view only (two fingers), between 1 and 4. */
export function clampBrowserZoom(zoom: number, min: number = BROWSER_MIN_ZOOM, max: number = BROWSER_MAX_ZOOM): number {
  if (!Number.isFinite(zoom)) return min;
  return Math.min(max, Math.max(min, zoom));
}

/** New zoom for a pinching gesture from its start distance and the current distance. */
export function browserPinchZoom(input: {
  startZoom: number;
  startDistance: number;
  currentDistance: number;
  min?: number;
  max?: number;
}): number {
  if (!Number.isFinite(input.startDistance) || input.startDistance <= 0) return clampBrowserZoom(input.startZoom);
  return clampBrowserZoom(input.startZoom * (input.currentDistance / input.startDistance), input.min, input.max);
}

/** Distance between two touches in view pixels. */
export function touchDistance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

export interface BrowserDragScroll {
  deltaX: number;
  deltaY: number;
}

/**
 * One finger drag becomes a wheel scroll of the page. The drag in the view is
 * divided by the shown scale and turned back by the page rotation.
 */
export function browserDragScroll(input: {
  deltaViewX: number;
  deltaViewY: number;
  scale: number;
  rotation?: BrowserRotation;
}): BrowserDragScroll {
  const scale = Number.isFinite(input.scale) && input.scale > 0 ? input.scale : 1;
  const viewX = input.deltaViewX / scale;
  const viewY = input.deltaViewY / scale;
  let x = viewX;
  let y = viewY;
  switch (input.rotation ?? 0) {
    case 90:
      x = viewY;
      y = -viewX;
      break;
    case 180:
      x = -viewX;
      y = -viewY;
      break;
    case 270:
      x = -viewY;
      y = viewX;
      break;
    case 0:
    default:
      break;
  }
  return { deltaX: Math.round(x), deltaY: Math.round(y) };
}

// ---------------------------------------------------------------------------
// Inputs for POST /api/browser-handoff
// ---------------------------------------------------------------------------

export type BrowserMouseButton = 'left' | 'middle' | 'right';

export type BrowserHandoffInput =
  | { type: 'mouse'; event: 'move' | 'down' | 'up'; x: number; y: number; button?: BrowserMouseButton }
  | { type: 'wheel'; deltaX: number; deltaY: number }
  | { type: 'text'; text: string }
  | { type: 'copy' }
  | { type: 'key'; key: string };

/** Longest text piece in one input, as in the web app. */
export const BROWSER_TEXT_PIECE = 2000;
/** Longest batch of inputs in one POST, as in the web app. */
export const BROWSER_INPUT_BATCH = 12;

export function browserTapInputs(point: BrowserPoint): BrowserHandoffInput[] {
  return [
    { type: 'mouse', event: 'move', x: point.x, y: point.y },
    { type: 'mouse', event: 'down', x: point.x, y: point.y, button: 'left' },
    { type: 'mouse', event: 'up', x: point.x, y: point.y, button: 'left' },
  ];
}

export function browserMoveInput(point: BrowserPoint): BrowserHandoffInput {
  return { type: 'mouse', event: 'move', x: point.x, y: point.y };
}

export function browserScrollInput(delta: BrowserDragScroll): BrowserHandoffInput | null {
  if (!delta.deltaX && !delta.deltaY) return null;
  return { type: 'wheel', deltaX: delta.deltaX, deltaY: delta.deltaY };
}

/** Named keys and shortcuts accepted by the server: letters, digits and plus signs only. */
export function browserKeyInput(key: string): BrowserHandoffInput | null {
  return /^[A-Za-z0-9+]+$/.test(key) ? { type: 'key', key } : null;
}

/** Splits typed text into pieces of at most `piece` characters without breaking a character. */
export function splitBrowserText(text: string, piece: number = BROWSER_TEXT_PIECE): string[] {
  const size = Math.max(1, Math.floor(piece));
  const chars = Array.from(text);
  const pieces: string[] = [];
  for (let index = 0; index < chars.length; index += size) {
    pieces.push(chars.slice(index, index + size).join(''));
  }
  return pieces;
}

export function browserTextInputs(text: string, piece: number = BROWSER_TEXT_PIECE): BrowserHandoffInput[] {
  return splitBrowserText(text, piece).map((part) => ({ type: 'text', text: part }));
}

// ---------------------------------------------------------------------------
// Frame stream
// ---------------------------------------------------------------------------

/** Largest frame the server may send (4 MB), as in the web app. */
export const BROWSER_FRAME_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Reads the length-prefixed frames of GET /api/browser-handoff/stream:
 * four bytes big-endian size, then the picture bytes. A zero length is a
 * keep-alive nudge and is skipped. Bytes may split across chunks.
 */
export class BrowserFrameParser {
  private header: number[] = [];
  private frame: Uint8Array | null = null;
  private offset = 0;

  push(chunk: Uint8Array): Uint8Array[] {
    const frames: Uint8Array[] = [];
    let index = 0;
    while (index < chunk.length) {
      if (!this.frame) {
        const need = 4 - this.header.length;
        const take = Math.min(need, chunk.length - index);
        for (let step = 0; step < take; step += 1) this.header.push(chunk[index + step]!);
        index += take;
        if (this.header.length === 4) {
          const [b0, b1, b2, b3] = this.header as [number, number, number, number];
          this.header = [];
          const size = b0 * 0x1000000 + b1 * 0x10000 + b2 * 0x100 + b3;
          if (!Number.isFinite(size) || size > BROWSER_FRAME_MAX_BYTES) {
            throw new Error('Invalid browser frame.');
          }
          if (size > 0) {
            this.frame = new Uint8Array(size);
            this.offset = 0;
          }
        }
      } else {
        const need = this.frame.length - this.offset;
        const take = Math.min(need, chunk.length - index);
        this.frame.set(chunk.subarray(index, index + take), this.offset);
        this.offset += take;
        index += take;
        if (this.offset === this.frame.length) {
          frames.push(this.frame);
          this.frame = null;
          this.offset = 0;
        }
      }
    }
    return frames;
  }
}

/** The picture type of a frame: PNG or JPEG. */
export function browserFrameMime(bytes: Uint8Array): 'image/png' | 'image/jpeg' {
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  return 'image/jpeg';
}

// ---------------------------------------------------------------------------
// States and reconnect
// ---------------------------------------------------------------------------

export interface BrowserViewState {
  /** A browser page exists on the server (an open handoff or a current browser). */
  open: boolean;
  /** The owner has control now. */
  control: boolean;
  /** A picture is shown. */
  live: boolean;
  connecting: boolean;
  returning: boolean;
  reconnecting: boolean;
  unavailable: boolean;
  /** The screen is paused while My Agent enters a private sign-in. */
  paused: boolean;
  /** No page picture is ready, after waiting long enough or with no browser open. */
  notShowing?: boolean;
}

/** The one state line of the page. */
export function browserStateLine(state: BrowserViewState): string {
  if (state.returning) return 'Returning control to My Agent…';
  if (state.unavailable) return 'The browser view could not connect.';
  if (state.control) return 'You have control';
  if (state.paused) return 'The view is paused while My Agent signs in.';
  if (state.reconnecting) return 'Reconnecting…';
  if (state.connecting) return 'Connecting…';
  if (state.notShowing) return BROWSER_NOT_SHOWING_LINE;
  if (state.open) return 'My Agent is reading the page';
  return 'Nothing open';
}

// ---------------------------------------------------------------------------
// Screen polling when no handoff is open
// ---------------------------------------------------------------------------

/** A calm line for a browser with a current turn but no page picture yet. */
export const BROWSER_NOT_SHOWING_LINE = 'The browser is not showing a page right now.';

/** Timeout of one screen poll tick (current browser and screen picture). */
export const BROWSER_TICK_TIMEOUT_MS = 8000;

/** Wait between calm polls while the page picture is missing. */
export const BROWSER_IDLE_POLL_MS = 2500;

/** Consecutive empty screen answers before "Connecting…" stops. */
export const BROWSER_SCREEN_MISS_LIMIT = 3;

export type BrowserScreenEvent = 'frame' | 'missing' | 'timeout' | 'error';

export interface BrowserScreenStepInput {
  /** A browser page exists on the server (a current browser is reported). */
  present: boolean;
  connecting: boolean;
  live: boolean;
  /** Consecutive 404 or timeout misses before this event. */
  screenMisses: number;
  event: BrowserScreenEvent;
}

export interface BrowserScreenStepResult {
  connecting: boolean;
  live: boolean;
  screenMisses: number;
  /** Show the calm "not showing a page" line instead of "Connecting…". */
  idle: boolean;
}

/**
 * One poll tick of the screen picture when no handoff is open. A browser that
 * is starting up may miss one or two screen answers; after the limit, or at
 * once when no browser is reported, the view leaves "Connecting…" and shows
 * the calm not-showing line. A frame clears the misses and goes live.
 */
export function browserScreenStep(input: BrowserScreenStepInput): BrowserScreenStepResult {
  if (input.event === 'frame') {
    return { connecting: false, live: true, screenMisses: 0, idle: false };
  }
  if (input.event === 'error') {
    return {
      connecting: false,
      live: false,
      screenMisses: input.screenMisses,
      idle: false,
    };
  }
  // 'missing' (404) and 'timeout' both count as a screen miss.
  const screenMisses = input.screenMisses + 1;
  const cleared = !input.present || screenMisses >= BROWSER_SCREEN_MISS_LIMIT;
  return {
    connecting: cleared ? false : input.connecting,
    live: false,
    screenMisses,
    idle: cleared,
  };
}

/** The view stops trying after this many failed connections, as in the web app. */
export const BROWSER_MAX_ATTEMPTS = 3;

/** Wait before the next connection try: 1 s, 2 s, then 4 s at most 10 s. */
export function browserReconnectDelay(attempt: number): number {
  const step = Math.max(0, Math.min(10, Math.floor(attempt)));
  return Math.min(10_000, 1000 * 2 ** step);
}

export function browserUnavailable(failures: number): boolean {
  return failures >= BROWSER_MAX_ATTEMPTS;
}

/** Clear words for a failed browser call. */
export function browserFailureMessage(input: {
  status?: number | null;
  notReachable?: boolean;
  serverText?: string | null;
}): string {
  if (input.notReachable) {
    return 'Your PC is not reachable. Check that My Agent is running, this phone is on the same network, and the address is correct.';
  }
  if (input.status === 404) return 'This server has no browser. Update My Agent on your PC to use it.';
  if (input.status === 423) return 'The browser handoff has ended. Go back to the chat.';
  if (input.status === 401) return 'Wrong access key. Check the access key in My Agent and try again.';
  if (input.status === 403) return 'This server does not allow the browser view.';
  const text = (input.serverText ?? '').trim();
  if (text) return text;
  if (input.status === 409) return 'The browser view is not ready yet. Try again.';
  return 'The browser view is not available now. Try again.';
}
