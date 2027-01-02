// Durable StateGraph execution for LangChain v1.0 / LangGraph wave 1:
// SQLite workflows, runs and checkpoints, conditional edges without eval,
// human-in-the-loop interrupts, time-travel rewind, middleware checks and local traces.

import { randomUUID, createHash } from 'node:crypto';
import { AppError, isPlainObject } from './checks.mjs';
import { checkProfileId, nowMs, safeJsonParse, txn, byteLength, ensureColumn } from './lc-common.mjs';
import { LANGCHAIN_SCHEMA } from './lc-schema.mjs';
import { createTracesService } from './traces.mjs';
import { createMiddlewareService, redactSensitiveValue } from './middleware.mjs';
import { createAgenticRagService } from './agentic-rag.mjs';

export const NODE_KINDS = Object.freeze(['prompt', 'tool', 'condition', 'approval', 'rag', 'transform']);
export const EDGE_OPS = Object.freeze(['eq', 'neq', 'exists', 'contains', 'gt', 'lt']);
export const RUN_STATUSES = Object.freeze([
  'running', 'waiting_approval', 'completed', 'cancelled', 'failed', 'rewound',
]);
export const MAX_STEPS_LIMIT = 50;
export const MAX_STATE_BYTES = 262144;
export const MAX_WORKFLOWS_PER_PROFILE = 50;
export const MAX_NODES = 50;
export const MAX_EDGES = 200;
export const DEFAULT_MAX_STEPS = 50;
export const DEFAULT_MAX_VISITS = 10;
export const MAX_CONFIG_BYTES = 16 * 1024;
export const MAX_LIFETIME_STEPS = 100;
export const MAX_REWINDS_PER_RUN = 10;
export const MAX_RUNS_PER_PROFILE = 100;
export const MAX_CHECKPOINTS_PER_RUN = 200;
export const MAX_RETRY_TOTAL_MS = 30000;

const NODE_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * @param {unknown} value
 * @param {string} field
 * @param {number} max
 */
function checkText(value, field, max) {
  if (typeof value !== 'string') throw new AppError(400, `${field} must be text, 1 to ${max} characters.`);
  const text = value.trim();
  if (text === '' || text.length > max) throw new AppError(400, `${field} must be text, 1 to ${max} characters.`);
  if (/[\u0000-\u001F\u007F]/.test(text)) throw new AppError(400, `${field} must not have control characters.`);
  return text;
}

/**
 * @param {unknown} value
 * @param {string} field
 */
function checkNodeId(value, field) {
  if (typeof value !== 'string' || !NODE_ID_RE.test(value)) {
    throw new AppError(400, `${field} must start with a letter and use letters, numbers, "_" or "-" (1 to 64 characters).`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} field
 */
function checkOutputKey(value, field = 'outputKey') {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 120) {
    throw new AppError(400, `${field} must be text, 1 to 120 characters.`);
  }
  if (DANGEROUS_KEYS.has(value) || /[\u0000-\u001F\u007F]/.test(value)) {
    throw new AppError(400, `${field} is not a safe state key.`);
  }
  return value;
}

/**
 * @param {Record<string, unknown>} target
 * @param {string} key
 * @param {unknown} value
 */
function safeSet(target, key, value) {
  if (DANGEROUS_KEYS.has(key)) throw new AppError(400, `State key "${key}" is not allowed.`);
  target[key] = value;
}

/**
 * @param {unknown} value
 * @param {number} [depth]
 */
function assertSafeJson(value, depth = 0) {
  if (depth > 40) throw new AppError(400, 'Value is nested too deeply.');
  if (value === null) return;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return;
  if (type === 'number') {
    if (!Number.isFinite(value)) throw new AppError(400, 'Numbers must be finite.');
    return;
  }
  if (type !== 'object') throw new AppError(400, 'Value must be plain JSON.');
  if (Array.isArray(value)) {
    for (const entry of value) assertSafeJson(entry, depth + 1);
    return;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new AppError(400, 'Value must be plain JSON.');
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) throw new AppError(400, `Key "${key}" is not allowed.`);
    assertSafeJson(value[key], depth + 1);
  }
}

/**
 * Validate and clone a plain JSON state object within MAX_STATE_BYTES.
 * @param {unknown} value
 * @param {string} field
 */
function checkStateObject(value, field) {
  if (!isPlainObject(value)) throw new AppError(400, `${field} must be an object.`);
  assertSafeJson(value);
  let json;
  try {
    json = JSON.stringify(value);
  } catch {
    throw new AppError(400, `${field} must be JSON.`);
  }
  if (byteLength(json) > MAX_STATE_BYTES) {
    throw new AppError(413, `${field} must be at most ${MAX_STATE_BYTES} bytes.`);
  }
  return JSON.parse(json);
}

/**
 * @param {unknown} state
 * @param {unknown} patch
 * @param {string} field
 */
function applyStatePatch(state, patch, field = 'statePatch') {
  const base = checkStateObject(state, 'state');
  if (patch === undefined || patch === null) return base;
  if (!isPlainObject(patch)) throw new AppError(400, `${field} must be an object.`);
  for (const key of Object.keys(patch)) {
    if (DANGEROUS_KEYS.has(key)) throw new AppError(400, `${field} cannot use the reserved key "${key}".`);
  }
  const merged = { ...base };
  for (const key of Object.keys(patch)) safeSet(merged, key, patch[key]);
  return checkStateObject(merged, 'state');
}

/**
 * @param {unknown} when
 * @returns {{ key: string, op: string, value?: unknown } | null}
 */
function validateWhen(when) {
  if (when === undefined || when === null) return null;
  if (!isPlainObject(when)) throw new AppError(400, 'edge.when must be an object with key, op and value.');
  const allowed = ['key', 'op', 'value'];
  for (const field of Object.keys(when)) {
    if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}" in edge.when. Allowed fields: ${allowed.join(', ')}.`);
  }
  const key = checkText(when.key, 'edge.when.key', 120);
  if (typeof when.op !== 'string' || !EDGE_OPS.includes(when.op)) {
    throw new AppError(400, `edge.when.op must be one of: ${EDGE_OPS.join(', ')}.`);
  }
  if (when.op === 'exists') return { key, op: when.op };
  if (!Object.hasOwn(when, 'value') || when.value === undefined) {
    throw new AppError(400, `edge.when.value is required for op "${when.op}".`);
  }
  const value = when.value;
  if (when.op === 'gt' || when.op === 'lt') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new AppError(400, `edge.when.value must be a finite number for op "${when.op}".`);
    }
    return { key, op: when.op, value };
  }
  if (when.op === 'contains') {
    if (!['string', 'number', 'boolean'].includes(typeof value)) {
      throw new AppError(400, 'edge.when.value must be text, a number or true/false for op "contains".');
    }
    return { key, op: when.op, value };
  }
  if (!(value === null || ['string', 'number', 'boolean'].includes(typeof value))) {
    throw new AppError(400, `edge.when.value must be a text, number, true/false or null for op "${when.op}".`);
  }
  return { key, op: when.op, value };
}

/**
 * Validate one node definition.
 * @param {unknown} raw
 * @param {number} index
 */
