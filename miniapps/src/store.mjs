// SQLite store for apps, items, reminders, pictures and layout. One file, WAL, foreign keys on.

import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { AppError, checkReminderPatch, isRealDate } from './checks.mjs';
import { LANGCHAIN_SCHEMA } from './lc-schema.mjs';

const SCHEMA_VERSION = 5;
const MAX_APPS = 100;
const MAX_ITEMS_PER_APP = 5000;
const MAX_OPEN_REMINDERS = 100;
const MAX_OPEN_TODOS = 200;
const DONE_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const DONE_DATES_KEEP_DAYS = 60;
const DEFAULT_DAILY_AT = '09:00';
const MAX_FIELDS_BYTES = 16 * 1024;
const MAX_PICTURES_PER_APP = 300;
const MAX_PICTURE_TOTAL_BYTES = 500 * 1024 * 1024;
const PICTURE_UNUSED_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LAYOUT = { tabs: ['feed', 'todo', 'goals', 'library', 'ideas'], hidden: [] };
const DEFAULT_LAYOUT_JSON = JSON.stringify(DEFAULT_LAYOUT);
const OLD_DEFAULT_TABS = ['feed', 'ideas', 'goals', 'library'];

const PICTURES_TABLE = `
CREATE TABLE pictures (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  bytes BLOB NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX pictures_app ON pictures(app_id);
`;

const REMINDERS_TABLE = `
CREATE TABLE reminders (
  id TEXT PRIMARY KEY,
  app_id TEXT REFERENCES apps(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  date TEXT,
  time TEXT,
  repeat TEXT NOT NULL DEFAULT 'none',
  days TEXT,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'timed',
  due TEXT,
  again_every INTEGER,
  again_until TEXT,
  note TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT 'open',
  done_at TEXT,
  snoozed_to TEXT,
  done_dates TEXT NOT NULL DEFAULT '[]',
  changed_at TEXT NOT NULL
);
`;

