// Turns My apps reminders into dated local notifications.
// Times are the phone's own clock (no time zones are stored). Identifiers hold
// the reminder id and the date and time, so a second sync changes nothing.

import type { Repeat } from './my-apps-api.ts';
import { isoDayOfWeek } from './my-apps-layout.ts';

export const MAX_PER_REMINDER = 32;
export const MAX_REPEATING_TOTAL = 200;
export const REMINDER_IDENTIFIER_PREFIX = 'rem:';

export interface ReminderInput {
  id: string;
  appId: string | null;
  text: string;
  date: string;
  time: string;
  repeat: Repeat;
  days?: number[];
}

export interface ScheduledTime {
  identifier: string;
  reminderId: string;
  appId: string | null;
  text: string;
  repeat: Repeat;
  at: Date;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export interface ParsedDateTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** Parses YYYY-MM-DD and HH:mm; rejects dates that do not exist (such as 31 April). */
export function parseReminderDateTime(date: string, time: string): ParsedDateTime | null {
  const dateMatch = DATE_PATTERN.exec(date);
  const timeMatch = TIME_PATTERN.exec(time);
  if (!dateMatch || !timeMatch) return null;
  const year = Number(dateMatch[1]);
  const month = Number(dateMatch[2]);
  const day = Number(dateMatch[3]);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (month < 1 || month > 12 || day < 1) return null;
  const daysInMonth = new Date(year, month, 0).getDate();
  if (day > daysInMonth) return null;
  return { year, month, day, hour, minute };
}

export function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function stamp(date: Date): string {
  return (
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}${pad2(date.getMinutes())}`
  );
}

/** Stable identifier: holds the reminder id and the local date and time. */
export function reminderIdentifier(reminderId: string, at: Date): string {
  return `${REMINDER_IDENTIFIER_PREFIX}${reminderId}:${stamp(at)}`;
}

function atLocal(year: number, monthIndex: number, day: number, hour: number, minute: number): Date {
  // The Date constructor uses the phone's local clock and resolves clock changes.
  return new Date(year, monthIndex, day, hour, minute, 0, 0);
}

/**
 * Next times for one reminder, soonest first. Passed times are left out.
 * Repeating reminders give at most 32 times. A monthly reminder on day 31
 * rings on the last day of a shorter month; 29 February rings on the 28th in
 * other years.
 */
export function nextTimesForReminder(
  reminder: ReminderInput,
  now: Date,
  maxPerReminder = MAX_PER_REMINDER,
): ScheduledTime[] {
  const parsed = parseReminderDateTime(reminder.date, reminder.time);
  if (!parsed) return [];
  const { hour, minute } = parsed;
  const results: ScheduledTime[] = [];
  const limit = Math.max(1, maxPerReminder);
  // A repeating reminder never rings before the first date the owner gave.
  const first = atLocal(parsed.year, parsed.month - 1, parsed.day, hour, minute);
  const firstTime = first.getTime();
  if (Number.isNaN(firstTime)) return results;

  const push = (at: Date) => {
    if (Number.isNaN(at.getTime())) return;
    if (at.getTime() < firstTime) return;
    if (at.getTime() <= now.getTime()) return;
    results.push({
      identifier: reminderIdentifier(reminder.id, at),
      reminderId: reminder.id,
      appId: reminder.appId,
      text: reminder.text,
      repeat: reminder.repeat,
      at,
    });
  };

  if (reminder.repeat === 'none') {
    push(atLocal(parsed.year, parsed.month - 1, parsed.day, hour, minute));
    return results;
  }

  if (reminder.repeat === 'daily') {
    let day = atLocal(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
    if (firstTime > day.getTime()) day = first;
    for (let offset = 0; results.length < limit && offset < limit + 3; offset += 1) {
      push(atLocal(day.getFullYear(), day.getMonth(), day.getDate() + offset, hour, minute));
    }
    return results;
  }

  if (reminder.repeat === 'weekly') {
    const days = new Set((reminder.days ?? []).filter((day) => Number.isInteger(day) && day >= 1 && day <= 7));
    if (days.size === 0) return results;
    let day = atLocal(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute);
    if (firstTime > day.getTime()) day = first;
    // Look ahead enough days for weekly repeats, at most about a year and a half.
    const maxDays = Math.min(7 * limit + 14, 400);
    for (let offset = 0; results.length < limit && offset <= maxDays; offset += 1) {
      const candidate = atLocal(day.getFullYear(), day.getMonth(), day.getDate() + offset, hour, minute);
      if (candidate.getTime() <= now.getTime()) continue;
      if (days.has(isoDayOfWeek(candidate))) push(candidate);
    }
    return results;
  }

  if (reminder.repeat === 'monthly') {
    const wantedDay = parsed.day;
    const nowMonth = now.getFullYear() * 12 + now.getMonth();
    const firstMonth = first.getFullYear() * 12 + first.getMonth();
    const startMonth = Math.max(nowMonth, firstMonth);
    for (let index = 0; results.length < limit && index < limit + 2; index += 1) {
      const monthIndex = startMonth + index;
      const year = Math.floor(monthIndex / 12);
      const month = monthIndex % 12;
      const lastDay = new Date(year, month + 1, 0).getDate();
      const day = Math.min(wantedDay, lastDay);
      push(atLocal(year, month, day, hour, minute));
    }
    return results;
  }

  return results;
}

/**
 * All reminders as dated notifications, soonest first. Repeating reminders
 * have at most 200 times in all; one-time reminders are always included.
 */
export function nextTimesForAll(
  reminders: ReminderInput[],
  now: Date,
  limits: { perReminder?: number; repeatingTotal?: number } = {},
): ScheduledTime[] {
  const perReminder = limits.perReminder ?? MAX_PER_REMINDER;
  const repeatingTotal = limits.repeatingTotal ?? MAX_REPEATING_TOTAL;
  const byTime = (a: ScheduledTime, b: ScheduledTime) =>
    a.at.getTime() - b.at.getTime() || a.identifier.localeCompare(b.identifier);
  const once: ScheduledTime[] = [];
  // Each repeating reminder keeps its next time first, so no reminder is
  // starved by the global 200 cap; the remaining slots are filled after that.
  const firstPerReminder: ScheduledTime[] = [];
  const rest: ScheduledTime[] = [];
  for (const reminder of reminders) {
    const times = nextTimesForReminder(reminder, now, perReminder);
    if (reminder.repeat === 'none') {
      once.push(...times);
      continue;
    }
    const first = times[0];
    if (first) firstPerReminder.push(first);
    if (times.length > 1) rest.push(...times.slice(1));
  }
  firstPerReminder.sort(byTime);
  rest.sort(byTime);
  const cap = Math.max(0, repeatingTotal);
  const keptFirst = firstPerReminder.slice(0, cap);
  const remaining = cap - keptFirst.length;
  const chosen = remaining > 0 ? [...keptFirst, ...rest.slice(0, remaining)] : keptFirst;
  chosen.sort(byTime);
  const combined = [...chosen, ...once];
  combined.sort(byTime);
  return combined;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_NAMES = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Short text that describes when a reminder rings, for the My apps list. */
export function describeReminder(reminder: ReminderInput): string {
  const parsed = parseReminderDateTime(reminder.date, reminder.time);
  if (!parsed) return 'Invalid date or time';
  const timeText = `${pad2(parsed.hour)}:${pad2(parsed.minute)}`;
  if (reminder.repeat === 'daily') return `Every day at ${timeText}`;
  if (reminder.repeat === 'weekly') {
    const days = [...new Set((reminder.days ?? []).filter((day) => day >= 1 && day <= 7))].sort((a, b) => a - b);
    if (days.length === 0) return `Weekly at ${timeText}`;
    const names = days.map((day) => DAY_NAMES[day] ?? '').join(', ');
    return `${names} at ${timeText}`;
  }
  if (reminder.repeat === 'monthly') return `Day ${parsed.day} of each month at ${timeText}`;
  return `${parsed.day} ${MONTH_NAMES[parsed.month - 1]} ${parsed.year} at ${timeText}`;
}
