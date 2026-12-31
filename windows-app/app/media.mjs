// TASK-2P A: narrow My Agent media calls for the Windows window.
// Only fixed actions, fixed paths and checked fields go to the media service
// at 127.0.0.1:4320 (/api/media/models, /settings, /key). No free address and
// no second copy of any setting on Windows. The key is never sent to a page.

export const SERVICE_OFF_MESSAGE = 'My apps is not running on this PC. Start My Agent again.';
export const MEDIA_ACTIONS = [
  'models',
  'settings',
  'patch-settings',
  'key-status',
  'key-put',
  'key-remove',
  'key-connect',
  'jobs',
  'job-stop',
  'job-retry',
  'job-confirm',
  'job-cancel',
];

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._~/:@-]{0,119}$/;
const CONNECT_URL = /^https:\/\//;
const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function onlyFields(payload, allowed) {
  if (!isPlain(payload)) return { ok: false, message: 'The request is not valid.' };
  for (const key of Object.keys(payload)) {
    if (!allowed.includes(key)) return { ok: false, message: `The field "${String(key).slice(0, 40)}" is not allowed.` };
  }
  return { ok: true };
}

function checkModelId(value, name) {
  if (typeof value !== 'string' || !MODEL_ID.test(value)) {
    return { ok: false, message: `${name} must be a model id from the list.` };
  }
  return { ok: true, value };
}

function checkLimit(value, name, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) {
    return { ok: false, message: `${name} must be a number from 0 to ${max}.` };
  }
  return { ok: true, value };
}

function checkJobId(value) {
  if (typeof value !== 'string' || !JOB_ID.test(value)) {
    return { ok: false, message: 'The job id must be a UUID.' };
  }
  return { ok: true, value };
}

function checkEstimate(value) {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return { ok: false, message: 'The price must be the number you saw, or null for an unknown price.' };
  }
  return { ok: true, value };
}

function checkKey(value) {
  if (typeof value !== 'string') return { ok: false, message: 'The key must be text.' };
  const key = value.trim();
  if (key.length < 8 || key.length > 512 || /[\s\u0000-\u001f\u007f]/.test(key)) {
    return { ok: false, message: 'The key is not a valid OpenRouter key.' };
  }
  return { ok: true, value: key };
}

/**
 * Turn one narrow action into a fixed method, path and body.
 * @returns {{ ok: true, method: string, path: string, body?: unknown, timeoutMs?: number } | { ok: false, message: string }}
 */
