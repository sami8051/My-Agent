// Pure scheduling layer for reminder rings (FIXES-15B C2, H2, H3, H6).
// Every planned ring has its own identifier; this module compares the plan with
// the notifications already on the phone, adds the server to notification data
// and can re-plan from the stored snapshot when the clock or time zone changes.

import { applyQueueToReminders, type QueuedChange } from './reminder-actions.ts';
import { isReminderNotificationId } from './notifications-diff.ts';
import {
  planAllRings,
  type FullReminder,
  type PlanOptions,
  type PlannedRing,
} from './reminders-plan.ts';

export const REMINDER_CHANNEL = 'Reminders';
export const MESSAGE_CHANNEL = 'Messages';

export interface ScheduledReminderEntry {
  identifier: string;
  /** ISO time stored in the notification data (null when it is unknown). */
  at: string | null;
}

export interface RingScheduleOp {
  identifier: string;
  title: string;
  body: string;
  sound: 'default' | false;
  silent: boolean;
  categoryIdentifier?: string;
  channelId: string;
  at: string;
  data: Record<string, unknown>;
}

export interface RingSchedulePlan {
  cancel: string[];
  schedule: RingScheduleOp[];
}

export function ringTitle(ring: PlannedRing): string {
  if (ring.kind === 'keep_check') return 'Keep reminding?';
  if (ring.kind === 'todo_daily' || ring.kind === 'todo_deadline') return 'To do';
  return 'Reminder';
}

function ringData(
  ring: PlannedRing,
  byId: Map<string, FullReminder>,
  server: string,
): Record<string, unknown> {
  const target = ring.reminderId ? byId.get(ring.reminderId) : undefined;
  return {
    kind: ring.data.kind,
    reminderId: ring.data.reminderId ?? null,
    appId: ring.data.appId ?? null,
    ringKind: ring.data.ringKind,
    askKeep: ring.data.askKeep === true,
    at: ring.at.toISOString(),
    repeat: target?.repeat ?? 'none',
    time: target?.time ?? null,
    targetKind: target?.kind ?? 'timed',
    server,
  };
}

/**
 * Compares all wanted rings with the reminder notifications on the phone.
 * All rings are scheduled, not only the nearest one. Entries with another
 * prefix (messages, jobs) are left alone. With reminders off, every rem: and
 * todo: identifier is cancelled and nothing is scheduled.
 */
export function planRingSchedule(input: {
  rings: PlannedRing[];
  scheduled: ScheduledReminderEntry[];
  enabled: boolean;
  rescheduleAll: boolean;
  server: string;
  reminders?: FullReminder[];
}): RingSchedulePlan {
  const ours = input.scheduled.filter((entry) => isReminderNotificationId(entry.identifier));
  if (!input.enabled) {
    return { cancel: [...new Set(ours.map((entry) => entry.identifier))], schedule: [] };
  }
  const wanted = new Map<string, PlannedRing>();
  for (const ring of input.rings) {
    if (!isReminderNotificationId(ring.identifier)) continue;
    if (!wanted.has(ring.identifier)) wanted.set(ring.identifier, ring);
  }
  const existing = new Map(ours.map((entry) => [entry.identifier, entry]));
  const cancel: string[] = [];
  for (const entry of ours) {
    const ring = wanted.get(entry.identifier);
    if (!ring) {
      cancel.push(entry.identifier);
      continue;
    }
    if (input.rescheduleAll || entry.at !== ring.at.toISOString()) cancel.push(entry.identifier);
  }
  const byId = new Map((input.reminders ?? []).map((reminder) => [reminder.id, reminder]));
  const schedule: RingScheduleOp[] = [];
  for (const [identifier, ring] of wanted) {
    const previous = existing.get(identifier);
    if (
      previous &&
      !input.rescheduleAll &&
      previous.at === ring.at.toISOString() &&
      !cancel.includes(identifier)
    ) {
      continue;
    }
    schedule.push({
      identifier,
      title: ringTitle(ring),
      body: ring.body,
      sound: ring.silent ? false : 'default',
      silent: ring.silent,
      ...(ring.data.kind === 'reminder' ? { categoryIdentifier: 'reminder-buttons' } : {}),
      channelId: ring.silent ? MESSAGE_CHANNEL : REMINDER_CHANNEL,
      at: ring.at.toISOString(),
      data: ringData(ring, byId, input.server),
    });
  }
  return { cancel: [...new Set(cancel)], schedule };
}

export interface ReminderSnapshot {
  server: string;
  /** The full reminder list from the server (reminders and todos). */
  reminders: FullReminder[];
  /** The /todos list from the server. */
  todos: FullReminder[];
  dailyAt: string | null;
  savedAt: string;
}

export function serializeReminderSnapshot(snapshot: ReminderSnapshot): string {
  return JSON.stringify(snapshot);
}

export function parseReminderSnapshot(raw: string | null | undefined): ReminderSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ReminderSnapshot> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.server !== 'string' || !parsed.server) return null;
    if (!Array.isArray(parsed.reminders) || !Array.isArray(parsed.todos)) return null;
    if (typeof parsed.savedAt !== 'string') return null;
    return {
      server: parsed.server,
      reminders: parsed.reminders as FullReminder[],
      todos: parsed.todos as FullReminder[],
      dailyAt: typeof parsed.dailyAt === 'string' ? parsed.dailyAt : null,
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

/**
 * Re-plans all rings from the stored snapshot and the offline queue, with no
 * server call. Used after a clock or time-zone change and when the app comes
 * to the front.
 */
export function planSnapshotReschedule(input: {
  snapshot: ReminderSnapshot;
  queue: QueuedChange[];
  scheduled: ScheduledReminderEntry[];
  enabled: boolean;
  now: Date;
  options?: PlanOptions;
}): RingSchedulePlan {
  const rawTimed = input.snapshot.reminders.filter((reminder) => (reminder.kind ?? 'timed') !== 'todo');
  const todoById = new Map<string, FullReminder>();
  for (const reminder of input.snapshot.reminders) {
    if ((reminder.kind ?? 'timed') === 'todo') todoById.set(reminder.id, reminder);
  }
  for (const todo of input.snapshot.todos) todoById.set(todo.id, todo);
  const timed = applyQueueToReminders(rawTimed, input.queue, input.snapshot.server);
  const todos = applyQueueToReminders([...todoById.values()], input.queue, input.snapshot.server);
  const rings = planAllRings(
    { reminders: timed, todos, dailyAt: input.snapshot.dailyAt },
    input.now,
    input.options,
  );
  return planRingSchedule({
    rings,
    scheduled: input.scheduled,
    enabled: input.enabled,
    rescheduleAll: true,
    server: input.snapshot.server,
    reminders: [...timed, ...todos],
  });
}

/** The headless task payload sent by the native time-change receiver (H2). */
export function isTimeChangeTaskPayload(data: unknown): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  return (data as Record<string, unknown>).kind === 'time-change';
}
