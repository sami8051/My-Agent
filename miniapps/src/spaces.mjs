// TASK-30: Meta Muse-style per-phone isolated spaces, shared grants and sentinel consent gate.
// Pure rules plus SQLite persistence, shared by the HTTP routes and the MCP tools.

import { randomUUID } from 'node:crypto';
import { AppError, isPlainObject } from './checks.mjs';

export const PROFILE_ROLES = Object.freeze(['owner', 'member']);
export const SPACE_ITEM_KINDS = Object.freeze(['note', 'my_app', 'file', 'memory']);
export const SHARE_RESOURCE_KINDS = Object.freeze(['my_app', 'note', 'file']);
export const SHARE_PERMISSIONS = Object.freeze(['read', 'edit']);
export const SENTINEL_LEVELS = Object.freeze(['nothing', 'free_times', 'basics', 'everything']);
export const PEER_MESSAGE_KINDS = Object.freeze(['message', 'question']);
export const PEER_MESSAGE_STATUSES = Object.freeze(['pending_review', 'approved', 'denied']);
export const PEER_MESSAGE_ORIGIN = 'peer_agent';
export const SHARED_SPACE_ROLES = Object.freeze(['can_view', 'can_use', 'can_edit_code']);
export const SHARED_SPACE_ACTIONS = Object.freeze(['view', 'use', 'edit_code', 'manage']);
export const SHARED_SPACE_ITEM_KINDS = Object.freeze(['my_app', 'note', 'file', 'proposal']);
export const SHARED_SPACE_POST_KINDS = Object.freeze(['my_app', 'note', 'file']);
const DEFAULT_SHARED_SPACE_ROLE = 'can_use';
const MAX_SHARED_SPACE_NAME = 120;
const MAX_SHARED_SPACE_DESCRIPTION = 2000;

const OWNER_PROFILE_ID = 'owner';
const PROFILE_ID_RE = /^(owner|member-[A-Za-z0-9_-]{1,64})$/;
const MAX_DISPLAY_NAME = 80;
const MAX_TITLE = 200;
const MAX_CONTENT = 200 * 1024;
const MAX_TEXT = 4000;
const MAX_NEVER_SHARE_TERMS = 100;
const MAX_NEVER_SHARE_TERM = 120;
const MAX_RESOURCE_ID = 200;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const SPACES_SCHEMA = `
CREATE TABLE IF NOT EXISTS profiles (
  profile_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  never_share TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS space_items (
  id TEXT PRIMARY KEY,
  owner_profile_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('note', 'my_app', 'file', 'memory')),
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS space_items_owner ON space_items(owner_profile_id);
CREATE TABLE IF NOT EXISTS share_grants (
  id TEXT PRIMARY KEY,
  owner_profile_id TEXT NOT NULL,
  target_profile_id TEXT NOT NULL,
  resource_kind TEXT NOT NULL CHECK (resource_kind IN ('my_app', 'note', 'file')),
  resource_id TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('read', 'edit')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT
);
CREATE INDEX IF NOT EXISTS share_grants_tuple
  ON share_grants(target_profile_id, owner_profile_id, resource_kind, resource_id);
CREATE TABLE IF NOT EXISTS sentinel_rules (
  owner_profile_id TEXT NOT NULL,
  peer_profile_id TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('nothing', 'free_times', 'basics', 'everything')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_profile_id, peer_profile_id)
);
CREATE TABLE IF NOT EXISTS peer_messages (
  id TEXT PRIMARY KEY,
  from_profile_id TEXT NOT NULL,
  to_profile_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'message',
  text TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'peer_agent',
  counts_as_owner_word INTEGER NOT NULL DEFAULT 0,
  auto_replied INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending_review',
  reply_text TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  decided_at TEXT,
  decided_by TEXT
);
CREATE INDEX IF NOT EXISTS peer_messages_inbox ON peer_messages(to_profile_id, created_at);
CREATE TABLE IF NOT EXISTS shared_spaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  owner_profile_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS shared_spaces_owner ON shared_spaces(owner_profile_id);
CREATE TABLE IF NOT EXISTS shared_space_members (
  space_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('can_view', 'can_use', 'can_edit_code')),
  added_at TEXT NOT NULL,
  PRIMARY KEY (space_id, profile_id)
);
CREATE INDEX IF NOT EXISTS shared_space_members_profile ON shared_space_members(profile_id);
CREATE TABLE IF NOT EXISTS shared_space_items (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('my_app', 'note', 'file', 'proposal')),
  title TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  author_profile_id TEXT NOT NULL,
  counts_as_owner_word INTEGER NOT NULL DEFAULT 0,
  auto_executed INTEGER NOT NULL DEFAULT 0,
  requires_target_approval INTEGER NOT NULL DEFAULT 0,
  target_profile_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS shared_space_items_space ON shared_space_items(space_id, created_at);
`;

/**
 * Normalize text for sentinel matching. Lowercases English and folds Arabic/Persian
 * letter variants so the same word matches in both scripts.
 * @param {unknown} value
 */
function normalizeForMatch(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\u064A/g, '\u06CC')
    .replace(/\u0649/g, '\u06CC')
    .replace(/\u0643/g, '\u06A9')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Sentinel check. neverShare is always checked first, before the sharing level.
 * @param {{ text?: unknown, level?: unknown, neverShare?: unknown }} [input]
 * @returns {{ allowed: boolean, reason: string, matchedTerm?: string }}
 */
export function evaluateSentinelCheck({ text, level, neverShare } = {}) {
  const haystack = normalizeForMatch(typeof text === 'string' ? text : '');
  const terms = Array.isArray(neverShare) ? neverShare : [];
  for (const raw of terms) {
    if (typeof raw !== 'string') continue;
    const term = raw.trim();
    if (term === '') continue;
    const needle = normalizeForMatch(term);
    if (needle !== '' && haystack.includes(needle)) {
      return { allowed: false, reason: 'never_share_match', matchedTerm: term };
    }
  }
  if (level !== 'free_times' && level !== 'basics' && level !== 'everything') {
    return { allowed: false, reason: 'sharing_off' };
  }
  return { allowed: true, reason: 'allowed' };
}

/**
 * Pure permission check for Meta Muse-style Shared Spaces.
 * The owner always has full control. A member has one of three roles:
 * can_view (view only), can_use (view, add/check items, post notes/files, propose actions)
 * and can_edit_code (view, use, edit/rebuild app code and structure).
 * Only the owner can manage members or delete the space.
 * Membership never grants another profile access to personal credentials, Gmail, Calendar or Vault.
 * @param {unknown} actorProfileId
 * @param {unknown} spaceOwnerId
 * @param {unknown} memberRole
 * @param {unknown} action
 */
export function canActInSharedSpace(actorProfileId, spaceOwnerId, memberRole, action) {
  if (typeof action !== 'string' || !SHARED_SPACE_ACTIONS.includes(action)) return false;
  if (typeof actorProfileId !== 'string' || actorProfileId === '') return false;
  if (typeof spaceOwnerId !== 'string' || spaceOwnerId === '') return false;
  if (actorProfileId === spaceOwnerId) return true;
  if (typeof memberRole !== 'string' || !SHARED_SPACE_ROLES.includes(memberRole)) return false;
  if (action === 'view') return true;
  if (action === 'use') return memberRole === 'can_use' || memberRole === 'can_edit_code';
  if (action === 'edit_code') return memberRole === 'can_edit_code';
  return false;
}

/**
 * @param {unknown} value
 * @param {string} field
 */
