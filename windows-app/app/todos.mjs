// TASK-2P2 1: narrow My Agent To-do and reminder calls for the Windows window.
// Only fixed actions, fixed paths and checked fields go to the service on this
// PC (127.0.0.1:4320: /api/todos, /api/reminders). No free address is kept here
// and nothing is stored a second time on Windows.

import { randomUUID } from 'node:crypto';

export const SERVICE_OFF_MESSAGE = 'My apps is not running on this PC. Start My Agent again.';
export const TODOS_ACTIONS = [
  'todos',
  'reminders',
  'reminder-create',
  'reminder-update',
  'reminder-done',
  'reminder-undo',
  'reminder-delete',
];
export const REMINDER_KINDS = ['todo', 'timed'];
export const REMINDER_REPEATS = ['none', 'daily', 'weekly', 'monthly'];
export const MAX_TASK_TEXT = 200;
export const MAX_TASK_NOTE = 500;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function onlyFields(payload, allowed) {
  if (!isPlain(payload)) return { ok: false, message: 'The request is not valid.' };
  for (const key of Object.keys(payload)) {
    if (!allowed.includes(key)) {
      return { ok: false, message: `The field "${String(key).slice(0, 40)}" is not allowed.` };
    }
  }
  return { ok: true };
}

/** Strict UUID check for a reminder id. */
export function isReminderId(value) {
  return typeof value === 'string' && UUID.test(value);
}

function checkId(value) {
  if (!isReminderId(value)) return { ok: false, message: 'The reminder id must be a UUID.' };
  return { ok: true, value };
}

function isRealDate(value) {
  const match = DATE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1];
}

function checkText(value) {
  if (typeof value !== 'string') return { ok: false, message: 'The task text must be text.' };
  const text = value.trim();
  const length = Array.from(text).length;
  if (length < 1 || length > MAX_TASK_TEXT) {
    return { ok: false, message: `The task text must be 1 to ${MAX_TASK_TEXT} characters.` };
  }
  return { ok: true, value: text };
}

function checkKind(value) {
  if (typeof value !== 'string' || !REMINDER_KINDS.includes(value)) {
    return { ok: false, message: 'Choose to-do or reminder.' };
  }
  return { ok: true, value };
}

function checkNullableDate(value, name) {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'string' || !isRealDate(value)) {
    return { ok: false, message: `${name} must be a real date in the form YYYY-MM-DD, or null.` };
  }
  return { ok: true, value };
}

function checkNullableTime(value, name) {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'string' || !TIME.test(value)) {
    return { ok: false, message: `${name} must be a time in the form HH:mm, or null.` };
  }
  return { ok: true, value };
}

function checkRepeat(value) {
  if (value === null) return { ok: true, value: 'none' };
  if (typeof value !== 'string' || !REMINDER_REPEATS.includes(value)) {
    return { ok: false, message: 'repeat must be none, daily, weekly or monthly.' };
  }
  return { ok: true, value };
}

function checkAgainEvery(value) {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (!Number.isInteger(value) || value < 5 || value > 1440) {
    return { ok: false, message: 'Keep reminding every must be a whole number of minutes from 5 to 1440.' };
  }
  return { ok: true, value };
}

function checkAgainUntil(value) {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value !== 'string' || !TIME.test(value)) {
    return { ok: false, message: 'Keep reminding until must be a time in the form HH:mm, or null.' };
  }
  return { ok: true, value };
}

function checkNote(value) {
  if (value === null || value === undefined) return { ok: true, value: '' };
  if (typeof value !== 'string' || Array.from(value).length > MAX_TASK_NOTE) {
    return { ok: false, message: `The note must be 0 to ${MAX_TASK_NOTE} characters.` };
  }
  return { ok: true, value };
}

function changeMeta() {
  return { clientId: randomUUID(), at: new Date().toISOString() };
}

