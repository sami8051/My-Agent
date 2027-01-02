// Local LangSmith-style run tracing and deterministic offline evals in SQLite.
// Every input/output/summary is scrubbed through redactSensitiveValue before saving.

import { randomUUID } from 'node:crypto';
import { AppError, isPlainObject } from './checks.mjs';
import { checkProfileId, nowMs, safeJsonParse, txn, byteLength } from './lc-common.mjs';
import { LANGCHAIN_SCHEMA } from './lc-schema.mjs';
import { redactSensitiveValue, redactSensitiveText } from './middleware.mjs';

export const MAX_TRACES_PER_PROFILE = 500;
export const MAX_SPANS_PER_TRACE = 200;
export const MAX_TRACE_FIELD_BYTES = 64 * 1024;
export const MAX_SPAN_FIELD_BYTES = 32 * 1024;
export const TRACE_STATUSES = Object.freeze(['running', 'completed', 'failed', 'cancelled', 'interrupted']);
export const EVAL_CHECK_NAMES = Object.freeze([
  'maxDurationMs', 'maxCostUsd', 'mustCallTools', 'forbidTools', 'outputContains', 'minRagCitations',
]);

/**
 * @param {unknown} value
 * @param {string} field
 * @param {number} max
 */
function checkName(value, field, max = 200) {
  if (typeof value !== 'string') throw new AppError(400, `${field} must be text, 1 to ${max} characters.`);
  const text = value.trim();
  if (text === '' || text.length > max) throw new AppError(400, `${field} must be text, 1 to ${max} characters.`);
  if (/[\u0000-\u001F\u007F]/.test(text)) throw new AppError(400, `${field} must not have control characters.`);
  return text;
}

/**
 * @param {unknown} value
 * @param {string} field
 * @param {number} max
 */
function scrubName(value, field, max = 200) {
  const text = checkName(value, field, max);
  const redacted = redactSensitiveText(text);
  return typeof redacted === 'string' ? redacted : text;
}

/**
 * @param {unknown} value
 * @param {number} [maxBytes]
 */
function toJsonText(value, maxBytes = MAX_TRACE_FIELD_BYTES) {
  if (value === undefined) return null;
  const scrubbed = redactSensitiveValue(value);
  let text;
  try {
    text = JSON.stringify(scrubbed);
    if (text === undefined) return null;
  } catch {
    text = JSON.stringify(String(scrubbed));
  }
  const bytes = byteLength(text);
  if (bytes > maxBytes) {
    return JSON.stringify({ truncated: true, originalBytes: bytes });
  }
  return text;
}

/**
 * @param {any} row
 */
function rowToTrace(row) {
  return {
    id: row.id,
    profileId: row.profile_id,
    name: row.name,
    kind: row.kind,
    status: row.status,
    input: safeJsonParse(row.input_json, null),
    output: safeJsonParse(row.output_json, null),
    summary: safeJsonParse(row.summary_json, null),
    metadata: safeJsonParse(row.metadata_json, {}),
    runId: row.run_id ?? null,
    costUsd: row.cost_usd,
    durationMs: row.duration_ms ?? null,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
    finishedAtMs: row.finished_at_ms ?? null,
  };
}

/**
 * @param {any} row
 */
function rowToSpan(row) {
  return {
    id: row.id,
    traceId: row.trace_id,
    profileId: row.profile_id,
    parentSpanId: row.parent_span_id ?? null,
    name: row.name,
    kind: row.kind,
    status: row.status,
    input: safeJsonParse(row.input_json, null),
    output: safeJsonParse(row.output_json, null),
    metadata: safeJsonParse(row.metadata_json, {}),
    costUsd: row.cost_usd,
    durationMs: row.duration_ms ?? null,
    startedAtMs: row.started_at_ms,
    finishedAtMs: row.finished_at_ms ?? null,
    seq: row.seq,
  };
}

/**
 * @param {any} row
 */
