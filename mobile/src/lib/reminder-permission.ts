// Pure decisions for reminder notification permission and the first foreground
// sync after a force stop.

export interface ReminderAskInput {
  hasUpcomingReminder: boolean;
  inFront: boolean;
  fromBackground: boolean;
  granted: boolean;
  canAskAgain: boolean;
  asked: boolean;
}

export type ReminderAskDecision = 'ask' | 'mark_asked' | 'none';

/**
 * Decides what to do about notification permission. Android reports `denied`
 * with `canAskAgain: true` before the first question, so `canAskAgain` is the
 * signal, not the status text. Never asks from the background task.
 */
export function decideReminderPermission(input: ReminderAskInput): ReminderAskDecision {
  if (!input.hasUpcomingReminder || !input.inFront || input.fromBackground) return 'none';
  if (input.granted) return input.asked ? 'none' : 'mark_asked';
  if (input.asked || !input.canAskAgain) return 'none';
  return 'ask';
}

export interface PermissionNoticeInput {
  granted: boolean;
  canAskAgain: boolean;
}

/**
 * One line for the "Reminders" part and the Settings switch when permission
 * is missing and the app can no longer ask for it. Null when nothing is wrong.
 */
export function blockedPermissionNotice(input: PermissionNoticeInput): string | null {
  if (input.granted || input.canAskAgain) return null;
  return 'Notifications are off for My Agent. Turn them on in the phone settings.';
}

/** "Asked" is remembered only after the permission question was really shown. */
export function askedAfterPermissionQuestion(shown: boolean, previous: boolean): boolean {
  return previous || shown;
}
