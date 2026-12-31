// OpenRouter client: model lists (kept 6 hours), pictures, videos, polling, downloads and key checks.
// No key is ever written to a log, an error text or an answer.

import fs from 'node:fs';

const DEFAULT_ORIGIN = 'https://openrouter.ai';
const LIST_TTL_MS = 6 * 60 * 60 * 1000;
const LIST_MAX_BYTES = 5 * 1024 * 1024;
const ENDPOINT_LIST_MAX_BYTES = 1024 * 1024;
const POLL_MAX_BYTES = 1024 * 1024;
const ERROR_MAX_BYTES = 64 * 1024;
const KEY_MAX_BYTES = 256 * 1024;
const AUTH_MAX_BYTES = 64 * 1024;
const VIDEO_HOSTS = ['openrouter.ai', 'eu.openrouter.ai', 'us.openrouter.ai'];

export const LIMITS = {
  listMs: 20000,
  pictureMs: 5 * 60 * 1000,
  pollMs: 30000,
  videoFileMs: 10 * 60 * 1000,
  videoPostMs: 60000,
  keyMs: 20000,
};

export class OpenRouterError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {{ retryAfterMs?: number | null, limitSource?: string | null, aborted?: boolean, cost?: number | null }} [extra]
   */
  constructor(status, code, message, extra = {}) {
    super(message);
    this.name = 'OpenRouterError';
    this.status = status;
    this.code = code;
    this.retryAfterMs = extra.retryAfterMs ?? null;
    this.limitSource = extra.limitSource ?? null;
    this.aborted = extra.aborted === true;
    this.cost = typeof extra.cost === 'number' && Number.isFinite(extra.cost) ? extra.cost : null;
  }
}

/**
 * Check OPENROUTER_ORIGIN. Only the real origin or a local test origin is allowed.
 * @param {string | undefined} raw
 * @returns {string}
 */
export function validateOrigin(raw) {
  if (raw === undefined || raw === '') return DEFAULT_ORIGIN;
  const value = String(raw).trim();
  const trimmed = value.endsWith('/') ? value.slice(0, -1) : value;
  if (trimmed === DEFAULT_ORIGIN) return DEFAULT_ORIGIN;
  const match = /^http:\/\/127\.0\.0\.1:(\d+)$/.exec(trimmed);
  if (match) {
    const port = Number(match[1]);
    if (Number.isSafeInteger(port) && port >= 1 && port <= 65535) return trimmed;
  }
  throw new Error('OPENROUTER_ORIGIN must be https://openrouter.ai or http://127.0.0.1:<port> for tests.');
}

/**
 * @param {string} origin
 */
function isTestOrigin(origin) {
  return origin !== DEFAULT_ORIGIN;
}

/**
 * Check a polling address or a video file address. Only https on the OpenRouter hosts and the
 * path /api/v1/videos/ are allowed (plus the local test origin for tests). No redirects.
 * @param {string} urlText
 * @param {string} origin
 * @param {{ file?: boolean }} [options]
 */
export function checkVideoUrl(urlText, origin, options = {}) {
  let url;
  try {
    url = new URL(String(urlText));
  } catch {
    throw new OpenRouterError(0, 'bad_address', 'The video address is not complete.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new OpenRouterError(0, 'bad_address', 'The video address must not have a user name or password.');
  }
  if (!url.pathname.startsWith('/api/v1/videos/')) {
    throw new OpenRouterError(0, 'bad_address', 'The video address is not from the OpenRouter video service.');
  }
  if (isTestOrigin(origin)) {
    const allowed = new URL(origin);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.port !== allowed.port) {
      throw new OpenRouterError(0, 'bad_address', 'The video address must be on the OpenRouter video service.');
    }
    return url;
  }
  if (url.protocol !== 'https:') {
    throw new OpenRouterError(0, 'bad_address', 'The video address must start with https://.');
  }
  if (!VIDEO_HOSTS.includes(url.hostname)) {
    throw new OpenRouterError(0, 'bad_address', 'The video address must be on the OpenRouter video service.');
  }
  if (url.port !== '' && url.port !== '443') {
    throw new OpenRouterError(0, 'bad_address', 'The video address must use port 443.');
  }
  return url;
}

