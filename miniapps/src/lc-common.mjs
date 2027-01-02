// Shared helpers for the local LangChain v1.0 / LangGraph wave: profile checks,
// timestamps, JSON parsing and SQLite transactions.

import { AppError } from './checks.mjs';

export const OWNER_PROFILE_ID = 'owner';
export const PROFILE_ID_RE = /^(owner|member-[A-Za-z0-9_-]{1,64})$/;

/**
 * Validate and normalize a profile id. Every LangChain table is scoped by this id.
 * @param {unknown} value
 * @param {string} [field]
 * @returns {string}
 */
export function checkProfileId(value, field = 'profileId') {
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
 * Current time in milliseconds.
 * @returns {number}
 */
export function nowMs() {
  return Date.now();
}

/**
 * Parse stored JSON and fall back to a safe default.
 * @template T
 * @param {unknown} text
 * @param {T} fallback
 * @returns {T}
 */
export function safeJsonParse(text, fallback) {
  if (typeof text !== 'string' || text === '') return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/**
 * Run a synchronous function inside an immediate SQLite transaction.
 * @template T
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {() => T} fn
 * @returns {T}
 */
export function txn(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // The rollback failed; report the first error.
    }
    throw err;
  }
}

/**
 * Byte size of a JSON text in UTF-8.
 * @param {string} text
 * @returns {number}
 */
export function byteLength(text) {
  return Buffer.byteLength(text, 'utf8');
}

/**
 * Add a column to an existing table when an older database lacks it.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} table
 * @param {string} column
 * @param {string} definition
 */
export function ensureColumn(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((row) => row.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}
