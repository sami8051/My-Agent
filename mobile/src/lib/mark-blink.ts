// The living mark's rest plan (TASK-19A 2): a 120 ms blink at uneven gaps of
// 4 to 9 s, sometimes twice, and now and then a short glance to a side.
// Pure, so Node tests can check the decisions with a fake random source.

export const BLINK_MS = 120;
export const BLINK_MIN_GAP_MS = 4000;
export const BLINK_MAX_GAP_MS = 9000;
/** Pause between the two blinks of a double blink. */
export const DOUBLE_BLINK_GAP_MS = 170;
/** Time of one short glance to a side and back. */
export const GLANCE_MS = 260;
export const GLANCE_TRAVEL_DP = 4;
/** Time and travel of the single downward glance when the owner types. */
export const DOWN_GLANCE_MS = 180;
export const DOWN_GLANCE_DP = 2.5;
/** One amber pulse when the mark starts to need the owner. */
export const ORB_PULSE_MS = 420;
/** Under this size the mark has no eyes. */
export const EYES_MIN_SIZE_DP = 28;

export type RestEvent = 'blink' | 'double' | 'glance';

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

/** Uneven gap to the next rest event: 4000 to 9000 ms. */
export function nextRestDelay(random: () => number): number {
  const unit = clampUnit(random());
  return Math.round(BLINK_MIN_GAP_MS + unit * (BLINK_MAX_GAP_MS - BLINK_MIN_GAP_MS));
}

/** Which rest event comes next: glance a few times, double blink less often, else one blink. */
export function restEventFor(random: () => number): RestEvent {
  const unit = clampUnit(random());
  if (unit < 0.18) return 'glance';
  if (unit < 0.45) return 'double';
  return 'blink';
}

/** Offsets inside a rest event, in ms from its start. A glance has no blink. */
export function restEventOffsets(event: RestEvent): number[] {
  if (event === 'blink') return [0];
  if (event === 'double') return [0, BLINK_MS + DOUBLE_BLINK_GAP_MS];
  return [];
}

/** Draws the next rest delay and event from a random source. */
export function nextRestStep(random: () => number): { delayMs: number; event: RestEvent; offsets: number[] } {
  const delayMs = nextRestDelay(random);
  const event = restEventFor(random);
  return { delayMs, event, offsets: restEventOffsets(event) };
}

export function showsEyes(size: number): boolean {
  return Number.isFinite(size) && size >= EYES_MIN_SIZE_DP;
}
