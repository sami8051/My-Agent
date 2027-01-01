// TASK-2U: Calm by design. Topic controls, daily maximum, quiet hours, weekends
// off, Morning brief deferral and per-message calm feedback.
// Pure helpers (no Electron imports) for My Agent on Windows:
// - validateCalmPrefsPatch: strict whitelist for settings changes.
// - applyCalmPrefsPatch: merge a validated patch into the current preferences.
// - isInQuietHours: overnight and daytime quiet ranges.
// - decideCalmDelivery: now, Morning brief, or drop.
// - recordCalmFeedback: Less like this, Not on weekends, Later, Restore.
// - loadCalmPrefs / saveCalmPrefs: atomic JSON file persistence.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const CALM_TOPICS = ['calendar', 'mail', 'tasks', 'apps', 'finance', 'suggestions'];
export const MAX_DEFERRED = 50;
export const MIN_DAILY_MAX = 0;
export const MAX_DAILY_MAX = 20;
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const TOPIC_KEYS = ['enabled', 'weekendsOff', 'lessCount', 'autoPaused'];
const PATCH_KEYS = ['dailyMax', 'quietHours', 'weekendsOff', 'topics'];
const QUIET_KEYS = ['enabled', 'start', 'end'];
const FEEDBACK_ACTIONS = ['less_like_this', 'not_on_weekends', 'later', 'restore_topic'];
const AUTO_PAUSE_LIMIT = 3;

function defaultTopicPrefs() {
  return { enabled: true, weekendsOff: false, lessCount: 0, autoPaused: false };
}

export const DEFAULT_CALM_PREFS = {
  dailyMax: 3,
  quietHours: { enabled: true, start: '22:00', end: '08:00' },
  weekendsOff: false,
  topics: Object.fromEntries(CALM_TOPICS.map((topic) => [topic, defaultTopicPrefs()])),
  deferred: [],
};

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cloneDefaults() {
  return {
    dailyMax: DEFAULT_CALM_PREFS.dailyMax,
    quietHours: { ...DEFAULT_CALM_PREFS.quietHours },
    weekendsOff: DEFAULT_CALM_PREFS.weekendsOff,
    topics: Object.fromEntries(CALM_TOPICS.map((topic) => [topic, defaultTopicPrefs()])),
    deferred: [],
  };
}

function validTime(value) {
  return typeof value === 'string' && TIME_PATTERN.test(value);
}

function validDailyMax(value) {
  return Number.isInteger(value) && value >= MIN_DAILY_MAX && value <= MAX_DAILY_MAX;
}

function validDateText(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function normalizeDeferredEntry(entry) {
  if (!isPlain(entry)) return null;
  const itemId = typeof entry.itemId === 'string' ? entry.itemId.trim() : '';
  if (!itemId || itemId.length > 300) return null;
  const topic = CALM_TOPICS.includes(entry.topic) ? entry.topic : 'suggestions';
  const title = typeof entry.title === 'string' ? entry.title.trim().slice(0, 300) : '';
  const deferredAt =
    typeof entry.deferredAt === 'string' && entry.deferredAt.trim()
      ? entry.deferredAt
      : new Date().toISOString();
  const forBriefDate = validDateText(entry.forBriefDate) ? entry.forBriefDate : '';
  return { itemId, topic, title, deferredAt, forBriefDate };
}

function normalizeDeferred(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of list) {
    const clean = normalizeDeferredEntry(entry);
    if (!clean || seen.has(clean.itemId)) continue;
    seen.add(clean.itemId);
    out.push(clean);
  }
  return out.slice(-MAX_DEFERRED);
}

