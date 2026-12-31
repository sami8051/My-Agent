// Pure layout helpers for the orbit on the empty chat and Connect.

export type OrbitRing = 'mid' | 'outer';

export interface OrbitLogoSlot {
  /** Which of the two outer circles the logo sits on. */
  ring: OrbitRing;
  /** Angle in degrees, 0 = top, clockwise. */
  theta: number;
  /** Index of the app in the caller's list. */
  index: number;
}

export interface OrbitSlotInput {
  count: number;
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  midRadius: number;
  outerRadius: number;
  /** Half the size of a logo disc plus a small gap. */
  margin: number;
}

const MAX_LOGOS = 5;

// Lower-right, right-upper and the mirrored left side, spread over both rings.
const SLOTS: Array<{ ring: OrbitRing; theta: number }> = [
  { ring: 'mid', theta: 300 },
  { ring: 'outer', theta: 50 },
  { ring: 'mid', theta: 60 },
  { ring: 'outer', theta: 230 },
  { ring: 'mid', theta: 120 },
  { ring: 'outer', theta: 120 },
  { ring: 'mid', theta: 240 },
  { ring: 'outer', theta: 310 },
];

/**
 * Places up to five logos on the two outer circles so that no logo is cut off
 * by the top, the sides or the text below the drawing.
 */
export function orbitLogoSlots(input: OrbitSlotInput): OrbitLogoSlot[] {
  const wanted = Math.max(0, Math.min(MAX_LOGOS, Math.floor(input.count)));
  if (wanted === 0) return [];
  const result: OrbitLogoSlot[] = [];
  for (const slot of SLOTS) {
    if (result.length >= wanted) break;
    const radius = slot.ring === 'mid' ? input.midRadius : input.outerRadius;
    const radians = (slot.theta * Math.PI) / 180;
    const x = input.centerX + radius * Math.sin(radians);
    const y = input.centerY - radius * Math.cos(radians);
    if (x - input.margin < 0 || x + input.margin > input.width) continue;
    if (y - input.margin < 0 || y + input.margin > input.height) continue;
    result.push({ ...slot, index: result.length });
  }
  return result;
}

/** Time-of-day greeting for the empty chat. */
export function greetingForHour(hour: number): string {
  const safe = Number.isFinite(hour) ? ((Math.floor(hour) % 24) + 24) % 24 : 12;
  if (safe < 12) return 'Good morning.';
  if (safe < 18) return 'Good afternoon.';
  return 'Good evening.';
}

