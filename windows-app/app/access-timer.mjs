// TASK-2W: Access that ends by itself + Pause everything.
// Pure helpers (no Electron imports) for My Agent on Windows:
// - validateAccessTimerPatch: strict whitelist for the keep-access window and auto-pause switch.
// - evaluateAccessStatus: locked state, remaining days and next auto-pause date.
// - recordOwnerActivity: updates last activity only while access is active; never unlocks.
// - pauseEverything / unlockAccess: the explicit kill switch and the explicit unlock.
// - normalizeAccessTimerState + atomic loadAccessTimer / saveAccessTimer.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const MIN_KEEP_ACCESS_DAYS = 1;
export const MAX_KEEP_ACCESS_DAYS = 30;
export const DEFAULT_KEEP_ACCESS_DAYS = 14;
export const DAY_MS = 86_400_000;

export const PAUSED_REASONS = ['none', 'manual', 'inactivity_timeout'];

export const DEFAULT_ACCESS_TIMER_STATE = {
  keepAccessDays: DEFAULT_KEEP_ACCESS_DAYS,
  autoPauseEnabled: true,
  pausedEverything: false,
  pausedReason: 'none',
  lastOwnerActivityAt: '2025-01-01T00:00:00.000Z',
  pausedAt: null,
};

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toMs(value, fallbackMs) {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : fallbackMs;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallbackMs;
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : fallbackMs;
  }
  return fallbackMs;
}

function nowMsOf(now, fallbackMs) {
  if (now === undefined || now === null) return fallbackMs;
  return toMs(now, fallbackMs);
}

function isoOf(ms) {
  return new Date(ms).toISOString();
}

/**
 * Validate a patch with a strict key whitelist.
 * keepAccessDays must be an integer from 1 to 30; autoPauseEnabled must be a boolean.
 */
export function validateAccessTimerPatch(patch) {
  if (!isPlain(patch)) return { ok: false, message: 'The access setting is not valid.' };
  const allowed = ['keepAccessDays', 'autoPauseEnabled'];
  for (const key of Object.keys(patch)) {
    if (!allowed.includes(key)) {
      return { ok: false, message: `The access field “${key}” is not allowed.` };
    }
  }
  const next = {};
  if (patch.keepAccessDays !== undefined) {
    if (typeof patch.keepAccessDays !== 'number' || !Number.isInteger(patch.keepAccessDays)) {
      return {
        ok: false,
        message: `Keep access days must be a whole number from ${MIN_KEEP_ACCESS_DAYS} to ${MAX_KEEP_ACCESS_DAYS}.`,
      };
    }
    if (
      patch.keepAccessDays < MIN_KEEP_ACCESS_DAYS ||
      patch.keepAccessDays > MAX_KEEP_ACCESS_DAYS
    ) {
      return {
        ok: false,
        message: `Keep access days must be from ${MIN_KEEP_ACCESS_DAYS} to ${MAX_KEEP_ACCESS_DAYS}.`,
      };
    }
    next.keepAccessDays = patch.keepAccessDays;
  }
  if (patch.autoPauseEnabled !== undefined) {
    if (typeof patch.autoPauseEnabled !== 'boolean') {
      return { ok: false, message: 'The auto-pause switch must be on or off.' };
    }
    next.autoPauseEnabled = patch.autoPauseEnabled;
  }
  return { ok: true, patch: next };
}

/** Merge any stored or partial value with safe defaults. Never throws. */
export function normalizeAccessTimerState(raw, now = new Date()) {
  const source = isPlain(raw) ? raw : {};
  const nowMs = nowMsOf(now, Date.now());

  let keepAccessDays = DEFAULT_KEEP_ACCESS_DAYS;
  if (
    typeof source.keepAccessDays === 'number' &&
    Number.isInteger(source.keepAccessDays) &&
    source.keepAccessDays >= MIN_KEEP_ACCESS_DAYS &&
    source.keepAccessDays <= MAX_KEEP_ACCESS_DAYS
  ) {
    keepAccessDays = source.keepAccessDays;
  }

  const autoPauseEnabled =
    typeof source.autoPauseEnabled === 'boolean'
      ? source.autoPauseEnabled
      : DEFAULT_ACCESS_TIMER_STATE.autoPauseEnabled;

  const pausedEverything = source.pausedEverything === true;
  let pausedReason = 'none';
  if (pausedEverything) {
    pausedReason =
      source.pausedReason === 'inactivity_timeout' || source.pausedReason === 'manual'
        ? source.pausedReason
        : 'manual';
  }
  let pausedAt = null;
  if (pausedEverything) {
    const pausedMs = typeof source.pausedAt === 'string' ? toMs(source.pausedAt, NaN) : NaN;
    pausedAt = Number.isFinite(pausedMs) ? isoOf(pausedMs) : isoOf(nowMs);
  }

  let lastOwnerActivityAt = isoOf(nowMs);
  if (typeof source.lastOwnerActivityAt === 'string' && source.lastOwnerActivityAt.trim()) {
    const activityMs = toMs(source.lastOwnerActivityAt, NaN);
    if (Number.isFinite(activityMs)) lastOwnerActivityAt = isoOf(activityMs);
  }

  return {
    keepAccessDays,
    autoPauseEnabled,
    pausedEverything,
    pausedReason,
    lastOwnerActivityAt,
    pausedAt,
  };
}

