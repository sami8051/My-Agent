// LangChain v1.0 execution middleware and guardrails: PII redaction, approval gates,
// retry policy, rate limits, cost caps and context trimming. Rules live in SQLite per profile.

import { randomUUID, createHash } from 'node:crypto';
import { AppError, isPlainObject, rejectUnknown } from './checks.mjs';
import { checkProfileId, nowMs, safeJsonParse, txn } from './lc-common.mjs';
import { LANGCHAIN_SCHEMA } from './lc-schema.mjs';

export const MIDDLEWARE_KINDS = Object.freeze([
  'retry', 'rate_limit', 'pii_redact', 'approval_gate', 'cost_cap', 'context_trim',
]);
export const DEFAULT_PRIORITY = 100;
export const MIN_PRIORITY = 1;
export const MAX_PRIORITY = 10000;
export const DEFAULT_CONTEXT_MAX_CHARS = 8000;
export const DEFAULT_CONTEXT_KEEP_RECENT = 6;
export const MAX_RULES_PER_PROFILE = 100;
export const MAX_RATE_BUCKETS = 5000;
export const RATE_BUCKET_SWEEP_MS = 60000;

const REDACTED_PAN = '[REDACTED_PAN]';
const REDACTED_API_KEY = '[REDACTED_API_KEY]';
const REDACTED_TOKEN = '[REDACTED_TOKEN]';
const REDACTED_OTP = '[REDACTED_OTP]';
const REDACTED_SECRET = '[REDACTED_SECRET]';

const OTP_DIGIT = '[0-9\\u06F0-\\u06F9\\u0660-\\u0669]';
const OTP_SEQUENCE = `${OTP_DIGIT}(?:[ \\-\\u00A0\\t]?${OTP_DIGIT}){3,9}`;
const ENGLISH_OTP_RE = new RegExp(
  `(\\b(?:otp|one[- ]?time(?: password| code| pin)?|verification code|security code|confirmation code|login code|passcode|pin|code)\\b\\s*(?:(?:is|was)\\s+)?[:=#-]?\\s*)(?<!${OTP_DIGIT})(${OTP_SEQUENCE})(?!${OTP_DIGIT})`,
  'gi'
);
const PERSIAN_OTP_WINDOW = '[\\s\\u200C\\u0621-\\u063A\\u0640-\\u065F\\u066E-\\u06D3\\u06D5\\u06E5-\\u06EF\\u06FA-\\u06FF\\u0750-\\u077F\\u08A0-\\u08FF\\uFB50-\\uFDFF\\uFE70-\\uFEFF:=#.-]';
const PERSIAN_OTP_RE = new RegExp(
  `((?:کد|رمز)${PERSIAN_OTP_WINDOW}{0,30}?)(?<!${OTP_DIGIT})(${OTP_SEQUENCE})(?!${OTP_DIGIT})`,
  'g'
);
const PAN_RE = /(?<!\d)(?:\d[\s.\-]{0,3}){12,18}\d(?!\d)/g;
const SENSITIVE_KEY_RE = /^(?:password|passwd|pwd|pass|passphrase|secret|client[\s_-]?secret|api[\s_-]?secret|secret[\s_-]?key|private[\s_-]?key|access[\s_-]?key|token|access[\s_-]?token|refresh[\s_-]?token|id[\s_-]?token|auth[\s_-]?token|session[\s_-]?token|bearer|authorization|auth|cookie|set[\s_-]?cookie|api[\s_-]?key|apikey|x[\s_-]?api[\s_-]?key|credit[\s_-]?card|card[\s_-]?number|cardnumber|card|cc|pan|cvv|cvc|ssn|otp|otp[\s_-]?code|one[\s_-]?time[\s_-]?(?:password|code|pin)?|verification[\s_-]?code|security[\s_-]?code|confirmation[\s_-]?code|login[\s_-]?code|passcode|pin|code|credential|credentials|رمز|گذرواژه|کلمه[\s_-]?عبور|توکن)$/i;
const CARD_KEY_RE = /^(?:credit[\s_-]?card|card[\s_-]?number|cardnumber|card|cc)$/i;
const JSON_DOUBLE_SECRET_RE = /"([A-Za-z][A-Za-z0-9_.-]{1,40})"(\s*:\s*)"((?:\\.|[^"\\])*)"/g;
const JSON_SINGLE_SECRET_RE = /'([A-Za-z][A-Za-z0-9_.-]{1,40})'(\s*:\s*)'((?:\\.|[^'\\])*)'/g;
const PLAIN_SECRET_RE = /(["']?)\b([A-Za-z][A-Za-z0-9_.-]{1,40})\b\1(\s*(?:is|was|:|=)\s*)(["']?)([^\s"',;}\]]+)\4/gi;

