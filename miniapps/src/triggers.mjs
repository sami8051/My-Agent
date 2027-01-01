// Feature #9: triggers that start when something happens (web page change, webhook, phone event).
// Trigger payloads are never the owner's own instruction: every event has origin 'trigger'
// and countsAsOwnerWord false, so approvals stay just as strict as before.

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import dns from 'node:dns';
import { AppError, isPlainObject } from './checks.mjs';

export const MIN_WEBPAGE_INTERVAL_MINUTES = 15;
export const MAX_WEBPAGE_INTERVAL_MINUTES = 1440;
export const DEFAULT_MAX_PER_HOUR = 4;
export const MAX_PER_HOUR_LIMIT = 20;
export const DEFAULT_HOURLY_BUDGET_USD = 0.25;
export const MIN_HOURLY_BUDGET_USD = 0.01;
export const MAX_HOURLY_BUDGET_USD = 10;
export const MAX_DIFF_CHARS = 4000;

export const TRIGGER_KINDS = ['webpage', 'webhook', 'phone_event'];
export const TRIGGER_ORIGIN = 'trigger';

const MAX_PAYLOAD_BYTES = 64 * 1024;
const MAX_TRIGGER_NAME = 80;
const MAX_EVENT_NAME = 40;
const EVENT_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/;
const HOUR_MS = 60 * 60 * 1000;

const TRIGGERS_SCHEMA = `
CREATE TABLE IF NOT EXISTS triggers (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  url TEXT,
  interval_minutes INTEGER,
  max_per_hour INTEGER NOT NULL,
  hourly_budget_usd REAL NOT NULL,
  events TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  webhook_key_hash TEXT,
  last_snapshot TEXT,
  last_checked_at TEXT,
  last_run_at TEXT,
  window_hour INTEGER NOT NULL DEFAULT 0,
  runs_this_hour INTEGER NOT NULL DEFAULT 0,
  cost_this_hour_usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trigger_events (
  id TEXT PRIMARY KEY,
  trigger_id TEXT NOT NULL REFERENCES triggers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  event_type TEXT NOT NULL,
  event_name TEXT,
  payload TEXT,
  diff_text TEXT,
  added_lines INTEGER NOT NULL DEFAULT 0,
  removed_lines INTEGER NOT NULL DEFAULT 0,
  origin TEXT NOT NULL,
  counts_as_owner_word INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS trigger_events_trigger ON trigger_events(trigger_id, created_at);
`;

/**
 * @param {number} a
 * @param {number} b
 * @param {number} c
 * @param {number} d
 */
function isPrivateIpv4(a, b, c, d) {
  if (![a, b, c, d].every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) return true;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local and metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast and reserved
  return false;
}

/**
 * @param {string} host
 * @returns {number[] | null}
 */
function parseIpv6(host) {
  let text = host.toLowerCase();
  const lastColon = text.lastIndexOf(':');
  if (lastColon === -1) return null;
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const parts = tail.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const doubleIndex = text.indexOf('::');
  /** @type {string[]} */
  let groups;
  if (doubleIndex !== -1) {
    const head = text.slice(0, doubleIndex);
    const rest = text.slice(doubleIndex + 2);
    const headParts = head === '' ? [] : head.split(':');
    const restParts = rest === '' ? [] : rest.split(':');
    const missing = 8 - headParts.length - restParts.length;
    if (missing < 0) return null;
    groups = [...headParts, ...Array(missing).fill('0'), ...restParts];
  } else {
    groups = text.split(':');
  }
  if (groups.length !== 8) return null;
  const nums = groups.map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : NaN));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return nums;
}

/**
 * True when an IPv6 host is loopback, unspecified, ULA (fc00::/7), link-local (fe80::/10),
 * or an IPv4-mapped private address.
 * @param {string} host
 */
