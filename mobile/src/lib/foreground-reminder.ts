// While the app is in front, a reminder shows as our own card under the top
// bar and never as a system banner; sound and vibration stay (TASK-17C A6).

export interface ForegroundDisplayInput {
  kind: string | null | undefined;
  inFront: boolean;
}

export interface ForegroundDisplay {
  shouldShowBanner: boolean;
  shouldShowList: boolean;
  shouldPlaySound: boolean;
  shouldSetBadge: boolean;
}

export const REMINDER_CARD_TOP_BAR = 56;
export const REMINDER_CARD_GAP = 8;

/** Placement of our reminder card: directly under the top bar. */
export function reminderCardTop(insetTop: number): number {
  return Math.max(0, insetTop) + REMINDER_CARD_TOP_BAR + REMINDER_CARD_GAP;
}

/**
 * Notification display for the foreground handler. A reminder while the app
 * is in front is shown by our own card at the top: no banner, no list entry,
 * but the sound and vibration stay.
 */
export function foregroundNotificationOptions(input: ForegroundDisplayInput): ForegroundDisplay {
  const reminderInFront = input.kind === 'reminder' && input.inFront;
  return {
    shouldShowBanner: !reminderInFront,
    shouldShowList: !reminderInFront,
    shouldPlaySound: true,
    shouldSetBadge: false,
  };
}
