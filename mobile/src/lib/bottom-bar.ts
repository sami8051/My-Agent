// Pure numbers of the floating bottom bar (TASK-18A 1): the pill floats 12 dp
// from the sides and above the system bar, leaves room for one round button at
// the right, and every page keeps free room at its end so nothing is hidden
// behind it.

/** Distance from the screen sides and above the system bar. */
export const BAR_EDGE = 12;
/** Height of the pill with 24 dp icons, the small name and a 48 dp touch target. */
export const BAR_HEIGHT = 64;
/** Free room kept at the right of the pill for the round button (the agent's browser). */
export const BAR_ROUND_RESERVE = BAR_HEIGHT;
/** Gap between the pill and the round button beside it. */
export const BAR_ROUND_GAP = 8;
/** Extra room under the last row of a page. */
export const PAGE_END_GAP = 16;

/** Bottom position of the pill above the system bar. */
export function barBottomOffset(insetsBottom: number): number {
  return BAR_EDGE + Math.max(0, insetsBottom);
}

/** Padding at the end of a scrollable page so its last row clears the pill. */
export function bottomBarClearance(insetsBottom: number): number {
  return barBottomOffset(insetsBottom) + BAR_HEIGHT + PAGE_END_GAP;
}

/** Width taken at the right of the pill for the separate round button. */
export function barRightReserve(): number {
  return BAR_ROUND_RESERVE + BAR_ROUND_GAP;
}

/** Slide time of the chosen lozenge; none with reduced motion. */
export function barSlideMs(reduceMotion: boolean): number {
  return reduceMotion ? 0 : 150;
}

/**
 * One property for the right side of the pill (TASK-18B 9): true while there
 * is no separate round button yet, so the pill takes the full width between
 * the 12 dp edges with equal entries. With a right button it leaves its place.
 */
export const BAR_RIGHT_SLOT_EMPTY = false;

/** Left and right edge margins of the pill. */
export function barPillMargins(hasRightButton: boolean = !BAR_RIGHT_SLOT_EMPTY): { left: number; right: number } {
  return { left: BAR_EDGE, right: BAR_EDGE + (hasRightButton ? barRightReserve() : 0) };
}

/** Bottom padding of a field that sits directly above the pill (the Tasks add field). */
export function fieldAboveBarBottom(insetsBottom: number): number {
  return barBottomOffset(insetsBottom) + BAR_HEIGHT + 8;
}

/** Height of the message field or the add field. */
export const FIELD_HEIGHT = 52;
/** Height of the clear-to-solid fade above the lower area. */
export const BOTTOM_FADE_HEIGHT = 56;
/** Strips of the fade, from clear at the top to the page colour at the bottom. */
export const BOTTOM_FADE_STEPS = 10;

/** Small gap above the chat's message field where its fade goes to clear (TASK-19T). */
export const CHAT_FADE_GAP = 8;

/**
 * Height of the fade behind the main chat's measured message field (TASK-19T).
 * The field area is solid and only the small gap above it goes to clear, so
 * the last lines of the list never stand under the fade with the keyboard
 * open or closed. Without a measurement the normal bar fade is used.
 */
export function chatBottomFadeHeight(bottomHeight: number): number {
  return Math.max(0, bottomHeight) + CHAT_FADE_GAP;
}

/** Height from the screen edge where the page colour is fully solid: the middle of the field. */
export function bottomFadeSolidHeight(insetsBottom: number): number {
  return fieldAboveBarBottom(insetsBottom) + Math.round(FIELD_HEIGHT / 2);
}

/** Total height of the fade behind the lower area of every page with the bar. */
export function bottomFadeTotalHeight(insetsBottom: number): number {
  return bottomFadeSolidHeight(insetsBottom) + BOTTOM_FADE_HEIGHT;
}

/** Opacities of the fade strips, from clear at the top to solid at the bottom. */
export function bottomFadeOpacities(steps: number = BOTTOM_FADE_STEPS): number[] {
  const count = Math.max(1, Math.floor(steps));
  return Array.from({ length: count }, (_, index) => (index + 1) / count);
}

/** Height of the small fade above the Date, Time, Repeat and Keep reminding row (TASK-18C A1). */
export const CHIPS_FADE_HEIGHT = 24;
/** Strips of the chips fade above the chips row. */
export const CHIPS_FADE_STEPS = 4;