function isPrivateIpv6(host) {
  const nums = parseIpv6(host);
  if (nums === null) return true;
  if (nums.every((n) => n === 0)) return true; // ::
  if (nums.slice(0, 7).every((n) => n === 0) && nums[7] === 1) return true; // ::1
  if ((nums[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 (includes fd00:ec2::254)
  if ((nums[0] & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((nums[0] & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (nums[0] === 0 && nums[1] === 0 && nums[2] === 0 && nums[3] === 0 && nums[4] === 0
    && (nums[5] === 0xffff || nums[5] === 0)) {
    const a = nums[6] >> 8;
    const b = nums[6] & 0xff;
    const c = nums[7] >> 8;
    const d = nums[7] & 0xff;
    if (isPrivateIpv4(a, b, c, d)) return true;
  }
  return false;
}

/**
 * The raw host part of a URL text, without user name, password or port, in lower case.
 * Bracketed IPv6 hosts keep their brackets.
 * @param {string} text
 */
function rawUrlHost(text) {
  const match = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]*)/.exec(text);
  if (!match) return '';
  let authority = match[1];
  const at = authority.lastIndexOf('@');
  if (at !== -1) authority = authority.slice(at + 1);
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']');
    return (end === -1 ? authority : authority.slice(0, end + 1)).toLowerCase();
  }
  const colon = authority.indexOf(':');
  if (colon !== -1) authority = authority.slice(0, colon);
  return authority.toLowerCase();
}

/**
 * True when a host text is an all-numeric, hex or octal IPv4 form, or has a
 * label with a leading zero, instead of a normal domain name or a canonical
 * four-octet decimal IPv4 address.
 * @param {string} host
 */
function isNonCanonicalIpv4Host(host) {
  const lower = host.replace(/\.+$/, '');
  if (lower === '') return true;
  const labels = lower.split('.');
  for (const label of labels) {
    if (label.length > 1 && (/^0\d/.test(label) || /^0x[0-9a-f]+$/i.test(label))) return true;
  }
  const canonical = labels.length === 4
    && labels.every((label) => /^\d{1,3}$/.test(label)
      && !(label.length > 1 && label.startsWith('0'))
      && Number(label) <= 255);
  if (canonical) return false;
  if (labels.every((label) => /^(?:0x[0-9a-f]+|\d+)$/i.test(label))) return true;
  if (labels.every((label) => /^[0-9a-f]+$/i.test(label)) && labels.some((label) => /^\d+$/.test(label))) return true;
  return false;
}

/**
 * Allow only http/https URLs whose host is a public address. Refuses loopback, LAN,
 * link-local and metadata addresses, IPv6 local addresses, credentials in the URL,
 * numeric shorthand hosts and other schemes such as file:.
 * @param {unknown} rawUrl
 * @returns {string} the trimmed address
 */
export function validateTriggerUrl(rawUrl) {
  if (typeof rawUrl !== 'string') throw new AppError(400, 'url must be text, for example https://example.com/page.');
  const text = rawUrl.trim();
  if (text === '' || text.length > 2048) {
    throw new AppError(400, 'url must be 1 to 2048 characters, for example https://example.com/page.');
  }
  if (/[\u0000-\u001f\u007f\s]/.test(text)) {
    throw new AppError(400, 'url must not have spaces or control characters.');
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new AppError(400, 'url must be a valid http or https address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AppError(400, 'url must use http or https.');
  }
  if (url.username !== '' || url.password !== '') {
    throw new AppError(400, 'url must not have a user name or password.');
  }
  const rawHost = rawUrlHost(text);
  if (rawHost !== '' && !rawHost.startsWith('[') && isNonCanonicalIpv4Host(rawHost)) {
    throw new AppError(400, 'url must use a standard host name or a standard IPv4 address, not a numeric shorthand.');
  }
  let host = url.hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host === '') throw new AppError(400, 'url must have a public host name.');
  if (host.includes(':')) {
    if (isPrivateIpv6(host)) {
      throw new AppError(400, 'url must point to a public address, not a local or private one.');
    }
    return text;
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    const octets = host.split('.').map(Number);
    if (isPrivateIpv4(octets[0], octets[1], octets[2], octets[3])) {
      throw new AppError(400, 'url must point to a public address, not a local or private one.');
    }
    return text;
  }
  const lower = host.replace(/\.+$/, '');
  if (lower === '' || !lower.includes('.')) {
    throw new AppError(400, 'url must use a public host name, for example example.com.');
  }
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.local')
    || lower.endsWith('.internal') || lower.endsWith('.lan') || lower.endsWith('.home')
    || lower.endsWith('.home.arpa')) {
    throw new AppError(400, 'url must use a public host name, not a local one.');
  }
  return text;
}

/**
 * Validate a trigger URL and resolve its host name. Refuses the URL when the host
 * does not resolve or when ANY resolved address is loopback, private, link-local,
 * CGNAT, multicast, unspecified, ULA or metadata.
 * @param {unknown} rawUrl
 * @param {((hostname: string, options: { all: true }) => Promise<any>) | undefined} [lookupImpl]
 * @returns {Promise<string>} the trimmed address
 */
export async function resolveAndValidateTriggerUrl(rawUrl, lookupImpl) {
  const text = validateTriggerUrl(rawUrl);
  const url = new URL(text);
  let host = url.hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host.includes(':')) {
    if (isPrivateIpv6(host)) {
      throw new AppError(400, 'url must point to a public address, not a local or private one.');
    }
    return text;
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return text;
  const lookup = lookupImpl ?? dns.promises.lookup;
  let results;
  try {
    results = await lookup(host, { all: true });
  } catch {
    throw new AppError(400, 'url host name could not be resolved.');
  }
  const addresses = Array.isArray(results) ? results : (results ? [results] : []);
  if (addresses.length === 0) throw new AppError(400, 'url host name could not be resolved.');
  for (const entry of addresses) {
    const address = typeof entry === 'string'
      ? entry
      : (entry && typeof entry.address === 'string' ? entry.address : '');
    let ip = address.toLowerCase();
    if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
    if (ip === '') throw new AppError(400, 'url host name could not be resolved.');
    let isPrivate;
    if (ip.includes(':')) {
      isPrivate = isPrivateIpv6(ip);
    } else {
      const parts = ip.split('.').map(Number);
      isPrivate = parts.length !== 4 ? true : isPrivateIpv4(parts[0], parts[1], parts[2], parts[3]);
    }
    if (isPrivate) {
      throw new AppError(400, 'url must point to a public address, not a local or private one.');
    }
  }
  return text;
}

/**
 * Compute a line diff with only the changed lines. Unchanged lines are never included.
 * The diff text is capped at MAX_DIFF_CHARS.
 * @param {unknown} previousText
 * @param {unknown} currentText
 * @returns {{ changed: boolean, diffText: string, addedLines: number, removedLines: number }}
 */
export function computeTextDiff(previousText, currentText) {
  const before = typeof previousText === 'string' ? previousText : '';
  const after = typeof currentText === 'string' ? currentText : '';
  if (before === after) return { changed: false, diffText: '', addedLines: 0, removedLines: 0 };
  const a = before === '' ? [] : before.split(/\r?\n/);
  const b = after === '' ? [] : after.split(/\r?\n/);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const A = a.slice(start, endA);
  const B = b.slice(start, endB);
  /** @type {{ sign: string, line: string }[]} */
  const ops = [];
  const N = A.length;
  const M = B.length;
  if (N * M <= 1500 * 1500) {
    const width = M + 1;
    const dp = new Uint32Array((N + 1) * width);
    for (let i = N - 1; i >= 0; i -= 1) {
      for (let j = M - 1; j >= 0; j -= 1) {
        dp[i * width + j] = A[i] === B[j]
          ? dp[(i + 1) * width + (j + 1)] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < N && j < M) {
      if (A[i] === B[j]) {
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
        ops.push({ sign: '-', line: A[i] });
        i += 1;
      } else {
        ops.push({ sign: '+', line: B[j] });
        j += 1;
      }
    }
    while (i < N) {
      ops.push({ sign: '-', line: A[i] });
      i += 1;
    }
    while (j < M) {
      ops.push({ sign: '+', line: B[j] });
      j += 1;
    }
  } else {
    // Very large pages: compare line counts instead of the full table.
    const counts = new Map();
    for (const line of B) counts.set(line, (counts.get(line) ?? 0) + 1);
    for (const line of A) {
      const left = counts.get(line) ?? 0;
      if (left > 0) counts.set(line, left - 1);
      else ops.push({ sign: '-', line });
    }
    const reverse = new Map();
    for (const line of A) reverse.set(line, (reverse.get(line) ?? 0) + 1);
    for (const line of B) {
      const left = reverse.get(line) ?? 0;
      if (left > 0) reverse.set(line, left - 1);
      else ops.push({ sign: '+', line });
    }
  }
  let addedLines = 0;
  let removedLines = 0;
  for (const op of ops) {
    if (op.sign === '+') addedLines += 1;
    else removedLines += 1;
  }
  let diffText = ops.map((op) => `${op.sign} ${op.line}`).join('\n');
  if (diffText.length > MAX_DIFF_CHARS) {
    const suffix = '\n... (truncated)';
    diffText = diffText.slice(0, MAX_DIFF_CHARS - suffix.length) + suffix;
  }
  return { changed: ops.length > 0, diffText, addedLines, removedLines };
}

/**
 * @param {unknown} value
 * @param {string} name
 */
function checkTriggerName(value, name) {
  if (typeof value !== 'string') throw new AppError(400, 'name must be text.');
  const text = value.trim();
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new AppError(400, 'name must not have control characters.');
  const length = Array.from(text).length;
  if (length < 1 || length > MAX_TRIGGER_NAME) {
    throw new AppError(400, `name must be 1 to ${MAX_TRIGGER_NAME} characters.`);
  }
  return text;
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 */
function clampWhole(value, fallback, min, max) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new AppError(400, 'The limit must be a number.');
  }
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 */
function clampAmount(value, fallback, min, max) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new AppError(400, 'The budget must be a number.');
  }
  return Math.min(max, Math.max(min, value));
}

/**
 * @param {unknown} value
 */
function checkIntervalMinutes(value) {
  if (value === undefined || value === null) return MIN_WEBPAGE_INTERVAL_MINUTES;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new AppError(400, `intervalMinutes must be a whole number of minutes, at least ${MIN_WEBPAGE_INTERVAL_MINUTES}.`);
  }
  return Math.min(MAX_WEBPAGE_INTERVAL_MINUTES, Math.max(MIN_WEBPAGE_INTERVAL_MINUTES, Math.trunc(value)));
}

