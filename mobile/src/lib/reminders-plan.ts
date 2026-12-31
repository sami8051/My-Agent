// Pure plan of rings for reminders and to-dos (SPEC-3, TASK-15 A).
// All times are the phone's own clock: local dates are built with the Date
// constructor, so a change of time zone or summer time keeps rings at the
// wall-clock time the owner chose.

import type { Repeat } from './my-apps-api.ts';
import { isoDayOfWeek } from './my-apps-layout.ts';
import { MAX_REPEATING_TOTAL } from './reminders-schedule.ts';

export const QUIET_START_MINUTE = 22 * 60;
export const QUIET_END_MINUTE = 8 * 60;
export const DEFAULT_AGAIN_UNTIL = '21:00';
export const MAX_RINGS_PER_DAY = 12;
export const KEEP_REMINDING_DAYS = 7;
export const DEFAULT_HORIZON_DAYS = 14;
export const TODO_DEADLINE_TIME = '09:00';

export type ReminderKind = 'timed' | 'todo';
export type ReminderState = 'open' | 'done';

export interface FullReminder {
  id: string;
  appId?: string | null;
  text: string;
  kind?: ReminderKind;
  date?: string | null;
  time?: string | null;
  repeat?: Repeat;
  days?: number[];
  due?: string | null;
  againEvery?: number | null;
  againUntil?: string | null;
  note?: string;
  state?: ReminderState;
  doneAt?: string | null;
  snoozedTo?: { date: string; time: string } | null;
  doneDates?: string[];
  createdAt?: string;
  appName?: string;
  appIcon?: string;
}

export type RingKind = 'reminder' | 'again' | 'keep_check' | 'todo_deadline' | 'todo_daily';

export interface PlannedRing {
  /** Identifier shown on screen and used to schedule; one per reminder, so a new ring replaces the old one. */
  identifier: string;
  /** Unique key of this ring inside the plan. */
  key: string;
  reminderId: string | null;
  kind: RingKind;
  at: Date;
  title: string;
  body: string;
  silent: boolean;
  data: {
    kind: 'reminder' | 'todo_daily';
    reminderId?: string;
    appId?: string | null;
    ringKind: RingKind;
    askKeep?: boolean;
  };
}

export interface PlanOptions {
  horizonDays?: number;
  maxPerDay?: number;
  maxTotal?: number;
}

interface DateParts {
  year: number;
  month: number; // 1..12
  day: number;
}

