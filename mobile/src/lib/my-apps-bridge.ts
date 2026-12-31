// Checks and answers bridge messages from a My apps page.
// The page is untrusted: only known methods, small sizes, plain fields and
// the open app's own data are accepted. Every call gets an answer with its id,
// so the page's promise always ends.

export const BRIDGE_METHODS = [
  'items',
  'add',
  'update',
  'remove',
  'info',
  'run',
  'picture',
  'addPicture',
  'open',
  'storageSet',
  'storageRemove',
  'storageClear',
  'storageBegin',
  'storageChunk',
  'storageEnd',
] as const;

export type BridgeMethod = (typeof BRIDGE_METHODS)[number];

export const MAX_BRIDGE_MESSAGE_BYTES = 131072;
export const MAX_FIELDS_BYTES = 16384;
export const MAX_BRIDGE_CALLS = 20;
export const BRIDGE_CALL_TIMEOUT_MS = 20000;

/** The refusal for a second run or open while a sheet is open. */
export const OPEN_QUESTION_MESSAGE = 'Finish the open question first.';

/**
 * True for calls that wait for the owner (a sheet or the picture picker).
 * The 20 second limit must not end them while the sheet or picker is open.
 */
export function bridgeCallWaitsForOwner(method: BridgeMethod): boolean {
  return method === 'run' || method === 'open' || method === 'addPicture';
}

const RESERVED_FIELDS = new Set(['id', 'collection', 'createdAt', 'updatedAt']);
const COLLECTION_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/;
const ACTION_PATTERN = /^[a-z][a-z0-9_-]{0,29}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PICTURE_REFERENCE = /^picture:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STORAGE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
const NOTE_MAX = 300;
const URL_MAX = 2000;

export type Fields = Record<string, unknown>;

export interface BridgeCall {
  id: string | number;
  method: BridgeMethod;
  args: unknown[];
}

export type ParseResult =
  | { ok: true; call: BridgeCall }
  | { ok: false; id: string | number | null; error: string; drop: boolean };

export interface BridgeHandlers {
  items: (collection: string) => Promise<unknown>;
  add: (collection: string, fields: Fields) => Promise<unknown>;
  update: (itemId: string, fields: Fields) => Promise<unknown>;
  remove: (itemId: string) => Promise<unknown>;
  info: () => Promise<unknown>;
  run: (actionId: string, note?: string) => Promise<unknown>;
  picture: (reference: string) => Promise<unknown>;
  addPicture: () => Promise<unknown>;
  open: (url: string) => Promise<unknown>;
  /** HTML file storage; the file id is bound by the phone, never passed by the page. */
  storageSet?: (key: string, value: string) => Promise<unknown>;
  storageRemove?: (key: string) => Promise<unknown>;
  storageClear?: () => Promise<unknown>;
  storageBegin?: (key: string, token: string) => Promise<unknown>;
  storageChunk?: (token: string, data: string) => Promise<unknown>;
  storageEnd?: (token: string) => Promise<unknown>;
}

export type BridgeReply = {
  __myAppEvent: true;
  type: 'reply';
  id: string | number;
  ok: boolean;
  result?: unknown;
  error?: string;
};

function byteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  return text.length * 2;
}

export function isValidCollection(value: unknown): value is string {
  return typeof value === 'string' && COLLECTION_PATTERN.test(value);
}