/**
 * @param {unknown} value
 * @returns {string[] | null}
 */
function checkEvents(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length > 20) {
    throw new AppError(400, 'events must be a list of 0 to 20 phone event names.');
  }
  /** @type {string[]} */
  const events = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !EVENT_NAME_RE.test(entry.trim())) {
      throw new AppError(400, 'Each phone event name must start with a letter and use letters, numbers, _ or - (1 to 40 characters).');
    }
    const text = entry.trim();
    if (!events.includes(text)) events.push(text);
  }
  return events.length > 0 ? events : null;
}

/**
 * @param {unknown} value
 */
function checkCost(value) {
  if (value === undefined || value === null) return 0;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return value;
}

/**
 * @param {unknown} payload
 * @returns {Record<string, unknown>}
 */
function checkPayload(payload) {
  if (payload === undefined || payload === null) return {};
  if (!isPlainObject(payload)) throw new AppError(400, 'The payload must be a JSON object.');
  const text = JSON.stringify(payload);
  if (Buffer.byteLength(text, 'utf8') > MAX_PAYLOAD_BYTES) {
    throw new AppError(400, 'The payload must be at most 64 KB.');
  }
  return payload;
}

/**
 * @param {string} storedHashHex
 * @param {unknown} providedKey
 */
function keyMatches(storedHashHex, providedKey) {
  if (typeof storedHashHex !== 'string' || !/^[0-9a-f]{64}$/i.test(storedHashHex)) return false;
  const expected = Buffer.from(storedHashHex, 'hex');
  const actual = createHash('sha256')
    .update(typeof providedKey === 'string' ? providedKey : '', 'utf8')
    .digest();
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}