function planCreate(payload) {
  const allowed = onlyFields(payload, [
    'text',
    'kind',
    'due',
    'date',
    'time',
    'repeat',
    'againEvery',
    'againUntil',
    'note',
  ]);
  if (!allowed.ok) return allowed;
  const text = checkText(payload.text);
  if (!text.ok) return text;
  const kind = checkKind(payload.kind);
  if (!kind.ok) return kind;
  const againEvery = checkAgainEvery(payload.againEvery);
  if (!againEvery.ok) return againEvery;
  const againUntil = checkAgainUntil(payload.againUntil);
  if (!againUntil.ok) return againUntil;
  if (againUntil.value !== null && againEvery.value === null) {
    return { ok: false, message: 'Keep reminding until needs keep reminding every.' };
  }
  const note = checkNote(payload.note);
  if (!note.ok) return note;
  const body = {
    text: text.value,
    kind: kind.value,
    againEvery: againEvery.value,
    againUntil: againUntil.value,
    note: note.value,
  };
  if (kind.value === 'todo') {
    if (payload.date !== undefined && payload.date !== null) {
      return { ok: false, message: 'A to-do has no date. Use due for a deadline.' };
    }
    if (payload.time !== undefined && payload.time !== null) {
      return { ok: false, message: 'A to-do has no time.' };
    }
    if (payload.repeat !== undefined && payload.repeat !== null && payload.repeat !== 'none') {
      return { ok: false, message: 'repeat is only for a timed reminder.' };
    }
    const due = checkNullableDate(payload.due === undefined ? null : payload.due, 'due');
    if (!due.ok) return due;
    body.due = due.value;
  } else {
    if (payload.due !== undefined && payload.due !== null) {
      return { ok: false, message: 'due is only for a to-do. Use date for a timed reminder.' };
    }
    if (payload.date === undefined || payload.date === null) {
      return { ok: false, message: 'A timed reminder needs a date.' };
    }
    const date = checkNullableDate(payload.date, 'date');
    if (!date.ok) return date;
    if (payload.time === undefined || payload.time === null) {
      return { ok: false, message: 'A timed reminder needs a time.' };
    }
    const time = checkNullableTime(payload.time, 'time');
    if (!time.ok) return time;
    const repeat = checkRepeat(payload.repeat === undefined ? null : payload.repeat);
    if (!repeat.ok) return repeat;
    body.date = date.value;
    body.time = time.value;
    body.repeat = repeat.value;
  }
  return {
    ok: true,
    method: 'POST',
    path: '/api/reminders',
    body: { ...changeMeta(), ...body },
    timeoutMs: 15000,
  };
}

function planUpdate(payload) {
  const allowed = onlyFields(payload, [
    'id',
    'text',
    'kind',
    'due',
    'date',
    'time',
    'repeat',
    'againEvery',
    'againUntil',
    'note',
  ]);
  if (!allowed.ok) return allowed;
  const id = checkId(payload.id);
  if (!id.ok) return id;
  const patch = {};
  if (payload.text !== undefined) {
    const text = checkText(payload.text);
    if (!text.ok) return text;
    patch.text = text.value;
  }
  let kind = null;
  if (payload.kind !== undefined) {
    const checked = checkKind(payload.kind);
    if (!checked.ok) return checked;
    kind = checked.value;
    patch.kind = kind;
  }
  if (payload.due !== undefined) {
    const due = checkNullableDate(payload.due, 'due');
    if (!due.ok) return due;
    if (kind === 'timed' && due.value !== null) {
      return { ok: false, message: 'due is only for a to-do.' };
    }
    patch.due = due.value;
  }
  if (payload.date !== undefined) {
    const date = checkNullableDate(payload.date, 'date');
    if (!date.ok) return date;
    if (kind === 'todo' && date.value !== null) {
      return { ok: false, message: 'A to-do has no date.' };
    }
    patch.date = date.value;
  }
  if (payload.time !== undefined) {
    const time = checkNullableTime(payload.time, 'time');
    if (!time.ok) return time;
    if (kind === 'todo' && time.value !== null) {
      return { ok: false, message: 'A to-do has no time.' };
    }
    patch.time = time.value;
  }
  if (payload.repeat !== undefined) {
    const repeat = checkRepeat(payload.repeat);
    if (!repeat.ok) return repeat;
    if (kind === 'todo' && repeat.value !== 'none') {
      return { ok: false, message: 'repeat is only for a timed reminder.' };
    }
    patch.repeat = repeat.value;
  }
  if (payload.againEvery !== undefined) {
    const againEvery = checkAgainEvery(payload.againEvery);
    if (!againEvery.ok) return againEvery;
    patch.againEvery = againEvery.value;
  }
  if (payload.againUntil !== undefined) {
    const againUntil = checkAgainUntil(payload.againUntil);
    if (!againUntil.ok) return againUntil;
    if (againUntil.value !== null && payload.againEvery === null) {
      return { ok: false, message: 'Keep reminding until needs keep reminding every.' };
    }
    patch.againUntil = againUntil.value;
  }
  if (payload.note !== undefined) {
    const note = checkNote(payload.note);
    if (!note.ok) return note;
    patch.note = note.value;
  }
  if (Object.keys(patch).length === 0) {
    return { ok: false, message: 'Give at least one field to change.' };
  }
  return {
    ok: true,
    method: 'PATCH',
    path: `/api/reminders/${id.value}`,
    body: { ...changeMeta(), ...patch },
    timeoutMs: 15000,
  };
}

