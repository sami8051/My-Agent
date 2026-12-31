// Pure plan of a notification button press (FIXES-15B C1, H1, H3).
// The same rules serve the background task, a tap that opens the app and the
// foreground reminder card: queue the change for this server, dismiss the shown
// notification, cancel the rings this press replaces and, for a snooze, set the
// new ring on the phone without the PC.

import {
  BUTTON_ACTIONS,
  changeFromPress,
  decidePress,
  pressKey,
  REMINDER_CATEGORY,
  type PressTarget,
  type QueuedChange,
} from './reminder-actions.ts';
import {
  localDateKey,
  parseDateParts,
  parseTimeParts,
  reminderRingIdentifier,
} from './reminders-plan.ts';
import { REMINDER_CHANNEL } from './reminder-sync.ts';

export interface PressScheduledEntry {
  identifier: string;
  reminderId: string | null;
  at: string | null;
}

export interface ReminderPressSchedule {
  identifier: string;
  at: Date;
  title: string;
  body: string;
  data: Record<string, unknown>;
}

export interface ReminderPressPlan {
  key: string;
  change: QueuedChange;
  /** Shown notifications to remove at once. */
  dismiss: string[];
  /** Scheduled rings to cancel. */
  cancel: string[];
  /** New rings to set on the phone (snooze). */
  schedule: ReminderPressSchedule[];
}

/** A response is valid only for the signed-in server that scheduled it. */
export function notificationServerMatches(data: Record<string, unknown>, server: string): boolean {
  return Boolean(server) && typeof data.server === 'string' && data.server === server;
}

export function notificationResponseToken(
  identifier: string,
  actionIdentifier: string,
  date: string | number,
): string {
  return `${identifier}|${actionIdentifier}|${String(date)}`;
}

function localDateTime(date: string | null | undefined, time: string | null | undefined): Date | null {
  const day = parseDateParts(date);
  const clock = parseTimeParts(time);
  if (!day || !clock) return null;
  return new Date(day.year, day.month - 1, day.day, clock.hour, clock.minute, 0, 0);
}

export function planReminderPress(input: {
  actionIdentifier: string;
  identifier: string;
  occurrence: string;
  data: Record<string, unknown>;
  server: string;
  now: Date;
  clientId: string;
  scheduled: PressScheduledEntry[];
  title?: string;
  body?: string;
}): ReminderPressPlan | null {
  if (!(BUTTON_ACTIONS as readonly string[]).includes(input.actionIdentifier)) return null;
  if (!notificationServerMatches(input.data, input.server)) return null;
  const reminderId =
    typeof input.data.reminderId === 'string' && input.data.reminderId ? input.data.reminderId : null;
  if (!reminderId) return null;
  const target: PressTarget = {
    reminderId,
    repeat: typeof input.data.repeat === 'string' ? input.data.repeat : null,
    time: typeof input.data.time === 'string' ? input.data.time : null,
    kind: input.data.targetKind === 'todo' ? 'todo' : 'timed',
  };
  const press = decidePress(target, input.actionIdentifier, input.now);
  if (!press) return null;
  const key = pressKey(input.identifier, input.actionIdentifier, input.occurrence);
  const change = changeFromPress({
    clientId: input.clientId,
    at: input.now,
    server: input.server,
    press,
    target,
  });
  const mine = input.scheduled.filter(
    (entry) => entry.reminderId === reminderId || entry.identifier === input.identifier,
  );
  const cancel: string[] = [];
  const schedule: ReminderPressSchedule[] = [];

  if (press.action === 'done') {
    const repeating = target.kind !== 'todo' && Boolean(target.repeat && target.repeat !== 'none');
    if (repeating) {
      const today = localDateKey(input.now);
      for (const entry of mine) {
        if (entry.identifier === input.identifier) {
          cancel.push(entry.identifier);
          continue;
        }
        if (!entry.at) continue;
        const at = new Date(entry.at);
        if (!Number.isNaN(at.getTime()) && localDateKey(at) === today) cancel.push(entry.identifier);
      }
    } else {
      for (const entry of mine) cancel.push(entry.identifier);
    }
  } else if (press.action === 'snooze' && press.snooze) {
    const at = localDateTime(press.snooze.date, press.snooze.time);
    if (!at) return null;
    for (const entry of mine) {
      if (entry.identifier === input.identifier) {
        cancel.push(entry.identifier);
        continue;
      }
      if (!entry.at) continue;
      const entryAt = Date.parse(entry.at);
      if (Number.isFinite(entryAt) && entryAt <= at.getTime()) cancel.push(entry.identifier);
    }
    schedule.push({
      identifier: reminderRingIdentifier(reminderId, at),
      at,
      title: input.title || (target.kind === 'todo' ? 'To do' : 'Reminder'),
      body: input.body ?? '',
      data: { ...input.data, at: at.toISOString(), server: input.server },
    });
  }

  return {
    key,
    change,
    dismiss: [input.identifier],
    cancel: [...new Set(cancel)],
    schedule,
  };
}
