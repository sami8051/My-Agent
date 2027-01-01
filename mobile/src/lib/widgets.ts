// Home screen widgets (Phone 1.9.2, FEATURES.md #5).
// Pure helpers for the Today list, the My App checklist and widget deep links,
// plus a thin native bridge to the Android WidgetData module. Nothing here
// sends a message or changes the PC on its own: a tick is queued locally and
// flushed later with an explicit API call.

export const MAX_WIDGET_ITEMS = 5;
export const MAX_WIDGET_TEXT = 60;
export const WIDGET_CHOSEN_APP_KEY = 'myagent.widgets.chosenApp.v1';

export type WidgetItemKind = 'reminder' | 'todo' | 'schedule';

export interface TodayWidgetItem {
  id: string;
  title: string;
  time: string;
  kind: WidgetItemKind;
}

export interface WidgetReminderInput {
  id: string;
  text?: string;
  title?: string;
  kind?: string;
  state?: string;
  date?: string | null;
  time?: string | null;
  due?: string | null;
  repeat?: string;
  days?: number[];
  appId?: string | null;
  done?: boolean;
}

export interface WidgetScheduleInput {
  id: string;
  title?: string;
  prompt?: string;
  enabled?: boolean;
  nextRun?: string | null;
  runAt?: string | null;
  kind?: string;
}

export interface MyAppWidgetItemInput {
  id?: unknown;
  text?: unknown;
  title?: unknown;
  name?: unknown;
  done?: unknown;
}

export interface MyAppWidgetItem {
  id: string;
  text: string;
  done: boolean;
}

export interface MyAppWidgetPayload {
  appId: string;
  appName: string;
  items: MyAppWidgetItem[];
}

export interface WidgetTick {
  appId: string;
  itemId: string;
  done: boolean;
}

export type WidgetDeepLink =
  | { route: '/'; focusComposer?: true; startMic?: true }
  | { route: '/todo' }
  | { route: '/my-app/[id]'; id: string };

function cleanText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Cleans text and cuts it to 60 characters or fewer, at a word when possible. */
export function truncateWidgetText(value: unknown): string {
  const clean = cleanText(value);
  if (clean.length <= MAX_WIDGET_TEXT) return clean;
  const cut = clean.slice(0, MAX_WIDGET_TEXT - 1);
  const space = cut.lastIndexOf(' ');
  const base = space >= Math.floor(MAX_WIDGET_TEXT / 2) ? cut.slice(0, space) : cut;
  return `${base.trimEnd()}\u2026`;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

interface DateParts {
  year: number;
  month: number;
  day: number;
}

function parseDateParts(value: unknown): DateParts | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  if (day > new Date(year, month, 0).getDate()) return null;
  return { year, month, day };
}

function parseTimeParts(value: unknown): { hour: number; minute: number } | null {
  if (typeof value !== 'string') return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function atLocal(year: number, monthIndex: number, day: number, hour: number, minute: number): Date {
  return new Date(year, monthIndex, day, hour, minute, 0, 0);
}

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Next ring of a repeating reminder at or after now; null when none remains. */
function nextRepeating(
  base: DateParts,
  time: { hour: number; minute: number },
  repeat: string,
  days: number[] | undefined,
  now: Date,
): Date | null {
  const today = atLocal(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0);
  const baseDay = atLocal(base.year, base.month - 1, base.day, 0, 0);
  const start = baseDay.getTime() > today.getTime() ? baseDay : today;
  if (repeat === 'daily') {
    for (let offset = 0; offset <= 400; offset += 1) {
      const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset);
      const candidate = atLocal(day.getFullYear(), day.getMonth(), day.getDate(), time.hour, time.minute);
      if (candidate.getTime() > now.getTime()) return candidate;
    }
    return null;
  }
  if (repeat === 'weekly') {
    const wantedDays = new Set((days ?? []).filter((value) => Number.isInteger(value) && value >= 1 && value <= 7));
    if (wantedDays.size === 0) {
      const weekday = baseDay.getDay() === 0 ? 7 : baseDay.getDay();
      wantedDays.add(weekday);
    }
    for (let offset = 0; offset <= 400; offset += 1) {
      const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset);
      const isoDay = day.getDay() === 0 ? 7 : day.getDay();
      if (!wantedDays.has(isoDay)) continue;
      const candidate = atLocal(day.getFullYear(), day.getMonth(), day.getDate(), time.hour, time.minute);
      if (candidate.getTime() > now.getTime()) return candidate;
    }
    return null;
  }
  if (repeat === 'monthly') {
    let year = start.getFullYear();
    let monthIndex = start.getMonth();
    for (let step = 0; step <= 24; step += 1) {
      const lastDay = new Date(year, monthIndex + 1, 0).getDate();
      const day = Math.min(base.day, lastDay);
      const candidate = atLocal(year, monthIndex, day, time.hour, time.minute);
      if (candidate.getTime() > now.getTime()) return candidate;
      monthIndex += 1;
      if (monthIndex > 11) {
        monthIndex = 0;
        year += 1;
      }
    }
    return null;
  }
  return null;
}