/**
 * Normalize a key name for camelCase and separator aware matching.
 * @param {string} key
 * @returns {string}
 */
function normalizeKeyName(key) {
  return String(key)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-\s.]+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * @param {unknown} key
 * @returns {boolean}
 */
export function isSensitiveKey(key) {
  if (typeof key !== 'string' || key === '') return false;
  return SENSITIVE_KEY_RE.test(normalizeKeyName(key));
}

/**
 * @param {unknown} key
 * @returns {boolean}
 */
function isCardLikeKey(key) {
  if (typeof key !== 'string' || key === '') return false;
  return CARD_KEY_RE.test(normalizeKeyName(key));
}

/**
 * Redact sensitive text patterns from one string:
 * PANs (13-19 digits with spaces, dots, dashes or tabs), API keys (sk-, ghp_, github_pat_, AIza),
 * Bearer tokens, OTP/verification codes in English and Persian digits, JSON-quoted keys,
 * camelCase keys and password/secret/token values.
 * @param {unknown} text
 * @returns {unknown}
 */
export function redactSensitiveText(text) {
  if (typeof text !== 'string' || text === '') return text;
  let out = text;
  out = out.replace(/\bBearer\s+[^\s"'`]{4,}/gi, `Bearer ${REDACTED_TOKEN}`);
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, REDACTED_API_KEY);
  out = out.replace(/\bghp_[A-Za-z0-9]{10,}\b/g, REDACTED_API_KEY);
  out = out.replace(/\bgithub_pat_[A-Za-z0-9_]{10,}\b/g, REDACTED_API_KEY);
  out = out.replace(/\bAIza[0-9A-Za-z_-]{10,}\b/g, REDACTED_API_KEY);
  out = out.replace(PAN_RE, REDACTED_PAN);
  out = out.replace(ENGLISH_OTP_RE, `$1${REDACTED_OTP}`);
  out = out.replace(PERSIAN_OTP_RE, `$1${REDACTED_OTP}`);
  out = out.replace(JSON_DOUBLE_SECRET_RE, (match, key, sep) => (
    isSensitiveKey(key) ? `"${key}"${sep}"${REDACTED_SECRET}"` : match
  ));
  out = out.replace(JSON_SINGLE_SECRET_RE, (match, key, sep) => (
    isSensitiveKey(key) ? `'${key}'${sep}'${REDACTED_SECRET}'` : match
  ));
  out = out.replace(PLAIN_SECRET_RE, (match, openQuote, key, sep, quote, value) => {
    if (!isSensitiveKey(key) || value.startsWith('[REDACTED_')) return match;
    const label = isCardLikeKey(key) ? REDACTED_PAN : REDACTED_SECRET;
    return `${openQuote}${key}${openQuote}${sep}${quote}${label}${quote}`;
  });
  return out;
}

/**
 * @param {unknown} value
 * @param {number} depth
 * @param {WeakSet<object>} seen
 * @returns {unknown}
 */
function redactValue(value, depth, seen) {
  if (depth > 20) return '[MAX_DEPTH]';
  if (typeof value === 'string') return redactSensitiveText(value);
  if (value === null || value === undefined) return value;
  if (typeof value === 'number') {
    if (Number.isFinite(value) && Number.isInteger(value) && /^\d{13,19}$/.test(String(value))) {
      return REDACTED_PAN;
    }
    return value;
  }
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') {
    const text = String(value);
    return /^\d{13,19}$/.test(text) ? REDACTED_PAN : text;
  }
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (seen.has(value)) return '[CIRCULAR]';
  if (Array.isArray(value)) {
    seen.add(value);
    try {
      return value.map((entry) => redactValue(entry, depth + 1, seen));
    } finally {
      seen.delete(value);
    }
  }
  if (value instanceof Date) return value.toISOString();
  if (!isPlainObject(value)) return String(value);
  seen.add(value);
  try {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const key of Object.keys(value)) {
      const entry = value[key];
      if (isSensitiveKey(key)) {
        const label = isCardLikeKey(key) ? REDACTED_PAN : REDACTED_SECRET;
        out[key] = entry === null || entry === undefined ? entry : label;
      } else {
        const redacted = redactValue(entry, depth + 1, seen);
        if (redacted !== undefined) out[key] = redacted;
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * Deeply redact a JSON-like value. Sensitive object fields are replaced as a whole and
 * every string is scrubbed with redactSensitiveText. Numeric PANs are scrubbed too.
 * Input is never mutated.
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {unknown}
 */
export function redactSensitiveValue(value, depth = 0) {
  return redactValue(value, depth, new WeakSet());
}

/**
 * @param {unknown} message
 */
function isSystemMessage(message) {
  return isPlainObject(message) && typeof message.role === 'string' && message.role.toLowerCase() === 'system';
}

/**
 * @param {unknown} message
 * @returns {string}
 */
function messageText(message) {
  if (typeof message === 'string') return message;
  if (isPlainObject(message)) {
    const content = message.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map((part) => {
        if (typeof part === 'string') return part;
        if (isPlainObject(part) && typeof part.text === 'string') return part.text;
        try {
          return JSON.stringify(part);
        } catch {
          return String(part);
        }
      }).join('\n');
    }
    if (content === undefined) {
      try {
        return JSON.stringify(message);
      } catch {
        return String(message);
      }
    }
    try {
      return JSON.stringify(content);
    } catch {
      return String(content);
    }
  }
  return String(message);
}

/**
 * @param {string} text
 * @param {number} limit
 */
function truncateText(text, limit) {
  if (limit <= 0) return '';
  if (text.length <= limit) return text;
  if (limit === 1) return '…';
  return `${text.slice(0, limit - 1)}…`;
}

/**
 * @param {unknown} message
 * @param {string} text
 */
function withText(message, text) {
  if (typeof message === 'string') return text;
  if (isPlainObject(message)) return { ...message, content: text };
  return text;
}

/**
 * Trim a message list so it fits maxChars while keeping system prompt(s) and the most
 * recent turns in order. Works for string messages and { role, content } objects.
 * Policy: when system messages and other messages both exist, up to 25% of maxChars
 * (at least 1 character) is reserved for recent non-system turns so a long system
 * prompt cannot drop every recent turn. Kept messages stay in their original order.
 * @param {unknown} messages
 * @param {{ maxChars?: unknown, keepRecent?: unknown }} [options]
 * @returns {unknown[]}
 */
export function trimContext(messages, options = {}) {
  if (!Array.isArray(messages)) throw new AppError(400, 'messages must be an array.');
  if (!isPlainObject(options)) throw new AppError(400, 'Trim options must be an object.');
  const maxChars = options.maxChars === undefined || options.maxChars === null
    ? DEFAULT_CONTEXT_MAX_CHARS
    : options.maxChars;
  if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > 1000000) {
    throw new AppError(400, 'maxChars must be a whole number from 1 to 1000000.');
  }
  const keepRecent = options.keepRecent === undefined || options.keepRecent === null
    ? DEFAULT_CONTEXT_KEEP_RECENT
    : options.keepRecent;
  if (!Number.isInteger(keepRecent) || keepRecent < 0 || keepRecent > 500) {
    throw new AppError(400, 'keepRecent must be a whole number from 0 to 500.');
  }

  const systemItems = messages.map((message, index) => ({ message, index })).filter((item) => isSystemMessage(item.message));
  const otherItems = messages.map((message, index) => ({ message, index })).filter((item) => !isSystemMessage(item.message));

  const reserveForRecent = systemItems.length > 0 && otherItems.length > 0 && keepRecent > 0
    ? Math.min(Math.max(1, Math.floor(maxChars / 4)), Math.max(1, maxChars - 1))
    : 0;
  const systemBudget = Math.max(0, maxChars - reserveForRecent);
  /** @type {{ message: unknown, index: number }[]} */
  const keptSystem = [];
  let systemUsed = 0;
  for (const item of systemItems) {
    const message = item.message;
    const text = messageText(message);
    if (systemUsed >= systemBudget) break;
    const remaining = systemBudget - systemUsed;
    if (text.length <= remaining) {
      keptSystem.push(item);
      systemUsed += text.length;
    } else {
      const trimmed = truncateText(text, remaining);
      keptSystem.push({ message: withText(message, trimmed), index: item.index });
      systemUsed += trimmed.length;
    }
  }

  let remaining = maxChars - systemUsed;
  const recentWindow = keepRecent > 0
    ? otherItems.slice(Math.max(0, otherItems.length - keepRecent))
    : [];
  /** @type {{ message: unknown, index: number }[]} */
  const keptRecentReversed = [];
  for (let index = recentWindow.length - 1; index >= 0; index -= 1) {
    const item = recentWindow[index];
    const message = item.message;
    const text = messageText(message);
    if (text.length <= remaining) {
      keptRecentReversed.push(item);
      remaining -= text.length;
    } else {
      break;
    }
  }
  if (keptRecentReversed.length === 0 && recentWindow.length > 0 && remaining > 1) {
    const item = recentWindow[recentWindow.length - 1];
    const trimmed = truncateText(messageText(item.message), remaining);
    keptRecentReversed.push({ message: withText(item.message, trimmed), index: item.index });
  }
  const keptRecent = keptRecentReversed.reverse();
  return [...keptSystem, ...keptRecent]
    .sort((a, b) => a.index - b.index)
    .map((item) => item.message);
}

/**
 * @param {unknown} value
 * @param {string} field
 */
function checkPriority(value, field = 'priority') {
  if (value === undefined || value === null) return DEFAULT_PRIORITY;
  if (!Number.isInteger(value) || value < MIN_PRIORITY || value > MAX_PRIORITY) {
    throw new AppError(400, `${field} must be a whole number from ${MIN_PRIORITY} to ${MAX_PRIORITY}.`);
  }
  return value;
}

/**
 * @param {unknown} value
 */
function checkRuleName(value) {
  if (typeof value !== 'string') throw new AppError(400, 'name must be text, 1 to 120 characters.');
  const text = value.trim();
  if (text === '' || text.length > 120) throw new AppError(400, 'name must be text, 1 to 120 characters.');
  if (/[\u0000-\u001F\u007F]/.test(text)) throw new AppError(400, 'name must not have control characters.');
  return text;
}

/**
 * @param {unknown} value
 * @param {string} field
 * @param {number} min
 * @param {number} max
 */
function checkNumber(value, field, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new AppError(400, `${field} must be a number from ${min} to ${max}.`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} field
 */
function checkStringArray(value, field, maxItems = 50) {
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new AppError(400, `${field} must be an array of up to ${maxItems} strings.`);
  }
  const out = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim() === '' || entry.length > 120) {
      throw new AppError(400, `${field} must contain text values of 1 to 120 characters.`);
    }
    out.push(entry.trim());
  }
  return out;
}

