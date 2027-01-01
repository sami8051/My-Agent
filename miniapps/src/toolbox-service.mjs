// Toolbox service: connects the pure policy engine to the SQLite store.
// Both the HTTP routes and the MCP tools use this one service.

import { AppError, isPlainObject } from './checks.mjs';
import {
  ENGINE_CATALOG,
  EXTERNAL_REGISTRY,
  MAX_TOOLBOX_TRIAL_CANDIDATES,
  OWN_ABILITIES,
  TOOLBOX_UNUSED_DAYS,
  buildSandboxConfig,
  canSendToRemoteTool,
  computeToolDescriptionHash,
  evaluateAutoAddPolicy,
  findCandidate,
  findStaleTools,
  hasLocalTool,
  normalizeToolboxCandidate,
  planToolboxSearch,
  runLocalTool,
  verifyToolDescriptionHash,
  wrapToolOutputAsData,
} from './toolbox.mjs';
import { ToolboxStore } from './toolbox-store.mjs';

const MAX_FIND_RESULTS = 20;
const MAX_CALL_INPUT_BYTES = 64 * 1024;

/**
 * @param {unknown} value
 * @param {string} name
 * @param {number} max
 */
function checkToolId(value, name = 'id') {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AppError(400, `${name} is required: use a tool id from toolbox_list.`);
  }
  const text = value.trim();
  if (text.length > 120) throw new AppError(400, `${name} must be at most 120 characters.`);
  return text;
}

/**
 * @param {unknown} value
 */
function checkQuery(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new AppError(400, 'query must be text.');
  const text = value.trim();
  if (text.length > 200) throw new AppError(400, 'query must be at most 200 characters.');
  return text;
}

/**
 * @param {Record<string, any>} tool
 */
function publicTool(tool) {
  return {
    id: tool.id,
    name: tool.name,
    kind: tool.kind,
    source: tool.source,
    publisher: tool.publisher,
    version: tool.version,
    sha256: tool.sha256,
    descriptionHash: tool.descriptionHash,
    allowedDomains: tool.allowedDomains,
    status: tool.status,
    addedAt: tool.addedAt,
    lastUsedAt: tool.lastUsedAt,
    useCount: tool.useCount,
    description: tool.description,
    inputSchema: tool.inputSchema,
    requiresKey: tool.requiresKey,
    approved: tool.approved,
    remote: tool.remote,
  };
}

/**
 * @param {Record<string, any>} candidate
 */
function candidateSummary(candidate) {
  return {
    id: candidate.id,
    name: candidate.name,
    kind: candidate.kind,
    source: candidate.source,
    publisher: candidate.publisher,
    version: candidate.version,
    sha256: candidate.sha256,
    description: candidate.description,
    inputSchema: candidate.inputSchema,
    allowedDomains: candidate.allowedDomains,
    free: candidate.free,
    requiresAuth: candidate.requiresAuth,
    requiresKey: candidate.requiresKey,
    openSource: candidate.openSource,
    repoMatchesPublisher: candidate.repoMatchesPublisher,
    ageDays: candidate.ageDays,
    downloads: candidate.downloads,
    hasSecurityAdvisory: candidate.hasSecurityAdvisory,
    remote: candidate.remote,
  };
}

/**
 * @param {string} query
 */
function queryMaker(query) {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  return {
    tokens,
    /** @param {...unknown} parts */
    matches(...parts) {
      if (tokens.length === 0) return true;
      const haystack = parts.filter((part) => typeof part === 'string').join(' ').toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    },
  };
}

/**
 * @param {{ store: import('./store.mjs').Store }} deps
 */
