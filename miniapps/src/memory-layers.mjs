// LangMem-style 3-layer structured memory (semantic, episodic, procedural) in SQLite.
// Every read and write is strictly scoped by profile_id. Unicode/Persian-aware recall.

import { randomUUID } from 'node:crypto';
import { AppError, isPlainObject } from './checks.mjs';
import { checkProfileId, nowMs, safeJsonParse, txn } from './lc-common.mjs';
import { LANGCHAIN_SCHEMA } from './lc-schema.mjs';

export const MEMORY_LAYERS = Object.freeze(['semantic', 'episodic', 'procedural']);
export const MAX_MEMORIES_PER_PROFILE = 2000;
export const MAX_CONTENT_CHARS = 4000;
export const MAX_TAGS = 20;
export const MAX_TAG_CHARS = 60;
export const MAX_NAMESPACE_CHARS = 120;
export const MAX_KEY_CHARS = 200;
export const DEFAULT_CONFIDENCE = 0.7;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ARABIC_INDIC_DIGITS = /[\u0660-\u0669]/g;
const PERSIAN_DIGITS = /[\u06F0-\u06F9]/g;
const DIACRITICS = /[\u064B-\u065F\u0670]/g;

/**
 * Normalize text for deterministic English + Persian tokenization:
 * Persian/Arabic digits become ASCII digits, Arabic yeh/kaf become Persian forms,
 * diacritics and tatweel are removed, ZWNJ/ZWJ are removed and letters are lowercased.
 * @param {string} text
 * @returns {string}
 */
export function normalizeText(text) {
  if (typeof text !== 'string') return '';
  let out = text.normalize('NFKC');
  out = out.replace(PERSIAN_DIGITS, (d) => String(d.charCodeAt(0) - 0x06F0));
  out = out.replace(ARABIC_INDIC_DIGITS, (d) => String(d.charCodeAt(0) - 0x0660));
  out = out.replace(/[\u064A\u0649\u06D2]/g, '\u06CC'); // Arabic yeh, alef maksura, yeh barree -> Persian yeh
  out = out.replace(/\u0643/g, '\u06A9'); // Arabic kaf -> Persian kaf
  out = out.replace(/\u0629/g, '\u0647'); // teh marbuta -> heh
  out = out.replace(/[\u0622\u0623\u0625\u0671]/g, '\u0627'); // alef variants -> alef
  out = out.replace(DIACRITICS, '');
  out = out.replace(/[\u200C\u200D\u0640]/g, ''); // ZWNJ, ZWJ, tatweel
  return out.toLowerCase();
}

/**
 * Unicode-aware tokenizer that keeps letters and numbers from any script.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenize(text) {
  const normalized = normalizeText(text);
  if (normalized === '') return [];
  const matches = normalized.match(/[\p{L}\p{N}]+/gu);
  return matches === null ? [] : matches;
}

/**
 * @param {unknown} value
 * @param {string} field
 */
