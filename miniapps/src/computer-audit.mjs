// Feature #29 (Computer Use Audit Log) and Feature #7 (Learn by watching skill recorder).
// Pure helpers plus SQLite tables on the shared store connection.
// Hard privacy rule: password and secret fields never keep a screenshot and never store typed text.

import { randomUUID } from 'node:crypto';
import { AppError, isPlainObject, rejectUnknown } from './checks.mjs';

export const COMPUTER_MEDIA_RETENTION_DAYS = 7;
export const MAX_TEACH_DURATION_MS = 10 * 60_000;
export const MAX_TEACH_STEPS = 200;

export const REDACTED_PASSWORD_STEP = '[redacted password step — owner types by hand]';

const DAY_MS = 24 * 60 * 60 * 1000;
const PASSWORD_TEXT_RE = /(password|passcode|passwd|pass phrase|secret|api[ _-]?key|access token|recovery code|\bpin\b)/i;

const COMPUTER_AUDIT_SCHEMA = `
CREATE TABLE IF NOT EXISTS computer_audit_log (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  app TEXT NOT NULL,
  action TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  approved_by TEXT,
  has_screenshot INTEGER NOT NULL DEFAULT 0,
  screenshot_id TEXT,
  is_password_field INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS computer_audit_log_at ON computer_audit_log(at);
CREATE TABLE IF NOT EXISTS taught_skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  markdown TEXT NOT NULL,
  steps TEXT NOT NULL DEFAULT '[]',
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS taught_skills_created ON taught_skills(created_at);
`;

/**
 * True when text names a password or secret field.
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPasswordLikeText(value) {
  return typeof value === 'string' && PASSWORD_TEXT_RE.test(value);
}

/**
 * Check that a step is a password or secret field.
 * @param {Record<string, any>} step
 * @returns {boolean}
 */
function isPasswordStep(step) {
  if (step.isPasswordField === true) return true;
  if (typeof step.fieldType === 'string' && step.fieldType.toLowerCase() === 'password') return true;
  const label = [step.target, step.label, step.field, step.name]
    .filter((part) => typeof part === 'string')
    .join(' ');
  return isPasswordLikeText(label);
}

/**
 * Clean one recorded step and strip every secret value.
 * @param {Record<string, any>} raw
 * @param {number} index
 */
function sanitizeStep(raw, index) {
  const step = isPlainObject(raw) ? raw : {};
  const action = typeof step.action === 'string' && step.action.trim() !== '' ? step.action.trim() : 'type';
  const app = typeof step.app === 'string' && step.app.trim() !== '' ? step.app.trim() : null;
  const target = typeof step.target === 'string' && step.target.trim() !== ''
    ? step.target.trim()
    : (typeof step.label === 'string' && step.label.trim() !== '' ? step.label.trim() : null);
  const fieldType = typeof step.fieldType === 'string' && step.fieldType.trim() !== ''
    ? step.fieldType.trim().toLowerCase()
    : null;
  if (isPasswordStep(step)) {
    return {
      index,
      action,
      app,
      target,
      text: REDACTED_PASSWORD_STEP,
      fieldType: 'password',
      isPasswordField: true,
      screenshot: null,
    };
  }
  let text = '';
  if (typeof step.text === 'string') text = step.text;
  else if (typeof step.value === 'string') text = step.value;
  else if (typeof step.typed === 'string') text = step.typed;
  const screenshot = typeof step.screenshot === 'string' && step.screenshot !== '' ? step.screenshot : null;
  return {
    index,
    action,
    app,
    target,
    text,
    fieldType,
    isPasswordField: false,
    screenshot,
  };
}

/**
 * Sanitize recorded steps: cap the session at 10 minutes and 200 steps, and
 * replace every password value with a redaction note and clear its screenshot.
 * @param {unknown[]} steps
 * @param {number} [durationMs]
 */
