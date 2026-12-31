// Swipe-to-reply logic, kept pure for tests.
// Dragging a message to the right past SWIPE_REPLY_DP starts a reply.

export const SWIPE_REPLY_DP = 56;
export const SWIPE_MAX_DP = 96;

export interface SwipeGestureInput {
  /** Horizontal movement in dp (positive is to the right). */
  dx: number;
  /** Vertical movement in dp. */
  dy: number;
  /** True while the message cannot be answered. */
  disabled?: boolean;
  /** True when the drag started inside content that scrolls sideways (tables, code, card rows). */
  sideways?: boolean;
}

/** Only mostly horizontal drags to the right belong to swipe-to-reply. */
export function isSwipeToReply(input: SwipeGestureInput): boolean {
  if (input.disabled || input.sideways) return false;
  if (input.dx <= 8) return false;
  return input.dx > Math.abs(input.dy) * 1.5;
}

/** How far the bubble follows the finger, capped and never negative. */
export function swipeTranslate(dx: number): number {
  if (!Number.isFinite(dx) || dx <= 0) return 0;
  return Math.min(dx, SWIPE_MAX_DP);
}

/** 0..1 fill of the arrow beside the bubble. */
export function swipeFill(dx: number): number {
  if (!Number.isFinite(dx) || dx <= 0) return 0;
  return Math.min(1, dx / SWIPE_REPLY_DP);
}

/** True when letting go starts the reply. */
export function swipeStartsReply(dx: number, disabled = false): boolean {
  if (disabled) return false;
  return dx >= SWIPE_REPLY_DP;
}
