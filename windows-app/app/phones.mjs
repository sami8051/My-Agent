// Phones: the list of phones, pending connection codes, keys as SHA-256 only,
// and the pause after wrong keys. One phone key opens the phone gateway.
import { EventEmitter } from 'node:events';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_PROFILE_ID,
  isAllowedPhoneProfileId,
  isMemberProfileId,
  validateProfileId,
} from './shared-spaces-bridge.mjs';

const FILE_VERSION = 1;
const MAX_TOKEN_CHARS = 512;
const MAX_SENDER_CHARS = 80;
const MAX_NOTICES = 50;
const MAX_BOT_ID_CHARS = 256;
const MAX_MEMBER_ARTIFACTS = 500;
const MAX_MEMBER_SCHEDULES = 100;
const DEFAULT_MAX_MEMBER_BOTS = 25;
const DEFAULT_MEMBER_PERSIST_DELAY_MS = 25;

/**
 * Allocate an opaque member profile id that is not derived from any display
 * name. The caller checks uniqueness across phones, pending codes and bots.
 * @returns {string}
 */
function makeMemberProfileId() {
  return `member-${randomBytes(8).toString('hex')}`;
}

/**
 * A paired phone may be the owner or an isolated member profile.
 * @param {unknown} value
 * @returns {string}
 */
function cleanAddProfileId(value) {
  if (value === undefined || value === null) return DEFAULT_PROFILE_ID;
  if (!isAllowedPhoneProfileId(value)) {
    throw new Error('Choose a valid profile.');
  }
  return value;
}

/**
 * Resolve a stored profile: only an explicit owner or a valid member id is
 * accepted. Everything else fails closed to an empty id (no access), never
 * to the owner profile.
 * @param {unknown} value
 * @returns {string}
 */
function storedProfileId(value) {
  return isAllowedPhoneProfileId(value) ? /** @type {string} */ (value) : '';
}

/** @param {unknown} value */
function cleanMemberBotId(value) {
  if (typeof value !== 'string') throw new Error('The bot id must be text.');
  const botId = value.trim();
  if (botId.length === 0 || botId.length > MAX_BOT_ID_CHARS) {
    throw new Error('The bot id is not valid.');
  }
  if (/[\u0000-\u001f\u007f]/.test(botId)) throw new Error('The bot id is not valid.');
  return botId;
}

/** @param {unknown} value @param {string} label */
function cleanMemberItemId(value, label) {
  if (typeof value !== 'string') throw new Error(`The ${label} must be text.`);
  const id = value.trim();
  if (id.length === 0 || id.length > MAX_BOT_ID_CHARS) {
    throw new Error(`The ${label} is not valid.`);
  }
  if (/[\u0000-\u001f\u007f]/.test(id)) throw new Error(`The ${label} is not valid.`);
  return id;
}

/** @param {string} token */
export function hashToken(token) {
  return createHash('sha256').update(token, 'utf8').digest();
}

/** 32 random bytes, base64url: 43 characters. */
export function generateToken() {
  return randomBytes(32).toString('base64url');
}

let cachedSid;
function currentUserSid() {
  if (typeof cachedSid === 'string') return cachedSid;
  try {
    const root = process.env.SystemRoot || 'C:\\Windows';
    const out = execFileSync(path.join(root, 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    }).trim();
    const match = /"(S-1-[0-9-]+)"/.exec(out);
    if (match) cachedSid = match[1];
  } catch {
    return null;
  }
  return cachedSid ?? null;
}

/**
 * Limit a file to this Windows user (and keep 0600 elsewhere). Returns false
 * when the limit could not be applied.
 * @param {string} file
 */
export function protectFileForCurrentUser(file) {
  let ok = true;
  try { fs.chmodSync(file, 0o600); } catch { ok = false; }
  if (process.platform !== 'win32') return ok;
  const sid = currentUserSid();
  if (!sid) return false;
  try {
    const root = process.env.SystemRoot || 'C:\\Windows';
    execFileSync(path.join(root, 'System32', 'icacls.exe'), [file, '/inheritance:r', '/grant:r', `*${sid}:F`], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 5000,
    });
  } catch {
    return false;
  }
  return ok;
}

/**
 * Limit a file to this Windows user without blocking the event loop.
 * @param {string} file
 * @returns {Promise<boolean>}
 */
export function protectFileForCurrentUserAsync(file) {
  let ok = true;
  return fs.promises
    .chmod(file, 0o600)
    .catch(() => {
      ok = false;
    })
    .then(
      () =>
        new Promise((resolve) => {
          if (process.platform !== 'win32') {
            resolve(ok);
            return;
          }
          const sid = currentUserSid();
          if (!sid) {
            resolve(false);
            return;
          }
          const root = process.env.SystemRoot || 'C:\\Windows';
          execFile(
            path.join(root, 'System32', 'icacls.exe'),
            [file, '/inheritance:r', '/grant:r', `*${sid}:F`],
            { windowsHide: true, timeout: 5000 },
            (err) => resolve(err ? false : ok),
          );
        }),
    );
}

/**
 * Which address counts for the pause? All phone traffic arrives from Tailscale's
 * local proxy on loopback, so the socket address alone is 127.0.0.1 for everyone.
 * We take the last address in X-Forwarded-For when the socket is loopback (the
 * proxy appends the real phone there), else the socket address. This address is
 * used for the pause only, never for access: access is always decided by the key.
 * The right key is always tried first and resets the sender, so a right key is
 * never locked out by another sender's mistakes.
 * @param {import('node:http').IncomingMessage} req
 * @returns {string}
 */
export function senderOfRequest(req) {
  const rawRemote = req && req.socket ? req.socket.remoteAddress : '';
  const remote = normalizeSender(rawRemote);
  const header = req && req.headers ? req.headers['x-forwarded-for'] : undefined;
  const text = Array.isArray(header) ? header[0] : header;
  if (typeof text === 'string' && isLoopback(remote)) {
    // Tailscale's local proxy appends the real phone address at the end, so the
    // last entry is the one the proxy wrote, not one a phone might add itself.
    const parts = text.split(',');
    const last = parts[parts.length - 1].trim();
    if (last && last.length <= MAX_SENDER_CHARS && !/[\u0000-\u001f\u007f]/.test(last)) {
      return last;
    }
  }
  return remote || 'unknown';
}