export function isValidBridgeId(value: unknown): value is string | number {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 && value <= 1_000_000;
  return typeof value === 'string' && value.length > 0 && value.length <= 64;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isJsonValue(value: unknown, depth: number): boolean {
  if (value === null) return true;
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (depth > 8) return false;
  if (Array.isArray(value)) return value.every((entry) => isJsonValue(entry, depth + 1));
  if (isPlainObject(value)) return Object.values(value).every((entry) => isJsonValue(entry, depth + 1));
  return false;
}

/** Fields for add and update: plain object, reserved names refused, at most 16 KB. */
export function checkFields(value: unknown): { ok: true; fields: Fields } | { ok: false; error: string } {
  if (!isPlainObject(value)) return { ok: false, error: 'Fields must be an object.' };
  for (const key of Object.keys(value)) {
    if (RESERVED_FIELDS.has(key)) return { ok: false, error: `The field "${key}" is reserved and cannot be set.` };
    if (key.length === 0 || key.length > 80) return { ok: false, error: 'A field name is too long.' };
    if (!isJsonValue(value[key], 0)) return { ok: false, error: `The field "${key}" has an unsupported value.` };
  }
  let size: number;
  try {
    size = byteLength(JSON.stringify(value));
  } catch {
    return { ok: false, error: 'Fields could not be read.' };
  }
  if (size > MAX_FIELDS_BYTES) return { ok: false, error: 'The fields are too large.' };
  return { ok: true, fields: value as Fields };
}

export function checkOpenUrl(value: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof value !== 'string' || value.length === 0 || value.length > URL_MAX) {
    return { ok: false, error: 'The link is not valid.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, error: 'The link is not valid.' };
  }
  if (!['https:', 'tel:', 'mailto:', 'geo:'].includes(parsed.protocol)) {
    return { ok: false, error: 'Only https, tel, mailto and geo links can be opened.' };
  }
  return { ok: true, url: value };
}

/** Checks one raw bridge message. Malformed data for another sender is dropped. */
export function parseBridgeMessage(raw: string): ParseResult {
  if (typeof raw !== 'string' || raw.length === 0 || byteLength(raw) > MAX_BRIDGE_MESSAGE_BYTES) {
    return { ok: false, id: null, error: 'The message is too large.', drop: true };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, id: null, error: 'The message is not valid JSON.', drop: true };
  }
  if (!isPlainObject(parsed) || parsed.__myApp !== true) {
    return { ok: false, id: null, error: 'Not a My apps message.', drop: true };
  }
  const rawId = parsed.id;
  if (!isValidBridgeId(rawId)) return { ok: false, id: null, error: 'The message has no id.', drop: true };
  const method = parsed.method;
  if (typeof method !== 'string' || !(BRIDGE_METHODS as readonly string[]).includes(method)) {
    return { ok: false, id: rawId, error: 'Unknown method.', drop: false };
  }
  const args = parsed.args;
  if (!Array.isArray(args) || args.length > 2) {
    return { ok: false, id: rawId, error: 'Wrong number of arguments.', drop: false };
  }
  const checked = checkArgs(method as BridgeMethod, args);
  if (!checked.ok) return { ok: false, id: rawId, error: checked.error, drop: false };
  return { ok: true, call: { id: rawId, method: method as BridgeMethod, args: checked.args } };
}

