// Follow-the-end rule for the chat list (TASK-19D 3).
//
// The chat list is inverted: the newest row sits first in the data and its
// offset is 0. "At the end" is therefore always offset 0 — there are no
// retries and no timers after sending or opening a chat. Only the owner
// scrolling away from offset 0 turns following off; scrolling back turns it on.

export const NEAR_BOTTOM_DP = 160;

/** The offset of the last line in an inverted list. */
export const CHAT_END_OFFSET = 0;

export interface ChatScrollState {
  follow: boolean;
}

export const initialChatScroll: ChatScrollState = { follow: true };

export type ChatScrollEvent =
  | { type: 'open' }
  | { type: 'ownerSend' }
  | { type: 'programmaticScroll' }
  | { type: 'contentChange' }
  | { type: 'userScroll'; distanceFromBottom: number };

export function chatScrollReducer(
  state: ChatScrollState,
  event: ChatScrollEvent,
): { state: ChatScrollState; scrollToEnd: boolean } {
  switch (event.type) {
    case 'open':
      return { state: { follow: true }, scrollToEnd: true };
    case 'ownerSend':
      // The owner's own message always brings the list to its last line.
      return { state: { follow: true }, scrollToEnd: true };
    case 'programmaticScroll':
      return { state, scrollToEnd: false };
    case 'contentChange':
      return { state, scrollToEnd: state.follow };
    case 'userScroll': {
      const follow = event.distanceFromBottom < NEAR_BOTTOM_DP;
      return { state: { follow }, scrollToEnd: false };
    }
    default:
      return { state, scrollToEnd: false };
  }
}

/** Inverted list data: newest row first, so offset 0 is the last line. */
export function invertedRows<T>(rows: readonly T[]): T[] {
  return [...rows].reverse();
}

/** Index in the inverted data of the row at normalIndex in the oldest-first rows. */
export function invertedIndex(length: number, normalIndex: number): number {
  if (!Number.isFinite(length) || !Number.isFinite(normalIndex)) return -1;
  if (normalIndex < 0 || normalIndex >= length) return -1;
  return length - 1 - Math.floor(normalIndex);
}

/** Distance from the last line for an inverted list is its scroll offset (0 at the end). */
export function distanceFromEndInverted(offsetY: number): number {
  return Number.isFinite(offsetY) && offsetY > 0 ? offsetY : 0;
}

/**
 * When a growing answer (at the offset-0 end) gets taller and the owner reads
 * farther up, the same lines stay in view by moving the offset by the growth.
 * While following, offset 0 stays at the last line.
 */
export function offsetAfterGrowth(offsetY: number, delta: number, follow: boolean): number {
  const base = Number.isFinite(offsetY) && offsetY > 0 ? offsetY : 0;
  if (follow || !Number.isFinite(delta) || delta === 0) return base;
  return Math.max(0, base + delta);
}

export interface ChatOpenPlan {
  state: ChatScrollState;
  /** Opening uses a direct jump to offset 0, never an animation or a retry. */
  offset: typeof CHAT_END_OFFSET;
  animated: false;
}

/** Opening any chat: inverted offset 0 is already the last line. */
export function planChatOpen(): ChatOpenPlan {
  return {
    state: chatScrollReducer(initialChatScroll, { type: 'open' }).state,
    offset: CHAT_END_OFFSET,
    animated: false,
  };
}

export interface RowsScrollInput {
  /** The open chat changed (or the list opened for the first time). */
  chatChanged: boolean;
  /** The last row changed to a new message in the same chat. */
  lastRowChanged: boolean;
  follow: boolean;
  reduceMotion: boolean;
  /** The owner sent this message: it always scrolls to its last line. */
  ownerSent?: boolean;
}

export interface RowsScrollPlan {
  scrollToEnd: boolean;
  animated: boolean;
}

/**
 * What a new message in the chat already open does. Only a new message in the
 * chat already open scrolls here, and it animates unless reduced motion is on.
 * Loading earlier messages does not change the last row, so it never moves the
 * list; in the inverted list older rows load at the other end.
 */
export function planRowsScroll(input: RowsScrollInput): RowsScrollPlan {
  if (input.ownerSent && !input.chatChanged) {
    return { scrollToEnd: true, animated: !input.reduceMotion };
  }
  if (input.chatChanged || !input.lastRowChanged || !input.follow) {
    return { scrollToEnd: false, animated: false };
  }
  return { scrollToEnd: true, animated: !input.reduceMotion };
}

export interface OwnerSendPlan {
  state: ChatScrollState;
  /** The sent message is at offset 0 of the inverted list. */
  offset: typeof CHAT_END_OFFSET;
  animated: boolean;
}

/** A sent message always follows the end again, even after the owner scrolled up. */
export function planOwnerSend(reduceMotion: boolean): OwnerSendPlan {
  const step = chatScrollReducer(initialChatScroll, { type: 'ownerSend' });
  return {
    state: step.state,
    offset: CHAT_END_OFFSET,
    animated: !reduceMotion,
  };
}

/**
 * Late content that gets its height after the chat is open: cards, pictures,
 * the list footer, the keyboard and the reminder card. While following, the
 * list stays at offset 0 so the last line stays fully visible (TASK-17C A2).
 */
export type LateContentKind = 'footer' | 'card' | 'picture' | 'keyboard' | 'reminder';
export interface LateContentPlan {
  follow: boolean;
  scrollToEnd: boolean;
}

export function planLateContent(input: { follow: boolean; kind: LateContentKind }): LateContentPlan {
  const follow = input.follow;
  return { follow, scrollToEnd: follow };
}

/** Small gap between the last row and the message field. */
export const CHAT_END_GAP = 8;

/**
 * End padding of the chat list (TASK-18B 6): the real measured height of the
 * message field area (field plus bar) and a small gap, so the last card is
 * never hidden behind the field. In the inverted list it is the padding at
 * the visual bottom (the normal top of the content).
 */
export function chatListEndPadding(bottomHeight: number, gap: number = CHAT_END_GAP): number {
  return Math.max(0, bottomHeight) + Math.max(0, gap);
}