function nextTimedReminder(reminder: WidgetReminderInput, now: Date): { at: Date; kind: 'reminder' } | null {
  const base = parseDateParts(reminder.date);
  if (!base) return null;
  const time = parseTimeParts(reminder.time) ?? { hour: 9, minute: 0 };
  const first = atLocal(base.year, base.month - 1, base.day, time.hour, time.minute);
  if (first.getTime() > now.getTime()) return { at: first, kind: 'reminder' };
  const repeat = typeof reminder.repeat === 'string' ? reminder.repeat : 'none';
  if (repeat !== 'daily' && repeat !== 'weekly' && repeat !== 'monthly') return null;
  const next = nextRepeating(base, time, repeat, reminder.days, now);
  return next ? { at: next, kind: 'reminder' } : null;
}

function nextTodo(reminder: WidgetReminderInput, now: Date): { at: Date; kind: 'todo'; dateText: string } | null {
  const due = parseDateParts(reminder.due);
  if (!due) return null;
  // A to-do belongs to its whole due day, so it stays visible until that day ends.
  const endOfDay = atLocal(due.year, due.month - 1, due.day, 23, 59);
  if (endOfDay.getTime() <= now.getTime()) return null;
  return {
    at: endOfDay,
    kind: 'todo',
    dateText: `${due.year}-${pad2(due.month)}-${pad2(due.day)}`,
  };
}