function validateNode(raw, index) {
  if (!isPlainObject(raw)) throw new AppError(400, `nodes[${index}] must be an object.`);
  const allowed = ['id', 'kind', 'config', 'requiresApproval', 'maxVisits'];
  for (const field of Object.keys(raw)) {
    if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}" in nodes[${index}].`);
  }
  const id = checkNodeId(raw.id, `nodes[${index}].id`);
  if (typeof raw.kind !== 'string' || !NODE_KINDS.includes(raw.kind)) {
    throw new AppError(400, `nodes[${index}].kind must be one of: ${NODE_KINDS.join(', ')}.`);
  }
  const config = raw.config === undefined || raw.config === null ? {} : raw.config;
  if (!isPlainObject(config)) throw new AppError(400, `nodes[${index}].config must be an object.`);
  assertSafeJson(config);
  let configJson;
  try {
    configJson = JSON.stringify(config);
  } catch {
    throw new AppError(400, `nodes[${index}].config must be JSON.`);
  }
  if (byteLength(configJson) > MAX_CONFIG_BYTES) {
    throw new AppError(400, `nodes[${index}].config must be at most 16 KB.`);
  }
  let requiresApproval = false;
  if (raw.requiresApproval !== undefined) {
    if (typeof raw.requiresApproval !== 'boolean') {
      throw new AppError(400, `nodes[${index}].requiresApproval must be true or false.`);
    }
    requiresApproval = raw.requiresApproval;
  }
  let maxVisits = DEFAULT_MAX_VISITS;
  if (raw.maxVisits !== undefined) {
    if (!Number.isInteger(raw.maxVisits) || raw.maxVisits < 1 || raw.maxVisits > MAX_STEPS_LIMIT) {
      throw new AppError(400, `nodes[${index}].maxVisits must be a whole number from 1 to ${MAX_STEPS_LIMIT}.`);
    }
    maxVisits = raw.maxVisits;
  }
  if (raw.kind === 'condition') {
    if (typeof config.key !== 'string' || config.key.trim() === '') {
      throw new AppError(400, `nodes[${index}].config.key is required for a condition node.`);
    }
    if (typeof config.op !== 'string' || !EDGE_OPS.includes(config.op)) {
      throw new AppError(400, `nodes[${index}].config.op must be one of: ${EDGE_OPS.join(', ')}.`);
    }
    validateWhen({ key: config.key, op: config.op, value: config.value });
    if (config.outputKey !== undefined) checkOutputKey(config.outputKey, `nodes[${index}].config.outputKey`);
  }
  return {
    id,
    kind: raw.kind,
    config: JSON.parse(configJson),
    requiresApproval,
    maxVisits,
  };
}

/**
 * Validate a workflow definition.
 * @param {Record<string, unknown>} input
 */
function validateWorkflowInput(input) {
  if (!isPlainObject(input)) throw new AppError(400, 'Workflow input must be an object.');
  const allowed = ['name', 'description', 'entryNode', 'nodes', 'edges', 'maxSteps'];
  for (const field of Object.keys(input)) {
    if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}". Allowed fields: ${allowed.join(', ')}.`);
  }
  const name = checkText(input.name, 'name', 120);
  let description = '';
  if (input.description !== undefined && input.description !== null) {
    if (typeof input.description !== 'string' || input.description.length > 2000) {
      throw new AppError(400, 'description must be text of at most 2000 characters.');
    }
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(input.description)) {
      throw new AppError(400, 'description must not have control characters.');
    }
    description = input.description;
  }
  if (!Array.isArray(input.nodes) || input.nodes.length < 1 || input.nodes.length > MAX_NODES) {
    throw new AppError(400, `nodes must be an array of 1 to ${MAX_NODES} nodes.`);
  }
  const nodes = input.nodes.map(validateNode);
  const ids = new Set();
  for (const node of nodes) {
    if (ids.has(node.id)) throw new AppError(400, `Node id "${node.id}" is used twice.`);
    ids.add(node.id);
  }
  if (typeof input.entryNode !== 'string' || !ids.has(input.entryNode)) {
    throw new AppError(400, 'entryNode is required and must name a node id.');
  }
  const rawEdges = input.edges === undefined || input.edges === null ? [] : input.edges;
  if (!Array.isArray(rawEdges) || rawEdges.length > MAX_EDGES) {
    throw new AppError(400, `edges must be an array of at most ${MAX_EDGES} edges.`);
  }
  const edges = rawEdges.map((raw, index) => {
    if (!isPlainObject(raw)) throw new AppError(400, `edges[${index}] must be an object.`);
    const edgeAllowed = ['from', 'to', 'when'];
    for (const field of Object.keys(raw)) {
      if (!edgeAllowed.includes(field)) throw new AppError(400, `Unknown field "${field}" in edges[${index}].`);
    }
    if (typeof raw.from !== 'string' || !ids.has(raw.from)) {
      throw new AppError(400, `edges[${index}].from must name a node id.`);
    }
    if (typeof raw.to !== 'string' || !ids.has(raw.to)) {
      throw new AppError(400, `edges[${index}].to must name a node id.`);
    }
    const when = validateWhen(raw.when);
    return when === null ? { from: raw.from, to: raw.to } : { from: raw.from, to: raw.to, when };
  });
  let maxSteps = DEFAULT_MAX_STEPS;
  if (input.maxSteps !== undefined && input.maxSteps !== null) {
    if (!Number.isInteger(input.maxSteps) || input.maxSteps < 1 || input.maxSteps > MAX_STEPS_LIMIT) {
      throw new AppError(400, `maxSteps must be a whole number from 1 to ${MAX_STEPS_LIMIT}.`);
    }
    maxSteps = input.maxSteps;
  }
  return { name, description, entryNode: input.entryNode, nodes, edges, maxSteps };
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isDangerousSegment(segment) {
  return DANGEROUS_KEYS.has(segment);
}

/**
 * Read a state value by simple key or dot-separated path.
 * @param {Record<string, unknown>} state
 * @param {string} key
 */
function getStateValue(state, key) {
  if (Object.hasOwn(state, key)) return state[key];
  const parts = key.split('.');
  /** @type {any} */
  let current = state;
  for (const part of parts) {
    if (isDangerousSegment(part)) return undefined;
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return undefined;
    if (!Object.hasOwn(current, part)) return undefined;
    current = current[part];
  }
  return current;
}

/**
 * @param {unknown} a
 * @param {unknown} b
 */
function valuesEqual(a, b) {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a === 'object' && typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Evaluate a safe structured predicate. Never uses eval or new Function.
 * @param {{ key: string, op: string, value?: unknown }} when
 * @param {Record<string, unknown>} state
 */
export function evaluatePredicate(when, state) {
  const actual = getStateValue(state, when.key);
  if (when.op === 'exists') return actual !== undefined && actual !== null;
  if (when.op === 'eq') return valuesEqual(actual, when.value);
  if (when.op === 'neq') return !valuesEqual(actual, when.value);
  if (when.op === 'contains') {
    if (typeof actual === 'string') return actual.includes(String(when.value));
    if (Array.isArray(actual)) return actual.some((entry) => valuesEqual(entry, when.value));
    return false;
  }
  if (when.op === 'gt' || when.op === 'lt') {
    if (actual === null || actual === undefined || typeof actual === 'boolean') return false;
    const number = typeof actual === 'number' ? actual : Number(actual);
    if (!Number.isFinite(number)) return false;
    return when.op === 'gt' ? number > when.value : number < when.value;
  }
  return false;
}

/**
 * Choose the next node id from outgoing edges. Edges are checked in order; the first
 * unconditional edge or matching predicate wins. Returns null for a terminal node.
 * @param {{ edges: Array<{ from: string, to: string, when?: { key: string, op: string, value?: unknown } }> }} workflow
 * @param {string} nodeId
 * @param {Record<string, unknown>} state
 */
export function selectNextNode(workflow, nodeId, state) {
  for (const edge of workflow.edges) {
    if (edge.from !== nodeId) continue;
    if (edge.when === undefined || edge.when === null || evaluatePredicate(edge.when, state)) {
      return edge.to;
    }
  }
  return null;
}

/**
 * Replace {{key}} placeholders with state values.
 * @param {string} template
 * @param {Record<string, unknown>} state
 */
function interpolate(template, state) {
  return template.replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (match, rawKey) => {
    const value = getStateValue(state, rawKey);
    if (value === undefined || value === null) return '';
    if (typeof value === 'object') {
      try {
        return JSON.stringify(value);
      } catch {
        return '';
      }
    }
    return String(value);
  });
}

