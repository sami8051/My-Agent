// SQLite persistence for toolbox tools and the askBeforeAdding setting.
// It uses the database connection that the rest of the service already opened.

import { randomUUID } from 'node:crypto';
import { AppError } from './checks.mjs';

const TOOLBOX_SCHEMA = `
CREATE TABLE IF NOT EXISTS toolbox_tools (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  publisher TEXT NOT NULL,
  version TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  description_hash TEXT NOT NULL,
  allowed_domains TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,
  added_at TEXT NOT NULL,
  last_used_at TEXT,
  use_count INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL DEFAULT '',
  input_schema TEXT NOT NULL DEFAULT '{}',
  skill_text TEXT,
  requires_key INTEGER NOT NULL DEFAULT 0,
  approved INTEGER NOT NULL DEFAULT 0,
  remote INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS toolbox_tools_name ON toolbox_tools(name);
CREATE TABLE IF NOT EXISTS toolbox_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  ask_before_adding INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO toolbox_settings (id, ask_before_adding) VALUES (1, 0);
`;

/**
 * @param {any} row
 */
function rowToTool(row) {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    source: row.source,
    publisher: row.publisher,
    version: row.version,
    sha256: row.sha256,
    descriptionHash: row.description_hash,
    allowedDomains: JSON.parse(row.allowed_domains),
    status: row.status,
    addedAt: row.added_at,
    lastUsedAt: row.last_used_at ?? null,
    useCount: row.use_count,
    description: row.description,
    inputSchema: JSON.parse(row.input_schema),
    skillText: row.skill_text ?? null,
    requiresKey: Boolean(row.requires_key),
    approved: Boolean(row.approved),
    remote: Boolean(row.remote),
  };
}

export class ToolboxStore {
  /**
   * @param {import('node:sqlite').DatabaseSync} db
   */
  constructor(db) {
    this.db = db;
    this.db.exec(TOOLBOX_SCHEMA);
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

  askBeforeAdding() {
    const row = this.db.prepare('SELECT ask_before_adding FROM toolbox_settings WHERE id = 1').get();
    return Boolean(row ? row.ask_before_adding : 0);
  }

  /**
   * @param {boolean} value
   */
  setAskBeforeAdding(value) {
    this.db.prepare('UPDATE toolbox_settings SET ask_before_adding = ? WHERE id = 1').run(value ? 1 : 0);
    return value;
  }

  listTools() {
    const rows = this.db.prepare('SELECT * FROM toolbox_tools ORDER BY added_at ASC, rowid ASC').all();
    return rows.map(rowToTool);
  }

  /**
   * @param {string} id
   */
  getTool(id) {
    if (typeof id !== 'string' || id === '') return null;
    const row = this.db.prepare('SELECT * FROM toolbox_tools WHERE id = ?').get(id);
    return row ? rowToTool(row) : null;
  }

  /**
   * @param {string} name
   */
  getToolByName(name) {
    if (typeof name !== 'string' || name === '') return null;
    const row = this.db.prepare('SELECT * FROM toolbox_tools WHERE lower(name) = lower(?)').get(name);
    return row ? rowToTool(row) : null;
  }

  /**
   * @param {{ name: string, kind: string, source: string, publisher: string, version: string, sha256: string, descriptionHash: string, allowedDomains: string[], status: string, description: string, inputSchema: Record<string, unknown>, skillText: string | null, requiresKey: boolean, approved: boolean, remote: boolean }} input
   */
  addTool(input) {
    return this.txn(() => {
      const duplicate = this.db.prepare('SELECT id FROM toolbox_tools WHERE lower(name) = lower(?)').get(input.name);
      if (duplicate) throw new AppError(409, `The tool "${input.name}" is already installed.`);
      const id = randomUUID();
      const at = new Date().toISOString();
      this.db.prepare(
        `INSERT INTO toolbox_tools (id, name, kind, source, publisher, version, sha256, description_hash, allowed_domains,
           status, added_at, last_used_at, use_count, description, input_schema, skill_text, requires_key, approved, remote)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?)`
      ).run(
        id, input.name, input.kind, input.source, input.publisher, input.version, input.sha256,
        input.descriptionHash, JSON.stringify(input.allowedDomains), input.status, at,
        input.description, JSON.stringify(input.inputSchema), input.skillText,
        input.requiresKey ? 1 : 0, input.approved ? 1 : 0, input.remote ? 1 : 0
      );
      return rowToTool(this.db.prepare('SELECT * FROM toolbox_tools WHERE id = ?').get(id));
    });
  }

  /**
   * Change the status of one tool. With approved true, the tool becomes approved and the
   * pinned description hash can be moved to a new one after an owner re-check.
   * @param {string} id
   * @param {string} status
   * @param {{ approved?: boolean, descriptionHash?: string }} [options]
   */
  setStatus(id, status, { approved, descriptionHash } = {}) {
    return this.txn(() => {
      const row = this.db.prepare('SELECT * FROM toolbox_tools WHERE id = ?').get(id);
      if (!row) throw new AppError(404, 'Tool not found.');
      const nextApproved = approved === undefined ? row.approved : (approved ? 1 : 0);
      const nextHash = descriptionHash === undefined ? row.description_hash : descriptionHash;
      this.db.prepare('UPDATE toolbox_tools SET status = ?, approved = ?, description_hash = ? WHERE id = ?')
        .run(status, nextApproved, nextHash, id);
      return rowToTool(this.db.prepare('SELECT * FROM toolbox_tools WHERE id = ?').get(id));
    });
  }

  /**
   * @param {string} id
   */
  markUsed(id) {
    return this.txn(() => {
      const row = this.db.prepare('SELECT id FROM toolbox_tools WHERE id = ?').get(id);
      if (!row) throw new AppError(404, 'Tool not found.');
      const at = new Date().toISOString();
      this.db.prepare('UPDATE toolbox_tools SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?').run(at, id);
      return rowToTool(this.db.prepare('SELECT * FROM toolbox_tools WHERE id = ?').get(id));
    });
  }

  /**
   * @param {string} id
   */
  removeTool(id) {
    if (typeof id !== 'string' || id === '') return false;
    const info = this.db.prepare('DELETE FROM toolbox_tools WHERE id = ?').run(id);
    return Number(info.changes) > 0;
  }
}