/**
 * @param {string | null | undefined} header
 * @returns {number | null}
 */
function parseRetryAfter(header) {
  if (typeof header !== 'string' || header.trim() === '') return null;
  if (/^\d+$/.test(header.trim())) return Number(header.trim()) * 1000;
  const ms = Date.parse(header);
  if (Number.isFinite(ms)) return Math.max(0, ms - Date.now());
  return null;
}

/**
 * Clean one text from outside: remove the key and key-like tokens, control characters,
 * and keep at most 200 characters. Every text from outside passes here.
 * @param {unknown} text
 * @param {string | null} [key]
 */
export function sanitizeExternalText(text, key = null) {
  let out = text === null || text === undefined ? '' : String(text);
  if (typeof key === 'string' && key.length > 0) out = out.split(key).join('[key]');
  out = out.replace(/sk-or-[A-Za-z0-9._-]+/gi, '[key]');
  out = out.replace(/[\u0000-\u001f\u007f]+/g, ' ');
  return Array.from(out).slice(0, 200).join('');
}

/**
 * @param {Response} res
 * @param {number} maxBytes
 * @param {string | null} key
 */
async function readBodyLimited(res, maxBytes, key) {
  const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
  if (!reader) return Buffer.alloc(0);
  /** @type {Buffer[]} */
  const chunks = [];
  let total = 0;
  while (true) {
    const step = await reader.read();
    if (step.done) break;
    const value = Buffer.from(step.value);
    total += value.length;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // The stream is already gone.
      }
      throw new OpenRouterError(0, 'too_large', 'OpenRouter sent an answer that is too large.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * @param {number} status
 * @param {Record<string, any> | null} body
 * @param {Headers} headers
 * @param {string | null} key
 */
function mapHttpError(status, body, headers, key) {
  const err = body && typeof body === 'object' && body.error && typeof body.error === 'object' ? body.error : {};
  const code = typeof err.code === 'string' || typeof err.code === 'number' ? String(err.code) : '';
  const metadata = err.metadata && typeof err.metadata === 'object' ? err.metadata : {};
  const limitSource = typeof metadata.limit_source === 'string' ? metadata.limit_source : null;
  const messageText = sanitizeExternalText(typeof err.message === 'string' ? err.message : '', key);
  const lower = `${code} ${messageText}`.toLowerCase();
  const retryAfterMs = parseRetryAfter(headers.get('retry-after'));
  let message;
  if (status === 401) {
    message = 'OpenRouter refused the key. Check the key in settings.';
  } else if (status === 402) {
    message = limitSource && limitSource.toLowerCase().includes('key')
      ? 'The key reached its limit at OpenRouter. Raise the key limit or use another key.'
      : 'There is not enough money at OpenRouter. Add money or raise the limit.';
  } else if (status === 403) {
    if (lower.includes('moderat') || lower.includes('content') || lower.includes('safety') || lower.includes('policy')) {
      message = 'The maker refused this prompt. Change the prompt and try again.';
    } else if (lower.includes('limit')) {
      message = 'OpenRouter refused the request because of a limit.';
    } else {
      message = 'OpenRouter refused this request.';
    }
  } else if (status === 429) {
    message = 'The maker is busy. Try again in a moment.';
  } else if (status >= 500) {
    message = 'OpenRouter had a problem. Try again later.';
  } else if (status === 400) {
    const detail = messageText.trim().slice(0, 200);
    message = detail === '' ? 'The maker refused the request.' : `The maker refused the request: ${detail}`;
  } else {
    message = `OpenRouter answered ${status}.`;
  }
  return new OpenRouterError(status, code || `http_${status}`, message, { retryAfterMs, limitSource });
}

/**
 * Plain sentence for any OpenRouter failure. Never contains the key.
 * @param {unknown} err
 * @param {string | null} [key]
 * @returns {string}
 */
export function plainOpenRouterError(err, key = null) {
  if (err instanceof OpenRouterError) return sanitizeExternalText(err.message, key);
  const raw = err && typeof err === 'object' && 'message' in err ? String(err.message) : '';
  return sanitizeExternalText(raw === '' ? 'OpenRouter could not be reached.' : raw, key);
}

/**
 * @param {{ origin: string, signal?: AbortSignal, fetchImpl?: typeof fetch, listTtlMs?: number }} options
 */
export function createOpenRouterClient({ origin, signal, fetchImpl = globalThis.fetch, listTtlMs = LIST_TTL_MS }) {
  /** @type {Map<string, { models: any[], fetchedAt: number, stale: boolean }>} */
  const cache = new Map();

  /**
   * One HTTP request with a timeout, a byte limit and no redirects.
   * @param {{ method?: string, url: string, headers?: Record<string, string>, body?: string, timeoutMs: number, maxBytes: number, key?: string | null }} options
   */
  async function request(options) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs);
    const onStop = () => controller.abort();
    const callSignal = options.signal;
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onStop, { once: true });
    }
    if (callSignal) {
      if (callSignal.aborted) controller.abort();
      else callSignal.addEventListener('abort', onStop, { once: true });
    }
    try {
      const res = await fetchImpl(options.url, {
        method: options.method ?? 'GET',
        headers: options.headers ?? {},
        body: options.body,
        redirect: 'manual',
        signal: controller.signal,
      });
      let buffer;
      try {
        buffer = await readBodyLimited(res, options.maxBytes, options.key ?? null);
      } catch (err) {
        if (err instanceof OpenRouterError) throw err;
        throw err;
      }
      const text = buffer.toString('utf8');
      let json = null;
      if (text !== '') {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      return { status: res.status, headers: res.headers, json, text };
    } catch (err) {
      if (err instanceof OpenRouterError) throw err;
      if (controller.signal.aborted) {
        throw new OpenRouterError(0, timedOut ? 'timeout' : 'aborted', timedOut
          ? 'OpenRouter took too long to answer.'
          : 'The request was stopped.', { aborted: !timedOut });
      }
      throw new OpenRouterError(0, 'network', 'OpenRouter could not be reached.');
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onStop);
      if (callSignal) callSignal.removeEventListener('abort', onStop);
    }
  }

  /**
   * @param {string} method
   * @param {string} path
   * @param {Record<string, any>} body
   * @param {string} key
   * @param {number} timeoutMs
   * @param {number} maxBytes
   * @param {Record<string, string>} [extraHeaders]
   * @param {AbortSignal} [callSignal]
   */
  async function jsonWithKey(method, path, body, key, timeoutMs, maxBytes, extraHeaders = {}, callSignal = undefined) {
    const res = await request({
      method,
      url: origin + path,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'my-apps',
        ...extraHeaders,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      timeoutMs,
      maxBytes,
      key,
      signal: callSignal,
    });
    if (res.status < 200 || res.status >= 300) {
      throw mapHttpError(res.status, res.json, res.headers, key);
    }
    if (res.json === null || typeof res.json !== 'object') {
      throw new OpenRouterError(0, 'bad_json', 'OpenRouter sent an answer that could not be read.');
    }
    return res.json;
  }

  /**
   * @param {string} path
   */
  async function getJsonNoKey(path, maxBytes) {
    const res = await request({
      url: origin + path,
      headers: { Accept: 'application/json', 'User-Agent': 'my-apps' },
      timeoutMs: LIMITS.listMs,
      maxBytes,
    });
    if (res.status < 200 || res.status >= 300) {
      throw mapHttpError(res.status, res.json, res.headers, null);
    }
    if (res.json === null || typeof res.json !== 'object') {
      throw new OpenRouterError(0, 'bad_json', 'OpenRouter sent a model list that could not be read.');
    }
    return res.json;
  }

  /**
   * Fetch the price list for one picture model. A failure throws so callers keep the old price and mark it stale.
   * @param {any} model
   */
  async function fetchImageEndpoints(model) {
    if (model && model.endpoints && typeof model.endpoints === 'object' && Array.isArray(model.endpoints.endpoints)) {
      return model.endpoints.endpoints;
    }
    const path = model && typeof model.endpoints === 'string' ? model.endpoints : null;
    if (path === null || path === '') return [];
    let url;
    try {
      url = new URL(path, origin);
    } catch {
      return [];
    }
    const base = new URL(origin);
    if (url.origin !== base.origin) return [];
    if (!url.pathname.startsWith('/api/v1/images/models/')) return [];
    const res = await request({
      url: url.href,
      headers: { Accept: 'application/json', 'User-Agent': 'my-apps' },
      timeoutMs: LIMITS.listMs,
      maxBytes: ENDPOINT_LIST_MAX_BYTES,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new OpenRouterError(res.status, `http_${res.status}`, 'OpenRouter could not give the price list.');
    }
    if (res.json && Array.isArray(res.json.endpoints)) return res.json.endpoints;
    if (Array.isArray(res.json)) return res.json;
    throw new OpenRouterError(0, 'bad_answer', 'OpenRouter sent a price list that could not be read.');
  }

  /**
   * Raw model list from OpenRouter (no key).
   * @param {'picture' | 'video'} kind
   */
  async function fetchModels(kind) {
    const path = kind === 'picture' ? '/api/v1/images/models' : '/api/v1/videos/models';
    const json = await getJsonNoKey(path, LIST_MAX_BYTES);
    const data = Array.isArray(json.data) ? json.data : [];
    if (kind === 'picture') {
      const previous = cache.get('picture')?.models ?? [];
      const oldById = new Map(previous.map((one) => [one.id, one]));
      const models = [];
      let anyStale = false;
      for (const item of data) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
        let endpoints;
        let priceStale = false;
        try {
          endpoints = await fetchImageEndpoints(item);
        } catch {
          const old = oldById.get(item.id);
          endpoints = old && Array.isArray(old._endpoints) ? old._endpoints : [];
          priceStale = true;
          anyStale = true;
        }
        models.push({ ...item, _endpoints: endpoints, _priceStale: priceStale });
      }
      return { models, stale: anyStale };
    }
    const models = data.filter((item) => item && typeof item === 'object' && typeof item.id === 'string');
    return { models, stale: false };
  }

  /**
   * Model catalog. Kept for 6 hours. When the network is down an old list is used and marked stale.
   * @param {'picture' | 'video'} kind
   */
  async function getCatalog(kind) {
    const now = Date.now();
    const cached = cache.get(kind);
    if (cached && now - cached.fetchedAt < listTtlMs) {
      return { kind, models: cached.models, fetchedAt: cached.fetchedAt, stale: cached.stale };
    }
    try {
      const fetched = await fetchModels(kind);
      const entry = { models: fetched.models, fetchedAt: now, stale: fetched.stale };
      cache.set(kind, entry);
      return { kind, models: fetched.models, fetchedAt: now, stale: fetched.stale };
    } catch (err) {
      if (cached) {
        const staleModels = cached.models.map((one) => ({ ...one, _priceStale: true }));
        return { kind, models: staleModels, fetchedAt: cached.fetchedAt, stale: true, reason: plainOpenRouterError(err) };
      }
      throw err;
    }
  }

  /**
   * Fresh list for one kind, used when confirming a price.
   * @param {'picture' | 'video'} kind
   */
  async function refreshModels(kind) {
    const fetched = await fetchModels(kind);
    cache.set(kind, { models: fetched.models, fetchedAt: Date.now(), stale: fetched.stale });
    return fetched.models;
  }

  /**
   * Fresh price list for one picture model, used when confirming a price. Throws when it cannot be read.
   * @param {any} model
   */
  async function refreshImageEndpoints(model) {
    return await fetchImageEndpoints(model);
  }

  /**
   * Check a key at OpenRouter. data.label is never kept or passed on.
   * @param {string} key
   */
  async function checkKey(key) {
    const json = await jsonWithKey('GET', '/api/v1/key', undefined, key, LIMITS.keyMs, KEY_MAX_BYTES);
    const data = json.data && typeof json.data === 'object' ? json.data : {};
    const numberOrNull = (/** @type {unknown} */ value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
    return {
      limit: numberOrNull(data.limit),
      remaining: numberOrNull(data.limit_remaining),
      usageMonthly: numberOrNull(data.usage_monthly),
    };
  }

  /**
   * Exchange a one-tap connection code for a key (PKCE S256).
   * No redirects; the answer size and time are limited. Never puts the code or verifier in an error.
   * @param {{ code: string, verifier: string, timeoutMs?: number }} options
   */
  async function exchangeKey({ code, verifier, timeoutMs = LIMITS.keyMs }) {
    const res = await request({
      method: 'POST',
      url: origin + '/api/v1/auth/keys',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'my-apps',
      },
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }),
      timeoutMs,
      maxBytes: AUTH_MAX_BYTES,
    });
    if (res.status >= 300 && res.status < 400) {
      throw new OpenRouterError(res.status, 'redirect', 'OpenRouter answered with a redirect.');
    }
    if (res.status === 400 || res.status === 403) {
      throw new OpenRouterError(res.status, 'bad_code', 'The OpenRouter connection code is wrong, used or expired.');
    }
    if (res.status < 200 || res.status >= 300) {
      throw new OpenRouterError(res.status, `http_${res.status}`, 'OpenRouter could not connect the key.');
    }
    if (res.json === null || typeof res.json !== 'object' || typeof res.json.key !== 'string' || res.json.key === '') {
      throw new OpenRouterError(0, 'bad_answer', 'OpenRouter sent an answer that could not be read.');
    }
    return { key: res.json.key };
  }

  /**
   * One picture request. One request makes one picture.
   * @param {{ key: string, body: Record<string, any>, maxBytes: number, signal?: AbortSignal }} options
   */
  async function postImage({ key, body, maxBytes, signal: callSignal = undefined }) {
    const json = await jsonWithKey('POST', '/api/v1/images', body, key, LIMITS.pictureMs, maxBytes, {}, callSignal);
    const usage = json.usage && typeof json.usage === 'object' ? json.usage : {};
    const cost = typeof usage.cost === 'number' && Number.isFinite(usage.cost) ? usage.cost : null;
    const data = Array.isArray(json.data) ? json.data : [];
    if (data.length < 1) throw new OpenRouterError(0, 'bad_answer', 'The maker sent no picture.', { cost });
    const item = data[0];
    if (!item || typeof item.b64_json !== 'string') {
      throw new OpenRouterError(0, 'bad_answer', 'The maker sent no picture.', { cost });
    }
    const bytes = Buffer.from(item.b64_json, 'base64');
    if (bytes.length === 0) throw new OpenRouterError(0, 'bad_answer', 'The maker sent no picture.', { cost });
    return { bytes, mediaType: typeof item.media_type === 'string' ? item.media_type : null, cost };
  }

  /**
   * Start a video job with an idempotency key.
   * @param {{ key: string, idempotencyKey: string, body: Record<string, any> }} options
   */
  async function postVideo({ key, idempotencyKey, body }) {
    const json = await jsonWithKey('POST', '/api/v1/videos', body, key, LIMITS.videoPostMs, POLL_MAX_BYTES, {
      'Idempotency-Key': idempotencyKey,
    });
    if (typeof json.id !== 'string' || typeof json.polling_url !== 'string') {
      throw new OpenRouterError(0, 'bad_answer', 'OpenRouter did not give a video job.');
    }
    checkVideoUrl(json.polling_url, origin);
    return json;
  }

  /**
   * One poll of a video job.
   * @param {{ key: string, url: string }} options
   */
  async function pollVideo({ key, url }) {
    const checked = checkVideoUrl(url, origin);
    const res = await request({
      url: checked.href,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: 'application/json',
        'User-Agent': 'my-apps',
      },
      timeoutMs: LIMITS.pollMs,
      maxBytes: POLL_MAX_BYTES,
      key,
    });
    if (res.status >= 300 && res.status < 400) {
      throw new OpenRouterError(res.status, 'redirect', 'The video address redirected. Redirects are not followed.');
    }
    if (res.status < 200 || res.status >= 300) {
      throw mapHttpError(res.status, res.json, res.headers, key);
    }
    if (res.json === null || typeof res.json !== 'object') {
      throw new OpenRouterError(0, 'bad_json', 'OpenRouter sent a poll answer that could not be read.');
    }
    return res.json;
  }

  /**
   * Download a video straight to disk. Bodies are counted while reading.
   * @param {{ key: string, url: string, destPath: string, maxBytes: number }} options
   */
  async function downloadVideo({ key, url, destPath, maxBytes }) {
    const checked = checkVideoUrl(url, origin, { file: true });
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, LIMITS.videoFileMs);
    const onStop = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onStop, { once: true });
    }
    let out = null;
    try {
      const res = await fetchImpl(checked.href, {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'my-apps' },
        redirect: 'manual',
        signal: controller.signal,
      });
      if (res.status >= 300 && res.status < 400) {
        try { await res.body?.cancel(); } catch { /* already gone */ }
        throw new OpenRouterError(res.status, 'redirect', 'The video file address redirected. Redirects are not followed.');
      }
      if (res.status < 200 || res.status >= 300) {
        const body = await readBodyLimited(res, ERROR_MAX_BYTES, key).catch(() => Buffer.alloc(0));
        let json = null;
        try { json = JSON.parse(body.toString('utf8')); } catch { json = null; }
        throw mapHttpError(res.status, json, res.headers, key);
      }
      const reader = res.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
      if (!reader) throw new OpenRouterError(0, 'bad_answer', 'The video file had no body.');
      out = fs.createWriteStream(destPath, { flags: 'wx' });
      let total = 0;
      while (true) {
        const step = await reader.read();
        if (step.done) break;
        const chunk = Buffer.from(step.value);
        total += chunk.length;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch { /* already gone */ }
          throw new OpenRouterError(0, 'too_large', 'The video file is too large.');
        }
        if (!out.write(chunk)) {
          await new Promise((resolve, reject) => {
            out.once('drain', resolve);
            out.once('error', reject);
          });
        }
      }
      await new Promise((resolve, reject) => {
        out.once('finish', resolve);
        out.once('error', reject);
        out.end();
      });
      out = null;
      return { size: total };
    } catch (err) {
      if (out) {
        try { out.destroy(); } catch { /* already gone */ }
      }
      try { fs.unlinkSync(destPath); } catch { /* no temp file */ }
      if (err instanceof OpenRouterError) throw err;
      if (controller.signal.aborted) {
        throw new OpenRouterError(0, timedOut ? 'timeout' : 'aborted', timedOut
          ? 'The video file took too long to load.'
          : 'The video download was stopped.', { aborted: !timedOut });
      }
      throw new OpenRouterError(0, 'network', 'The video file could not be loaded.');
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onStop);
    }
  }

  /**
   * Models already kept in the list cache, without a network call.
   * @param {'picture' | 'video'} kind
   */
  function peekCatalog(kind) {
    return cache.get(kind)?.models ?? null;
  }

  return {
    origin,
    getCatalog,
    peekCatalog,
    refreshModels,
    refreshImageEndpoints,
    checkKey,
    exchangeKey,
    postImage,
    postVideo,
    pollVideo,
    downloadVideo,
  };
}
