// Colour shades of our living mark's ring (TASK-19C 5). The ring keeps its own
// colour (pale #ECEDE5 in the dark theme, #29362B in the light theme); the
// slight 3D look only makes that same colour a little lighter or darker.
// Only the orb carries green. Pure, so Node tests can check every stop.

/** The ring colour in the dark theme (ink) and in the light theme (primary). */
export const RING_COLOR_DARK = '#ECEDE5';
export const RING_COLOR_LIGHT = '#29362B';

export interface RingShades {
  /** Top-left stop of the gradient: the ring colour a little lighter. */
  light: string;
  /** Middle stop: the ring colour itself. */
  mid: string;
  /** Bottom-right stop: the ring colour a little darker. */
  dark: string;
  /** Thin highlight stroke: the ring colour lighter still. */
  highlight: string;
}

function parseHex(color: string): [number, number, number] | null {
  const raw = color.trim().replace(/^#/, '');
  if (raw.length === 3 && /^[0-9a-fA-F]{3}$/.test(raw)) {
    const r = parseInt(raw[0]! + raw[0]!, 16);
    const g = parseInt(raw[1]! + raw[1]!, 16);
    const b = parseInt(raw[2]! + raw[2]!, 16);
    return [r, g, b];
  }
  if (raw.length === 6 && /^[0-9a-fA-F]{6}$/.test(raw)) {
    return [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16)];
  }
  return null;
}

function toHex(r: number, g: number, b: number): string {
  const part = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`.toUpperCase();
}

function clampAmount(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.max(0, Math.min(1, amount));
}

/** The same colour lighter, mixed toward white by amount (0 to 1). */
export function lightenHex(color: string, amount: number): string {
  const rgb = parseHex(color);
  if (!rgb) return color;
  const mix = clampAmount(amount);
  return toHex(
    rgb[0] + (255 - rgb[0]) * mix,
    rgb[1] + (255 - rgb[1]) * mix,
    rgb[2] + (255 - rgb[2]) * mix,
  );
}

/** The same colour darker, mixed toward black by amount (0 to 1). */
export function darkenHex(color: string, amount: number): string {
  const rgb = parseHex(color);
  if (!rgb) return color;
  const mix = clampAmount(amount);
  return toHex(rgb[0] * (1 - mix), rgb[1] * (1 - mix), rgb[2] * (1 - mix));
}

/** Gradient stops of the ring: only shades of the ring's own colour. */
export function ringShades(base: string): RingShades {
  const rgb = parseHex(base);
  const mid = rgb ? toHex(rgb[0], rgb[1], rgb[2]) : base;
  return {
    light: lightenHex(mid, 0.14),
    mid,
    dark: darkenHex(mid, 0.14),
    highlight: lightenHex(mid, 0.36),
  };
}

/** True when a colour is clearly green (its green channel wins by a wide margin). */
export function isGreenish(color: string): boolean {
  const rgb = parseHex(color);
  if (!rgb) return false;
  const [r, g, b] = rgb;
  return g - r >= 12 && g - b >= 12;
}
