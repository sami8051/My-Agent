// Pure rules for notification buttons and the durable offline queue (TASK-15 A2).
// A press is handled once by notification identifier and action, its change
// goes into a queue with a clientId UUID and at, and the queue is applied over
// the server's answer so a sync cannot bring a finished reminder back.

import type { FullReminder } from './reminders-plan.ts';
import { localDateKey, pad2, localTimeKey } from './reminders-plan.ts';

export const ACTION_DONE = 'done';
export const ACTION_HOUR = 'in-hour';
export const ACTION_TOMORROW = 'tomorrow';
export const BUTTON_ACTIONS = [ACTION_DONE, ACTION_HOUR, ACTION_TOMORROW];
export const REMINDER_CATEGORY = 'reminder-buttons';

export type ReminderAction = 'done' | 'snooze' | 'delete' | 'update' | 'create' | 'dailyAt';

export interface QueuedChange {
  clientId: string;
  /** ISO date-time of the change (phone clock). */
  at: string;
  /** Base URL of the signed-in server that owns this change. */
  server: string;
  action: ReminderAction;
  reminderId?: string;
  /** For a repeating reminder Done applies to this local day only. */
  date?: string | null;
  snooze?: { date: string; time: string };
  body?: Record<string, unknown>;
}

export interface PressTarget {
  reminderId: string;
  repeat?: string | null;
  time?: string | null;
  kind?: 'timed' | 'todo';
}

export interface PressDecision {
  action: 'done' | 'snooze';
  date?: string | null;
  snooze?: { date: string; time: string };
}

function addLocalMinutes(now: Date, minutes: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours(), now.getMinutes() + minutes, 0, 0);
}

function addLocalDays(now: Date, days: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, now.getHours(), now.getMinutes(), 0, 0);
}

/**
 * What a button press does. "Done" finishes a one-time reminder or a to-do
 * and marks today done for a repeating one. "In 1 hour" and "Tomorrow" snooze.
 * "Tomorrow" is the same time next day (the reminder's time, or the press time).
 */
export function decidePress(target: PressTarget, actionIdentifier: string, now: Date): PressDecision | null {
  if (actionIdentifier === ACTION_DONE) {
    const repeating = target.kind !== 'todo' && Boolean(target.repeat && target.repeat !== 'none');
    return repeating ? { action: 'done', date: localDateKey(now) } : { action: 'done', date: null };
  }
  if (actionIdentifier === ACTION_HOUR) {
    const at = addLocalMinutes(now, 60);
    return { action: 'snooze', snooze: { date: localDateKey(at), time: localTimeKey(at) } };
  }
  if (actionIdentifier === ACTION_TOMORROW) {
    const nextDay = addLocalDays(now, 1);
    const time = target.kind !== 'todo' && target.time ? target.time : localTimeKey(now);
    return { action: 'snooze', snooze: { date: localDateKey(nextDay), time } };
  }
  return null;
}

/**
 * A press arrives twice (task, then listener as a pending response): accept by
 * identifier + action + occurrence once. A later occurrence of the same
 * notification identifier is a new press and is accepted.
 */
export function pressKey(notificationIdentifier: string, actionIdentifier: string, occurrence = ''): string {
  return occurrence
    ? `${notificationIdentifier}|${actionIdentifier}|${occurrence}`
    : `${notificationIdentifier}|${actionIdentifier}`;
}

export interface PressDeduper {
  has(key: string): boolean;
  accept(key: string): boolean;
}

export function createPressDeduper(seen: Iterable<string> = [], limit = 100): PressDeduper {
  const keys: string[] = [];
  const set = new Set<string>();
  for (const key of seen) {
    if (set.has(key)) continue;
    set.add(key);
    keys.push(key);
    while (keys.length > limit) {
      const oldest = keys.shift();
      if (oldest !== undefined) set.delete(oldest);
    }
  }
  return {
    has: (key) => set.has(key),
    accept(key: string): boolean {
      if (!key || set.has(key)) return false;
      set.add(key);
      keys.push(key);
      while (keys.length > limit) {
        const oldest = keys.shift();
        if (oldest !== undefined) set.delete(oldest);
      }
      return true;
    },
  };
}

/** Adds a change to the queue; the same clientId is never queued twice. */
export function enqueueChange(queue: QueuedChange[], change: QueuedChange): QueuedChange[] {
  if (queue.some((entry) => entry.clientId === change.clientId)) return queue;
  return [...queue, change];
}

/** Changes that belong to this signed-in server; another server never gets them. */
export function queueForServer(queue: QueuedChange[], server: string): QueuedChange[] {
  return queue.filter((entry) => entry.server === server);
}

/** Reminder ids with a change still waiting in the queue for this server. */
export function queuedReminderIds(queue: QueuedChange[], server: string): string[] {
  const ids = new Set<string>();
  for (const entry of queueForServer(queue, server)) {
    if (entry.reminderId && entry.action !== 'dailyAt') ids.add(entry.reminderId);
  }
  return [...ids];
}

/** Removes the changes that were sent (acknowledged by the server). */
export function removeChanges(queue: QueuedChange[], clientIds: string[]): QueuedChange[] {
  const done = new Set(clientIds);
  return queue.filter((entry) => !done.has(entry.clientId));
}

/** Signing out empties the queue for good: nothing goes to the next server. */
export function clearQueueOnSignOut(): QueuedChange[] {
  return [];
}

