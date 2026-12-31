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
/** Whole letters: a base letter with its marks and half/zero-width joins stays together (TASK-19B 6). */
export function splitGraphemes(text: string): string[] {
  const Segmenter = (Intl as unknown as { Segmenter?: new (locale: string, options: { granularity: string }) => { segment: (input: string) => Iterable<{ segment: string }> } }).Segmenter;
  if (typeof Segmenter === 'function') {
    try {
      return Array.from(new Segmenter('fa', { granularity: 'grapheme' }).segment(text), (part) => part.segment);
    } catch {
      // Fall through to the simple reader.
    }
  }
  const out: string[] = [];
  for (const char of Array.from(text)) {
    if (out.length && /[\p{M}\u200c\u200d]/u.test(char)) out[out.length - 1] += char;
    else out.push(char);
  }
  return out;
}

export function ownerName(name: string | null | undefined, maxChars = 0): string {
  const clean = (name ?? '').trim();
  if (!clean) return '';
  const chars = splitGraphemes(clean);
  let shown = clean;
  if (maxChars > 0 && chars.length > maxChars) {
    const keep = Math.max(1, maxChars - 1);
    shown = `${chars.slice(0, keep).join('').replace(/[\u200c\u200d]+$/u, '').trimEnd()}…`;
  }
  return `${FSI}${shown}${PDI}`;
}

/**
 * A name shortened to what fits a width (dp) at a letter size (dp, with the
 * phone's own letter scale). Android's own "…" drops the FIRST letters of a
 * Persian name, so the name must be short enough before Android sees it.
 */
export function fitName(name: string | null | undefined, width: number, letterSize: number): string {
  return shortenNameEnd(name, Math.max(4, Math.floor(width / (letterSize * 0.55))));
}

/** A name for display in its own slot: trimmed and shortened at its own end. */
export function shortenNameEnd(name: string | null | undefined, maxChars: number): string {
  const clean = (name ?? '').trim();
  if (!clean || maxChars <= 0) return clean;
  const chars = splitGraphemes(clean);
  if (chars.length <= maxChars) return clean;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').replace(/[\u200c\u200d]+$/u, '').trimEnd()}…`;
}