/** Merge any stored or partial value with safe defaults. Never throws. */
export function normalizeCalmPrefs(input) {
  const source = isPlain(input) ? input : {};
  const prefs = cloneDefaults();
  if (validDailyMax(source.dailyMax)) prefs.dailyMax = source.dailyMax;
  if (typeof source.weekendsOff === 'boolean') prefs.weekendsOff = source.weekendsOff;
  if (isPlain(source.quietHours)) {
    const quiet = source.quietHours;
    if (typeof quiet.enabled === 'boolean') prefs.quietHours.enabled = quiet.enabled;
    if (validTime(quiet.start)) prefs.quietHours.start = quiet.start;
    if (validTime(quiet.end)) prefs.quietHours.end = quiet.end;
  }
  if (isPlain(source.topics)) {
    for (const topic of CALM_TOPICS) {
      const value = source.topics[topic];
      if (!isPlain(value)) continue;
      if (typeof value.enabled === 'boolean') prefs.topics[topic].enabled = value.enabled;
      if (typeof value.weekendsOff === 'boolean') prefs.topics[topic].weekendsOff = value.weekendsOff;
      if (Number.isInteger(value.lessCount) && value.lessCount >= 0) {
        prefs.topics[topic].lessCount = value.lessCount;
      }
      if (typeof value.autoPaused === 'boolean') prefs.topics[topic].autoPaused = value.autoPaused;
    }
  }
  prefs.deferred = normalizeDeferred(source.deferred);
  return prefs;
}

/**
 * Validate a preferences patch with a strict key whitelist.
 * @param {unknown} patch
 * @returns {{ ok: true, patch: Record<string, unknown> } | { ok: false, message: string }}
 */
export function validateCalmPrefsPatch(patch) {
  if (!isPlain(patch)) return { ok: false, message: 'The calm settings are not valid.' };
  for (const key of Object.keys(patch)) {
    if (!PATCH_KEYS.includes(key)) {
      return { ok: false, message: `The calm setting “${key}” is not allowed.` };
    }
  }
  const clean = {};
  if (patch.dailyMax !== undefined) {
    if (!validDailyMax(patch.dailyMax)) {
      return { ok: false, message: `The daily maximum must be a whole number from ${MIN_DAILY_MAX} to ${MAX_DAILY_MAX}.` };
    }
    clean.dailyMax = patch.dailyMax;
  }
  if (patch.weekendsOff !== undefined) {
    if (typeof patch.weekendsOff !== 'boolean') {
      return { ok: false, message: 'The weekends setting must be on or off.' };
    }
    clean.weekendsOff = patch.weekendsOff;
  }
  if (patch.quietHours !== undefined) {
    if (!isPlain(patch.quietHours)) {
      return { ok: false, message: 'The quiet hours setting is not valid.' };
    }
    const quiet = patch.quietHours;
    for (const key of Object.keys(quiet)) {
      if (!QUIET_KEYS.includes(key)) {
        return { ok: false, message: `The quiet hours setting “${key}” is not allowed.` };
      }
    }
    const cleanQuiet = {};
    if (quiet.enabled !== undefined) {
      if (typeof quiet.enabled !== 'boolean') {
        return { ok: false, message: 'The quiet hours switch must be on or off.' };
      }
      cleanQuiet.enabled = quiet.enabled;
    }
    for (const field of ['start', 'end']) {
      if (quiet[field] === undefined) continue;
      if (!validTime(quiet[field])) {
        return { ok: false, message: `The quiet hours ${field} time must use HH:MM from 00:00 to 23:59.` };
      }
      cleanQuiet[field] = quiet[field];
    }
    clean.quietHours = cleanQuiet;
  }
  if (patch.topics !== undefined) {
    if (!isPlain(patch.topics)) {
      return { ok: false, message: 'The topic settings are not valid.' };
    }
    const cleanTopics = {};
    for (const [topic, value] of Object.entries(patch.topics)) {
      if (!CALM_TOPICS.includes(topic)) {
        return { ok: false, message: `The topic “${topic}” is not available.` };
      }
      if (!isPlain(value)) {
        return { ok: false, message: `The settings for ${topic} are not valid.` };
      }
      for (const key of Object.keys(value)) {
        if (!TOPIC_KEYS.includes(key)) {
          return { ok: false, message: `The topic setting “${key}” is not allowed.` };
        }
      }
      const cleanTopic = {};
      for (const boolKey of ['enabled', 'weekendsOff', 'autoPaused']) {
        if (value[boolKey] === undefined) continue;
        if (typeof value[boolKey] !== 'boolean') {
          return { ok: false, message: `The ${topic} setting must be on or off.` };
        }
        cleanTopic[boolKey] = value[boolKey];
      }
      if (value.lessCount !== undefined) {
        if (!Number.isInteger(value.lessCount) || value.lessCount < 0) {
          return { ok: false, message: `The ${topic} decline count must be a whole number from 0 up.` };
        }
        cleanTopic.lessCount = value.lessCount;
      }
      cleanTopics[topic] = cleanTopic;
    }
    clean.topics = cleanTopics;
  }
  return { ok: true, patch: clean };
}