function checkArgs(method: BridgeMethod, args: unknown[]): { ok: true; args: unknown[] } | { ok: false; error: string } {
  switch (method) {
    case 'items': {
      if (args.length !== 1 || !isValidCollection(args[0])) {
        return { ok: false, error: 'items needs a collection name.' };
      }
      return { ok: true, args: [args[0]] };
    }
    case 'add': {
      if (args.length !== 2 || !isValidCollection(args[0])) {
        return { ok: false, error: 'add needs a collection name and fields.' };
      }
      const fields = checkFields(args[1]);
      if (!fields.ok) return fields;
      return { ok: true, args: [args[0], fields.fields] };
    }
    case 'update': {
      if (args.length !== 2 || typeof args[0] !== 'string' || !UUID_PATTERN.test(args[0])) {
        return { ok: false, error: 'update needs an item id and fields.' };
      }
      const fields = checkFields(args[1]);
      if (!fields.ok) return fields;
      return { ok: true, args: [args[0], fields.fields] };
    }
    case 'remove': {
      if (args.length !== 1 || typeof args[0] !== 'string' || !UUID_PATTERN.test(args[0])) {
        return { ok: false, error: 'remove needs an item id.' };
      }
      return { ok: true, args: [args[0]] };
    }
    case 'info':
    case 'addPicture': {
      if (args.length !== 0) return { ok: false, error: `${method} takes no arguments.` };
      return { ok: true, args: [] };
    }
    case 'run': {
      if (args.length < 1 || args.length > 2 || typeof args[0] !== 'string' || !ACTION_PATTERN.test(args[0])) {
        return { ok: false, error: 'run needs an action id.' };
      }
      if (args.length === 2 && args[1] !== undefined && args[1] !== null) {
        if (typeof args[1] !== 'string' || args[1].length > NOTE_MAX) {
          return { ok: false, error: 'The note is too long.' };
        }
      }
      const note = typeof args[1] === 'string' ? args[1] : undefined;
      return { ok: true, args: note === undefined ? [args[0]] : [args[0], note] };
    }
    case 'picture': {
      if (args.length !== 1 || typeof args[0] !== 'string' || !PICTURE_REFERENCE.test(args[0])) {
        return { ok: false, error: 'picture needs a picture reference.' };
      }
      return { ok: true, args: [args[0]] };
    }
    case 'open': {
      if (args.length !== 1) return { ok: false, error: 'open needs a link.' };
      const url = checkOpenUrl(args[0]);
      if (!url.ok) return url;
      return { ok: true, args: [url.url] };
    }
    case 'storageSet': {
      if (args.length !== 2 || typeof args[0] !== 'string' || typeof args[1] !== 'string') {
        return { ok: false, error: 'storageSet needs a key and a text value.' };
      }
      return { ok: true, args: [args[0], args[1]] };
    }
    case 'storageRemove': {
      if (args.length !== 1 || typeof args[0] !== 'string') {
        return { ok: false, error: 'storageRemove needs a key.' };
      }
      return { ok: true, args: [args[0]] };
    }
    case 'storageClear': {
      if (args.length !== 0) return { ok: false, error: 'storageClear takes no arguments.' };
      return { ok: true, args: [] };
    }
    case 'storageBegin': {
      if (
        args.length !== 2 ||
        typeof args[0] !== 'string' ||
        typeof args[1] !== 'string' ||
        !STORAGE_TOKEN_PATTERN.test(args[1])
      ) {
        return { ok: false, error: 'storageBegin needs a key and a write token.' };
      }
      return { ok: true, args: [args[0], args[1]] };
    }
    case 'storageChunk': {
      if (
        args.length !== 2 ||
        typeof args[0] !== 'string' ||
        !STORAGE_TOKEN_PATTERN.test(args[0]) ||
        typeof args[1] !== 'string'
      ) {
        return { ok: false, error: 'storageChunk needs a write token and text.' };
      }
      return { ok: true, args: [args[0], args[1]] };
    }
    case 'storageEnd': {
      if (args.length !== 1 || typeof args[0] !== 'string' || !STORAGE_TOKEN_PATTERN.test(args[0])) {
        return { ok: false, error: 'storageEnd needs a write token.' };
      }
      return { ok: true, args: [args[0]] };
    }
    default:
      return { ok: false, error: 'Unknown method.' };
  }
}

export interface BridgeGate {
  readonly appId: string | null;
  readonly inFlight: number;
  /** Increments on every open (reload or app change) and on close. */
  readonly generation: number;
  open: (appId: string) => void;
  close: () => void;
  /** Accepts a parsed call for the open app while fewer than 20 are in flight. */
  begin: (call: BridgeCall) => boolean;
  /** Removes the call from the active set only when its page generation still matches. */
  end: (call: BridgeCall, callGeneration?: number) => void;
}

/** Keeps calls tied to the open app and limits how many run at once. */
export function createBridgeGate(maxCalls = MAX_BRIDGE_CALLS): BridgeGate {
  let openAppId: string | null = null;
  let generation = 0;
  const active = new Map<string, number>();
  const keyOf = (id: string | number) => `${typeof id}:${String(id)}`;
  return {
    get appId() {
      return openAppId;
    },
    get inFlight() {
      return active.size;
    },
    get generation() {
      return generation;
    },
    open(appId: string) {
      generation += 1;
      openAppId = appId;
      active.clear();
    },
    close() {
      generation += 1;
      openAppId = null;
      active.clear();
    },
    begin(call: BridgeCall) {
      if (openAppId === null) return false;
      const key = keyOf(call.id);
      if (active.has(key)) return false;
      if (active.size >= maxCalls) return false;
      active.set(key, (active.get(key) ?? 0) + 1);
      return true;
    },
    end(call: BridgeCall, callGeneration?: number) {
      if (callGeneration !== undefined && callGeneration !== generation) return;
      active.delete(keyOf(call.id));
    },
  };
}