function planActionOnly(payload, method, buildPath, withBody) {
  const allowed = onlyFields(payload, ['id']);
  if (!allowed.ok) return allowed;
  const id = checkId(payload.id);
  if (!id.ok) return id;
  return {
    ok: true,
    method,
    path: buildPath(id.value),
    ...(withBody ? { body: changeMeta() } : {}),
    timeoutMs: 15000,
  };
}

/**
 * Turn one narrow action into a fixed method, path and body.
 * @returns {{ ok: true, method: string, path: string, body?: unknown, timeoutMs?: number } | { ok: false, message: string }}
 */
export function planTodosAction(action, payload = {}) {
  if (typeof action !== 'string' || !TODOS_ACTIONS.includes(action)) {
    return { ok: false, message: 'This task action is not available.' };
  }
  if (action === 'todos') {
    const allowed = onlyFields(payload, []);
    if (!allowed.ok) return allowed;
    return { ok: true, method: 'GET', path: '/api/todos' };
  }
  if (action === 'reminders') {
    const allowed = onlyFields(payload, []);
    if (!allowed.ok) return allowed;
    return { ok: true, method: 'GET', path: '/api/reminders?full=1' };
  }
  if (action === 'reminder-create') return planCreate(payload);
  if (action === 'reminder-update') return planUpdate(payload);
  if (action === 'reminder-done') {
    return planActionOnly(payload, 'POST', (id) => `/api/reminders/${id}/done`, true);
  }
  if (action === 'reminder-undo') {
    return planActionOnly(payload, 'POST', (id) => `/api/reminders/${id}/undo`, true);
  }
  return planActionOnly(payload, 'DELETE', (id) => `/api/reminders/${id}`, false);
}

function plainMessage(message, fallback) {
  const text = typeof message === 'string' ? message.trim() : '';
  return text && text.length <= 300 ? text : fallback;
}

function looksOffline(message) {
  return /not reachable|not running|did not answer|ECONNREFUSED|socket|starting|closed/i.test(
    String(message || ''),
  );
}

/**
 * Run one task action through the given transport.
 * `call(method, path, options)` returns `{ status, json }` or throws an Error.
 * @returns {Promise<{ ok: true, data: unknown } | { ok: false, message: string, off?: boolean, status?: number }>}
 */
export async function todosRequest(call, action, payload = {}) {
  const plan = planTodosAction(action, payload);
  if (!plan.ok) return { ok: false, message: plan.message };
  if (typeof call !== 'function') return { ok: false, off: true, message: SERVICE_OFF_MESSAGE };
  let answer;
  try {
    answer = await call(plan.method, plan.path, {
      ...(plan.body !== undefined ? { body: plan.body } : {}),
      timeoutMs: plan.timeoutMs ?? 15000,
    });
  } catch (error) {
    const message = plainMessage(error && error.message, SERVICE_OFF_MESSAGE);
    if (looksOffline(message)) return { ok: false, off: true, message: SERVICE_OFF_MESSAGE };
    return { ok: false, message };
  }
  if (!answer || typeof answer !== 'object') {
    return { ok: false, off: true, message: SERVICE_OFF_MESSAGE };
  }
  const status = Number(answer.status ?? 0);
  if (status >= 400) {
    const body = answer.json && typeof answer.json === 'object' ? answer.json : null;
    const message = plainMessage(body && body.error, 'The task could not be saved.');
    return { ok: false, status, message };
  }
  return { ok: true, data: answer.json ?? null };
}

export default { planTodosAction, todosRequest, isReminderId, SERVICE_OFF_MESSAGE, TODOS_ACTIONS };