/** Merge an already validated patch into a copy of the current preferences. */
export function applyCalmPrefsPatch(current, patch) {
  const next = normalizeCalmPrefs(current);
  if (!isPlain(patch)) return next;
  if (validDailyMax(patch.dailyMax)) next.dailyMax = patch.dailyMax;
  if (typeof patch.weekendsOff === 'boolean') next.weekendsOff = patch.weekendsOff;
  if (isPlain(patch.quietHours)) {
    if (typeof patch.quietHours.enabled === 'boolean') next.quietHours.enabled = patch.quietHours.enabled;
    if (validTime(patch.quietHours.start)) next.quietHours.start = patch.quietHours.start;
    if (validTime(patch.quietHours.end)) next.quietHours.end = patch.quietHours.end;
  }
  if (isPlain(patch.topics)) {
    for (const topic of CALM_TOPICS) {
      const value = patch.topics[topic];
      if (!isPlain(value)) continue;
      if (typeof value.enabled === 'boolean') next.topics[topic].enabled = value.enabled;
      if (typeof value.weekendsOff === 'boolean') next.topics[topic].weekendsOff = value.weekendsOff;
      if (Number.isInteger(value.lessCount) && value.lessCount >= 0) {
        next.topics[topic].lessCount = value.lessCount;
      }
      if (typeof value.autoPaused === 'boolean') next.topics[topic].autoPaused = value.autoPaused;
      if (value.autoPaused === false && value.enabled === undefined && value.lessCount === undefined) {
        next.topics[topic].lessCount = 0;
      }
    }
  }
  return next;
}

function toDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  if (typeof value === 'string' && value.trim()) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function timeMinutes(value) {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

/**
 * True when the local time of `now` is inside the quiet hours range.
 * Handles overnight ranges (22:00-08:00) and daytime ranges (13:00-15:00).
 */
export function isInQuietHours(now, quietHours) {
  if (!isPlain(quietHours) || quietHours.enabled === false) return false;
  if (!validTime(quietHours.start) || !validTime(quietHours.end)) return false;
  const date = toDate(now);
  if (!date) return false;
  const start = timeMinutes(quietHours.start);
  const end = timeMinutes(quietHours.end);
  if (start === end) return false;
  const current = date.getHours() * 60 + date.getMinutes();
  if (start < end) return current >= start && current < end;
  return current >= start || current < end;
}

function isWeekend(date) {
  const day = date.getDay();
  return day === 0 || day === 6;
}

function localDateText(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function nextDayText(date) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 12, 0, 0, 0);
  return localDateText(next);
}

/**
 * Decide when a proactive message is delivered.
 * @param {{ topic: string, now: Date | string | number, prefs?: unknown, sentTodayCount?: number }} input
 */