/**
 * Validate and normalize a rule config by kind.
 * @param {string} kind
 * @param {unknown} raw
 * @returns {Record<string, unknown>}
 */
export function checkMiddlewareConfig(kind, raw) {
  const config = raw === undefined || raw === null ? {} : raw;
  if (!isPlainObject(config)) throw new AppError(400, 'config must be an object.');
  const json = JSON.stringify(config);
  if (Buffer.byteLength(json, 'utf8') > 16 * 1024) throw new AppError(400, 'config must be at most 16 KB.');
  if (kind === 'retry') {
    rejectUnknown(config, ['maxRetries', 'baseDelayMs', 'maxDelayMs', 'retryOnErrors', 'retryNonIdempotent'], 'config');
    const out = {};
    if (config.maxRetries !== undefined) {
      if (!Number.isInteger(config.maxRetries) || config.maxRetries < 0 || config.maxRetries > 10) {
        throw new AppError(400, 'config.maxRetries must be a whole number from 0 to 10.');
      }
      out.maxRetries = config.maxRetries;
    }
    if (config.baseDelayMs !== undefined) out.baseDelayMs = checkNumber(config.baseDelayMs, 'config.baseDelayMs', 0, 60000);
    if (config.maxDelayMs !== undefined) out.maxDelayMs = checkNumber(config.maxDelayMs, 'config.maxDelayMs', 0, 300000);
    if (config.retryOnErrors !== undefined) out.retryOnErrors = checkStringArray(config.retryOnErrors, 'config.retryOnErrors');
    if (config.retryNonIdempotent !== undefined) {
      if (typeof config.retryNonIdempotent !== 'boolean') throw new AppError(400, 'config.retryNonIdempotent must be true or false.');
      out.retryNonIdempotent = config.retryNonIdempotent;
    }
    return out;
  }
  if (kind === 'rate_limit') {
    rejectUnknown(config, ['maxCallsPerMinute', 'windowMs'], 'config');
    const out = {};
    if (config.maxCallsPerMinute !== undefined) {
      if (!Number.isInteger(config.maxCallsPerMinute) || config.maxCallsPerMinute < 1 || config.maxCallsPerMinute > 100000) {
        throw new AppError(400, 'config.maxCallsPerMinute must be a whole number from 1 to 100000.');
      }
      out.maxCallsPerMinute = config.maxCallsPerMinute;
    }
    if (config.windowMs !== undefined) {
      if (!Number.isInteger(config.windowMs) || config.windowMs < 100 || config.windowMs > 3600000) {
        throw new AppError(400, 'config.windowMs must be a whole number from 100 to 3600000.');
      }
      out.windowMs = config.windowMs;
    }
    return out;
  }
  if (kind === 'pii_redact') {
    rejectUnknown(config, ['note'], 'config');
    const out = {};
    if (config.note !== undefined) {
      if (typeof config.note !== 'string' || config.note.length > 500) {
        throw new AppError(400, 'config.note must be text of at most 500 characters.');
      }
      out.note = config.note;
    }
    return out;
  }
  if (kind === 'approval_gate') {
    rejectUnknown(config, ['tools', 'minCostUsd', 'reason'], 'config');
    const out = {};
    if (config.tools !== undefined) out.tools = checkStringArray(config.tools, 'config.tools');
    if (config.minCostUsd !== undefined) out.minCostUsd = checkNumber(config.minCostUsd, 'config.minCostUsd', 0, 1000000);
    if (config.reason !== undefined) {
      if (typeof config.reason !== 'string' || config.reason.trim() === '' || config.reason.length > 500) {
        throw new AppError(400, 'config.reason must be text, 1 to 500 characters.');
      }
      out.reason = config.reason.trim();
    }
    return out;
  }
  if (kind === 'cost_cap') {
    rejectUnknown(config, ['maxCostUsd'], 'config');
    if (config.maxCostUsd === undefined) throw new AppError(400, 'cost_cap needs config.maxCostUsd.');
    return { maxCostUsd: checkNumber(config.maxCostUsd, 'config.maxCostUsd', 0, 1000000000) };
  }
  if (kind === 'context_trim') {
    rejectUnknown(config, ['maxChars', 'keepRecent'], 'config');
    const out = {};
    if (config.maxChars !== undefined) {
      if (!Number.isInteger(config.maxChars) || config.maxChars < 1 || config.maxChars > 1000000) {
        throw new AppError(400, 'config.maxChars must be a whole number from 1 to 1000000.');
      }
      out.maxChars = config.maxChars;
    }
    if (config.keepRecent !== undefined) {
      if (!Number.isInteger(config.keepRecent) || config.keepRecent < 0 || config.keepRecent > 500) {
        throw new AppError(400, 'config.keepRecent must be a whole number from 0 to 500.');
      }
      out.keepRecent = config.keepRecent;
    }
    return out;
  }
  throw new AppError(400, `kind must be one of: ${MIDDLEWARE_KINDS.join(', ')}.`);
}