const REMINDER_CHANGES_TABLE = `
CREATE TABLE reminder_changes (
  client_id TEXT PRIMARY KEY,
  reminder_id TEXT,
  at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

const MEDIA_TABLES = `
CREATE TABLE media_jobs (
  id TEXT PRIMARY KEY,
  client_id TEXT UNIQUE,
  request_hash TEXT,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt TEXT NOT NULL,
  choices TEXT NOT NULL,
  inputs TEXT NOT NULL DEFAULT '[]',
  first_frame TEXT,
  estimate_usd REAL,
  estimate_known INTEGER NOT NULL DEFAULT 0,
  price_text TEXT NOT NULL DEFAULT '',
  real_cost_usd REAL,
  may_have_cost INTEGER NOT NULL DEFAULT 0,
  failure TEXT,
  note TEXT,
  progress REAL,
  wait_reason TEXT,
  parts TEXT,
  idempotency_key TEXT,
  sent_at TEXT,
  remote_id TEXT,
  polling_url TEXT,
  next_poll_at TEXT,
  poll_started_at TEXT,
  poll_paused TEXT,
  poll_delay_ms INTEGER,
  poll_429_count INTEGER NOT NULL DEFAULT 0,
  download_url TEXT,
  download_attempts INTEGER NOT NULL DEFAULT 0,
  download_retry_started_at TEXT,
  download_next_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  confirmed_at TEXT,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX media_jobs_created ON media_jobs(created_at);
CREATE INDEX media_jobs_status ON media_jobs(status);
CREATE TABLE media_files (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES media_jobs(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  name TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX media_files_job ON media_files(job_id);
CREATE TABLE media_uploads (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL,
  attached_in_chat INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE media_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  default_picture_model TEXT NOT NULL,
  default_video_model TEXT NOT NULL,
  daily_limit_usd REAL NOT NULL,
  monthly_limit_usd REAL NOT NULL
);
CREATE TABLE media_key_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  checked_at TEXT,
  limit_usd REAL,
  remaining_usd REAL,
  usage_monthly_usd REAL
);
INSERT INTO media_settings (id, default_picture_model, default_video_model, daily_limit_usd, monthly_limit_usd)
VALUES (1, 'meta/muse-image-2', 'meta/muse-video-2', 1, 10);
INSERT INTO media_key_meta (id, checked_at, limit_usd, remaining_usd, usage_monthly_usd) VALUES (1, NULL, NULL, NULL, NULL);
`;

const SCHEMA = `
CREATE TABLE apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  icon TEXT NOT NULL,
  description TEXT NOT NULL,
  html TEXT NOT NULL,
  previous_html TEXT,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  appears TEXT,
  actions TEXT NOT NULL DEFAULT '[]',
  refreshed_at TEXT,
  last_change TEXT NOT NULL DEFAULT 'created'
);
CREATE TABLE items (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  collection TEXT NOT NULL,
  fields TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX items_app_created ON items(app_id, created_at);
${REMINDERS_TABLE}
${PICTURES_TABLE}
${REMINDER_CHANGES_TABLE}
${MEDIA_TABLES}
CREATE TABLE state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL,
  layout_revision INTEGER NOT NULL,
  layout TEXT NOT NULL,
  todos_daily_at TEXT
);
CREATE TABLE shared_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL
);
INSERT INTO shared_settings (id, data) VALUES (1, '{}');
`;

function now() {
  return new Date().toISOString();
}

/**
 * @param {string} value
 */
function normAt(value) {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return now();
  return new Date(Math.min(ms, Date.now())).toISOString();
}

/**
 * True when a change time is earlier than the stored time. A stored time ahead of the server counts as the
 * server's time, so it never beats a change that arrives now.
 * @param {string} changeAt
 * @param {string} storedAt
 */
function isOlderChange(changeAt, storedAt) {
  const storedMs = Date.parse(storedAt);
  if (!Number.isFinite(storedMs)) return false;
  if (storedMs > Date.now()) return false;
  return Date.parse(changeAt) < storedMs;
}

/**
 * The day of a change time: the date part of the text when it is a real date, else the UTC date.
 * @param {string} value
 */
function dateOfAt(value) {
  const head = typeof value === 'string' ? value.slice(0, 10) : '';
  if (isRealDate(head)) return head;
  const ms = Date.parse(value);
  if (Number.isFinite(ms)) return new Date(ms).toISOString().slice(0, 10);
  return new Date().toISOString().slice(0, 10);
}

/**
 * Keep different dates from the last 60 days, sorted.
 * @param {string[]} dates
 */
function pruneDoneDates(dates) {
  const today = new Date();
  const cutoff = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - DONE_DATES_KEEP_DAYS))
    .toISOString().slice(0, 10);
  return [...new Set(dates)].filter((day) => typeof day === 'string' && day >= cutoff).sort();
}

/**
 * @param {unknown} text
 */
function parseAppears(text) {
  return text === null || text === undefined ? null : JSON.parse(text);
}

/**
 * @param {any} row
 */
function appDetail(row) {
  return { ...appSummary(row), actions: JSON.parse(row.actions) };
}

/**
 * @param {any} row
 */
function appSummary(row) {
  return {
    id: row.id,
    name: row.name,
    icon: row.icon,
    description: row.description,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    itemCount: row.item_count,
    appears: parseAppears(row.appears),
    refreshedAt: row.refreshed_at ?? null,
    lastChange: row.last_change === 'updated' ? 'updated' : 'created',
  };
}

/**
 * @param {any} row
 */
function rowToItem(row) {
  const fields = JSON.parse(row.fields);
  return {
    id: row.id,
    collection: row.collection,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...fields,
  };
}

/**
 * The answer of version 1.4.0 for one reminder: only the old fields.
 * @param {any} row
 */
function rowToReminderLegacy(row) {
  /** @type {Record<string, unknown>} */
  const reminder = {
    id: row.id,
    appId: row.app_id ?? null,
    text: row.text,
    date: row.date,
    time: row.time,
    repeat: row.repeat,
    createdAt: row.created_at,
  };
  if (row.repeat === 'weekly') reminder.days = JSON.parse(row.days);
  if (row.app_name !== undefined && row.app_name !== null) {
    reminder.appName = row.app_name;
    reminder.appIcon = row.app_icon;
  }
  return reminder;
}

/**
 * One reminder or to-do with the new fields.
 * @param {any} row
 */
function rowToReminderFull(row) {
  /** @type {Record<string, unknown>} */
  const reminder = {
    id: row.id,
    appId: row.app_id ?? null,
    text: row.text,
    kind: row.kind,
    state: row.state,
    createdAt: row.created_at,
  };
  if (row.kind === 'todo') {
    reminder.due = row.due ?? null;
  } else {
    reminder.date = row.date;
    reminder.time = row.time;
    reminder.repeat = row.repeat;
    if (row.repeat === 'weekly') reminder.days = JSON.parse(row.days);
  }
  reminder.againEvery = row.again_every ?? null;
  reminder.againUntil = row.again_until ?? null;
  reminder.note = row.note ?? '';
  reminder.doneAt = row.done_at ?? null;
  reminder.snoozedTo = row.snoozed_to ? JSON.parse(row.snoozed_to) : null;
  if (row.kind === 'timed' && row.repeat !== 'none') reminder.doneDates = JSON.parse(row.done_dates ?? '[]');
  if (row.app_name !== undefined && row.app_name !== null) {
    reminder.appName = row.app_name;
    reminder.appIcon = row.app_icon;
  }
  return reminder;
}

/**
 * Merge a patch into stored fields. A null value removes the field.
 * @param {string} currentJson
 * @param {Record<string, unknown>} patch
 */
function mergeFields(currentJson, patch) {
  const merged = { ...JSON.parse(currentJson) };
  for (const key of Object.keys(patch)) {
    if (patch[key] === null) delete merged[key];
    else merged[key] = patch[key];
  }
  const text = JSON.stringify(merged);
  if (Buffer.byteLength(text, 'utf8') > MAX_FIELDS_BYTES) {
    throw new AppError(400, 'fields must be at most 16 KB.');
  }
  return { text, changed: text !== currentJson };
}

const APP_QUERY = 'SELECT a.*, (SELECT COUNT(*) FROM items i WHERE i.app_id = a.id) AS item_count FROM apps a';

export class Store {
  /**
   * @param {string} file
   */
  constructor(file) {
    this.db = new DatabaseSync(file);
    /** @type {Set<(revision: number) => void>} */
    this.listeners = new Set();
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.migrate();
    this.db.exec(LANGCHAIN_SCHEMA);
  }

  migrate() {
    const row = this.db.prepare('PRAGMA user_version').get();
    const version = row.user_version;
    if (version === 0) {
      this.txn(() => {
        this.db.exec(SCHEMA);
        this.db.prepare('INSERT INTO state (id, revision, layout_revision, layout, todos_daily_at) VALUES (1, 1, 1, ?, ?)')
          .run(DEFAULT_LAYOUT_JSON, DEFAULT_DAILY_AT);
        this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      });
    } else if (version === 1) {
      this.txn(() => {
        this.migrateV1ToV2();
        this.migrateV2ToV3();
        this.migrateV3ToV4();
        this.migrateV4ToV5();
        this.migrateMediaDownloadRetry();
        this.migrateMediaFileDimensions();
        this.migrateUploadAttached();
        this.migrateLayoutTodo();
        this.migrateAppLastChange();
        this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      });
    } else if (version === 2) {
      this.txn(() => {
        this.migrateV2ToV3();
        this.migrateV3ToV4();
        this.migrateV4ToV5();
        this.migrateMediaDownloadRetry();
        this.migrateMediaFileDimensions();
        this.migrateUploadAttached();
        this.migrateLayoutTodo();
        this.migrateAppLastChange();
        this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      });
    } else if (version === 3) {
      this.txn(() => {
        this.migrateV3ToV4();
        this.migrateV4ToV5();
        this.migrateMediaDownloadRetry();
        this.migrateMediaFileDimensions();
        this.migrateUploadAttached();
        this.migrateLayoutTodo();
        this.migrateAppLastChange();
        this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      });
    } else if (version === 4) {
      this.txn(() => {
        this.migrateV4ToV5();
        this.migrateMediaDownloadRetry();
        this.migrateMediaFileDimensions();
        this.migrateUploadAttached();
        this.migrateLayoutTodo();
        this.migrateAppLastChange();
        this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      });
    } else if (version === SCHEMA_VERSION) {
      this.txn(() => {
        this.migrateV4ToV5();
        this.migrateMediaDownloadRetry();
        this.migrateMediaFileDimensions();
        this.migrateUploadAttached();
        this.migrateLayoutTodo();
        this.migrateAppLastChange();
      });
    } else {
      throw new Error('The data file has a schema version this service does not know.');
    }
    this.purgeDoneOnStart();
  }

  migrateLayoutTodo() {
    const row = this.db.prepare('SELECT layout, layout_revision FROM state WHERE id = 1').get();
    if (!row) return;
    let layout;
    try { layout = JSON.parse(row.layout); } catch { return; }
    if (!layout || !Array.isArray(layout.tabs)) return;
    const hidden = Array.isArray(layout.hidden) ? layout.hidden : [];
    const tabs = layout.tabs;
    const isOldDefault = hidden.length === 0
      && tabs.length === OLD_DEFAULT_TABS.length
      && OLD_DEFAULT_TABS.every((entry, index) => tabs[index] === entry);
    let nextTabs;
    if (isOldDefault) {
      nextTabs = [...DEFAULT_LAYOUT.tabs];
    } else if (!tabs.includes('todo')) {
      nextTabs = [...tabs, 'todo'];
    } else {
      return;
    }
    this.db.prepare('UPDATE state SET layout = ?, layout_revision = layout_revision + 1 WHERE id = 1')
      .run(JSON.stringify({ tabs: nextTabs, hidden }));
  }

  migrateV1ToV2() {
    this.db.exec('ALTER TABLE apps ADD COLUMN appears TEXT');
    this.db.exec("ALTER TABLE apps ADD COLUMN actions TEXT NOT NULL DEFAULT '[]'");
    this.db.exec('ALTER TABLE apps ADD COLUMN refreshed_at TEXT');
    this.db.exec(PICTURES_TABLE);
    this.db.exec('ALTER TABLE state ADD COLUMN layout_revision INTEGER NOT NULL DEFAULT 1');
    this.db.exec(`ALTER TABLE state ADD COLUMN layout TEXT NOT NULL DEFAULT '${DEFAULT_LAYOUT_JSON}'`);
  }

  migrateV2ToV3() {
    this.db.exec('ALTER TABLE reminders RENAME TO reminders_v2');
    this.db.exec(REMINDERS_TABLE);
    this.db.exec(
      `INSERT INTO reminders (id, app_id, text, date, time, repeat, days, created_at, kind, due, again_every, again_until, note, state, done_at, snoozed_to, done_dates, changed_at)
       SELECT id, (SELECT id FROM apps WHERE id = reminders_v2.app_id), text, date, time, repeat, days, created_at, 'timed', NULL, NULL, NULL, '', 'open', NULL, NULL, '[]', created_at FROM reminders_v2`
    );
    this.db.exec('DROP TABLE reminders_v2');
    this.db.exec(REMINDER_CHANGES_TABLE);
    this.db.exec(`ALTER TABLE state ADD COLUMN todos_daily_at TEXT DEFAULT '${DEFAULT_DAILY_AT}'`);
  }

  migrateV3ToV4() {
    this.db.exec(MEDIA_TABLES);
  }

  // TASK-2P B4: one table for the small settings that both apps share.
  migrateV4ToV5() {
    this.db.exec("CREATE TABLE IF NOT EXISTS shared_settings (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL)");
    this.db.exec("INSERT OR IGNORE INTO shared_settings (id, data) VALUES (1, '{}')");
  }

  migrateMediaDownloadRetry() {
    const columns = new Set(this.db.prepare('PRAGMA table_info(media_jobs)').all().map((row) => row.name));
    if (!columns.has('download_attempts')) {
      this.db.exec('ALTER TABLE media_jobs ADD COLUMN download_attempts INTEGER NOT NULL DEFAULT 0');
    }
    if (!columns.has('download_retry_started_at')) {
      this.db.exec('ALTER TABLE media_jobs ADD COLUMN download_retry_started_at TEXT');
    }
    if (!columns.has('download_next_at')) {
      this.db.exec('ALTER TABLE media_jobs ADD COLUMN download_next_at TEXT');
    }
  }

  migrateMediaFileDimensions() {
    const table = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'media_files'").get();
    if (!table) return;
    const columns = new Set(this.db.prepare('PRAGMA table_info(media_files)').all().map((row) => row.name));
    if (!columns.has('width')) {
      this.db.exec('ALTER TABLE media_files ADD COLUMN width INTEGER');
    }
    if (!columns.has('height')) {
      this.db.exec('ALTER TABLE media_files ADD COLUMN height INTEGER');
    }
  }

  migrateUploadAttached() {
    const table = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'media_uploads'").get();
    if (!table) return;
    const columns = new Set(this.db.prepare('PRAGMA table_info(media_uploads)').all().map((row) => row.name));
    if (!columns.has('attached_in_chat')) {
      this.db.exec('ALTER TABLE media_uploads ADD COLUMN attached_in_chat INTEGER NOT NULL DEFAULT 0');
    }
  }

  migrateAppLastChange() {
    const columns = new Set(this.db.prepare('PRAGMA table_info(apps)').all().map((row) => row.name));
    if (columns.has('last_change')) return;
    this.db.exec("ALTER TABLE apps ADD COLUMN last_change TEXT NOT NULL DEFAULT 'created'");
    this.db.exec("UPDATE apps SET last_change = CASE WHEN updated_at <> created_at THEN 'updated' ELSE 'created' END");
  }

  purgeDoneOnStart() {
    this.write(() => {
      const removed = this.purgeDoneRows();
      return { removed, revision: removed > 0 ? this.bump() : this.revision() };
    });
  }

  close() {
    this.db.close();
  }

  /**
   * @template T
   * @param {() => T} fn
   * @returns {T}
   */
  txn(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // The rollback failed; the first error is the one to report.
      }
      throw err;
    }
  }

  /**
   * @param {number} revision
   */
  notify(revision) {
    for (const listener of [...this.listeners]) {
      try {
        listener(revision);
      } catch {
        // A listener must not break the write.
      }
    }
  }

  /**
   * Run a write in a transaction and tell listeners when the revision went up.
   * @template T
   * @param {() => T & { revision: number }} fn
   * @returns {T & { revision: number }}
   */
  write(fn) {
    const before = this.revision();
    const result = this.txn(fn);
    if (result.revision > before) this.notify(result.revision);
    return result;
  }

  /**
   * @param {(revision: number) => void} listener
   * @returns {() => void}
   */
  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  revision() {
    return this.db.prepare('SELECT revision FROM state WHERE id = 1').get().revision;
  }

  /** TASK-2P B4: the stored shared settings values (unknown names are never kept). */
  getSharedSettings() {
    const row = this.db.prepare('SELECT data FROM shared_settings WHERE id = 1').get();
    let values = {};
    try {
      const parsed = JSON.parse(row ? row.data : '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) values = parsed;
    } catch {
      values = {};
    }
    return values;
  }

  /**
   * Change named shared settings. The revision must be the current one; an older
   * side gets a 409 and reads the settings again.
   * @param {number} revision
   * @param {Record<string, unknown>} patch
   */
  patchSharedSettings(revision, patch) {
    return this.write(() => {
      const current = this.revision();
      if (revision !== current) {
        throw new AppError(409, 'These settings changed on another device. The newer change was kept; read the settings again.');
      }
      const values = { ...this.getSharedSettings(), ...patch };
      this.db.prepare('UPDATE shared_settings SET data = ? WHERE id = 1').run(JSON.stringify(values));
      const next = this.bump();
      return { revision: next, values };
    });
  }

  bump() {
    this.db.prepare('UPDATE state SET revision = revision + 1 WHERE id = 1').run();
    return this.revision();
  }

  /**
   * @param {string} id
   */
  getAppRow(id) {
    return this.db.prepare('SELECT * FROM apps WHERE id = ?').get(id);
  }

  /**
   * @param {string} id
   */
  getAppSummaryRow(id) {
    return this.db.prepare(`${APP_QUERY} WHERE a.id = ?`).get(id);
  }

  listApps() {
    const rows = this.db.prepare(`${APP_QUERY} ORDER BY a.updated_at DESC, a.rowid DESC`).all();
    return rows.map(appSummary);
  }

  /**
   * @param {string} id
   */
  getApp(id) {
    const row = this.getAppSummaryRow(id);
    if (!row) return null;
    return { ...appDetail(row), html: row.html };
  }

  /**
   * @param {{ name: string, icon: string, description: string, html: string, appears?: any, actions?: any[] }} input
   */
  createApp({ name, icon, description, html, appears = null, actions = [] }) {
    return this.write(() => {
      const count = this.db.prepare('SELECT COUNT(*) AS n FROM apps').get().n;
      if (count >= MAX_APPS) throw new AppError(409, 'At most 100 apps are allowed. Delete an app first.');
      const duplicate = this.db.prepare('SELECT id FROM apps WHERE name_key = ?').get(name.toLowerCase());
      if (duplicate) throw new AppError(409, 'An app with this name already exists.');
      const id = randomUUID();
      const at = now();
      this.db.prepare(
        'INSERT INTO apps (id, name, name_key, icon, description, html, previous_html, version, created_at, updated_at, appears, actions, refreshed_at, last_change) VALUES (?, ?, ?, ?, ?, ?, NULL, 1, ?, ?, ?, ?, NULL, ?)'
      ).run(id, name, name.toLowerCase(), icon, description, html, at, at, appears === null ? null : JSON.stringify(appears), JSON.stringify(actions), 'created');
      const revision = this.bump();
      return { app: appDetail(this.getAppSummaryRow(id)), revision };
    });
  }

  /**
   * @param {string} id
   * @param {{ name?: string, icon?: string, description?: string, html?: string, appears?: any, actions?: any[] }} changes
   */
  updateApp(id, changes) {
    return this.write(() => {
      const row = this.getAppRow(id);
      if (!row) throw new AppError(404, 'App not found.');
      const name = changes.name !== undefined ? changes.name : row.name;
      const icon = changes.icon !== undefined ? changes.icon : row.icon;
      const description = changes.description !== undefined ? changes.description : row.description;
      const html = changes.html !== undefined ? changes.html : row.html;
      const appearsJson = changes.appears !== undefined
        ? (changes.appears === null ? null : JSON.stringify(changes.appears))
        : (row.appears ?? null);
      const actionsJson = changes.actions !== undefined ? JSON.stringify(changes.actions) : row.actions;
      if (name.toLowerCase() !== row.name_key) {
        const duplicate = this.db.prepare('SELECT id FROM apps WHERE name_key = ? AND id <> ?').get(name.toLowerCase(), id);
        if (duplicate) throw new AppError(409, 'An app with this name already exists.');
      }
      const htmlChanged = html !== row.html;
      if (name === row.name && icon === row.icon && description === row.description
        && !htmlChanged && appearsJson === (row.appears ?? null) && actionsJson === row.actions) {
        return { app: appDetail(this.getAppSummaryRow(id)), revision: this.revision() };
      }
      const version = htmlChanged ? row.version + 1 : row.version;
      const previousHtml = htmlChanged ? row.html : row.previous_html;
      const at = now();
      this.db.prepare(
        "UPDATE apps SET name = ?, name_key = ?, icon = ?, description = ?, html = ?, previous_html = ?, version = ?, updated_at = ?, appears = ?, actions = ?, last_change = 'updated' WHERE id = ?"
      ).run(name, name.toLowerCase(), icon, description, html, previousHtml, version, at, appearsJson, actionsJson, id);
      const revision = this.bump();
      return { app: appDetail(this.getAppSummaryRow(id)), revision };
    });
  }

  /**
   * @param {string} id
   * @param {any} appears
   */
  setAppAppears(id, appears) {
    return this.write(() => {
      const row = this.getAppRow(id);
      if (!row) throw new AppError(404, 'App not found.');
      const appearsJson = appears === null ? null : JSON.stringify(appears);
      if ((row.appears ?? null) === appearsJson) {
        return { app: this.getApp(id), revision: this.revision() };
      }
      const at = now();
      this.db.prepare("UPDATE apps SET appears = ?, updated_at = ?, last_change = 'updated' WHERE id = ?").run(appearsJson, at, id);
      const revision = this.bump();
      return { app: this.getApp(id), revision };
    });
  }

  /**
   * @param {string} appId
   */
  setRefreshedAt(appId) {
    return this.write(() => {
      const app = this.db.prepare('SELECT id FROM apps WHERE id = ?').get(appId);
      if (!app) throw new AppError(404, 'App not found. Use apps_list to see the app ids.');
      const at = now();
      this.db.prepare('UPDATE apps SET refreshed_at = ? WHERE id = ?').run(at, appId);
      const revision = this.bump();
      return { appId, refreshedAt: at, revision };
    });
  }

  /**
   * @param {string} id
   */
  undoApp(id) {
    return this.write(() => {
      const row = this.getAppRow(id);
      if (!row) throw new AppError(404, 'App not found.');
      if (row.previous_html === null) throw new AppError(409, 'There is no earlier page to undo to.');
      const at = now();
      this.db.prepare("UPDATE apps SET html = ?, previous_html = ?, version = ?, updated_at = ?, last_change = 'updated' WHERE id = ?")
        .run(row.previous_html, row.html, row.version + 1, at, id);
      const revision = this.bump();
      return { app: appDetail(this.getAppSummaryRow(id)), revision };
    });
  }

  /**
   * @param {string} id
   */
  deleteApp(id) {
    return this.write(() => {
      const row = this.db.prepare('SELECT id FROM apps WHERE id = ?').get(id);
      if (!row) throw new AppError(404, 'App not found.');
      this.db.prepare('DELETE FROM apps WHERE id = ?').run(id);
      const stateRow = this.db.prepare('SELECT layout FROM state WHERE id = 1').get();
      const layout = JSON.parse(stateRow.layout);
      const nextTabs = layout.tabs.filter((/** @type {string} */ entry) => entry !== `app:${id}`);
      const nextHidden = layout.hidden.filter((/** @type {string} */ hiddenId) => hiddenId !== id);
      if (nextTabs.length !== layout.tabs.length || nextHidden.length !== layout.hidden.length) {
        this.db.prepare('UPDATE state SET layout = ?, layout_revision = layout_revision + 1 WHERE id = 1')
          .run(JSON.stringify({ tabs: nextTabs, hidden: nextHidden }));
      }
      const revision = this.bump();
      return { revision };
    });
  }

  getLayout() {
    const row = this.db.prepare('SELECT layout, layout_revision FROM state WHERE id = 1').get();
    const layout = JSON.parse(row.layout);
    return { revision: row.layout_revision, tabs: layout.tabs, hidden: layout.hidden };
  }

  /**
   * @param {string[]} tabs
   * @param {string[]} hidden
   */
  assertLayoutApps(tabs, hidden) {
    const find = this.db.prepare('SELECT id FROM apps WHERE id = ?');
    for (const entry of tabs) {
      if (entry.startsWith('app:') && !find.get(entry.slice(4))) {
        throw new AppError(404, 'App not found. Use apps_list to see the app ids.');
      }
    }
    for (const id of hidden) {
      if (!find.get(id)) throw new AppError(404, 'App not found. Use apps_list to see the app ids.');
    }
  }

  /**
   * @param {number} revision
   * @param {string[]} tabs
   * @param {string[]} hidden
   */
  setLayout(revision, tabs, hidden, { oldPhone = false } = {}) {
    const result = this.txn(() => {
      const row = this.db.prepare('SELECT layout, layout_revision FROM state WHERE id = 1').get();
      if (row.layout_revision !== revision) {
        throw new AppError(409, 'The layout changed since you read it. Read it again.');
      }
      this.assertLayoutApps(tabs, hidden);
      let storedTabs = [...tabs];
      let responseTabs = [...tabs];
      if (oldPhone) {
        const current = JSON.parse(row.layout);
        const currentTabs = Array.isArray(current.tabs) ? current.tabs : [];
        const todoIndex = currentTabs.indexOf('todo');
        if (todoIndex === -1) storedTabs.push('todo');
        else {
          const insertAt = Math.min(todoIndex, storedTabs.length);
          storedTabs = [...storedTabs.slice(0, insertAt), 'todo', ...storedTabs.slice(insertAt)];
        }
        responseTabs = storedTabs.filter((entry) => entry !== 'todo');
      }
      if (storedTabs.filter((entry) => entry !== 'todo').length > 12) {
        throw new AppError(400, 'tabs can have at most 12 entries.');
      }
      const layout = { tabs: storedTabs, hidden };
      const layoutRevision = row.layout_revision + 1;
      this.db.prepare('UPDATE state SET layout = ?, layout_revision = ? WHERE id = 1').run(JSON.stringify(layout), layoutRevision);
      const storeRevision = this.bump();
      return { revision: layoutRevision, tabs: responseTabs, hidden, storeRevision };
    });
    this.notify(result.storeRevision);
    return { revision: result.revision, tabs: result.tabs, hidden: result.hidden };
  }

  /**
   * @param {string} appId
   * @param {'tab' | 'menu' | 'hidden'} place
   * @param {number | null} position
   */
  placeApp(appId, place, position) {
    const result = this.txn(() => {
      const app = this.db.prepare('SELECT id FROM apps WHERE id = ?').get(appId);
      if (!app) throw new AppError(404, 'App not found. Use apps_list to see the app ids.');
      const row = this.db.prepare('SELECT layout, layout_revision FROM state WHERE id = 1').get();
      const layout = JSON.parse(row.layout);
      const entry = `app:${appId}`;
      layout.tabs = layout.tabs.filter((/** @type {string} */ item) => item !== entry);
      layout.hidden = layout.hidden.filter((/** @type {string} */ item) => item !== appId);
      if (place === 'tab') {
        if (layout.tabs.filter((/** @type {string} */ item) => item !== 'todo').length >= 12) {
          throw new AppError(409, 'The tabs already have 12 entries. Move another tab to the menu first.');
        }
        if (position === null || position === undefined) {
          layout.tabs.push(entry);
        } else {
          if (!Number.isInteger(position) || position < 1 || position > layout.tabs.length + 1) {
            throw new AppError(400, `position must be a whole number from 1 to ${layout.tabs.length + 1}.`);
          }
          layout.tabs.splice(position - 1, 0, entry);
        }
      } else if (place === 'hidden') {
        layout.hidden.push(appId);
      } else if (place !== 'menu') {
        throw new AppError(400, 'place must be tab, menu or hidden.');
      }
      const layoutRevision = row.layout_revision + 1;
      this.db.prepare('UPDATE state SET layout = ?, layout_revision = ? WHERE id = 1').run(JSON.stringify(layout), layoutRevision);
      const storeRevision = this.bump();
      return { revision: layoutRevision, tabs: layout.tabs, hidden: layout.hidden, storeRevision };
    });
    this.notify(result.storeRevision);
    return { revision: result.revision, tabs: result.tabs, hidden: result.hidden };
  }

  /**
   * @param {string} appId
   * @param {{ collection?: string | null, limit?: number | null, offset?: number, search?: string | null, updatedSince?: string | null }} [options]
   */
  listItems(appId, { collection = null, limit = 200, offset = 0, search = null, updatedSince = null } = {}) {
    const app = this.db.prepare('SELECT id FROM apps WHERE id = ?').get(appId);
    if (!app) throw new AppError(404, 'App not found.');
    const rows = collection === null
      ? this.db.prepare('SELECT * FROM items WHERE app_id = ? ORDER BY created_at ASC, rowid ASC').all(appId)
      : this.db.prepare('SELECT * FROM items WHERE app_id = ? AND collection = ? ORDER BY created_at ASC, rowid ASC').all(appId, collection);
    let items = rows.map(rowToItem);
    if (search !== null) {
      const needle = search.toLowerCase();
      items = items.filter((item) => Object.keys(item).some((key) => {
        if (key === 'id' || key === 'collection' || key === 'createdAt' || key === 'updatedAt') return false;
        const value = item[key];
        if (typeof value === 'string') return value.toLowerCase().includes(needle);
        if (typeof value === 'number' || typeof value === 'boolean') return String(value).toLowerCase().includes(needle);
        return false;
      }));
    }
    if (updatedSince !== null) {
      const since = Date.parse(updatedSince);
      items = items.filter((item) => Date.parse(item.updatedAt) > since);
    }
    const total = items.length;
    const lim = limit === null ? -1 : limit;
    if (lim === -1) items = items.slice(offset);
    else items = items.slice(offset, offset + lim);
    return { total, items, revision: this.revision() };
  }

  /**
   * @param {string} appId
   * @param {{ id?: string | null, collection: string, fields: Record<string, unknown> }} input
   */
  addItem(appId, { id = null, collection, fields }) {
    return this.write(() => {
      const app = this.db.prepare('SELECT id FROM apps WHERE id = ?').get(appId);
      if (!app) throw new AppError(404, 'App not found.');
      if (id !== null) {
        const existing = this.db.prepare('SELECT * FROM items WHERE id = ?').get(id);
        if (existing) {
          if (existing.app_id === appId) return { item: rowToItem(existing), revision: this.revision() };
          throw new AppError(409, 'This item id is already used in another app.');
        }
      }
      const count = this.db.prepare('SELECT COUNT(*) AS n FROM items WHERE app_id = ?').get(appId).n;
      if (count >= MAX_ITEMS_PER_APP) throw new AppError(409, 'At most 5000 items per app are allowed.');
      const itemId = id ?? randomUUID();
      const at = now();
      this.db.prepare('INSERT INTO items (id, app_id, collection, fields, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(itemId, appId, collection, JSON.stringify(fields), at, at);
      const revision = this.bump();
      return { item: rowToItem(this.db.prepare('SELECT * FROM items WHERE id = ?').get(itemId)), revision };
    });
  }

  /**
   * @param {string} appId
   * @param {string} collection
   * @param {Record<string, unknown>[]} list
   * @param {{ refreshed?: boolean }} [options]
   */
  addItems(appId, collection, list, { refreshed = false } = {}) {
    return this.write(() => {
      const app = this.db.prepare('SELECT id FROM apps WHERE id = ?').get(appId);
      if (!app) throw new AppError(404, 'App not found.');
      const count = this.db.prepare('SELECT COUNT(*) AS n FROM items WHERE app_id = ?').get(appId).n;
      if (count + list.length > MAX_ITEMS_PER_APP) throw new AppError(409, 'At most 5000 items per app are allowed.');
      const at = now();
      const insert = this.db.prepare('INSERT INTO items (id, app_id, collection, fields, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
      const items = [];
      for (const fields of list) {
        const itemId = randomUUID();
        insert.run(itemId, appId, collection, JSON.stringify(fields), at, at);
        items.push({ id: itemId, collection, createdAt: at, updatedAt: at, ...fields });
      }
      if (refreshed) this.db.prepare('UPDATE apps SET refreshed_at = ? WHERE id = ?').run(at, appId);
      const revision = this.bump();
      return { items, revision };
    });
  }

  /**
   * @param {string} appId
   * @param {string} itemId
   * @param {Record<string, unknown>} patch
   */
  updateItem(appId, itemId, patch) {
    return this.write(() => {
      const app = this.db.prepare('SELECT id FROM apps WHERE id = ?').get(appId);
      if (!app) throw new AppError(404, 'App not found.');
      const row = this.db.prepare('SELECT * FROM items WHERE id = ? AND app_id = ?').get(itemId, appId);
      if (!row) throw new AppError(404, 'Item not found.');
      const { text, changed } = mergeFields(row.fields, patch);
      if (!changed) return { item: rowToItem(row), revision: this.revision() };
      const at = now();
      this.db.prepare('UPDATE items SET fields = ?, updated_at = ? WHERE id = ? AND app_id = ?').run(text, at, itemId, appId);
      const revision = this.bump();
      return { item: rowToItem(this.db.prepare('SELECT * FROM items WHERE id = ?').get(itemId)), revision };
    });
  }

  /**
   * @param {string} appId
   * @param {{ itemId: string, fields: Record<string, unknown> }[]} changes
   * @param {{ refreshed?: boolean }} [options]
   */
  updateItems(appId, changes, { refreshed = false } = {}) {
    return this.write(() => {
      const app = this.db.prepare('SELECT id FROM apps WHERE id = ?').get(appId);
      if (!app) throw new AppError(404, 'App not found.');
      const at = now();
      let anyChange = false;
      const items = [];
      for (const change of changes) {
        const row = this.db.prepare('SELECT * FROM items WHERE id = ? AND app_id = ?').get(change.itemId, appId);
        if (!row) throw new AppError(404, `Item ${change.itemId} was not found in this app.`);
        const { text, changed } = mergeFields(row.fields, change.fields);
        if (changed) {
          this.db.prepare('UPDATE items SET fields = ?, updated_at = ? WHERE id = ? AND app_id = ?').run(text, at, change.itemId, appId);
          anyChange = true;
        }
        items.push(rowToItem(this.db.prepare('SELECT * FROM items WHERE id = ?').get(change.itemId)));
      }
      if (refreshed) this.db.prepare('UPDATE apps SET refreshed_at = ? WHERE id = ?').run(at, appId);
      const revision = anyChange || refreshed ? this.bump() : this.revision();
      return { items, revision };
    });
  }

  /**
   * @param {string} appId
   * @param {string} itemId
   */
  removeItem(appId, itemId) {
    return this.write(() => {
      const app = this.db.prepare('SELECT id FROM apps WHERE id = ?').get(appId);
      if (!app) throw new AppError(404, 'App not found.');
      const row = this.db.prepare('SELECT id FROM items WHERE id = ? AND app_id = ?').get(itemId, appId);
      if (!row) return { removed: false, revision: this.revision() };
      this.db.prepare('DELETE FROM items WHERE id = ? AND app_id = ?').run(itemId, appId);
      const revision = this.bump();
      return { removed: true, revision };
    });
  }

  /**
   * @param {string} appId
   * @param {string[]} itemIds
   * @param {{ refreshed?: boolean }} [options]
   */
  removeItems(appId, itemIds, { refreshed = false } = {}) {
    return this.write(() => {
      const app = this.db.prepare('SELECT id FROM apps WHERE id = ?').get(appId);
      if (!app) throw new AppError(404, 'App not found.');
      const unique = [...new Set(itemIds)];
      for (const itemId of unique) {
        const row = this.db.prepare('SELECT id FROM items WHERE id = ? AND app_id = ?').get(itemId, appId);
        if (!row) throw new AppError(404, `Item ${itemId} was not found in this app.`);
      }
      const remove = this.db.prepare('DELETE FROM items WHERE id = ? AND app_id = ?');
      for (const itemId of unique) remove.run(itemId, appId);
      if (refreshed) this.db.prepare('UPDATE apps SET refreshed_at = ? WHERE id = ?').run(now(), appId);
      const revision = this.bump();
      return { removed: unique.length, revision };
    });
  }

  /**
   * @param {string} appId
   * @param {string} type
   * @param {Buffer} bytes
   */
  addPicture(appId, type, bytes) {
    return this.write(() => {
      const app = this.db.prepare('SELECT id FROM apps WHERE id = ?').get(appId);
      if (!app) throw new AppError(404, 'App not found.');
      const count = this.db.prepare('SELECT COUNT(*) AS n FROM pictures WHERE app_id = ?').get(appId).n;
      if (count >= MAX_PICTURES_PER_APP) throw new AppError(409, 'At most 300 pictures per app are allowed.');
      const total = this.db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM pictures').get().n;
      if (total + bytes.length > MAX_PICTURE_TOTAL_BYTES) {
        throw new AppError(409, 'Pictures can use at most 500 MB in all. Delete an app or wait for unused pictures to be removed.');
      }
      const id = randomUUID();
      const at = now();
      this.db.prepare('INSERT INTO pictures (id, app_id, type, size, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, appId, type, bytes.length, bytes, at);
      const revision = this.bump();
      return { picture: { id, appId, type, size: bytes.length, createdAt: at }, revision };
    });
  }

  /**
   * @param {string} appId
   * @param {string} pictureId
   */
  getPicture(appId, pictureId) {
    const row = this.db.prepare('SELECT id, app_id, type, size, bytes, created_at FROM pictures WHERE id = ? AND app_id = ?')
      .get(pictureId, appId);
    if (!row) throw new AppError(404, 'Picture not found.');
    return {
      id: row.id,
      appId: row.app_id,
      type: row.type,
      size: row.size,
      createdAt: row.created_at,
      bytes: Buffer.from(row.bytes),
    };
  }

  cleanupUnusedPictures() {
    return this.write(() => {
      const cutoff = new Date(Date.now() - PICTURE_UNUSED_MS).toISOString();
      const used = new Set();
      const rows = this.db.prepare('SELECT fields FROM items').all();
      const ref = /picture:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi;
      for (const row of rows) {
        for (const match of String(row.fields).matchAll(ref)) used.add(match[1].toLowerCase());
      }
      const pictures = this.db.prepare('SELECT id, created_at FROM pictures').all();
      const del = this.db.prepare('DELETE FROM pictures WHERE id = ?');
      let removed = 0;
      for (const picture of pictures) {
        if (!used.has(String(picture.id).toLowerCase()) && picture.created_at < cutoff) {
          del.run(picture.id);
          removed += 1;
        }
      }
      const revision = removed > 0 ? this.bump() : this.revision();
      return { removed, revision };
    });
  }

  /**
   * @param {string} id
   */
  getReminderRow(id) {
    return this.db.prepare(
      'SELECT r.*, a.name AS app_name, a.icon AS app_icon FROM reminders r LEFT JOIN apps a ON a.id = r.app_id WHERE r.id = ?'
    ).get(id);
  }

  listRemindersLegacy() {
    const rows = this.db.prepare(
      "SELECT r.*, a.name AS app_name, a.icon AS app_icon FROM reminders r LEFT JOIN apps a ON a.id = r.app_id WHERE r.kind = 'timed' AND NOT (r.state = 'done' AND r.repeat = 'none') ORDER BY r.date ASC, r.time ASC, r.created_at ASC, r.rowid ASC"
    ).all();
    return rows.map(rowToReminderLegacy);
  }

  listRemindersFull() {
    const rows = this.db.prepare(
      "SELECT r.*, a.name AS app_name, a.icon AS app_icon FROM reminders r LEFT JOIN apps a ON a.id = r.app_id WHERE r.kind = 'timed' ORDER BY r.date ASC, r.time ASC, r.created_at ASC, r.rowid ASC"
    ).all();
    return rows.map(rowToReminderFull);
  }

  listTodos() {
    const rows = this.db.prepare(
      "SELECT r.*, a.name AS app_name, a.icon AS app_icon FROM reminders r LEFT JOIN apps a ON a.id = r.app_id WHERE r.kind = 'todo' ORDER BY CASE r.state WHEN 'open' THEN 0 ELSE 1 END, CASE WHEN r.due IS NULL THEN 1 ELSE 0 END, r.due ASC, r.created_at ASC, r.rowid ASC"
    ).all();
    return rows.map(rowToReminderFull);
  }

  getDailyAt() {
    const row = this.db.prepare('SELECT todos_daily_at FROM state WHERE id = 1').get();
    return row.todos_daily_at ?? null;
  }

  getTodos() {
    return { revision: this.revision(), todos: this.listTodos(), dailyAt: this.getDailyAt() };
  }

  /**
   * @param {string | null} dailyAt
   */
  setDailyAt(dailyAt) {
    return this.write(() => {
      const current = this.getDailyAt();
      if (current === dailyAt) return { dailyAt: current, revision: this.revision() };
      this.db.prepare('UPDATE state SET todos_daily_at = ? WHERE id = 1').run(dailyAt);
      const revision = this.bump();
      return { dailyAt, revision };
    });
  }

  /**
   * @param {'open' | 'done' | 'all'} state
   */
  listRemindersForMcp(state) {
    const timedSql = state === 'all'
      ? "SELECT r.*, a.name AS app_name, a.icon AS app_icon FROM reminders r LEFT JOIN apps a ON a.id = r.app_id WHERE r.kind = 'timed' ORDER BY r.date ASC, r.time ASC, r.created_at ASC, r.rowid ASC"
      : "SELECT r.*, a.name AS app_name, a.icon AS app_icon FROM reminders r LEFT JOIN apps a ON a.id = r.app_id WHERE r.kind = 'timed' AND r.state = ? ORDER BY r.date ASC, r.time ASC, r.created_at ASC, r.rowid ASC";
    const timed = state === 'all' ? this.db.prepare(timedSql).all() : this.db.prepare(timedSql).all(state);
    const todoSql = state === 'all'
      ? "SELECT r.*, a.name AS app_name, a.icon AS app_icon FROM reminders r LEFT JOIN apps a ON a.id = r.app_id WHERE r.kind = 'todo' ORDER BY CASE WHEN r.due IS NULL THEN 1 ELSE 0 END, r.due ASC, r.created_at ASC, r.rowid ASC"
      : "SELECT r.*, a.name AS app_name, a.icon AS app_icon FROM reminders r LEFT JOIN apps a ON a.id = r.app_id WHERE r.kind = 'todo' AND r.state = ? ORDER BY CASE WHEN r.due IS NULL THEN 1 ELSE 0 END, r.due ASC, r.created_at ASC, r.rowid ASC";
    const todos = state === 'all' ? this.db.prepare(todoSql).all() : this.db.prepare(todoSql).all(state);
    return [...timed, ...todos].map(rowToReminderFull);
  }

  /**
   * True when this clientId was already applied to the same reminder.
   * @param {string | null} clientId
   * @param {string} reminderId
   */
  checkReplay(clientId, reminderId) {
    if (clientId === null) return false;
    const seen = this.db.prepare('SELECT reminder_id FROM reminder_changes WHERE client_id = ?').get(clientId);
    if (!seen) return false;
    if (seen.reminder_id !== reminderId) {
      throw new AppError(409, 'This clientId was already used for another change.');
    }
    return true;
  }

  /**
   * @param {string | null} clientId
   * @param {string} reminderId
   * @param {string} at
   */
  recordClientChange(clientId, reminderId, at) {
    if (clientId === null) return;
    this.db.prepare('INSERT INTO reminder_changes (client_id, reminder_id, at, created_at) VALUES (?, ?, ?, ?)')
      .run(clientId, reminderId, at, now());
  }

  /**
   * Remove done reminders kept for 30 days.
   */
  purgeDoneRows() {
    const cutoff = new Date(Date.now() - DONE_KEEP_MS).toISOString();
    const info = this.db.prepare("DELETE FROM reminders WHERE state = 'done' AND repeat = 'none' AND done_at IS NOT NULL AND done_at < ?").run(cutoff);
    return Number(info.changes);
  }

  purgeDone() {
    return this.write(() => {
      const removed = this.purgeDoneRows();
      return { removed, revision: removed > 0 ? this.bump() : this.revision() };
    });
  }

  /**
   * @param {{ text: string, kind: string, date: string | null, time: string | null, repeat: string, days: number[] | null, due: string | null, againEvery: number | null, againUntil: string | null, note: string, appId: string | null }} input
   * @param {{ at?: string, clientId?: string | null }} [options]
   */
  createReminder(input, { at, clientId = null } = {}) {
    const changeAt = normAt(at ?? now());
    return this.write(() => {
      const purged = this.purgeDoneRows();
      if (clientId !== null) {
        const seen = this.db.prepare('SELECT reminder_id FROM reminder_changes WHERE client_id = ?').get(clientId);
        if (seen) {
          const row = seen.reminder_id ? this.getReminderRow(seen.reminder_id) : null;
          if (!row) throw new AppError(404, 'Reminder not found.');
          return { reminder: rowToReminderFull(row), revision: purged > 0 ? this.bump() : this.revision(), created: false };
        }
      }
      if (input.appId !== null && input.appId !== undefined) {
        const app = this.db.prepare('SELECT id FROM apps WHERE id = ?').get(input.appId);
        if (!app) throw new AppError(404, 'App not found.');
      }
      if (input.kind === 'todo') {
        const count = this.db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE kind = 'todo' AND state = 'open'").get().n;
        if (count >= MAX_OPEN_TODOS) throw new AppError(409, 'At most 200 to-dos can be open. Finish one first.');
      } else {
        const count = this.db.prepare("SELECT COUNT(*) AS n FROM reminders WHERE kind = 'timed' AND state = 'open'").get().n;
        if (count >= MAX_OPEN_REMINDERS) throw new AppError(409, 'At most 100 reminders can be open. Finish or cancel one first.');
      }
      const id = randomUUID();
      const createdAt = now();
      this.db.prepare(
        `INSERT INTO reminders (id, app_id, text, date, time, repeat, days, created_at, kind, due, again_every, again_until, note, state, done_at, snoozed_to, done_dates, changed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, '[]', ?)`
      ).run(
        id, input.appId ?? null, input.text, input.date ?? null, input.time ?? null, input.repeat,
        input.days === null || input.days === undefined ? null : JSON.stringify(input.days), createdAt,
        input.kind, input.due ?? null, input.againEvery ?? null, input.againUntil ?? null, input.note ?? '', changeAt
      );
      this.recordClientChange(clientId, id, changeAt);
      const revision = this.bump();
      return { reminder: rowToReminderFull(this.getReminderRow(id)), revision, created: true };
    });
  }

  /**
   * @param {string} id
   * @param {Record<string, unknown>} patch
   * @param {{ at?: string, clientId?: string | null }} [options]
   */
  updateReminder(id, patch, { at, clientId = null } = {}) {
    const changeAt = normAt(at ?? now());
    return this.write(() => {
      const purged = this.purgeDoneRows();
      const row = this.getReminderRow(id);
      if (!row) throw new AppError(404, 'Reminder not found.');
      if (this.checkReplay(clientId, id)) {
        return { reminder: rowToReminderFull(row), revision: purged > 0 ? this.bump() : this.revision(), changed: false };
      }
      if (isOlderChange(changeAt, row.changed_at)) {
        this.recordClientChange(clientId, id, changeAt);
        return { reminder: rowToReminderFull(row), revision: purged > 0 ? this.bump() : this.revision(), changed: false };
      }
      const current = {
        text: row.text,
        kind: row.kind,
        date: row.date ?? null,
        time: row.time ?? null,
        repeat: row.repeat,
        days: row.days === null || row.days === undefined ? null : JSON.parse(row.days),
        due: row.due ?? null,
        againEvery: row.again_every ?? null,
        againUntil: row.again_until ?? null,
        note: row.note ?? '',
        state: row.state,
        snoozedTo: row.snoozed_to ? JSON.parse(row.snoozed_to) : null,
        appId: row.app_id ?? null,
      };
      const next = checkReminderPatch(current, patch);
      if (next.appId !== null && next.appId !== current.appId) {
        const app = this.db.prepare('SELECT id FROM apps WHERE id = ?').get(next.appId);
        if (!app) throw new AppError(404, 'App not found.');
      }
      let snoozedTo = next.snoozedTo;
      if (next.state === 'done' && row.state !== 'done' && patch.snoozedTo === undefined) snoozedTo = null;
      const doneAt = next.state === 'done' ? (row.state === 'done' ? row.done_at ?? null : changeAt) : null;
      const sameFields = next.text === current.text && next.kind === current.kind && next.date === current.date
        && next.time === current.time && next.repeat === current.repeat
        && JSON.stringify(next.days) === JSON.stringify(current.days)
        && next.due === current.due && next.againEvery === current.againEvery
        && next.againUntil === current.againUntil && next.note === current.note
        && next.state === current.state && JSON.stringify(snoozedTo) === JSON.stringify(current.snoozedTo)
        && doneAt === (row.done_at ?? null) && next.appId === current.appId;
      if (!sameFields) {
        this.db.prepare(
          'UPDATE reminders SET app_id = ?, text = ?, date = ?, time = ?, repeat = ?, days = ?, kind = ?, due = ?, again_every = ?, again_until = ?, note = ?, state = ?, done_at = ?, snoozed_to = ?, changed_at = ? WHERE id = ?'
        ).run(
          next.appId, next.text, next.date, next.time, next.repeat, next.days === null ? null : JSON.stringify(next.days),
          next.kind, next.due, next.againEvery, next.againUntil, next.note, next.state, doneAt,
          snoozedTo === null ? null : JSON.stringify(snoozedTo), changeAt, id
        );
      }
      this.recordClientChange(clientId, id, changeAt);
      const revision = sameFields && purged === 0 ? this.revision() : this.bump();
      return { reminder: rowToReminderFull(this.getReminderRow(id)), revision, changed: !sameFields };
    });
  }

  /**
   * @param {string} id
   * @param {{ date?: string | null, at?: string, clientId?: string | null }} [options]
   */
  doneReminder(id, { date = null, at, clientId = null } = {}) {
    const rawAt = at ?? now();
    const changeAt = normAt(rawAt);
    if (date !== null && !isRealDate(date)) {
      throw new AppError(400, 'date must be a real calendar date in the form YYYY-MM-DD.');
    }
    return this.write(() => {
      const purged = this.purgeDoneRows();
      const row = this.getReminderRow(id);
      if (!row) throw new AppError(404, 'Reminder not found.');
      if (this.checkReplay(clientId, id)) {
        return { reminder: rowToReminderFull(row), revision: purged > 0 ? this.bump() : this.revision(), changed: false };
      }
      if (isOlderChange(changeAt, row.changed_at)) {
        this.recordClientChange(clientId, id, changeAt);
        return { reminder: rowToReminderFull(row), revision: purged > 0 ? this.bump() : this.revision(), changed: false };
      }
      let changed = false;
      if (row.repeat !== 'none') {
        const day = date ?? dateOfAt(changeAt);
        const dates = JSON.parse(row.done_dates ?? '[]');
        const nextDates = pruneDoneDates([...dates, day]);
        if (JSON.stringify(nextDates) !== JSON.stringify(dates)) {
          this.db.prepare('UPDATE reminders SET done_dates = ?, changed_at = ? WHERE id = ?').run(JSON.stringify(nextDates), changeAt, id);
          changed = true;
        }
      } else if (row.state !== 'done') {
        this.db.prepare("UPDATE reminders SET state = 'done', done_at = ?, snoozed_to = NULL, changed_at = ? WHERE id = ?")
          .run(changeAt, changeAt, id);
        changed = true;
      }
      this.recordClientChange(clientId, id, changeAt);
      const revision = changed || purged > 0 ? this.bump() : this.revision();
      return { reminder: rowToReminderFull(this.getReminderRow(id)), revision, changed };
    });
  }

  /**
   * @param {string} id
   * @param {{ date?: string | null, at?: string, clientId?: string | null }} [options]
   */
  undoReminder(id, { date = null, at, clientId = null } = {}) {
    const rawAt = at ?? now();
    const changeAt = normAt(rawAt);
    if (date !== null && !isRealDate(date)) {
      throw new AppError(400, 'date must be a real calendar date in the form YYYY-MM-DD.');
    }
    return this.write(() => {
      const purged = this.purgeDoneRows();
      const row = this.getReminderRow(id);
      if (!row) throw new AppError(404, 'Reminder not found.');
      if (this.checkReplay(clientId, id)) {
        return { reminder: rowToReminderFull(row), revision: purged > 0 ? this.bump() : this.revision(), changed: false };
      }
      if (isOlderChange(changeAt, row.changed_at)) {
        this.recordClientChange(clientId, id, changeAt);
        return { reminder: rowToReminderFull(row), revision: purged > 0 ? this.bump() : this.revision(), changed: false };
      }
      let changed = false;
      if (row.repeat !== 'none') {
        const day = date ?? dateOfAt(changeAt);
        const dates = JSON.parse(row.done_dates ?? '[]');
        const nextDates = pruneDoneDates(dates.filter((one) => one !== day));
        if (JSON.stringify(nextDates) !== JSON.stringify(dates)) {
          this.db.prepare('UPDATE reminders SET done_dates = ?, changed_at = ? WHERE id = ?').run(JSON.stringify(nextDates), changeAt, id);
          changed = true;
        }
        if (row.state === 'done') {
          this.db.prepare("UPDATE reminders SET state = 'open', done_at = NULL, snoozed_to = NULL, changed_at = ? WHERE id = ?")
            .run(changeAt, id);
          changed = true;
        }
      } else if (row.state === 'done') {
        this.db.prepare("UPDATE reminders SET state = 'open', done_at = NULL, snoozed_to = NULL, changed_at = ? WHERE id = ?")
          .run(changeAt, id);
        changed = true;
      }
      this.recordClientChange(clientId, id, changeAt);
      const revision = changed || purged > 0 ? this.bump() : this.revision();
      return { reminder: rowToReminderFull(this.getReminderRow(id)), revision, changed };
    });
  }

  /**
   * @param {string} id
   * @param {{ date: string, time: string, at?: string, clientId?: string | null }} options
   */
  snoozeReminder(id, { date, time, at, clientId = null }) {
    const changeAt = normAt(at ?? now());
    return this.write(() => {
      const purged = this.purgeDoneRows();
      const row = this.getReminderRow(id);
      if (!row) throw new AppError(404, 'Reminder not found.');
      if (this.checkReplay(clientId, id)) {
        return { reminder: rowToReminderFull(row), revision: purged > 0 ? this.bump() : this.revision(), changed: false };
      }
      if (isOlderChange(changeAt, row.changed_at)) {
        this.recordClientChange(clientId, id, changeAt);
        return { reminder: rowToReminderFull(row), revision: purged > 0 ? this.bump() : this.revision(), changed: false };
      }
      const next = { date, time };
      const current = row.snoozed_to ? JSON.parse(row.snoozed_to) : null;
      let changed = false;
      if (row.state !== 'done' && JSON.stringify(next) !== JSON.stringify(current)) {
        this.db.prepare('UPDATE reminders SET snoozed_to = ?, changed_at = ? WHERE id = ?').run(JSON.stringify(next), changeAt, id);
        changed = true;
      }
      this.recordClientChange(clientId, id, changeAt);
      const revision = changed || purged > 0 ? this.bump() : this.revision();
      return { reminder: rowToReminderFull(this.getReminderRow(id)), revision, changed };
    });
  }

  /**
   * @param {string} id
   */
  cancelReminder(id) {
    return this.write(() => {
      const row = this.db.prepare('SELECT id FROM reminders WHERE id = ?').get(id);
      if (!row) throw new AppError(404, 'Reminder not found.');
      this.purgeDoneRows();
      this.db.prepare('DELETE FROM reminders WHERE id = ?').run(id);
      const revision = this.bump();
      return { revision };
    });
  }
}
