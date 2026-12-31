// Reading My apps answers and turning their errors into clear text.
// The service lives at <server>/my-apps/api/... and uses the same access key
// as Nod. A 401 here never signs the owner out of My Agent.

import type { Appears } from './my-apps-layout.ts';

export const MY_APPS_PREFIX = '/my-apps';
export const MY_APPS_API = '/my-apps/api';

export const NOT_SET_UP_MESSAGE =
  'My apps is not set up on this PC yet. Open "Start My Agent" on your PC once. If the phone uses a local address, open My Agent on your PC, go to Phones and tap Add phone.';
export const WRONG_MY_APPS_KEY_MESSAGE =
  'My apps does not know this phone\'s access key yet. Start My Agent on your PC again so My apps can use the key.';
export const MY_APPS_CHANGED_MESSAGE = 'My apps changed somewhere else. Reload and try again.';
export const APP_DELETED_MESSAGE = 'This app was deleted on your PC.';

export type Repeat = 'none' | 'daily' | 'weekly' | 'monthly';

export interface MyAppSummary {
  id: string;
  name: string;
  icon: string;
  description: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  itemCount: number;
  appears: Appears | null;
  refreshedAt: string | null;
  lastChange?: 'created' | 'updated';
}

export interface MyAppAction {
  id: string;
  label: string;
  prompt: string;
}

export interface MyAppDetail extends MyAppSummary {
  html: string;
  actions: MyAppAction[];
}

export interface MyAppItem {
  id: string;
  collection: string;
  createdAt: string;
  updatedAt: string;
  [key: string]: unknown;
}

export interface MyAppReminder {
  id: string;
  appId: string | null;
  text: string;
  date: string;
  time: string;
  repeat: Repeat;
  days?: number[];
  appName?: string;
  appIcon?: string;
}

export interface MyAppLayoutRecord {
  tabs: string[];
  hidden: string[];
}

export interface MyAppLayoutAnswer {
  revision: number;
  layout: MyAppLayoutRecord;
}

export interface MyAppsListAnswer {
  revision: number;
  apps: MyAppSummary[];
}

export interface MyAppDetailAnswer {
  revision: number;
  app: MyAppDetail;
}

export interface MyAppItemsAnswer {
  revision: number;
  items: MyAppItem[];
}

