// TASK-3H: narrow desktop bridge to the local LangChain/LangGraph engine.
// Every call goes only to the My apps service on loopback (127.0.0.1, port
// 4320 by default), with its owner key and the fixed owner profile header.
// No free address, no profile from a page and no key is ever returned.
import http from 'node:http';

export const LANGCHAIN_DEFAULT_PORT = 4320;
export const LANGCHAIN_PROFILE = 'owner';
export const LANGCHAIN_DEFAULT_TIMEOUT_MS = 20000;
export const LANGCHAIN_WORKFLOW_TIMEOUT_MS = 60000;
export const LANGCHAIN_MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
export const LANGCHAIN_MAX_STATE_BYTES = 262144;
export const LANGCHAIN_MAX_DOC_BYTES = 2 * 1024 * 1024;

export const LANGCHAIN_ACTIONS = Object.freeze([
  'workflows.list',
  'workflows.run',
  'workflows.runs',
  'workflows.getRun',
  'workflows.resume',
  'workflows.rewind',
  'memory.list',
  'memory.put',
  'memory.recall',
  'memory.delete',
  'rag.list',
  'rag.index',
  'rag.retrieve',
  'rag.delete',
  'middleware.list',
  'middleware.create',
  'middleware.update',
  'middleware.delete',
  'middleware.check',
  'traces.list',
  'traces.get',
  'traces.evaluate',
  'traces.delete',
  'traces.evals',
]);

const MEMORY_LAYERS = ['semantic', 'episodic', 'procedural'];
const MIDDLEWARE_KINDS = ['retry', 'rate_limit', 'pii_redact', 'approval_gate', 'cost_cap', 'context_trim'];
const SOURCE_TYPE = /^[a-z0-9_-]{1,40}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,119}$/;
const AUTH_HEADER = /^[a-z0-9-]{1,64}$/i;
const SERVICE_OFF_MESSAGE = 'Agent Studio is not ready. Start My Agent again.';

function isPlain(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isId(value) {
  return typeof value === 'string' && SAFE_ID.test(value);
}

function checkId(value, message) {
  if (!isId(value)) return { ok: false, message };
  return { ok: true, value };
}

function checkText(value, message, max) {
  if (typeof value !== 'string') return { ok: false, message };
  const text = value.trim();
  if (text.length === 0 || text.length > max) return { ok: false, message };
  if (/[\u0000-\u001f\u007f]/.test(text)) return { ok: false, message };
  return { ok: true, value: text };
}

function jsonBytes(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function checkJsonObject(value, message, maxBytes) {
  if (!isPlain(value)) return { ok: false, message };
  if (jsonBytes(value) > maxBytes) return { ok: false, message };
  return { ok: true, value };
}

function onlyFields(payload, allowed) {
  if (!isPlain(payload)) return { ok: false, message: 'The request is not valid.' };
  for (const key of Object.keys(payload)) {
    if (!allowed.includes(key)) {
      return { ok: false, message: `The field "${String(key).slice(0, 40)}" is not allowed.` };
    }
  }
  return { ok: true };
}

function checkLimit(value, message, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) return { ok: false, message };
  return { ok: true, value };
}

function checkOffset(value, message) {
  if (!Number.isInteger(value) || value < 0) return { ok: false, message };
  return { ok: true, value };
}

function checkLayers(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 3) return false;
  return value.every((entry) => MEMORY_LAYERS.includes(entry));
}

