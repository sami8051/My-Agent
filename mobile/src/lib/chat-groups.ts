// Grouping of chat rows (TASK-19A 3): messages of one side that follow each
// other within 2 minutes stand 4 dp apart and share corners; everything else
// stands 16 dp apart. Pure, so Node tests can check the numbers.

export const TIGHT_GAP_DP = 4;
export const WIDE_GAP_DP = 16;
export const GROUP_WINDOW_MS = 120_000;

export type GroupRole = 'user' | 'assistant' | 'other';

export interface GroupInput {
  key: string;
  role: GroupRole;
  at: string | number | null | undefined;
}

export interface GroupPlan {
  key: string;
  /** Space above this row, in dp. */
  gapBefore: number;
  /** True when this row follows the same side within 2 minutes. */
  tightPrev: boolean;
  /** True when the same side follows this row within 2 minutes. */
  tightNext: boolean;
}

export interface BubbleRadii {
  topLeft: number;
  topRight: number;
  bottomLeft: number;
  bottomRight: number;
}

function timeOf(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const time = typeof value === 'number' ? value : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}

function tightBetween(a: GroupInput | undefined, b: GroupInput | undefined): boolean {
  if (!a || !b) return false;
  if (a.role === 'other' || b.role === 'other') return false;
  if (a.role !== b.role) return false;
  const at = timeOf(a.at);
  const bt = timeOf(b.at);
  if (at === null || bt === null) return false;
  const diff = bt - at;
  return diff >= 0 && diff <= GROUP_WINDOW_MS;
}

/** Spacing and shared corners of every row in order. */
export function planChatGroups(items: ReadonlyArray<GroupInput>): GroupPlan[] {
  return items.map((item, index) => {
    const tightPrev = tightBetween(items[index - 1], item);
    const tightNext = tightBetween(item, items[index + 1]);
    return {
      key: item.key,
      gapBefore: tightPrev ? TIGHT_GAP_DP : WIDE_GAP_DP,
      tightPrev,
      tightNext,
    };
  });
}

/**
 * Corners of an owner bubble. The joined side is small (6 dp); the top right
 * corner joins the message above and the bottom right corner joins the one
 * below. A lone bubble keeps the design's small lower right corner.
 */
export function userBubbleRadii(
  tightPrev: boolean,
  tightNext: boolean,
  bubble = 20,
  small = 6,
): BubbleRadii {
  return {
    topLeft: bubble,
    topRight: tightPrev ? small : bubble,
    bottomLeft: bubble,
    bottomRight: tightNext ? small : small,
  };
}