/**
 * @param {string} secret
 */
function hashSecret(secret) {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/**
 * @param {number} hour
 * @param {any} row
 */
function currentCounters(row, hour) {
  if (row.window_hour === hour) {
    return { runs: row.runs_this_hour, cost: row.cost_this_hour_usd };
  }
  return { runs: 0, cost: 0 };
}

/**
 * Public trigger view. Never includes the webhook key or its hash, nor the stored page snapshot.
 * @param {any} row
 * @param {number} [hour]
 */
function publicTrigger(row, hour = Math.floor(Date.now() / HOUR_MS)) {
  const counters = currentCounters(row, hour);
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    url: row.url ?? null,
    intervalMinutes: row.interval_minutes ?? null,
    maxPerHour: row.max_per_hour,
    hourlyBudgetUsd: row.hourly_budget_usd,
    events: row.events ? JSON.parse(row.events) : null,
    enabled: Boolean(row.enabled),
    runsThisHour: counters.runs,
    costThisHourUsd: counters.cost,
    lastCheckedAt: row.last_checked_at ?? null,
    lastRunAt: row.last_run_at ?? null,
    webhookPath: row.kind === 'webhook' ? `/api/webhooks/${row.id}` : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {any} row
 */
function publicEvent(row) {
  let payload = null;
  if (row.payload !== null && row.payload !== undefined) {
    try {
      payload = JSON.parse(row.payload);
    } catch {
      payload = null;
    }
  }
  return {
    id: row.id,
    triggerId: row.trigger_id,
    kind: row.kind,
    eventType: row.event_type,
    eventName: row.event_name ?? null,
    payload,
    diffText: row.diff_text ?? null,
    addedLines: row.added_lines,
    removedLines: row.removed_lines,
    origin: row.origin,
    countsAsOwnerWord: false,
    costUsd: row.cost_usd,
    createdAt: row.created_at,
    timestamp: row.created_at,
  };
}

export class TriggersStore {
  /**
   * @param {import('node:sqlite').DatabaseSync} db
   */
  constructor(db) {
    this.db = db;
    this.db.exec(TRIGGERS_SCHEMA);
  }

  /**
   * @param {any} id
   */
  getRow(id) {
    return this.db.prepare('SELECT * FROM triggers WHERE id = ?').get(id);
  }

  /**
   * @param {Record<string, any>} input
   */
  createTrigger(input) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the trigger fields as a JSON object.');
    const kind = input.kind;
    if (typeof kind !== 'string' || !TRIGGER_KINDS.includes(kind)) {
      throw new AppError(400, 'kind must be webpage, webhook or phone_event.');
    }
    const maxPerHour = clampWhole(input.maxPerHour, DEFAULT_MAX_PER_HOUR, 1, MAX_PER_HOUR_LIMIT);
    const hourlyBudgetUsd = clampAmount(
      input.hourlyBudgetUsd,
      DEFAULT_HOURLY_BUDGET_USD,
      MIN_HOURLY_BUDGET_USD,
      MAX_HOURLY_BUDGET_USD
    );
    let url = null;
    let intervalMinutes = null;
    let events = null;
    let name;
    if (kind === 'webpage') {
      if (input.url === undefined) throw new AppError(400, 'url is required for a webpage trigger.');
      url = validateTriggerUrl(input.url);
      intervalMinutes = checkIntervalMinutes(input.intervalMinutes);
      name = input.name === undefined ? new URL(url).hostname.slice(0, MAX_TRIGGER_NAME) : checkTriggerName(input.name, 'name');
    } else if (kind === 'webhook') {
      if (input.url !== undefined && input.url !== null) throw new AppError(400, 'url is only for a webpage trigger.');
      if (input.intervalMinutes !== undefined && input.intervalMinutes !== null) {
        throw new AppError(400, 'intervalMinutes is only for a webpage trigger.');
      }
      if (input.events !== undefined && input.events !== null) throw new AppError(400, 'events is only for a phone_event trigger.');
      name = input.name === undefined ? 'Webhook' : checkTriggerName(input.name, 'name');
    } else {
      if (input.url !== undefined && input.url !== null) throw new AppError(400, 'url is only for a webpage trigger.');
      if (input.intervalMinutes !== undefined && input.intervalMinutes !== null) {
        throw new AppError(400, 'intervalMinutes is only for a webpage trigger.');
      }
      events = checkEvents(input.events);
      name = input.name === undefined ? 'Phone event' : checkTriggerName(input.name, 'name');
    }
    const id = randomUUID();
    const at = new Date().toISOString();
    let webhookKey = null;
    let keyHash = null;
    if (kind === 'webhook') {
      webhookKey = randomBytes(24).toString('hex');
      keyHash = hashSecret(webhookKey);
    }
    this.db.prepare(
      `INSERT INTO triggers (id, kind, name, url, interval_minutes, max_per_hour, hourly_budget_usd, events, enabled,
        webhook_key_hash, last_snapshot, last_checked_at, last_run_at, window_hour, runs_this_hour, cost_this_hour_usd,
        created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, NULL, NULL, 0, 0, 0, ?, ?)`
    ).run(
      id,
      kind,
      name,
      url,
      intervalMinutes,
      maxPerHour,
      hourlyBudgetUsd,
      events === null ? null : JSON.stringify(events),
      keyHash,
      at,
      at
    );
    const row = this.getRow(id);
    const created = publicTrigger(row);
    if (webhookKey !== null) created.webhookKey = webhookKey;
    return created;
  }

  /**
   * @param {any} id
   */
  getTrigger(id) {
    if (typeof id !== 'string' || id === '') throw new AppError(404, 'Trigger not found.');
    const row = this.getRow(id);
    if (!row) throw new AppError(404, 'Trigger not found.');
    return publicTrigger(row);
  }

  listTriggers() {
    const hour = Math.floor(Date.now() / HOUR_MS);
    const rows = this.db.prepare('SELECT * FROM triggers ORDER BY created_at DESC, rowid DESC').all();
    return rows.map((row) => publicTrigger(row, hour));
  }

  /**
   * @param {any} id
   * @param {Record<string, any>} patch
   */
  updateTrigger(id, patch) {
    if (typeof id !== 'string' || id === '') throw new AppError(404, 'Trigger not found.');
    if (!isPlainObject(patch)) throw new AppError(400, 'Give the fields to change as a JSON object.');
    const row = this.getRow(id);
    if (!row) throw new AppError(404, 'Trigger not found.');
    const allowed = ['name', 'url', 'intervalMinutes', 'maxPerHour', 'hourlyBudgetUsd', 'enabled', 'events'];
    const unknown = Object.keys(patch).filter((key) => !allowed.includes(key));
    if (unknown.length > 0) throw new AppError(400, `Unknown field "${unknown[0].slice(0, 60)}".`);
    if (Object.keys(patch).length === 0) throw new AppError(400, 'Give at least one field to change.');
    const name = patch.name === undefined ? row.name : checkTriggerName(patch.name, 'name');
    let url = row.url;
    let intervalMinutes = row.interval_minutes;
    let events = row.events;
    if (patch.url !== undefined) {
      if (row.kind !== 'webpage') throw new AppError(400, 'url is only for a webpage trigger.');
      url = validateTriggerUrl(patch.url);
    }
    if (patch.intervalMinutes !== undefined) {
      if (row.kind !== 'webpage') throw new AppError(400, 'intervalMinutes is only for a webpage trigger.');
      intervalMinutes = checkIntervalMinutes(patch.intervalMinutes);
    }
    if (patch.events !== undefined) {
      if (row.kind !== 'phone_event') throw new AppError(400, 'events is only for a phone_event trigger.');
      const next = checkEvents(patch.events);
      events = next === null ? null : JSON.stringify(next);
    }
    const maxPerHour = patch.maxPerHour === undefined
      ? row.max_per_hour
      : clampWhole(patch.maxPerHour, row.max_per_hour, 1, MAX_PER_HOUR_LIMIT);
    const hourlyBudgetUsd = patch.hourlyBudgetUsd === undefined
      ? row.hourly_budget_usd
      : clampAmount(patch.hourlyBudgetUsd, row.hourly_budget_usd, MIN_HOURLY_BUDGET_USD, MAX_HOURLY_BUDGET_USD);
    let enabled = row.enabled;
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') throw new AppError(400, 'enabled must be true or false.');
      enabled = patch.enabled ? 1 : 0;
    }
    const at = new Date().toISOString();
    this.db.prepare(
      `UPDATE triggers SET name = ?, url = ?, interval_minutes = ?, max_per_hour = ?, hourly_budget_usd = ?,
        events = ?, enabled = ?, updated_at = ? WHERE id = ?`
    ).run(name, url, intervalMinutes, maxPerHour, hourlyBudgetUsd, events, enabled, at, id);
    return publicTrigger(this.getRow(id));
  }

  /**
   * @param {any} id
   */
  deleteTrigger(id) {
    if (typeof id !== 'string' || id === '') throw new AppError(404, 'Trigger not found.');
    const row = this.getRow(id);
    if (!row) throw new AppError(404, 'Trigger not found.');
    this.db.prepare('DELETE FROM trigger_events WHERE trigger_id = ?').run(id);
    this.db.prepare('DELETE FROM triggers WHERE id = ?').run(id);
    return { ok: true, id };
  }

  /**
   * Record one fired event after the hourly limits pass. Throws 429 with code rate_limited
   * or budget_exceeded when either limit is reached, and records nothing then.
   * @param {any} row
   * @param {{ eventType: string, eventName: string | null, payload: Record<string, unknown>, diffText: string | null, addedLines: number, removedLines: number, costUsd: number, snapshot?: string | null }} data
   */
  fireEvent(row, data) {
    const nowMs = Date.now();
    const hour = Math.floor(nowMs / HOUR_MS);
    const counters = currentCounters(row, hour);
    if (counters.runs >= row.max_per_hour) {
      throw new AppError(
        429,
        `Trigger hourly run limit reached (rate_limited): at most ${row.max_per_hour} runs per hour.`,
        'rate_limited'
      );
    }
    const cost = Math.max(0, Number.isFinite(data.costUsd) ? data.costUsd : 0);
    if (counters.cost >= row.hourly_budget_usd - 1e-9
      || counters.cost + cost > row.hourly_budget_usd + 1e-9) {
      throw new AppError(
        429,
        `Trigger hourly budget limit reached (budget_exceeded): at most $${row.hourly_budget_usd.toFixed(2)} per hour.`,
        'budget_exceeded'
      );
    }
    const runs = counters.runs + 1;
    const totalCost = Number((counters.cost + cost).toFixed(6));
    const at = new Date(nowMs).toISOString();
    const eventId = randomUUID();
    const payloadJson = JSON.stringify(data.payload ?? {});
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(
        `UPDATE triggers SET window_hour = ?, runs_this_hour = ?, cost_this_hour_usd = ?, last_run_at = ?,
          updated_at = ?, last_checked_at = COALESCE(?, last_checked_at),
          last_snapshot = COALESCE(?, last_snapshot) WHERE id = ?`
      ).run(
        hour,
        runs,
        totalCost,
        at,
        at,
        data.eventType === 'webpage_change' ? at : null,
        data.snapshot === undefined ? null : data.snapshot,
        row.id
      );
      this.db.prepare(
        `INSERT INTO trigger_events (id, trigger_id, kind, event_type, event_name, payload, diff_text, added_lines,
          removed_lines, origin, counts_as_owner_word, cost_usd, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(
        eventId,
        row.id,
        row.kind,
        data.eventType,
        data.eventName,
        payloadJson,
        data.diffText,
        data.addedLines,
        data.removedLines,
        TRIGGER_ORIGIN,
        cost,
        at
      );
      this.db.exec('COMMIT');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Keep the first error.
      }
      throw err;
    }
    const stored = this.db.prepare('SELECT * FROM trigger_events WHERE id = ?').get(eventId);
    const event = publicEvent(stored);
    event.runsThisHour = runs;
    event.costThisHourUsd = totalCost;
    return event;
  }

  /**
   * Check the webhook key with timingSafeEqual on SHA-256 hashes before any body is read.
   * @param {any} id
   * @param {unknown} providedKey
   */
  verifyWebhookKey(id, providedKey) {
    if (typeof id !== 'string' || id === '') throw new AppError(404, 'Trigger not found.');
    const row = this.getRow(id);
    if (!row || row.kind !== 'webhook') throw new AppError(404, 'Trigger not found.');
    if (!keyMatches(row.webhook_key_hash, providedKey)) {
      throw new AppError(401, 'A valid X-Trigger-Key header is required.', 'unauthorized');
    }
    return row;
  }

  /**
   * Fire a webhook trigger. The key is checked with timingSafeEqual on SHA-256 hashes.
   * @param {any} id
   * @param {unknown} providedKey
   * @param {unknown} payload
   */
  fireWebhook(id, providedKey, payload) {
    const row = this.verifyWebhookKey(id, providedKey);
    if (!row.enabled) throw new AppError(409, 'This trigger is off.', 'disabled');
    const body = checkPayload(payload);
    const costUsd = checkCost(body.costUsd);
    return this.fireEvent(row, {
      eventType: 'webhook',
      eventName: null,
      payload: body,
      diffText: null,
      addedLines: 0,
      removedLines: 0,
      costUsd,
    });
  }

  /**
   * Fire a phone_event trigger from the owner's authenticated phone.
   * @param {any} id
   * @param {unknown} payload
   */
  firePhoneEvent(id, payload) {
    if (typeof id !== 'string' || id === '') throw new AppError(404, 'Trigger not found.');
    const row = this.getRow(id);
    if (!row) throw new AppError(404, 'Trigger not found.');
    if (row.kind !== 'phone_event') throw new AppError(400, 'This trigger is not a phone_event trigger.');
    if (!row.enabled) throw new AppError(409, 'This trigger is off.', 'disabled');
    const body = checkPayload(payload);
    let eventName = body.event === undefined || body.event === null ? row.name : body.event;
    if (typeof eventName !== 'string' || !EVENT_NAME_RE.test(eventName.trim())) {
      throw new AppError(400, 'event must start with a letter and use letters, numbers, _ or - (1 to 40 characters).');
    }
    eventName = eventName.trim();
    if (row.events) {
      const allowed = JSON.parse(row.events);
      if (!Array.isArray(allowed) || !allowed.includes(eventName)) {
        throw new AppError(400, 'This phone event is not enabled for this trigger.');
      }
    }
    const costUsd = checkCost(body.costUsd);
    return this.fireEvent(row, {
      eventType: 'phone_event',
      eventName,
      payload: body,
      diffText: null,
      addedLines: 0,
      removedLines: 0,
      costUsd,
    });
  }

  /**
   * Check one new page snapshot. The first snapshot is kept without firing. A changed page
   * fires only the changed lines, after the hourly run and budget checks pass.
   * @param {any} id
   * @param {unknown} currentText
   * @param {unknown} [costUsd]
   */
  checkWebpageSnapshot(id, currentText, costUsd = 0) {
    if (typeof id !== 'string' || id === '') throw new AppError(404, 'Trigger not found.');
    const row = this.getRow(id);
    if (!row) throw new AppError(404, 'Trigger not found.');
    if (row.kind !== 'webpage') throw new AppError(400, 'This trigger is not a webpage trigger.');
    if (typeof currentText !== 'string') throw new AppError(400, 'currentText must be text.');
    if (!row.enabled) throw new AppError(409, 'This trigger is off.', 'disabled');
    const hour = Math.floor(Date.now() / HOUR_MS);
    const counters = currentCounters(row, hour);
    const nowIso = new Date().toISOString();
    if (row.last_snapshot === null || row.last_snapshot === undefined) {
      this.db.prepare('UPDATE triggers SET last_snapshot = ?, last_checked_at = ?, updated_at = ? WHERE id = ?')
        .run(currentText, nowIso, nowIso, id);
      return {
        changed: false,
        firstSnapshot: true,
        diffText: '',
        addedLines: 0,
        removedLines: 0,
        event: null,
        runsThisHour: counters.runs,
        costThisHourUsd: counters.cost,
      };
    }
    const diff = computeTextDiff(row.last_snapshot, currentText);
    if (!diff.changed) {
      this.db.prepare('UPDATE triggers SET last_snapshot = ?, last_checked_at = ?, updated_at = ? WHERE id = ?')
        .run(currentText, nowIso, nowIso, id);
      return {
        changed: false,
        firstSnapshot: false,
        diffText: '',
        addedLines: 0,
        removedLines: 0,
        event: null,
        runsThisHour: counters.runs,
        costThisHourUsd: counters.cost,
      };
    }
    const cost = checkCost(costUsd);
    const event = this.fireEvent(row, {
      eventType: 'webpage_change',
      eventName: null,
      payload: { addedLines: diff.addedLines, removedLines: diff.removedLines },
      diffText: diff.diffText,
      addedLines: diff.addedLines,
      removedLines: diff.removedLines,
      costUsd: cost,
      snapshot: currentText,
    });
    return {
      changed: true,
      firstSnapshot: false,
      diffText: diff.diffText,
      addedLines: diff.addedLines,
      removedLines: diff.removedLines,
      event,
      runsThisHour: event.runsThisHour,
      costThisHourUsd: event.costThisHourUsd,
    };
  }

  /**
   * @param {unknown} [triggerId]
   * @param {unknown} [limit]
   */
  listEvents(triggerId = null, limit = 50) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new AppError(400, 'limit must be a whole number from 1 to 200.');
    }
    let rows;
    if (triggerId === null || triggerId === undefined) {
      rows = this.db.prepare('SELECT * FROM trigger_events ORDER BY created_at DESC, rowid DESC LIMIT ?').all(limit);
    } else {
      if (typeof triggerId !== 'string' || triggerId === '') throw new AppError(400, 'triggerId must be a trigger id.');
      const row = this.getRow(triggerId);
      if (!row) throw new AppError(404, 'Trigger not found.');
      rows = this.db.prepare(
        'SELECT * FROM trigger_events WHERE trigger_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?'
      ).all(triggerId, limit);
    }
    return rows.map(publicEvent);
  }
}

/**
 * Service around TriggersStore, shared by the HTTP routes and the MCP tools.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function createTriggersService(db) {
  const store = new TriggersStore(db);
  return {
    store,
    validateTriggerUrl,
    resolveAndValidateTriggerUrl,
    computeTextDiff,
    createTrigger: (input) => store.createTrigger(input),
    getTrigger: (id) => store.getTrigger(id),
    listTriggers: () => store.listTriggers(),
    updateTrigger: (id, patch) => store.updateTrigger(id, patch),
    deleteTrigger: (id) => store.deleteTrigger(id),
    verifyWebhookKey: (id, providedKey) => { store.verifyWebhookKey(id, providedKey); return true; },
    fireWebhook: (id, providedKey, payload) => store.fireWebhook(id, providedKey, payload),
    firePhoneEvent: (id, payload) => store.firePhoneEvent(id, payload),
    checkWebpageSnapshot: (id, currentText, costUsd) => store.checkWebpageSnapshot(id, currentText, costUsd),
    listEvents: (triggerId, limit) => store.listEvents(triggerId, limit),
  };
}
