// Layout and appearing rules from SPEC-2.md.
// One record for the store: tabs (0 to 12 entries in order) and hidden app ids.
// The phone shows Chat, Tasks, Library and then apps the owner put in the bar,
// at most five entries together (TASK-18A 1). Goals is no longer a tab: it is
// a page in "More" of the side menu.

export type BuiltinEntry = 'library' | 'todo';
export type LayoutEntry = BuiltinEntry | `app:${string}`;
/** Entries the server of today still demands in the saved layout. Never shown. */
export type LegacyBuiltinEntry = 'feed' | 'ideas';
/** Pages that used to live in the bottom bar and now live in "More". */
export const REMOVED_BAR_ENTRIES = ['goals'] as const;

export interface MyAppLayout {
  tabs: LayoutEntry[];
  hidden: string[];
}

export interface Appears {
  days: number[];
  from?: string;
  to?: string;
}

/** Order of the built-in bar entries: Tasks, then Library. */
export const BUILTIN_ENTRIES: readonly BuiltinEntry[] = ['todo', 'library'];
export const LEGACY_ENTRIES: readonly LegacyBuiltinEntry[] = ['feed', 'ideas'];
export const MAX_TABS = 12;
/** Chat is always first; up to four tab entries stand beside it (five together). */
export const MAX_VISIBLE_TABS = 4;
export const DEFAULT_LAYOUT: MyAppLayout = {
  tabs: ['todo', 'library'],
  hidden: [],
};

export const BUILTIN_LABELS: Record<BuiltinEntry, string> = {
  library: 'Library',
  todo: 'Tasks',
};

export const BUILTIN_HREFS: Record<BuiltinEntry, '/library' | '/todo'> = {
  library: '/library',
  todo: '/todo',
};

/**
 * One-way migration of stored tabs: feed, ideas and goals are removed, the
 * other entries keep their order, and a layout without Tasks gets Tasks at the
 * end while there is room. Running it again on the saved result changes nothing.
 */
export function migrateStoredTabs(tabs: readonly LayoutEntry[]): LayoutEntry[] {
  const removed: readonly string[] = [...LEGACY_ENTRIES, ...REMOVED_BAR_ENTRIES];
  const kept = tabs.filter((entry) => !removed.includes(entry));
  if (kept.includes('todo')) return kept;
  if (kept.length >= MAX_TABS) return kept;
  return [...kept, 'todo'];
}

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const UUID_SUFFIX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isBuiltinEntry(value: string): value is BuiltinEntry {
  return (BUILTIN_ENTRIES as readonly string[]).includes(value);
}

export function isAppEntry(value: string): value is `app:${string}` {
  return value.startsWith('app:') && UUID_SUFFIX.test(value.slice(4));
}

export function isValidEntry(value: unknown): value is LayoutEntry {
  return typeof value === 'string' && (isBuiltinEntry(value) || isAppEntry(value));
}

/** Cleans a layout record: valid entries only, no duplicates, at most 12 tabs, no app in both lists. */
export function sanitizeLayout(raw: unknown): MyAppLayout {
  if (!raw || typeof raw !== 'object') return { tabs: [...DEFAULT_LAYOUT.tabs], hidden: [] };
  const record = raw as { tabs?: unknown; hidden?: unknown };
  // A record without a usable tabs list falls back to the default layout.
  if (!Array.isArray(record.tabs)) return { tabs: [...DEFAULT_LAYOUT.tabs], hidden: [] };
  const tabs: LayoutEntry[] = [];
  for (const entry of record.tabs) {
    if (!isValidEntry(entry)) continue;
    if (tabs.includes(entry)) continue;
    if (tabs.length >= MAX_TABS) break;
    tabs.push(entry);
  }
  const hidden: string[] = [];
  if (Array.isArray(record.hidden)) {
    for (const id of record.hidden) {
      if (typeof id !== 'string' || !UUID_SUFFIX.test(id)) continue;
      if (hidden.includes(id)) continue;
      if (tabs.includes(`app:${id}`)) continue;
      hidden.push(id);
    }
  }
  return { tabs: migrateStoredTabs(tabs), hidden };
}

/** Built-in entries the real service of today still demands in the saved layout. */
const SERVER_BUILTINS = ['feed', 'todo', 'ideas', 'goals', 'library'] as const;

/**
 * The flat record sent to PUT /my-apps/api/layout?builtins=2. The service
 * demands every built-in entry once, so the old ones it still keeps go at the
 * end without ever being shown. The service allows 12 entries beside `todo`.
 */
export function layoutForServer(layout: MyAppLayout): { tabs: string[]; hidden: string[] } {
  const clean = sanitizeLayout(layout);
  const present: readonly string[] = clean.tabs;
  const missing: string[] = SERVER_BUILTINS.filter((entry) => !present.includes(entry));
  const room = Math.max(0, MAX_TABS + 1 - missing.length);
  const tabs = clean.tabs.slice(0, room);
  return { tabs: [...tabs, ...missing], hidden: clean.hidden };
}

