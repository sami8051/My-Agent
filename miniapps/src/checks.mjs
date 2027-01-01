// Checks for values that come from callers, and the page check for the model.

/** An error with an HTTP status and a text for people. */
export class AppError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {string | null} [code]
   */
  constructor(status, message, code = null) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLLECTION_RE = /^[a-z][a-z0-9_-]{0,39}$/;
const ACTION_ID_RE = /^[a-z][a-z0-9_-]{0,29}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });

export const BUILT_IN_ENTRIES = ['feed', 'todo', 'ideas', 'goals', 'library'];

export const MAX_HTML_BYTES = 512 * 1024;
export const MAX_FIELDS_BYTES = 16 * 1024;
export const RESERVED_ITEM_FIELDS = ['id', 'collection', 'createdAt', 'updatedAt'];
export const UNSAFE_FIELD_NAMES = ['__proto__', 'constructor', 'prototype'];
export const REPEATS = ['none', 'daily', 'weekly', 'monthly'];

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

/**
 * Refuse request fields that are not known.
 * @param {Record<string, unknown>} obj
 * @param {string[]} allowed
 * @param {string} [where]
 */
export function rejectUnknown(obj, allowed, where = '') {
  const unknown = Object.keys(obj).filter((key) => !allowed.includes(key));
  if (unknown.length === 0) return;
  const field = unknown[0].slice(0, 60);
  const place = where ? ` in ${where}` : '';
  const list = allowed.length > 0 ? `Allowed fields: ${allowed.join(', ')}.` : 'This takes no fields.';
  throw new AppError(400, `Unknown field "${field}"${place}. ${list}`);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function checkName(value) {
  if (typeof value !== 'string') throw new AppError(400, 'name must be text.');
  const name = value.trim();
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new AppError(400, 'name must not have control characters.');
  const length = Array.from(name).length;
  if (length < 1 || length > 40) throw new AppError(400, 'name must be 1 to 40 characters.');
  return name;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function checkIcon(value) {
  if (typeof value !== 'string') throw new AppError(400, 'icon must be one emoji, for example "🛒".');
  const icon = value.trim();
  const parts = [...segmenter.segment(icon)];
  const grapheme = parts.length === 1 ? parts[0].segment : '';
  const isEmoji = grapheme !== '' && (
    /\p{Extended_Pictographic}/u.test(grapheme) ||
    /^\p{Regional_Indicator}{2}$/u.test(grapheme) ||
    /^[0-9#*]\uFE0F?\u20E3$/u.test(grapheme)
  );
  if (!isEmoji) throw new AppError(400, 'icon must be one emoji, for example "🛒".');
  return icon;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function checkDescription(value) {
  if (typeof value !== 'string') throw new AppError(400, 'description must be text.');
  if (Array.from(value).length > 200) throw new AppError(400, 'description must be 0 to 200 characters.');
  return value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function checkHtml(value) {
  if (typeof value !== 'string') throw new AppError(400, 'html must be text.');
  const bytes = Buffer.byteLength(value, 'utf8');
  if (bytes < 1) throw new AppError(400, 'html must not be empty.');
  if (bytes > MAX_HTML_BYTES) throw new AppError(400, 'html must be at most 512 KB.');
  return value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function checkCollection(value) {
  if (typeof value !== 'string' || !COLLECTION_RE.test(value)) {
    throw new AppError(400, 'collection must start with a lowercase letter and use only a-z, 0-9, _ and - (1 to 40 characters).');
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {{ patch?: boolean }} [options]
 * @returns {Record<string, unknown>}
 */
export function checkFields(value, { patch = false } = {}) {
  if (!isPlainObject(value)) throw new AppError(400, 'fields must be a JSON object.');
  const keys = Object.keys(value);
  if (patch && keys.length === 0) throw new AppError(400, 'fields must have at least one field.');
  for (const key of keys) {
    if (UNSAFE_FIELD_NAMES.includes(key)) {
      throw new AppError(400, `fields cannot use the field name "${key}". Use another field name.`);
    }
    if (RESERVED_ITEM_FIELDS.includes(key)) {
      throw new AppError(400, `fields cannot use "${key}"; id, collection, createdAt and updatedAt are set by My apps.`);
    }
  }
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_FIELDS_BYTES) {
    throw new AppError(400, 'fields must be at most 16 KB.');
  }
  return value;
}

/**
 * @param {string} text
 * @returns {boolean}
 */
export function isRealDate(text) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= daysInMonth[month - 1];
}

export const REMINDER_KINDS = ['timed', 'todo'];
export const REMINDER_STATES = ['open', 'done'];
export const MAX_NOTE_LENGTH = 500;

/**
 * @param {unknown} value
 * @returns {string}
 */
export function checkDate(value) {
  if (typeof value !== 'string' || !isRealDate(value)) {
    throw new AppError(400, 'date must be a real calendar date in the form YYYY-MM-DD.');
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function checkClientId(value) {
  if (!isUuid(value)) throw new AppError(400, 'clientId must be a UUID.');
  return value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function checkChangeAt(value) {
  if (typeof value !== 'string' || value.trim() === '' || Number.isNaN(Date.parse(value))) {
    throw new AppError(400, 'at must be a date-time text, for example 2026-12-30T10:00:00.000Z.');
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
export function checkDailyAt(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || !TIME_RE.test(value)) {
    throw new AppError(400, 'dailyAt must be a time in the form HH:mm, from 00:00 to 23:59, or null.');
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {'open' | 'done'}
 */
export function checkReminderState(value) {
  if (value !== 'open' && value !== 'done') {
    throw new AppError(400, 'state must be open or done.');
  }
  return value;
}

/**
 * @param {unknown} date
 * @param {unknown} time
 * @returns {{ date: string, time: string }}
 */
export function checkSnooze(date, time) {
  if (typeof date !== 'string' || !isRealDate(date)) {
    throw new AppError(400, 'date must be a real calendar date in the form YYYY-MM-DD.');
  }
  if (typeof time !== 'string' || !TIME_RE.test(time)) {
    throw new AppError(400, 'time must be in the form HH:mm, from 00:00 to 23:59.');
  }
  return { date, time };
}

/**
 * @param {unknown} value
 * @returns {{ date: string, time: string } | null}
 */
export function checkSnoozedTo(value) {
  if (value === null) return null;
  if (!isPlainObject(value)) {
    throw new AppError(400, 'snoozedTo must be null or an object with date and time.');
  }
  rejectUnknown(value, ['date', 'time'], 'snoozedTo');
  if (value.date === undefined || value.time === undefined) {
    throw new AppError(400, 'snoozedTo needs date (YYYY-MM-DD) and time (HH:mm).');
  }
  return checkSnooze(value.date, value.time);
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function checkAgainEvery(value) {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 5 || value > 1440) {
    throw new AppError(400, 'againEvery must be a whole number of minutes from 5 to 1440, or null.');
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function checkAgainUntil(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !TIME_RE.test(value)) {
    throw new AppError(400, 'againUntil must be a time in the form HH:mm, from 00:00 to 23:59, or null. Without it the last ring is at 21:00.');
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function checkNote(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || Array.from(value).length > MAX_NOTE_LENGTH) {
    throw new AppError(400, 'note must be text of 0 to 500 characters.');
  }
  return value;
}

/**
 * @param {Record<string, unknown>} input
 * @returns {{ text: string, kind: string, date: string | null, time: string | null, repeat: string, days: number[] | null, due: string | null, againEvery: number | null, againUntil: string | null, note: string }}
 */
export function checkReminder(input) {
  const rawText = typeof input.text === 'string' ? input.text.trim() : input.text;
  if (typeof rawText !== 'string' || Array.from(rawText).length < 1 || Array.from(rawText).length > 200) {
    throw new AppError(400, 'text must be 1 to 200 characters.');
  }
  const rawKind = input.kind === undefined || input.kind === null ? 'timed' : input.kind;
  if (typeof rawKind !== 'string' || !REMINDER_KINDS.includes(rawKind)) {
    throw new AppError(400, 'kind must be timed or todo.');
  }
  const kind = rawKind;
  if (kind !== 'todo' && input.due !== undefined && input.due !== null) {
    throw new AppError(400, 'due is only for a to-do; use date for a timed reminder.');
  }
  let due = null;
  if (input.due !== undefined && input.due !== null) {
    if (typeof input.due !== 'string' || !isRealDate(input.due)) {
      throw new AppError(400, 'due must be a real calendar date in the form YYYY-MM-DD.');
    }
    due = input.due;
  }
  const againEvery = checkAgainEvery(input.againEvery);
  const againUntil = checkAgainUntil(input.againUntil);
  if (againUntil !== null && againEvery === null) {
    throw new AppError(400, 'againUntil needs againEvery: give how many minutes between rings, from 5 to 1440.');
  }
  const note = checkNote(input.note);
  if (kind === 'todo') {
    if (input.date !== undefined && input.date !== null) {
      throw new AppError(400, 'A to-do has no date; give due for a deadline, or leave both out.');
    }
    if (input.time !== undefined && input.time !== null) {
      throw new AppError(400, 'A to-do has no time; it rings at 09:00 on its due day.');
    }
    if (input.repeat !== undefined && input.repeat !== null && input.repeat !== 'none') {
      throw new AppError(400, 'repeat is only for timed reminders; a to-do is done once.');
    }
    if (input.days !== undefined && input.days !== null) {
      throw new AppError(400, 'days is only for a weekly timed reminder.');
    }
    return { text: rawText, kind, date: null, time: null, repeat: 'none', days: null, due, againEvery, againUntil, note };
  }
  if (input.date === undefined || input.date === null) {
    throw new AppError(400, 'date is required for a timed reminder: a real calendar date in the form YYYY-MM-DD.');
  }
  if (typeof input.date !== 'string' || !isRealDate(input.date)) {
    throw new AppError(400, 'date must be a real calendar date in the form YYYY-MM-DD.');
  }
  if (input.time === undefined || input.time === null) {
    throw new AppError(400, 'time is required for a timed reminder, in the form HH:mm. If the owner gave no time, use 09:00 and say so.');
  }
  if (typeof input.time !== 'string' || !TIME_RE.test(input.time)) {
    throw new AppError(400, 'time must be in the form HH:mm, from 00:00 to 23:59.');
  }
  const repeat = input.repeat === undefined || input.repeat === null ? 'none' : input.repeat;
  if (typeof repeat !== 'string' || !REPEATS.includes(repeat)) {
    throw new AppError(400, 'repeat must be none, daily, weekly or monthly.');
  }
  let days = null;
  if (repeat === 'weekly') {
    if (!Array.isArray(input.days) || input.days.length < 1 || input.days.length > 7) {
      throw new AppError(400, 'days must be a list of 1 to 7 different numbers from 1 (Monday) to 7 (Sunday) for a weekly reminder.');
    }
    const seen = new Set();
    for (const day of input.days) {
      if (!Number.isInteger(day) || day < 1 || day > 7 || seen.has(day)) {
        throw new AppError(400, 'days must be a list of 1 to 7 different numbers from 1 (Monday) to 7 (Sunday) for a weekly reminder.');
      }
      seen.add(day);
    }
    days = [...seen].sort((a, b) => a - b);
  } else if (input.days !== undefined && input.days !== null) {
    throw new AppError(400, 'days is only for a weekly reminder.');
  }
  return { text: rawText, kind, date: input.date, time: input.time, repeat, days, due: null, againEvery, againUntil, note };
}

/**
 * Merge a patch into a reminder and check the whole result.
 * @param {{ text: string, kind: string, date: string | null, time: string | null, repeat: string, days: number[] | null, due: string | null, againEvery: number | null, againUntil: string | null, note: string, state: string, snoozedTo: { date: string, time: string } | null, appId: string | null }} current
 * @param {Record<string, unknown>} patch
 */
export function checkReminderPatch(current, patch) {
  const nextKind = patch.kind !== undefined ? patch.kind : current.kind;
  if (nextKind !== 'timed' && nextKind !== 'todo') {
    throw new AppError(400, 'kind must be timed or todo.');
  }
  const merged = {
    text: patch.text !== undefined ? patch.text : current.text,
    kind: nextKind,
    date: patch.date !== undefined ? patch.date : current.date,
    time: patch.time !== undefined ? patch.time : current.time,
    repeat: patch.repeat !== undefined ? patch.repeat : current.repeat,
    days: patch.days !== undefined ? patch.days : current.days,
    due: patch.due !== undefined ? patch.due : current.due,
    againEvery: patch.againEvery !== undefined ? patch.againEvery : current.againEvery,
    againUntil: patch.againUntil !== undefined ? patch.againUntil : current.againUntil,
    note: patch.note !== undefined ? patch.note : current.note,
  };
  if (nextKind === 'todo') {
    if (patch.date !== undefined && patch.date !== null) {
      throw new AppError(400, 'A to-do has no date; give due for a deadline, or leave both out.');
    }
    if (patch.time !== undefined && patch.time !== null) {
      throw new AppError(400, 'A to-do has no time; it rings at 09:00 on its due day.');
    }
    if (patch.repeat !== undefined && patch.repeat !== null && patch.repeat !== 'none') {
      throw new AppError(400, 'repeat is only for timed reminders; a to-do is done once.');
    }
    if (patch.days !== undefined && patch.days !== null) {
      throw new AppError(400, 'days is only for a weekly timed reminder.');
    }
    if (current.kind !== 'todo' || patch.date === null || patch.time === null || patch.repeat === null || patch.days === null) {
      merged.date = null;
      merged.time = null;
      merged.repeat = 'none';
      merged.days = null;
    }
  } else if (current.kind === 'todo' && patch.due === undefined) {
    merged.due = null;
  }
  const fields = checkReminder(merged);
  let state = current.state;
  if (patch.state !== undefined) {
    state = checkReminderState(patch.state);
    if (fields.repeat !== 'none' && state === 'done') {
      throw new AppError(400, 'A repeating reminder is done for one day only; use reminder_done with a date.');
    }
  }
  let snoozedTo = current.snoozedTo;
  if (patch.snoozedTo !== undefined) snoozedTo = checkSnoozedTo(patch.snoozedTo);
  let appId = current.appId;
  if (patch.appId !== undefined) {
    if (patch.appId === null) appId = null;
    else {
      if (!isUuid(patch.appId)) throw new AppError(400, 'appId must be an app id from apps_list or null.');
      appId = patch.appId;
    }
  }
  return { ...fields, state, snoozedTo, appId };
}

/**
 * Check the appears value of an app: null (always) or days with optional from and to.
 * @param {unknown} value
 * @returns {null | { days: number[], from?: string, to?: string }}
 */
export function checkAppears(value) {
  if (value === null) return null;
  if (!isPlainObject(value)) {
    throw new AppError(400, 'appears must be null or an object with days and optionally from and to.');
  }
  rejectUnknown(value, ['days', 'from', 'to'], 'appears');
  if (!Array.isArray(value.days) || value.days.length < 1 || value.days.length > 7) {
    throw new AppError(400, 'appears.days must be a list of 1 to 7 different numbers from 1 (Monday) to 7 (Sunday).');
  }
  const seen = new Set();
  for (const day of value.days) {
    if (!Number.isInteger(day) || day < 1 || day > 7 || seen.has(day)) {
      throw new AppError(400, 'appears.days must be a list of 1 to 7 different numbers from 1 (Monday) to 7 (Sunday).');
    }
    seen.add(day);
  }
  const hasFrom = value.from !== undefined;
  const hasTo = value.to !== undefined;
  if (hasFrom !== hasTo) {
    throw new AppError(400, 'appears.from and appears.to must be given together.');
  }
  if (hasFrom) {
    if (typeof value.from !== 'string' || !TIME_RE.test(value.from) || typeof value.to !== 'string' || !TIME_RE.test(value.to)) {
      throw new AppError(400, 'appears.from and appears.to must be times in the form HH:mm, from 00:00 to 23:59.');
    }
    if (value.from === value.to) {
      throw new AppError(400, 'appears.from and appears.to must be different times.');
    }
  }
  const days = [...seen].sort((a, b) => a - b);
  if (!hasFrom) return { days };
  return { days, from: value.from, to: value.to };
}

/**
 * Check the actions of an app (0 to 10 buttons that start the assistant).
 * @param {unknown} value
 * @returns {{ id: string, label: string, prompt: string }[]}
 */
export function checkActions(value) {
  if (!Array.isArray(value)) throw new AppError(400, 'actions must be a list of 0 to 10 actions.');
  if (value.length > 10) throw new AppError(400, 'An app can have at most 10 actions.');
  const seen = new Set();
  return value.map((action, index) => {
    if (!isPlainObject(action)) throw new AppError(400, `actions[${index}] must be an object with id, label and prompt.`);
    rejectUnknown(action, ['id', 'label', 'prompt'], `actions[${index}]`);
    if (typeof action.id !== 'string' || !ACTION_ID_RE.test(action.id)) {
      throw new AppError(400, `actions[${index}].id must match [a-z][a-z0-9_-]{0,29}.`);
    }
    if (seen.has(action.id)) throw new AppError(400, `actions[${index}].id is used twice. Each action needs its own id.`);
    seen.add(action.id);
    if (typeof action.label !== 'string') throw new AppError(400, `actions[${index}].label must be text of 1 to 40 characters.`);
    const label = action.label.trim();
    const labelLength = Array.from(label).length;
    if (labelLength < 1 || labelLength > 40) throw new AppError(400, `actions[${index}].label must be 1 to 40 characters.`);
    if (typeof action.prompt !== 'string') throw new AppError(400, `actions[${index}].prompt must be text of 1 to 1000 characters.`);
    const prompt = action.prompt.trim();
    const promptLength = Array.from(prompt).length;
    if (promptLength < 1 || promptLength > 1000) throw new AppError(400, `actions[${index}].prompt must be 1 to 1000 characters.`);
    return { id: action.id, label, prompt };
  });
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function checkSearch(value) {
  if (typeof value !== 'string') throw new AppError(400, 'search must be text of 1 to 100 characters.');
  const search = value.trim();
  const length = Array.from(search).length;
  if (length < 1 || length > 100) throw new AppError(400, 'search must be 1 to 100 characters.');
  return search;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
export function checkUpdatedSince(value) {
  if (typeof value !== 'string' || value.trim() === '' || Number.isNaN(Date.parse(value))) {
    throw new AppError(400, 'updatedSince must be a date-time text, for example 2026-12-30T10:00:00.000Z.');
  }
  return value;
}

/**
 * Check the shape of a layout: 0 to 12 different tab entries, hidden app ids, no overlap.
 * The store checks that the apps exist.
 * @param {unknown} tabs
 * @param {unknown} hidden
 */
export function checkLayoutShape(tabs, hidden) {
  if (!Array.isArray(tabs)) throw new AppError(400, 'tabs must be a list of entries.');
  if (tabs.filter((entry) => entry !== 'todo').length > 12) {
    throw new AppError(400, 'tabs can have at most 12 entries.');
  }
  const seen = new Set();
  for (const entry of tabs) {
    if (typeof entry !== 'string') {
      throw new AppError(400, 'Each tab must be feed, todo, ideas, goals, library or app:<uuid>.');
    }
    const isBuiltIn = BUILT_IN_ENTRIES.includes(entry);
    const isApp = entry.startsWith('app:') && isUuid(entry.slice(4));
    if (!isBuiltIn && !isApp) {
      throw new AppError(400, 'Each tab must be feed, todo, ideas, goals, library or app:<uuid>.');
    }
    if (seen.has(entry)) throw new AppError(400, 'tabs cannot have the same entry twice.');
    seen.add(entry);
  }
  if (!Array.isArray(hidden)) throw new AppError(400, 'hidden must be a list of app ids.');
  const hiddenSeen = new Set();
  for (const id of hidden) {
    if (!isUuid(id)) throw new AppError(400, 'hidden must be a list of app ids.');
    if (hiddenSeen.has(id)) throw new AppError(400, 'hidden cannot list the same app twice.');
    if (seen.has(`app:${id}`)) throw new AppError(400, 'An app cannot be in both tabs and hidden.');
    hiddenSeen.add(id);
  }
}

// Event handler content attributes from the HTML standard (global, window, body and SVG).
const EVENT_HANDLER_ATTRIBUTES = new Set([
  'onabort', 'onactivate', 'onafterprint', 'onauxclick', 'onbeforeinput', 'onbeforematch', 'onbeforeprint',
  'onbeforetoggle', 'onbeforeunload', 'onbegin', 'onblur', 'oncancel', 'oncanplay', 'oncanplaythrough',
  'onchange', 'onclick', 'onclose', 'oncommand', 'oncontentvisibilityautostatechange', 'oncontextlost',
  'oncontextmenu', 'oncontextrestored', 'oncopy', 'oncuechange', 'oncut', 'ondblclick', 'ondrag',
  'ondragend', 'ondragenter', 'ondragleave', 'ondragover', 'ondragstart', 'ondrop', 'ondurationchange',
  'onemptied', 'onend', 'onended', 'onerror', 'onfocus', 'onfocusin', 'onfocusout', 'onformdata',
  'ongamepadconnected', 'ongamepaddisconnected', 'onhashchange', 'oninput', 'oninvalid', 'onkeydown',
  'onkeypress', 'onkeyup', 'onlanguagechange', 'onload', 'onloadeddata', 'onloadedmetadata', 'onloadstart',
  'onmessage', 'onmessageerror', 'onmousedown', 'onmouseenter', 'onmouseleave', 'onmousemove', 'onmouseout',
  'onmouseover', 'onmouseup', 'onoffline', 'ononline', 'onorientationchange', 'onpagehide', 'onpagereveal',
  'onpageshow', 'onpageswap', 'onpaste', 'onpause', 'onplay', 'onplaying', 'onpopstate', 'onprogress',
  'onratechange', 'onrejectionhandled', 'onrepeat', 'onreset', 'onresize', 'onscroll', 'onscrollend',
  'onsecuritypolicyviolation', 'onseeked', 'onseeking', 'onselect', 'onslotchange', 'onstalled', 'onstorage',
  'onsubmit', 'onsuspend', 'ontimeupdate', 'ontoggle', 'onunhandledrejection', 'onunload',
  'onvolumechange', 'onwaiting', 'onwheel', 'onzoom',
]);

const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'noscript']);

/**
 * Decode the character references that can hide javascript: in an attribute value.
 * @param {string} value
 * @returns {string}
 */
function decodeAttributeValue(value) {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|colon|tab|newline);?/gi, (whole, body) => {
    const lower = body.toLowerCase();
    let code = NaN;
    if (lower.startsWith('#x')) code = parseInt(lower.slice(2), 16);
    else if (lower.startsWith('#')) code = parseInt(lower.slice(1), 10);
    else if (lower === 'colon') return ':';
    else if (lower === 'tab') return '\t';
    else if (lower === 'newline') return '\n';
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/**
 * @param {string} value
 * @returns {boolean}
 */
function isJavascriptUrl(value) {
  const decoded = decodeAttributeValue(value).replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, '');
  return /^javascript:/i.test(decoded);
}

/**
 * Move past the raw text of a script, style, textarea or title element.
 * @param {string} html
 * @param {number} from
 * @param {string} tagName
 * @returns {number}
 */
function skipRawText(html, from, tagName) {
  const re = new RegExp(`</${tagName}(?=[\\s/>])`, 'ig');
  re.lastIndex = from;
  const match = re.exec(html);
  if (!match) return html.length;
  const end = html.indexOf('>', match.index + match[0].length);
  return end === -1 ? html.length : end + 1;
}

/**
 * CSS without comments and without the blocks for wide screens (@media or @container with min-width),
 * where larger sizes are right.
 * @param {string} css
 * @returns {string}
 */
function narrowScreenCss(css) {
  const text = css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ');
  const wide = /@(?:media|container)\b[^{}]*(?:min-width|width\s*>)[^{}]*\{/gi;
  let out = '';
  let from = 0;
  for (let match = wide.exec(text); match; match = wide.exec(text)) {
    out += text.slice(from, match.index);
    let depth = 1;
    let pos = wide.lastIndex;
    while (pos < text.length && depth > 0) {
      if (text[pos] === '{') depth += 1;
      else if (text[pos] === '}') depth -= 1;
      pos += 1;
    }
    from = pos;
    wide.lastIndex = pos;
  }
  return out + text.slice(from);
}

const NARROW_SCREEN = 320;

/**
 * Sizes that cannot fit a narrow phone screen.
 * @param {string} html
 * @returns {string | null}
 */
function tooWideRule(html) {
  const parts = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)(?:<\/style|$)/gi)].map((match) => match[1]);
  for (const match of html.matchAll(/<[a-zA-Z][^>]*?\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) parts.push(match[1] ?? match[2]);
  for (const part of parts) {
    const css = narrowScreenCss(part);
    for (const match of css.matchAll(/(?<![\w-])(?:min-width|width|min-inline-size|inline-size|flex-basis)\s*:\s*([\d.]+)px/gi)) {
      if (Number(match[1]) > NARROW_SCREEN) return match[0];
    }
    for (const match of css.matchAll(/(?<![\w-])grid-template-columns\s*:\s*([^;}]+)/gi)) {
      if (/auto-fi[lt]/i.test(match[1])) {
        const least = /minmax\(\s*([\d.]+)px/i.exec(match[1]);
        if (least && Number(least[1]) > NARROW_SCREEN) return match[0].trim();
        continue;
      }
      const total = [...match[1].matchAll(/([\d.]+)px/g)].reduce((sum, one) => sum + Number(one[1]), 0);
      if (total > NARROW_SCREEN) return match[0].trim();
    }
  }
  return null;
}

/**
 * Check a page for things the phone will not run. This only helps the model.
 * @param {string} html
 * @returns {string[]} Problems, each with what to use instead.
 */
export function checkPage(html) {
  const problems = [];
  const add = (text) => {
    if (!problems.includes(text)) problems.push(text);
  };

  const tagSrc = /<[a-zA-Z][^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  for (const match of html.matchAll(tagSrc)) {
    const value = match[1] ?? match[2] ?? match[3] ?? '';
    if (!/^\s*(data:|blob:)/i.test(value)) {
      add('external src: show images as data: URLs or inline SVG, and keep CSS and JavaScript inside the page.');
      break;
    }
  }
  const tagAttr = (attrs, name) => {
    const match = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs);
    return match ? (match[1] ?? match[2] ?? match[3] ?? '') : null;
  };
  for (const match of html.matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = match[1];
    const rel = tagAttr(attrs, 'rel');
    const href = tagAttr(attrs, 'href');
    if (rel !== null && rel.toLowerCase().split(/\s+/).includes('stylesheet')) {
      add('href to a stylesheet: put the CSS in a <style> tag inside the page.');
    } else if (href !== null && !/^\s*data:/i.test(href)) {
      add('non-data link href: use a data: URL for <link> icons, or put the CSS in a <style> tag inside the page.');
    }
  }
  if (/href\s*=\s*(?:"[^"]*\.css[^"]*"|'[^']*\.css[^']*'|[^\s>]*\.css)/i.test(html)) {
    add('href to a stylesheet: put the CSS in a <style> tag inside the page.');
  }
  if (/@import\b/i.test(html)) add('@import: put the CSS in a <style> tag inside the page.');
  if (/\bfetch\s*\(/i.test(html)) add('fetch(): use window.myApp (items, add, update, remove, onChange) to read and save data.');
  if (/XMLHttpRequest/.test(html)) add('XMLHttpRequest: use window.myApp (items, add, update, remove, onChange) to read and save data.');
  if (/\blocalStorage\b/.test(html)) add('localStorage: save data with window.myApp.add and window.myApp.update.');
  if (/\bsessionStorage\b/.test(html)) add('sessionStorage: save data with window.myApp.add and window.myApp.update.');
  if (/\bindexedDB\b/.test(html)) add('indexedDB: save data with window.myApp.add and window.myApp.update.');
  const wideRule = tooWideRule(html);
  if (wideRule !== null) {
    add(`"${wideRule.slice(0, 80)}" is wider than a phone screen. Every app must be responsive, from 320 px to a wide desktop: use width: 100% with max-width, minmax(0, 1fr) and flex-wrap, and put larger sizes in @media (min-width: ...).`);
  }
  if (/<iframe\b/i.test(html)) add('<iframe: write the interface directly in the page.');
  if (/<form\b[^>]*\baction\s*=/i.test(html)) add('<form action: use a button and window.myApp in JavaScript instead of sending a form.');

  const addHandlerProblem = (name) => {
    add(`The page uses ${name}="..." in a tag, which does not run. Give the element an id and use addEventListener in the script.`);
  };
  let scriptTags = 0;
  let index = 0;
  while (index < html.length) {
    const lt = html.indexOf('<', index);
    if (lt === -1) break;
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      index = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<![CDATA[', lt)) {
      const end = html.indexOf(']]>', lt + 9);
      index = end === -1 ? html.length : end + 3;
      continue;
    }
    const next = html[lt + 1];
    if (next === undefined) break;
    if (next === '/' || next === '!' || next === '?') {
      const end = html.indexOf('>', lt + 1);
      index = end === -1 ? html.length : end + 1;
      continue;
    }
    if (!/[a-zA-Z]/.test(next)) {
      index = lt + 1;
      continue;
    }
    let pos = lt + 1;
    while (pos < html.length && !/[\s/>]/.test(html[pos])) pos++;
    const tagName = html.slice(lt + 1, pos).toLowerCase();
    let end = pos;
    while (end < html.length) {
      while (end < html.length && /\s/.test(html[end])) end++;
      if (end >= html.length) break;
      if (html[end] === '>') {
        end++;
        break;
      }
      if (html[end] === '/') {
        end++;
        continue;
      }
      const nameStart = end;
      while (end < html.length && !/[\s=/>]/.test(html[end])) end++;
      if (end === nameStart) {
        end++;
        continue;
      }
      const rawName = html.slice(nameStart, end);
      const attrName = rawName.toLowerCase();
      while (end < html.length && /\s/.test(html[end])) end++;
      let attrValue = null;
      if (html[end] === '=') {
        end++;
        while (end < html.length && /\s/.test(html[end])) end++;
        if (html[end] === '"' || html[end] === "'") {
          const quote = html[end];
          end++;
          const valueStart = end;
          while (end < html.length && html[end] !== quote) end++;
          attrValue = html.slice(valueStart, end);
          if (html[end] === quote) end++;
        } else {
          const valueStart = end;
          while (end < html.length && !/[\s>]/.test(html[end])) end++;
          attrValue = html.slice(valueStart, end);
        }
      }
      if (EVENT_HANDLER_ATTRIBUTES.has(attrName)) addHandlerProblem(rawName);
      if ((attrName === 'href' || attrName === 'src' || attrName === 'action' || attrName === 'formaction')
        && attrValue !== null && isJavascriptUrl(attrValue)) {
        add(`The page uses javascript: in the ${attrName} of a tag, which does not run. Give the element an id and use addEventListener in the script.`);
      }
    }
    index = end;
    if (tagName === 'script') {
      scriptTags += 1;
      if (scriptTags === 41) add('The page has more than 40 <script> tags. Put the JavaScript in fewer <script> tags.');
    }
    if (RAW_TEXT_TAGS.has(tagName)) index = skipRawText(html, index, tagName);
  }
  return problems;
}

/**
 * @param {string} html
 */
export function assertPage(html) {
  const problems = checkPage(html);
  if (problems.length > 0) {
    throw new AppError(400, `The page was refused:\n- ${problems.join('\n- ')}`);
  }
}