function checkLayer(value, field = 'layer') {
  if (typeof value !== 'string' || !MEMORY_LAYERS.includes(value)) {
    throw new AppError(400, `${field} must be semantic, episodic or procedural.`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} [field]
 */
function checkMemoryId(value, field = 'id') {
  if (typeof value !== 'string' || value.trim() === '') throw new AppError(400, `${field} is required.`);
  const text = value.trim();
  if (!UUID_RE.test(text)) throw new AppError(400, `${field} must be a UUID.`);
  return text;
}

/**
 * @param {unknown} value
 * @param {string} message
 */
function checkText(value, message, max) {
  if (typeof value !== 'string') throw new AppError(400, message);
  const text = value.trim();
  if (text === '' || text.length > max) throw new AppError(400, message);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) {
    throw new AppError(400, `${message.split(' ')[0]} must not have control characters.`);
  }
  return text;
}

/**
 * @param {unknown} value
 */
function checkNamespace(value) {
  if (value === undefined || value === null) return 'default';
  if (typeof value !== 'string') {
    throw new AppError(400, `namespace must be text, 1 to ${MAX_NAMESPACE_CHARS} characters.`);
  }
  const text = value.trim();
  if (text === '' || text.length > MAX_NAMESPACE_CHARS) {
    throw new AppError(400, `namespace must be text, 1 to ${MAX_NAMESPACE_CHARS} characters.`);
  }
  if (/[\u0000-\u001F\u007F]/.test(text)) throw new AppError(400, 'namespace must not have control characters.');
  return text;
}

/**
 * @param {unknown} value
 */
function checkTags(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new AppError(400, `tags must be an array of up to ${MAX_TAGS} strings.`);
  if (value.length > MAX_TAGS) throw new AppError(400, `tags must have at most ${MAX_TAGS} entries.`);
  const tags = [];
  const seen = new Set();
  for (const entry of value) {
    if (typeof entry !== 'string') throw new AppError(400, 'Each tag must be text.');
    const tag = entry.trim();
    if (tag === '' || tag.length > MAX_TAG_CHARS) {
      throw new AppError(400, `Each tag must be 1 to ${MAX_TAG_CHARS} characters.`);
    }
    if (/[\u0000-\u001F\u007F]/.test(tag)) throw new AppError(400, 'tags must not have control characters.');
    if (seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
}

/**
 * @param {unknown} value
 */
function checkConfidence(value) {
  if (value === undefined || value === null) return DEFAULT_CONFIDENCE;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new AppError(400, 'confidence must be a number from 0 to 1.');
  }
  return value;
}

/**
 * @param {unknown} value
 */
function checkContent(value) {
  if (typeof value !== 'string') throw new AppError(400, `content is required: text, 1 to ${MAX_CONTENT_CHARS} characters.`);
  if (value.length === 0) throw new AppError(400, 'content is required: text, 1 to 4000 characters.');
  if (value.length > MAX_CONTENT_CHARS) {
    throw new AppError(400, `content must be at most ${MAX_CONTENT_CHARS} characters.`);
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) {
    throw new AppError(400, 'content must not have control characters.');
  }
  return value;
}

/**
 * @param {unknown} value
 */
function checkSourceRunId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new AppError(400, 'sourceRunId must be text.');
  const text = value.trim();
  if (text === '' || text.length > 120) throw new AppError(400, 'sourceRunId must be 1 to 120 characters.');
  return text;
}

/**
 * @param {unknown} value
 */
function checkLimit(value, fallback, max = 100) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new AppError(400, `limit must be a whole number from 1 to ${max}.`);
  }
  return value;
}

/**
 * @param {unknown} value
 */
function checkOffset(value) {
  if (value === undefined || value === null) return 0;
  if (!Number.isInteger(value) || value < 0) throw new AppError(400, 'offset must be a whole number, 0 or more.');
  return value;
}

/**
 * @param {any} row
 */
function rowToMemory(row) {
  const tags = safeJsonParse(row.tags_json, []);
  return {
    id: row.id,
    profileId: row.profile_id,
    layer: row.layer,
    namespace: row.namespace,
    key: row.key,
    content: row.content,
    tags: Array.isArray(tags) ? tags : [],
    confidence: row.confidence,
    sourceRunId: row.source_run_id ?? null,
    accessCount: row.access_count,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
    lastAccessedAtMs: row.last_accessed_at_ms ?? null,
  };
}

/**
 * Recency score: 1 now, falling smoothly over 14 days.
 * @param {number} updatedAtMs
 * @param {number} now
 */
function recencyScore(updatedAtMs, now) {
  const ageDays = Math.max(0, now - updatedAtMs) / (24 * 60 * 60 * 1000);
  return 1 / (1 + ageDays / 14);
}

/**
 * Frequency score from access count.
 * @param {number} accessCount
 */
function frequencyScore(accessCount) {
  return Math.min(1, Math.log1p(Math.max(0, accessCount)) / Math.log1p(10));
}

/**
 * @param {{ db: import('node:sqlite').DatabaseSync }} store
 */