function checkProfileId(value, field = 'profileId') {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError(400, `${field} is required: owner or a member-... profile id.`);
  }
  const text = value.trim();
  if (text.length > 80 || !PROFILE_ID_RE.test(text)) {
    throw new AppError(400, `${field} must be "owner" or start with "member-".`);
  }
  return text;
}

/**
 * @param {unknown} value
 */
function checkDisplayName(value) {
  if (typeof value !== 'string') throw new AppError(400, 'displayName is required: text, 1 to 80 characters.');
  const text = value.trim();
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new AppError(400, 'displayName must not have control characters.');
  if (text.length < 1 || text.length > MAX_DISPLAY_NAME) {
    throw new AppError(400, `displayName must be 1 to ${MAX_DISPLAY_NAME} characters.`);
  }
  return text;
}

/**
 * @param {unknown} value
 */
function checkItemKind(value) {
  if (typeof value !== 'string' || !SPACE_ITEM_KINDS.includes(value)) {
    throw new AppError(400, 'kind must be note, my_app, file or memory.');
  }
  return value;
}

/**
 * @param {unknown} value
 */
function checkTitle(value) {
  if (typeof value !== 'string') throw new AppError(400, 'title is required: text, 1 to 200 characters.');
  const text = value.trim();
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new AppError(400, 'title must not have control characters.');
  if (text.length < 1 || text.length > MAX_TITLE) {
    throw new AppError(400, `title must be 1 to ${MAX_TITLE} characters.`);
  }
  return text;
}

/**
 * @param {unknown} value
 */
function checkContent(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new AppError(400, 'content must be text.');
  if (value.length > MAX_CONTENT) throw new AppError(400, `content must be at most ${MAX_CONTENT} characters.`);
  return value;
}

/**
 * @param {unknown} value
 */
function checkResourceKind(value) {
  if (typeof value !== 'string' || !SHARE_RESOURCE_KINDS.includes(value)) {
    throw new AppError(400, 'resourceKind must be my_app, note or file.');
  }
  return value;
}

/**
 * @param {unknown} value
 */
function checkResourceId(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError(400, 'resourceId is required: the id of the item or My app to share.');
  }
  const text = value.trim();
  if (text.length > MAX_RESOURCE_ID) throw new AppError(400, `resourceId must be at most ${MAX_RESOURCE_ID} characters.`);
  return text;
}

/**
 * @param {unknown} value
 */
function checkPermission(value) {
  if (value === undefined || value === null) return 'read';
  if (typeof value !== 'string' || !SHARE_PERMISSIONS.includes(value)) {
    throw new AppError(400, 'permission must be read or edit.');
  }
  return value;
}

/**
 * @param {unknown} value
 */
function checkLevel(value) {
  if (typeof value !== 'string' || !SENTINEL_LEVELS.includes(value)) {
    throw new AppError(400, 'level must be nothing, free_times, basics or everything.');
  }
  return value;
}

/**
 * @param {unknown} value
 */
function checkNeverShare(value) {
  if (!Array.isArray(value)) throw new AppError(400, 'neverShare must be a list of words or phrases.');
  if (value.length > MAX_NEVER_SHARE_TERMS) {
    throw new AppError(400, `neverShare must have at most ${MAX_NEVER_SHARE_TERMS} terms.`);
  }
  const seen = new Set();
  const terms = [];
  for (const item of value) {
    if (typeof item !== 'string') throw new AppError(400, 'Every neverShare term must be text.');
    const term = item.trim();
    if (term === '') throw new AppError(400, 'Every neverShare term must be at least 1 character.');
    if (term.length > MAX_NEVER_SHARE_TERM) {
      throw new AppError(400, `Every neverShare term must be at most ${MAX_NEVER_SHARE_TERM} characters.`);
    }
    const key = normalizeForMatch(term);
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms;
}

/**
 * @param {unknown} value
 */
function checkPeerText(value) {
  if (typeof value !== 'string') throw new AppError(400, 'text is required: the peer message, 1 to 4000 characters.');
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > MAX_TEXT) {
    throw new AppError(400, `text must be 1 to ${MAX_TEXT} characters.`);
  }
  return trimmed;
}

/**
 * @param {unknown} value
 */
function checkPeerKind(value) {
  if (value === undefined || value === null) return 'message';
  if (typeof value !== 'string' || !PEER_MESSAGE_KINDS.includes(value)) {
    throw new AppError(400, 'kind must be message or question.');
  }
  return value;
}

/**
 * @param {unknown} value
 */
function checkSharedSpaceName(value) {
  if (typeof value !== 'string') throw new AppError(400, 'name is required: text, 1 to 120 characters.');
  const text = value.trim();
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new AppError(400, 'name must not have control characters.');
  if (text.length < 1 || text.length > MAX_SHARED_SPACE_NAME) {
    throw new AppError(400, `name must be 1 to ${MAX_SHARED_SPACE_NAME} characters.`);
  }
  return text;
}

/**
 * @param {unknown} value
 */