/**
 * Apply interpolation to strings inside a JSON-like value.
 * @param {unknown} value
 * @param {Record<string, unknown>} state
 */
function interpolateValue(value, state) {
  if (typeof value === 'string') return interpolate(value, state);
  if (Array.isArray(value)) return value.map((entry) => interpolateValue(entry, state));
  if (isPlainObject(value)) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const key of Object.keys(value)) safeSet(out, key, interpolateValue(value[key], state));
    return out;
  }
  return value;
}

/**
 * @param {any} row
 */
function rowToWorkflow(row) {
  return {
    id: row.id,
    profileId: row.profile_id,
    name: row.name,
    description: row.description,
    entryNode: row.entry_node,
    nodes: safeJsonParse(row.nodes_json, []),
    edges: safeJsonParse(row.edges_json, []),
    maxSteps: row.max_steps,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

/**
 * @param {any} row
 */
function rowToRun(row) {
  return {
    id: row.id,
    profileId: row.profile_id,
    workflowId: row.workflow_id,
    status: row.status,
    entryNode: row.entry_node,
    currentNodeId: row.current_node_id ?? null,
    pendingNodeId: row.pending_node_id ?? null,
    interruptPayload: safeJsonParse(row.interrupt_payload_json, null),
    state: safeJsonParse(row.state_json, {}),
    stepCount: row.step_count,
    rewindCount: row.rewind_count ?? 0,
    traceId: row.trace_id ?? null,
    error: row.error ?? null,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
    finishedAtMs: row.finished_at_ms ?? null,
  };
}

/**
 * @param {any} row
 */
function rowToCheckpoint(row) {
  return {
    id: row.id,
    runId: row.run_id,
    profileId: row.profile_id,
    stepIndex: row.step_index,
    nodeId: row.node_id,
    state: safeJsonParse(row.state_json, {}),
    status: row.status,
    createdAtMs: row.created_at_ms,
  };
}

/**
 * @param {unknown} executor
 */
function checkExecutor(executor) {
  if (executor === undefined || executor === null) return;
  if (typeof executor === 'function' || isPlainObject(executor)) return;
  throw new AppError(400, 'executor must be a function or an object with tools, nodes, execute or runNode.');
}

/**
 * @param {number} ms
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Deterministic JSON with sorted object keys, for tool call fingerprints.
 * @param {unknown} value
 * @returns {unknown}
 */
function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isPlainObject(value)) {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
    return out;
  }
  return value;
}

/**
 * @param {string} toolName
 * @param {unknown} args
 * @returns {string}
 */
function toolCallFingerprint(toolName, args) {
  return createHash('sha256').update(JSON.stringify(canonicalize({ toolName, args })), 'utf8').digest('hex');
}

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, traces?: any, middleware?: any, rag?: any }} deps
 */