/** @param {unknown} value */
function normalizeSender(value) {
  if (typeof value !== 'string') return '';
  let text = value.trim();
  if (text.startsWith('::ffff:')) text = text.slice(7);
  return text.slice(0, MAX_SENDER_CHARS);
}

/** @param {string} text */
function isLoopback(text) {
  return text === '127.0.0.1' || text === '::1' || text.startsWith('127.');
}

/** @param {unknown} value */
function cleanName(value) {
  if (typeof value !== 'string') throw new Error('The phone name must be text.');
  const name = value.trim();
  if (name.length === 0) throw new Error('The phone name must not be empty.');
  if (Array.from(name).length > 60) throw new Error('The phone name must be at most 60 characters.');
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new Error('The phone name has a character that cannot be used.');
  return name;
}

/** @param {number} ms */
function iso(ms) {
  return new Date(ms).toISOString();
}

/** @param {unknown} value */
function isIsoDate(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

/** @param {unknown} value */
function isHexHash(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
}

/** Constant-time compare, checking every entry so the count does not leak. */
function findMatch(hash, entries) {
  let found = null;
  for (const entry of entries) {
    if (entry.hash.length !== hash.length) continue;
    if (timingSafeEqual(entry.hash, hash)) found = entry;
  }
  return found;
}

export class Phones extends EventEmitter {
  /**
   * @param {{
   *   file: string,
   *   log?: (line: string) => void,
   *   now?: () => number,
   *   codeTtlMs?: number,
   *   lastSeenIntervalMs?: number,
   *   wrongPauseBaseMs?: number,
   *   wrongPauseMaxMs?: number,
   *   wrongAlertAfter?: number,
   *   maxSenders?: number,
   *   loopbackWrongLimit?: number,
   *   loopbackWindowMs?: number,
   *   protectFile?: (file: string) => boolean,
   *   protectFileAsync?: (file: string) => Promise<boolean>,
   *   maxMemberBotsPerProfile?: number,
   *   memberPersistDelayMs?: number,
   * }} options
   */
  constructor({
    file,
    log = () => {},
    now = () => Date.now(),
    codeTtlMs = 10 * 60 * 1000,
    lastSeenIntervalMs = 60 * 1000,
    wrongPauseBaseMs = 1000,
    wrongPauseMaxMs = 5 * 60 * 1000,
    wrongAlertAfter = 10,
    maxSenders = 1024,
    loopbackWrongLimit = 60,
    loopbackWindowMs = 60 * 1000,
    protectFile = protectFileForCurrentUser,
    protectFileAsync,
    maxMemberBotsPerProfile = DEFAULT_MAX_MEMBER_BOTS,
    memberPersistDelayMs = DEFAULT_MEMBER_PERSIST_DELAY_MS,
  }) {
    super();
    if (typeof file !== 'string' || file.length === 0) throw new Error('A phones file path is required.');
    this.file = file;
    this.log = log;
    this.now = now;
    this.codeTtlMs = codeTtlMs;
    this.lastSeenIntervalMs = lastSeenIntervalMs;
    this.wrongPauseBaseMs = wrongPauseBaseMs;
    this.wrongPauseMaxMs = wrongPauseMaxMs;
    this.wrongAlertAfter = wrongAlertAfter;
    this.maxSenders = maxSenders;
    this.loopbackWrongLimit = loopbackWrongLimit;
    this.loopbackWindowMs = loopbackWindowMs;
    this.protectFile = protectFile;
    this.protectFileAsync =
      typeof protectFileAsync === 'function'
        ? protectFileAsync
        : protectFile !== protectFileForCurrentUser
          ? async (target) => Boolean(protectFile(target))
          : protectFileForCurrentUserAsync;
    if (!Number.isInteger(maxMemberBotsPerProfile) || maxMemberBotsPerProfile < 1) {
      throw new Error('The member bot limit must be a positive whole number.');
    }
    this.maxMemberBotsPerProfile = maxMemberBotsPerProfile;
    this.memberPersistDelayMs = Number.isFinite(memberPersistDelayMs) && memberPersistDelayMs >= 0
      ? memberPersistDelayMs
      : DEFAULT_MEMBER_PERSIST_DELAY_MS;
    this.memberPersistDirty = false;
    this.memberPersistTimer = null;
    this.memberPersistPromise = null;
    this.wrongTimestamps = [];
    this.writeBlocked = false;

    /** @type {Map<string, { id: string, name: string, hash: Buffer, addedAt: string, lastSeen: string | null, profileId: string }>} */
    this.phones = new Map();
    /** @type {Map<string, { id: string, name: string, hash: Buffer, createdAt: string, expiresAt: string, expiresAtMs: number, timer: NodeJS.Timeout | null, profileId: string }>} */
    this.pending = new Map();
    /** @type {Map<string, Set<string>>} */
    this.memberBots = new Map();
    /** @type {Map<string, Set<string>>} */
    this.memberArtifacts = new Map();
    /** @type {Map<string, Set<string>>} */
    this.memberSchedules = new Map();
    /** @type {Map<string, string>} */
    this.memberDefaultBot = new Map();
    /** @type {Map<string, { failures: number, pausedUntil: number, lastAt: number, alerted: boolean }>} */
    this.senders = new Map();
    /** @type {{ at: string, sender: string, count: number }[]} */
    this.noticeList = [];
    this.damaged = null;
    this.timers = new Set();
    this.lastSeenDirty = false;
    this.lastSeenTimer = null;
    this.lastFlushAt = 0;
    this.writeCount = 0;
    this.lastSeenWrites = 0;
    this.protectWarned = false;

    this.load();
  }

  /** @returns {{ id: string, name: string, addedAt: string, lastSeen: string | null, profileId: string }} */
  publicPhone(phone) {
    return {
      id: phone.id,
      name: phone.name,
      addedAt: phone.addedAt,
      lastSeen: phone.lastSeen,
      profileId: storedProfileId(phone.profileId),
    };
  }

  /**
   * True when a member profile is already bound to a phone, a pending code or
   * a bot list. Owner is shared and never conflicts.
   * @param {unknown} profileId
   * @param {{ excludePhoneId?: string | null, excludePendingId?: string | null }} [options]
   * @returns {boolean}
   */
  isProfileInUse(profileId, { excludePhoneId = null, excludePendingId = null } = {}) {
    if (!isMemberProfileId(profileId)) return false;
    for (const phone of this.phones.values()) {
      if (phone.id === excludePhoneId) continue;
      if (phone.profileId === profileId) return true;
    }
    for (const pending of this.pending.values()) {
      if (pending.id === excludePendingId) continue;
      if (pending.profileId === profileId) return true;
    }
    return (
      this.memberBots.has(profileId) ||
      this.memberArtifacts.has(profileId) ||
      this.memberSchedules.has(profileId) ||
      this.memberDefaultBot.has(profileId)
    );
  }

  /**
   * Allocate an opaque, unique member profile id in the main process.
   * @returns {string}
   */
  allocateMemberProfileId() {
    for (let i = 0; i < 32; i += 1) {
      const candidate = makeMemberProfileId();
      if (isMemberProfileId(candidate) && !this.isProfileInUse(candidate)) return candidate;
    }
    throw new Error('A new profile could not be made. Try again.');
  }

  load() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    if (!fs.existsSync(this.file)) return;
    let parsed;
    let invalid = null;
    try {
      const text = fs.readFileSync(this.file, 'utf8');
      parsed = JSON.parse(text);
      this.validateFile(parsed);
    } catch (err) {
      invalid = err && err.message ? err.message : 'unknown error';
    }
    if (invalid) {
      this.keepDamaged(invalid);
      return;
    }
    const now = this.now();
    let migrated = false;
    for (const item of parsed.phones) {
      let profileId = item.profileId;
      if (profileId === undefined) {
        // Controlled upgrade of an older owner-only file: the record gets an
        // explicit owner profile and is written back below.
        profileId = DEFAULT_PROFILE_ID;
        migrated = true;
      }
      this.phones.set(item.id, {
        id: item.id,
        name: item.name,
        hash: Buffer.from(item.hash, 'hex'),
        addedAt: item.addedAt,
        lastSeen: item.lastSeen ?? null,
        profileId: storedProfileId(profileId),
      });
    }
    for (const item of parsed.pending ?? []) {
      const expiresAtMs = Date.parse(item.expiresAt);
      if (!(expiresAtMs > now)) continue;
      let profileId = item.profileId;
      if (profileId === undefined) {
        profileId = DEFAULT_PROFILE_ID;
        migrated = true;
      }
      const entry = {
        id: item.id,
        name: item.name,
        hash: Buffer.from(item.hash, 'hex'),
        createdAt: item.createdAt,
        expiresAt: item.expiresAt,
        expiresAtMs,
        timer: null,
        profileId: storedProfileId(profileId),
      };
      this.pending.set(entry.id, entry);
      this.scheduleExpiry(entry);
    }
    if (parsed.memberBots && typeof parsed.memberBots === 'object' && !Array.isArray(parsed.memberBots)) {
      for (const [profileId, list] of Object.entries(parsed.memberBots)) {
        if (!isMemberProfileId(profileId) || !Array.isArray(list)) continue;
        const set = new Set();
        for (const botId of list) {
          if (typeof botId === 'string' && botId.length > 0 && botId.length <= MAX_BOT_ID_CHARS) set.add(botId);
        }
        if (set.size > 0) this.memberBots.set(profileId, set);
      }
    }
    const loadIdMap = (/** @type {any} */ source, /** @type {Map<string, Set<string>>} */ target) => {
      if (!source || typeof source !== 'object' || Array.isArray(source)) return;
      for (const [profileId, list] of Object.entries(source)) {
        if (!isMemberProfileId(profileId) || !Array.isArray(list)) continue;
        const set = new Set();
        for (const id of list) {
          if (
            typeof id === 'string' &&
            id.length > 0 &&
            id.length <= MAX_BOT_ID_CHARS &&
            !/[\u0000-\u001f\u007f]/.test(id)
          ) {
            set.add(id);
          }
        }
        if (set.size > 0) target.set(profileId, set);
      }
    };
    loadIdMap(parsed.memberArtifacts, this.memberArtifacts);
    loadIdMap(parsed.memberSchedules, this.memberSchedules);
    if (
      parsed.memberDefaultBot &&
      typeof parsed.memberDefaultBot === 'object' &&
      !Array.isArray(parsed.memberDefaultBot)
    ) {
      for (const [profileId, botId] of Object.entries(parsed.memberDefaultBot)) {
        if (!isMemberProfileId(profileId)) continue;
        if (
          typeof botId === 'string' &&
          botId.length > 0 &&
          botId.length <= MAX_BOT_ID_CHARS &&
          !/[\u0000-\u001f\u007f]/.test(botId)
        ) {
          this.memberDefaultBot.set(profileId, botId);
        }
      }
    }
    if (migrated) {
      try {
        this.persist();
      } catch {
        this.log('The phones file could not be saved.');
      }
    }
  }

  /**
   * The bot ids one member profile is allowed to reach. Unknown profiles and
   * the owner key get an empty set.
   * @param {unknown} profileId
   * @returns {Set<string>}
   */
  getMemberBotIds(profileId) {
    if (!isMemberProfileId(profileId)) return new Set();
    const set = this.memberBots.get(/** @type {string} */ (profileId));
    return set ? new Set(set) : new Set();
  }

  /**
   * Allow one member profile to reach a bot it created. The save is debounced
   * and runs off the main thread so a hot create loop never blocks it.
   * @param {string} profileId
   * @param {string} botId
   * @returns {Set<string>}
   */
  addMemberBot(profileId, botId) {
    if (!isMemberProfileId(profileId)) {
      throw new Error('Choose a valid profile.');
    }
    const cleanBotId = cleanMemberBotId(botId);
    const existing = this.memberBots.get(profileId);
    if (existing && existing.has(cleanBotId)) return this.getMemberBotIds(profileId);
    if (existing && existing.size >= this.maxMemberBotsPerProfile) {
      throw new Error('This profile already has the maximum number of chats.');
    }
    let set = existing;
    if (!set) {
      set = new Set();
      this.memberBots.set(profileId, set);
    }
    set.add(cleanBotId);
    this.scheduleMemberPersist();
    return this.getMemberBotIds(profileId);
  }

  /**
   * Remove one bot from a member profile's allowed list. The save is debounced
   * and runs off the main thread.
   * @param {string} profileId
   * @param {string} botId
   * @returns {boolean}
   */
  removeMemberBot(profileId, botId) {
    if (!isMemberProfileId(profileId)) {
      throw new Error('Choose a valid profile.');
    }
    const cleanBotId = cleanMemberBotId(botId);
    const set = this.memberBots.get(profileId);
    if (!set || !set.has(cleanBotId)) return false;
    set.delete(cleanBotId);
    if (set.size === 0) this.memberBots.delete(profileId);
    if (this.memberDefaultBot.get(profileId) === cleanBotId) {
      this.memberDefaultBot.delete(profileId);
    }
    this.scheduleMemberPersist();
    return true;
  }

  /**
   * The artifact ids one member profile is allowed to reach.
   * @param {unknown} profileId
   * @returns {Set<string>}
   */
  getMemberArtifactIds(profileId) {
    if (!isMemberProfileId(profileId)) return new Set();
    const set = this.memberArtifacts.get(/** @type {string} */ (profileId));
    return set ? new Set(set) : new Set();
  }

  /**
   * Allow one member profile to reach an artifact it uploaded or owns.
   * @param {string} profileId
   * @param {string} artifactId
   * @returns {Set<string>}
   */
  addMemberArtifact(profileId, artifactId) {
    if (!isMemberProfileId(profileId)) {
      throw new Error('Choose a valid profile.');
    }
    const cleanId = cleanMemberItemId(artifactId, 'artifact id');
    const existing = this.memberArtifacts.get(profileId);
    if (existing && existing.has(cleanId)) return this.getMemberArtifactIds(profileId);
    if (existing && existing.size >= MAX_MEMBER_ARTIFACTS) {
      throw new Error('This profile already has the maximum number of artifacts.');
    }
    let set = existing;
    if (!set) {
      set = new Set();
      this.memberArtifacts.set(profileId, set);
    }
    set.add(cleanId);
    this.scheduleMemberPersist();
    return this.getMemberArtifactIds(profileId);
  }

  /**
   * Remove one artifact from a member profile's allowed list.
   * @param {string} profileId
   * @param {string} artifactId
   * @returns {boolean}
   */
  removeMemberArtifact(profileId, artifactId) {
    if (!isMemberProfileId(profileId)) {
      throw new Error('Choose a valid profile.');
    }
    const cleanId = cleanMemberItemId(artifactId, 'artifact id');
    const set = this.memberArtifacts.get(profileId);
    if (!set || !set.has(cleanId)) return false;
    set.delete(cleanId);
    if (set.size === 0) this.memberArtifacts.delete(profileId);
    this.scheduleMemberPersist();
    return true;
  }

  /**
   * The schedule ids one member profile is allowed to reach.
   * @param {unknown} profileId
   * @returns {Set<string>}
   */
  getMemberScheduleIds(profileId) {
    if (!isMemberProfileId(profileId)) return new Set();
    const set = this.memberSchedules.get(/** @type {string} */ (profileId));
    return set ? new Set(set) : new Set();
  }

  /**
   * Allow one member profile to reach a schedule it created.
   * @param {string} profileId
   * @param {string} scheduleId
   * @returns {Set<string>}
   */
  addMemberSchedule(profileId, scheduleId) {
    if (!isMemberProfileId(profileId)) {
      throw new Error('Choose a valid profile.');
    }
    const cleanId = cleanMemberItemId(scheduleId, 'schedule id');
    const existing = this.memberSchedules.get(profileId);
    if (existing && existing.has(cleanId)) return this.getMemberScheduleIds(profileId);
    if (existing && existing.size >= MAX_MEMBER_SCHEDULES) {
      throw new Error('This profile already has the maximum number of schedules.');
    }
    let set = existing;
    if (!set) {
      set = new Set();
      this.memberSchedules.set(profileId, set);
    }
    set.add(cleanId);
    this.scheduleMemberPersist();
    return this.getMemberScheduleIds(profileId);
  }

  /**
   * Remove one schedule from a member profile's allowed list.
   * @param {string} profileId
   * @param {string} scheduleId
   * @returns {boolean}
   */
  removeMemberSchedule(profileId, scheduleId) {
    if (!isMemberProfileId(profileId)) {
      throw new Error('Choose a valid profile.');
    }
    const cleanId = cleanMemberItemId(scheduleId, 'schedule id');
    const set = this.memberSchedules.get(profileId);
    if (!set || !set.has(cleanId)) return false;
    set.delete(cleanId);
    if (set.size === 0) this.memberSchedules.delete(profileId);
    this.scheduleMemberPersist();
    return true;
  }

  /**
   * The private default chat bot id for one member profile, or an empty string.
   * @param {unknown} profileId
   * @returns {string}
   */
  getMemberDefaultBotId(profileId) {
    if (!isMemberProfileId(profileId)) return '';
    return this.memberDefaultBot.get(/** @type {string} */ (profileId)) ?? '';
  }

  /**
   * Save the private default chat bot id for one member profile.
   * @param {string} profileId
   * @param {string} botId
   * @returns {string}
   */
  setMemberDefaultBotId(profileId, botId) {
    if (!isMemberProfileId(profileId)) {
      throw new Error('Choose a valid profile.');
    }
    const cleanBotId = cleanMemberBotId(botId);
    this.memberDefaultBot.set(profileId, cleanBotId);
    this.scheduleMemberPersist();
    return cleanBotId;
  }

  /** @param {any} parsed */
  validateFile(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    if (parsed.version !== FILE_VERSION) throw new Error('unknown version');
    if (!Array.isArray(parsed.phones)) throw new Error('phones is not a list');
    if (parsed.pending !== undefined && !Array.isArray(parsed.pending)) throw new Error('pending is not a list');
    const seen = new Set();
    for (const item of parsed.phones) {
      if (!item || typeof item !== 'object') throw new Error('bad phone');
      if (typeof item.id !== 'string' || item.id.length === 0 || seen.has(item.id)) throw new Error('bad phone id');
      if (typeof item.name !== 'string' || item.name.trim() === '') throw new Error('bad phone name');
      if (!isHexHash(item.hash)) throw new Error('bad phone key hash');
      if (!isIsoDate(item.addedAt)) throw new Error('bad added time');
      if (item.lastSeen !== null && item.lastSeen !== undefined && !isIsoDate(item.lastSeen)) throw new Error('bad last seen time');
      if (item.profileId !== undefined && !isAllowedPhoneProfileId(item.profileId)) throw new Error('bad phone profile');
      seen.add(item.id);
    }
    for (const item of parsed.pending ?? []) {
      if (!item || typeof item !== 'object') throw new Error('bad pending code');
      if (typeof item.id !== 'string' || item.id.length === 0 || seen.has(item.id)) throw new Error('bad pending id');
      if (typeof item.name !== 'string' || item.name.trim() === '') throw new Error('bad pending name');
      if (!isHexHash(item.hash)) throw new Error('bad pending key hash');
      if (!isIsoDate(item.createdAt) || !isIsoDate(item.expiresAt)) throw new Error('bad pending time');
      if (item.profileId !== undefined && !isAllowedPhoneProfileId(item.profileId)) throw new Error('bad pending profile');
      seen.add(item.id);
    }
    if (parsed.memberBots !== undefined) {
      if (!parsed.memberBots || typeof parsed.memberBots !== 'object' || Array.isArray(parsed.memberBots)) {
        throw new Error('bad member bots');
      }
      for (const [profileId, list] of Object.entries(parsed.memberBots)) {
        if (!isMemberProfileId(profileId)) throw new Error('bad member bot profile');
        if (!Array.isArray(list)) throw new Error('bad member bot list');
        for (const botId of list) {
          if (
            typeof botId !== 'string' ||
            botId.length === 0 ||
            botId.length > MAX_BOT_ID_CHARS ||
            /[\u0000-\u001f\u007f]/.test(botId)
          ) {
            throw new Error('bad member bot id');
          }
        }
      }
    }
    const validateIdMap = (/** @type {any} */ value, /** @type {string} */ label, /** @type {string} */ idLabel) => {
      if (value === undefined) return;
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`bad ${label}`);
      }
      for (const [profileId, list] of Object.entries(value)) {
        if (!isMemberProfileId(profileId)) throw new Error(`bad ${label} profile`);
        if (!Array.isArray(list)) throw new Error(`bad ${label} list`);
        for (const id of list) {
          if (
            typeof id !== 'string' ||
            id.length === 0 ||
            id.length > MAX_BOT_ID_CHARS ||
            /[\u0000-\u001f\u007f]/.test(id)
          ) {
            throw new Error(`bad ${idLabel}`);
          }
        }
      }
    };
    validateIdMap(parsed.memberArtifacts, 'member artifacts', 'member artifact id');
    validateIdMap(parsed.memberSchedules, 'member schedules', 'member schedule id');
    if (parsed.memberDefaultBot !== undefined) {
      if (
        !parsed.memberDefaultBot ||
        typeof parsed.memberDefaultBot !== 'object' ||
        Array.isArray(parsed.memberDefaultBot)
      ) {
        throw new Error('bad member default bot');
      }
      for (const [profileId, botId] of Object.entries(parsed.memberDefaultBot)) {
        if (!isMemberProfileId(profileId)) throw new Error('bad member default bot profile');
        if (
          typeof botId !== 'string' ||
          botId.length === 0 ||
          botId.length > MAX_BOT_ID_CHARS ||
          /[\u0000-\u001f\u007f]/.test(botId)
        ) {
          throw new Error('bad member default bot id');
        }
      }
    }
  }

  /** @param {string} reason */
  keepDamaged(reason) {
    const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, '-');
    let kept = `${this.file}.damaged-${stamp}`;
    let n = 1;
    while (fs.existsSync(kept)) {
      kept = `${this.file}.damaged-${stamp}-${n}`;
      n += 1;
    }
    let copied = false;
    try {
      fs.renameSync(this.file, kept);
      copied = true;
    } catch {
      try {
        fs.copyFileSync(this.file, kept);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied) {
      this.damaged = { path: null, reason };
      this.writeBlocked = true;
      this.log('The damaged phones file could not be kept aside. Writes are stopped until it can be copied.');
      return;
    }
    this.damaged = { path: kept, reason };
    this.log(`The phones file was damaged and was kept as ${kept}.`);
  }

  /**
   * Build the saved file text. Invalid internal profiles are refused.
   * @param {{ excludePhoneId?: string | null, excludePendingId?: string | null }} [options]
   */
  serialize({ excludePhoneId = null, excludePendingId = null } = {}) {
    const profileForFile = (profileId) => {
      if (!isAllowedPhoneProfileId(profileId)) throw new Error('A phone profile is not valid.');
      return /** @type {string} */ (profileId);
    };
    const data = {
      version: FILE_VERSION,
      phones: [...this.phones.values()]
        .filter((p) => p.id !== excludePhoneId)
        .map((p) => ({
          id: p.id, name: p.name, hash: p.hash.toString('hex'), addedAt: p.addedAt, lastSeen: p.lastSeen,
          profileId: profileForFile(p.profileId),
        })),
      pending: [...this.pending.values()]
        .filter((p) => p.id !== excludePendingId)
        .map((p) => ({
          id: p.id, name: p.name, hash: p.hash.toString('hex'), createdAt: p.createdAt, expiresAt: p.expiresAt,
          profileId: profileForFile(p.profileId),
        })),
      memberBots: Object.fromEntries(
        [...this.memberBots.keys()]
          .filter((profileId) => isMemberProfileId(profileId))
          .sort()
          .map((profileId) => [profileId, [...this.memberBots.get(profileId)].sort()])
          .filter(([, list]) => list.length > 0),
      ),
      memberArtifacts: Object.fromEntries(
        [...this.memberArtifacts.keys()]
          .filter((profileId) => isMemberProfileId(profileId))
          .sort()
          .map((profileId) => [profileId, [...this.memberArtifacts.get(profileId)].sort()])
          .filter(([, list]) => list.length > 0),
      ),
      memberSchedules: Object.fromEntries(
        [...this.memberSchedules.keys()]
          .filter((profileId) => isMemberProfileId(profileId))
          .sort()
          .map((profileId) => [profileId, [...this.memberSchedules.get(profileId)].sort()])
          .filter(([, list]) => list.length > 0),
      ),
      memberDefaultBot: Object.fromEntries(
        [...this.memberDefaultBot.keys()]
          .filter((profileId) => isMemberProfileId(profileId))
          .sort()
          .map((profileId) => [profileId, this.memberDefaultBot.get(profileId)]),
      ),
    };
    return `${JSON.stringify(data, null, 2)}\n`;
  }

  /**
   * Write the file atomically, optionally without one phone or one pending code.
   * @param {{ excludePhoneId?: string | null, excludePendingId?: string | null }} [options]
   */
  persist({ excludePhoneId = null, excludePendingId = null } = {}) {
    if (this.writeBlocked) {
      throw new Error('The damaged phones file was not kept aside, so the list cannot be saved.');
    }
    const text = this.serialize({ excludePhoneId, excludePendingId });
    const tmp = `${this.file}.tmp-${randomUUID()}`;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    let protectedOk = false;
    try {
      fs.writeFileSync(tmp, '', { encoding: 'utf8', mode: 0o600 });
      try {
        protectedOk = Boolean(this.protectFile(tmp));
      } catch {
        protectedOk = false;
      }
      fs.writeFileSync(tmp, text, { encoding: 'utf8' });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* not made */ }
      throw err;
    }
    if (!protectedOk && !this.protectWarned) {
      this.protectWarned = true;
      this.log('The phones file could not be limited to this Windows user.');
    }
    this.writeCount += 1;
    if (this.lastSeenDirty) {
      this.lastSeenDirty = false;
      this.lastFlushAt = this.now();
    }
  }

  /**
   * Write the file without blocking the main thread. Used for member bot
   * changes, which can arrive in a loop from a phone.
   * @param {{ excludePhoneId?: string | null, excludePendingId?: string | null }} [options]
   */
  async persistAsync({ excludePhoneId = null, excludePendingId = null } = {}) {
    if (this.writeBlocked) {
      throw new Error('The damaged phones file was not kept aside, so the list cannot be saved.');
    }
    const text = this.serialize({ excludePhoneId, excludePendingId });
    const tmp = `${this.file}.tmp-${randomUUID()}`;
    await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
    let protectedOk = false;
    try {
      await fs.promises.writeFile(tmp, '', { encoding: 'utf8', mode: 0o600 });
      try {
        protectedOk = Boolean(await this.protectFileAsync(tmp));
      } catch {
        protectedOk = false;
      }
      await fs.promises.writeFile(tmp, text, { encoding: 'utf8' });
      await fs.promises.rename(tmp, this.file);
    } catch (err) {
      await fs.promises.unlink(tmp).catch(() => {});
      throw err;
    }
    if (!protectedOk && !this.protectWarned) {
      this.protectWarned = true;
      this.log('The phones file could not be limited to this Windows user.');
    }
    this.writeCount += 1;
    if (this.lastSeenDirty) {
      this.lastSeenDirty = false;
      this.lastFlushAt = this.now();
    }
  }

  /** Debounce a member bot save so many changes become one async write. */
  scheduleMemberPersist() {
    if (this.writeBlocked) {
      this.log('The phones file could not be saved.');
      return;
    }
    this.memberPersistDirty = true;
    if (this.memberPersistTimer || this.memberPersistPromise) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (this.memberPersistTimer === timer) this.memberPersistTimer = null;
      void this.runMemberPersist();
    }, this.memberPersistDelayMs);
    if (typeof timer.unref === 'function') timer.unref();
    this.memberPersistTimer = timer;
    this.timers.add(timer);
  }

  async runMemberPersist() {
    if (this.memberPersistPromise) return this.memberPersistPromise;
    if (!this.memberPersistDirty) return undefined;
    this.memberPersistDirty = false;
    const task = this.persistAsync()
      .catch(() => {
        this.memberPersistDirty = true;
        this.log('The phones file could not be saved.');
      })
      .finally(() => {
        if (this.memberPersistPromise === task) this.memberPersistPromise = null;
        if (this.memberPersistDirty && !this.writeBlocked) this.scheduleMemberPersist();
      });
    this.memberPersistPromise = task;
    return task;
  }

  /** Wait for any pending off-thread phone save. */
  flush() {
    if (this.memberPersistTimer) {
      clearTimeout(this.memberPersistTimer);
      this.timers.delete(this.memberPersistTimer);
      this.memberPersistTimer = null;
      void this.runMemberPersist();
    }
    return this.memberPersistPromise ?? Promise.resolve();
  }

  /** @param {any} entry */
  scheduleExpiry(entry) {
    const delay = Math.max(0, entry.expiresAtMs - this.now());
    entry.timer = setTimeout(() => {
      this.timers.delete(entry.timer);
      const current = this.pending.get(entry.id);
      if (!current) return;
      this.pending.delete(entry.id);
      try {
        this.persist();
      } catch {
        this.log('The phones file could not be saved.');
      }
      this.emit('expired', entry.id);
    }, delay);
    if (typeof entry.timer.unref === 'function') entry.timer.unref();
    this.timers.add(entry.timer);
  }

  list() {
    return [...this.phones.values()]
      .map((phone) => this.publicPhone(phone))
      .sort((a, b) => Date.parse(a.addedAt) - Date.parse(b.addedAt));
  }

  listPending() {
    return [...this.pending.values()].map((p) => ({ id: p.id, name: p.name, createdAt: p.createdAt, expiresAt: p.expiresAt }));
  }

  /**
   * Add a pending phone. The code ends after 10 minutes or when cancelled.
   * @param {string} name
   * @param {{ profileId?: string }} [options]
   */
  add(name, options = {}) {
    const clean = cleanName(name);
    const optionObject = options && typeof options === 'object' ? /** @type {any} */ (options) : {};
    const audience =
      optionObject.audience === undefined || optionObject.audience === null
        ? null
        : optionObject.audience;
    if (audience !== null && audience !== 'owner' && audience !== 'member') {
      throw new Error('Choose a valid profile.');
    }
    let profileId;
    if (audience === 'member') {
      if (optionObject.profileId !== undefined && optionObject.profileId !== null) {
        throw new Error('Choose a valid profile.');
      }
      profileId = this.allocateMemberProfileId();
    } else if (audience === 'owner') {
      if (
        optionObject.profileId !== undefined &&
        optionObject.profileId !== null &&
        optionObject.profileId !== DEFAULT_PROFILE_ID
      ) {
        throw new Error('Choose a valid profile.');
      }
      profileId = DEFAULT_PROFILE_ID;
    } else {
      profileId = cleanAddProfileId(optionObject.profileId);
      if (profileId !== DEFAULT_PROFILE_ID && this.isProfileInUse(profileId)) {
        throw new Error('This profile is already used by another phone.');
      }
    }
    const token = generateToken();
    const id = randomUUID();
    const createdAtMs = this.now();
    const expiresAtMs = createdAtMs + this.codeTtlMs;
    const entry = {
      id,
      name: clean,
      hash: hashToken(token),
      createdAt: iso(createdAtMs),
      expiresAt: iso(expiresAtMs),
      expiresAtMs,
      timer: null,
      profileId,
    };
    this.pending.set(id, entry);
    this.scheduleExpiry(entry);
    this.persist();
    return {
      id,
      name: clean,
      token,
      createdAt: entry.createdAt,
      expiresAt: entry.expiresAt,
      profileId,
      cancel: () => this.cancelPending(id),
    };
  }

  /** @param {string} id */
  cancelPending(id) {
    const entry = this.pending.get(id);
    if (!entry) return false;
    let failure = null;
    try {
      this.persist({ excludePendingId: id });
    } catch (err) {
      failure = err;
    }
    if (entry.timer) {
      clearTimeout(entry.timer);
      this.timers.delete(entry.timer);
      entry.timer = null;
    }
    this.pending.delete(id);
    this.emit('cancelled', id);
    if (failure) {
      this.log('The phones file could not be saved.');
      throw new Error('The connection code was cancelled, but its saved entry could not be changed.');
    }
    return true;
  }

  /**
   * Take over an existing key as a phone (the owner's present key).
   * @param {string} token
   * @param {string} [name]
   */
  importKey(token, name = 'Owner phone') {
    if (typeof token !== 'string' || token.length === 0) throw new Error('The access key is missing.');
    const clean = cleanName(name);
    const hash = hashToken(token);
    const existing = findMatch(hash, this.phones.values());
    if (existing) return this.publicPhone(existing);
    const pending = findMatch(hash, this.pending.values());
    if (pending) {
      const result = this.confirmPending(pending);
      return this.publicPhone(result);
    }
    const entry = {
      id: randomUUID(),
      name: clean,
      hash,
      addedAt: iso(this.now()),
      lastSeen: null,
      profileId: DEFAULT_PROFILE_ID,
    };
    this.phones.set(entry.id, entry);
    this.persist();
    this.emit('added', entry.id);
    return this.publicPhone(entry);
  }

  /** @param {{ id: string, name: string, hash: Buffer }} pending */
  confirmPending(pending) {
    if (pending.timer) {
      clearTimeout(pending.timer);
      this.timers.delete(pending.timer);
    }
    this.pending.delete(pending.id);
    const nowMs = this.now();
    const entry = {
      id: pending.id,
      name: pending.name,
      hash: pending.hash,
      addedAt: iso(nowMs),
      lastSeen: iso(nowMs),
      profileId: storedProfileId(pending.profileId),
    };
    this.phones.set(entry.id, entry);
    this.persist();
    this.emit('confirmed', entry.id);
    return entry;
  }

  /** @param {string} sender */
  touchSender(sender, t) {
    let state = this.senders.get(sender);
    if (state) {
      this.senders.delete(sender);
    } else {
      state = { failures: 0, pausedUntil: 0, lastAt: t, alerted: false };
    }
    this.senders.set(sender, state);
    while (this.senders.size > this.maxSenders) {
      const oldest = this.senders.keys().next().value;
      if (oldest === undefined) break;
      this.senders.delete(oldest);
    }
    return state;
  }

  /** @param {{ lastSeen: string | null }} phone */
  touchLastSeen(phone) {
    phone.lastSeen = iso(this.now());
    this.lastSeenDirty = true;
    if (this.lastSeenTimer !== null) return;
    const since = this.now() - this.lastFlushAt;
    const delay = Math.max(0, this.lastSeenIntervalMs - since);
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (this.lastSeenTimer === timer) this.lastSeenTimer = null;
      if (!this.lastSeenDirty) return;
      try {
        this.persist();
        this.lastSeenWrites += 1;
      } catch {
        this.log('The phones file could not be saved.');
      }
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
    this.lastSeenTimer = timer;
    this.timers.add(timer);
  }

  /**
   * Check a presented key. The right key is always tried before any pause.
   * @param {string} token
   * @param {string} [sender]
   */
  authenticate(token, sender = 'unknown') {
    if (typeof token !== 'string' || token.length === 0) {
      return { ok: false, status: 401, reason: 'missing', message: 'Missing access key.' };
    }
    if (token.length > MAX_TOKEN_CHARS) {
      const key = normalizeSender(sender) || 'unknown';
      return this.wrongKey(key, this.now());
    }
    const hash = hashToken(token);
    const confirmed = findMatch(hash, this.phones.values());
    let pending = null;
    for (const entry of this.pending.values()) {
      if (entry.expiresAtMs > this.now() && entry.hash.length === hash.length && timingSafeEqual(entry.hash, hash)) pending = entry;
    }

    if (confirmed || pending) {
      const key = normalizeSender(sender) || 'unknown';
      this.senders.delete(key);
      if (pending && !confirmed) {
        const entry = this.confirmPending(pending);
        return { ok: true, confirmedNow: true, phone: this.publicPhone(entry) };
      }
      if (confirmed) {
        this.touchLastSeen(confirmed);
        return { ok: true, confirmedNow: false, phone: this.publicPhone(confirmed) };
      }
    }

    const key = normalizeSender(sender) || 'unknown';
    return this.wrongKey(key, this.now());
  }

  /**
   * Record a wrong key for one sender, and cap the sum of wrong keys from
   * loopback per minute. A right key is always checked before this.
   * @param {string} key
   * @param {number} t
   */
  wrongKey(key, t) {
    const state = this.touchSender(key, t);
    if (t - state.lastAt > 15 * 60 * 1000) {
      state.failures = 0;
      state.pausedUntil = 0;
      state.alerted = false;
    }
    if (state.pausedUntil > t) {
      return {
        ok: false,
        status: 429,
        reason: 'paused',
        retryAfterMs: state.pausedUntil - t,
        message: 'Too many wrong keys. Wait a moment and try again.',
      };
    }
    while (this.wrongTimestamps.length > 0 && this.wrongTimestamps[0] <= t - this.loopbackWindowMs) {
      this.wrongTimestamps.shift();
    }
    if (this.wrongTimestamps.length >= this.loopbackWrongLimit) {
      const waitMs = Math.max(1, this.loopbackWindowMs - (t - this.wrongTimestamps[0]));
      return {
        ok: false,
        status: 429,
        reason: 'paused',
        retryAfterMs: waitMs,
        message: 'Too many wrong keys. Wait a moment and try again.',
      };
    }
    this.wrongTimestamps.push(t);
    this.recordFailure(state, t, key);
    return { ok: false, status: 401, reason: 'wrong', message: 'Wrong access key.' };
  }

  /**
   * @param {{ failures: number, pausedUntil: number, lastAt: number, alerted: boolean }} state
   * @param {number} t
   * @param {string} sender
   */
  recordFailure(state, t, sender) {
    state.failures += 1;
    state.lastAt = t;
    const power = Math.min(state.failures - 1, 20);
    const pause = Math.min(this.wrongPauseMaxMs, this.wrongPauseBaseMs * 2 ** power);
    state.pausedUntil = t + pause;
    if (state.failures === this.wrongAlertAfter && !state.alerted) {
      state.alerted = true;
      const notice = { at: iso(t), sender, count: state.failures };
      this.noticeList.push(notice);
      if (this.noticeList.length > MAX_NOTICES) this.noticeList.shift();
      this.log(`${state.failures} wrong keys in a row from ${sender}.`);
      this.emit('notice', notice);
    }
  }

  /** @param {string} id */
  get(id) {
    const phone = this.phones.get(id);
    return phone ? this.publicPhone(phone) : null;
  }

  /**
   * @param {string} id
   * @param {string} name
   */
  rename(id, name) {
    const clean = cleanName(name);
    const phone = this.phones.get(id);
    if (!phone) {
      const err = new Error('Phone not found.');
      err.code = 'PHONE_NOT_FOUND';
      throw err;
    }
    phone.name = clean;
    this.persist();
    this.emit('renamed', id);
    return this.publicPhone(phone);
  }

  /**
   * Assign a profile to one paired phone. The save happens before memory
   * changes so a failed save leaves the old profile in place.
   * @param {string} id
   * @param {string} profileId
   */
  setProfile(id, profileId) {
    if (!isAllowedPhoneProfileId(profileId)) throw new Error('Choose a valid profile.');
    const phone = this.phones.get(id);
    if (!phone) {
      const err = new Error('Phone not found.');
      err.code = 'PHONE_NOT_FOUND';
      throw err;
    }
    const previous = storedProfileId(phone.profileId);
    if (previous === profileId) return this.publicPhone(phone);
    if (profileId === DEFAULT_PROFILE_ID) {
      throw new Error('The owner profile cannot be assigned here.');
    }
    if (this.isProfileInUse(profileId, { excludePhoneId: id })) {
      throw new Error('This profile is already used by another phone.');
    }
    phone.profileId = /** @type {string} */ (profileId);
    try {
      this.persist();
    } catch (error) {
      phone.profileId = previous;
      throw error;
    }
    if (isMemberProfileId(previous) !== isMemberProfileId(profileId) || previous !== profileId) {
      const notice = {
        at: iso(this.now()),
        sender: 'phone-profile',
        count: 1,
        phoneId: id,
        from: previous,
        to: profileId,
      };
      this.noticeList.push(notice);
      if (this.noticeList.length > MAX_NOTICES) this.noticeList.shift();
      this.log(`Phone profile changed from ${previous || 'none'} to ${profileId}.`);
      this.emit('notice', notice);
    }
    this.emit('profile', id);
    return this.publicPhone(phone);
  }

  /**
   * Remove a phone. Save first, then change memory and emit 'removed'. If the
   * save fails, the phone is still blocked for this session and its open
   * connections are still cut, and the caller gets an error in plain words.
   * @param {string} id
   */
  remove(id) {
    const phone = this.phones.get(id);
    if (!phone) return false;
    try {
      this.persist({ excludePhoneId: id });
    } catch {
      this.phones.delete(id);
      this.emit('removed', id);
      this.log('The phones file could not be saved.');
      throw new Error('The phone is blocked now, but its saved entry could not be changed. It stays blocked until My Agent closes.');
    }
    this.phones.delete(id);
    this.emit('removed', id);
    return true;
  }

  notices() {
    return this.noticeList.map((n) => ({ ...n }));
  }

  rateLimitSize() {
    return this.senders.size;
  }

  stats() {
    return { writes: this.writeCount, lastSeenWrites: this.lastSeenWrites };
  }

  close() {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    if (this.memberPersistTimer) {
      clearTimeout(this.memberPersistTimer);
      this.memberPersistTimer = null;
    }
    if (this.memberPersistDirty && !this.writeBlocked) {
      try {
        this.persist();
        this.memberPersistDirty = false;
      } catch {
        this.log('The phones file could not be saved.');
      }
    }
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (this.lastSeenTimer) {
      clearTimeout(this.lastSeenTimer);
      this.lastSeenTimer = null;
    }
    this.removeAllListeners();
  }
}

/**
 * @param {ConstructorParameters<typeof Phones>[0]} options
 */
export function createPhones(options) {
  return new Phones(options);
}

export default createPhones;
