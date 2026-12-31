// Storage for HTML files opened inside the app.
// The locked sandbox has an opaque origin, so the page gets a small replacement
// for localStorage and sessionStorage. Values are strings only, at most 1 MB a
// file, kept on the phone under the file's own artifact id (never an id from
// the page). localStorage is written at most twice a second and at once when
// the page is left. sessionStorage lives in memory only.

import type { BridgeHandlers } from './my-apps-bridge.ts';

export const MAX_HTML_STORAGE_BYTES = 1024 * 1024;
export const HTML_STORAGE_WRITE_INTERVAL_MS = 500;
export const HTML_STORAGE_QUOTA_MESSAGE = 'The storage is full.';

export type HtmlStorageMap = Record<string, string>;

export type HtmlStorageChange =
  | { op: 'set'; key: string; value: string }
  | { op: 'remove'; key: string }
  | { op: 'clear' };

export type ApplyStorageResult =
  | { ok: true; map: HtmlStorageMap }
  | { ok: false; quota: boolean; error: string };

/** UTF-8 length of one string, counted the same way as the page script. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

/** Size of a stored map: every key and every value in UTF-8 bytes. */
export function htmlStorageByteLength(map: HtmlStorageMap): number {
  let total = 0;
  for (const key of Object.keys(map)) {
    const value = map[key];
    if (typeof value !== 'string') continue;
    total += utf8Length(key) + utf8Length(value);
  }
  return total;
}

/** Applies one change; refuses anything but strings and more than 1 MB. */
export function applyHtmlStorageChange(map: HtmlStorageMap, change: HtmlStorageChange): ApplyStorageResult {
  if (!change || typeof change !== 'object') {
    return { ok: false, quota: false, error: 'The storage change is not valid.' };
  }
  if (change.op === 'clear') return { ok: true, map: {} };
  if (change.op === 'remove') {
    if (typeof change.key !== 'string') {
      return { ok: false, quota: false, error: 'The storage key must be text.' };
    }
    if (!Object.prototype.hasOwnProperty.call(map, change.key)) return { ok: true, map };
    const next: HtmlStorageMap = { ...map };
    delete next[change.key];
    return { ok: true, map: next };
  }
  if (change.op === 'set') {
    if (typeof change.key !== 'string' || typeof change.value !== 'string') {
      return { ok: false, quota: false, error: 'Storage keys and values must be text.' };
    }
    const next: HtmlStorageMap = { ...map, [change.key]: change.value };
    if (htmlStorageByteLength(next) > MAX_HTML_STORAGE_BYTES) {
      return { ok: false, quota: true, error: HTML_STORAGE_QUOTA_MESSAGE };
    }
    return { ok: true, map: next };
  }
  return { ok: false, quota: false, error: 'The storage change is not valid.' };
}