function rowToEval(row) {
  const parsed = safeJsonParse(row.checks_json, { checks: [], allPassed: false });
  const checks = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.checks) ? parsed.checks : []);
  return {
    id: row.id,
    profileId: row.profile_id,
    traceId: row.trace_id,
    score: row.score,
    passed: row.passed === 1,
    checks,
    allPassed: row.passed === 1,
    createdAtMs: row.created_at_ms,
  };
}

/**
 * @param {import('./traces.mjs').Span[]} spans
 */
function buildSpanTree(spans) {
  const byId = new Map();
  for (const span of spans) byId.set(span.id, { ...span, children: [] });
  const roots = [];
  for (const span of spans) {
    const node = byId.get(span.id);
    if (span.parentSpanId !== null && byId.has(span.parentSpanId)) {
      byId.get(span.parentSpanId).children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

/**
 * @param {any} span
 * @param {string} name
 */
function spanCalledTool(span, name) {
  if (span.status !== 'ok') return false;
  const meta = isPlainObject(span.metadata) ? span.metadata : {};
  if (typeof meta.toolName === 'string' && meta.toolName === name) return true;
  if ((span.kind === 'tool' || span.kind === 'workflow_tool') && span.name === name) return true;
  const output = span.output;
  if (isPlainObject(output) && typeof output.toolName === 'string' && output.toolName === name) return true;
  return false;
}

/**
 * @param {any} span
 */
function spanCitationCount(span) {
  const meta = isPlainObject(span.metadata) ? span.metadata : {};
  if (Array.isArray(meta.citations)) return meta.citations.length;
  if (Number.isFinite(meta.citationCount)) return Math.max(0, Math.floor(meta.citationCount));
  if (isPlainObject(span.output)) {
    if (Array.isArray(span.output.citations)) return span.output.citations.length;
    if (Number.isFinite(span.output.citationCount)) return Math.max(0, Math.floor(span.output.citationCount));
    if (Array.isArray(span.output.results)) return span.output.results.length;
  }
  return 0;
}

/**
 * @param {{ db: import('node:sqlite').DatabaseSync }} store
 */
export function createTracesService({ store }) {
  const db = store.db;
  db.exec(LANGCHAIN_SCHEMA);

  /**
   * @param {unknown} profileId
   * @param {unknown} id
   */
  function requireTraceRow(profileId, id) {
    const profile = checkProfileId(profileId);
    if (typeof id !== 'string' || id.trim() === '') throw new AppError(400, 'traceId is required.');
    const row = db.prepare('SELECT * FROM lc_traces WHERE id = ? AND profile_id = ?').get(id.trim(), profile);
    if (!row) throw new AppError(404, 'Trace not found.');
    return { profile, row };
  }

  /**
   * Keep only the newest MAX_TRACES_PER_PROFILE traces of one profile.
   * @param {string} profile
   */
  function pruneOldTraces(profile) {
    const stale = db.prepare(
      `SELECT id FROM lc_traces WHERE profile_id = ?
       ORDER BY created_at_ms DESC, rowid DESC LIMIT -1 OFFSET ?`
    ).all(profile, MAX_TRACES_PER_PROFILE);
    if (stale.length === 0) return 0;
    const deleteEvals = db.prepare('DELETE FROM lc_eval_runs WHERE trace_id = ? AND profile_id = ?');
    const deleteSpans = db.prepare('DELETE FROM lc_trace_spans WHERE trace_id = ? AND profile_id = ?');
    const deleteTrace = db.prepare('DELETE FROM lc_traces WHERE id = ? AND profile_id = ?');
    for (const row of stale) {
      deleteEvals.run(row.id, profile);
      deleteSpans.run(row.id, profile);
      deleteTrace.run(row.id, profile);
    }
    return stale.length;
  }

  /**
   * Start a trace. Input, summary and metadata are scrubbed before saving.
   * @param {unknown} profileId
   * @param {{ name?: unknown, kind?: unknown, input?: unknown, summary?: unknown, metadata?: unknown, runId?: unknown }} input
   */
  function startTrace(profileId, input) {
    const profile = checkProfileId(profileId);
    if (!isPlainObject(input)) throw new AppError(400, 'Trace input must be an object.');
    const allowed = ['name', 'kind', 'input', 'summary', 'metadata', 'runId'];
    for (const field of Object.keys(input)) {
      if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}". Allowed fields: ${allowed.join(', ')}.`);
    }
    const name = scrubName(input.name, 'name');
    const kind = input.kind === undefined || input.kind === null ? 'run' : scrubName(input.kind, 'kind', 60);
    let runId = null;
    if (input.runId !== undefined && input.runId !== null) runId = scrubName(input.runId, 'runId', 120);
    if (input.metadata !== undefined && input.metadata !== null && !isPlainObject(input.metadata)) {
      throw new AppError(400, 'metadata must be an object.');
    }
    const at = nowMs();
    const id = randomUUID();
    const inputJson = toJsonText(input.input);
    const summaryJson = toJsonText(input.summary);
    const metadataJson = toJsonText(input.metadata ?? {}) ?? '{}';
    txn(db, () => {
      db.prepare(
        `INSERT INTO lc_traces
           (id, profile_id, name, kind, status, input_json, output_json, summary_json, metadata_json,
            run_id, cost_usd, duration_ms, created_at_ms, updated_at_ms, finished_at_ms)
         VALUES (?, ?, ?, ?, 'running', ?, NULL, ?, ?, ?, 0, NULL, ?, ?, NULL)`
      ).run(id, profile, name, kind, inputJson, summaryJson, metadataJson, runId, at, at);
      pruneOldTraces(profile);
    });
    return rowToTrace(db.prepare('SELECT * FROM lc_traces WHERE id = ? AND profile_id = ?').get(id, profile));
  }

  /**
   * Add one span to a trace. Input/output/metadata are scrubbed before saving.
   * @param {unknown} profileId
   * @param {unknown} traceId
   * @param {Record<string, unknown>} input
   */
  function addSpan(profileId, traceId, input) {
    const { profile, row: trace } = requireTraceRow(profileId, traceId);
    if (!isPlainObject(input)) throw new AppError(400, 'Span input must be an object.');
    const allowed = [
      'name', 'kind', 'parentSpanId', 'input', 'output', 'metadata', 'costUsd', 'durationMs',
      'startedAtMs', 'finishedAtMs', 'status',
    ];
    for (const field of Object.keys(input)) {
      if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}". Allowed fields: ${allowed.join(', ')}.`);
    }
    const name = scrubName(input.name, 'name');
    const kind = input.kind === undefined || input.kind === null ? 'node' : scrubName(input.kind, 'kind', 60);
    const status = input.status === undefined || input.status === null ? 'ok' : scrubName(input.status, 'status', 60);
    let parentSpanId = null;
    if (input.parentSpanId !== undefined && input.parentSpanId !== null) {
      parentSpanId = checkName(input.parentSpanId, 'parentSpanId', 120);
      const parent = db.prepare(
        'SELECT id FROM lc_trace_spans WHERE id = ? AND trace_id = ? AND profile_id = ?'
      ).get(parentSpanId, trace.id, profile);
      if (!parent) throw new AppError(404, 'Parent span not found in this trace.');
    }
    let costUsd = 0;
    if (input.costUsd !== undefined && input.costUsd !== null) {
      if (typeof input.costUsd !== 'number' || !Number.isFinite(input.costUsd) || input.costUsd < 0) {
        throw new AppError(400, 'costUsd must be a number, 0 or more.');
      }
      costUsd = input.costUsd;
    }
    const at = nowMs();
    const startedAtMs = input.startedAtMs === undefined || input.startedAtMs === null ? at : input.startedAtMs;
    if (!Number.isInteger(startedAtMs) || startedAtMs < 0) throw new AppError(400, 'startedAtMs must be a whole number.');
    let durationMs = null;
    if (input.durationMs !== undefined && input.durationMs !== null) {
      if (!Number.isInteger(input.durationMs) || input.durationMs < 0) {
        throw new AppError(400, 'durationMs must be a whole number, 0 or more.');
      }
      durationMs = input.durationMs;
    }
    let finishedAtMs = null;
    if (input.finishedAtMs !== undefined && input.finishedAtMs !== null) {
      if (!Number.isInteger(input.finishedAtMs) || input.finishedAtMs < 0) {
        throw new AppError(400, 'finishedAtMs must be a whole number.');
      }
      finishedAtMs = input.finishedAtMs;
    }
    if (finishedAtMs === null) finishedAtMs = startedAtMs + (durationMs ?? 0);
    if (durationMs === null) durationMs = Math.max(0, finishedAtMs - startedAtMs);
    if (input.metadata !== undefined && input.metadata !== null && !isPlainObject(input.metadata)) {
      throw new AppError(400, 'metadata must be an object.');
    }
    const inputJson = toJsonText(input.input, MAX_SPAN_FIELD_BYTES);
    const outputJson = toJsonText(input.output, MAX_SPAN_FIELD_BYTES);
    const metadataJson = toJsonText(input.metadata ?? {}, MAX_SPAN_FIELD_BYTES) ?? '{}';
    const id = randomUUID();
    txn(db, () => {
      const countRow = db.prepare(
        'SELECT COUNT(*) AS n FROM lc_trace_spans WHERE trace_id = ? AND profile_id = ?'
      ).get(trace.id, profile);
      if ((countRow ? countRow.n : 0) >= MAX_SPANS_PER_TRACE) {
        throw new AppError(409, `A trace can have at most ${MAX_SPANS_PER_TRACE} spans.`);
      }
      const seqRow = db.prepare(
        'SELECT COALESCE(MAX(seq), -1) AS max_seq FROM lc_trace_spans WHERE trace_id = ? AND profile_id = ?'
      ).get(trace.id, profile);
      const seq = (seqRow ? seqRow.max_seq : -1) + 1;
      db.prepare(
        `INSERT INTO lc_trace_spans
           (id, trace_id, profile_id, parent_span_id, name, kind, status, input_json, output_json,
            metadata_json, cost_usd, duration_ms, started_at_ms, finished_at_ms, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id, trace.id, profile, parentSpanId, name, kind, status, inputJson, outputJson,
        metadataJson, costUsd, durationMs, startedAtMs, finishedAtMs, seq
      );
      const sumRow = db.prepare(
        'SELECT COALESCE(SUM(cost_usd), 0) AS total FROM lc_trace_spans WHERE trace_id = ? AND profile_id = ?'
      ).get(trace.id, profile);
      db.prepare('UPDATE lc_traces SET cost_usd = ?, updated_at_ms = ? WHERE id = ? AND profile_id = ?')
        .run(Number((sumRow ? sumRow.total : 0).toFixed(6)), at, trace.id, profile);
    });
    return rowToSpan(db.prepare('SELECT * FROM lc_trace_spans WHERE id = ? AND profile_id = ?').get(id, profile));
  }

  /**
   * Finish a trace with a final status, output, summary and cost.
   * @param {unknown} profileId
   * @param {unknown} traceId
   * @param {{ status?: unknown, output?: unknown, summary?: unknown, costUsd?: unknown }} [input]
   */
  function finishTrace(profileId, traceId, input = {}) {
    const { profile, row: trace } = requireTraceRow(profileId, traceId);
    if (!isPlainObject(input)) throw new AppError(400, 'Finish input must be an object.');
    const allowed = ['status', 'output', 'summary', 'costUsd'];
    for (const field of Object.keys(input)) {
      if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}". Allowed fields: ${allowed.join(', ')}.`);
    }
    const status = input.status === undefined || input.status === null ? 'completed' : input.status;
    if (typeof status !== 'string' || !TRACE_STATUSES.includes(status) || status === 'running') {
      throw new AppError(400, `status must be one of: ${TRACE_STATUSES.filter((s) => s !== 'running').join(', ')}.`);
    }
    const at = nowMs();
    const sumRow = db.prepare(
      'SELECT COALESCE(SUM(cost_usd), 0) AS total FROM lc_trace_spans WHERE trace_id = ? AND profile_id = ?'
    ).get(trace.id, profile);
    let costUsd = Number((sumRow ? sumRow.total : 0).toFixed(6));
    if (input.costUsd !== undefined && input.costUsd !== null) {
      if (typeof input.costUsd !== 'number' || !Number.isFinite(input.costUsd) || input.costUsd < 0) {
        throw new AppError(400, 'costUsd must be a number, 0 or more.');
      }
      costUsd = input.costUsd;
    }
    const durationMs = Math.max(0, at - trace.created_at_ms);
    const outputJson = input.output === undefined ? trace.output_json : toJsonText(input.output, MAX_TRACE_FIELD_BYTES);
    const summaryJson = input.summary === undefined ? trace.summary_json : toJsonText(input.summary, MAX_TRACE_FIELD_BYTES);
    db.prepare(
      `UPDATE lc_traces
       SET status = ?, output_json = ?, summary_json = ?, cost_usd = ?, duration_ms = ?,
           updated_at_ms = ?, finished_at_ms = ?
       WHERE id = ? AND profile_id = ?`
    ).run(status, outputJson, summaryJson, costUsd, durationMs, at, at, trace.id, profile);
    return rowToTrace(db.prepare('SELECT * FROM lc_traces WHERE id = ? AND profile_id = ?').get(trace.id, profile));
  }

  /**
   * Reopen a trace as running, for example after a run rewind is resumed.
   * @param {unknown} profileId
   * @param {unknown} traceId
   */
  function reopenTrace(profileId, traceId) {
    const { profile, row } = requireTraceRow(profileId, traceId);
    const at = nowMs();
    db.prepare(
      'UPDATE lc_traces SET status = ?, finished_at_ms = NULL, updated_at_ms = ? WHERE id = ? AND profile_id = ?'
    ).run('running', at, row.id, profile);
    return rowToTrace(db.prepare('SELECT * FROM lc_traces WHERE id = ? AND profile_id = ?').get(row.id, profile));
  }

  /**
   * List trace summaries for one profile, newest first.
   * @param {unknown} profileId
   * @param {{ limit?: unknown, offset?: unknown }} [options]
   */
  function listTraces(profileId, options = {}) {
    const profile = checkProfileId(profileId);
    let limit = 50;
    if (options.limit !== undefined && options.limit !== null) {
      if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 200) {
        throw new AppError(400, 'limit must be a whole number from 1 to 200.');
      }
      limit = options.limit;
    }
    let offset = 0;
    if (options.offset !== undefined && options.offset !== null) {
      if (!Number.isInteger(options.offset) || options.offset < 0) {
        throw new AppError(400, 'offset must be a whole number, 0 or more.');
      }
      offset = options.offset;
    }
    const rows = db.prepare(
      `SELECT t.*, (SELECT COUNT(*) FROM lc_trace_spans s WHERE s.trace_id = t.id AND s.profile_id = t.profile_id) AS span_count
       FROM lc_traces t WHERE t.profile_id = ?
       ORDER BY t.created_at_ms DESC, t.rowid DESC LIMIT ? OFFSET ?`
    ).all(profile, limit, offset);
    return rows.map((row) => ({
      ...rowToTrace(row),
      spanCount: row.span_count,
      spans: undefined,
    }));
  }

  /**
   * Return a trace with its ordered spans and span tree. Also works with just the id.
   * @param {unknown} profileId
   * @param {unknown} traceId
   */
  function getTrace(profileId, traceId) {
    const { profile, row } = requireTraceRow(profileId, traceId);
    const trace = rowToTrace(row);
    const spanRows = db.prepare(
      'SELECT * FROM lc_trace_spans WHERE trace_id = ? AND profile_id = ? ORDER BY seq ASC, rowid ASC'
    ).all(trace.id, profile);
    const spans = spanRows.map(rowToSpan);
    return { trace, spans, spanTree: buildSpanTree(spans) };
  }

  /**
   * Delete a trace of the profile with its spans and evals.
   * @param {unknown} profileId
   * @param {unknown} traceId
   */
  function deleteTrace(profileId, traceId) {
    const { profile, row } = requireTraceRow(profileId, traceId);
    txn(db, () => {
      db.prepare('DELETE FROM lc_eval_runs WHERE trace_id = ? AND profile_id = ?').run(row.id, profile);
      db.prepare('DELETE FROM lc_trace_spans WHERE trace_id = ? AND profile_id = ?').run(row.id, profile);
      db.prepare('DELETE FROM lc_traces WHERE id = ? AND profile_id = ?').run(row.id, profile);
    });
    return { ok: true, id: row.id };
  }

  /**
   * Run deterministic offline checks against one trace and persist the score.
   * @param {unknown} profileId
   * @param {unknown} traceId
   * @param {Record<string, unknown>} checks
   */
  function evaluateTrace(profileId, traceId, checks) {
    const { profile, row } = requireTraceRow(profileId, traceId);
    if (!isPlainObject(checks)) throw new AppError(400, 'checks must be an object.');
    const keys = Object.keys(checks);
    if (keys.length === 0) throw new AppError(400, `Give at least one check: ${EVAL_CHECK_NAMES.join(', ')}.`);
    for (const key of keys) {
      if (!EVAL_CHECK_NAMES.includes(key)) {
        throw new AppError(400, `Unknown check "${key}". Allowed checks: ${EVAL_CHECK_NAMES.join(', ')}.`);
      }
    }
    const trace = rowToTrace(row);
    const spanRows = db.prepare(
      'SELECT * FROM lc_trace_spans WHERE trace_id = ? AND profile_id = ? ORDER BY seq ASC, rowid ASC'
    ).all(trace.id, profile);
    const spans = spanRows.map(rowToSpan);
    const results = [];

    if (checks.maxDurationMs !== undefined) {
      if (typeof checks.maxDurationMs !== 'number' || !Number.isFinite(checks.maxDurationMs) || checks.maxDurationMs < 0) {
        throw new AppError(400, 'maxDurationMs must be a number, 0 or more.');
      }
      const actualMs = trace.durationMs !== null ? trace.durationMs : Math.max(0, nowMs() - trace.createdAtMs);
      results.push({
        name: 'maxDurationMs',
        passed: actualMs <= checks.maxDurationMs,
        expected: checks.maxDurationMs,
        actual: actualMs,
      });
    }
    if (checks.maxCostUsd !== undefined) {
      if (typeof checks.maxCostUsd !== 'number' || !Number.isFinite(checks.maxCostUsd) || checks.maxCostUsd < 0) {
        throw new AppError(400, 'maxCostUsd must be a number, 0 or more.');
      }
      results.push({
        name: 'maxCostUsd',
        passed: trace.costUsd <= checks.maxCostUsd,
        expected: checks.maxCostUsd,
        actual: trace.costUsd,
      });
    }
    if (checks.mustCallTools !== undefined) {
      if (!Array.isArray(checks.mustCallTools) || checks.mustCallTools.length === 0
        || checks.mustCallTools.some((name) => typeof name !== 'string' || name.trim() === '')) {
        throw new AppError(400, 'mustCallTools must be a non-empty array of tool names.');
      }
      const missing = checks.mustCallTools.filter(
        (name) => !spans.some((span) => spanCalledTool(span, name))
      );
      results.push({
        name: 'mustCallTools',
        passed: missing.length === 0,
        expected: checks.mustCallTools,
        actual: spans.map((span) => span.name),
        detail: missing.length === 0 ? 'All required tools were called.' : `Missing tools: ${missing.join(', ')}`,
      });
    }
    if (checks.forbidTools !== undefined) {
      if (!Array.isArray(checks.forbidTools) || checks.forbidTools.some((name) => typeof name !== 'string' || name.trim() === '')) {
        throw new AppError(400, 'forbidTools must be an array of tool names.');
      }
      const called = checks.forbidTools.filter((name) => spans.some((span) => spanCalledTool(span, name)));
      results.push({
        name: 'forbidTools',
        passed: called.length === 0,
        expected: checks.forbidTools,
        actual: called,
        detail: called.length === 0 ? 'No forbidden tools were called.' : `Forbidden tools called: ${called.join(', ')}`,
      });
    }
    if (checks.outputContains !== undefined) {
      const expected = Array.isArray(checks.outputContains) ? checks.outputContains : [checks.outputContains];
      if (expected.length === 0 || expected.some((entry) => typeof entry !== 'string' || entry === '')) {
        throw new AppError(400, 'outputContains must be text or a non-empty array of non-empty strings.');
      }
      let outputText = '';
      if (typeof trace.output === 'string') outputText = trace.output;
      else if (trace.output !== null && trace.output !== undefined) outputText = JSON.stringify(trace.output);
      const haystack = outputText.toLowerCase();
      const missing = expected.filter((needle) => !haystack.includes(needle.toLowerCase()));
      results.push({
        name: 'outputContains',
        passed: missing.length === 0,
        expected,
        actual: missing,
        detail: missing.length === 0 ? 'Output has every expected text.' : `Missing text: ${missing.join(', ')}`,
      });
    }
    if (checks.minRagCitations !== undefined) {
      if (!Number.isInteger(checks.minRagCitations) || checks.minRagCitations < 0) {
        throw new AppError(400, 'minRagCitations must be a whole number, 0 or more.');
      }
      const total = spans.reduce((sum, span) => sum + spanCitationCount(span), 0);
      results.push({
        name: 'minRagCitations',
        passed: total >= checks.minRagCitations,
        expected: checks.minRagCitations,
        actual: total,
      });
    }

    const passedCount = results.filter((entry) => entry.passed).length;
    const score = results.length === 0 ? 0 : Number((passedCount / results.length).toFixed(4));
    const allPassed = passedCount === results.length;
    const at = nowMs();
    const id = randomUUID();
    db.prepare(
      `INSERT INTO lc_eval_runs (id, profile_id, trace_id, score, passed, checks_json, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, profile, trace.id, score, allPassed ? 1 : 0, JSON.stringify({ checks: results, allPassed }), at);
    return rowToEval(db.prepare('SELECT * FROM lc_eval_runs WHERE id = ? AND profile_id = ?').get(id, profile));
  }

  /**
   * List eval runs for one profile, newest first.
   * @param {unknown} profileId
   * @param {{ traceId?: unknown, limit?: unknown }} [options]
   */
  function listEvals(profileId, options = {}) {
    const profile = checkProfileId(profileId);
    let limit = 50;
    if (options.limit !== undefined && options.limit !== null) {
      if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 200) {
        throw new AppError(400, 'limit must be a whole number from 1 to 200.');
      }
      limit = options.limit;
    }
    let rows;
    if (options.traceId !== undefined && options.traceId !== null) {
      if (typeof options.traceId !== 'string' || options.traceId.trim() === '') {
        throw new AppError(400, 'traceId must be a trace id.');
      }
      rows = db.prepare(
        `SELECT * FROM lc_eval_runs WHERE profile_id = ? AND trace_id = ?
         ORDER BY created_at_ms DESC, rowid DESC LIMIT ?`
      ).all(profile, options.traceId.trim(), limit);
    } else {
      rows = db.prepare(
        'SELECT * FROM lc_eval_runs WHERE profile_id = ? ORDER BY created_at_ms DESC, rowid DESC LIMIT ?'
      ).all(profile, limit);
    }
    return rows.map(rowToEval);
  }

  return {
    startTrace,
    addSpan,
    finishTrace,
    reopenTrace,
    listTraces,
    getTrace,
    deleteTrace,
    evaluateTrace,
    listEvals,
  };
}