export function createWorkflowsService(deps = {}) {
  const store = deps.store;
  if (!store || !store.db) throw new AppError(500, 'createWorkflowsService needs a store.');
  const db = store.db;
  db.exec(LANGCHAIN_SCHEMA);
  ensureColumn(db, 'lc_workflow_runs', 'rewind_count', 'INTEGER NOT NULL DEFAULT 0');
  const traces = deps.traces ?? createTracesService({ store });
  const middleware = deps.middleware ?? createMiddlewareService({ store });
  const rag = deps.rag ?? createAgenticRagService({ store });
  const signal = deps.signal ?? null;
  const retryDeadlineMs = Number.isFinite(deps.maxRetryTotalMs) && deps.maxRetryTotalMs > 0
    ? Math.min(deps.maxRetryTotalMs, MAX_RETRY_TOTAL_MS)
    : MAX_RETRY_TOTAL_MS;

  /**
   * @param {string} profile
   */
  function countWorkflows(profile) {
    const row = db.prepare('SELECT COUNT(*) AS n FROM lc_workflows WHERE profile_id = ?').get(profile);
    return row ? row.n : 0;
  }

  /**
   * @param {string} profile
   * @param {unknown} id
   */
  function requireWorkflow(profile, id) {
    if (typeof id !== 'string' || id.trim() === '') throw new AppError(400, 'workflowId is required.');
    const row = db.prepare('SELECT * FROM lc_workflows WHERE id = ? AND profile_id = ?').get(id.trim(), profile);
    if (!row) throw new AppError(404, 'Workflow not found.');
    return rowToWorkflow(row);
  }

  /**
   * @param {unknown} profileId
   * @param {Record<string, unknown>} input
   */
  function createWorkflow(profileId, input) {
    const profile = checkProfileId(profileId);
    const data = validateWorkflowInput(input);
    const at = nowMs();
    return txn(db, () => {
      if (countWorkflows(profile) >= MAX_WORKFLOWS_PER_PROFILE) {
        throw new AppError(409, `A profile can have at most ${MAX_WORKFLOWS_PER_PROFILE} workflows.`);
      }
      const duplicate = db.prepare('SELECT id FROM lc_workflows WHERE profile_id = ? AND name = ?').get(profile, data.name);
      if (duplicate) throw new AppError(409, `A workflow named "${data.name}" already exists.`);
      const id = randomUUID();
      db.prepare(
        `INSERT INTO lc_workflows
           (id, profile_id, name, description, entry_node, nodes_json, edges_json, max_steps, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id, profile, data.name, data.description, data.entryNode,
        JSON.stringify(data.nodes), JSON.stringify(data.edges), data.maxSteps, at, at
      );
      const row = db.prepare('SELECT * FROM lc_workflows WHERE id = ? AND profile_id = ?').get(id, profile);
      return rowToWorkflow(row);
    });
  }

  /**
   * @param {unknown} profileId
   */
  function listWorkflows(profileId) {
    const profile = checkProfileId(profileId);
    const rows = db.prepare(
      'SELECT * FROM lc_workflows WHERE profile_id = ? ORDER BY updated_at_ms DESC, rowid DESC'
    ).all(profile);
    return rows.map(rowToWorkflow);
  }

  /**
   * @param {unknown} profileId
   * @param {unknown} id
   */
  function getWorkflow(profileId, id) {
    const profile = checkProfileId(profileId);
    return requireWorkflow(profile, id);
  }

  /**
   * @param {unknown} profileId
   * @param {unknown} id
   */
  function deleteWorkflow(profileId, id) {
    const profile = checkProfileId(profileId);
    const workflow = requireWorkflow(profile, id);
    txn(db, () => {
      const running = db.prepare(
        'SELECT id FROM lc_workflow_runs WHERE workflow_id = ? AND profile_id = ? AND status = ? LIMIT 1'
      ).get(workflow.id, profile, 'running');
      if (running) throw new AppError(409, 'Cannot delete a workflow while a run is running.');
      const runRows = db.prepare('SELECT id FROM lc_workflow_runs WHERE workflow_id = ? AND profile_id = ?').all(workflow.id, profile);
      const deleteCheckpoints = db.prepare('DELETE FROM lc_workflow_checkpoints WHERE run_id = ? AND profile_id = ?');
      for (const run of runRows) deleteCheckpoints.run(run.id, profile);
      db.prepare('DELETE FROM lc_workflow_runs WHERE workflow_id = ? AND profile_id = ?').run(workflow.id, profile);
      db.prepare('DELETE FROM lc_workflows WHERE id = ? AND profile_id = ?').run(workflow.id, profile);
    });
    return { ok: true, id: workflow.id };
  }

  /**
   * @param {string} profile
   * @param {unknown} runId
   */
  function requireRunRow(profile, runId) {
    if (typeof runId !== 'string' || runId.trim() === '') throw new AppError(400, 'runId is required.');
    const row = db.prepare('SELECT * FROM lc_workflow_runs WHERE id = ? AND profile_id = ?').get(runId.trim(), profile);
    if (!row) throw new AppError(404, 'Workflow run not found.');
    return row;
  }

  /**
   * @param {any} run
   */
  function saveRunRow(run) {
    db.prepare(
      `UPDATE lc_workflow_runs
       SET status = ?, current_node_id = ?, pending_node_id = ?, interrupt_payload_json = ?,
           state_json = ?, step_count = ?, trace_id = ?, error = ?, updated_at_ms = ?, finished_at_ms = ?
       WHERE id = ? AND profile_id = ?`
    ).run(
      run.status,
      run.currentNodeId ?? null,
      run.pendingNodeId ?? null,
      run.interruptPayload === null || run.interruptPayload === undefined ? null : JSON.stringify(run.interruptPayload),
      JSON.stringify(run.state),
      run.stepCount,
      run.traceId ?? null,
      run.error ?? null,
      run.updatedAtMs,
      run.finishedAtMs ?? null,
      run.id,
      run.profileId
    );
  }

  /**
   * @param {string} profile
   * @param {string} runId
   */
  function checkpointsForRun(profile, runId) {
    return db.prepare(
      'SELECT * FROM lc_workflow_checkpoints WHERE profile_id = ? AND run_id = ? ORDER BY step_index ASC, rowid ASC'
    ).all(profile, runId).map(rowToCheckpoint);
  }

  /**
   * @param {any} run
   * @param {string} nodeId
   * @param {Record<string, unknown>} state
   * @param {string} status
   */
  function addCheckpoint(run, nodeId, state, status) {
    const countRow = db.prepare(
      'SELECT COUNT(*) AS n FROM lc_workflow_checkpoints WHERE run_id = ? AND profile_id = ?'
    ).get(run.id, run.profileId);
    if ((countRow ? countRow.n : 0) >= MAX_CHECKPOINTS_PER_RUN) {
      throw new AppError(409, `A run can have at most ${MAX_CHECKPOINTS_PER_RUN} checkpoints.`);
    }
    const nextRow = db.prepare(
      'SELECT COALESCE(MAX(step_index), -1) AS max_step FROM lc_workflow_checkpoints WHERE run_id = ? AND profile_id = ?'
    ).get(run.id, run.profileId);
    const stepIndex = (nextRow ? nextRow.max_step : -1) + 1;
    const id = randomUUID();
    const at = nowMs();
    db.prepare(
      `INSERT INTO lc_workflow_checkpoints
         (id, run_id, profile_id, step_index, node_id, state_json, status, created_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, run.id, run.profileId, stepIndex, nodeId, JSON.stringify(state), status, at);
    return { id, runId: run.id, profileId: run.profileId, stepIndex, nodeId, state, status, createdAtMs: at };
  }

  /**
   * Count completed checkpoints after the last rewind for cycle caps.
   * @param {string} profile
   * @param {string} runId
   */
  function computeVisits(profile, runId) {
    const checkpoints = checkpointsForRun(profile, runId);
    // Count completed visits for the whole run (including before a rewind). The
    // lifetime step and rewind caps bound the total work; visits are not reset.
    /** @type {Map<string, number>} */
    const visits = new Map();
    for (const checkpoint of checkpoints) {
      if (checkpoint.status !== 'completed') continue;
      visits.set(checkpoint.nodeId, (visits.get(checkpoint.nodeId) ?? 0) + 1);
    }
    return visits;
  }

  /**
   * @param {any} workflow
   * @param {string} nodeId
   */
  function findNode(workflow, nodeId) {
    return workflow.nodes.find((node) => node.id === nodeId) ?? null;
  }

  /**
   * @param {any} node
   */
  function toolNameFor(node) {
    const config = node.config ?? {};
    if (typeof config.toolName === 'string' && config.toolName !== '') return config.toolName;
    if (typeof config.tool === 'string' && config.tool !== '') return config.tool;
    return node.id;
  }

  /**
   * Resolve the tool name and interpolated arguments of a tool node.
   * @param {any} node
   * @param {Record<string, unknown>} state
   */
  function resolveToolCall(node, state) {
    const config = node.config ?? {};
    const toolName = toolNameFor(node);
    const rawArgs = config.args === undefined || config.args === null ? {} : interpolateValue(config.args, state);
    if (!isPlainObject(rawArgs)) throw new AppError(400, `Tool node "${node.id}" config.args must be an object.`);
    return { toolName, rawArgs };
  }

  /**
   * Build the approval snapshot for a tool call.
   * @param {string} toolName
   * @param {unknown} args
   */
  function buildApprovalSnapshot(toolName, args) {
    const sanitized = redactSensitiveValue(args);
    return { toolName, args: sanitized, toolCallHash: toolCallFingerprint(toolName, sanitized) };
  }

  /**
   * @param {any} node
   */
  function nodeCost(node) {
    const config = node.config ?? {};
    const raw = config.estimatedCostUsd ?? config.costUsd ?? 0;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return 0;
    return raw;
  }

  /**
   * @param {string | null} traceId
   * @param {string} profile
   * @param {Record<string, unknown>} span
   */
  function addTraceSpan(traceId, profile, span) {
    if (!traceId) return;
    traces.addSpan(profile, traceId, span);
  }

  /**
   * Call the caller-supplied executor for a tool node.
   * @param {any} executor
   * @param {Record<string, any>} context
   */
  async function callToolExecutor(executor, context) {
    const { node, toolName, args, state, profileId, workflowId, runId, stepIndex } = context;
    if (typeof executor === 'function') {
      return executor(node, context);
    }
    if (isPlainObject(executor)) {
      if (isPlainObject(executor.tools) && typeof executor.tools[toolName] === 'function') {
        return executor.tools[toolName](args, context);
      }
      if (isPlainObject(executor.nodes) && typeof executor.nodes[node.id] === 'function') {
        return executor.nodes[node.id](node, context);
      }
      if (typeof executor[toolName] === 'function') {
        return executor[toolName](args, context);
      }
      if (typeof executor[node.id] === 'function') {
        return executor[node.id](node, context);
      }
      if (typeof executor.execute === 'function') {
        return executor.execute(node, context);
      }
      if (typeof executor.runNode === 'function') {
        return executor.runNode(node, context);
      }
    }
    throw new AppError(400, `No executor handler for tool "${toolName}" in node "${node.id}".`);
  }

  /**
   * Run one node body and return the next state or an interrupt request.
   * @param {Record<string, any>} params
   */
  async function executeNodeBody(params) {
    const { profileId, workflow, run, node, state, executor, approved, note, approvalSnapshot } = params;
    const config = node.config ?? {};
    /** @type {Record<string, unknown>} */
    const nextState = JSON.parse(JSON.stringify(state));

    if (node.kind === 'prompt') {
      const template = config.template ?? config.prompt ?? config.text ?? '';
      if (typeof template !== 'string') throw new AppError(400, `Node "${node.id}" template must be text.`);
      const rendered = interpolate(template, nextState);
      const outputKey = checkOutputKey(config.outputKey === undefined ? 'output' : config.outputKey, 'config.outputKey');
      safeSet(nextState, outputKey, rendered);
      return { state: nextState, output: { [outputKey]: rendered } };
    }

    if (node.kind === 'transform') {
      const output = {};
      if (Array.isArray(config.remove)) {
        for (const key of config.remove) {
          if (typeof key !== 'string' || key === '') throw new AppError(400, `Node "${node.id}" config.remove must list state keys.`);
          if (DANGEROUS_KEYS.has(key)) throw new AppError(400, `Node "${node.id}" cannot remove the reserved key "${key}".`);
          delete nextState[key];
        }
      }
      if (config.template !== undefined) {
        if (typeof config.template !== 'string') throw new AppError(400, `Node "${node.id}" config.template must be text.`);
        const rendered = interpolate(config.template, nextState);
        const outputKey = checkOutputKey(config.outputKey === undefined ? 'output' : config.outputKey, 'config.outputKey');
        safeSet(nextState, outputKey, rendered);
        output[outputKey] = rendered;
      }
      const mapping = config.mapping ?? config.set;
      if (mapping !== undefined) {
        if (!isPlainObject(mapping)) throw new AppError(400, `Node "${node.id}" config.mapping must be an object.`);
        for (const key of Object.keys(mapping)) {
          if (DANGEROUS_KEYS.has(key)) throw new AppError(400, `Node "${node.id}" cannot set the reserved key "${key}".`);
          const value = interpolateValue(mapping[key], nextState);
          safeSet(nextState, checkOutputKey(key, 'config.mapping key'), value);
          output[key] = value;
        }
      }
      return { state: nextState, output };
    }

    if (node.kind === 'condition') {
      if (typeof config.key !== 'string' || config.key.trim() === ''
        || typeof config.op !== 'string' || !EDGE_OPS.includes(config.op)) {
        throw new AppError(400, `Condition node "${node.id}" needs config.key and a valid config.op.`);
      }
      const when = validateWhen({ key: config.key, op: config.op, value: config.value });
      if (when === null) throw new AppError(400, `Condition node "${node.id}" has an invalid config.`);
      const result = evaluatePredicate(when, nextState);
      const outputKey = checkOutputKey(config.outputKey === undefined ? 'conditionResult' : config.outputKey, 'config.outputKey');
      safeSet(nextState, outputKey, result);
      return { state: nextState, output: { conditionResult: result, [outputKey]: result } };
    }

    if (node.kind === 'approval') {
      const outputKey = checkOutputKey(config.outputKey === undefined ? 'approvalApproved' : config.outputKey, 'config.outputKey');
      safeSet(nextState, outputKey, true);
      if (note !== undefined && note !== null) {
        const noteKey = checkOutputKey(config.noteKey === undefined ? 'approvalNote' : config.noteKey, 'config.noteKey');
        safeSet(nextState, noteKey, note);
      }
      safeSet(nextState, 'approval', { nodeId: node.id, approved: true, note: note ?? null });
      return { state: nextState, output: { [outputKey]: true, note: note ?? null } };
    }

    if (node.kind === 'rag') {
      let query;
      if (typeof config.query === 'string') query = interpolate(config.query, nextState);
      else if (typeof config.queryKey === 'string') {
        const value = getStateValue(nextState, config.queryKey);
        query = typeof value === 'string' ? value : '';
      } else if (typeof nextState.query === 'string') query = nextState.query;
      if (typeof query !== 'string' || query.trim() === '') {
        throw new AppError(400, `RAG node "${node.id}" needs a query from config.query, config.queryKey or state.query.`);
      }
      const retrieveInput = { query };
      if (config.topK !== undefined) retrieveInput.topK = config.topK;
      if (config.sourceTypes !== undefined) retrieveInput.sourceTypes = config.sourceTypes;
      const results = rag.retrieve(profileId, retrieveInput);
      const outputKey = checkOutputKey(config.outputKey === undefined ? 'ragResults' : config.outputKey, 'config.outputKey');
      safeSet(nextState, outputKey, results);
      safeSet(nextState, 'ragCitations', results.map((entry) => ({
        docId: entry.docId, title: entry.title, chunkIndex: entry.chunkIndex, score: entry.score, grade: entry.grade,
      })));
      return { state: nextState, output: { [outputKey]: results }, citationCount: results.length };
    }

    if (node.kind === 'tool') {
      const { toolName, rawArgs } = resolveToolCall(node, nextState);
      const estimatedCostUsd = nodeCost(node);
      const decision = middleware.evaluateBeforeTool(profileId, { toolName, args: rawArgs, estimatedCostUsd });
      if (decision.decision === 'deny') throw new AppError(403, decision.reason);
      const args = decision.sanitizedArgs;
      const currentFingerprint = toolCallFingerprint(toolName, args);
      const snapshotMatches = approvalSnapshot !== null && approvalSnapshot !== undefined
        && approvalSnapshot.toolName === toolName
        && approvalSnapshot.toolCallHash === currentFingerprint;
      if (!approved && decision.decision === 'require_approval') {
        const message = typeof config.message === 'string' && config.message.trim() !== ''
          ? config.message.trim()
          : `Tool "${toolName}" requires approval.`;
        return {
          interrupt: {
            nodeId: node.id,
            kind: 'tool',
            toolName,
            args,
            toolCallHash: currentFingerprint,
            requiresApproval: true,
            message,
            reason: decision.reason,
            matchedRules: decision.matchedRules,
          },
          toolName,
          toolArgs: redactSensitiveValue(rawArgs),
        };
      }
      if (approved && !snapshotMatches) {
        const message = `Tool arguments for "${toolName}" changed after approval; approve the new call.`;
        return {
          interrupt: {
            nodeId: node.id,
            kind: 'tool',
            toolName,
            args,
            toolCallHash: currentFingerprint,
            requiresApproval: true,
            message,
            reason: 'approved_arguments_changed',
            matchedRules: decision.matchedRules,
          },
          toolName,
          toolArgs: redactSensitiveValue(rawArgs),
        };
      }
      let result;
      if (executor === undefined || executor === null) {
        result = { toolName, args, executed: false };
      } else {
        let attempt = 1;
        const retryStartedAt = Date.now();
        for (;;) {
          if (signal && signal.aborted) throw new AppError(503, 'Workflow run was aborted.');
          try {
            result = await callToolExecutor(executor, {
              node,
              toolName,
              args,
              state: nextState,
              config,
              profileId,
              workflowId: workflow.id,
              runId: run.id,
              stepIndex: run.stepCount + 1,
            });
            break;
          } catch (err) {
            if (signal && signal.aborted) throw new AppError(503, 'Workflow run was aborted.');
            const rawCode = err && (err.code ?? err.name);
            const errorCode = typeof rawCode === 'string' && rawCode !== '' ? rawCode : 'ERROR';
            const retry = middleware.evaluateRetry(profileId, {
              toolName,
              attempt,
              errorCode,
              idempotent: config.idempotent === true,
            });
            if (!retry.retry) throw err;
            const delayMs = Math.max(0, retry.delayMs);
            const elapsed = Date.now() - retryStartedAt;
            if (elapsed + delayMs >= retryDeadlineMs) {
              throw new AppError(504, `Tool "${toolName}" exceeded the retry deadline of ${retryDeadlineMs} ms.`);
            }
            if (delayMs > 0) await sleep(delayMs);
            attempt += 1;
            if (Date.now() - retryStartedAt >= retryDeadlineMs) {
              throw new AppError(504, `Tool "${toolName}" exceeded the retry deadline of ${retryDeadlineMs} ms.`);
            }
          }
        }
      }
      const outputKey = config.outputKey === undefined ? null : checkOutputKey(config.outputKey, 'config.outputKey');
      if (outputKey !== null) {
        safeSet(nextState, outputKey, result);
        return { state: nextState, output: { [outputKey]: result }, toolName, toolArgs: args };
      }
      if (isPlainObject(result)) {
        for (const key of Object.keys(result)) {
          if (DANGEROUS_KEYS.has(key)) continue;
          safeSet(nextState, key, result[key]);
        }
        return { state: nextState, output: result, toolName, toolArgs: args };
      }
      const output = { result: result === undefined ? null : result };
      safeSet(nextState, 'toolResult', output.result);
      return { state: nextState, output, toolName, toolArgs: args };
    }

    throw new AppError(400, `Node "${node.id}" has an unknown kind.`);
  }

  /**
   * @param {string} profile
   * @param {string | null} traceId
   * @param {any} run
   * @param {string} status
   * @param {{ error?: string }} [extra]
   */
  function finishTraceForRun(profile, traceId, run, status, extra = {}) {
    if (!traceId) return;
    const output = { state: run.state, status };
    if (extra.error !== undefined) output.error = extra.error;
    traces.finishTrace(profile, traceId, {
      status,
      output,
      summary: {
        workflowId: run.workflowId,
        runId: run.id,
        status,
        stepCount: run.stepCount,
        error: extra.error ?? null,
      },
    });
  }

  /**
   * @param {any} run
   * @param {string | null} traceId
   * @param {string} profile
   */
  function completeRun(run, traceId, profile) {
    run.status = 'completed';
    run.error = null;
    run.pendingNodeId = null;
    run.interruptPayload = null;
    run.currentNodeId = run.currentNodeId ?? run.entryNode;
    const at = nowMs();
    run.updatedAtMs = at;
    run.finishedAtMs = at;
    saveRunRow(run);
    finishTraceForRun(profile, traceId, run, 'completed');
  }

  /**
   * @param {string} profile
   * @param {any} workflow
   * @param {any} run
   * @param {string} startNodeId
   * @param {{ executor?: any, approvedNodeId?: string | null, note?: string | null }} options
   */
  function failRunWithCheckpoint(profile, traceId, run, nodeId, message) {
    run.status = 'failed';
    run.error = message;
    run.currentNodeId = nodeId;
    run.pendingNodeId = null;
    run.interruptPayload = null;
    run.updatedAtMs = nowMs();
    run.finishedAtMs = run.updatedAtMs;
    saveRunRow(run);
    try {
      addCheckpoint(run, nodeId, run.state, 'failed');
    } catch {
      // The failure checkpoint is best effort, for example if the run was removed.
    }
    try {
      finishTraceForRun(profile, traceId, run, 'failed', { error: message });
    } catch {
      // The trace is best effort on failure.
    }
  }

  async function runLoop(profile, workflow, run, startNodeId, options = {}) {
    const executor = options.executor;
    const traceId = run.traceId ?? null;
    let approvedPending = options.approvedNodeId ?? null;
    let approvedSnapshot = options.approvalSnapshot ?? null;
    const note = options.note ?? null;
    const visits = computeVisits(profile, run.id);
    const nodeById = new Map(workflow.nodes.map((node) => [node.id, node]));
    let nodeId = startNodeId;
    let steps = 0;

    while (nodeId !== null) {
      const node = nodeById.get(nodeId);
      if (!node) {
        run.status = 'failed';
        run.error = `Node "${nodeId}" is not in this workflow.`;
        run.updatedAtMs = nowMs();
        run.finishedAtMs = run.updatedAtMs;
        saveRunRow(run);
        finishTraceForRun(profile, traceId, run, 'failed', { error: run.error });
        return;
      }
      if (run.stepCount >= MAX_LIFETIME_STEPS) {
        failRunWithCheckpoint(profile, traceId, run, node.id, `Run exceeded the lifetime step cap (${MAX_LIFETIME_STEPS}).`);
        return;
      }
      steps += 1;
      if (steps > workflow.maxSteps) {
        failRunWithCheckpoint(profile, traceId, run, node.id, `Workflow exceeded maxSteps (${workflow.maxSteps}).`);
        return;
      }
      const nextVisits = (visits.get(node.id) ?? 0) + 1;
      if (nextVisits > node.maxVisits) {
        failRunWithCheckpoint(profile, traceId, run, node.id, `Node "${node.id}" exceeded maxVisits (${node.maxVisits}).`);
        return;
      }
      const isApprovedNow = approvedPending === node.id;
      const currentApprovalSnapshot = isApprovedNow ? approvedSnapshot : null;
      if (approvedPending === node.id) {
        approvedPending = null;
        approvedSnapshot = null;
      }
      const stateBefore = JSON.parse(JSON.stringify(run.state));
      const startedAt = nowMs();

      if ((node.kind === 'approval' || node.requiresApproval === true) && !isApprovedNow) {
        const config = node.config ?? {};
        const message = typeof config.message === 'string' && config.message.trim() !== ''
          ? config.message.trim()
          : `Approval is required before node "${node.id}" runs.`;
        let nodeSnapshot = null;
        if (node.kind === 'tool') {
          try {
            const resolved = resolveToolCall(node, run.state);
            nodeSnapshot = buildApprovalSnapshot(resolved.toolName, resolved.rawArgs);
          } catch (err) {
            const text = err instanceof AppError ? err.message : 'Node failed.';
            failRunWithCheckpoint(profile, traceId, run, node.id, text);
            return;
          }
        }
        const payload = {
          nodeId: node.id,
          kind: node.kind,
          requiresApproval: true,
          message,
          config: redactSensitiveValue(config),
        };
        if (nodeSnapshot !== null) {
          payload.toolName = nodeSnapshot.toolName;
          payload.args = nodeSnapshot.args;
          payload.toolCallHash = nodeSnapshot.toolCallHash;
        }
        run.status = 'waiting_approval';
        run.pendingNodeId = node.id;
        run.interruptPayload = payload;
        run.currentNodeId = node.id;
        run.error = null;
        run.updatedAtMs = nowMs();
        saveRunRow(run);
        addCheckpoint(run, node.id, run.state, 'waiting_approval');
        addTraceSpan(traceId, profile, {
          name: node.id,
          kind: node.kind === 'tool' ? 'tool' : 'node',
          status: 'waiting_approval',
          input: { nodeId: node.id, state: stateBefore },
          output: payload,
          metadata: { nodeId: node.id, nodeKind: node.kind, toolName: node.kind === 'tool' ? toolNameFor(node) : undefined },
          durationMs: 0,
          costUsd: nodeCost(node),
        });
        return;
      }

      try {
        const result = await executeNodeBody({
          profileId: profile,
          workflow,
          run,
          node,
          state: run.state,
          executor,
          approved: isApprovedNow,
          approvalSnapshot: currentApprovalSnapshot,
          note,
        });
        if (result && result.interrupt) {
          run.status = 'waiting_approval';
          run.pendingNodeId = node.id;
          run.interruptPayload = result.interrupt;
          run.currentNodeId = node.id;
          run.error = null;
          run.updatedAtMs = nowMs();
          saveRunRow(run);
          addCheckpoint(run, node.id, run.state, 'waiting_approval');
          /** @type {Record<string, unknown>} */
          const waitInput = { nodeId: node.id, state: stateBefore };
          if (result.toolArgs !== undefined) waitInput.args = result.toolArgs;
          addTraceSpan(traceId, profile, {
            name: node.id,
            kind: 'tool',
            status: 'waiting_approval',
            input: waitInput,
            output: result.interrupt,
            metadata: { nodeId: node.id, nodeKind: node.kind, toolName: result.toolName ?? toolNameFor(node) },
            durationMs: nowMs() - startedAt,
            costUsd: nodeCost(node),
          });
          return;
        }
        const checkedState = checkStateObject(result.state, 'state');
        run.state = checkedState;
        visits.set(node.id, nextVisits);
        run.stepCount += 1;
        run.currentNodeId = node.id;
        run.updatedAtMs = nowMs();
        saveRunRow(run);
        addCheckpoint(run, node.id, run.state, 'completed');
        /** @type {Record<string, unknown>} */
        const metadata = { nodeId: node.id, nodeKind: node.kind };
        if (result.toolName !== undefined) metadata.toolName = result.toolName;
        if (result.citationCount !== undefined) metadata.citationCount = result.citationCount;
        /** @type {Record<string, unknown>} */
        const spanInput = { nodeId: node.id, state: stateBefore };
        if (result.toolArgs !== undefined) spanInput.args = result.toolArgs;
        addTraceSpan(traceId, profile, {
          name: node.id,
          kind: node.kind === 'tool' ? 'tool' : (node.kind === 'rag' ? 'rag' : 'node'),
          status: 'ok',
          input: spanInput,
          output: result.output ?? { state: run.state },
          metadata,
          durationMs: nowMs() - startedAt,
          costUsd: nodeCost(node),
        });
        const nextNode = selectNextNode(workflow, node.id, run.state);
        if (nextNode === null) {
          completeRun(run, traceId, profile);
          return;
        }
        nodeId = nextNode;
      } catch (err) {
        const message = err instanceof AppError
          ? err.message
          : (err && typeof err.message === 'string' && err.message !== '' ? err.message : 'Node failed.');
        run.status = 'failed';
        run.error = message;
        run.currentNodeId = node.id;
        run.pendingNodeId = null;
        run.interruptPayload = null;
        run.updatedAtMs = nowMs();
        run.finishedAtMs = run.updatedAtMs;
        saveRunRow(run);
        try {
          addCheckpoint(run, node.id, run.state, 'failed');
        } catch {
          // The failure checkpoint is best effort, for example if the run was removed.
        }
        try {
          const failMeta = { nodeId: node.id, nodeKind: node.kind };
          if (node.kind === 'tool') failMeta.toolName = toolNameFor(node);
          addTraceSpan(traceId, profile, {
            name: node.id,
            kind: node.kind === 'tool' ? 'tool' : 'node',
            status: 'error',
            input: { nodeId: node.id, state: stateBefore },
            output: { error: message },
            metadata: failMeta,
            durationMs: nowMs() - startedAt,
            costUsd: nodeCost(node),
          });
        } catch {
          // The trace is best effort on failure.
        }
        try {
          finishTraceForRun(profile, traceId, run, 'failed', { error: message });
        } catch {
          // The trace is best effort on failure.
        }
        return;
      }
    }
    completeRun(run, traceId, profile);
  }

  /**
   * @param {unknown} profileId
   * @param {unknown} runId
   */
  function getRun(profileId, runId) {
    const profile = checkProfileId(profileId);
    const row = requireRunRow(profile, runId);
    const run = rowToRun(row);
    return { ...run, checkpoints: checkpointsForRun(profile, run.id) };
  }

  /**
   * @param {unknown} profileId
   * @param {{ workflowId?: unknown, limit?: unknown, offset?: unknown }} [options]
   */
  function listRuns(profileId, options = {}) {
    const profile = checkProfileId(profileId);
    if (!isPlainObject(options)) throw new AppError(400, 'Run list options must be an object.');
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
    let rows;
    const workflowId = options.workflowId === undefined || options.workflowId === null
      ? null
      : checkText(options.workflowId, 'workflowId', 80);
    if (workflowId !== null) {
      rows = db.prepare(
        `SELECT * FROM lc_workflow_runs WHERE profile_id = ? AND workflow_id = ?
         ORDER BY created_at_ms DESC, rowid DESC LIMIT ? OFFSET ?`
      ).all(profile, workflowId, limit, offset);
    } else {
      rows = db.prepare(
        'SELECT * FROM lc_workflow_runs WHERE profile_id = ? ORDER BY created_at_ms DESC, rowid DESC LIMIT ? OFFSET ?'
      ).all(profile, limit, offset);
    }
    return rows.map(rowToRun);
  }

  /**
   * Start a workflow run, saving a checkpoint after every node.
   * @param {unknown} profileId
   * @param {unknown} workflowId
   * @param {Record<string, unknown>} [initialState]
   * @param {any} [executor]
   */
  /**
   * Prune old finished runs of a profile to make room for a new run.
   * @param {string} profile
   */
  function pruneRunsForNew(profile) {
    const countRow = db.prepare('SELECT COUNT(*) AS n FROM lc_workflow_runs WHERE profile_id = ?').get(profile);
    const excess = (countRow ? countRow.n : 0) - (MAX_RUNS_PER_PROFILE - 1);
    if (excess <= 0) return;
    const stale = db.prepare(
      `SELECT id FROM lc_workflow_runs
       WHERE profile_id = ? AND status NOT IN ('running', 'waiting_approval')
       ORDER BY created_at_ms ASC, rowid ASC LIMIT ?`
    ).all(profile, excess);
    if (stale.length < excess) {
      throw new AppError(409, `A profile can have at most ${MAX_RUNS_PER_PROFILE} workflow runs.`);
    }
    const deleteCheckpoints = db.prepare('DELETE FROM lc_workflow_checkpoints WHERE run_id = ? AND profile_id = ?');
    const deleteRun = db.prepare('DELETE FROM lc_workflow_runs WHERE id = ? AND profile_id = ?');
    for (const row of stale) {
      deleteCheckpoints.run(row.id, profile);
      deleteRun.run(row.id, profile);
    }
  }

  async function startRun(profileId, workflowId, initialState = {}, executor) {
    const profile = checkProfileId(profileId);
    const workflow = requireWorkflow(profile, workflowId);
    const state = checkStateObject(initialState === undefined || initialState === null ? {} : initialState, 'initialState');
    checkExecutor(executor);
    txn(db, () => pruneRunsForNew(profile));
    const runId = randomUUID();
    const at = nowMs();
    const trace = traces.startTrace(profile, {
      name: `workflow:${workflow.name}`,
      kind: 'workflow',
      input: { workflowId: workflow.id, initialState: state },
      metadata: { workflowId: workflow.id, entryNode: workflow.entryNode },
      runId,
    });
    /** @type {any} */
    const run = {
      id: runId,
      profileId: profile,
      workflowId: workflow.id,
      status: 'running',
      entryNode: workflow.entryNode,
      currentNodeId: null,
      pendingNodeId: null,
      interruptPayload: null,
      state,
      stepCount: 0,
      rewindCount: 0,
      traceId: trace.id,
      error: null,
      createdAtMs: at,
      updatedAtMs: at,
      finishedAtMs: null,
    };
    db.prepare(
      `INSERT INTO lc_workflow_runs
         (id, workflow_id, profile_id, status, entry_node, current_node_id, pending_node_id,
          interrupt_payload_json, state_json, step_count, trace_id, error, created_at_ms, updated_at_ms, finished_at_ms)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?, 0, ?, NULL, ?, ?, NULL)`
    ).run(run.id, run.workflowId, profile, run.status, run.entryNode, JSON.stringify(run.state), run.traceId, at, at);
    await runLoop(profile, workflow, run, workflow.entryNode, { executor });
    return getRun(profile, runId);
  }

  /**
   * Resume a waiting run (approve or deny) or continue a rewound run from its restored state.
   * @param {unknown} profileId
   * @param {unknown} runId
   * @param {{ approved?: unknown, statePatch?: unknown, note?: unknown }} [options]
   * @param {any} [executor]
   */
  async function resumeRun(profileId, runId, options = {}, executor) {
    const profile = checkProfileId(profileId);
    if (!isPlainObject(options)) throw new AppError(400, 'Resume options must be an object.');
    const allowed = ['approved', 'statePatch', 'note'];
    for (const field of Object.keys(options)) {
      if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}". Allowed fields: ${allowed.join(', ')}.`);
    }
    if (typeof options.approved !== 'boolean') throw new AppError(400, 'approved must be true or false.');
    let note = null;
    if (options.note !== undefined && options.note !== null) {
      if (typeof options.note !== 'string' || options.note.length > 2000) {
        throw new AppError(400, 'note must be text of at most 2000 characters.');
      }
      note = options.note;
    }
    checkExecutor(executor);
    const row = requireRunRow(profile, runId);
    const run = rowToRun(row);
    if (run.status !== 'waiting_approval' && run.status !== 'rewound') {
      throw new AppError(409, `Run is not waiting for approval or rewound (status: ${run.status}).`);
    }
    const workflow = requireWorkflow(profile, run.workflowId);
    const state = applyStatePatch(run.state, options.statePatch, 'statePatch');

    if (options.approved === false) {
      run.state = state;
      run.status = 'cancelled';
      run.pendingNodeId = null;
      run.interruptPayload = null;
      run.error = null;
      run.updatedAtMs = nowMs();
      run.finishedAtMs = run.updatedAtMs;
      saveRunRow(run);
      addCheckpoint(run, run.currentNodeId ?? run.entryNode, run.state, 'cancelled');
      finishTraceForRun(profile, run.traceId, run, 'cancelled');
      return getRun(profile, run.id);
    }

    if (run.status === 'waiting_approval') {
      const pendingNodeId = run.pendingNodeId;
      if (typeof pendingNodeId !== 'string' || pendingNodeId === '') {
        throw new AppError(409, 'The run has no pending node to resume.');
      }
      const node = findNode(workflow, pendingNodeId);
      if (!node) throw new AppError(409, `Pending node "${pendingNodeId}" is not in the workflow.`);
      const snapshotPayload = run.interruptPayload;
      const approvalSnapshot = isPlainObject(snapshotPayload) && typeof snapshotPayload.toolCallHash === 'string'
        ? { toolName: snapshotPayload.toolName, toolCallHash: snapshotPayload.toolCallHash }
        : null;
      run.state = state;
      run.status = 'running';
      run.pendingNodeId = null;
      run.interruptPayload = null;
      run.error = null;
      run.updatedAtMs = nowMs();
      saveRunRow(run);
      if (run.traceId) {
        try {
          traces.reopenTrace(profile, run.traceId);
        } catch {
          // The trace is best effort on resume.
        }
      }
      await runLoop(profile, workflow, run, pendingNodeId, {
        executor, approvedNodeId: pendingNodeId, approvalSnapshot, note,
      });
      return getRun(profile, run.id);
    }

    // Rewound run: continue from the node after the restored checkpoint state.
    const fromNodeId = run.currentNodeId ?? workflow.entryNode;
    const nextNode = selectNextNode(workflow, fromNodeId, state);
    run.state = state;
    run.pendingNodeId = null;
    run.interruptPayload = null;
    run.error = null;
    run.finishedAtMs = null;
    run.updatedAtMs = nowMs();
    if (run.traceId) {
      try {
        traces.reopenTrace(profile, run.traceId);
      } catch {
        // The trace is best effort on resume.
      }
    }
    if (nextNode === null) {
      run.status = 'running';
      saveRunRow(run);
      completeRun(run, run.traceId, profile);
      return getRun(profile, run.id);
    }
    run.status = 'running';
    saveRunRow(run);
    await runLoop(profile, workflow, run, nextNode, { executor });
    return getRun(profile, run.id);
  }

  /**
   * Time-travel: branch from a prior checkpoint of the same profile and run.
   * @param {unknown} profileId
   * @param {unknown} runId
   * @param {unknown} checkpointId
   * @param {{ statePatch?: unknown }} [options]
   */
  function rewindRun(profileId, runId, checkpointId, options = {}) {
    const profile = checkProfileId(profileId);
    if (!isPlainObject(options)) throw new AppError(400, 'Rewind options must be an object.');
    const allowed = ['statePatch'];
    for (const field of Object.keys(options)) {
      if (!allowed.includes(field)) throw new AppError(400, `Unknown field "${field}". Allowed fields: ${allowed.join(', ')}.`);
    }
    if (typeof checkpointId !== 'string' || checkpointId.trim() === '') {
      throw new AppError(400, 'checkpointId is required.');
    }
    const row = requireRunRow(profile, runId);
    const run = rowToRun(row);
    if (run.status === 'running') {
      throw new AppError(409, 'Cannot rewind a run while it is running.');
    }
    if (run.rewindCount >= MAX_REWINDS_PER_RUN) {
      throw new AppError(409, `Run reached the rewind cap (${MAX_REWINDS_PER_RUN}).`);
    }
    const checkpointRow = db.prepare(
      'SELECT * FROM lc_workflow_checkpoints WHERE id = ? AND run_id = ? AND profile_id = ?'
    ).get(checkpointId.trim(), run.id, profile);
    if (!checkpointRow) throw new AppError(404, 'Checkpoint not found for this run.');
    const checkpoint = rowToCheckpoint(checkpointRow);
    if (checkpoint.status !== 'completed') {
      throw new AppError(409, 'Rewind is only allowed to a completed checkpoint; waiting_approval, failed and cancelled checkpoints cannot be skipped.');
    }
    const state = applyStatePatch(checkpoint.state, options.statePatch, 'statePatch');
    const at = nowMs();
    txn(db, () => {
      const checkpointCount = db.prepare(
        'SELECT COUNT(*) AS n FROM lc_workflow_checkpoints WHERE run_id = ? AND profile_id = ?'
      ).get(run.id, profile);
      if ((checkpointCount ? checkpointCount.n : 0) >= MAX_CHECKPOINTS_PER_RUN) {
        throw new AppError(409, `A run can have at most ${MAX_CHECKPOINTS_PER_RUN} checkpoints.`);
      }
      const nextRow = db.prepare(
        'SELECT COALESCE(MAX(step_index), -1) AS max_step FROM lc_workflow_checkpoints WHERE run_id = ? AND profile_id = ?'
      ).get(run.id, profile);
      const stepIndex = (nextRow ? nextRow.max_step : -1) + 1;
      db.prepare(
        `INSERT INTO lc_workflow_checkpoints
           (id, run_id, profile_id, step_index, node_id, state_json, status, created_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, 'rewound', ?)`
      ).run(randomUUID(), run.id, profile, stepIndex, checkpoint.nodeId, JSON.stringify(state), at);
      db.prepare(
        `UPDATE lc_workflow_runs
         SET status = 'rewound', state_json = ?, pending_node_id = NULL, interrupt_payload_json = NULL,
             current_node_id = ?, error = NULL, finished_at_ms = NULL, updated_at_ms = ?,
             rewind_count = rewind_count + 1
         WHERE id = ? AND profile_id = ?`
      ).run(JSON.stringify(state), checkpoint.nodeId, at, run.id, profile);
    });
    try {
      if (run.traceId) {
        traces.addSpan(profile, run.traceId, {
          name: `rewind:${checkpoint.nodeId}`,
          kind: 'rewind',
          status: 'ok',
          input: { checkpointId: checkpoint.id, nodeId: checkpoint.nodeId },
          output: { state },
          metadata: { checkpointId: checkpoint.id, nodeId: checkpoint.nodeId },
          durationMs: 0,
          costUsd: 0,
        });
        traces.finishTrace(profile, run.traceId, {
          status: 'interrupted',
          summary: {
            workflowId: run.workflowId,
            runId: run.id,
            status: 'rewound',
            stepCount: run.stepCount,
            error: null,
          },
        });
      }
    } catch {
      // The trace is best effort for rewind.
    }
    return getRun(profile, run.id);
  }

  return {
    createWorkflow,
    listWorkflows,
    getWorkflow,
    deleteWorkflow,
    startRun,
    resumeRun,
    rewindRun,
    getRun,
    listRuns,
  };
}