interface TimeParts {
  hour: number;
  minute: number;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseDateParts(date: string | null | undefined): DateParts | null {
  if (typeof date !== 'string') return null;
  const match = DATE_PATTERN.exec(date);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  if (day > new Date(year, month, 0).getDate()) return null;
  return { year, month, day };
}

export function parseTimeParts(time: string | null | undefined): TimeParts | null {
  if (typeof time !== 'string') return null;
  const match = TIME_PATTERN.exec(time);
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

export function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/** Local date key YYYY-MM-DD. */
export function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function localTimeKey(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function minuteOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

/** True inside the quiet hours 22:00 to 08:00. */
export function inQuietHours(date: Date): boolean {
  const minute = minuteOfDay(date);
  return minute >= QUIET_START_MINUTE || minute < QUIET_END_MINUTE;
}

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function atLocal(year: number, monthIndex: number, day: number, hour: number, minute: number): Date {
  return new Date(year, monthIndex, day, hour, minute, 0, 0);
}

export function ringStamp(date: Date): string {
  return (
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}${pad2(date.getMinutes())}`
  );
}

/** One identifier per ring occurrence, so every planned ring can be on the phone at once. */
export function reminderRingIdentifier(reminderId: string, at: Date): string {
  return `rem:${reminderId}:${ringStamp(at)}`;
}

function keyOf(identifier: string, kind: RingKind): string {
  return `${identifier}:${kind}`;
}

function addLocalDays(day: Date, offset: number): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + offset);
}

/** Whole local days from one local calendar day to another. */
export function localDaysBetween(from: Date, to: Date): number {
  const a = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const b = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((b - a) / 86_400_000);
}

function dayMatchesRepeat(day: Date, base: DateParts, repeat: Repeat, days: number[] | undefined): boolean {
  if (repeat === 'none') {
    return (
      day.getFullYear() === base.year &&
      day.getMonth() + 1 === base.month &&
      day.getDate() === base.day
    );
  }
  if (repeat === 'daily') return true;
  if (repeat === 'weekly') {
    const wanted = new Set((days ?? []).filter((value) => Number.isInteger(value) && value >= 1 && value <= 7));
    return wanted.has(isoDayOfWeek(day));
  }
  if (repeat === 'monthly') {
    const lastDay = new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate();
    return day.getDate() === Math.min(base.day, lastDay);
  }
  return false;
}

/** True after 7 days without Done: the reminder drops to one ring a day and asks "Keep reminding?". */
export function shouldAskKeep(reminder: FullReminder, now: Date): boolean {
  if ((reminder.state ?? 'open') === 'done') return false;
  if (!reminder.againEvery) return false;
  const createdRaw = reminder.createdAt;
  const created = createdRaw ? new Date(createdRaw) : null;
  const createdDay = created && !Number.isNaN(created.getTime()) ? startOfLocalDay(created) : null;
  if (!createdDay) return false;
  const base = reminder.date ? parseDateParts(reminder.date) : null;
  const baseDay = base ? new Date(base.year, base.month - 1, base.day) : createdDay;
  const origin = createdDay.getTime() <= baseDay.getTime() ? createdDay : baseDay;
  return localDaysBetween(origin, startOfLocalDay(now)) >= KEEP_REMINDING_DAYS;
}

function timedRing(
  reminder: FullReminder,
  kind: RingKind,
  at: Date,
  appId: string | null,
  askKeep = false,
): PlannedRing {
  const identifier = reminderRingIdentifier(reminder.id, at);
  return {
    identifier,
    key: keyOf(identifier, kind),
    reminderId: reminder.id,
    kind,
    at,
    title: 'Reminder',
    body: reminder.text,
    silent: false,
    data: {
      kind: 'reminder',
      reminderId: reminder.id,
      appId,
      ringKind: kind,
      ...(askKeep ? { askKeep: true } : {}),
    },
  };
}

function snoozedTime(reminder: FullReminder, now: Date): Date | null {
  const snooze = reminder.snoozedTo;
  if (!snooze) return null;
  const date = parseDateParts(snooze.date);
  const time = parseTimeParts(snooze.time);
  if (!date || !time) return null;
  const at = atLocal(date.year, date.month - 1, date.day, time.hour, time.minute);
  return at.getTime() > now.getTime() ? at : null;
}

function planTimed(reminder: FullReminder, now: Date, options: Required<PlanOptions>): PlannedRing[] {
  const date = parseDateParts(reminder.date);
  const time = parseTimeParts(reminder.time);
  if (!date || !time) return [];
  const repeat: Repeat = reminder.repeat ?? 'none';
  const againEvery = reminder.againEvery && reminder.againEvery >= 5 ? reminder.againEvery : null;
  const until = parseTimeParts(reminder.againUntil ?? DEFAULT_AGAIN_UNTIL) ?? parseTimeParts(DEFAULT_AGAIN_UNTIL)!;
  const untilMinute = until.hour * 60 + until.minute;
  const doneDates = new Set(reminder.doneDates ?? []);
  const appId = reminder.appId ?? null;
  const baseDay = new Date(date.year, date.month - 1, date.day);
  const today = startOfLocalDay(now);
  const createdRaw = reminder.createdAt ? new Date(reminder.createdAt) : null;
  const origin = createdRaw && !Number.isNaN(createdRaw.getTime())
    ? startOfLocalDay(createdRaw)
    : baseDay;
  const askOrigin = origin.getTime() <= baseDay.getTime() ? origin : baseDay;
  const rings: PlannedRing[] = [];
  const firstAllowedDay = baseDay.getTime() > today.getTime() ? baseDay : today;
  // Keep reminding goes on every day from the first day until Done.
  const matchRepeat: Repeat = againEvery !== null && repeat === 'none' ? 'daily' : repeat;

  for (let offset = 0; offset <= options.horizonDays; offset += 1) {
    const day = addLocalDays(firstAllowedDay, offset);
    if (!dayMatchesRepeat(day, date, matchRepeat, reminder.days)) continue;
    if (repeat !== 'none' && doneDates.has(localDateKey(day))) continue;
    const firstAt = atLocal(day.getFullYear(), day.getMonth(), day.getDate(), time.hour, time.minute);
    if (firstAt.getTime() <= now.getTime()) continue;
    if (againEvery === null) {
      rings.push(timedRing(reminder, 'reminder', firstAt, appId));
      continue;
    }
    const askMode = localDaysBetween(askOrigin, day) >= KEEP_REMINDING_DAYS;
    if (askMode) {
      rings.push(timedRing(reminder, 'keep_check', firstAt, appId, true));
      continue;
    }
    let count = 0;
    for (let step = 0; count < options.maxPerDay && step < 96; step += 1) {
      const at = new Date(
        day.getFullYear(),
        day.getMonth(),
        day.getDate(),
        time.hour,
        time.minute + step * againEvery,
        0,
        0,
      );
      if (at.getDate() !== day.getDate() || at.getMonth() !== day.getMonth() || at.getFullYear() !== day.getFullYear()) break;
      if (step > 0) {
        const minute = minuteOfDay(at);
        if (minute > untilMinute) break;
        if (inQuietHours(at)) continue;
      }
      if (at.getTime() <= now.getTime()) continue;
      rings.push(timedRing(reminder, step === 0 ? 'reminder' : 'again', at, appId));
      count += 1;
    }
  }

  // A snooze moves the next ring and rings again after it like a chosen time.
  const snoozeAt = snoozedTime(reminder, now);
  if (snoozeAt) {
    const kept = rings.filter((ring) => ring.at.getTime() > snoozeAt.getTime());
    rings.length = 0;
    rings.push(...kept);
    const snoozeRing = timedRing(reminder, 'reminder', snoozeAt, appId);
    const mightExist = rings.some((ring) => ring.at.getTime() === snoozeAt.getTime());
    if (!mightExist) {
      const dayRings = rings.filter((ring) => localDateKey(ring.at) === localDateKey(snoozeAt)).length;
      if (dayRings < options.maxPerDay) rings.push(snoozeRing);
    } else {
      rings.push(snoozeRing);
      // Replace a regular ring at the same minute with the snooze ring.
      const atSame = rings.filter((ring) => ring.at.getTime() === snoozeAt.getTime());
      const extra = atSame.length - 1;
      if (extra > 0) {
        let removed = 0;
        for (let i = rings.length - 1; i >= 0 && removed < extra; i -= 1) {
          const ring = rings[i];
          if (ring && ring !== snoozeRing && ring.at.getTime() === snoozeAt.getTime()) {
            rings.splice(i, 1);
            removed += 1;
          }
        }
      }
    }
    rings.sort((a, b) => a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key));
  }

  return rings;
}

function planTodo(reminder: FullReminder, now: Date): PlannedRing[] {
  if ((reminder.state ?? 'open') === 'done') return [];
  const appId = reminder.appId ?? null;
  const rings: PlannedRing[] = [];
  const due = parseDateParts(reminder.due);
  const time = parseTimeParts(TODO_DEADLINE_TIME)!;
  if (due) {
    const dueDay = new Date(due.year, due.month - 1, due.day);
    for (const offset of [-1, 0]) {
      const day = addLocalDays(dueDay, offset);
      const at = atLocal(day.getFullYear(), day.getMonth(), day.getDate(), time.hour, time.minute);
      if (at.getTime() <= now.getTime()) continue;
      const identifier = reminderRingIdentifier(reminder.id, at);
      rings.push({
        identifier,
        key: keyOf(identifier, 'todo_deadline'),
        reminderId: reminder.id,
        kind: 'todo_deadline',
        at,
        title: 'To do',
        body: reminder.text,
        silent: false,
        data: { kind: 'reminder', reminderId: reminder.id, appId, ringKind: 'todo_deadline' },
      });
    }
  }
  const snoozeAt = snoozedTime(reminder, now);
  if (snoozeAt) {
    const after = rings.filter((ring) => ring.at.getTime() > snoozeAt.getTime());
    rings.length = 0;
    rings.push(...after);
    const identifier = reminderRingIdentifier(reminder.id, snoozeAt);
    rings.push({
      identifier,
      key: keyOf(identifier, 'reminder'),
      reminderId: reminder.id,
      kind: 'reminder',
      at: snoozeAt,
      title: 'To do',
      body: reminder.text,
      silent: false,
      data: { kind: 'reminder', reminderId: reminder.id, appId, ringKind: 'reminder' },
    });
    rings.sort((a, b) => a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key));
  }
  return rings;
}

/** All rings of one reminder or to-do, soonest first. Past rings are left out. */
export function planReminderRings(
  reminder: FullReminder,
  now: Date,
  options: PlanOptions = {},
): PlannedRing[] {
  const resolved: Required<PlanOptions> = {
    horizonDays: options.horizonDays ?? DEFAULT_HORIZON_DAYS,
    maxPerDay: Math.max(1, options.maxPerDay ?? MAX_RINGS_PER_DAY),
    maxTotal: Math.max(0, options.maxTotal ?? MAX_REPEATING_TOTAL),
  };
  const kind = reminder.kind ?? 'timed';
  const state = reminder.state ?? 'open';
  if (kind === 'timed' && state === 'done') return [];
  const rings = kind === 'todo' ? planTodo(reminder, now) : planTimed(reminder, now, resolved);
  rings.sort((a, b) => a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key));
  return rings;
}

/** Text of the daily to-do line: "3 things are open: first, second". */
export function todoDailyText(openTodos: FullReminder[]): string {
  const count = openTodos.length;
  if (count === 0) return '';
  const titles = openTodos.map((todo) => todo.text.trim()).filter(Boolean);
  const first = titles[0] ?? '';
  const second = titles[1] ?? '';
  if (count === 1) return `1 thing is open: ${first}`;
  if (count === 2) return `2 things are open: ${first}, ${second}`;
  return `${count} things are open: ${first}, ${second}`;
}

/**
 * One silent line a day at dailyAt while any to-do is open. No line when all
 * to-dos are done or dailyAt is off (null).
 */
export function planTodoDailyLine(
  todos: FullReminder[],
  dailyAt: string | null | undefined,
  now: Date,
  options: { horizonDays?: number } = {},
): PlannedRing[] {
  const time = parseTimeParts(dailyAt);
  if (!time) return [];
  const open = todos.filter((todo) => (todo.kind ?? 'todo') === 'todo' && (todo.state ?? 'open') === 'open');
  if (open.length === 0) return [];
  const text = todoDailyText(open);
  const horizon = options.horizonDays ?? 7;
  const today = startOfLocalDay(now);
  const rings: PlannedRing[] = [];
  for (let offset = 0; offset <= horizon; offset += 1) {
    const day = addLocalDays(today, offset);
    const at = atLocal(day.getFullYear(), day.getMonth(), day.getDate(), time.hour, time.minute);
    if (at.getTime() <= now.getTime()) continue;
    const identifier = `todo:daily:${ringStamp(at)}`;
    rings.push({
      identifier,
      key: keyOf(identifier, 'todo_daily'),
      reminderId: null,
      kind: 'todo_daily',
      at,
      title: 'To do',
      body: text,
      silent: true,
      data: { kind: 'todo_daily', ringKind: 'todo_daily' },
    });
  }
  return rings;
}

export interface PlanInput {
  reminders: FullReminder[];
  todos?: FullReminder[];
  dailyAt?: string | null;
}

/**
 * Plan of all rings together: reminders, deadlines, keep-reminding and the
 * daily to-do line. At most maxTotal rings (nearest first) so the app stays
 * under Android's alarm limit.
 */
export function planAllRings(input: PlanInput, now: Date, options: PlanOptions = {}): PlannedRing[] {
  const maxTotal = Math.max(0, options.maxTotal ?? MAX_REPEATING_TOTAL);
  const horizonDays = options.horizonDays ?? DEFAULT_HORIZON_DAYS;
  const maxPerDay = options.maxPerDay ?? MAX_RINGS_PER_DAY;
  const reminders = (input.reminders ?? []).filter((reminder) => (reminder.kind ?? 'timed') !== 'todo');
  const todoById = new Map<string, FullReminder>();
  for (const todo of [...(input.todos ?? []), ...(input.reminders ?? []).filter((reminder) => reminder.kind === 'todo')]) {
    todoById.set(todo.id, todo);
  }
  const todos = [...todoById.values()];
  const seen = new Set<string>();
  const rings: PlannedRing[] = [];
  const add = (ring: PlannedRing) => {
    if (seen.has(ring.key)) return;
    seen.add(ring.key);
    rings.push(ring);
  };
  for (const reminder of reminders) {
    for (const ring of planReminderRings(reminder, now, { horizonDays, maxPerDay, maxTotal })) add(ring);
  }
  for (const todo of todos) {
    for (const ring of planReminderRings(todo, now, { horizonDays, maxPerDay, maxTotal })) add(ring);
  }
  for (const ring of planTodoDailyLine(todos, input.dailyAt, now, { horizonDays: Math.min(horizonDays, 7) })) add(ring);
  rings.sort((a, b) => a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key));
  return rings.slice(0, maxTotal);
}

/** The next ring of each reminder (all rings sharing one base reminder identifier). */
export function nextRingByIdentifier(rings: PlannedRing[]): PlannedRing[] {
  const byId = new Map<string, PlannedRing>();
  for (const ring of rings) {
    const base = ring.kind === 'todo_daily' ? 'todo:daily' : `rem:${ring.reminderId ?? ring.identifier}`;
    const current = byId.get(base);
    if (!current || ring.at.getTime() < current.at.getTime()) byId.set(base, ring);
  }
  const result = [...byId.values()];
  result.sort((a, b) => a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key));
  return result;
}

/** Short text of what repeats and whether it keeps reminding, for a row. */
export function describeReminder(reminder: FullReminder): string {
  const parts: string[] = [];
  if ((reminder.kind ?? 'timed') === 'todo') {
    if (reminder.due) parts.push(`Due ${reminder.due}`);
    if (reminder.againEvery) parts.push(describeAgain(reminder));
    return parts.join(' · ');
  }
  const date = parseDateParts(reminder.date);
  const time = parseTimeParts(reminder.time);
  const repeat = reminder.repeat ?? 'none';
  const timeText = reminder.time ?? '';
  if (repeat === 'daily') parts.push(`Every day at ${timeText}`);
  else if (repeat === 'weekly') {
    const names = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const days = [...new Set(reminder.days ?? [])].sort((a, b) => a - b).map((day) => names[day] ?? '').filter(Boolean);
    parts.push(days.length ? `${days.join(', ')} at ${timeText}` : `Every week at ${timeText}`);
  } else if (repeat === 'monthly') parts.push(`Day ${date?.day ?? 1} of each month at ${timeText}`);
  else if (date && time) parts.push(`${date.year}-${pad2(date.month)}-${pad2(date.day)} at ${timeText}`);
  if (reminder.againEvery) parts.push(describeAgain(reminder));
  return parts.join(' · ');
}

export function describeAgain(reminder: FullReminder): string {
  if (!reminder.againEvery) return '';
  const every = reminder.againEvery;
  const text = every === 60 ? 'Every hour' : every % 60 === 0 ? `Every ${every / 60} hours` : `Every ${every} minutes`;
  const until = reminder.againUntil ?? DEFAULT_AGAIN_UNTIL;
  return `${text} until ${until}`;
}

export interface TodoGroups {
  today: FullReminder[];
  later: FullReminder[];
  noDate: FullReminder[];
  done: FullReminder[];
}

/** Joins the /todos list with the full reminders list by id: an id appears once. */
export function joinReminderLists(todos: FullReminder[], reminders: FullReminder[]): FullReminder[] {
  const byId = new Map<string, FullReminder>();
  for (const reminder of reminders) byId.set(reminder.id, reminder);
  for (const todo of todos) if (!byId.has(todo.id)) byId.set(todo.id, todo);
  return [...byId.values()];
}

export interface TodoSection {
  key: 'today' | 'later' | 'noDate' | 'done';
  title: string;
  data: FullReminder[];
}

/**
 * Sections of the To do screen. The Done section keeps its header while it
 * has rows in the last 30 days, but its rows are included only when doneOpen.
 */
export function buildTodoSections(input: {
  todos: FullReminder[];
  reminders: FullReminder[];
  now: Date;
  doneOpen: boolean;
}): { sections: TodoSection[]; doneCount: number } {
  const all = joinReminderLists(input.todos, input.reminders);
  const openGroups = groupTodos(
    all.filter((item) => (item.state ?? 'open') !== 'done'),
    input.now,
  );
  const doneGroups = groupTodos(all, input.now).done;
  const sections: TodoSection[] = [];
  if (openGroups.today.length) sections.push({ key: 'today', title: 'Today', data: openGroups.today });
  if (openGroups.later.length) sections.push({ key: 'later', title: 'Later', data: openGroups.later });
  if (openGroups.noDate.length) sections.push({ key: 'noDate', title: 'No date', data: openGroups.noDate });
  if (doneGroups.length) {
    sections.push({
      key: 'done',
      title: 'Done · last 30 days',
      data: input.doneOpen ? doneGroups : [],
    });
  }
  return { sections, doneCount: doneGroups.length };
}

/** Groups for the To do screen: Today (late ones first), Later, No date, Done (last 30 days, newest first). */
export function groupTodos(todos: FullReminder[], now: Date): TodoGroups {
  const todayKey = localDateKey(now);
  const today: Array<{ todo: FullReminder; late: boolean }> = [];
  const later: FullReminder[] = [];
  const noDate: FullReminder[] = [];
  const done: Array<{ todo: FullReminder; at: number }> = [];
  const cutoff = now.getTime() - 30 * 86_400_000;
  for (const todo of todos) {
    const state = todo.state ?? 'open';
    if (state === 'done') {
      const doneRaw = todo.doneAt ? Date.parse(todo.doneAt) : NaN;
      const at = Number.isFinite(doneRaw) ? doneRaw : now.getTime();
      if (at >= cutoff) done.push({ todo, at });
      continue;
    }
    const when = (todo.kind ?? 'todo') === 'todo' ? todo.due : todo.date;
    if (when) {
      if ((todo.kind ?? 'todo') !== 'todo' && todo.repeat && todo.repeat !== 'none') {
        // A repeating reminder is due today or later, never late from its first date.
        if (when <= todayKey) today.push({ todo, late: false });
        else later.push(todo);
      } else if (when <= todayKey) {
        today.push({ todo, late: when < todayKey && (todo.kind ?? 'todo') === 'todo' });
      } else {
        later.push(todo);
      }
    } else {
      noDate.push(todo);
    }
  }
  today.sort((a, b) => Number(b.late) - Number(a.late) || String(a.todo.due).localeCompare(String(b.todo.due)));
  later.sort((a, b) => String(a.due).localeCompare(String(b.due)));
  done.sort((a, b) => b.at - a.at);
  return {
    today: today.map((entry) => entry.todo),
    later,
    noDate,
    done: done.map((entry) => entry.todo),
  };
}
