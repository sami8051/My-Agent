// Checks and answers bridge messages from a My apps page on the PC.
// The page is untrusted: only known methods, small sizes, plain fields and
// the open app's own data are accepted. Every call gets an answer with its id,
// so the page's promise always ends. Mirrors ../mobile/src/lib/my-apps-bridge.ts.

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
];

export const MAX_BRIDGE_MESSAGE_BYTES = 131072;
export const MAX_FIELDS_BYTES = 16384;
export const MAX_BRIDGE_CALLS = 20;
export const BRIDGE_CALL_TIMEOUT_MS = 20000;

const RESERVED_FIELDS = new Set(['id', 'collection', 'createdAt', 'updatedAt']);
const COLLECTION_PATTERN = /^[a-z][a-z0-9_-]{0,39}$/;
const ACTION_PATTERN = /^[a-z][a-z0-9_-]{0,29}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PICTURE_REFERENCE = /^picture:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOTE_MAX = 300;
const URL_MAX = 2000;

function byteLength(text) {
  return Buffer.byteLength(text, 'utf8');
}

export function isValidCollection(value) {
  return typeof value === 'string' && COLLECTION_PATTERN.test(value);
}

export function isUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function isValidBridgeId(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 && value <= 1_000_000;
  return typeof value === 'string' && value.length > 0 && value.length <= 64;
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isJsonValue(value, depth) {
  if (value === null) return true;
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (depth > 8) return false;
  if (Array.isArray(value)) return value.every((entry) => isJsonValue(entry, depth + 1));
  if (isPlainObject(value)) return Object.values(value).every((entry) => isJsonValue(entry, depth + 1));
  return false;
}

/** Fields for add and update: plain object, reserved names refused, at most 16 KB. */
export function checkFields(value) {
  if (!isPlainObject(value)) return { ok: false, error: 'Fields must be an object.' };
  for (const key of Object.keys(value)) {
    if (RESERVED_FIELDS.has(key)) return { ok: false, error: `The field "${key}" is reserved and cannot be set.` };
    if (key.length === 0 || key.length > 80) return { ok: false, error: 'A field name is too long.' };
    if (!isJsonValue(value[key], 0)) return { ok: false, error: `The field "${key}" has an unsupported value.` };
  }
  let size;
  try {
    size = byteLength(JSON.stringify(value));
  } catch {
    return { ok: false, error: 'Fields could not be read.' };
  }
  if (size > MAX_FIELDS_BYTES) return { ok: false, error: 'The fields are too large.' };
  return { ok: true, fields: value };
}

export function checkOpenUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > URL_MAX) {
    return { ok: false, error: 'The link is not valid.' };
  }
  let parsed;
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
export function parseBridgeMessage(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || byteLength(raw) > MAX_BRIDGE_MESSAGE_BYTES) {
    return { ok: false, id: null, error: 'The message is too large.', drop: true };
  }
  let parsed;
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
  if (typeof method !== 'string' || !BRIDGE_METHODS.includes(method)) {
    return { ok: false, id: rawId, error: 'Unknown method.', drop: false };
  }
  const args = parsed.args;
  if (!Array.isArray(args) || args.length > 2) {
    return { ok: false, id: rawId, error: 'Wrong number of arguments.', drop: false };
  }
  const checked = checkArgs(method, args);
  if (!checked.ok) return { ok: false, id: rawId, error: checked.error, drop: false };
  return { ok: true, call: { id: rawId, method, args: checked.args } };
}

function checkArgs(method, args) {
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
    default:
      return { ok: false, error: 'Unknown method.' };
  }
}

export function pictureIdFromReference(reference) {
  if (typeof reference !== 'string' || !PICTURE_REFERENCE.test(reference)) return null;
  return reference.slice('picture:'.length);
}

/** Answers a validated call with the same id. Errors become readable text. */
export async function answerBridgeCall(call, handlers) {
  try {
    const result = await runHandler(call, handlers);
    return { __myAppEvent: true, type: 'reply', id: call.id, ok: true, result: result === undefined ? null : result };
  } catch (caught) {
    const raw = caught instanceof Error ? caught.message : 'The app could not do that.';
    const error = raw.length > 240 ? `${raw.slice(0, 239)}…` : raw || 'The app could not do that.';
    return { __myAppEvent: true, type: 'reply', id: call.id, ok: false, error };
  }
}

async function runHandler(call, handlers) {
  switch (call.method) {
    case 'items':
      return handlers.items(String(call.args[0]));
    case 'add':
      return handlers.add(String(call.args[0]), call.args[1]);
    case 'update':
      return handlers.update(String(call.args[0]), call.args[1]);
    case 'remove':
      return handlers.remove(String(call.args[0]));
    case 'info':
      return handlers.info();
    case 'run':
      return handlers.run(String(call.args[0]), call.args[1]);
    case 'picture':
      return handlers.picture(String(call.args[0]));
    case 'addPicture':
      return handlers.addPicture();
    case 'open':
      return handlers.open(String(call.args[0]));
    default:
      throw new Error('Unknown method.');
  }
}

export function refusalReply(id, error) {
  return { __myAppEvent: true, type: 'reply', id, ok: false, error };
}

/** Runs a promise with a time limit so a page's call always ends. */
export function withTimeout(promise, milliseconds, message) {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error(message));
    }, milliseconds);
    if (typeof timer.unref === 'function') timer.unref();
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