export function decideCalmDelivery(input) {
  const source = isPlain(input) ? input : {};
  const topic = source.topic;
  if (!CALM_TOPICS.includes(topic)) {
    return { deliverNow: false, destination: 'drop', reason: 'topic_off' };
  }
  const prefs = normalizeCalmPrefs(source.prefs);
  const topicPrefs = prefs.topics[topic];
  if (topicPrefs.autoPaused) {
    return { deliverNow: false, destination: 'drop', reason: 'auto_paused' };
  }
  if (!topicPrefs.enabled) {
    return { deliverNow: false, destination: 'drop', reason: 'topic_off' };
  }
  const now = toDate(source.now) ?? new Date();
  if (isInQuietHours(now, prefs.quietHours)) {
    return { deliverNow: false, destination: 'morning_brief', reason: 'quiet_hours' };
  }
  if (isWeekend(now) && (prefs.weekendsOff || topicPrefs.weekendsOff)) {
    return { deliverNow: false, destination: 'morning_brief', reason: 'weekend_off' };
  }
  const rawSent = Number(source.sentTodayCount);
  const sentTodayCount = Number.isFinite(rawSent) ? Math.max(0, Math.floor(rawSent)) : 0;
  if (sentTodayCount >= prefs.dailyMax) {
    return { deliverNow: false, destination: 'morning_brief', reason: 'daily_cap' };
  }
  return { deliverNow: true, destination: 'now', reason: 'ok' };
}

/**
 * Apply one calm feedback action to a copy of the preferences.
 * @param {{ action: string, topic: string, itemId?: string, title?: string, now?: Date | string | number, prefs?: unknown }} input
 */
export function recordCalmFeedback(input) {
  const source = isPlain(input) ? input : {};
  if (!FEEDBACK_ACTIONS.includes(source.action)) {
    return { ok: false, message: 'That feedback action is not available.' };
  }
  if (!CALM_TOPICS.includes(source.topic)) {
    return { ok: false, message: 'That topic is not available.' };
  }
  const action = source.action;
  const topic = source.topic;
  const next = normalizeCalmPrefs(source.prefs);
  const now = toDate(source.now) ?? new Date();
  let notice = null;

  if (action === 'less_like_this') {
    const entry = next.topics[topic];
    entry.lessCount += 1;
    if (entry.lessCount >= AUTO_PAUSE_LIMIT) {
      entry.autoPaused = true;
      entry.enabled = false;
      notice = `Paused ${topic} updates after three declines. You can turn it back on in Settings > Calm & quiet.`;
    }
  } else if (action === 'not_on_weekends') {
    next.topics[topic].weekendsOff = true;
  } else if (action === 'later') {
    const itemId = typeof source.itemId === 'string' ? source.itemId.trim() : '';
    if (!itemId || itemId.length > 300) {
      return { ok: false, message: 'This item cannot be saved for the Morning brief.' };
    }
    const title = typeof source.title === 'string' ? source.title.trim().slice(0, 300) : '';
    const entry = {
      itemId,
      topic,
      title,
      deferredAt: now.toISOString(),
      forBriefDate: nextDayText(now),
    };
    const kept = next.deferred.filter((item) => item.itemId !== itemId);
    kept.push(entry);
    next.deferred = kept.slice(-MAX_DEFERRED);
  } else if (action === 'restore_topic') {
    const entry = next.topics[topic];
    entry.lessCount = 0;
    entry.autoPaused = false;
    entry.enabled = true;
  }

  return {
    ok: true,
    action,
    topic,
    prefs: next,
    notice,
    autoPaused: Boolean(next.topics[topic].autoPaused),
  };
}

/** Read preferences from disk. A missing or corrupt file falls back to defaults. */
export async function loadCalmPrefs(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return cloneDefaults();
  try {
    const text = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(text);
    if (!isPlain(parsed)) return cloneDefaults();
    return normalizeCalmPrefs(parsed);
  } catch {
    return cloneDefaults();
  }
}

/** Save preferences atomically: write a temp file in the same folder, then rename. */
export async function saveCalmPrefs(filePath, prefs) {
  const normalized = normalizeCalmPrefs(prefs);
  await mkdir(dirname(filePath), { recursive: true });
  const tempFile = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await writeFile(tempFile, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
    await rename(tempFile, filePath);
  } catch (error) {
    await rm(tempFile, { force: true }).catch(() => {});
    throw error;
  }
  return normalized;
}