function formatWidgetTime(at: Date, now: Date): string {
  const sameDay = localDateKey(at) === localDateKey(now);
  const clock = `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
  return sameDay ? clock : `${localDateKey(at)} ${clock}`;
}

/**
 * Builds the Today widget rows: up to five upcoming reminders, to-dos and
 * schedules, soonest first, with clean titles of 60 characters or fewer.
 * Completed reminders and disabled or past schedules are left out.
 */
export function buildTodayWidgetItems(input: {
  reminders?: readonly WidgetReminderInput[] | null;
  schedules?: readonly WidgetScheduleInput[] | null;
  now?: Date;
}): TodayWidgetItem[] {
  const now = input?.now instanceof Date && !Number.isNaN(input.now.getTime()) ? input.now : new Date();
  const candidates: Array<{ at: Date; item: TodayWidgetItem }> = [];

  for (const reminder of input?.reminders ?? []) {
    if (!reminder || typeof reminder !== 'object') continue;
    const id = cleanText(reminder.id);
    if (!id) continue;
    if (reminder.state === 'done' || reminder.done === true) continue;
    const kind = reminder.kind === 'todo' ? 'todo' : 'reminder';
    const title = truncateWidgetText(
      typeof reminder.text === 'string' && reminder.text.trim()
        ? reminder.text
        : reminder.title,
    );
    if (!title) continue;
    if (kind === 'todo') {
      const todo = nextTodo(reminder, now);
      if (!todo) continue;
      candidates.push({
        at: todo.at,
        item: { id, title, time: todo.dateText, kind: 'todo' },
      });
      continue;
    }
    const timed = nextTimedReminder(reminder, now);
    if (!timed) continue;
    candidates.push({
      at: timed.at,
      item: { id, title, time: formatWidgetTime(timed.at, now), kind: 'reminder' },
    });
  }

  for (const schedule of input?.schedules ?? []) {
    if (!schedule || typeof schedule !== 'object') continue;
    const id = cleanText(schedule.id);
    if (!id) continue;
    if (schedule.enabled === false) continue;
    const rawRun =
      typeof schedule.nextRun === 'string' && schedule.nextRun.trim()
        ? schedule.nextRun
        : typeof schedule.runAt === 'string' && schedule.runAt.trim()
          ? schedule.runAt
          : '';
    if (!rawRun) continue;
    const timestamp = Date.parse(rawRun);
    if (!Number.isFinite(timestamp)) continue;
    const at = new Date(timestamp);
    if (at.getTime() <= now.getTime()) continue;
    const title = truncateWidgetText(
      typeof schedule.title === 'string' && schedule.title.trim()
        ? schedule.title
        : schedule.prompt,
    );
    if (!title) continue;
    candidates.push({
      at,
      item: { id, title, time: formatWidgetTime(at, now), kind: 'schedule' },
    });
  }

  candidates.sort((a, b) => a.at.getTime() - b.at.getTime() || a.item.id.localeCompare(b.item.id));
  return candidates.slice(0, MAX_WIDGET_ITEMS).map((entry) => entry.item);
}

/**
 * Builds the chosen My App widget payload: at most five items with clean text
 * of 60 characters or fewer. Returns null when there is no app.
 */
export function buildMyAppWidgetPayload(
  app: { id?: unknown; name?: unknown } | null | undefined,
  items: readonly MyAppWidgetItemInput[] | null | undefined,
): MyAppWidgetPayload | null {
  if (!app || typeof app !== 'object') return null;
  const appId = cleanText(app.id);
  if (!appId) return null;
  const appName = truncateWidgetText(app.name) || 'My App';
  const result: MyAppWidgetItem[] = [];
  for (const item of items ?? []) {
    if (!item || typeof item !== 'object') continue;
    if (result.length >= MAX_WIDGET_ITEMS) break;
    const id = cleanText(item.id);
    if (!id) continue;
    const source =
      typeof item.text === 'string' && item.text.trim()
        ? item.text
        : typeof item.title === 'string' && item.title.trim()
          ? item.title
          : item.name;
    const text = truncateWidgetText(source);
    if (!text) continue;
    result.push({ id, text, done: item.done === true });
  }
  return { appId, appName, items: result };
}

function decodePart(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}

function queryValue(query: string, name: string): string | null {
  if (!query) return null;
  for (const pair of query.split('&')) {
    if (!pair) continue;
    const index = pair.indexOf('=');
    const key = decodePart(index >= 0 ? pair.slice(0, index) : pair);
    if (key !== name) continue;
    return index >= 0 ? decodePart(pair.slice(index + 1)) : '';
  }
  return null;
}

/**
 * Reads a widget deep link:
 *   myagent://chat?focus=1 -> chat focused on the composer
 *   myagent://chat?mic=1   -> chat focused, microphone ready
 *   myagent://todo         -> Tasks
 *   myagent://my-app/<id>  -> one My App
 */
export function parseWidgetDeepLink(url: unknown): WidgetDeepLink | null {
  if (typeof url !== 'string') return null;
  const raw = url.trim();
  if (!raw) return null;
  const noHash = raw.split('#')[0] ?? raw;
  const qIndex = noHash.indexOf('?');
  const query = qIndex >= 0 ? noHash.slice(qIndex + 1) : '';
  const base = qIndex >= 0 ? noHash.slice(0, qIndex) : noHash;
  let rest = '';
  if (/^myagent:\/\//i.test(base)) {
    rest = base.replace(/^myagent:\/\//i, '');
  } else if (/^myagent:/i.test(base)) {
    rest = base.replace(/^myagent:/i, '');
  } else {
    return null;
  }
  const parts = rest.split('/').filter((part) => part.length > 0);
  const host = (parts[0] ?? '').toLowerCase();
  if (host === 'chat') {
    const mic = queryValue(query, 'mic') === '1';
    const focus = queryValue(query, 'focus') === '1';
    if (mic) return { route: '/', focusComposer: true, startMic: true };
    if (focus) return { route: '/', focusComposer: true };
    return { route: '/' };
  }
  if (host === 'todo') {
    return { route: '/todo' };
  }
  if (host === 'my-app') {
    const rawId = parts.slice(1).join('/');
    if (!rawId) return null;
    const id = decodePart(rawId).trim();
    if (!id) return null;
    return { route: '/my-app/[id]', id };
  }
  return null;
}

// --- Native bridge ---------------------------------------------------------

interface WidgetDataNative {
  updateTodayWidget?: (itemsJson: string) => Promise<unknown>;
  updateMyAppWidget?: (appJson: string) => Promise<unknown>;
  consumePendingTicks?: () => Promise<unknown>;
  clearAllWidgets?: () => Promise<unknown>;
}

function widgetNative(): WidgetDataNative | null {
  try {
    const reactNative = require('react-native') as {
      NativeModules?: { WidgetData?: WidgetDataNative };
    };
    return reactNative?.NativeModules?.WidgetData ?? null;
  } catch {
    return null;
  }
}

export async function syncTodayWidget(items: readonly TodayWidgetItem[]): Promise<void> {
  const native = widgetNative();
  if (!native || typeof native.updateTodayWidget !== 'function') return;
  try {
    const safe = Array.isArray(items) ? items.slice(0, MAX_WIDGET_ITEMS) : [];
    await native.updateTodayWidget(JSON.stringify(safe));
  } catch {
    // A widget update is best effort and never breaks the app.
  }
}

export async function syncMyAppWidget(payload: MyAppWidgetPayload | null): Promise<void> {
  const native = widgetNative();
  if (!native || typeof native.updateMyAppWidget !== 'function') return;
  try {
    await native.updateMyAppWidget(payload ? JSON.stringify(payload) : '');
  } catch {
    // A widget update is best effort and never breaks the app.
  }
}

export async function consumePendingWidgetTicks(): Promise<WidgetTick[]> {
  const native = widgetNative();
  if (!native || typeof native.consumePendingTicks !== 'function') return [];
  try {
    const raw = await native.consumePendingTicks();
    if (!Array.isArray(raw)) return [];
    const result: WidgetTick[] = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue;
      const data = entry as Record<string, unknown>;
      const appId = typeof data.appId === 'string' ? data.appId.trim() : '';
      const itemId = typeof data.itemId === 'string' ? data.itemId.trim() : '';
      if (!appId || !itemId) continue;
      result.push({ appId, itemId, done: data.done === true });
    }
    return result;
  } catch {
    return [];
  }
}

export async function clearAllWidgets(): Promise<void> {
  const native = widgetNative();
  if (!native || typeof native.clearAllWidgets !== 'function') return;
  try {
    await native.clearAllWidgets();
  } catch {
    // Sign-out must continue even if a widget cannot be refreshed.
  }
}

// --- Chosen My App ---------------------------------------------------------

interface SecureStoreLike {
  getItemAsync: (key: string) => Promise<string | null>;
  setItemAsync: (key: string, value: string) => Promise<void>;
  deleteItemAsync: (key: string) => Promise<void>;
}

function secureStore(): SecureStoreLike | null {
  try {
    const mod = require('expo-secure-store') as Partial<SecureStoreLike>;
    if (typeof mod.getItemAsync !== 'function') return null;
    return mod as SecureStoreLike;
  } catch {
    return null;
  }
}

export async function loadChosenWidgetApp(): Promise<string | null> {
  const store = secureStore();
  if (!store) return null;
  try {
    const value = await store.getItemAsync(WIDGET_CHOSEN_APP_KEY);
    const id = typeof value === 'string' ? value.trim() : '';
    return id || null;
  } catch {
    return null;
  }
}

export async function saveChosenWidgetApp(appId: string): Promise<void> {
  const store = secureStore();
  const id = typeof appId === 'string' ? appId.trim() : '';
  if (!store || !id) return;
  try {
    await store.setItemAsync(WIDGET_CHOSEN_APP_KEY, id);
  } catch {
    // The widget falls back to its empty state.
  }
}

export async function clearChosenWidgetApp(): Promise<void> {
  const store = secureStore();
  if (!store) return;
  try {
    await store.deleteItemAsync(WIDGET_CHOSEN_APP_KEY);
  } catch {
    // Best effort.
  }
}