function queryText(params) {
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

/**
 * Turn one narrow Agent Studio action into a fixed method, path and JSON body.
 * @param {string} action
 * @param {unknown} [rawPayload]
 */
export function planLangchainAction(action, rawPayload = {}) {
  if (typeof action !== 'string' || !LANGCHAIN_ACTIONS.includes(action)) {
    return { ok: false, message: 'This Agent Studio action is not available.' };
  }
  const payload = rawPayload === undefined || rawPayload === null ? {} : rawPayload;
  if (!isPlain(payload)) return { ok: false, message: 'The request is not valid.' };

  if (action === 'workflows.list') {
    const fields = onlyFields(payload, []);
    if (!fields.ok) return fields;
    return { ok: true, method: 'GET', path: '/api/lc/workflows' };
  }
  if (action === 'workflows.run') {
    const fields = onlyFields(payload, ['workflowId', 'initialState']);
    if (!fields.ok) return fields;
    const id = checkId(payload.workflowId, 'Choose a workflow first.');
    if (!id.ok) return id;
    const initial = payload.initialState === undefined ? {} : payload.initialState;
    const state = checkJsonObject(initial, 'The starting state must be a small JSON object.', LANGCHAIN_MAX_STATE_BYTES);
    if (!state.ok) return state;
    return {
      ok: true,
      method: 'POST',
      path: `/api/lc/workflows/${encodeURIComponent(id.value)}/run`,
      body: { initialState: state.value },
      timeoutMs: LANGCHAIN_WORKFLOW_TIMEOUT_MS,
    };
  }
  if (action === 'workflows.runs') {
    const fields = onlyFields(payload, ['workflowId', 'limit', 'offset']);
    if (!fields.ok) return fields;
    const params = new URLSearchParams();
    if (payload.workflowId !== undefined && payload.workflowId !== null) {
      const id = checkId(payload.workflowId, 'Choose a valid workflow.');
      if (!id.ok) return id;
      params.set('workflowId', id.value);
    }
    if (payload.limit !== undefined && payload.limit !== null) {
      const limit = checkLimit(payload.limit, 'limit must be a whole number from 1 to 200.', 1, 200);
      if (!limit.ok) return limit;
      params.set('limit', String(limit.value));
    }
    if (payload.offset !== undefined && payload.offset !== null) {
      const offset = checkOffset(payload.offset, 'offset must be a whole number, 0 or more.');
      if (!offset.ok) return offset;
      params.set('offset', String(offset.value));
    }
    return { ok: true, method: 'GET', path: `/api/lc/runs${queryText(params)}` };
  }
  if (action === 'workflows.getRun') {
    const fields = onlyFields(payload, ['runId']);
    if (!fields.ok) return fields;
    const id = checkId(payload.runId, 'Choose a run first.');
    if (!id.ok) return id;
    return { ok: true, method: 'GET', path: `/api/lc/runs/${encodeURIComponent(id.value)}` };
  }
  if (action === 'workflows.resume') {
    const fields = onlyFields(payload, ['runId', 'approved', 'statePatch', 'note']);
    if (!fields.ok) return fields;
    const id = checkId(payload.runId, 'Choose a run first.');
    if (!id.ok) return id;
    if (typeof payload.approved !== 'boolean') return { ok: false, message: 'Choose approve or deny.' };
    /** @type {Record<string, unknown>} */
    const body = { approved: payload.approved };
    if (payload.statePatch !== undefined && payload.statePatch !== null) {
      const patch = checkJsonObject(payload.statePatch, 'The state patch must be a small JSON object.', LANGCHAIN_MAX_STATE_BYTES);
      if (!patch.ok) return patch;
      body.statePatch = patch.value;
    }
    if (payload.note !== undefined && payload.note !== null) {
      if (typeof payload.note !== 'string' || payload.note.length > 2000) {
        return { ok: false, message: 'The note must be text of at most 2000 characters.' };
      }
      body.note = payload.note;
    }
    return {
      ok: true,
      method: 'POST',
      path: `/api/lc/runs/${encodeURIComponent(id.value)}/resume`,
      body,
      timeoutMs: LANGCHAIN_WORKFLOW_TIMEOUT_MS,
    };
  }
  if (action === 'workflows.rewind') {
    const fields = onlyFields(payload, ['runId', 'checkpointId', 'statePatch']);
    if (!fields.ok) return fields;
    const id = checkId(payload.runId, 'Choose a run first.');
    if (!id.ok) return id;
    const checkpoint = checkId(payload.checkpointId, 'Choose a completed checkpoint first.');
    if (!checkpoint.ok) return checkpoint;
    /** @type {Record<string, unknown>} */
    const body = { checkpointId: checkpoint.value };
    if (payload.statePatch !== undefined && payload.statePatch !== null) {
      const patch = checkJsonObject(payload.statePatch, 'The state patch must be a small JSON object.', LANGCHAIN_MAX_STATE_BYTES);
      if (!patch.ok) return patch;
      body.statePatch = patch.value;
    }
    return {
      ok: true,
      method: 'POST',
      path: `/api/lc/runs/${encodeURIComponent(id.value)}/rewind`,
      body,
      timeoutMs: LANGCHAIN_WORKFLOW_TIMEOUT_MS,
    };
  }
  if (action === 'memory.list') {
    const fields = onlyFields(payload, ['layer', 'layers', 'namespace', 'limit', 'offset']);
    if (!fields.ok) return fields;
    const params = new URLSearchParams();
    if (payload.layer !== undefined && payload.layer !== null) {
      if (!MEMORY_LAYERS.includes(payload.layer)) {
        return { ok: false, message: 'Choose semantic, episodic or procedural.' };
      }
      params.set('layer', payload.layer);
    }
    if (payload.layers !== undefined && payload.layers !== null) {
      if (!checkLayers(payload.layers)) {
        return { ok: false, message: 'Choose semantic, episodic or procedural layers.' };
      }
      for (const layer of payload.layers) params.append('layers', layer);
    }
    if (payload.namespace !== undefined && payload.namespace !== null) {
      const namespace = checkText(payload.namespace, 'The namespace is not valid.', 120);
      if (!namespace.ok) return namespace;
      params.set('namespace', namespace.value);
    }
    if (payload.limit !== undefined && payload.limit !== null) {
      const limit = checkLimit(payload.limit, 'limit must be a whole number from 1 to 200.', 1, 200);
      if (!limit.ok) return limit;
      params.set('limit', String(limit.value));
    }
    if (payload.offset !== undefined && payload.offset !== null) {
      const offset = checkOffset(payload.offset, 'offset must be a whole number, 0 or more.');
      if (!offset.ok) return offset;
      params.set('offset', String(offset.value));
    }
    return { ok: true, method: 'GET', path: `/api/lc/memory${queryText(params)}` };
  }
  if (action === 'memory.put') {
    const fields = onlyFields(payload, [
      'id',
      'layer',
      'namespace',
      'key',
      'content',
      'tags',
      'confidence',
      'sourceRunId',
    ]);
    if (!fields.ok) return fields;
    if (!MEMORY_LAYERS.includes(payload.layer)) {
      return { ok: false, message: 'Choose semantic, episodic or procedural.' };
    }
    const key = checkText(payload.key, 'The memory key is required: 1 to 120 characters.', 120);
    if (!key.ok) return key;
    if (typeof payload.content !== 'string' || payload.content.trim() === '' || payload.content.length > 4000) {
      return { ok: false, message: 'The memory text is required: 1 to 4000 characters.' };
    }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(payload.content)) {
      return { ok: false, message: 'The memory text has an unsupported character.' };
    }
    /** @type {Record<string, unknown>} */
    const body = { layer: payload.layer, key: key.value, content: payload.content };
    if (payload.id !== undefined && payload.id !== null) {
      const id = checkId(payload.id, 'The memory id must be a UUID.');
      if (!id.ok) return id;
      body.id = id.value;
    }
    if (payload.namespace !== undefined && payload.namespace !== null) {
      const namespace = checkText(payload.namespace, 'The namespace is not valid.', 120);
      if (!namespace.ok) return namespace;
      body.namespace = namespace.value;
    }
    if (payload.tags !== undefined && payload.tags !== null) {
      if (!Array.isArray(payload.tags) || payload.tags.length > 50) {
        return { ok: false, message: 'Tags must be a list of at most 50 words.' };
      }
      const tags = [];
      for (const entry of payload.tags) {
        const tag = checkText(entry, 'Each tag must be 1 to 120 characters.', 120);
        if (!tag.ok) return tag;
        tags.push(tag.value);
      }
      body.tags = tags;
    }
    if (payload.confidence !== undefined && payload.confidence !== null) {
      if (typeof payload.confidence !== 'number' || !Number.isFinite(payload.confidence) || payload.confidence < 0 || payload.confidence > 1) {
        return { ok: false, message: 'Confidence must be a number from 0 to 1.' };
      }
      body.confidence = payload.confidence;
    }
    if (payload.sourceRunId !== undefined && payload.sourceRunId !== null) {
      const source = checkText(payload.sourceRunId, 'sourceRunId must be text of 1 to 120 characters.', 120);
      if (!source.ok) return source;
      body.sourceRunId = source.value;
    }
    return { ok: true, method: 'POST', path: '/api/lc/memory', body };
  }
  if (action === 'memory.recall') {
    const fields = onlyFields(payload, ['query', 'layer', 'layers', 'namespace', 'limit']);
    if (!fields.ok) return fields;
    if (typeof payload.query !== 'string' || payload.query.trim() === '') {
      return { ok: false, message: 'Type a word or sentence to recall.' };
    }
    if (payload.query.length > 2000) {
      return { ok: false, message: 'The recall text must be at most 2000 characters.' };
    }
    /** @type {Record<string, unknown>} */
    const body = { query: payload.query.trim() };
    if (payload.layer !== undefined && payload.layer !== null) {
      if (!MEMORY_LAYERS.includes(payload.layer)) {
        return { ok: false, message: 'Choose semantic, episodic or procedural.' };
      }
      body.layer = payload.layer;
    }
    if (payload.layers !== undefined && payload.layers !== null) {
      if (!checkLayers(payload.layers)) {
        return { ok: false, message: 'Choose semantic, episodic or procedural layers.' };
      }
      body.layers = payload.layers;
    }
    if (payload.namespace !== undefined && payload.namespace !== null) {
      const namespace = checkText(payload.namespace, 'The namespace is not valid.', 120);
      if (!namespace.ok) return namespace;
      body.namespace = namespace.value;
    }
    if (payload.limit !== undefined && payload.limit !== null) {
      const limit = checkLimit(payload.limit, 'limit must be a whole number from 1 to 200.', 1, 200);
      if (!limit.ok) return limit;
      body.limit = limit.value;
    }
    return { ok: true, method: 'POST', path: '/api/lc/memory/recall', body };
  }
  if (action === 'memory.delete') {
    const fields = onlyFields(payload, ['id']);
    if (!fields.ok) return fields;
    const id = checkId(payload.id, 'Choose a memory first.');
    if (!id.ok) return id;
    return { ok: true, method: 'DELETE', path: `/api/lc/memory/${encodeURIComponent(id.value)}` };
  }
  if (action === 'rag.list') {
    const fields = onlyFields(payload, []);
    if (!fields.ok) return fields;
    return { ok: true, method: 'GET', path: '/api/lc/rag/docs' };
  }
  if (action === 'rag.index') {
    const fields = onlyFields(payload, [
      'docId',
      'title',
      'sourceType',
      'sourceRef',
      'content',
      'chunkSize',
      'chunkOverlap',
    ]);
    if (!fields.ok) return fields;
    const title = checkText(payload.title, 'The note needs a title of 1 to 200 characters.', 200);
    if (!title.ok) return title;
    if (typeof payload.content !== 'string' || payload.content.trim() === '') {
      return { ok: false, message: 'Type or paste the note text first.' };
    }
    if (Buffer.byteLength(payload.content, 'utf8') > LANGCHAIN_MAX_DOC_BYTES) {
      return { ok: false, message: 'The note is too long. Keep it at 2 MB or less.' };
    }
    /** @type {Record<string, unknown>} */
    const body = { title: title.value, content: payload.content };
    if (payload.docId !== undefined && payload.docId !== null) {
      const id = checkId(payload.docId, 'The document id is not valid.');
      if (!id.ok) return id;
      body.docId = id.value;
    }
    if (payload.sourceType !== undefined && payload.sourceType !== null) {
      if (typeof payload.sourceType !== 'string' || !SOURCE_TYPE.test(payload.sourceType)) {
        return { ok: false, message: 'Pick a simple source type, for example note or markdown.' };
      }
      body.sourceType = payload.sourceType;
    }
    if (payload.sourceRef !== undefined && payload.sourceRef !== null) {
      const ref = checkText(payload.sourceRef, 'The source reference is not valid.', 500);
      if (!ref.ok) return ref;
      body.sourceRef = ref.value;
    }
    if (payload.chunkSize !== undefined && payload.chunkSize !== null) {
      const size = checkLimit(payload.chunkSize, 'chunkSize must be a whole number.', 1, 100000);
      if (!size.ok) return size;
      body.chunkSize = size.value;
    }
    if (payload.chunkOverlap !== undefined && payload.chunkOverlap !== null) {
      const overlap = checkLimit(payload.chunkOverlap, 'chunkOverlap must be a whole number, 0 or more.', 0, 2000);
      if (!overlap.ok) return overlap;
      body.chunkOverlap = overlap.value;
    }
    return { ok: true, method: 'POST', path: '/api/lc/rag/docs', body, timeoutMs: 40000 };
  }
  if (action === 'rag.retrieve') {
    const fields = onlyFields(payload, ['query', 'topK', 'sourceTypes', 'rewriteQueries']);
    if (!fields.ok) return fields;
    if (typeof payload.query !== 'string' || payload.query.trim() === '') {
      return { ok: false, message: 'Type a word or question to search.' };
    }
    if (payload.query.length > 2000) {
      return { ok: false, message: 'The search text must be at most 2000 characters.' };
    }
    /** @type {Record<string, unknown>} */
    const body = { query: payload.query.trim() };
    if (payload.topK !== undefined && payload.topK !== null) {
      const topK = checkLimit(payload.topK, 'topK must be a whole number from 1 to 50.', 1, 50);
      if (!topK.ok) return topK;
      body.topK = topK.value;
    }
    if (payload.sourceTypes !== undefined && payload.sourceTypes !== null) {
      if (!Array.isArray(payload.sourceTypes) || payload.sourceTypes.length === 0 || payload.sourceTypes.length > 20) {
        return { ok: false, message: 'Choose at least one source type.' };
      }
      for (const entry of payload.sourceTypes) {
        if (typeof entry !== 'string' || !SOURCE_TYPE.test(entry)) {
          return { ok: false, message: 'A source type is not valid.' };
        }
      }
      body.sourceTypes = payload.sourceTypes;
    }
    if (payload.rewriteQueries !== undefined && payload.rewriteQueries !== null) {
      if (typeof payload.rewriteQueries !== 'boolean') {
        return { ok: false, message: 'rewriteQueries must be true or false.' };
      }
      body.rewriteQueries = payload.rewriteQueries;
    }
    return { ok: true, method: 'POST', path: '/api/lc/rag/retrieve', body, timeoutMs: 40000 };
  }
  if (action === 'rag.delete') {
    const fields = onlyFields(payload, ['docId']);
    if (!fields.ok) return fields;
    const id = checkId(payload.docId, 'Choose a document first.');
    if (!id.ok) return id;
    return { ok: true, method: 'DELETE', path: `/api/lc/rag/docs/${encodeURIComponent(id.value)}` };
  }
  if (action === 'middleware.list') {
    const fields = onlyFields(payload, []);
    if (!fields.ok) return fields;
    return { ok: true, method: 'GET', path: '/api/lc/middleware' };
  }
  if (action === 'middleware.create') {
    const fields = onlyFields(payload, ['kind', 'name', 'priority', 'enabled', 'config']);
    if (!fields.ok) return fields;
    if (!MIDDLEWARE_KINDS.includes(payload.kind)) {
      return { ok: false, message: 'Choose a guardrail kind.' };
    }
    /** @type {Record<string, unknown>} */
    const body = { kind: payload.kind };
    if (payload.name !== undefined && payload.name !== null) {
      const name = checkText(payload.name, 'The rule name must be 1 to 120 characters.', 120);
      if (!name.ok) return name;
      body.name = name.value;
    }
    if (payload.priority !== undefined && payload.priority !== null) {
      const priority = checkLimit(payload.priority, 'priority must be a whole number.', 0, 100000);
      if (!priority.ok) return priority;
      body.priority = priority.value;
    }
    if (payload.enabled !== undefined && payload.enabled !== null) {
      if (typeof payload.enabled !== 'boolean') return { ok: false, message: 'enabled must be true or false.' };
      body.enabled = payload.enabled;
    }
    if (payload.config !== undefined && payload.config !== null) {
      const config = checkJsonObject(payload.config, 'The rule settings must be a small JSON object.', 16384);
      if (!config.ok) return config;
      body.config = config.value;
    }
    return { ok: true, method: 'POST', path: '/api/lc/middleware', body };
  }
  if (action === 'middleware.update') {
    const fields = onlyFields(payload, ['id', 'patch']);
    if (!fields.ok) return fields;
    const id = checkId(payload.id, 'Choose a rule first.');
    if (!id.ok) return id;
    const patch = payload.patch;
    if (!isPlain(patch)) return { ok: false, message: 'The rule change must be an object.' };
    const patchFields = onlyFields(patch, ['name', 'priority', 'enabled', 'config']);
    if (!patchFields.ok) return patchFields;
    if (Object.keys(patch).length === 0) return { ok: false, message: 'Give at least one rule change.' };
    /** @type {Record<string, unknown>} */
    const body = {};
    if (patch.name !== undefined) {
      const name = checkText(patch.name, 'The rule name must be 1 to 120 characters.', 120);
      if (!name.ok) return name;
      body.name = name.value;
    }
    if (patch.priority !== undefined) {
      const priority = checkLimit(patch.priority, 'priority must be a whole number.', 0, 100000);
      if (!priority.ok) return priority;
      body.priority = priority.value;
    }
    if (patch.enabled !== undefined) {
      if (typeof patch.enabled !== 'boolean') return { ok: false, message: 'enabled must be true or false.' };
      body.enabled = patch.enabled;
    }
    if (patch.config !== undefined) {
      const config = checkJsonObject(patch.config, 'The rule settings must be a small JSON object.', 16384);
      if (!config.ok) return config;
      body.config = config.value;
    }
    return { ok: true, method: 'PATCH', path: `/api/lc/middleware/${encodeURIComponent(id.value)}`, body };
  }
  if (action === 'middleware.delete') {
    const fields = onlyFields(payload, ['id']);
    if (!fields.ok) return fields;
    const id = checkId(payload.id, 'Choose a rule first.');
    if (!id.ok) return id;
    return { ok: true, method: 'DELETE', path: `/api/lc/middleware/${encodeURIComponent(id.value)}` };
  }
  if (action === 'middleware.check') {
    const fields = onlyFields(payload, ['toolName', 'args', 'estimatedCostUsd']);
    if (!fields.ok) return fields;
    const toolName = checkText(payload.toolName, 'Type a tool name to check.', 200);
    if (!toolName.ok) return toolName;
    /** @type {Record<string, unknown>} */
    const body = { toolName: toolName.value };
    if (payload.args !== undefined && payload.args !== null) {
      const args = checkJsonObject(payload.args, 'The tool arguments must be a small JSON object.', 32768);
      if (!args.ok) return args;
      body.args = args.value;
    }
    if (payload.estimatedCostUsd !== undefined && payload.estimatedCostUsd !== null) {
      if (
        typeof payload.estimatedCostUsd !== 'number' ||
        !Number.isFinite(payload.estimatedCostUsd) ||
        payload.estimatedCostUsd < 0
      ) {
        return { ok: false, message: 'The cost estimate must be 0 or more.' };
      }
      body.estimatedCostUsd = payload.estimatedCostUsd;
    }
    return { ok: true, method: 'POST', path: '/api/lc/middleware/check', body };
  }
  if (action === 'traces.list') {
    const fields = onlyFields(payload, ['limit', 'offset']);
    if (!fields.ok) return fields;
    const params = new URLSearchParams();
    if (payload.limit !== undefined && payload.limit !== null) {
      const limit = checkLimit(payload.limit, 'limit must be a whole number from 1 to 200.', 1, 200);
      if (!limit.ok) return limit;
      params.set('limit', String(limit.value));
    }
    if (payload.offset !== undefined && payload.offset !== null) {
      const offset = checkOffset(payload.offset, 'offset must be a whole number, 0 or more.');
      if (!offset.ok) return offset;
      params.set('offset', String(offset.value));
    }
    return { ok: true, method: 'GET', path: `/api/lc/traces${queryText(params)}` };
  }
  if (action === 'traces.get') {
    const fields = onlyFields(payload, ['traceId']);
    if (!fields.ok) return fields;
    const id = checkId(payload.traceId, 'Choose a trace first.');
    if (!id.ok) return id;
    return { ok: true, method: 'GET', path: `/api/lc/traces/${encodeURIComponent(id.value)}` };
  }
  if (action === 'traces.evaluate') {
    const fields = onlyFields(payload, ['traceId', 'checks']);
    if (!fields.ok) return fields;
    const id = checkId(payload.traceId, 'Choose a trace first.');
    if (!id.ok) return id;
    const checks = checkJsonObject(payload.checks, 'Choose at least one check to run.', 16384);
    if (!checks.ok) return checks;
    if (Object.keys(checks.value).length === 0) {
      return { ok: false, message: 'Choose at least one check to run.' };
    }
    return {
      ok: true,
      method: 'POST',
      path: `/api/lc/traces/${encodeURIComponent(id.value)}/eval`,
      body: { checks: checks.value },
    };
  }
  if (action === 'traces.delete') {
    const fields = onlyFields(payload, ['traceId']);
    if (!fields.ok) return fields;
    const id = checkId(payload.traceId, 'Choose a trace first.');
    if (!id.ok) return id;
    return { ok: true, method: 'DELETE', path: `/api/lc/traces/${encodeURIComponent(id.value)}` };
  }
  if (action === 'traces.evals') {
    const fields = onlyFields(payload, ['traceId', 'limit']);
    if (!fields.ok) return fields;
    const params = new URLSearchParams();
    if (payload.traceId !== undefined && payload.traceId !== null) {
      const id = checkId(payload.traceId, 'Choose a valid trace.');
      if (!id.ok) return id;
      params.set('traceId', id.value);
    }
    if (payload.limit !== undefined && payload.limit !== null) {
      const limit = checkLimit(payload.limit, 'limit must be a whole number from 1 to 200.', 1, 200);
      if (!limit.ok) return limit;
      params.set('limit', String(limit.value));
    }
    return { ok: true, method: 'GET', path: `/api/lc/evals${queryText(params)}` };
  }
  return { ok: false, message: 'This Agent Studio action is not available.' };
}