export function sanitizeRecordedSteps(steps, durationMs = 0) {
  if (!Array.isArray(steps)) {
    throw new AppError(400, 'steps must be a list of recorded steps.');
  }
  let duration = 0;
  if (durationMs !== undefined && durationMs !== null) {
    if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
      throw new AppError(400, 'durationMs must be a number of milliseconds, 0 or more.');
    }
    duration = durationMs;
  }
  const warnings = [];
  let truncated = false;
  let kept = steps;
  if (duration > MAX_TEACH_DURATION_MS) {
    truncated = true;
    warnings.push(`The recording is longer than ${MAX_TEACH_DURATION_MS / 60000} minutes; only the first ${MAX_TEACH_DURATION_MS / 60000} minutes are kept.`);
    const timed = kept.some((one) => {
      if (!isPlainObject(one)) return false;
      const value = one.atMs ?? one.offsetMs;
      return typeof value === 'number' && Number.isFinite(value);
    });
    if (timed) {
      kept = kept.filter((one) => {
        if (!isPlainObject(one)) return true;
        const value = one.atMs ?? one.offsetMs;
        return typeof value !== 'number' || !Number.isFinite(value) || value <= MAX_TEACH_DURATION_MS;
      });
    } else {
      const keepCount = Math.max(1, Math.floor(kept.length * MAX_TEACH_DURATION_MS / duration));
      kept = kept.slice(0, keepCount);
    }
  }
  if (kept.length > MAX_TEACH_STEPS) {
    truncated = true;
    warnings.push(`Only the first ${MAX_TEACH_STEPS} steps are kept.`);
    kept = kept.slice(0, MAX_TEACH_STEPS);
  }
  const clean = kept.map((raw, index) => sanitizeStep(raw, index + 1));
  return {
    steps: clean,
    durationMs: Math.min(duration, MAX_TEACH_DURATION_MS),
    truncated,
    warnings,
  };
}

/**
 * Check a skill name.
 * @param {unknown} value
 * @returns {string}
 */
function checkSkillName(value) {
  if (typeof value !== 'string') throw new AppError(400, 'name must be text.');
  const name = value.trim();
  if (name === '') throw new AppError(400, 'name is required: 1 to 80 characters.');
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new AppError(400, 'name must not have control characters.');
  if (Array.from(name).length > 80) throw new AppError(400, 'name must be 1 to 80 characters.');
  return name;
}

/**
 * Check an optional description.
 * @param {unknown} value
 * @returns {string}
 */
function checkSkillDescription(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new AppError(400, 'description must be text.');
  if (value.length > 500) throw new AppError(400, 'description must be at most 500 characters.');
  return value.trim();
}

/**
 * One Markdown line for a step, with newlines flattened.
 * @param {any} step
 */