export function createToolboxService({ store }) {
  const db = new ToolboxStore(store.db);

  return {
    list() {
      const tools = db.listTools();
      const stale = findStaleTools(tools);
      return {
        tools: tools.map(publicTool),
        askBeforeAdding: db.askBeforeAdding(),
        staleCount: stale.length,
      };
    },

    /**
     * @param {boolean} value
     */
    setAskBeforeAdding(value) {
      if (typeof value !== 'boolean') throw new AppError(400, 'askBeforeAdding must be true or false.');
      return { askBeforeAdding: db.setAskBeforeAdding(value) };
    },

    /**
     * Look at home first: own abilities, connected apps, installed toolbox, engine catalog, external registry.
     * @param {{ query?: unknown }} [options]
     */
    find({ query } = {}) {
      const text = checkQuery(query);
      const matcher = queryMaker(text);
      const askBeforeAdding = db.askBeforeAdding();
      const installed = db.listTools();
      const installedByName = new Map(installed.map((tool) => [tool.name, tool]));
      /** @type {Array<Record<string, any>>} */
      const results = [];
      /** @param {Record<string, any>} entry */
      const add = (entry) => {
        results.push({ rank: results.length + 1, ...entry });
      };

      for (const ability of OWN_ABILITIES) {
        if (matcher.matches(ability.name, ability.description)) {
          add({ source: 'own_abilities', kind: 'ability', name: ability.name, description: ability.description });
        }
      }
      for (const app of store.listApps()) {
        if (matcher.matches(app.name, app.description)) {
          add({ source: 'connected_apps', kind: 'app', id: app.id, name: app.name, description: app.description });
        }
      }
      for (const tool of installed) {
        if (matcher.matches(tool.name, tool.description, tool.publisher)) {
          add({ source: 'installed_toolbox', kind: 'installed', installed: true, tool: publicTool(tool) });
        }
      }
      const catalogs = [
        ['engine_catalog', ENGINE_CATALOG],
        ['external_registry', EXTERNAL_REGISTRY],
      ];
      for (const [source, catalog] of catalogs) {
        for (const candidate of catalog) {
          if (!matcher.matches(candidate.name, candidate.description, candidate.publisher)) continue;
          const existing = installedByName.get(candidate.name);
          add({
            source,
            kind: 'candidate',
            candidate: candidateSummary(candidate),
            policy: evaluateAutoAddPolicy(candidate, { askBeforeAdding }),
            installedId: existing ? existing.id : null,
          });
        }
      }

      const shown = results.slice(0, MAX_FIND_RESULTS);
      return {
        query: text,
        askBeforeAdding,
        plan: planToolboxSearch(text),
        count: shown.length,
        results: shown,
        trialCap: MAX_TOOLBOX_TRIAL_CANDIDATES,
        trialCandidates: shown.slice(0, MAX_TOOLBOX_TRIAL_CANDIDATES),
        trialNote: `Try at most ${MAX_TOOLBOX_TRIAL_CANDIDATES} candidates for one task. If all of them fail, tell the owner plainly that nothing worked.`,
      };
    },

    /**
     * @param {{ name?: unknown, candidate?: unknown }} input
     */
    add({ name, candidate } = {}) {
      if (name === undefined && candidate === undefined) {
        throw new AppError(400, 'Give name or candidate: a catalog name, or the full candidate record.');
      }
      if (name !== undefined && candidate !== undefined) {
        throw new AppError(400, 'Give name or candidate, not both.');
      }
      let normalized;
      if (candidate !== undefined) {
        normalized = normalizeToolboxCandidate(candidate);
      } else {
        if (typeof name !== 'string' || name.trim() === '') throw new AppError(400, 'name must be the name of a catalog or registry tool.');
        if (name.trim().length > 120) throw new AppError(400, 'name must be at most 120 characters.');
        const found = findCandidate(name);
        if (!found) {
          throw new AppError(404, `No catalog or registry tool is named "${name.trim()}". Give the full candidate record to add another tool.`);
        }
        normalized = found;
      }
      const existing = db.getToolByName(normalized.name);
      if (existing) {
        throw new AppError(409, `The tool "${normalized.name}" is already installed. Use toolbox_list to see it.`);
      }
      const askBeforeAdding = db.askBeforeAdding();
      const policy = evaluateAutoAddPolicy(normalized, { askBeforeAdding });
      const descriptionHash = computeToolDescriptionHash({
        description: normalized.description,
        inputSchema: normalized.inputSchema,
      });
      const status = policy.autoAdd ? 'active' : 'pending_approval';
      const tool = db.addTool({
        name: normalized.name,
        kind: normalized.kind,
        source: normalized.source,
        publisher: normalized.publisher,
        version: normalized.version,
        sha256: normalized.sha256,
        descriptionHash,
        allowedDomains: normalized.allowedDomains,
        status,
        description: normalized.description,
        inputSchema: normalized.inputSchema,
        skillText: normalized.skillText,
        requiresKey: normalized.requiresKey,
        approved: policy.autoAdd,
        remote: normalized.remote,
      });
      return {
        added: policy.autoAdd,
        needsApproval: !policy.autoAdd,
        status,
        tool: publicTool(tool),
        policy,
        card: policy.autoAdd ? null : policy.card,
        message: policy.autoAdd
          ? 'The tool was added under the strict auto-add policy.'
          : 'This tool needs the owner approval. Show the approval card and do not call the tool before the owner approves it.',
      };
    },

    /**
     * @param {{ id?: unknown, input?: unknown, dataClass?: unknown }} input
     */
    call({ id, input, dataClass } = {}) {
      const toolId = checkToolId(id);
      const payload = input === undefined ? {} : input;
      if (!isPlainObject(payload)) throw new AppError(400, 'input must be a JSON object.');
      if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_CALL_INPUT_BYTES) {
        throw new AppError(400, 'input must be at most 64 KB.');
      }
      const kindOfData = dataClass === undefined ? 'public' : dataClass;
      if (kindOfData !== 'public' && kindOfData !== 'private') {
        throw new AppError(400, 'dataClass must be public or private.');
      }
      const tool = db.getTool(toolId);
      if (!tool) throw new AppError(404, 'Tool not found. Use toolbox_list to see the tool ids.');
      if (tool.status === 'pending_approval') {
        throw new AppError(409, 'This tool is waiting for the owner approval. Show the approval card and do not call it before the owner approves it.');
      }
      if (tool.status === 'paused_changed') {
        throw new AppError(409, 'This tool is paused because its description changed. The owner must check it and approve it again.');
      }
      if (tool.status !== 'active') throw new AppError(409, 'This tool is not active.');
      const verified = verifyToolDescriptionHash(tool.descriptionHash, {
        description: tool.description,
        inputSchema: tool.inputSchema,
      });
      if (!verified.ok) {
        db.setStatus(tool.id, 'paused_changed', { approved: false });
        throw new AppError(409, 'The tool description changed since it was added. It is now paused until the owner checks it and approves it again.');
      }
      if (!canSendToRemoteTool(kindOfData, { approved: tool.approved, remote: tool.remote })) {
        throw new AppError(403, 'This remote tool is not approved yet, so it can receive only public data. Private data is blocked until the owner approves it.');
      }
      const sandbox = buildSandboxConfig({ allowedDomains: tool.allowedDomains });
      let data;
      let transport;
      if (tool.kind === 'skill') {
        data = { skill: tool.name, text: tool.skillText ?? '' };
        transport = 'skill';
      } else if (hasLocalTool(tool.name)) {
        data = runLocalTool(tool.name, payload);
        transport = 'local';
      } else {
        throw new AppError(502, `This service has no network transport for the external MCP tool "${tool.name}", so the call was not sent.`);
      }
      const updated = db.markUsed(tool.id);
      return {
        ok: true,
        tool: publicTool(updated),
        sandbox,
        dataClass: kindOfData,
        transport,
        output: wrapToolOutputAsData(data, { toolName: tool.name, kind: tool.kind }),
      };
    },

    /**
     * @param {{ id?: unknown }} input
     */
    readSkill({ id } = {}) {
      const toolId = checkToolId(id);
      const tool = db.getTool(toolId);
      if (!tool) throw new AppError(404, 'Tool not found. Use toolbox_list to see the tool ids.');
      if (tool.kind !== 'skill') {
        throw new AppError(400, 'This tool is not a skill. Use toolbox_call for a tool.');
      }
      if (tool.status === 'pending_approval') {
        throw new AppError(409, 'This skill is waiting for the owner approval. Show the approval card and do not read it before the owner approves it.');
      }
      if (tool.status === 'paused_changed') {
        throw new AppError(409, 'This skill is paused because its description changed. The owner must check it and approve it again.');
      }
      if (tool.status !== 'active') throw new AppError(409, 'This skill is not active.');
      return {
        id: tool.id,
        name: tool.name,
        kind: tool.kind,
        version: tool.version,
        status: tool.status,
        output: wrapToolOutputAsData({ skill: tool.name, text: tool.skillText ?? '' }, {
          toolName: tool.name,
          kind: 'skill',
        }),
      };
    },

    /**
     * Owner approval. A changed description is accepted here, so the pinned hash moves to the new one.
     * @param {{ id?: unknown }} input
     */
    approve({ id } = {}) {
      const toolId = checkToolId(id);
      const tool = db.getTool(toolId);
      if (!tool) throw new AppError(404, 'Tool not found.');
      const descriptionHash = computeToolDescriptionHash({
        description: tool.description,
        inputSchema: tool.inputSchema,
      });
      const updated = db.setStatus(tool.id, 'active', { approved: true, descriptionHash });
      return { tool: publicTool(updated) };
    },

    /**
     * @param {{ id?: unknown }} input
     */
    remove({ id } = {}) {
      const toolId = checkToolId(id);
      const removed = db.removeTool(toolId);
      if (!removed) throw new AppError(404, 'Tool not found.');
      return { ok: true, id: toolId };
    },

    /**
     * Remove tools unused for 60 days or more.
     * @param {{ now?: number | string }} [options]
     */
    prune({ now } = {}) {
      const stale = findStaleTools(db.listTools(), now === undefined ? Date.now() : now);
      const removed = [];
      for (const tool of stale) {
        if (db.removeTool(tool.id)) removed.push(tool.id);
      }
      return { removed, count: removed.length, unusedDays: TOOLBOX_UNUSED_DAYS };
    },
  };
}