/** Answers a validated call with the same id. Errors become readable text. */
export async function answerBridgeCall(call: BridgeCall, handlers: BridgeHandlers): Promise<BridgeReply> {
  try {
    const result = await runHandler(call, handlers);
    return { __myAppEvent: true, type: 'reply', id: call.id, ok: true, result: result === undefined ? null : result };
  } catch (caught) {
    const raw = caught instanceof Error ? caught.message : 'The app could not do that.';
    const error = raw.length > 240 ? `${raw.slice(0, 239)}…` : raw || 'The app could not do that.';
    return { __myAppEvent: true, type: 'reply', id: call.id, ok: false, error };
  }
}

async function runHandler(call: BridgeCall, handlers: BridgeHandlers): Promise<unknown> {
  switch (call.method) {
    case 'items':
      return handlers.items(String(call.args[0]));
    case 'add':
      return handlers.add(String(call.args[0]), call.args[1] as Fields);
    case 'update':
      return handlers.update(String(call.args[0]), call.args[1] as Fields);
    case 'remove':
      return handlers.remove(String(call.args[0]));
    case 'info':
      return handlers.info();
    case 'run':
      return handlers.run(String(call.args[0]), call.args[1] as string | undefined);
    case 'picture':
      return handlers.picture(String(call.args[0]));
    case 'addPicture':
      return handlers.addPicture();
    case 'open':
      return handlers.open(String(call.args[0]));
    case 'storageSet':
      if (!handlers.storageSet) throw new Error('Unknown method.');
      return handlers.storageSet(String(call.args[0]), String(call.args[1]));
    case 'storageRemove':
      if (!handlers.storageRemove) throw new Error('Unknown method.');
      return handlers.storageRemove(String(call.args[0]));
    case 'storageClear':
      if (!handlers.storageClear) throw new Error('Unknown method.');
      return handlers.storageClear();
    case 'storageBegin':
      if (!handlers.storageBegin) throw new Error('Unknown method.');
      return handlers.storageBegin(String(call.args[0]), String(call.args[1]));
    case 'storageChunk':
      if (!handlers.storageChunk) throw new Error('Unknown method.');
      return handlers.storageChunk(String(call.args[0]), String(call.args[1]));
    case 'storageEnd':
      if (!handlers.storageEnd) throw new Error('Unknown method.');
      return handlers.storageEnd(String(call.args[0]));
    default:
      throw new Error('Unknown method.');
  }
}

/** Reads a page error message sent by the host script, or null for other data. */
export function parsePageError(raw: string): { message: string } | null {
  try {
    const parsed = JSON.parse(raw) as { __myAppError?: unknown; message?: unknown };
    if (!parsed || parsed.__myAppError !== true) return null;
    const message = typeof parsed.message === 'string' && parsed.message.trim() ? parsed.message.trim() : 'Script error';
    return { message: message.length > 300 ? `${message.slice(0, 299)}…` : message };
  } catch {
    return null;
  }
}

/** Reads the host message that says the frame ended on another document. */
export function parsePageEscape(raw: string): boolean {
  try {
    const parsed = JSON.parse(raw) as { __myAppEscape?: unknown };
    return Boolean(parsed) && parsed.__myAppEscape === true;
  } catch {
    return false;
  }
}

/** Reads a focus message from the host page: true when the page has focus. */
export function parseFocusMessage(raw: string): boolean | null {
  try {
    const parsed = JSON.parse(raw) as { __myAppFocus?: unknown; focused?: unknown };
    if (!parsed || parsed.__myAppFocus !== true) return null;
    return parsed.focused === true;
  } catch {
    return null;
  }
}

/** Reply for a message that was refused before it reached the handlers. */
export function refusalReply(id: string | number, error: string): BridgeReply {
  return { __myAppEvent: true, type: 'reply', id, ok: false, error };
}

/** Runs a promise with a time limit so a page's call always ends. */
export function withTimeout<T>(promise: Promise<T>, milliseconds: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error(message));
    }, milliseconds);
    promise.then(
      (value) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