/**
 * Evaluate the access state at the given time.
 * A manual pause stays locked until unlockAccess; an inactivity timeout asks to be paused
 * once the keep-access window has passed.
 */
export function evaluateAccessStatus(state, now = new Date()) {
  const current = normalizeAccessTimerState(state, now);
  const nowMs = nowMsOf(now, Date.parse(current.lastOwnerActivityAt));
  const lastMs = toMs(current.lastOwnerActivityAt, nowMs);
  const windowMs = current.keepAccessDays * DAY_MS;
  const elapsedMs = Math.max(0, nowMs - lastMs);
  const remainingMs = Math.max(0, windowMs - elapsedMs);
  const remainingDays = Math.ceil(remainingMs / DAY_MS);
  const expiresAt = isoOf(lastMs + windowMs);

  if (current.pausedEverything) {
    const reason = current.pausedReason === 'inactivity_timeout' ? 'inactivity_timeout' : 'manual';
    if (reason === 'inactivity_timeout') {
      return {
        locked: true,
        shouldAutoPause: false,
        reason,
        remainingDays: 0,
        expiresAt,
        headline: 'Access paused after inactivity',
        detail: `Access paused after ${current.keepAccessDays} days without opening My Agent. Connected apps, saved logins and background work stay paused until you unlock.`,
      };
    }
    return {
      locked: true,
      shouldAutoPause: false,
      reason: 'manual',
      remainingDays: 0,
      expiresAt,
      headline: 'Everything is paused',
      detail:
        'Connected apps, saved logins and background work are paused until you unlock.',
    };
  }

  if (current.autoPauseEnabled && elapsedMs >= windowMs) {
    return {
      locked: true,
      shouldAutoPause: true,
      reason: 'inactivity_timeout',
      remainingDays: 0,
      expiresAt,
      headline: 'Access paused after inactivity',
      detail: `Access paused after ${current.keepAccessDays} days without opening My Agent. Connected apps, saved logins and background work are paused until you unlock.`,
    };
  }

  const dayWord = remainingDays === 1 ? 'day' : 'days';
  return {
    locked: false,
    shouldAutoPause: false,
    reason: 'none',
    remainingDays,
    expiresAt,
    headline: 'Access is active',
    detail: current.autoPauseEnabled
      ? `Access stays on for ${remainingDays} more ${dayWord}. Next auto-pause: ${expiresAt}.`
      : `Auto-pause is off. Access ends only when you pause everything.`,
  };
}

/**
 * Record owner activity. Updates lastOwnerActivityAt only while access is active.
 * A paused or expired state is never unlocked automatically.
 */
export function recordOwnerActivity(state, now = new Date()) {
  const current = normalizeAccessTimerState(state, now);
  const nowMs = nowMsOf(now, Date.parse(current.lastOwnerActivityAt));
  if (current.pausedEverything) return current;
  const status = evaluateAccessStatus(current, now);
  if (status.locked) return current;
  return { ...current, lastOwnerActivityAt: isoOf(nowMs) };
}

/** Pause everything until the owner explicitly unlocks. */
export function pauseEverything(state, now = new Date(), reason = 'manual') {
  const current = normalizeAccessTimerState(state, now);
  const nowMs = nowMsOf(now, Date.parse(current.lastOwnerActivityAt));
  const safeReason = reason === 'inactivity_timeout' ? 'inactivity_timeout' : 'manual';
  return {
    ...current,
    pausedEverything: true,
    pausedReason: safeReason,
    pausedAt: isoOf(nowMs),
  };
}

/** Explicit unlock: access becomes active again and the window starts from now. */
export function unlockAccess(state, now = new Date()) {
  const current = normalizeAccessTimerState(state, now);
  const nowMs = nowMsOf(now, Date.parse(current.lastOwnerActivityAt));
  return {
    ...current,
    pausedEverything: false,
    pausedReason: 'none',
    pausedAt: null,
    lastOwnerActivityAt: isoOf(nowMs),
  };
}

/** Read the access timer. A missing or corrupt file gives the safe default state. */
export async function loadAccessTimer(filePath, now = new Date()) {
  const nowMs = nowMsOf(now, Date.now());
  const safeNow = isoOf(nowMs);
  if (typeof filePath !== 'string' || !filePath.trim()) {
    return normalizeAccessTimerState(null, safeNow);
  }
  try {
    const text = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(text);
    if (!isPlain(parsed)) return normalizeAccessTimerState(null, safeNow);
    return normalizeAccessTimerState(parsed, safeNow);
  } catch {
    return normalizeAccessTimerState(null, safeNow);
  }
}

/** Save the access timer atomically: write a temp file in the same folder, then rename. */
export async function saveAccessTimer(filePath, state) {
  const normalized = normalizeAccessTimerState(state, new Date());
  await mkdir(dirname(filePath), { recursive: true });
  const tempFile = `${filePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2)}.tmp`;
  try {
    await writeFile(tempFile, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
    await rename(tempFile, filePath);
  } catch (error) {
    await rm(tempFile, { force: true }).catch(() => {});
    throw error;
  }
  return normalized;
}
