// Chat handoffs: owner rules per pair of chats, a strict chain limit, loop checks and a trace.
// Text handed over by one chat is always data from another chat, never the owner's own word.
// Tables are created with CREATE TABLE IF NOT EXISTS on the shared store.db connection.

import { randomUUID } from 'node:crypto';
import { AppError, isPlainObject } from './checks.mjs';

export const MAX_HANDOFF_DEPTH = 5;
export const HANDOFF_ORIGIN = 'chat_handoff';
export const HANDOFF_POLICIES = ['allow', 'ask', 'deny'];

const HANDOFF_SCHEMA = `
CREATE TABLE IF NOT EXISTS handoff_rules (
  from_chat_id TEXT NOT NULL,
  to_chat_id TEXT NOT NULL,
  policy TEXT NOT NULL CHECK (policy IN ('allow', 'ask', 'deny')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (from_chat_id, to_chat_id)
);
CREATE TABLE IF NOT EXISTS handoff_runs (
  id TEXT PRIMARY KEY,
  chain_id TEXT NOT NULL,
  from_chat_id TEXT NOT NULL,
  to_chat_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  depth INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('allowed', 'pending_approval', 'denied')),
  origin TEXT NOT NULL DEFAULT 'chat_handoff',
  counts_as_owner_word INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS handoff_runs_chain ON handoff_runs(chain_id, created_at);
`;

function now() {
  return new Date().toISOString();
}

/**
 * @param {unknown} value
 * @param {string} name
 */
function checkChatId(value, name) {
  if (typeof value !== 'string') throw new AppError(400, `${name} must be text.`);
  const text = value.trim();
  if (text === '') throw new AppError(400, `${name} is required: a chat id, 1 to 120 characters.`);
  if (text.length > 120) throw new AppError(400, `${name} must be at most 120 characters.`);
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new AppError(400, `${name} must not have control characters.`);
  return text;
}

/**
 * @param {unknown} value
 */
function checkSummary(value) {
  if (typeof value !== 'string') throw new AppError(400, 'summary must be text: what work is handed over.');
  const text = value.trim();
  if (text.length < 1 || text.length > 2000) throw new AppError(400, 'summary must be 1 to 2000 characters.');
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
    throw new AppError(400, 'summary has a character that cannot be used.');
  }
  return text;
}

/**
 * @param {any} row
 */