function stepLine(step) {
  const flat = (/** @type {string} */ text) => text.replace(/[\r\n]+/g, ' ').trim();
  const action = flat(step.action).replace(/[*_`]/g, '');
  const parts = [`**${action}**`];
  if (step.app) parts.push(`in ${flat(step.app)}`);
  if (step.target) parts.push(`on "${flat(step.target)}"`);
  if (step.text) parts.push(`with "${flat(step.text)}"`);
  return `${step.index}. ${parts.join(' ')}`;
}

/**
 * Compile recorded steps into an editable Markdown skill with safety notes.
 * @param {{ name: string, description?: string, steps: unknown[] }} input
 */
export function compileTaughtSkill(input) {
  if (!isPlainObject(input)) throw new AppError(400, 'Give name and steps as a JSON object.');
  const name = checkSkillName(input.name);
  const description = checkSkillDescription(input.description);
  const sanitized = sanitizeRecordedSteps(input.steps === undefined ? [] : input.steps);
  const lines = [];
  lines.push(`# ${name}`);
  lines.push('');
  if (description !== '') {
    lines.push(description);
    lines.push('');
  }
  lines.push('## Steps');
  lines.push('');
  if (sanitized.steps.length === 0) {
    lines.push('1. No steps were recorded.');
  } else {
    for (const step of sanitized.steps) lines.push(stepLine(step));
  }
  lines.push('');
  lines.push('## Safety');
  lines.push('');
  lines.push('- Sending, paying, deleting and publishing still ask the owner for approval before they happen.');
  lines.push('- Password steps are always typed by the owner by hand. The assistant never records or types a password or secret.');
  lines.push('- This skill is editable: change any step above to match what the owner wants.');
  lines.push('');
  return {
    name,
    description,
    steps: sanitized.steps,
    durationMs: sanitized.durationMs,
    warnings: sanitized.warnings,
    markdown: lines.join('\n'),
  };
}

/**
 * @param {any} row
 */
function publicAudit(row) {
  return {
    id: row.id,
    at: row.at,
    app: row.app,
    action: row.action,
    summary: row.summary,
    approvedBy: row.approved_by ?? null,
    hasScreenshot: row.has_screenshot === 1,
    screenshotId: row.screenshot_id ?? null,
    isPasswordField: row.is_password_field === 1,
  };
}

/**
 * @param {any} row
 */
function publicSkill(row) {
  let steps = [];
  try {
    steps = JSON.parse(row.steps);
  } catch {
    steps = [];
  }
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    markdown: row.markdown,
    steps,
    durationMs: row.duration_ms,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Check a short required text field.
 * @param {unknown} value
 * @param {string} name
 * @param {number} max
 */
function checkShortText(value, name, max) {
  if (typeof value !== 'string') throw new AppError(400, `${name} must be text.`);
  const text = value.trim();
  if (text === '') throw new AppError(400, `${name} is required.`);
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new AppError(400, `${name} must not have control characters.`);
  if (Array.from(text).length > max) throw new AppError(400, `${name} must be at most ${max} characters.`);
  return text;
}

export class ComputerAuditStore {
  /**
   * @param {import('node:sqlite').DatabaseSync} db
   */
  constructor(db) {
    this.db = db;
    this.db.exec(COMPUTER_AUDIT_SCHEMA);
  }

  /**
   * Record one computer action in the audit log. The stored time always comes from
   * the server clock; a caller-supplied `at` is ignored. nowMs is only for deterministic tests.
   * @param {Record<string, any>} input
   * @param {number} [nowMs]
   */
  recordAudit(input, nowMs) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the audit entry as a JSON object.');
    rejectUnknown(input, ['app', 'action', 'summary', 'approvedBy', 'hasScreenshot', 'screenshotId', 'isPasswordField', 'at']);
    let clockMs = Date.now();
    if (nowMs !== undefined) {
      if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
        throw new AppError(400, 'nowMs must be a number of milliseconds.');
      }
      clockMs = nowMs;
    }
    const app = checkShortText(input.app, 'app', 120);
    const action = checkShortText(input.action, 'action', 120);
    let summary = '';
    if (input.summary !== undefined && input.summary !== null) {
      if (typeof input.summary !== 'string') throw new AppError(400, 'summary must be text.');
      if (input.summary.length > 1000) throw new AppError(400, 'summary must be at most 1000 characters.');
      summary = input.summary;
    }
    let approvedBy = null;
    if (input.approvedBy !== undefined && input.approvedBy !== null) {
      approvedBy = checkShortText(input.approvedBy, 'approvedBy', 120);
    }
    if (input.hasScreenshot !== undefined && typeof input.hasScreenshot !== 'boolean') {
      throw new AppError(400, 'hasScreenshot must be true or false.');
    }
    if (input.isPasswordField !== undefined && typeof input.isPasswordField !== 'boolean') {
      throw new AppError(400, 'isPasswordField must be true or false.');
    }
    if (input.screenshotId !== undefined && input.screenshotId !== null) {
      if (typeof input.screenshotId !== 'string' || input.screenshotId.length > 200) {
        throw new AppError(400, 'screenshotId must be text of at most 200 characters, or null.');
      }
    }
    const at = new Date(clockMs).toISOString();
    const passwordField = input.isPasswordField === true
      || isPasswordLikeText(`${app} ${action} ${summary}`);
    let hasScreenshot = input.hasScreenshot === true;
    let screenshotId = typeof input.screenshotId === 'string' && input.screenshotId !== '' ? input.screenshotId : null;
    if (passwordField) {
      hasScreenshot = false;
      screenshotId = null;
    }
    if (!hasScreenshot && input.hasScreenshot !== true) screenshotId = null;
    const id = randomUUID();
    this.db.prepare(
      `INSERT INTO computer_audit_log (id, at, app, action, summary, approved_by, has_screenshot, screenshot_id, is_password_field)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, at, app, action, summary, approvedBy, hasScreenshot ? 1 : 0, screenshotId, passwordField ? 1 : 0);
    const row = this.db.prepare('SELECT * FROM computer_audit_log WHERE id = ?').get(id);
    return publicAudit(row);
  }

  /**
   * List the audit log, newest first.
   * @param {{ limit?: number, app?: string }} [options]
   */
  listAudit(options = {}) {
    const limit = options.limit === undefined ? 100 : options.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new AppError(400, 'limit must be a whole number from 1 to 500.');
    }
    let app = null;
    if (options.app !== undefined && options.app !== null && options.app !== '') {
      if (typeof options.app !== 'string') throw new AppError(400, 'app must be text.');
      app = options.app;
    }
    const rows = app === null
      ? this.db.prepare('SELECT * FROM computer_audit_log ORDER BY at DESC, rowid DESC LIMIT ?').all(limit)
      : this.db.prepare('SELECT * FROM computer_audit_log WHERE app = ? ORDER BY at DESC, rowid DESC LIMIT ?').all(app, limit);
    return rows.map(publicAudit);
  }

  /**
   * Clear screenshot references older than 7 days and keep the audit metadata.
   * @param {number} [nowMs]
   */
  pruneExpiredScreenshots(nowMs = Date.now()) {
    if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
      throw new AppError(400, 'nowMs must be a number of milliseconds.');
    }
    const cutoff = new Date(nowMs - COMPUTER_MEDIA_RETENTION_DAYS * DAY_MS).toISOString();
    const result = this.db.prepare(
      `UPDATE computer_audit_log
       SET has_screenshot = 0, screenshot_id = NULL
       WHERE (has_screenshot = 1 OR screenshot_id IS NOT NULL) AND at < ?`
    ).run(cutoff);
    return Number(result.changes ?? 0);
  }

  /**
   * Save a compiled skill from recorded steps.
   * @param {Record<string, any>} input
   */
  saveTaughtSkill(input) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give the skill as a JSON object.');
    rejectUnknown(input, ['name', 'description', 'steps', 'durationMs']);
    const rawSteps = input.steps === undefined ? [] : input.steps;
    if (!Array.isArray(rawSteps)) throw new AppError(400, 'steps must be a list of recorded steps.');
    const sanitized = sanitizeRecordedSteps(rawSteps, input.durationMs === undefined ? 0 : input.durationMs);
    const compiled = compileTaughtSkill({
      name: input.name,
      description: input.description,
      steps: sanitized.steps,
    });
    const durationMs = sanitized.durationMs;
    const id = randomUUID();
    const at = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO taught_skills (id, name, description, markdown, steps, duration_ms, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, compiled.name, compiled.description, compiled.markdown, JSON.stringify(compiled.steps), Math.round(durationMs), at, at);
    const row = this.db.prepare('SELECT * FROM taught_skills WHERE id = ?').get(id);
    return { skill: publicSkill(row), warnings: sanitized.warnings };
  }

  /**
   * List saved skills, newest first.
   */
  listTaughtSkills() {
    const rows = this.db.prepare('SELECT * FROM taught_skills ORDER BY created_at DESC, rowid DESC').all();
    return rows.map(publicSkill);
  }

  /**
   * Get one saved skill.
   * @param {unknown} id
   */
  getTaughtSkill(id) {
    if (typeof id !== 'string' || id === '') throw new AppError(404, 'Skill not found.');
    const row = this.db.prepare('SELECT * FROM taught_skills WHERE id = ?').get(id);
    if (!row) throw new AppError(404, 'Skill not found.');
    return publicSkill(row);
  }

  /**
   * Owner edit of one saved skill.
   * @param {unknown} id
   * @param {Record<string, any>} patch
   */
  updateTaughtSkill(id, patch) {
    if (typeof id !== 'string' || id === '') throw new AppError(404, 'Skill not found.');
    const row = this.db.prepare('SELECT * FROM taught_skills WHERE id = ?').get(id);
    if (!row) throw new AppError(404, 'Skill not found.');
    if (!isPlainObject(patch)) throw new AppError(400, 'Give the fields to change as a JSON object.');
    rejectUnknown(patch, ['name', 'description', 'markdown', 'steps']);
    if (Object.keys(patch).length === 0) throw new AppError(400, 'Give at least one of name, description, markdown or steps to change.');
    let name = row.name;
    let description = row.description;
    let markdown = row.markdown;
    let stepsJson = row.steps;
    let durationMs = row.duration_ms;
    if (patch.name !== undefined) name = checkSkillName(patch.name);
    if (patch.description !== undefined) description = checkSkillDescription(patch.description);
    if (patch.steps !== undefined) {
      const compiled = compileTaughtSkill({ name, description, steps: patch.steps });
      stepsJson = JSON.stringify(compiled.steps);
      durationMs = compiled.durationMs;
      if (patch.markdown === undefined) markdown = compiled.markdown;
    }
    if (patch.markdown !== undefined) {
      if (typeof patch.markdown !== 'string' || patch.markdown.trim() === '') {
        throw new AppError(400, 'markdown must be non-empty text.');
      }
      if (patch.markdown.length > 64 * 1024) throw new AppError(400, 'markdown must be at most 64 KB.');
      markdown = patch.markdown;
    }
    const at = new Date().toISOString();
    this.db.prepare(
      `UPDATE taught_skills SET name = ?, description = ?, markdown = ?, steps = ?, duration_ms = ?, updated_at = ? WHERE id = ?`
    ).run(name, description, markdown, stepsJson, durationMs, at, id);
    const updated = this.db.prepare('SELECT * FROM taught_skills WHERE id = ?').get(id);
    return publicSkill(updated);
  }

  /**
   * Delete one saved skill.
   * @param {unknown} id
   */
  deleteTaughtSkill(id) {
    if (typeof id !== 'string' || id === '') throw new AppError(404, 'Skill not found.');
    const row = this.db.prepare('SELECT * FROM taught_skills WHERE id = ?').get(id);
    if (!row) throw new AppError(404, 'Skill not found.');
    this.db.prepare('DELETE FROM taught_skills WHERE id = ?').run(id);
    return { ok: true, id };
  }
}

/**
 * Service around ComputerAuditStore, shared by the HTTP routes and the MCP tools.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function createComputerAuditService(db) {
  const store = new ComputerAuditStore(db);
  return {
    store,
    recordAudit: (input, nowMs) => store.recordAudit(input, nowMs),
    listAudit: (options) => store.listAudit(options),
    pruneExpiredScreenshots: (nowMs) => store.pruneExpiredScreenshots(nowMs),
    saveTaughtSkill: (input) => store.saveTaughtSkill(input),
    listTaughtSkills: () => store.listTaughtSkills(),
    getTaughtSkill: (id) => store.getTaughtSkill(id),
    updateTaughtSkill: (id, patch) => store.updateTaughtSkill(id, patch),
    deleteTaughtSkill: (id) => store.deleteTaughtSkill(id),
  };
}
