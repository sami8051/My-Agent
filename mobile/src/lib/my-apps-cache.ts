// Offline cache for My apps: list, pages, items, reminders and layout, kept for
// this server address only and deleted on sign-out.

import type {
  MyAppDetail,
  MyAppItem,
  MyAppReminder,
  MyAppSummary,
  MyAppLayoutRecord,
  MyAppLayoutAnswer,
  MyAppsListAnswer,
  MyAppDetailAnswer,
  MyAppItemsAnswer,
  MyAppRemindersAnswer,
} from './my-apps-api.ts';

export interface MyAppsCache {
  baseUrl: string;
  revision: number;
  apps: MyAppSummary[];
  pages: Record<string, MyAppDetail>;
  items: Record<string, MyAppItem[]>;
  reminders: MyAppReminder[];
  /** True once a reminder list was fetched (even an empty one). */
  remindersKnown: boolean;
  layout: MyAppLayoutRecord | null;
  layoutRevision: number;
  savedAt: number;
}

export function emptyMyAppsCache(baseUrl: string): MyAppsCache {
  return {
    baseUrl,
    revision: 0,
    apps: [],
    pages: {},
    items: {},
    reminders: [],
    remindersKnown: false,
    layout: null,
    layoutRevision: 0,
    savedAt: 0,
  };
}

/** Reads a cache file. Returns null for another server address or bad data. */
export function parseMyAppsCache(text: string, baseUrl: string): MyAppsCache | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.baseUrl !== baseUrl) return null;
  if (typeof record.revision !== 'number' || !Number.isFinite(record.revision)) return null;
  const base = emptyMyAppsCache(baseUrl);
  return {
    ...base,
    revision: record.revision,
    apps: Array.isArray(record.apps) ? (record.apps as MyAppSummary[]) : [],
    pages: record.pages && typeof record.pages === 'object' ? (record.pages as Record<string, MyAppDetail>) : {},
    items: record.items && typeof record.items === 'object' ? (record.items as Record<string, MyAppItem[]>) : {},
    reminders: Array.isArray(record.reminders) ? (record.reminders as MyAppReminder[]) : [],
    remindersKnown:
      record.remindersKnown === true || (Array.isArray(record.reminders) && record.reminders.length > 0),
    layout:
      record.layout && typeof record.layout === 'object' ? (record.layout as MyAppLayoutRecord) : null,
    layoutRevision: typeof record.layoutRevision === 'number' ? record.layoutRevision : 0,
    savedAt: typeof record.savedAt === 'number' ? record.savedAt : 0,
  };
}

export function serializeMyAppsCache(cache: MyAppsCache): string {
  return JSON.stringify(cache);
}

export function cacheWithList(cache: MyAppsCache, answer: MyAppsListAnswer): MyAppsCache {
  const known = new Set(answer.apps.map((app) => app.id));
  const pages: Record<string, MyAppDetail> = {};
  for (const [id, page] of Object.entries(cache.pages)) {
    if (known.has(id)) pages[id] = page;
  }
  const items: Record<string, MyAppItem[]> = {};
  for (const [id, list] of Object.entries(cache.items)) {
    if (known.has(id)) items[id] = list;
  }
  return {
    ...cache,
    revision: Math.max(cache.revision, answer.revision),
    apps: answer.apps,
    pages,
    items,
  };
}

export function cacheWithDetail(cache: MyAppsCache, answer: MyAppDetailAnswer): MyAppsCache {
  return {
    ...cache,
    revision: Math.max(cache.revision, answer.revision),
    pages: { ...cache.pages, [answer.app.id]: answer.app },
  };
}

export function cacheWithItems(cache: MyAppsCache, appId: string, answer: MyAppItemsAnswer): MyAppsCache {
  return {
    ...cache,
    revision: Math.max(cache.revision, answer.revision),
    items: { ...cache.items, [appId]: answer.items },
  };
}

export function cacheWithReminders(cache: MyAppsCache, answer: MyAppRemindersAnswer): MyAppsCache {
  return {
    ...cache,
    revision: Math.max(cache.revision, answer.revision),
    reminders: answer.reminders,
    remindersKnown: true,
  };
}

export function cacheWithLayout(cache: MyAppsCache, answer: MyAppLayoutAnswer): MyAppsCache {
  return {
    ...cache,
    layout: answer.layout,
    layoutRevision: answer.revision,
  };
}

export function cacheWithoutApp(cache: MyAppsCache, appId: string): MyAppsCache {
  const pages = { ...cache.pages };
  const items = { ...cache.items };
  delete pages[appId];
  delete items[appId];
  return {
    ...cache,
    apps: cache.apps.filter((app) => app.id !== appId),
    pages,
    items,
    reminders: cache.reminders.filter((reminder) => reminder.appId !== appId),
  };
}