export function createMemoryLayersService({ store }) {
  const db = store.db;
  db.exec(LANGCHAIN_SCHEMA);

  /**
   * @param {string} profileId
   */
  function countMemories(profileId) {
    const row = db.prepare('SELECT COUNT(*) AS n FROM lc_memories WHERE profile_id = ?').get(profileId);
    return row ? row.n : 0;
  }

  /**
   * Upsert a memory. The unique key is (profile_id, layer, namespace, key).
   * If an existing id is supplied, that row is updated when it belongs to the profile.
   * @param {unknown} profileId
   * @param {Record<string, unknown>} input
   */
  function put(profileId, input) {
    const profile = checkProfileId(profileId);
    if (!isPlainObject(input)) throw new AppError(400, 'Memory must be an object.');
    const layer = checkLayer(input.layer);
    const namespace = checkNamespace(input.namespace);
    const key = checkText(input.key, `key is required: 1 to ${MAX_KEY_CHARS} characters.`, MAX_KEY_CHARS);
    const content = checkContent(input.content);
    const tags = checkTags(input.tags);
    const confidence = checkConfidence(input.confidence);
    const sourceRunId = checkSourceRunId(input.sourceRunId);
    const id = input.id === undefined || input.id === null
      ? null
      : checkMemoryId(input.id);
    const at = nowMs();

    try {
      return txn(db, () => {
      let existing = null;
      if (id !== null) {
        existing = db.prepare('SELECT * FROM lc_memories WHERE id = ? AND profile_id = ?').get(id, profile) ?? null;
      }
      if (existing === null) {
        const byKey = db.prepare(
          'SELECT * FROM lc_memories WHERE profile_id = ? AND layer = ? AND namespace = ? AND key = ?'
        ).get(profile, layer, namespace, key);
        if (byKey) existing = byKey;
      }
      if (existing !== null) {
        const nextLayer = existing.id === id ? layer : existing.layer;
        const nextNamespace = existing.id === id ? namespace : existing.namespace;
        const nextKey = existing.id === id ? key : existing.key;
        if (nextLayer !== existing.layer || nextNamespace !== existing.namespace || nextKey !== existing.key) {
          const clash = db.prepare(
            'SELECT id FROM lc_memories WHERE profile_id = ? AND layer = ? AND namespace = ? AND key = ? AND id <> ?'
          ).get(profile, nextLayer, nextNamespace, nextKey, existing.id);
          if (clash) throw new AppError(409, 'A memory with this layer, namespace and key already exists.');
        }
        db.prepare(
          `UPDATE lc_memories
           SET layer = ?, namespace = ?, key = ?, content = ?, tags_json = ?, confidence = ?,
               source_run_id = ?, updated_at_ms = ?
           WHERE id = ? AND profile_id = ?`
        ).run(
          nextLayer, nextNamespace, nextKey, content, JSON.stringify(tags), confidence,
          sourceRunId, at, existing.id, profile
        );
        return rowToMemory(db.prepare('SELECT * FROM lc_memories WHERE id = ? AND profile_id = ?').get(existing.id, profile));
      }
      if (countMemories(profile) >= MAX_MEMORIES_PER_PROFILE) {
        throw new AppError(409, `A profile can have at most ${MAX_MEMORIES_PER_PROFILE} memories.`);
      }
      const newId = id ?? randomUUID();
      db.prepare(
        `INSERT INTO lc_memories
           (id, profile_id, layer, namespace, key, content, tags_json, confidence, source_run_id,
            access_count, created_at_ms, updated_at_ms, last_accessed_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`
      ).run(newId, profile, layer, namespace, key, content, JSON.stringify(tags), confidence, sourceRunId, at, at);
      return rowToMemory(db.prepare('SELECT * FROM lc_memories WHERE id = ? AND profile_id = ?').get(newId, profile));
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (err && typeof err.message === 'string' && /UNIQUE constraint failed/i.test(err.message)) {
        throw new AppError(409, 'A memory with this id or key already exists.');
      }
      throw err;
    }
  }

  /**
   * Read one memory of the profile, or null.
   * @param {unknown} profileId
   * @param {unknown} id
   */
  function get(profileId, id) {
    const profile = checkProfileId(profileId);
    const memoryId = checkMemoryId(id);
    const row = db.prepare('SELECT * FROM lc_memories WHERE id = ? AND profile_id = ?').get(memoryId, profile);
    return row ? rowToMemory(row) : null;
  }

  /**
   * Update content, tags, confidence or key/layer/namespace of one memory.
   * @param {unknown} profileId
   * @param {unknown} id
   * @param {Record<string, unknown>} patch
   */
  function update(profileId, id, patch) {
    const profile = checkProfileId(profileId);
    const memoryId = checkMemoryId(id);
    if (!isPlainObject(patch)) throw new AppError(400, 'The patch must be an object.');
    const allowed = ['content', 'tags', 'confidence', 'layer', 'namespace', 'key', 'sourceRunId'];
    for (const field of Object.keys(patch)) {
      if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}". Allowed fields: ${allowed.join(', ')}.`);
    }
    const row = db.prepare('SELECT * FROM lc_memories WHERE id = ? AND profile_id = ?').get(memoryId, profile);
    if (!row) throw new AppError(404, 'Memory not found.');
    const current = rowToMemory(row);
    const content = patch.content === undefined ? current.content : checkContent(patch.content);
    const tags = patch.tags === undefined ? current.tags : checkTags(patch.tags);
    const confidence = patch.confidence === undefined ? current.confidence : checkConfidence(patch.confidence);
    const layer = patch.layer === undefined ? current.layer : checkLayer(patch.layer);
    const namespace = patch.namespace === undefined ? current.namespace : checkNamespace(patch.namespace);
    const key = patch.key === undefined ? current.key : checkText(patch.key, `key must be 1 to ${MAX_KEY_CHARS} characters.`, MAX_KEY_CHARS);
    const sourceRunId = patch.sourceRunId === undefined ? current.sourceRunId : checkSourceRunId(patch.sourceRunId);
    const at = nowMs();
    return txn(db, () => {
      if (layer !== current.layer || namespace !== current.namespace || key !== current.key) {
        const clash = db.prepare(
          'SELECT id FROM lc_memories WHERE profile_id = ? AND layer = ? AND namespace = ? AND key = ? AND id <> ?'
        ).get(profile, layer, namespace, key, current.id);
        if (clash) throw new AppError(409, 'A memory with this layer, namespace and key already exists.');
      }
      db.prepare(
        `UPDATE lc_memories
         SET layer = ?, namespace = ?, key = ?, content = ?, tags_json = ?, confidence = ?,
             source_run_id = ?, updated_at_ms = ?
         WHERE id = ? AND profile_id = ?`
      ).run(layer, namespace, key, content, JSON.stringify(tags), confidence, sourceRunId, at, current.id, profile);
      return rowToMemory(db.prepare('SELECT * FROM lc_memories WHERE id = ? AND profile_id = ?').get(current.id, profile));
    });
  }

  /**
   * Delete one memory of the profile.
   * @param {unknown} profileId
   * @param {unknown} id
   */
  function remove(profileId, id) {
    const profile = checkProfileId(profileId);
    const memoryId = checkMemoryId(id);
    const result = db.prepare('DELETE FROM lc_memories WHERE id = ? AND profile_id = ?').run(memoryId, profile);
    if (result.changes === 0) throw new AppError(404, 'Memory not found.');
    return { ok: true, id: memoryId };
  }

  /**
   * List memories for the profile, newest updated first.
   * @param {unknown} profileId
   * @param {{ layer?: unknown, layers?: unknown, namespace?: unknown, limit?: unknown, offset?: unknown }} [options]
   */
  function list(profileId, options = {}) {
    const profile = checkProfileId(profileId);
    const limit = checkLimit(options.limit, 50, 200);
    const offset = checkOffset(options.offset);
    const clauses = ['profile_id = ?'];
    const params = [profile];
    const layers = [];
    if (options.layers !== undefined && options.layers !== null) {
      if (!Array.isArray(options.layers) || options.layers.length === 0) {
        throw new AppError(400, 'layers must be a non-empty array of semantic, episodic or procedural.');
      }
      for (const layer of options.layers) layers.push(checkLayer(layer, 'layers'));
    } else if (options.layer !== undefined && options.layer !== null) {
      layers.push(checkLayer(options.layer));
    }
    if (layers.length > 0) {
      clauses.push(`layer IN (${layers.map(() => '?').join(', ')})`);
      params.push(...layers);
    }
    if (options.namespace !== undefined && options.namespace !== null) {
      clauses.push('namespace = ?');
      params.push(checkNamespace(options.namespace));
    }
    const rows = db.prepare(
      `SELECT * FROM lc_memories WHERE ${clauses.join(' AND ')}
       ORDER BY updated_at_ms DESC, rowid DESC LIMIT ? OFFSET ?`
    ).all(...params, limit, offset);
    return rows.map(rowToMemory);
  }

  /**
   * Recall memories ranked by lexical overlap (TF) + confidence + recency + access frequency.
   * Increments access_count and last_accessed_at_ms on the returned memories.
   * @param {unknown} profileId
   * @param {{ query?: unknown, layers?: unknown, layer?: unknown, namespace?: unknown, limit?: unknown }} [options]
   */
  function recall(profileId, options = {}) {
    const profile = checkProfileId(profileId);
    if (!isPlainObject(options)) throw new AppError(400, 'Recall options must be an object.');
    if (typeof options.query !== 'string' || options.query.trim() === '') {
      throw new AppError(400, 'query is required: text, 1 to 4000 characters.');
    }
    const query = options.query;
    if (query.length > 4000) throw new AppError(400, 'query must be at most 4000 characters.');
    const limit = checkLimit(options.limit, 10, 100);
    const clauses = ['profile_id = ?'];
    const params = [profile];
    const layers = [];
    if (options.layers !== undefined && options.layers !== null) {
      if (!Array.isArray(options.layers) || options.layers.length === 0) {
        throw new AppError(400, 'layers must be a non-empty array of semantic, episodic or procedural.');
      }
      for (const layer of options.layers) layers.push(checkLayer(layer, 'layers'));
    } else if (options.layer !== undefined && options.layer !== null) {
      layers.push(checkLayer(options.layer));
    }
    if (layers.length > 0) {
      clauses.push(`layer IN (${layers.map(() => '?').join(', ')})`);
      params.push(...layers);
    }
    if (options.namespace !== undefined && options.namespace !== null) {
      clauses.push('namespace = ?');
      params.push(checkNamespace(options.namespace));
    }
    const rows = db.prepare(`SELECT * FROM lc_memories WHERE ${clauses.join(' AND ')}`).all(...params);
    const now = nowMs();
    const queryTokens = tokenize(query);
    const uniqueQuery = [...new Set(queryTokens)];
    const normalizedQuery = normalizeText(query).trim();
    if (uniqueQuery.length === 0) return [];

    const scored = [];
    for (const row of rows) {
      const memory = rowToMemory(row);
      const tagText = memory.tags.join(' ');
      const searchable = `${memory.key} ${memory.content} ${memory.namespace} ${tagText}`;
      const normalizedSearchable = normalizeText(searchable);
      const tokens = tokenize(searchable);
      let lexical = 0;
      if (uniqueQuery.length > 0) {
        const counts = new Map();
        for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
        let matched = 0;
        let occurrences = 0;
        let tfScore = 0;
        for (const token of uniqueQuery) {
          const count = counts.get(token) ?? 0;
          if (count > 0) {
            matched += 1;
            occurrences += count;
            tfScore += 1 + Math.log(count);
          }
        }
        if (matched === 0) continue;
        const overlap = matched / uniqueQuery.length;
        const tf = Math.min(1, occurrences / 5);
        lexical = Math.min(1, overlap * 0.6 + tf * 0.25 + (tfScore / uniqueQuery.length) * 0.15);
        if (uniqueQuery.length > 1 && normalizedQuery !== '' && normalizedSearchable.includes(normalizedQuery)) {
          lexical = Math.min(1, lexical + 0.15);
        }
      }
      const confidence = Math.min(1, Math.max(0, memory.confidence));
      const recency = recencyScore(memory.updatedAtMs, now);
      const frequency = frequencyScore(memory.accessCount);
      const score = uniqueQuery.length > 0
        ? 0.55 * lexical + 0.15 * confidence + 0.15 * recency + 0.15 * frequency
        : 0.40 * confidence + 0.35 * recency + 0.25 * frequency;
      scored.push({ memory, score });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.memory.updatedAtMs !== a.memory.updatedAtMs) return b.memory.updatedAtMs - a.memory.updatedAtMs;
      return a.memory.id.localeCompare(b.memory.id);
    });
    const top = scored.slice(0, limit);
    return txn(db, () => {
      const updateAccess = db.prepare(
        'UPDATE lc_memories SET access_count = access_count + 1, last_accessed_at_ms = ? WHERE id = ? AND profile_id = ?'
      );
      for (const entry of top) updateAccess.run(now, entry.memory.id, profile);
      return top.map((entry) => ({
        ...entry.memory,
        accessCount: entry.memory.accessCount + 1,
        lastAccessedAtMs: now,
        score: Number(entry.score.toFixed(6)),
      }));
    });
  }

  return {
    put,
    get,
    list,
    update,
    delete: remove,
    recall,
    count: countMemories,
  };
}