/** A change from a button press, ready for the queue. */
export function changeFromPress(input: {
  clientId: string;
  at: Date;
  server: string;
  press: PressDecision;
  target: PressTarget;
}): QueuedChange {
  const { press, target } = input;
  if (press.action === 'done') {
    return {
      clientId: input.clientId,
      at: input.at.toISOString(),
      server: input.server,
      action: 'done',
      reminderId: target.reminderId,
      ...(press.date ? { date: press.date } : {}),
    };
  }
  return {
    clientId: input.clientId,
    at: input.at.toISOString(),
    server: input.server,
    action: 'snooze',
    reminderId: target.reminderId,
    snooze: press.snooze,
  };
}

/**
 * Applies queued changes over the server's answer. Later entries win.
 * A finished reminder stays finished; a snoozed one stays snoozed.
 */
export function applyQueueToReminders(
  reminders: FullReminder[],
  queue: QueuedChange[],
  server?: string,
): FullReminder[] {
  const changes = server === undefined ? queue : queueForServer(queue, server);
  if (changes.length === 0) return reminders.slice();
  const byTime = [...changes].sort((a, b) => {
    const ta = Date.parse(a.at);
    const tb = Date.parse(b.at);
    return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0);
  });
  const result: FullReminder[] = reminders.map((reminder) => ({
    ...reminder,
    doneDates: reminder.doneDates ? [...reminder.doneDates] : undefined,
  }));
  let nextId = 1;
  for (const change of byTime) {
    if (change.action === 'create') {
      const id = `queued:${change.clientId}`;
      if (result.some((reminder) => reminder.id === id)) continue;
      const body = change.body ?? {};
      const created: FullReminder = {
        id,
        appId: null,
        text: typeof body.text === 'string' ? body.text : 'To do',
        kind: body.kind === 'todo' ? 'todo' : 'timed',
        state: 'open',
        createdAt: change.at,
        ...(typeof body.date === 'string' ? { date: body.date } : {}),
        ...(typeof body.time === 'string' ? { time: body.time } : {}),
        ...(typeof body.repeat === 'string' ? { repeat: body.repeat as FullReminder['repeat'] } : {}),
        ...(Array.isArray(body.days) ? { days: body.days as number[] } : {}),
        ...(typeof body.due === 'string' ? { due: body.due } : {}),
        ...(typeof body.note === 'string' ? { note: body.note } : {}),
        ...(typeof body.againEvery === 'number' ? { againEvery: body.againEvery } : {}),
        ...(typeof body.againUntil === 'string' ? { againUntil: body.againUntil } : {}),
      };
      result.push(created);
      nextId += 1;
      continue;
    }
    const index = result.findIndex((reminder) => reminder.id === change.reminderId);
    if (index < 0) continue;
    const current = result[index]!;
    if (change.action === 'delete') {
      result.splice(index, 1);
      continue;
    }
    if (change.action === 'update') {
      const body = change.body ?? {};
      const updated: FullReminder = { ...current } as FullReminder;
      for (const key of [
        'text',
        'date',
        'time',
        'repeat',
        'days',
        'due',
        'againEvery',
        'againUntil',
        'note',
        'kind',
      ] as const) {
        if (body[key] !== undefined) {
          (updated as unknown as Record<string, unknown>)[key] = body[key];
        }
      }
      result[index] = updated;
      continue;
    }
    if (change.action === 'done') {
      const repeating = current.kind !== 'todo' && Boolean(current.repeat && current.repeat !== 'none');
      if (repeating) {
        const day = change.date || localDateKey(new Date(change.at));
        const dates = new Set(current.doneDates ?? []);
        dates.add(day);
        result[index] = { ...current, doneDates: [...dates].sort() };
      } else {
        result[index] = { ...current, state: 'done', doneAt: change.at };
      }
      continue;
    }
    if (change.action === 'snooze' && change.snooze) {
      result[index] = { ...current, snoozedTo: change.snooze };
    }
  }
  return result;
}

/** A row of the To do screen shows "Keep reminding?" with Yes and Stop. */
export function askKeepRow(reminder: FullReminder, now: Date): boolean {
  if ((reminder.state ?? 'open') === 'done') return false;
  if (!reminder.againEvery) return false;
  const created = reminder.createdAt ? Date.parse(reminder.createdAt) : NaN;
  if (!Number.isFinite(created)) return false;
  return now.getTime() - created >= 7 * 86_400_000;
}

/** Label of a reminder row: when, and late first. */
export function dueLabel(due: string | null | undefined, now: Date): string {
  if (!due) return '';
  const today = localDateKey(now);
  if (due < today) return `Late · ${due}`;
  if (due === today) return 'Today';
  return due;
}

export function formatClock(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/**
 * Optimistic result of Done on the To do screen. A repeating timed reminder
 * stays open and records today's local date in doneDates (H6); a one-time
 * reminder or a to-do becomes done.
 */
export function completeReminder(
  reminder: FullReminder,
  now: Date,
): { next: FullReminder; repeating: boolean; doneDate: string | null } {
  const kind = (reminder.kind ?? 'timed') === 'todo' ? 'todo' : 'timed';
  const repeating = kind === 'timed' && Boolean(reminder.repeat && reminder.repeat !== 'none');
  if (repeating) {
    const day = localDateKey(now);
    const dates = new Set(reminder.doneDates ?? []);
    dates.add(day);
    return {
      next: { ...reminder, state: 'open', doneDates: [...dates].sort() },
      repeating: true,
      doneDate: day,
    };
  }
  return {
    next: { ...reminder, state: 'done', doneAt: now.toISOString() },
    repeating: false,
    doneDate: null,
  };
}
