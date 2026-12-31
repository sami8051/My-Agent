// Layout numbers of the chat header (TASK-19A 1): the round picture in the
// middle, one small line under it, and a soft fade so messages pass away under
// the header with no hard edge. Pure, so Node tests can check them.

/** Round picture of the chat in the middle of the header. */
export const CHAT_HEADER_PICTURE = 44;
/** Height of the header row below the status bar. */
export const CHAT_HEADER_HEIGHT = 70;
/** Height of the fade under the header row where messages fade out. */
export const CHAT_HEADER_FADE_HEIGHT = 18;
/** Strips of the fade under the header row. */
export const CHAT_HEADER_FADE_STEPS = 6;
/** Top padding of the message list so the first message starts under the fade. */
export const CHAT_HEADER_CONTENT_PADDING = CHAT_HEADER_HEIGHT + 8;

/** Opacities of the fade strips under the solid header: solid at the top, clear at the bottom. */
export function chatHeaderFadeOpacities(steps: number = CHAT_HEADER_FADE_STEPS): number[] {
  const count = Math.max(1, Math.floor(steps));
  return Array.from({ length: count }, (_, index) => {
    const ratio = 1 - (index + 1) / count;
    return Math.round(ratio * 100) / 100;
  });
}

/** Total height of the header including its fade. */
export function chatHeaderTotalHeight(): number {
  return CHAT_HEADER_HEIGHT + CHAT_HEADER_FADE_HEIGHT;
}

/**
 * Where the smooth fade starts inside the fade area (0 to 1): the header row
 * stays solid, then one continuous SVG gradient goes to clear (TASK-19C 4).
 */
export function chatHeaderFadeStartOffset(): number {
  const total = chatHeaderTotalHeight();
  if (total <= 0) return 0;
  return Math.round((CHAT_HEADER_HEIGHT / total) * 1000) / 1000;
}