export function isValidTime(value: unknown): value is string {
  return typeof value === 'string' && TIME_PATTERN.test(value);
}

function minutesOf(time: string): number {
  const match = TIME_PATTERN.exec(time);
  if (!match) return 0;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Monday is 1 and Sunday is 7. */
export function isoDayOfWeek(date: Date): number {
  const day = date.getDay();
  return day === 0 ? 7 : day;
}

/**
 * True when the app appears at the phone's local time.
 * A null/undefined `appears` means always. `from` and `to` may pass midnight:
 * the part after midnight belongs to the day it started.
 */
export function isAppearing(appears: Appears | null | undefined, now: Date): boolean {
  if (!appears) return true;
  const days = appears.days.filter((day) => Number.isInteger(day) && day >= 1 && day <= 7);
  if (days.length === 0) return false;
  const hasWindow = isValidTime(appears.from) && isValidTime(appears.to);
  if (!hasWindow) return days.includes(isoDayOfWeek(now));
  const from = minutesOf(appears.from as string);
  const to = minutesOf(appears.to as string);
  const minute = now.getHours() * 60 + now.getMinutes();
  if (from === to) return false;
  if (from < to) {
    return minute >= from && minute < to && days.includes(isoDayOfWeek(now));
  }
  // Crosses midnight: minutes after `from` belong to today, minutes before `to` to yesterday.
  if (minute >= from) return days.includes(isoDayOfWeek(now));
  if (minute < to) {
    const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    return days.includes(isoDayOfWeek(yesterday));
  }
  return false;
}

export interface LayoutAppInfo {
  id: string;
  name: string;
  icon: string;
  appears: Appears | null;
}

export interface ResolvedLayout {
  /**
   * Bar entries beside Chat: Tasks, Library, then apps the owner put there,
   * at most four, after the appearing rule.
   */
  visibleTabs: LayoutEntry[];
  /** Built-in screens not in `visibleTabs`, shown in the menu. */
  menuBuiltins: BuiltinEntry[];
  /** Apps neither in `visibleTabs` nor hidden that appear now, shown in the menu. */
  menuApps: LayoutAppInfo[];
}

/** Decides what shows in the bottom bar now and what goes in the menu. */
export function resolveLayout(layout: MyAppLayout, apps: LayoutAppInfo[], now: Date): ResolvedLayout {
  const clean = sanitizeLayout(layout);
  const appsById = new Map(apps.map((app) => [app.id, app]));
  const appears = (entry: LayoutEntry): boolean => {
    if (isBuiltinEntry(entry)) return true;
    const app = appsById.get(entry.slice(4));
    return Boolean(app && isAppearing(app.appears, now));
  };
  const present = clean.tabs.filter(appears);
  const builtins = BUILTIN_ENTRIES.filter((entry) => present.includes(entry));
  const appEntries = present.filter((entry): entry is `app:${string}` => entry.startsWith('app:'));
  const visibleTabs = [...builtins, ...appEntries].slice(0, MAX_VISIBLE_TABS);
  const menuBuiltins = BUILTIN_ENTRIES.filter((entry) => !visibleTabs.includes(entry));
  const visibleAppIds = new Set(
    visibleTabs.filter((entry): entry is `app:${string}` => entry.startsWith('app:')).map((entry) => entry.slice(4)),
  );
  const hidden = new Set(clean.hidden);
  const menuApps = apps.filter(
    (app) => !visibleAppIds.has(app.id) && !hidden.has(app.id) && isAppearing(app.appears, now),
  );
  return { visibleTabs, menuBuiltins, menuApps };
}

/**
 * Tab rows of the side menu in the same order as the bottom bar (TASK-18B 14):
 * Tasks, Library, then apps in their stored order. Goals and legacy entries
 * are already removed by the migration.
 */
export function barOrderTabs(tabs: readonly LayoutEntry[]): LayoutEntry[] {
  const clean = migrateStoredTabs(tabs.filter(isValidEntry));
  const builtins = BUILTIN_ENTRIES.filter((entry) => clean.includes(entry));
  const apps = clean.filter((entry) => !isBuiltinEntry(entry));
  return [...builtins, ...apps];
}

const DAY_NAMES = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Short text for the times an app appears, used in My apps. */
export function appearsLabel(appears: Appears | null | undefined): string {
  if (!appears) return 'Always';
  const days = [...new Set(appears.days.filter((day) => day >= 1 && day <= 7))].sort((a, b) => a - b);
  if (days.length === 0) return 'Never';
  let dayText: string;
  if (days.length === 7) dayText = 'Every day';
  else if (days.join(',') === '1,2,3,4,5') dayText = 'Mon–Fri';
  else if (days.join(',') === '6,7') dayText = 'Sat–Sun';
  else dayText = days.map((day) => DAY_NAMES[day] ?? '').join(', ');
  if (!isValidTime(appears.from) || !isValidTime(appears.to)) return dayText;
  return `${dayText}, ${appears.from}–${appears.to}`;
}
