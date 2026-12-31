// Time lines between chat messages (TASK-19A 3): one small centred line before
// the first message and after a gap of an hour or a new local day. The clock
// follows the phone's own 12 or 24 hour setting. Pure, so Node tests can check it.

export type HourCycle = 'h12' | 'h23';

/** Time line appears after a gap of at least one hour. */
export const TIME_LINE_GAP_MS = 3_600_000;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** The phone's own 12 or 24 hour setting, read from the system locale. */
export function deviceHourCycle(): HourCycle {
  try {
    const options = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions() as {
      hourCycle?: string;
      hour12?: boolean;
    };
    if (options.hourCycle === 'h11' || options.hourCycle === 'h12') return 'h12';
    if (options.hourCycle === 'h23' || options.hourCycle === 'h24') return 'h23';
    if (typeof options.hour12 === 'boolean') return options.hour12 ? 'h12' : 'h23';
  } catch {
    // Fall through to the 24 hour clock.
  }
  return 'h23';
}

function toDate(value: number | string | Date | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "8:30" in the 24 hour clock, "8:30 AM" in the 12 hour clock. */
export function clockWithCycle(value: number | string | Date, cycle: HourCycle): string {
  const date = toDate(value);
  if (!date) return '';
  const minutes = String(date.getMinutes()).padStart(2, '0');
  if (cycle === 'h12') {
    const raw = date.getHours() % 12;
    const hour = raw === 0 ? 12 : raw;
    return `${hour}:${minutes} ${date.getHours() < 12 ? 'AM' : 'PM'}`;
  }
  return `${date.getHours()}:${minutes}`;
}

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Whole local days between two moments (a - b), ignoring the time of day. */
function localDayDiff(a: Date, b: Date): number {
  const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((utcA - utcB) / 86_400_000);
}

/** "Today, 8:30", "Yesterday, 21:10", "Mon 28 Dec, 9:05" (with the year when different). */
export function timeLineLabel(value: number | string | Date, now: Date, cycle: HourCycle = 'h23'): string {
  const date = toDate(value);
  if (!date) return '';
  const clock = clockWithCycle(date, cycle);
  const diff = localDayDiff(now, date);
  if (diff === 0) return `Today, ${clock}`;
  if (diff === 1) return `Yesterday, ${clock}`;
  const weekday = WEEKDAYS[date.getDay()] ?? '';
  const month = MONTHS[date.getMonth()] ?? '';
  const year = date.getFullYear() !== now.getFullYear() ? ` ${date.getFullYear()}` : '';
  return `${weekday} ${date.getDate()} ${month}${year}, ${clock}`;
}

/** True before the first message and after a gap of an hour or on a new local day. */
export function shouldShowTimeLine(prevTime: number | null, time: number, now: Date): boolean {
  if (!Number.isFinite(time)) return false;
  if (prevTime === null || !Number.isFinite(prevTime)) return true;
  if (time - prevTime >= TIME_LINE_GAP_MS) return true;
  if (time < prevTime) return true;
  return localDayKey(new Date(prevTime)) !== localDayKey(new Date(time));
}

export interface TimeLineItem {
  key: string;
  at: string | number | null | undefined;
}

/**
 * Which rows get a time line above them, and its text. Rows with no usable
 * time are skipped and do not reset the previous message time.
 */
export function chatTimeLines(
  items: ReadonlyArray<TimeLineItem>,
  now: Date,
  cycle: HourCycle = 'h23',
): Record<string, string> {
  const result: Record<string, string> = {};
  let previous: number | null = null;
  for (const item of items) {
    const date = toDate(item.at ?? null);
    if (!date) continue;
    const time = date.getTime();
    if (shouldShowTimeLine(previous, time, now)) {
      result[item.key] = timeLineLabel(time, now, cycle);
    }
    previous = time;
  }
  return result;
}

/** Exact time for the long press menu: "Mon 28 Dec 2026, 9:05". */
export function exactMessageTime(value: number | string | Date, cycle: HourCycle = 'h23'): string {
  const date = toDate(value);
  if (!date) return '';
  const weekday = WEEKDAYS[date.getDay()] ?? '';
  const month = MONTHS[date.getMonth()] ?? '';
  return `${weekday} ${date.getDate()} ${month} ${date.getFullYear()}, ${clockWithCycle(date, cycle)}`;
}

/** Local midnight of a date, kept for callers that group by day. */
export function localStartOfDay(date: Date): number {
  return startOfDay(date);
}
