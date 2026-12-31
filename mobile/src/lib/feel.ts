// Feel rules (TASK-19A 5): press scale, light vibrations, sheet drag, badge
// pop, message entrance and the tick hold. Pure, so Node tests can check them.

/** Buttons and cards give way to 0.98 in 90 ms while pressed. */
export const PRESS_SCALE = 0.98;
export const PRESS_MS = 90;

/** A new message rises 8 dp and fades in over 180 ms. */
export const RISE_MS = 180;
export const RISE_DP = 8;

/** A ticked item draws its tick, waits 600 ms, then moves to Done today. */
export const TICK_HOLD_MS = 600;
/** Undo stays for 6 seconds. */
export const UNDO_MS = 6000;

/** A sheet closes when dragged down this far or flicked down this fast. */
export const SHEET_CLOSE_DP = 84;
export const SHEET_CLOSE_VELOCITY = 0.6;

export type FeelKind =
  | 'send'
  | 'cancel'
  | 'reaction'
  | 'tick'
  | 'start'
  | 'decline'
  | 'longPress'
  | 'select'
  | 'none';

export type HapticStyle = 'light' | 'selection' | 'none';

/** Light vibration only for the moments the owner expects a touch back. */
export function hapticFor(kind: FeelKind): HapticStyle {
  switch (kind) {
    case 'send':
    case 'cancel':
    case 'tick':
    case 'start':
    case 'decline':
    case 'longPress':
      return 'light';
    case 'reaction':
    case 'select':
      return 'selection';
    case 'none':
    default:
      return 'none';
  }
}

export function pressScaleValue(reduceMotion: boolean): number {
  return reduceMotion ? 1 : PRESS_SCALE;
}

export function pressDuration(reduceMotion: boolean): number {
  return reduceMotion ? 0 : PRESS_MS;
}

/** Close on a long drag down or a quick flick down; otherwise spring back. */
export function sheetCloseDecision(input: { dy: number; vy: number; canClose?: boolean }): 'close' | 'back' {
  if (input.canClose === false) return 'back';
  if (!Number.isFinite(input.dy) || !Number.isFinite(input.vy)) return 'back';
  if (input.dy >= SHEET_CLOSE_DP) return 'close';
  if (input.vy >= SHEET_CLOSE_VELOCITY && input.dy > 12) return 'close';
  return 'back';
}

/** The badge pops once when the number grows, never when it shrinks or at first load. */
export function badgeShouldPop(previous: number | null, next: number): boolean {
  if (previous === null) return false;
  if (!Number.isFinite(previous) || !Number.isFinite(next)) return false;
  return next > previous && next > 0;
}

/** A new message rises and fades only when it is new in the chat already open. */
export function messageEntrance(input: {
  isNew: boolean;
  opening: boolean;
  reduceMotion: boolean;
}): { animate: boolean; rise: boolean } {
  if (!input.isNew || input.opening || input.reduceMotion) return { animate: false, rise: false };
  return { animate: true, rise: true };
}

/** Text of the "New messages" button with its count. */
export function newMessagesLabel(count: number): string {
  const whole = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  return whole === 1 ? '1 new message' : `${whole} new messages`;
}