export interface MyAppRemindersAnswer {
  revision: number;
  reminders: MyAppReminder[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function number(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function parseAppears(value: unknown): Appears | null {
  if (!isRecord(value)) return null;
  const days = Array.isArray(value.days)
    ? value.days.filter((day): day is number => typeof day === 'number' && Number.isInteger(day) && day >= 1 && day <= 7)
    : [];
  const from = typeof value.from === 'string' ? value.from : undefined;
  const to = typeof value.to === 'string' ? value.to : undefined;
  if (days.length === 0) return null;
  if ((from === undefined) !== (to === undefined)) return null;
  return from !== undefined && to !== undefined ? { days, from, to } : { days };
}

function parseAction(value: unknown): MyAppAction | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  const label = text(value.label);
  const prompt = text(value.prompt);
  if (!id || !label || !prompt) return null;
  return { id, label, prompt };
}

function parseSummary(value: unknown): MyAppSummary | null {
  if (!isRecord(value)) return null;
  const id = text(value.id);
  if (!id) return null;
  return {
    id,
    name: text(value.name, 'App'),
    icon: text(value.icon, '📱'),
    description: text(value.description),
    version: number(value.version, 1),
    createdAt: text(value.createdAt),
    updatedAt: text(value.updatedAt),
    itemCount: number(value.itemCount, 0),
    appears: parseAppears(value.appears),
    refreshedAt: typeof value.refreshedAt === 'string' ? value.refreshedAt : null,
    ...(value.lastChange === 'created' || value.lastChange === 'updated'
      ? { lastChange: value.lastChange }
      : {}),
  };
}

export function parseMyAppsList(raw: unknown): MyAppsListAnswer | null {
  if (!isRecord(raw) || !Array.isArray(raw.apps)) return null;
  const apps: MyAppSummary[] = [];
  for (const entry of raw.apps) {
    const app = parseSummary(entry);
    if (app) apps.push(app);
  }
  return { revision: number(raw.revision, 0), apps };
}

export function parseMyAppDetail(raw: unknown): MyAppDetailAnswer | null {
  if (!isRecord(raw)) return null;
  const appRaw = raw.app ?? raw;
  if (!isRecord(appRaw)) return null;
  const summary = parseSummary(appRaw);
  if (!summary) return null;
  const html = text(appRaw.html);
  if (!html) return null;
  const actions = Array.isArray(appRaw.actions)
    ? appRaw.actions.map(parseAction).filter((entry): entry is MyAppAction => entry !== null)
    : [];
  return {
    revision: number(raw.revision ?? appRaw.revision, 0),
    app: { ...summary, html, actions },
  };
}

export function parseMyAppItems(raw: unknown): MyAppItemsAnswer | null {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return null;
  const items: MyAppItem[] = [];
  for (const entry of raw.items) {
    if (!isRecord(entry)) continue;
    const id = text(entry.id);
    const collection = text(entry.collection);
    if (!id || !collection) continue;
    items.push({
      ...entry,
      id,
      collection,
      createdAt: text(entry.createdAt),
      updatedAt: text(entry.updatedAt),
    });
  }
  return { revision: number(raw.revision, 0), items };
}

export function parseMyAppsChanges(raw: unknown): number | null {
  if (!isRecord(raw) || typeof raw.revision !== 'number' || !Number.isFinite(raw.revision)) return null;
  return raw.revision;
}

export function parseMyAppReminders(raw: unknown): MyAppRemindersAnswer | null {
  if (!isRecord(raw) || !Array.isArray(raw.reminders)) return null;
  const reminders: MyAppReminder[] = [];
  for (const entry of raw.reminders) {
    if (!isRecord(entry)) continue;
    const id = text(entry.id);
    const date = text(entry.date);
    const time = text(entry.time);
    if (!id || !date || !time) continue;
    const repeatRaw = text(entry.repeat, 'none');
    const repeat: Repeat =
      repeatRaw === 'daily' || repeatRaw === 'weekly' || repeatRaw === 'monthly' ? repeatRaw : 'none';
    const days = Array.isArray(entry.days)
      ? entry.days.filter((day): day is number => typeof day === 'number' && Number.isInteger(day) && day >= 1 && day <= 7)
      : undefined;
    reminders.push({
      id,
      appId: typeof entry.appId === 'string' && entry.appId ? entry.appId : null,
      text: text(entry.text),
      date,
      time,
      repeat,
      ...(repeat === 'weekly' && days ? { days } : {}),
      ...(typeof entry.appName === 'string' ? { appName: entry.appName } : {}),
      ...(typeof entry.appIcon === 'string' ? { appIcon: entry.appIcon } : {}),
    });
  }
  return { revision: number(raw.revision, 0), reminders };
}

/**
 * The real service answers flat: { revision, tabs, hidden }. Older mock data
 * and answers wrapped the lists in `layout`; both forms are read.
 */
export function parseMyAppsLayout(raw: unknown): MyAppLayoutAnswer | null {
  if (!isRecord(raw)) return null;
  const nested = isRecord(raw.layout) ? raw.layout : null;
  const layout = nested ?? (Array.isArray(raw.tabs) || Array.isArray(raw.hidden) ? raw : null);
  if (!layout) return null;
  const tabs = Array.isArray(layout.tabs) ? layout.tabs.filter((tab): tab is string => typeof tab === 'string') : [];
  const hidden = Array.isArray(layout.hidden)
    ? layout.hidden.filter((id): id is string => typeof id === 'string')
    : [];
  return { revision: number(raw.revision, 0), layout: { tabs, hidden } };
}

/** True when the long poll returned a revision that differs from ours (higher or lower). */
export function revisionChanged(next: number | null, since: number): boolean {
  return next !== null && Number.isFinite(next) && Number.isFinite(since) && next !== since;
}

export function isHtmlAnswer(body: string | undefined, contentType?: string | null): boolean {
  if (contentType && contentType.toLowerCase().includes('text/html')) return true;
  const trimmed = (body ?? '').trimStart();
  return trimmed.startsWith('<') && /<\/?[a-z][\s\S]*>/i.test(trimmed.slice(0, 200));
}

export interface MyAppsFailure {
  kind: 'wrong_key' | 'not_set_up' | 'http';
  message: string;
}

/** Maps an HTTP failure from My apps to the wording the owner should see. */
export function classifyMyAppsFailure(
  status: number | null,
  body?: string,
  contentType?: string | null,
): MyAppsFailure {
  if (status === 401) return { kind: 'wrong_key', message: WRONG_MY_APPS_KEY_MESSAGE };
  if (status === 404 || status === 502 || status === 503 || status === 504) {
    return { kind: 'not_set_up', message: NOT_SET_UP_MESSAGE };
  }
  if (isHtmlAnswer(body, contentType)) return { kind: 'not_set_up', message: NOT_SET_UP_MESSAGE };
  if (body) {
    try {
      const parsed = JSON.parse(body) as { error?: unknown };
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return { kind: 'http', message: parsed.error.trim() };
      }
    } catch {
      // Not a JSON error body.
    }
  }
  return { kind: 'http', message: `My apps answered with ${status ?? 'no answer'}. Try again.` };
}

export function isNotSetUpFailure(failure: MyAppsFailure): boolean {
  return failure.kind === 'not_set_up' || failure.kind === 'wrong_key';
}

/** True when two action lists have the same order, ids, labels and prompts. */
export function sameActions(a: MyAppAction[], b: MyAppAction[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((entry, index) => {
    const other = b[index];
    return Boolean(other && entry.id === other.id && entry.label === other.label && entry.prompt === other.prompt);
  });
}

/** Fields of an app page that change without a new HTML version. */
export function detailMetadataChanged(current: MyAppDetail, next: MyAppDetail): boolean {
  return (
    next.refreshedAt !== current.refreshedAt ||
    next.name !== current.name ||
    next.icon !== current.icon ||
    next.description !== current.description ||
    !sameActions(current.actions, next.actions)
  );
}

export interface LiveViewState {
  readOnly: boolean;
  error: string | null;
}

/** After a live refresh worked, the screen is online again: not read only and no error. */
export function afterLiveSuccess(state: LiveViewState): LiveViewState {
  if (!state.readOnly && state.error === null) return state;
  return { readOnly: false, error: null };
}

/** Base64 for raw bytes, without Buffer (used for pictures in messages). */
export function bytesToBase64(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let output = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const triple = (a << 16) | (b << 8) | c;
    output += alphabet[(triple >> 18) & 63];
    output += alphabet[(triple >> 12) & 63];
    output += i + 1 < bytes.length ? alphabet[(triple >> 6) & 63] : '=';
    output += i + 2 < bytes.length ? alphabet[triple & 63] : '=';
  }
  return output;
}

/** Raw bytes from base64, without Buffer (used for picked pictures). */
export function base64ToBytes(base64: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const clean = base64.replace(/[^A-Za-z0-9+/]/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const ch0 = clean[i] ?? '';
    const ch1 = clean[i + 1] ?? '';
    const ch2 = clean[i + 2] ?? '';
    const ch3 = clean[i + 3] ?? '';
    const c0 = ch0 ? alphabet.indexOf(ch0) : -1;
    const c1 = ch1 ? alphabet.indexOf(ch1) : -1;
    const c2 = ch2 ? alphabet.indexOf(ch2) : -1;
    const c3 = ch3 ? alphabet.indexOf(ch3) : -1;
    if (c0 < 0 || c1 < 0) break;
    const triple = (c0 << 18) | (c1 << 12) | ((c2 < 0 ? 0 : c2) << 6) | (c3 < 0 ? 0 : c3);
    bytes.push((triple >> 16) & 255);
    if (c2 >= 0) bytes.push((triple >> 8) & 255);
    if (c3 >= 0) bytes.push(triple & 255);
  }
  return new Uint8Array(bytes);
}

export function pictureIdFromReference(reference: string): string | null {
  const match = /^picture:([0-9a-f-]{36})$/i.exec(reference.trim());
  return match ? (match[1] ?? null) : null;
}
