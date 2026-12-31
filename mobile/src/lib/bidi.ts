// Names from the owner (Persian, Arabic, or any other right-to-left words)
// standing in an English sentence are torn apart by the bidi algorithm without
// isolates. One helper wraps a name in U+2068 FIRST STRONG ISOLATE and U+2069
// POP DIRECTIONAL ISOLATE, and shortens a long name at its own end first so
// the ellipsis sits at the end of the name in its own direction.

export const FSI = '\u2068';
export const PDI = '\u2069';

/** Wraps one piece of text in bidi isolates. Empty text stays empty. */
export function isolateBidi(text: string): string {
  const clean = text.trim();
  if (!clean) return '';
  return `${FSI}${clean}${PDI}`;
}

/**
 * A name from the owner for an English sentence. With maxChars > 0 a longer
 * name is cut at its end (in its own reading direction) and gets "…".
 */
export function ownerName(name: string | null | undefined, maxChars = 0): string {
  const clean = (name ?? '').trim();
  if (!clean) return '';
  const chars = Array.from(clean);
  let shown = clean;
  if (maxChars > 0 && chars.length > maxChars) {
    const keep = Math.max(1, maxChars - 1);
    shown = `${chars.slice(0, keep).join('').trimEnd()}…`;
  }
  return `${FSI}${shown}${PDI}`;
}

/** A name for display in its own slot: trimmed and shortened at its own end. */
export function shortenNameEnd(name: string | null | undefined, maxChars: number): string {
  const clean = (name ?? '').trim();
  if (!clean || maxChars <= 0) return clean;
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`;
}