/**
 * @param {any} row
 */
function rowToRule(row) {
  const config = safeJsonParse(row.config_json, {});
  return {
    id: row.id,
    profileId: row.profile_id,
    kind: row.kind,
    name: row.name,
    priority: row.priority,
    enabled: row.enabled === 1,
    config: isPlainObject(config) ? config : {},
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

/**
 * @param {{ db: import('node:sqlite').DatabaseSync }} store
 */
export function createMiddlewareService(options = {}) {
  const { store } = options;
  const db = store.db;
  db.exec(LANGCHAIN_SCHEMA);
  const bucketLimit = Number.isInteger(options.maxRateBuckets) && options.maxRateBuckets > 0
    ? Math.min(options.maxRateBuckets, MAX_RATE_BUCKETS)
    : MAX_RATE_BUCKETS;
  const sweepIntervalMs = Number.isFinite(options.rateSweepIntervalMs) && options.rateSweepIntervalMs >= 0
    ? options.rateSweepIntervalMs
    : RATE_BUCKET_SWEEP_MS;
  /** @type {Map<string, { times: number[], windowMs: number }>} */
  const rateBuckets = new Map();
  let lastSweepAtMs = 0;

  function sweepRateBuckets(now) {
    lastSweepAtMs = now;
    for (const [key, bucket] of rateBuckets) {
      const recent = bucket.times.filter((time) => now - time < bucket.windowMs);
      if (recent.length === 0) rateBuckets.delete(key);
      else bucket.times = recent;
    }
  }

  /**
   * @param {string} key
   * @param {{ times: number[], windowMs: number }} bucket
   */
  function setRateBucket(key, bucket) {
    if (rateBuckets.has(key)) {
      rateBuckets.delete(key);
      rateBuckets.set(key, bucket);
      return;
    }
    while (rateBuckets.size >= bucketLimit) {
      const oldest = rateBuckets.keys().next().value;
      if (oldest === undefined) break;
      rateBuckets.delete(oldest);
    }
    rateBuckets.set(key, bucket);
  }

  /**
   * @param {unknown} profileId
   */
  function listRules(profileId) {
    const profile = checkProfileId(profileId);
    const rows = db.prepare(
      'SELECT * FROM lc_middleware_rules WHERE profile_id = ? ORDER BY priority ASC, created_at_ms ASC, rowid ASC'
    ).all(profile);
    return rows.map(rowToRule);
  }

  /**
   * @param {string} profile
   * @param {string | null} [kind]
   */
  function activeRules(profile, kind = null) {
    if (kind === null) {
      return db.prepare(
        'SELECT * FROM lc_middleware_rules WHERE profile_id = ? AND enabled = 1 ORDER BY priority ASC, created_at_ms ASC, rowid ASC'
      ).all(profile).map(rowToRule);
    }
    return db.prepare(
      'SELECT * FROM lc_middleware_rules WHERE profile_id = ? AND enabled = 1 AND kind = ? ORDER BY priority ASC, created_at_ms ASC, rowid ASC LIMIT 1'
    ).all(profile, kind).map(rowToRule);
  }

  /**
   * @param {unknown} profileId
   * @param {unknown} id
   */
  function getRule(profileId, id) {
    const profile = checkProfileId(profileId);
    if (typeof id !== 'string' || id.trim() === '') throw new AppError(400, 'id is required.');
    const row = db.prepare('SELECT * FROM lc_middleware_rules WHERE id = ? AND profile_id = ?').get(id.trim(), profile);
    return row ? rowToRule(row) : null;
  }

  /**
   * @param {unknown} profileId
   * @param {Record<string, unknown>} input
   */
  function createRule(profileId, input) {
    const profile = checkProfileId(profileId);
    if (!isPlainObject(input)) throw new AppError(400, 'Rule must be an object.');
    const allowed = ['kind', 'name', 'priority', 'enabled', 'config'];
    for (const field of Object.keys(input)) {
      if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}". Allowed fields: ${allowed.join(', ')}.`);
    }
    if (typeof input.kind !== 'string' || !MIDDLEWARE_KINDS.includes(input.kind)) {
      throw new AppError(400, `kind must be one of: ${MIDDLEWARE_KINDS.join(', ')}.`);
    }
    const kind = input.kind;
    const name = input.name === undefined || input.name === null ? `${kind} rule` : checkRuleName(input.name);
    const priority = checkPriority(input.priority);
    let enabled = true;
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== 'boolean') throw new AppError(400, 'enabled must be true or false.');
      enabled = input.enabled;
    }
    if (kind === 'pii_redact' && !enabled) {
      throw new AppError(400, 'PII redaction rules cannot be disabled; redaction always applies to traces and tool arguments.');
    }
    const config = checkMiddlewareConfig(kind, input.config);
    const at = nowMs();
    const id = randomUUID();
    txn(db, () => {
      const countRow = db.prepare('SELECT COUNT(*) AS n FROM lc_middleware_rules WHERE profile_id = ?').get(profile);
      if ((countRow ? countRow.n : 0) >= MAX_RULES_PER_PROFILE) {
        throw new AppError(409, `A profile can have at most ${MAX_RULES_PER_PROFILE} middleware rules.`);
      }
      db.prepare(
        `INSERT INTO lc_middleware_rules
           (id, profile_id, kind, name, priority, enabled, config_json, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, profile, kind, name, priority, enabled ? 1 : 0, JSON.stringify(config), at, at);
    });
    return getRule(profile, id);
  }

  /**
   * @param {unknown} profileId
   * @param {unknown} id
   * @param {Record<string, unknown>} patch
   */
  function updateRule(profileId, id, patch) {
    const profile = checkProfileId(profileId);
    if (typeof id !== 'string' || id.trim() === '') throw new AppError(400, 'id is required.');
    if (!isPlainObject(patch)) throw new AppError(400, 'The patch must be an object.');
    const allowed = ['name', 'priority', 'enabled', 'config'];
    for (const field of Object.keys(patch)) {
      if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}". Allowed fields: ${allowed.join(', ')}.`);
    }
    const current = getRule(profile, id.trim());
    if (!current) throw new AppError(404, 'Middleware rule not found.');
    const name = patch.name === undefined ? current.name : checkRuleName(patch.name);
    const priority = patch.priority === undefined ? current.priority : checkPriority(patch.priority);
    let enabled = current.enabled;
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') throw new AppError(400, 'enabled must be true or false.');
      enabled = patch.enabled;
    }
    if (current.kind === 'pii_redact' && !enabled) {
      throw new AppError(400, 'PII redaction rules cannot be disabled; redaction always applies to traces and tool arguments.');
    }
    const config = patch.config === undefined ? current.config : checkMiddlewareConfig(current.kind, patch.config);
    const at = nowMs();
    db.prepare(
      `UPDATE lc_middleware_rules SET name = ?, priority = ?, enabled = ?, config_json = ?, updated_at_ms = ?
       WHERE id = ? AND profile_id = ?`
    ).run(name, priority, enabled ? 1 : 0, JSON.stringify(config), at, id.trim(), profile);
    return getRule(profile, id.trim());
  }

  /**
   * @param {unknown} profileId
   * @param {unknown} id
   */
  function deleteRule(profileId, id) {
    const profile = checkProfileId(profileId);
    if (typeof id !== 'string' || id.trim() === '') throw new AppError(400, 'id is required.');
    const removed = txn(db, () => {
      const result = db.prepare('DELETE FROM lc_middleware_rules WHERE id = ? AND profile_id = ?').run(id.trim(), profile);
      if (result.changes === 0) throw new AppError(404, 'Middleware rule not found.');
      for (const key of [...rateBuckets.keys()]) {
        if (key.startsWith(`${profile}:${id.trim()}:`)) rateBuckets.delete(key);
      }
      return true;
    });
    return { ok: removed, id: id.trim() };
  }

  /**
   * Run active rules in priority order before a tool call.
   * @param {unknown} profileId
   * @param {{ toolName?: unknown, args?: unknown, estimatedCostUsd?: unknown }} input
   */
  function evaluateBeforeTool(profileId, input) {
    const profile = checkProfileId(profileId);
    if (!isPlainObject(input)) throw new AppError(400, 'Tool check input must be an object.');
    const allowed = ['toolName', 'args', 'estimatedCostUsd'];
    for (const field of Object.keys(input)) {
      if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}". Allowed fields: ${allowed.join(', ')}.`);
    }
    if (typeof input.toolName !== 'string' || input.toolName.trim() === '' || input.toolName.length > 200) {
      throw new AppError(400, 'toolName is required: text, 1 to 200 characters.');
    }
    const toolName = input.toolName.trim();
    const args = input.args === undefined || input.args === null ? {} : input.args;
    if (!isPlainObject(args)) throw new AppError(400, 'args must be an object.');
    const estimatedCostUsd = input.estimatedCostUsd === undefined || input.estimatedCostUsd === null
      ? 0
      : checkNumber(input.estimatedCostUsd, 'estimatedCostUsd', 0, 1000000000);

    const sanitizedArgs = redactSensitiveValue(args);
    const argsChanged = JSON.stringify(args) !== JSON.stringify(sanitizedArgs);
    let decision = 'allow';
    let reason = 'allowed';
    const matchedRules = [];
    const rules = activeRules(profile);
    const now = nowMs();
    if (now - lastSweepAtMs >= sweepIntervalMs) sweepRateBuckets(now);

    for (const rule of rules) {
      if (rule.kind === 'pii_redact') {
        if (argsChanged) {
          matchedRules.push({
            id: rule.id, name: rule.name, kind: rule.kind, priority: rule.priority,
            reason: 'Sensitive values in tool arguments were redacted.',
          });
        }
        continue;
      }
      if (rule.kind === 'approval_gate') {
        const config = rule.config;
        const tools = Array.isArray(config.tools) ? config.tools : [];
        let applies = false;
        if (tools.length > 0 && (tools.includes('*') || tools.includes(toolName))) applies = true;
        if (config.minCostUsd !== undefined && estimatedCostUsd >= config.minCostUsd) applies = true;
        if (tools.length === 0 && config.minCostUsd === undefined) applies = true;
        if (!applies) continue;
        const ruleReason = typeof config.reason === 'string' && config.reason !== ''
          ? config.reason
          : `Tool "${toolName}" requires approval by rule "${rule.name}".`;
        matchedRules.push({ id: rule.id, name: rule.name, kind: rule.kind, priority: rule.priority, reason: ruleReason });
        if (decision === 'allow') {
          decision = 'require_approval';
          reason = ruleReason;
        }
        continue;
      }
      if (rule.kind === 'cost_cap') {
        const cap = Number(rule.config.maxCostUsd);
        if (estimatedCostUsd > cap) {
          const ruleReason = `Estimated cost $${estimatedCostUsd} exceeds the $${cap} cost cap of rule "${rule.name}".`;
          matchedRules.push({ id: rule.id, name: rule.name, kind: rule.kind, priority: rule.priority, reason: ruleReason });
          decision = 'deny';
          reason = ruleReason;
        }
        continue;
      }
      if (rule.kind === 'rate_limit') {
        const maxCalls = Number.isInteger(rule.config.maxCallsPerMinute) ? rule.config.maxCallsPerMinute : 60;
        const windowMs = Number.isInteger(rule.config.windowMs) ? rule.config.windowMs : 60000;
        const toolHash = createHash('sha256').update(toolName, 'utf8').digest('hex').slice(0, 32);
        const bucketKey = `${profile}:${rule.id}:${toolHash}`;
        const existingBucket = rateBuckets.get(bucketKey);
        const recent = (existingBucket ? existingBucket.times : []).filter((time) => now - time < windowMs);
        if (recent.length >= maxCalls) {
          const ruleReason = `Rate limit of ${maxCalls} calls per ${windowMs} ms exceeded by rule "${rule.name}".`;
          matchedRules.push({ id: rule.id, name: rule.name, kind: rule.kind, priority: rule.priority, reason: ruleReason });
          decision = 'deny';
          reason = ruleReason;
          setRateBucket(bucketKey, { times: recent, windowMs });
        } else {
          recent.push(now);
          setRateBucket(bucketKey, { times: recent, windowMs });
        }
      }
    }
    return { decision, reason, sanitizedArgs, matchedRules };
  }

  /**
   * Decide whether a failed tool call can be retried.
   * @param {unknown} profileId
   * @param {{ toolName?: unknown, attempt?: unknown, errorCode?: unknown, idempotent?: unknown }} input
   */
  function evaluateRetry(profileId, input) {
    const profile = checkProfileId(profileId);
    if (!isPlainObject(input)) throw new AppError(400, 'Retry check input must be an object.');
    const allowed = ['toolName', 'attempt', 'errorCode', 'idempotent'];
    for (const field of Object.keys(input)) {
      if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}". Allowed fields: ${allowed.join(', ')}.`);
    }
    if (typeof input.toolName !== 'string' || input.toolName.trim() === '') {
      throw new AppError(400, 'toolName is required: text, 1 to 200 characters.');
    }
    if (!Number.isInteger(input.attempt) || input.attempt < 1 || input.attempt > 100) {
      throw new AppError(400, 'attempt must be a whole number from 1 to 100.');
    }
    let errorCode = null;
    if (input.errorCode !== undefined && input.errorCode !== null) {
      if (typeof input.errorCode !== 'string' || input.errorCode.length > 120) {
        throw new AppError(400, 'errorCode must be text of at most 120 characters.');
      }
      errorCode = input.errorCode;
    }
    let idempotent = false;
    if (input.idempotent !== undefined) {
      if (typeof input.idempotent !== 'boolean') throw new AppError(400, 'idempotent must be true or false.');
      idempotent = input.idempotent;
    }
    const rules = activeRules(profile, 'retry');
    if (rules.length === 0) return { retry: false, delayMs: 0, reason: 'no_retry_rule' };
    const rule = rules[0];
    const config = rule.config;
    const maxRetries = Number.isInteger(config.maxRetries) ? config.maxRetries : 2;
    if (input.attempt > maxRetries) return { retry: false, delayMs: 0, reason: 'max_retries_exceeded' };
    if (!idempotent && config.retryNonIdempotent !== true) {
      return { retry: false, delayMs: 0, reason: 'non_idempotent' };
    }
    if (Array.isArray(config.retryOnErrors) && config.retryOnErrors.length > 0) {
      if (errorCode === null || (!config.retryOnErrors.includes(errorCode) && !config.retryOnErrors.includes('*'))) {
        return { retry: false, delayMs: 0, reason: 'error_not_retryable' };
      }
    }
    const baseDelayMs = Number.isFinite(config.baseDelayMs) ? config.baseDelayMs : 100;
    const maxDelayMs = Number.isFinite(config.maxDelayMs) ? config.maxDelayMs : 5000;
    const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** (input.attempt - 1));
    return { retry: true, delayMs, reason: 'retry_scheduled' };
  }

  return {
    listRules,
    getRule,
    createRule,
    updateRule,
    deleteRule,
    evaluateBeforeTool,
    evaluateRetry,
    rateBucketCount: () => rateBuckets.size,
  };
}