function rowToRule(row) {
  return {
    fromChatId: row.from_chat_id,
    toChatId: row.to_chat_id,
    policy: row.policy,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {any} row
 */
function rowToRun(row) {
  return {
    handoffId: row.id,
    chainId: row.chain_id,
    fromChatId: row.from_chat_id,
    toChatId: row.to_chat_id,
    summary: row.summary,
    depth: row.depth,
    status: row.status,
    origin: HANDOFF_ORIGIN,
    countsAsOwnerWord: false,
    createdAt: row.created_at,
    decidedAt: row.decided_at ?? null,
  };
}

/**
 * @param {{ db: import('node:sqlite').DatabaseSync }} store
 */
export function createHandoffService({ store }) {
  const db = store.db;
  db.exec(HANDOFF_SCHEMA);

  /**
   * @template T
   * @param {() => T} fn
   * @returns {T}
   */
  function txn(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // The rollback failed; the first error is the one to report.
      }
      throw err;
    }
  }

  /**
   * @param {string} fromChatId
   * @param {string} toChatId
   */
  function policyFor(fromChatId, toChatId) {
    const row = db.prepare('SELECT policy FROM handoff_rules WHERE from_chat_id = ? AND to_chat_id = ?')
      .get(fromChatId, toChatId);
    return row ? row.policy : 'deny';
  }

  function listRules() {
    const rows = db.prepare('SELECT * FROM handoff_rules ORDER BY from_chat_id ASC, to_chat_id ASC').all();
    return rows.map(rowToRule);
  }

  /**
   * @param {Record<string, unknown>} input
   */
  function setRule(input) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give fromChatId, toChatId and policy.');
    const fromChatId = checkChatId(input.fromChatId, 'fromChatId');
    const toChatId = checkChatId(input.toChatId, 'toChatId');
    if (fromChatId === toChatId) throw new AppError(400, 'A chat cannot have a handoff rule with itself.');
    const policy = input.policy;
    if (typeof policy !== 'string' || !HANDOFF_POLICIES.includes(policy)) {
      throw new AppError(400, 'policy must be one of: allow, ask, deny.');
    }
    const at = now();
    txn(() => {
      db.prepare(
        `INSERT INTO handoff_rules (from_chat_id, to_chat_id, policy, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(from_chat_id, to_chat_id) DO UPDATE SET policy = excluded.policy, updated_at = excluded.updated_at`
      ).run(fromChatId, toChatId, policy, at);
    });
    const row = db.prepare('SELECT * FROM handoff_rules WHERE from_chat_id = ? AND to_chat_id = ?')
      .get(fromChatId, toChatId);
    return rowToRule(row);
  }

  /**
   * @param {string} chainId
   */
  function chainRows(chainId) {
    return db.prepare('SELECT * FROM handoff_runs WHERE chain_id = ? ORDER BY depth ASC, created_at ASC, rowid ASC')
      .all(chainId);
  }

  /**
   * @param {string} chainId
   */
  function traceOf(chainId) {
    return chainRows(chainId).map(rowToRun);
  }

  /**
   * @param {Record<string, unknown>} input
   */
  function request(input) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give fromChatId, toChatId and summary.');
    const fromChatId = checkChatId(input.fromChatId, 'fromChatId');
    const toChatId = checkChatId(input.toChatId, 'toChatId');
    const summary = checkSummary(input.summary);
    if (fromChatId === toChatId) throw new AppError(400, 'A chat cannot hand work to itself.');

    let chainId;
    if (input.chainId !== undefined && input.chainId !== null) {
      chainId = checkChatId(input.chainId, 'chainId');
    } else {
      chainId = randomUUID();
    }

    const previous = chainRows(chainId);
    if (previous.length > 0 && previous[previous.length - 1].to_chat_id !== fromChatId) {
      const lastChat = previous[previous.length - 1].to_chat_id;
      throw new AppError(
        400,
        `Handoff blocked: chain continuity error. Chain ${chainId} is at ${lastChat}; ${fromChatId} cannot continue it.`
      );
    }
    const seen = new Set();
    for (const row of previous) {
      seen.add(row.from_chat_id);
      seen.add(row.to_chat_id);
    }
    if (seen.has(toChatId)) {
      throw new AppError(400, `Handoff blocked: ${toChatId} is already in this chain (loop).`);
    }

    let askedDepth = 0;
    if (input.depth !== undefined && input.depth !== null) {
      if (!Number.isInteger(input.depth) || input.depth < 1) {
        throw new AppError(400, `depth must be a whole number from 1 to ${MAX_HANDOFF_DEPTH}.`);
      }
      askedDepth = input.depth;
    }
    const depth = Math.max(askedDepth, previous.length + 1);
    if (depth > MAX_HANDOFF_DEPTH) {
      throw new AppError(400, `A handoff chain can have at most ${MAX_HANDOFF_DEPTH} steps in a row.`);
    }

    const policy = policyFor(fromChatId, toChatId);
    const status = policy === 'allow' ? 'allowed' : (policy === 'ask' ? 'pending_approval' : 'denied');
    const id = randomUUID();
    const at = now();
    txn(() => {
      db.prepare(
        `INSERT INTO handoff_runs (id, chain_id, from_chat_id, to_chat_id, summary, depth, status, origin,
           counts_as_owner_word, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL)`
      ).run(id, chainId, fromChatId, toChatId, summary, depth, status, HANDOFF_ORIGIN, at);
    });
    const run = rowToRun(db.prepare('SELECT * FROM handoff_runs WHERE id = ?').get(id));
    return {
      status: run.status,
      handoffId: run.handoffId,
      chainId: run.chainId,
      depth: run.depth,
      origin: HANDOFF_ORIGIN,
      countsAsOwnerWord: false,
      trace: traceOf(chainId),
    };
  }

  /**
   * @param {string} id
   * @param {'allowed' | 'denied'} nextStatus
   */
  function decide(id, nextStatus) {
    if (typeof id !== 'string' || id === '') throw new AppError(404, 'Handoff not found.');
    return txn(() => {
      const row = db.prepare('SELECT * FROM handoff_runs WHERE id = ?').get(id);
      if (!row) throw new AppError(404, 'Handoff not found.');
      if (row.status !== 'pending_approval') {
        throw new AppError(409, 'This handoff is not waiting for approval.');
      }
      db.prepare('UPDATE handoff_runs SET status = ?, decided_at = ? WHERE id = ?').run(nextStatus, now(), id);
      return rowToRun(db.prepare('SELECT * FROM handoff_runs WHERE id = ?').get(id));
    });
  }

  /**
   * @param {Record<string, unknown>} [input]
   */
  function trace(input = {}) {
    if (!isPlainObject(input)) throw new AppError(400, 'Give chainId or limit.');
    let limit = 20;
    if (input.limit !== undefined) {
      if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
        throw new AppError(400, 'limit must be a whole number from 1 to 100.');
      }
      limit = input.limit;
    }
    if (input.chainId !== undefined && input.chainId !== null) {
      const chainId = checkChatId(input.chainId, 'chainId');
      const rows = chainRows(chainId);
      const steps = rows.slice(0, limit).map(rowToRun);
      return { chainId, steps, count: steps.length, total: rows.length };
    }
    const groups = db.prepare(
      'SELECT chain_id, MAX(rowid) AS last_row FROM handoff_runs GROUP BY chain_id ORDER BY last_row DESC LIMIT ?'
    ).all(limit);
    const chains = [];
    for (const group of groups) {
      const steps = chainRows(group.chain_id).map(rowToRun);
      if (steps.length === 0) continue;
      const last = steps[steps.length - 1];
      const depth = Math.max(...steps.map((step) => step.depth));
      chains.push({
        chainId: group.chain_id,
        depth,
        status: last.status,
        origin: HANDOFF_ORIGIN,
        countsAsOwnerWord: false,
        createdAt: steps[0].createdAt,
        updatedAt: last.createdAt,
        steps,
      });
    }
    return { chains, count: chains.length };
  }

  function rulesList() {
    return { rules: listRules() };
  }

  function overview() {
    return { rules: listRules(), chains: trace({ limit: 20 }).chains };
  }

  return {
    request,
    trace,
    rulesList,
    overview,
    setRule,
    /** @param {string} id */
    approve(id) { return decide(id, 'allowed'); },
    /** @param {string} id */
    deny(id) { return decide(id, 'denied'); },
  };
}