/**
 * Read the local My apps target. Only 127.0.0.1 over plain HTTP is accepted.
 * @param {unknown} target
 */
export function readLangchainTarget(target) {
  if (!target || typeof target !== 'object') return null;
  const info = /** @type {{ address?: unknown, key?: unknown, authHeader?: unknown, authPrefix?: unknown }} */ (target);
  const raw = typeof info.address === 'string' ? info.address.trim() : '';
  const key = typeof info.key === 'string' ? info.key : '';
  if (raw === '' || key.length === 0 || key.length > 512 || /[\r\n]/.test(key)) return null;
  let url;
  try {
    url = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? new URL(raw) : new URL(`http://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:') return null;
  const hostname = url.hostname.toLowerCase();
  if (hostname !== '127.0.0.1' && hostname !== 'localhost') return null;
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return null;
  if (url.pathname !== '' && url.pathname !== '/') return null;
  const port = Number(url.port || LANGCHAIN_DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const authHeader =
    typeof info.authHeader === 'string' && AUTH_HEADER.test(info.authHeader)
      ? info.authHeader.toLowerCase()
      : 'authorization';
  const authPrefix =
    typeof info.authPrefix === 'string' && info.authPrefix.length <= 32 && !/[\r\n]/.test(info.authPrefix)
      ? info.authPrefix
      : 'Bearer ';
  return {
    hostname: '127.0.0.1',
    port,
    hostHeader: `127.0.0.1:${port}`,
    key,
    authHeader,
    authPrefix,
  };
}

/**
 * Send one planned action to the local My apps service.
 * @param {{ hostname: string, port: number, hostHeader: string, key: string, authHeader: string, authPrefix: string }} target
 * @param {{ method: string, path: string, body?: unknown, timeoutMs?: number }} plan
 * @param {number} defaultTimeoutMs
 */
function sendLangchainRequest(target, plan, defaultTimeoutMs) {
  return new Promise((resolve) => {
    const text = plan.body === undefined ? null : JSON.stringify(plan.body);
    /** @type {Record<string, string | number>} */
    const headers = {
      host: target.hostHeader,
      accept: 'application/json',
      'x-myagent-profile': LANGCHAIN_PROFILE,
    };
    headers[target.authHeader] = `${target.authPrefix}${target.key}`;
    if (text !== null) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(text, 'utf8');
    }
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const req = http.request(
      {
        host: target.hostname,
        port: target.port,
        method: plan.method,
        path: plan.path,
        headers,
        agent: false,
        setHost: false,
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > LANGCHAIN_MAX_RESPONSE_BYTES) {
            req.destroy(new Error('too large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          if (raw.trim() !== '') {
            try {
              json = JSON.parse(raw);
            } catch {
              json = null;
            }
          }
          if (status >= 200 && status < 300) {
            if (raw.trim() !== '' && json === null) {
              finish({ ok: false, status, message: 'Agent Studio sent an answer that could not be read.' });
              return;
            }
            finish({ ok: true, status, data: json });
            return;
          }
          const message =
            json && typeof json === 'object' && !Array.isArray(json) && typeof json.error === 'string' && json.error.trim() !== ''
              ? json.error.trim()
              : `Agent Studio did not answer (HTTP ${status}).`;
          finish({ ok: false, status, message });
        });
        res.on('error', () => finish({ ok: false, message: 'The Agent Studio answer could not be read.' }));
      },
    );
    const timeoutMs = plan.timeoutMs ?? defaultTimeoutMs;
    req.setTimeout(timeoutMs, () => {
      req.destroy(Object.assign(new Error('timeout'), { code: 'LANGCHAIN_TIMEOUT' }));
    });
    req.on('error', (error) => {
      if (error && error.code === 'LANGCHAIN_TIMEOUT') {
        finish({ ok: false, message: 'Agent Studio did not answer in time. Try again.' });
        return;
      }
      finish({ ok: false, message: 'Agent Studio is not reachable. Start My Agent again.' });
    });
    if (text !== null) req.end(text);
    else req.end();
  });
}

/**
 * Create the narrow bridge that the desktop main process uses for Agent Studio.
 * @param {{ getTarget?: () => unknown, timeoutMs?: number }} [options]
 */
export function createLangchainBridge({ getTarget = () => null, timeoutMs = LANGCHAIN_DEFAULT_TIMEOUT_MS } = {}) {
  const readTarget =
    typeof getTarget === 'function' ? getTarget : () => null;
  const timeout = Number.isFinite(timeoutMs) && timeoutMs >= 100 ? timeoutMs : LANGCHAIN_DEFAULT_TIMEOUT_MS;

  async function request(action, payload = {}) {
    const plan = planLangchainAction(action, payload);
    if (!plan.ok) return { ok: false, message: plan.message };
    let targetInfo;
    try {
      targetInfo = readTarget();
    } catch {
      targetInfo = null;
    }
    const target = readLangchainTarget(targetInfo);
    if (!target) return { ok: false, message: SERVICE_OFF_MESSAGE };
    return sendLangchainRequest(target, plan, timeout);
  }

  const bridge = {
    request,
    workflows: {
      list: () => request('workflows.list', {}),
      run: (workflowId, initialState) =>
        request('workflows.run', initialState === undefined ? { workflowId } : { workflowId, initialState }),
      runs: (options = {}) => request('workflows.runs', options),
      getRun: (runId) => request('workflows.getRun', { runId }),
      resume: (runId, options = {}) => request('workflows.resume', { runId, ...options }),
      rewind: (runId, checkpointId, options = {}) =>
        request('workflows.rewind', { runId, checkpointId, ...options }),
    },
    memory: {
      list: (filter = {}) => request('memory.list', filter),
      put: (input) => request('memory.put', input),
      recall: (input) => request('memory.recall', input),
      delete: (id) => request('memory.delete', { id }),
    },
    rag: {
      list: () => request('rag.list', {}),
      index: (input) => request('rag.index', input),
      retrieve: (input) => request('rag.retrieve', input),
      delete: (docId) => request('rag.delete', { docId }),
    },
    middleware: {
      list: () => request('middleware.list', {}),
      create: (input) => request('middleware.create', input),
      update: (id, patch) => request('middleware.update', { id, patch }),
      delete: (id) => request('middleware.delete', { id }),
      check: (input) => request('middleware.check', input),
    },
    traces: {
      list: (options = {}) => request('traces.list', options),
      get: (traceId) => request('traces.get', { traceId }),
      evaluate: (traceId, checks) => request('traces.evaluate', { traceId, checks }),
      delete: (traceId) => request('traces.delete', { traceId }),
      evals: (options = {}) => request('traces.evals', options),
    },
  };
  return bridge;
}

export default { createLangchainBridge, planLangchainAction, readLangchainTarget, LANGCHAIN_ACTIONS };
