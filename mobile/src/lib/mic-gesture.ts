// Microphone gesture rules of the message field (TASK-19A 4): press and hold
// records, release sends, slide left cancels, slide up keeps recording
// hands-free, and a short tap starts the hands-free kind. Pure, so Node tests
// can check every decision.

export const MIC_TAP_MAX_MS = 280;
/** Nothing shorter than this is ever sent from a hold; it becomes hands-free (TASK-19D 2). */
export const MIC_MIN_SEND_MS = 700;
export const MIC_TAP_MAX_MOVE_DP = 14;
export const MIC_CANCEL_DP = 64;
export const MIC_HANDSFREE_DP = 48;
export const MIC_LEVEL_BARS = 5;

export type MicMode = 'holding' | 'handsfree';

export type MicMove = 'none' | 'cancel' | 'handsfree';

/** A short tap with almost no movement starts the hands-free kind. */
export function isMicTap(elapsedMs: number, dx: number, dy: number): boolean {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs > MIC_TAP_MAX_MS) return false;
  return Math.hypot(dx, dy) <= MIC_TAP_MAX_MOVE_DP;
}

/** What a finger movement means while the button is held. */
export function micHoldMove(input: { dx: number; dy: number; mode: MicMode }): MicMove {
  if (input.mode !== 'holding') return 'none';
  if (input.dx <= -MIC_CANCEL_DP) return 'cancel';
  if (input.dy <= -MIC_HANDSFREE_DP) return 'handsfree';
  return 'none';
}

/**
 * What a release does: send a held recording, cancel it after a slide left,
 * keep it hands-free after a slide up or after a short tap.
 */
export function micHoldRelease(input: {
  dx: number;
  dy: number;
  elapsedMs: number;
  mode: MicMode;
  cancelArmed?: boolean;
}): 'send' | 'cancel' | 'handsfree' {
  if (input.mode === 'handsfree') return 'handsfree';
  if (input.cancelArmed || input.dx <= -MIC_CANCEL_DP) return 'cancel';
  if (input.dy <= -MIC_HANDSFREE_DP) return 'handsfree';
  if (isMicTap(input.elapsedMs, input.dx, input.dy)) return 'handsfree';
  // A hold shorter than 0.7 s is a tap, never a send: it goes hands-free.
  if (!(Number.isFinite(input.elapsedMs) && input.elapsedMs >= MIC_MIN_SEND_MS)) return 'handsfree';
  return 'send';
}

/**
 * The time of a touch event itself. The press time and the release time come
 * from the same clock (the touch events), so a blocked JS thread cannot turn
 * a short tap into a long hold (TASK-19D 2).
 */
export function micEventAt(timestamp: unknown, fallback: number): number {
  return typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0 ? timestamp : fallback;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/**
 * Bar heights from the recorder meter (dBFS, about -60 to 0). Without a meter
 * value a soft wave keyed by the tick keeps the bars alive.
 */
export function micLevelBars(
  metering: number | null | undefined,
  tick = 0,
  count = MIC_LEVEL_BARS,
): number[] {
  const bars = Math.max(1, Math.floor(count));
  const hasMeter = typeof metering === 'number' && Number.isFinite(metering);
  const level = hasMeter
    ? clamp01((metering + 60) / 60)
    : 0.35 + 0.2 * Math.sin(tick * 0.9);
  const result: number[] = [];
  for (let index = 0; index < bars; index += 1) {
    const middle = 1 - Math.abs(index - (bars - 1) / 2) / Math.max(1, (bars - 1) / 2);
    const wave = 0.7 + 0.3 * Math.abs(Math.sin(tick * 1.3 + index * 0.9));
    const height = 0.18 + (0.55 * middle + 0.45 * (hasMeter ? level : 1)) * level * wave;
    result.push(Math.round(clamp01(height) * 100) / 100);
  }
  return result;
}