export function planMediaAction(action, payload = {}) {
  if (!MEDIA_ACTIONS.includes(action)) return { ok: false, message: 'This media action is not available.' };
  if (action === 'models') {
    const checked = onlyFields(payload, ['kind', 'refresh']);
    if (!checked.ok) return checked;
    if (payload.kind !== 'picture' && payload.kind !== 'video') {
      return { ok: false, message: 'Choose picture or video.' };
    }
    if (payload.refresh !== undefined && typeof payload.refresh !== 'boolean') {
      return { ok: false, message: 'refresh must be true or false.' };
    }
    const path = `/api/media/models?kind=${payload.kind}${payload.refresh ? '&refresh=1' : ''}`;
    return { ok: true, method: 'GET', path, timeoutMs: 35000 };
  }
  if (action === 'settings') {
    const checked = onlyFields(payload, []);
    if (!checked.ok) return checked;
    return { ok: true, method: 'GET', path: '/api/media/settings' };
  }
  if (action === 'patch-settings') {
    const checked = onlyFields(payload, [
      'defaultPictureModel',
      'defaultVideoModel',
      'dailyLimitUsd',
      'monthlyLimitUsd',
    ]);
    if (!checked.ok) return checked;
    const body = {};
    if (payload.defaultPictureModel !== undefined) {
      const model = checkModelId(payload.defaultPictureModel, 'The picture model');
      if (!model.ok) return model;
      body.defaultPictureModel = model.value;
    }
    if (payload.defaultVideoModel !== undefined) {
      const model = checkModelId(payload.defaultVideoModel, 'The video model');
      if (!model.ok) return model;
      body.defaultVideoModel = model.value;
    }
    if (payload.dailyLimitUsd !== undefined) {
      const limit = checkLimit(payload.dailyLimitUsd, 'The daily limit', 10000);
      if (!limit.ok) return limit;
      body.dailyLimitUsd = limit.value;
    }
    if (payload.monthlyLimitUsd !== undefined) {
      const limit = checkLimit(payload.monthlyLimitUsd, 'The monthly limit', 100000);
      if (!limit.ok) return limit;
      body.monthlyLimitUsd = limit.value;
    }
    if (Object.keys(body).length === 0) return { ok: false, message: 'Choose a setting to change.' };
    return { ok: true, method: 'PATCH', path: '/api/media/settings', body };
  }
  if (action === 'key-status') {
    const checked = onlyFields(payload, []);
    if (!checked.ok) return checked;
    return { ok: true, method: 'GET', path: '/api/media/key' };
  }
  if (action === 'key-put') {
    const checked = onlyFields(payload, ['key']);
    if (!checked.ok) return checked;
    const key = checkKey(payload.key);
    if (!key.ok) return key;
    return { ok: true, method: 'PUT', path: '/api/media/key', body: { key: key.value } };
  }
  if (action === 'key-remove') {
    const checked = onlyFields(payload, []);
    if (!checked.ok) return checked;
    return { ok: true, method: 'DELETE', path: '/api/media/key' };
  }
  if (action === 'key-connect') {
    const checked = onlyFields(payload, []);
    if (!checked.ok) return checked;
    return { ok: true, method: 'POST', path: '/api/media/key/connect', body: {} };
  }
  if (action === 'jobs') {
    const checked = onlyFields(payload, []);
    if (!checked.ok) return checked;
    return { ok: true, method: 'GET', path: '/api/media/jobs' };
  }
  if (action === 'job-stop' || action === 'job-retry' || action === 'job-cancel') {
    const checked = onlyFields(payload, ['id']);
    if (!checked.ok) return checked;
    const id = checkJobId(payload.id);
    if (!id.ok) return id;
    const verb = action === 'job-stop' ? 'stop' : action === 'job-retry' ? 'retry' : 'cancel';
    return { ok: true, method: 'POST', path: `/api/media/jobs/${id.value}/${verb}`, body: {} };
  }
  // job-confirm: the owner says yes to the price shown, or to an unknown price.
  const checked = onlyFields(payload, ['id', 'estimate']);
  if (!checked.ok) return checked;
  const id = checkJobId(payload.id);
  if (!id.ok) return id;
  if (payload.estimate === undefined) {
    return { ok: false, message: 'The price you saw is needed to confirm.' };
  }
  const estimate = checkEstimate(payload.estimate);
  if (!estimate.ok) return estimate;
  return {
    ok: true,
    method: 'POST',
    path: `/api/media/jobs/${id.value}/confirm`,
    body: { estimate: estimate.value },
  };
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
 * Run one media action through the given transport.
 * `call(method, path, options)` returns `{ status, json }` or throws an Error.
 * @returns {Promise<{ ok: true, data: unknown } | { ok: false, message: string, off?: boolean }>}
 */
export async function mediaRequest(call, action, payload = {}) {
  const plan = planMediaAction(action, payload);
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
  if (!answer || typeof answer !== 'object') return { ok: false, off: true, message: SERVICE_OFF_MESSAGE };
  const status = Number(answer.status ?? 0);
  if (status >= 400) {
    const body = answer.json && typeof answer.json === 'object' ? answer.json : null;
    const message = plainMessage(body && body.error, 'The media settings could not be saved.');
    return { ok: false, status, message };
  }
  return { ok: true, data: answer.json ?? null };
}

/** True when a connect answer carries a safe OpenRouter address. */
export function isSafeConnectUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2000) return false;
  if (!CONNECT_URL.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'openrouter.ai';
  } catch {
    return false;
  }
}

export default { planMediaAction, mediaRequest, isSafeConnectUrl, SERVICE_OFF_MESSAGE, MEDIA_ACTIONS };