function checkSharedSpaceDescription(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new AppError(400, 'description must be text.');
  if (value.length > MAX_SHARED_SPACE_DESCRIPTION) {
    throw new AppError(400, `description must be at most ${MAX_SHARED_SPACE_DESCRIPTION} characters.`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {boolean} [useDefault]
 */
function checkSharedSpaceRole(value, useDefault = true) {
  if ((value === undefined || value === null) && useDefault) return DEFAULT_SHARED_SPACE_ROLE;
  if (typeof value !== 'string' || !SHARED_SPACE_ROLES.includes(value)) {
    throw new AppError(400, 'role must be can_view, can_use or can_edit_code.');
  }
  return value;
}

/**
 * @param {unknown} value
 */
function checkSharedSpacePostKind(value) {
  if (value === undefined || value === null) return 'note';
  if (typeof value !== 'string' || !SHARED_SPACE_POST_KINDS.includes(value)) {
    throw new AppError(400, 'kind must be my_app, note or file.');
  }
  return value;
}

/**
 * @param {unknown} value
 */
function checkProposalSummary(value) {
  if (typeof value !== 'string') throw new AppError(400, 'summary is required: text, 1 to 4000 characters.');
  const text = value.trim();
  if (text.length < 1 || text.length > MAX_TEXT) {
    throw new AppError(400, `summary must be 1 to ${MAX_TEXT} characters.`);
  }
  return text;
}

/**
 * @param {unknown} value
 */
function actorOrOwner(value) {
  if (value === undefined || value === null) return OWNER_PROFILE_ID;
  return checkProfileId(value);
}

/**
 * @param {unknown} value
 * @param {string} message
 */
function checkId(value, message) {
  if (typeof value !== 'string' || value.trim() === '') throw new AppError(400, message);
  return value.trim();
}

/**
 * @param {unknown} value
 */
function checkLimit(value) {
  if (value === undefined || value === null) return DEFAULT_LIMIT;
  if (!Number.isInteger(value) || value < 1 || value > MAX_LIMIT) {
    throw new AppError(400, `limit must be a whole number from 1 to ${MAX_LIMIT}.`);
  }
  return value;
}

/**
 * @param {string} permission
 * @param {'read' | 'write'} mode
 */
function permissionSatisfies(permission, mode) {
  if (mode === 'read') return permission === 'read' || permission === 'edit';
  if (mode === 'write') return permission === 'edit';
  return false;
}

/**
 * @param {any} row
 */
function rowToProfile(row) {
  let neverShare = [];
  try {
    const parsed = JSON.parse(row.never_share);
    if (Array.isArray(parsed)) neverShare = parsed.filter((term) => typeof term === 'string');
  } catch {
    neverShare = [];
  }
  return {
    profileId: row.profile_id,
    displayName: row.display_name,
    role: row.role,
    neverShare,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {any} row
 */
function rowToItem(row) {
  return {
    id: row.id,
    ownerProfileId: row.owner_profile_id,
    kind: row.kind,
    title: row.title,
    content: row.content,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {any} row
 */
function rowToGrant(row) {
  return {
    id: row.id,
    ownerProfileId: row.owner_profile_id,
    targetProfileId: row.target_profile_id,
    resourceKind: row.resource_kind,
    resourceId: row.resource_id,
    permission: row.permission,
    active: row.revoked_at === null || row.revoked_at === undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    revokedAt: row.revoked_at ?? null,
    revokedBy: row.revoked_by ?? null,
  };
}

/**
 * @param {any} row
 */
function rowToRule(row) {
  return {
    ownerProfileId: row.owner_profile_id,
    peerProfileId: row.peer_profile_id,
    level: row.level,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {any} row
 */
function rowToMessage(row) {
  return {
    id: row.id,
    fromProfileId: row.from_profile_id,
    toProfileId: row.to_profile_id,
    kind: row.kind,
    text: row.text,
    origin: PEER_MESSAGE_ORIGIN,
    countsAsOwnerWord: false,
    autoReplied: false,
    status: row.status,
    replyText: row.reply_text ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    decidedAt: row.decided_at ?? null,
    decidedBy: row.decided_by ?? null,
  };
}

/**
 * @param {any} row
 */
function rowToSharedSpace(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    ownerProfileId: row.owner_profile_id,
    createdAt: row.created_at,
  };
}

/**
 * @param {any} row
 */
function rowToSharedSpaceMember(row) {
  return {
    spaceId: row.space_id,
    profileId: row.profile_id,
    role: row.role,
    addedAt: row.added_at,
  };
}

/**
 * @param {any} row
 */
function rowToSharedSpaceItem(row) {
  return {
    id: row.id,
    spaceId: row.space_id,
    kind: row.kind,
    title: row.title,
    content: row.content,
    authorProfileId: row.author_profile_id,
    countsAsOwnerWord: row.counts_as_owner_word === 1,
    autoExecuted: row.auto_executed === 1,
    requiresTargetApproval: row.requires_target_approval === 1,
    targetProfileId: row.target_profile_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SpacesStore {
  /**
   * @param {import('node:sqlite').DatabaseSync} db
   * @param {import('./store.mjs').Store | null} [appStore]
   */
  constructor(db, appStore = null) {
    this.db = db;
    this.appStore = appStore;
    this.db.exec(SPACES_SCHEMA);
    const at = new Date().toISOString();
    this.db.prepare(
      `INSERT OR IGNORE INTO profiles (profile_id, display_name, role, never_share, created_at, updated_at)
       VALUES (?, ?, 'owner', '[]', ?, ?)`
    ).run(OWNER_PROFILE_ID, 'Owner', at, at);
  }

  /**
   * @param {any} profileId
   */
  getProfile(profileId) {
    if (typeof profileId !== 'string' || profileId === '') return null;
    const row = this.db.prepare('SELECT * FROM profiles WHERE profile_id = ?').get(profileId);
    return row ? rowToProfile(row) : null;
  }

  /**
   * @param {unknown} value
   * @param {string} [field]
   */
  requireProfile(value, field = 'profileId') {
    const id = checkProfileId(value, field);
    const profile = this.getProfile(id);
    if (!profile) throw new AppError(404, 'Profile not found.');
    return profile;
  }

  listProfiles() {
    const rows = this.db.prepare('SELECT * FROM profiles ORDER BY created_at ASC, rowid ASC').all();
    return rows.map(rowToProfile);
  }

  /**
   * @param {{ displayName?: unknown, profileId?: unknown }} [input]
   */
  createProfile(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the profile fields as a JSON object.');
    const displayName = checkDisplayName(input.displayName);
    let profileId;
    if (input.profileId !== undefined && input.profileId !== null) {
      profileId = checkProfileId(input.profileId, 'profileId');
      if (profileId === OWNER_PROFILE_ID) throw new AppError(409, 'The owner profile already exists.');
    } else {
      profileId = `member-${randomUUID()}`;
    }
    if (this.getProfile(profileId)) throw new AppError(409, `The profile "${profileId}" already exists.`);
    const at = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO profiles (profile_id, display_name, role, never_share, created_at, updated_at)
       VALUES (?, ?, 'member', '[]', ?, ?)`
    ).run(profileId, displayName, at, at);
    return this.getProfile(profileId);
  }

  /**
   * @param {any} profileId
   * @param {unknown} terms
   */
  setNeverShare(profileId, terms) {
    const profile = this.requireProfile(profileId);
    const list = checkNeverShare(terms);
    const at = new Date().toISOString();
    this.db.prepare('UPDATE profiles SET never_share = ?, updated_at = ? WHERE profile_id = ?')
      .run(JSON.stringify(list), at, profile.profileId);
    return this.getProfile(profile.profileId);
  }

  /**
   * @param {any} ownerProfileId
   * @param {any} peerProfileId
   */
  getSentinelRule(ownerProfileId, peerProfileId) {
    const owner = checkProfileId(ownerProfileId, 'ownerProfileId');
    const peer = checkProfileId(peerProfileId, 'peerProfileId');
    const row = this.db.prepare(
      'SELECT * FROM sentinel_rules WHERE owner_profile_id = ? AND peer_profile_id = ?'
    ).get(owner, peer);
    if (row) return rowToRule(row);
    return { ownerProfileId: owner, peerProfileId: peer, level: 'nothing', updatedAt: null };
  }

  /**
   * @param {any} ownerProfileId
   * @param {any} peerProfileId
   * @param {unknown} level
   */
  setSentinelRule(ownerProfileId, peerProfileId, level) {
    const owner = this.requireProfile(ownerProfileId, 'ownerProfileId');
    const peer = this.requireProfile(peerProfileId, 'peerProfileId');
    if (owner.profileId === peer.profileId) {
      throw new AppError(400, 'A profile cannot set a sentinel rule for itself.');
    }
    const checked = checkLevel(level);
    const at = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO sentinel_rules (owner_profile_id, peer_profile_id, level, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(owner_profile_id, peer_profile_id)
       DO UPDATE SET level = excluded.level, updated_at = excluded.updated_at`
    ).run(owner.profileId, peer.profileId, checked, at);
    return this.getSentinelRule(owner.profileId, peer.profileId);
  }

  /**
   * @param {any} ownerProfileId
   */
  listSentinelRules(ownerProfileId) {
    const owner = checkProfileId(ownerProfileId, 'profileId');
    const rows = this.db.prepare(
      'SELECT * FROM sentinel_rules WHERE owner_profile_id = ? ORDER BY updated_at ASC, rowid ASC'
    ).all(owner);
    return rows.map(rowToRule);
  }

  /**
   * Set the profile neverShare list and/or one per-pair rule.
   * @param {{ profileId?: unknown, ownerProfileId?: unknown, actorProfileId?: unknown, neverShare?: unknown, peerProfileId?: unknown, level?: unknown }} [input]
   */
  setSentinel(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the sentinel fields as a JSON object.');
    const profile = this.requireProfile(
      actorOrOwner(input.profileId ?? input.actorProfileId ?? input.ownerProfileId)
    );
    const hasNeverShare = input.neverShare !== undefined;
    const hasPeer = input.peerProfileId !== undefined && input.peerProfileId !== null;
    const hasLevel = input.level !== undefined && input.level !== null;
    if (!hasNeverShare && !hasPeer && !hasLevel) {
      throw new AppError(400, 'Give neverShare, or peerProfileId and level, to change the sentinel.');
    }
    let updatedProfile = profile;
    if (hasNeverShare) updatedProfile = this.setNeverShare(profile.profileId, input.neverShare);
    let rule = null;
    if (hasPeer || hasLevel) {
      if (!hasPeer || !hasLevel) throw new AppError(400, 'Give peerProfileId and level together.');
      rule = this.setSentinelRule(profile.profileId, input.peerProfileId, input.level);
    }
    return {
      profile: updatedProfile,
      rule,
      rules: this.listSentinelRules(profile.profileId),
    };
  }

  /**
   * @param {any} id
   */
  getItemRow(id) {
    if (typeof id !== 'string' || id === '') return null;
    return this.db.prepare('SELECT * FROM space_items WHERE id = ?').get(id) ?? null;
  }

  /**
   * @param {any} profileId
   */
  listItems(profileId = OWNER_PROFILE_ID) {
    const profile = this.requireProfile(actorOrOwner(profileId));
    const rows = this.db.prepare(
      'SELECT * FROM space_items WHERE owner_profile_id = ? ORDER BY created_at ASC, rowid ASC'
    ).all(profile.profileId);
    return rows.map(rowToItem);
  }

  /**
   * @param {any} input
   */
  createItem(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the item fields as a JSON object.');
    const profile = this.requireProfile(
      actorOrOwner(input.profileId !== undefined ? input.profileId : input.ownerProfileId)
    );
    if (input.ownerProfileId !== undefined && input.ownerProfileId !== null) {
      const ownerId = checkProfileId(input.ownerProfileId, 'ownerProfileId');
      if (ownerId !== profile.profileId) {
        throw new AppError(403, 'A profile cannot write items in another profile private space.');
      }
    }
    const kind = checkItemKind(input.kind);
    const title = checkTitle(input.title);
    const content = checkContent(input.content);
    const id = randomUUID();
    const at = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO space_items (id, owner_profile_id, kind, title, content, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, profile.profileId, kind, title, content, at, at);
    return rowToItem(this.getItemRow(id));
  }

  /**
   * @param {any} actorProfileId
   * @param {any} itemId
   */
  getItem(actorProfileId, itemId) {
    const actor = this.requireProfile(actorOrOwner(actorProfileId));
    const row = this.getItemRow(typeof itemId === 'string' ? itemId.trim() : itemId);
    if (!row) throw new AppError(404, 'Item not found.');
    if (row.owner_profile_id !== actor.profileId) {
      const kind = this.resourceKindForItem(row);
      if (kind === null || !this.canAccessResource(actor.profileId, row.owner_profile_id, kind, row.id, 'read')) {
        throw new AppError(403, 'This item is private to another profile. It needs an active share grant.');
      }
    }
    return rowToItem(row);
  }

  /**
   * @param {{ profileId?: unknown, ownerProfileId?: unknown, itemId?: unknown, id?: unknown, kind?: unknown, title?: unknown, content?: unknown }} [input]
   */
  updateItem(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the item fields as a JSON object.');
    const actor = this.requireProfile(actorOrOwner(input.profileId ?? input.actorProfileId ?? input.ownerProfileId));
    const explicitOwner = input.ownerProfileId;
    if (explicitOwner !== undefined && explicitOwner !== null) {
      const ownerId = checkProfileId(explicitOwner, 'ownerProfileId');
      if (ownerId !== actor.profileId) {
        throw new AppError(403, 'A profile cannot write items in another profile private space.');
      }
    }
    const itemId = checkId(input.itemId ?? input.id, 'itemId is required to change an item.');
    const row = this.getItemRow(itemId);
    if (!row) throw new AppError(404, 'Item not found.');
    if (row.owner_profile_id !== actor.profileId) {
      const kind = this.resourceKindForItem(row);
      if (kind === null || !this.canAccessResource(actor.profileId, row.owner_profile_id, kind, row.id, 'write')) {
        throw new AppError(403, 'This item is private to another profile. An edit grant is needed to change it.');
      }
    }
    const nextKind = input.kind === undefined ? row.kind : checkItemKind(input.kind);
    const nextTitle = input.title === undefined ? row.title : checkTitle(input.title);
    const nextContent = input.content === undefined ? row.content : checkContent(input.content);
    if (input.kind === undefined && input.title === undefined && input.content === undefined) {
      throw new AppError(400, 'Give at least one of title, content or kind to change.');
    }
    if (nextKind === row.kind && nextTitle === row.title && nextContent === row.content) {
      return rowToItem(row);
    }
    const at = new Date().toISOString();
    this.db.prepare(
      'UPDATE space_items SET kind = ?, title = ?, content = ?, updated_at = ? WHERE id = ?'
    ).run(nextKind, nextTitle, nextContent, at, row.id);
    return rowToItem(this.getItemRow(row.id));
  }

  /**
   * @param {any} row
   * @returns {'my_app' | 'note' | 'file' | null}
   */
  resourceKindForItem(row) {
    return row.kind === 'my_app' || row.kind === 'note' || row.kind === 'file' ? row.kind : null;
  }

  /**
   * @param {any} grantId
   */
  getGrantRow(grantId) {
    if (typeof grantId !== 'string' || grantId === '') return null;
    return this.db.prepare('SELECT * FROM share_grants WHERE id = ?').get(grantId) ?? null;
  }

  /**
   * Check whether one profile owns a resource or has an active grant for it.
   * @param {any} actorProfileId
   * @param {any} resourceOwnerId
   * @param {any} resourceKind
   * @param {any} resourceId
   * @param {'read' | 'write'} [mode]
   */
  canAccessResource(actorProfileId, resourceOwnerId, resourceKind, resourceId, mode = 'read') {
    if (mode !== 'read' && mode !== 'write') throw new AppError(400, "mode must be 'read' or 'write'.");
    if (typeof actorProfileId !== 'string' || actorProfileId === '') return false;
    if (typeof resourceOwnerId !== 'string' || resourceOwnerId === '') return false;
    if (actorProfileId === resourceOwnerId) return true;
    if (typeof resourceKind !== 'string' || typeof resourceId !== 'string' || resourceId === '') return false;
    const row = this.db.prepare(
      `SELECT permission FROM share_grants
       WHERE owner_profile_id = ? AND target_profile_id = ? AND resource_kind = ? AND resource_id = ?
         AND revoked_at IS NULL
       LIMIT 1`
    ).get(resourceOwnerId, actorProfileId, resourceKind, resourceId);
    if (!row) return false;
    return permissionSatisfies(row.permission, mode);
  }

  /**
   * @param {string} actorProfileId
   * @param {string} resourceKind
   * @param {string} resourceId
   */
  validateGrantResource(actorProfileId, resourceKind, resourceId) {
    const item = this.getItemRow(resourceId);
    if (item) {
      if (item.owner_profile_id !== actorProfileId) throw new AppError(404, 'Item not found in your space.');
      if (item.kind !== resourceKind) {
        throw new AppError(400, `This item is a ${item.kind}, not a ${resourceKind}.`);
      }
      return;
    }
    if (resourceKind === 'my_app' && this.appStore && typeof this.appStore.getApp === 'function') {
      const app = this.appStore.getApp(resourceId);
      if (app) return;
    }
    throw new AppError(
      404,
      resourceKind === 'my_app' ? 'App or item not found in your space.' : 'Item not found in your space.'
    );
  }

  /**
   * @param {{ profileId?: unknown, actorProfileId?: unknown, ownerProfileId?: unknown, targetProfileId?: unknown, resourceKind?: unknown, resourceId?: unknown, permission?: unknown }} [input]
   */
  shareGrant(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the grant fields as a JSON object.');
    const owner = this.requireProfile(actorOrOwner(input.ownerProfileId ?? input.profileId ?? input.actorProfileId));
    const target = this.requireProfile(input.targetProfileId, 'targetProfileId');
    if (target.profileId === owner.profileId) {
      throw new AppError(400, 'A profile cannot share a resource with itself.');
    }
    const resourceKind = checkResourceKind(input.resourceKind);
    const resourceId = checkResourceId(input.resourceId);
    const permission = checkPermission(input.permission);
    this.validateGrantResource(owner.profileId, resourceKind, resourceId);
    const at = new Date().toISOString();
    const existing = this.db.prepare(
      `SELECT * FROM share_grants
       WHERE owner_profile_id = ? AND target_profile_id = ? AND resource_kind = ? AND resource_id = ?
         AND revoked_at IS NULL
       LIMIT 1`
    ).get(owner.profileId, target.profileId, resourceKind, resourceId);
    if (existing) {
      this.db.prepare('UPDATE share_grants SET permission = ?, updated_at = ? WHERE id = ?')
        .run(permission, at, existing.id);
      return rowToGrant(this.getGrantRow(existing.id));
    }
    const id = randomUUID();
    this.db.prepare(
      `INSERT INTO share_grants (id, owner_profile_id, target_profile_id, resource_kind, resource_id, permission,
         created_at, updated_at, revoked_at, revoked_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`
    ).run(id, owner.profileId, target.profileId, resourceKind, resourceId, permission, at, at);
    return rowToGrant(this.getGrantRow(id));
  }

  /**
   * Revoke one grant. Only the grantor or a profile with the owner role can revoke it.
   * @param {any} grantId
   * @param {any} actorProfileId
   */
  revokeGrant(grantId, actorProfileId = OWNER_PROFILE_ID) {
    const id = checkId(grantId, 'grantId is required.');
    const actor = this.requireProfile(actorOrOwner(actorProfileId), 'actorProfileId');
    const row = this.getGrantRow(id);
    if (!row) throw new AppError(404, 'Grant not found.');
    if (row.owner_profile_id !== actor.profileId && actor.role !== 'owner') {
      throw new AppError(403, 'Only the grantor or the owner can revoke this grant.');
    }
    if (row.revoked_at !== null && row.revoked_at !== undefined) return rowToGrant(row);
    const at = new Date().toISOString();
    this.db.prepare(
      'UPDATE share_grants SET revoked_at = ?, revoked_by = ?, updated_at = ? WHERE id = ?'
    ).run(at, actor.profileId, at, row.id);
    return rowToGrant(this.getGrantRow(row.id));
  }

  /**
   * @param {{ profileId?: unknown, ownerProfileId?: unknown, targetProfileId?: unknown, includeRevoked?: unknown }} [options]
   */
  listGrants(options = {}) {
    if (!isPlainObject(options)) throw new AppError(400, 'Give the grant filters as an object.');
    const clauses = [];
    const params = [];
    if (options.profileId !== undefined && options.profileId !== null) {
      const profile = this.requireProfile(options.profileId).profileId;
      clauses.push('(owner_profile_id = ? OR target_profile_id = ?)');
      params.push(profile, profile);
    }
    if (options.ownerProfileId !== undefined && options.ownerProfileId !== null) {
      const owner = this.requireProfile(options.ownerProfileId, 'ownerProfileId').profileId;
      clauses.push('owner_profile_id = ?');
      params.push(owner);
    }
    if (options.targetProfileId !== undefined && options.targetProfileId !== null) {
      const target = this.requireProfile(options.targetProfileId, 'targetProfileId').profileId;
      clauses.push('target_profile_id = ?');
      params.push(target);
    }
    if (options.includeRevoked === false) clauses.push('revoked_at IS NULL');
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(
      `SELECT * FROM share_grants ${where} ORDER BY created_at ASC, rowid ASC`
    ).all(...params);
    return rows.map(rowToGrant);
  }

  /**
   * @param {any} profileId
   */
  sharedWithMe(profileId = OWNER_PROFILE_ID) {
    const actor = this.requireProfile(actorOrOwner(profileId));
    const rows = this.db.prepare(
      `SELECT * FROM share_grants
       WHERE target_profile_id = ? AND revoked_at IS NULL
       ORDER BY created_at ASC, rowid ASC`
    ).all(actor.profileId);
    const grants = rows.map((row) => {
      const grant = rowToGrant(row);
      grant.canRead = permissionSatisfies(grant.permission, 'read');
      grant.canWrite = permissionSatisfies(grant.permission, 'write');
      let resource = null;
      const item = this.getItemRow(grant.resourceId);
      if (item && item.owner_profile_id === grant.ownerProfileId) {
        resource = rowToItem(item);
      } else if (grant.resourceKind === 'my_app' && this.appStore && typeof this.appStore.getApp === 'function') {
        const app = this.appStore.getApp(grant.resourceId);
        if (app) resource = { id: app.id, kind: 'my_app', title: app.name, name: app.name };
      }
      grant.resource = resource;
      return grant;
    });
    return { profileId: actor.profileId, count: grants.length, grants };
  }

  /**
   * Items readable by this profile through active grants.
   * @param {any} profileId
   */
  listSharedItems(profileId = OWNER_PROFILE_ID) {
    const actor = this.requireProfile(actorOrOwner(profileId));
    const rows = this.db.prepare(
      `SELECT g.owner_profile_id AS grant_owner, g.resource_kind AS grant_kind, g.resource_id AS grant_resource,
              g.permission AS grant_permission
       FROM share_grants g
       WHERE g.target_profile_id = ? AND g.revoked_at IS NULL
       ORDER BY g.created_at ASC, g.rowid ASC`
    ).all(actor.profileId);
    const seen = new Set();
    const items = [];
    for (const row of rows) {
      if (!permissionSatisfies(row.grant_permission, 'read')) continue;
      const item = this.getItemRow(row.grant_resource);
      if (!item || item.owner_profile_id !== row.grant_owner) continue;
      if (item.kind !== row.grant_kind) continue;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(rowToItem(item));
    }
    return items;
  }

  /**
   * @param {any} id
   */
  getMessageRow(id) {
    if (typeof id !== 'string' || id === '') return null;
    return this.db.prepare('SELECT * FROM peer_messages WHERE id = ?').get(id) ?? null;
  }

  /**
   * @param {any} id
   */
  getPeerMessage(id) {
    const row = this.getMessageRow(typeof id === 'string' ? id.trim() : id);
    if (!row) throw new AppError(404, 'Peer message not found.');
    return rowToMessage(row);
  }

  /**
   * Send a peer agent message. Never auto-replies; always waits as pending_review.
   * The neverShare lists of both profiles are checked first, then the receiver sentinel level.
   * @param {{ fromProfileId?: unknown, profileId?: unknown, actorProfileId?: unknown, toProfileId?: unknown, text?: unknown, message?: unknown, kind?: unknown }} [input]
   */
  sendPeerMessage(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the peer message fields as a JSON object.');
    const from = this.requireProfile(
      actorOrOwner(input.fromProfileId ?? input.profileId ?? input.actorProfileId),
      'fromProfileId'
    );
    const to = this.requireProfile(input.toProfileId, 'toProfileId');
    if (from.profileId === to.profileId) {
      throw new AppError(400, 'A profile cannot send a peer message to itself.');
    }
    const text = checkPeerText(input.text !== undefined ? input.text : input.message);
    const kind = checkPeerKind(input.kind);

    const outgoing = evaluateSentinelCheck({ text, level: 'everything', neverShare: from.neverShare });
    if (!outgoing.allowed) {
      throw new AppError(
        403,
        `The message is blocked by neverShare of ${from.profileId}: "${outgoing.matchedTerm}".`,
        outgoing.reason
      );
    }
    const incoming = evaluateSentinelCheck({ text, level: 'everything', neverShare: to.neverShare });
    if (!incoming.allowed) {
      throw new AppError(
        403,
        `The message is blocked by neverShare of ${to.profileId}: "${incoming.matchedTerm}".`,
        incoming.reason
      );
    }
    const rule = this.getSentinelRule(to.profileId, from.profileId);
    const levelCheck = evaluateSentinelCheck({ text, level: rule.level, neverShare: [] });
    if (!levelCheck.allowed) {
      throw new AppError(
        403,
        `Sharing is off: ${to.profileId} has not enabled peer messages from ${from.profileId}.`,
        levelCheck.reason
      );
    }

    const id = randomUUID();
    const at = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO peer_messages (id, from_profile_id, to_profile_id, kind, text, origin, counts_as_owner_word,
         auto_replied, status, reply_text, created_at, updated_at, decided_at, decided_by)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, 'pending_review', NULL, ?, ?, NULL, NULL)`
    ).run(id, from.profileId, to.profileId, kind, text, PEER_MESSAGE_ORIGIN, at, at);
    return rowToMessage(this.getMessageRow(id));
  }

  /**
   * @param {{ profileId?: unknown, actorProfileId?: unknown, status?: unknown, box?: unknown, limit?: unknown }} [options]
   */
  listPeerMessages(options = {}) {
    if (!isPlainObject(options)) throw new AppError(400, 'Give the inbox filters as an object.');
    const limit = checkLimit(options.limit);
    let status = null;
    if (options.status !== undefined && options.status !== null && options.status !== '' && options.status !== 'all') {
      if (typeof options.status !== 'string' || !PEER_MESSAGE_STATUSES.includes(options.status)) {
        throw new AppError(400, 'status must be pending_review, approved or denied.');
      }
      status = options.status;
    }
    let box = options.box === undefined || options.box === null ? null : options.box;
    if (box !== null && box !== 'inbox' && box !== 'sent' && box !== 'all') {
      throw new AppError(400, 'box must be inbox, sent or all.');
    }
    let profile = null;
    if (options.profileId !== undefined && options.profileId !== null) {
      profile = this.requireProfile(actorOrOwner(options.profileId)).profileId;
    }
    const clauses = [];
    const params = [];
    if (profile !== null) {
      const scope = box ?? 'inbox';
      if (scope === 'inbox') {
        clauses.push('to_profile_id = ?');
        params.push(profile);
      } else if (scope === 'sent') {
        clauses.push('from_profile_id = ?');
        params.push(profile);
      } else {
        clauses.push('(to_profile_id = ? OR from_profile_id = ?)');
        params.push(profile, profile);
      }
    }
    if (status !== null) {
      clauses.push('status = ?');
      params.push(status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db.prepare(
      `SELECT * FROM peer_messages ${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`
    ).all(...params, limit);
    return rows.map(rowToMessage);
  }

  /**
   * The receiving profile explicitly approves a peer message. If it gives a reply, the reply text
   * is checked against its neverShare list first; a match keeps the message pending_review.
   * @param {{ messageId?: unknown, id?: unknown, actorProfileId?: unknown, profileId?: unknown, replyText?: unknown, reply?: unknown }} [input]
   */
  approvePeerMessage(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the approval fields as a JSON object.');
    const id = checkId(input.messageId ?? input.id, 'messageId is required.');
    const actor = this.requireProfile(actorOrOwner(input.actorProfileId ?? input.profileId), 'actorProfileId');
    const row = this.getMessageRow(id);
    if (!row) throw new AppError(404, 'Peer message not found.');
    if (row.to_profile_id !== actor.profileId) {
      throw new AppError(403, 'Only the receiving profile can approve or deny this peer message.');
    }
    if (row.status !== 'pending_review') {
      throw new AppError(409, `This peer message is already ${row.status}.`);
    }
    let replyText = null;
    const rawReply = input.replyText !== undefined ? input.replyText : input.reply;
    if (rawReply !== undefined && rawReply !== null) {
      if (typeof rawReply !== 'string') throw new AppError(400, 'replyText must be text.');
      if (rawReply.length > MAX_TEXT) throw new AppError(400, `replyText must be at most ${MAX_TEXT} characters.`);
      const ownCheck = evaluateSentinelCheck({ text: rawReply, level: 'everything', neverShare: actor.neverShare });
      if (!ownCheck.allowed) {
        throw new AppError(
          403,
          `The reply is blocked by neverShare of ${actor.profileId}: "${ownCheck.matchedTerm}".`,
          ownCheck.reason
        );
      }
      const sender = this.getProfile(row.from_profile_id);
      if (sender) {
        const incomingCheck = evaluateSentinelCheck({ text: rawReply, level: 'everything', neverShare: sender.neverShare });
        if (!incomingCheck.allowed) {
          throw new AppError(
            403,
            `The reply is blocked by neverShare of ${sender.profileId}: "${incomingCheck.matchedTerm}".`,
            incomingCheck.reason
          );
        }
      }
      replyText = rawReply;
    }
    const at = new Date().toISOString();
    this.db.prepare(
      `UPDATE peer_messages
       SET status = 'approved', reply_text = ?, decided_at = ?, decided_by = ?, updated_at = ?, auto_replied = 0
       WHERE id = ?`
    ).run(replyText, at, actor.profileId, at, row.id);
    return rowToMessage(this.getMessageRow(row.id));
  }

  /**
   * @param {{ messageId?: unknown, id?: unknown, actorProfileId?: unknown, profileId?: unknown }} [input]
   */
  denyPeerMessage(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the deny fields as a JSON object.');
    const id = checkId(input.messageId ?? input.id, 'messageId is required.');
    const actor = this.requireProfile(actorOrOwner(input.actorProfileId ?? input.profileId), 'actorProfileId');
    const row = this.getMessageRow(id);
    if (!row) throw new AppError(404, 'Peer message not found.');
    if (row.to_profile_id !== actor.profileId) {
      throw new AppError(403, 'Only the receiving profile can approve or deny this peer message.');
    }
    if (row.status !== 'pending_review') {
      throw new AppError(409, `This peer message is already ${row.status}.`);
    }
    const at = new Date().toISOString();
    this.db.prepare(
      `UPDATE peer_messages
       SET status = 'denied', reply_text = NULL, decided_at = ?, decided_by = ?, updated_at = ?, auto_replied = 0
       WHERE id = ?`
    ).run(at, actor.profileId, at, row.id);
    return rowToMessage(this.getMessageRow(row.id));
  }

  /**
   * @param {any} id
   */
  getSharedSpaceRow(id) {
    if (typeof id !== 'string' || id === '') return null;
    return this.db.prepare('SELECT * FROM shared_spaces WHERE id = ?').get(id) ?? null;
  }

  /**
   * @param {string} spaceId
   * @param {string} profileId
   */
  getSharedSpaceMemberRow(spaceId, profileId) {
    if (typeof spaceId !== 'string' || spaceId === '') return null;
    if (typeof profileId !== 'string' || profileId === '') return null;
    return this.db.prepare(
      'SELECT * FROM shared_space_members WHERE space_id = ? AND profile_id = ?'
    ).get(spaceId, profileId) ?? null;
  }

  /**
   * @param {any} spaceRow
   * @param {string} profileId
   * @returns {string | null}
   */
  sharedSpaceMemberRole(spaceRow, profileId) {
    const row = this.getSharedSpaceMemberRow(spaceRow.id, profileId);
    return row ? row.role : null;
  }

  /**
   * Resolve the actor profile and check one Shared Space action.
   * @param {any} spaceId
   * @param {any} actorProfileId
   * @param {'view' | 'use' | 'edit_code' | 'manage'} action
   */
  requireSharedSpaceAccess(spaceId, actorProfileId, action) {
    const actor = this.requireProfile(actorOrOwner(actorProfileId), 'actorProfileId');
    const id = checkId(spaceId, 'spaceId is required.');
    const row = this.getSharedSpaceRow(id);
    if (!row) throw new AppError(404, 'Shared space not found.');
    const role = this.sharedSpaceMemberRole(row, actor.profileId);
    if (!canActInSharedSpace(actor.profileId, row.owner_profile_id, role, action)) {
      throw new AppError(403, `This profile cannot ${action} in this shared space.`);
    }
    return { actor, row, role };
  }

  /**
   * @param {any} id
   */
  getSharedSpaceItemRow(id) {
    if (typeof id !== 'string' || id === '') return null;
    return this.db.prepare('SELECT * FROM shared_space_items WHERE id = ?').get(id) ?? null;
  }

  /**
   * @param {any} actorProfileId
   */
  listSharedSpaces(actorProfileId = OWNER_PROFILE_ID) {
    const actor = this.requireProfile(actorOrOwner(actorProfileId), 'actorProfileId');
    const rows = this.db.prepare(
      `SELECT s.* FROM shared_spaces s
       LEFT JOIN shared_space_members m ON m.space_id = s.id AND m.profile_id = ?
       WHERE s.owner_profile_id = ? OR m.profile_id = ?
       ORDER BY s.created_at ASC, s.rowid ASC`
    ).all(actor.profileId, actor.profileId, actor.profileId);
    const memberCount = this.db.prepare('SELECT COUNT(*) AS total FROM shared_space_members WHERE space_id = ?');
    const itemCount = this.db.prepare('SELECT COUNT(*) AS total FROM shared_space_items WHERE space_id = ?');
    return rows.map((row) => {
      const role = row.owner_profile_id === actor.profileId
        ? 'owner'
        : this.sharedSpaceMemberRole(row, actor.profileId);
      return {
        ...rowToSharedSpace(row),
        role,
        memberCount: memberCount.get(row.id).total,
        itemCount: itemCount.get(row.id).total,
      };
    });
  }

  /**
   * @param {{ name?: unknown, description?: unknown, ownerProfileId?: unknown, profileId?: unknown, actorProfileId?: unknown }} [input]
   */
  createSharedSpace(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the shared space fields as a JSON object.');
    const owner = this.requireProfile(
      actorOrOwner(input.ownerProfileId ?? input.profileId ?? input.actorProfileId),
      'ownerProfileId'
    );
    const name = checkSharedSpaceName(input.name);
    const description = checkSharedSpaceDescription(input.description);
    const id = randomUUID();
    const at = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO shared_spaces (id, name, description, owner_profile_id, created_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(id, name, description, owner.profileId, at);
    return rowToSharedSpace(this.getSharedSpaceRow(id));
  }

  /**
   * @param {any} spaceId
   * @param {any} actorProfileId
   */
  deleteSharedSpace(spaceId, actorProfileId) {
    const { actor, row } = this.requireSharedSpaceAccess(spaceId, actorProfileId, 'manage');
    this.db.prepare('DELETE FROM shared_space_items WHERE space_id = ?').run(row.id);
    this.db.prepare('DELETE FROM shared_space_members WHERE space_id = ?').run(row.id);
    this.db.prepare('DELETE FROM shared_spaces WHERE id = ?').run(row.id);
    return { ...rowToSharedSpace(row), deleted: true, deletedBy: actor.profileId };
  }

  /**
   * @param {{ spaceId?: unknown, actorProfileId?: unknown, profileId?: unknown, targetProfileId?: unknown, memberProfileId?: unknown, role?: unknown }} [input]
   */
  inviteSharedSpaceMember(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the member fields as a JSON object.');
    const { row } = this.requireSharedSpaceAccess(
      input.spaceId,
      input.actorProfileId ?? input.profileId,
      'manage'
    );
    const target = this.requireProfile(input.targetProfileId ?? input.memberProfileId, 'targetProfileId');
    if (target.profileId === row.owner_profile_id) {
      throw new AppError(400, 'The space owner already controls this shared space.');
    }
    const role = checkSharedSpaceRole(input.role);
    if (this.getSharedSpaceMemberRow(row.id, target.profileId)) {
      throw new AppError(409, `The profile "${target.profileId}" is already a member of this shared space.`);
    }
    const at = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO shared_space_members (space_id, profile_id, role, added_at) VALUES (?, ?, ?, ?)'
    ).run(row.id, target.profileId, role, at);
    return rowToSharedSpaceMember(this.getSharedSpaceMemberRow(row.id, target.profileId));
  }

  /**
   * @param {{ spaceId?: unknown, actorProfileId?: unknown, profileId?: unknown, targetProfileId?: unknown, memberProfileId?: unknown, role?: unknown }} [input]
   */
  updateSharedSpaceMember(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the member fields as a JSON object.');
    const { row } = this.requireSharedSpaceAccess(
      input.spaceId,
      input.actorProfileId ?? input.profileId,
      'manage'
    );
    const target = this.requireProfile(input.targetProfileId ?? input.memberProfileId, 'targetProfileId');
    if (target.profileId === row.owner_profile_id) {
      throw new AppError(400, 'The space owner role cannot be changed.');
    }
    if (!this.getSharedSpaceMemberRow(row.id, target.profileId)) {
      throw new AppError(404, 'Shared space member not found.');
    }
    const role = checkSharedSpaceRole(input.role, false);
    this.db.prepare(
      'UPDATE shared_space_members SET role = ? WHERE space_id = ? AND profile_id = ?'
    ).run(role, row.id, target.profileId);
    return rowToSharedSpaceMember(this.getSharedSpaceMemberRow(row.id, target.profileId));
  }

  /**
   * @param {{ spaceId?: unknown, actorProfileId?: unknown, profileId?: unknown, targetProfileId?: unknown, memberProfileId?: unknown }} [input]
   */
  removeSharedSpaceMember(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the member fields as a JSON object.');
    const { row } = this.requireSharedSpaceAccess(
      input.spaceId,
      input.actorProfileId ?? input.profileId,
      'manage'
    );
    const targetId = checkProfileId(input.targetProfileId ?? input.memberProfileId, 'profileId');
    if (!this.getSharedSpaceMemberRow(row.id, targetId)) {
      throw new AppError(404, 'Shared space member not found.');
    }
    this.db.prepare(
      'DELETE FROM shared_space_members WHERE space_id = ? AND profile_id = ?'
    ).run(row.id, targetId);
    return { spaceId: row.id, profileId: targetId, removed: true };
  }

  /**
   * @param {any} spaceId
   * @param {any} actorProfileId
   */
  listSharedSpaceItems(spaceId, actorProfileId = OWNER_PROFILE_ID) {
    const { row } = this.requireSharedSpaceAccess(spaceId, actorProfileId, 'view');
    const rows = this.db.prepare(
      'SELECT * FROM shared_space_items WHERE space_id = ? ORDER BY created_at ASC, rowid ASC'
    ).all(row.id);
    return rows.map(rowToSharedSpaceItem);
  }

  /**
   * @param {{ spaceId?: unknown, actorProfileId?: unknown, profileId?: unknown, kind?: unknown, title?: unknown, content?: unknown }} [input]
   */
  postSharedSpaceItem(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the shared space item fields as a JSON object.');
    const { actor, row, role } = this.requireSharedSpaceAccess(
      input.spaceId,
      input.actorProfileId ?? input.profileId,
      'use'
    );
    const kind = checkSharedSpacePostKind(input.kind);
    if (kind === 'my_app' && !canActInSharedSpace(actor.profileId, row.owner_profile_id, role, 'edit_code')) {
      throw new AppError(403, 'Only the owner or a can_edit_code member can add app code to this shared space.');
    }
    const title = checkTitle(input.title);
    const content = checkContent(input.content);
    const id = randomUUID();
    const at = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO shared_space_items (id, space_id, kind, title, content, author_profile_id,
         counts_as_owner_word, auto_executed, requires_target_approval, target_profile_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, NULL, ?, ?)`
    ).run(id, row.id, kind, title, content, actor.profileId, at, at);
    return rowToSharedSpaceItem(this.getSharedSpaceItemRow(id));
  }

  /**
   * @param {{ spaceId?: unknown, itemId?: unknown, id?: unknown, actorProfileId?: unknown, profileId?: unknown, title?: unknown, content?: unknown }} [input]
   */
  updateSharedSpaceItem(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the shared space item fields as a JSON object.');
    const actor = this.requireProfile(
      actorOrOwner(input.actorProfileId ?? input.profileId),
      'actorProfileId'
    );
    const spaceId = checkId(input.spaceId, 'spaceId is required.');
    const spaceRow = this.getSharedSpaceRow(spaceId);
    if (!spaceRow) throw new AppError(404, 'Shared space not found.');
    const itemId = checkId(input.itemId ?? input.id, 'itemId is required.');
    const itemRow = this.getSharedSpaceItemRow(itemId);
    if (!itemRow || itemRow.space_id !== spaceRow.id) throw new AppError(404, 'Shared space item not found.');
    const role = this.sharedSpaceMemberRole(spaceRow, actor.profileId);
    const action = itemRow.kind === 'my_app' ? 'edit_code' : 'use';
    if (!canActInSharedSpace(actor.profileId, spaceRow.owner_profile_id, role, action)) {
      throw new AppError(403, `This profile cannot ${action} in this shared space.`);
    }
    if (input.title === undefined && input.content === undefined) {
      throw new AppError(400, 'Give at least one of title or content to change.');
    }
    const nextTitle = input.title === undefined ? itemRow.title : checkTitle(input.title);
    const nextContent = input.content === undefined ? itemRow.content : checkContent(input.content);
    if (nextTitle === itemRow.title && nextContent === itemRow.content) {
      return rowToSharedSpaceItem(itemRow);
    }
    const at = new Date().toISOString();
    this.db.prepare(
      'UPDATE shared_space_items SET title = ?, content = ?, updated_at = ? WHERE id = ?'
    ).run(nextTitle, nextContent, at, itemRow.id);
    return rowToSharedSpaceItem(this.getSharedSpaceItemRow(itemRow.id));
  }

  /**
   * A member proposal never executes and never secures credentials:
   * it is stored with countsAsOwnerWord false, autoExecuted false and requiresTargetApproval true.
   * @param {{ spaceId?: unknown, actorProfileId?: unknown, profileId?: unknown, targetProfileId?: unknown, summary?: unknown, title?: unknown }} [input]
   */
  proposeSharedSpaceAction(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the proposal fields as a JSON object.');
    const { actor, row } = this.requireSharedSpaceAccess(
      input.spaceId,
      input.actorProfileId ?? input.profileId,
      'use'
    );
    const target = this.requireProfile(input.targetProfileId, 'targetProfileId');
    if (target.profileId === actor.profileId) {
      throw new AppError(400, 'A profile cannot propose an action for itself.');
    }
    const summary = checkProposalSummary(input.summary);
    const title = input.title === undefined ? summary.slice(0, MAX_TITLE) : checkTitle(input.title);
    const id = randomUUID();
    const at = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO shared_space_items (id, space_id, kind, title, content, author_profile_id,
         counts_as_owner_word, auto_executed, requires_target_approval, target_profile_id, created_at, updated_at)
       VALUES (?, ?, 'proposal', ?, ?, ?, 0, 0, 1, ?, ?, ?)`
    ).run(id, row.id, title, summary, actor.profileId, target.profileId, at, at);
    return rowToSharedSpaceItem(this.getSharedSpaceItemRow(id));
  }
}

/**
 * Service around SpacesStore, shared by the HTTP routes and the MCP tools.
 * Accepts a Store (with .db) or a raw DatabaseSync.
 * @param {import('./store.mjs').Store | import('node:sqlite').DatabaseSync} storeOrDb
 */
export function createSpacesService(storeOrDb) {
  const appStore = storeOrDb && typeof storeOrDb === 'object' && storeOrDb.db ? storeOrDb : null;
  const db = appStore ? appStore.db : storeOrDb;
  const spaces = new SpacesStore(db, appStore);
  return {
    store: spaces,
    listProfiles: () => spaces.listProfiles(),
    getProfile: (profileId) => spaces.getProfile(profileId),
    createProfile: (input) => spaces.createProfile(input),
    listItems: (profileId) => spaces.listItems(profileId),
    getItem: (actorProfileId, itemId) => spaces.getItem(actorProfileId, itemId),
    createItem: (input) => spaces.createItem(input),
    updateItem: (input) => spaces.updateItem(input),
    listSharedItems: (profileId) => spaces.listSharedItems(profileId),
    listGrants: (options) => spaces.listGrants(options),
    shareGrant: (input) => spaces.shareGrant(input),
    revokeGrant: (grantId, actorProfileId) => spaces.revokeGrant(grantId, actorProfileId),
    sharedWithMe: (profileId) => spaces.sharedWithMe(profileId),
    canAccessResource: (actorProfileId, resourceOwnerId, resourceKind, resourceId, mode) =>
      spaces.canAccessResource(actorProfileId, resourceOwnerId, resourceKind, resourceId, mode),
    setSentinel: (input) => spaces.setSentinel(input),
    setNeverShare: (profileId, terms) => spaces.setNeverShare(profileId, terms),
    setSentinelRule: (ownerProfileId, peerProfileId, level) =>
      spaces.setSentinelRule(ownerProfileId, peerProfileId, level),
    getSentinelRule: (ownerProfileId, peerProfileId) => spaces.getSentinelRule(ownerProfileId, peerProfileId),
    listSentinelRules: (ownerProfileId) => spaces.listSentinelRules(ownerProfileId),
    sendPeerMessage: (input) => spaces.sendPeerMessage(input),
    listPeerMessages: (options) => spaces.listPeerMessages(options),
    getPeerMessage: (id) => spaces.getPeerMessage(id),
    approvePeerMessage: (input) => spaces.approvePeerMessage(input),
    denyPeerMessage: (input) => spaces.denyPeerMessage(input),
    createSharedSpace: (input) => spaces.createSharedSpace(input),
    listSharedSpaces: (actorProfileId) => spaces.listSharedSpaces(actorProfileId),
    deleteSharedSpace: (spaceId, actorProfileId) => spaces.deleteSharedSpace(spaceId, actorProfileId),
    inviteSharedSpaceMember: (input) => spaces.inviteSharedSpaceMember(input),
    updateSharedSpaceMember: (input) => spaces.updateSharedSpaceMember(input),
    removeSharedSpaceMember: (input) => spaces.removeSharedSpaceMember(input),
    listSharedSpaceItems: (spaceId, actorProfileId) => spaces.listSharedSpaceItems(spaceId, actorProfileId),
    postSharedSpaceItem: (input) => spaces.postSharedSpaceItem(input),
    updateSharedSpaceItem: (input) => spaces.updateSharedSpaceItem(input),
    proposeSharedSpaceAction: (input) => spaces.proposeSharedSpaceAction(input),
  };
}