export interface HtmlStorageWriterOptions {
  save: (map: HtmlStorageMap) => void | Promise<void>;
  now?: () => number;
  setTimer?: (callback: () => void, milliseconds: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  intervalMs?: number;
}

export interface HtmlStorageWriter {
  /** Keeps the latest values; writes at most twice a second. */
  update: (map: HtmlStorageMap) => void;
  /** Writes the latest values at once (when the page is left). */
  flush: () => Promise<void>;
  isDirty: () => boolean;
}

/** Throttles writes to at most two a second; flush writes at once. */
export function createHtmlStorageWriter(options: HtmlStorageWriterOptions): HtmlStorageWriter {
  const intervalMs = options.intervalMs ?? HTML_STORAGE_WRITE_INTERVAL_MS;
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
  const clearTimer = options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let latest: HtmlStorageMap = {};
  let dirty = false;
  let lastWrite = Number.NEGATIVE_INFINITY;
  let timer: unknown = null;
  let chain: Promise<void> = Promise.resolve();

  const persist = (): Promise<void> => {
    dirty = false;
    lastWrite = now();
    const snapshot = latest;
    try {
      const result = options.save(snapshot);
      chain = Promise.resolve(result).then(
        () => undefined,
        () => undefined,
      );
    } catch {
      chain = Promise.resolve();
    }
    return chain;
  };

  const schedule = () => {
    if (timer !== null) return;
    const elapsed = now() - lastWrite;
    if (elapsed >= intervalMs) {
      void persist();
      return;
    }
    timer = setTimer(() => {
      timer = null;
      if (dirty) void persist();
    }, intervalMs - elapsed);
  };

  return {
    update(map: HtmlStorageMap) {
      latest = { ...map };
      dirty = true;
      schedule();
    },
    flush(): Promise<void> {
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
      if (dirty) return persist();
      return chain;
    },
    isDirty() {
      return dirty;
    },
  };
}

export interface HtmlStorageOptions {
  /** From the app's own route, never from the page. */
  artifactId: string;
  initial: HtmlStorageMap;
  save: (map: HtmlStorageMap) => void | Promise<void>;
  now?: () => number;
  setTimer?: (callback: () => void, milliseconds: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  intervalMs?: number;
}

export type HtmlStorageBridgeHandlers = Required<
  Pick<
    BridgeHandlers,
    'storageSet' | 'storageRemove' | 'storageClear' | 'storageBegin' | 'storageChunk' | 'storageEnd'
  >
>;

export interface HtmlStorageSession {
  readonly artifactId: string;
  handlers: HtmlStorageBridgeHandlers;
  current: () => HtmlStorageMap;
  flush: () => Promise<void>;
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;

/**
 * Keeps one file's stored values in memory and writes them through the writer.
 * The handlers take no file id: the session's own artifactId is the only key.
 */
export function createHtmlStorageSession(options: HtmlStorageOptions): HtmlStorageSession {
  let map: HtmlStorageMap = {};
  for (const key of Object.keys(options.initial ?? {})) {
    const value = options.initial[key];
    if (typeof value === 'string') map[key] = value;
  }
  const writer = createHtmlStorageWriter({
    save: options.save,
    now: options.now,
    setTimer: options.setTimer,
    clearTimer: options.clearTimer,
    intervalMs: options.intervalMs,
  });
  const buffers = new Map<string, { key: string; parts: string[]; bytes: number }>();

  const apply = (change: HtmlStorageChange) => {
    const result = applyHtmlStorageChange(map, change);
    if (!result.ok) throw new Error(result.error);
    map = result.map;
    writer.update(map);
  };

  const checkKey = (key: unknown): string => {
    if (typeof key !== 'string') throw new Error('The storage key must be text.');
    return key;
  };

  const handlers: HtmlStorageBridgeHandlers = {
    storageSet: async (key: string, value: string) => {
      if (typeof value !== 'string') throw new Error('Storage keys and values must be text.');
      apply({ op: 'set', key: checkKey(key), value });
      return true;
    },
    storageRemove: async (key: string) => {
      apply({ op: 'remove', key: checkKey(key) });
      return true;
    },
    storageClear: async () => {
      apply({ op: 'clear' });
      return true;
    },
    storageBegin: async (key: string, token: string) => {
      if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
        throw new Error('The storage write is not valid.');
      }
      const checkedKey = checkKey(key);
      buffers.set(token, { key: checkedKey, parts: [], bytes: 0 });
      return true;
    },
    storageChunk: async (token: string, data: string) => {
      if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
        throw new Error('The storage write is not valid.');
      }
      if (typeof data !== 'string') throw new Error('Storage keys and values must be text.');
      const buffer = buffers.get(token);
      if (!buffer) throw new Error('The storage write is not open.');
      const nextBytes = utf8Length(buffer.key) + buffer.bytes + utf8Length(data);
      if (nextBytes > MAX_HTML_STORAGE_BYTES) {
        buffers.delete(token);
        throw new Error(HTML_STORAGE_QUOTA_MESSAGE);
      }
      buffer.parts.push(data);
      buffer.bytes += utf8Length(data);
      return true;
    },
    storageEnd: async (token: string) => {
      if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
        throw new Error('The storage write is not valid.');
      }
      const buffer = buffers.get(token);
      if (!buffer) throw new Error('The storage write is not open.');
      const value = buffer.parts.join('');
      buffers.delete(token);
      apply({ op: 'set', key: buffer.key, value });
      return true;
    },
  };

  return {
    artifactId: options.artifactId,
    handlers,
    current: () => ({ ...map }),
    flush: () => writer.flush(),
  };
}
