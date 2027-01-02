// TASK-3F: Pure fail-closed isolation helpers for isolated member phones.
// No Electron imports and no secrets here. Anything that is not explicitly
// allowed for a member phone is refused with 403.
export const OWNER_ONLY_MESSAGE = 'This section is available only to the owner.';
export const MEMBER_SSE_PING = Object.freeze({ type: 'ping' });

const UUID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const OWNED_ID_SOURCE = '[A-Za-z0-9][A-Za-z0-9._~-]{0,127}';
const ARTIFACT_BASE_ROUTE = new RegExp(`^/api/artifacts/(${OWNED_ID_SOURCE})$`);
const ARTIFACT_SUB_ROUTE = new RegExp(`^/api/artifacts/(${OWNED_ID_SOURCE})/(?:metadata|versions|content)$`);
const SCHEDULE_BASE_ROUTE = new RegExp(`^/api/schedules/(${OWNED_ID_SOURCE})$`);
const SCHEDULE_RUN_ROUTE = new RegExp(`^/api/schedules/(${OWNED_ID_SOURCE})/run$`);
const BOT_ROUTE = /^\/api\/bots\/([^/]+)$/;
const BOT_MESSAGES_ROUTE = /^\/api\/bots\/([^/]+)\/messages$/;
// TASK-3H: exact member-safe LangChain routes. The id segment is a safe ASCII
// key (the gateway already refuses any encoded character in /my-apps paths).
const LC_ID = '[A-Za-z0-9][A-Za-z0-9._~-]{0,119}';
const LC_WORKFLOW_ID = new RegExp(`^/my-apps/api/lc/workflows/${LC_ID}$`);
const LC_WORKFLOW_RUN = new RegExp(`^/my-apps/api/lc/workflows/${LC_ID}/run$`);
const LC_RUN_ID = new RegExp(`^/my-apps/api/lc/runs/${LC_ID}$`);
const LC_RUN_RESUME = new RegExp(`^/my-apps/api/lc/runs/${LC_ID}/resume$`);
const LC_RUN_REWIND = new RegExp(`^/my-apps/api/lc/runs/${LC_ID}/rewind$`);
const LC_MEMORY_ID = new RegExp(`^/my-apps/api/lc/memory/(?!recall$)${LC_ID}$`);
const LC_RAG_DOC_ID = new RegExp(`^/my-apps/api/lc/rag/docs/${LC_ID}$`);
const LC_MIDDLEWARE_ID = new RegExp(`^/my-apps/api/lc/middleware/(?!check$)${LC_ID}$`);
const LC_TRACE_ID = new RegExp(`^/my-apps/api/lc/traces/${LC_ID}$`);
const LC_TRACE_EVAL = new RegExp(`^/my-apps/api/lc/traces/${LC_ID}/eval$`);

// Exact My apps routes a member phone may call. Each one is profile-scoped:
// the gateway strips any client profile header and adds the authenticated
// phone's own x-myagent-profile header. Everything else under /my-apps is 403.
const MEMBER_MY_APPS_ROUTES = Object.freeze([
  ['GET', /^\/my-apps\/api\/apps$/],
  ['GET', new RegExp(`^/my-apps/api/apps/${UUID_SOURCE}$`, 'i')],
  ['PATCH', new RegExp(`^/my-apps/api/apps/${UUID_SOURCE}$`, 'i')],
  ['DELETE', new RegExp(`^/my-apps/api/apps/${UUID_SOURCE}$`, 'i')],
  ['POST', /^\/my-apps\/api\/apps$/],
  ['GET', new RegExp(`^/my-apps/api/apps/${UUID_SOURCE}/items$`, 'i')],
  ['POST', new RegExp(`^/my-apps/api/apps/${UUID_SOURCE}/items$`, 'i')],
  ['PATCH', new RegExp(`^/my-apps/api/apps/${UUID_SOURCE}/items/${UUID_SOURCE}$`, 'i')],
  ['DELETE', new RegExp(`^/my-apps/api/apps/${UUID_SOURCE}/items/${UUID_SOURCE}$`, 'i')],
  ['GET', /^\/my-apps\/api\/layout$/],
  ['PUT', /^\/my-apps\/api\/layout$/],
  ['GET', /^\/my-apps\/api\/changes$/],
  ['GET', /^\/my-apps\/api\/todos$/],
  ['POST', /^\/my-apps\/api\/todos$/],
  ['PATCH', new RegExp(`^/my-apps/api/todos/${UUID_SOURCE}$`, 'i')],
  ['DELETE', new RegExp(`^/my-apps/api/todos/${UUID_SOURCE}$`, 'i')],
  ['GET', /^\/my-apps\/api\/reminders$/],
  ['POST', /^\/my-apps\/api\/reminders$/],
  ['GET', /^\/my-apps\/api\/reminders\/full$/],
  ['PATCH', new RegExp(`^/my-apps/api/reminders/${UUID_SOURCE}$`, 'i')],
  ['DELETE', new RegExp(`^/my-apps/api/reminders/${UUID_SOURCE}$`, 'i')],
  ['GET', /^\/my-apps\/api\/media\/key$/],
  ['POST', /^\/my-apps\/api\/media\/uploads?$/],
  ['GET', /^\/my-apps\/api\/spaces\/profiles$/],
  ['GET', /^\/my-apps\/api\/spaces\/shared$/],
  ['POST', /^\/my-apps\/api\/spaces\/shared$/],
  ['GET', /^\/my-apps\/api\/spaces\/items$/],
  ['POST', /^\/my-apps\/api\/spaces\/items$/],
  ['GET', new RegExp(`^/my-apps/api/spaces/items/${UUID_SOURCE}$`, 'i')],
  ['PATCH', new RegExp(`^/my-apps/api/spaces/items/${UUID_SOURCE}$`, 'i')],
  ['DELETE', new RegExp(`^/my-apps/api/spaces/items/${UUID_SOURCE}$`, 'i')],
  ['GET', /^\/my-apps\/api\/media\/jobs$/],
  ['POST', /^\/my-apps\/api\/media\/jobs$/],
  ['GET', new RegExp(`^/my-apps/api/media/jobs/${UUID_SOURCE}$`, 'i')],
  ['POST', new RegExp(`^/my-apps/api/media/jobs/${UUID_SOURCE}/(?:confirm|stop|retry)$`, 'i')],
  ['GET', /^\/my-apps\/api\/media\/file\/[^/]+$/],
  ['DELETE', new RegExp(`^/my-apps/api/media/${UUID_SOURCE}$`, 'i')],
  // TASK-3H: local LangChain/LangGraph engine (workflows, memory, RAG,
  // guardrails and traces). Each route is profile-scoped by the gateway.
  ['GET', /^\/my-apps\/api\/lc\/workflows$/],
  ['POST', /^\/my-apps\/api\/lc\/workflows$/],
  ['GET', LC_WORKFLOW_ID],
  ['DELETE', LC_WORKFLOW_ID],
  ['POST', LC_WORKFLOW_RUN],
  ['GET', /^\/my-apps\/api\/lc\/runs$/],
  ['GET', LC_RUN_ID],
  ['POST', LC_RUN_RESUME],
  ['POST', LC_RUN_REWIND],
  ['GET', /^\/my-apps\/api\/lc\/memory$/],
  ['POST', /^\/my-apps\/api\/lc\/memory$/],
  ['POST', /^\/my-apps\/api\/lc\/memory\/recall$/],
  ['PATCH', LC_MEMORY_ID],
  ['DELETE', LC_MEMORY_ID],
  ['GET', /^\/my-apps\/api\/lc\/rag\/docs$/],
  ['POST', /^\/my-apps\/api\/lc\/rag\/docs$/],
  ['DELETE', LC_RAG_DOC_ID],
  ['POST', /^\/my-apps\/api\/lc\/rag\/retrieve$/],
  ['GET', /^\/my-apps\/api\/lc\/middleware$/],
  ['POST', /^\/my-apps\/api\/lc\/middleware$/],
  ['PATCH', LC_MIDDLEWARE_ID],
  ['DELETE', LC_MIDDLEWARE_ID],
  ['POST', /^\/my-apps\/api\/lc\/middleware\/check$/],
  ['GET', /^\/my-apps\/api\/lc\/traces$/],
  ['GET', LC_TRACE_ID],
  ['DELETE', LC_TRACE_ID],
  ['POST', LC_TRACE_EVAL],
  ['GET', /^\/my-apps\/api\/lc\/evals$/],
]);

const BOT_FIELDS = Object.freeze(['id', 'name', 'avatar', 'status']);
const ACTIVITY_FIELDS = Object.freeze([
  'botId',
  'title',
  'step',
  'site',
  'since',
  'doing',
  'quietSince',
  'tool',
  'model',
  'background',
  'received',
]);
const TURN_FIELDS = Object.freeze(['id', 'botId', 'status', 'createdAt', 'finishedAt']);
const TASK_FIELDS = Object.freeze([
  'id',
  'botId',
  'title',
  'status',
  'doneWhen',
  'now',
  'result',
  'question',
  'nextCheck',
  'createdAt',
  'updatedAt',
  'closedAt',
  'work',
]);
const SCHEDULE_FIELDS = Object.freeze([
  'id',
  'botId',
  'title',
  'prompt',
  'kind',
  'cron',
  'runAt',
  'timeZone',
  'enabled',
  'needsInstruction',
  'revision',
  'nextRun',
  'monthlyUsd',
  'runUsd',
]);
const MESSAGE_FIELDS = Object.freeze([
  'id',
  'role',
  'text',
  'createdAt',
  'botId',
  'streamId',
  'reaction',
  'assistantReaction',
]);

/**
 * True only for the owner profile. Anything else is a member.
 * @param {unknown} profileId
 * @returns {boolean}
 */
export function isOwnerProfile(profileId) {
  return profileId === 'owner';
}

/**
 * @param {unknown} memberBotIds
 * @returns {Set<string>}
 */
function botIdSet(memberBotIds) {
  if (memberBotIds instanceof Set) {
    const set = new Set();
    for (const value of memberBotIds) {
      if (typeof value === 'string' && value.length > 0) set.add(value);
    }
    return set;
  }
  if (Array.isArray(memberBotIds)) {
    const set = new Set();
    for (const value of memberBotIds) {
      if (typeof value === 'string' && value.length > 0) set.add(value);
    }
    return set;
  }
  return new Set();
}

/**
 * Copy only the listed fields that hold a string, number, boolean or null.
 * @param {Record<string, unknown>} source
 * @param {readonly string[]} fields
 * @returns {Record<string, unknown>}
 */
function pickFields(source, fields) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const field of fields) {
    const value = source[field];
    if (value === undefined) continue;
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null
    ) {
      out[field] = value;
    }
  }
  return out;
}

/**
 * Project one bot object to the fields a member phone may see. Owner text
 * such as lastMessage, question, instructions, job and model is dropped.
 * @param {unknown} bot
 * @returns {Record<string, unknown> | null}
 */
export function scrubBotForMember(bot) {
  if (!bot || typeof bot !== 'object' || Array.isArray(bot)) return null;
  const source = /** @type {Record<string, unknown>} */ (bot);
  if (typeof source.id !== 'string' || source.id.length === 0) return null;
  return pickFields(source, BOT_FIELDS);
}

/**
 * Project one bot chat message to safe text fields: no attachments, tool
 * output, presentation, answer choices or owner identifiers.
 * @param {unknown} message
 * @returns {Record<string, unknown> | null}
 */
export function scrubMessageForMember(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
  const source = /** @type {Record<string, unknown>} */ (message);
  const picked = pickFields(source, MESSAGE_FIELDS);
  if (typeof picked.id !== 'string' && typeof picked.text !== 'string') return null;
  return picked;
}

/**
 * Project one activity item to safe fields.
 * @param {unknown} item
 * @returns {Record<string, unknown> | null}
 */
export function scrubActivityForMember(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const source = /** @type {Record<string, unknown>} */ (item);
  if (typeof source.botId !== 'string' || source.botId.length === 0) return null;
  return pickFields(source, ACTIVITY_FIELDS);
}

/**
 * Project one task to safe scalar fields.
 * @param {unknown} task
 * @returns {Record<string, unknown> | null}
 */
export function scrubTaskForMember(task) {
  if (!task || typeof task !== 'object' || Array.isArray(task)) return null;
  const source = /** @type {Record<string, unknown>} */ (task);
  if (typeof source.id !== 'string' || source.id.length === 0) return null;
  return pickFields(source, TASK_FIELDS);
}

/**
 * Project one schedule to safe scalar fields.
 * @param {unknown} schedule
 * @returns {Record<string, unknown> | null}
 */
export function scrubScheduleForMember(schedule) {
  if (!schedule || typeof schedule !== 'object' || Array.isArray(schedule)) return null;
  const source = /** @type {Record<string, unknown>} */ (schedule);
  if (typeof source.id !== 'string' || source.id.length === 0) return null;
  return pickFields(source, SCHEDULE_FIELDS);
}

const MODEL_METHODS = new Set(['api_key', 'subscription', 'oauth']);

/**
 * Project one connection model to the field allowlist the mobile
 * ModelPicker reads. Keys, tokens, credentials, headers and issues are
 * never copied.
 * @param {unknown} model
 * @returns {{ id: string, name: string, contextWindow?: number, efforts: string[], images: boolean, audio: boolean, pricing?: { input: number, output: number } } | null}
 */
function scrubConnectionModelForMember(model) {
  if (!model || typeof model !== 'object' || Array.isArray(model)) return null;
  const source = /** @type {Record<string, unknown>} */ (model);
  if (typeof source.id !== 'string' || source.id.length === 0) return null;
  const id = source.id.slice(0, 200);
  const name =
    typeof source.name === 'string' && source.name.length > 0 ? source.name.slice(0, 200) : id;
  /** @type {{ id: string, name: string, contextWindow?: number, efforts: string[], images: boolean, audio: boolean, pricing?: { input: number, output: number } }} */
  const safe = { id, name, efforts: [], images: source.images === true, audio: source.audio === true };
  if (typeof source.contextWindow === 'number' && Number.isFinite(source.contextWindow)) {
    safe.contextWindow = source.contextWindow;
  }
  if (Array.isArray(source.efforts)) {
    safe.efforts = source.efforts.filter((effort) => typeof effort === 'string');
  }
  const pricing = source.pricing;
  if (pricing && typeof pricing === 'object' && !Array.isArray(pricing)) {
    const price = /** @type {Record<string, unknown>} */ (pricing);
    if (
      typeof price.input === 'number' &&
      Number.isFinite(price.input) &&
      typeof price.output === 'number' &&
      Number.isFinite(price.output)
    ) {
      safe.pricing = { input: price.input, output: price.output };
    }
  }
  return safe;
}

/**
 * Project one model connection to only the fields the mobile model picker
 * expects. Key endings, secrets, issues and unknown metadata are dropped.
 * @param {unknown} connection
 * @returns {{ id: string, label: string, provider: string, method: string, status: string, models: ReturnType<typeof scrubConnectionModelForMember>[] } | null}
 */
function scrubConnectionForMember(connection) {
  if (!connection || typeof connection !== 'object' || Array.isArray(connection)) return null;
  const source = /** @type {Record<string, unknown>} */ (connection);
  if (typeof source.id !== 'string' || source.id.length === 0) return null;
  const id = source.id.slice(0, 200);
  const provider = typeof source.provider === 'string' ? source.provider.slice(0, 100) : '';
  const label =
    typeof source.label === 'string' && source.label.length > 0
      ? source.label.slice(0, 200)
      : provider || id;
  const method =
    typeof source.method === 'string' && MODEL_METHODS.has(source.method) ? source.method : 'api_key';
  const status =
    typeof source.status === 'string' && source.status.length > 0 ? source.status : 'connected';
  const models = Array.isArray(source.models)
    ? source.models.map(scrubConnectionModelForMember).filter(Boolean)
    : [];
  return { id, label, provider, method, status, models };
}

/**
 * Reduce a model list to the mobile ModelsResponse contract: an always-array
 * `connections`, a safe `selected` selection and a flat backward-compatible
 * `models` list. Keys, connections ids, secrets and owner metadata never
 * pass the field allowlists.
 * @param {unknown} models
 * @returns {{ connections: { id: string, label: string, provider: string, method: string, status: string, models: Record<string, unknown>[] }[], selected: { connectionId: string, modelId: string, effort: string | undefined } | null, models: { id: string, name: string, provider: string, capabilities: Record<string, boolean> }[] }}
 */
export function scrubModelsForMember(models) {
  /** @param {unknown} model @param {unknown} fallbackProvider */
  const addFlat = (model, fallbackProvider) => {
    if (!model || typeof model !== 'object' || Array.isArray(model)) return;
    const source = /** @type {Record<string, unknown>} */ (model);
    if (typeof source.id !== 'string' || source.id.length === 0) return;
    const id = source.id.slice(0, 200);
    const name =
      typeof source.name === 'string' && source.name.length > 0
        ? source.name.slice(0, 200)
        : id;
    const provider =
      typeof fallbackProvider === 'string' && fallbackProvider.length > 0
        ? fallbackProvider.slice(0, 100)
        : typeof source.provider === 'string'
          ? source.provider.slice(0, 100)
          : '';
    const capsSource =
      source.capabilities && typeof source.capabilities === 'object' && !Array.isArray(source.capabilities)
        ? /** @type {Record<string, unknown>} */ (source.capabilities)
        : {};
    /** @type {Record<string, boolean>} */
    const capabilities = {};
    for (const [key, value] of Object.entries(capsSource)) {
      if (
        typeof value === 'boolean' &&
        /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(key) &&
        !/(?:key|secret|token|password)/i.test(key)
      ) {
        capabilities[key] = value;
      }
    }
    if (capabilities.text === undefined) capabilities.text = true;
    if (capabilities.images === undefined) capabilities.images = source.images === true;
    if (capabilities.audio === undefined) capabilities.audio = source.audio === true;
    flat.push({ id, name, provider, capabilities });
  };
  /** @type {{ id: string, name: string, provider: string, capabilities: Record<string, boolean> }[]} */
  const flat = [];
  /** @type {{ id: string, label: string, provider: string, method: string, status: string, models: Record<string, unknown>[] }[]} */
  const connections = [];
  /** @type {{ connectionId: string, modelId: string, effort: string | undefined } | null} */
  let selected = null;
  /** @param {unknown[]} items */
  const defaultConnection = (items) => ({
    id: 'default',
    label: 'Available models',
    provider: 'myagent',
    method: 'api_key',
    status: 'connected',
    models: items.map(scrubConnectionModelForMember).filter(Boolean),
  });
  const root =
    models && typeof models === 'object' ? /** @type {Record<string, unknown> | unknown[]} */ (models) : null;
  if (Array.isArray(root)) {
    for (const item of root) addFlat(item, undefined);
    connections.push(defaultConnection(root));
  } else if (root) {
    const rawConnections = Array.isArray(root.connections) ? root.connections : null;
    if (rawConnections) {
      for (const connection of rawConnections) {
        const safe = scrubConnectionForMember(connection);
        if (!safe) continue;
        connections.push(safe);
        if (Array.isArray(/** @type {any} */ (connection).models)) {
          const provider =
            typeof /** @type {any} */ (connection).provider === 'string'
              ? /** @type {any} */ (connection).provider
              : undefined;
          for (const item of /** @type {any} */ (connection).models) addFlat(item, provider);
        }
      }
    }
    if (Array.isArray(root.models)) {
      for (const item of root.models) addFlat(item, undefined);
      if (!rawConnections) connections.push(defaultConnection(root.models));
    }
    const rawSelected = root.selected;
    if (rawSelected && typeof rawSelected === 'object' && !Array.isArray(rawSelected)) {
      const source = /** @type {Record<string, unknown>} */ (rawSelected);
      if (
        typeof source.connectionId === 'string' &&
        source.connectionId.length > 0 &&
        typeof source.modelId === 'string' &&
        source.modelId.length > 0
      ) {
        selected = {
          connectionId: source.connectionId,
          modelId: source.modelId,
          effort: typeof source.effort === 'string' ? source.effort : undefined,
        };
      }
    }
  }
  return { connections, selected, models: flat };
}

/**
 * Strict fail-closed route allowlist for a member phone. Only explicitly
 * allowed exact method and path pairs pass; every other route is 403.
 * Artifact and schedule ids must also be in the member's own allowlists.
 * @param {unknown} method
 * @param {unknown} pathname
 * @param {Set<string> | string[] | Iterable<string> | null | undefined} memberBotIds
 * @param {{ memberArtifactIds?: unknown, memberScheduleIds?: unknown, artifactIds?: unknown, scheduleIds?: unknown }} [options]
 * @returns {{ allow: true, mode: string, botId?: string, artifactId?: string, scheduleId?: string } | { allow: false, status: 403, error: string }}
 */
export function classifyMemberRoute(method, pathname, memberBotIds, options = {}) {
  const verb = typeof method === 'string' ? method.toUpperCase() : '';
  const path = typeof pathname === 'string' ? pathname : '';
  const denied = { allow: false, status: 403, error: OWNER_ONLY_MESSAGE };
  if (!path.startsWith('/')) return denied;
  const opts = options && typeof options === 'object' ? /** @type {any} */ (options) : {};
  const artifactIds = botIdSet(opts.memberArtifactIds ?? opts.artifactIds);
  const scheduleIds = botIdSet(opts.memberScheduleIds ?? opts.scheduleIds);

  if (verb === 'GET' && path === '/api/session') return { allow: true, mode: 'member_session' };
  if (verb === 'GET' && path === '/api/state') return { allow: true, mode: 'member_state' };
  if (verb === 'GET' && path === '/api/events') return { allow: true, mode: 'member_sse' };
  if (verb === 'GET' && path === '/api/messages') return { allow: true, mode: 'member_main_messages' };
  if (verb === 'POST' && path === '/api/messages') return { allow: true, mode: 'member_main_send' };
  if (verb === 'POST' && (path === '/api/audio' || path === '/api/messages/audio')) {
    return { allow: true, mode: 'member_send_audio' };
  }
  if (verb === 'POST' && path === '/api/thread/stop') return { allow: true, mode: 'member_thread_stop' };
  if (verb === 'GET' && path === '/api/models') return { allow: true, mode: 'member_models' };
  if (verb === 'GET' && path === '/api/browser') return { allow: true, mode: 'member_browser' };
  if (verb === 'GET' && path === '/api/tasks') return { allow: true, mode: 'member_tasks_list' };
  if (verb === 'GET' && path === '/api/schedules') return { allow: true, mode: 'member_schedules_list' };
  if (verb === 'POST' && path === '/api/schedules') return { allow: true, mode: 'member_schedule_create' };
  if (verb === 'GET' && path === '/api/artifacts') return { allow: true, mode: 'member_artifacts_list' };
  if (verb === 'POST' && path === '/api/uploads') return { allow: true, mode: 'member_upload' };
  if (verb === 'POST' && path === '/api/bots') return { allow: true, mode: 'member_create_bot' };

  const artifactBase = ARTIFACT_BASE_ROUTE.exec(path);
  if (artifactBase) {
    if (verb !== 'GET' && verb !== 'PUT' && verb !== 'DELETE') return denied;
    const artifactId = artifactBase[1];
    if (artifactId.length > 0 && artifactIds.has(artifactId)) {
      return { allow: true, mode: 'member_artifact', artifactId };
    }
    return denied;
  }
  const artifactSub = ARTIFACT_SUB_ROUTE.exec(path);
  if (artifactSub) {
    if (verb !== 'GET') return denied;
    const artifactId = artifactSub[1];
    if (artifactId.length > 0 && artifactIds.has(artifactId)) {
      return { allow: true, mode: 'member_artifact', artifactId };
    }
    return denied;
  }

  const scheduleBase = SCHEDULE_BASE_ROUTE.exec(path);
  if (scheduleBase) {
    if (verb !== 'GET' && verb !== 'PATCH' && verb !== 'DELETE') return denied;
    const scheduleId = scheduleBase[1];
    if (scheduleId.length > 0 && scheduleIds.has(scheduleId)) {
      return { allow: true, mode: 'member_schedule', scheduleId };
    }
    return denied;
  }
  const scheduleRun = SCHEDULE_RUN_ROUTE.exec(path);
  if (scheduleRun) {
    if (verb !== 'POST') return denied;
    const scheduleId = scheduleRun[1];
    if (scheduleId.length > 0 && scheduleIds.has(scheduleId)) {
      return { allow: true, mode: 'member_schedule', scheduleId };
    }
    return denied;
  }

  const botMatch = BOT_ROUTE.exec(path);
  if (botMatch) {
    if (verb !== 'GET' && verb !== 'PATCH' && verb !== 'DELETE') return denied;
    const botId = botMatch[1];
    if (botId.length > 0 && botIdSet(memberBotIds).has(botId)) {
      return { allow: true, mode: 'member_bot', botId };
    }
    return denied;
  }

  const messagesMatch = BOT_MESSAGES_ROUTE.exec(path);
  if (messagesMatch) {
    if (verb !== 'GET' && verb !== 'POST') return denied;
    const botId = messagesMatch[1];
    if (botId.length > 0 && botIdSet(memberBotIds).has(botId)) {
      return { allow: true, mode: 'member_bot_messages', botId };
    }
    return denied;
  }

  for (const [allowedMethod, pattern] of MEMBER_MY_APPS_ROUTES) {
    if (verb === allowedMethod && pattern.test(path)) {
      return { allow: true, mode: 'member_my_apps' };
    }
  }

  return denied;
}

/**
 * Rebuild a session reply for a member phone from an explicit allowlist: only
 * the member display name and chat capability. Owner email, account id,
 * analytics, settings, initialState, tokens and unknown keys are dropped.
 * @param {unknown} session
 * @param {unknown} memberLabel
 * @returns {{ user: { name: string }, capabilities: { chat: true } }}
 */
export function scrubSessionForMember(session, memberLabel) {
  void session;
  const name =
    typeof memberLabel === 'string' && memberLabel.trim() !== ''
      ? memberLabel.trim()
      : 'Member';
  return {
    user: { name },
    capabilities: { chat: true },
  };
}

/**
 * Scrub a state reply for a member phone: no owner main chat, only the
 * member's own bots/turns/activity/tasks/schedules projected to field
 * allowlists, plus the member's own default bot messages. A stable threadId
 * and hasMore:false keep the mobile AppProvider out of its loading state.
 * Unknown top-level keys are dropped (fail-closed).
 * @param {unknown} state
 * @param {Set<string> | string[] | Iterable<string> | null | undefined} memberBotIds
 * @param {{ profileId?: unknown, memberScheduleIds?: unknown, scheduleIds?: unknown, defaultMessages?: unknown }} [options]
 * @returns {{ threadId: string, hasMore: false, messages: unknown[], bots: unknown[], turns: unknown[], activity: unknown[], tasks: unknown[], schedules: unknown[], approvals: unknown[], ready: true }}
 */
export function scrubStateForMember(state, memberBotIds, options = {}) {
  const source =
    state && typeof state === 'object' && !Array.isArray(state)
      ? /** @type {Record<string, unknown>} */ (state)
      : {};
  const opts = options && typeof options === 'object' ? /** @type {any} */ (options) : {};
  const profileId = typeof opts.profileId === 'string' ? opts.profileId : '';
  const ids = botIdSet(memberBotIds);
  const scheduleIds = botIdSet(opts.memberScheduleIds ?? opts.scheduleIds);
  const ownBots = Array.isArray(source.bots)
    ? source.bots
        .filter(
          (item) =>
            item &&
            typeof item === 'object' &&
            typeof /** @type {any} */ (item).id === 'string' &&
            ids.has(/** @type {any} */ (item).id),
        )
        .map(scrubBotForMember)
        .filter(Boolean)
    : [];
  const ownByBotId = (value, fields) =>
    Array.isArray(value)
      ? value
          .filter(
            (item) =>
              item &&
              typeof item === 'object' &&
              typeof /** @type {any} */ (item).botId === 'string' &&
              ids.has(/** @type {any} */ (item).botId),
          )
          .map((item) =>
            fields === ACTIVITY_FIELDS
              ? scrubActivityForMember(item)
              : pickFields(/** @type {Record<string, unknown>} */ (item), fields),
          )
          .filter(Boolean)
      : [];
  const ownTasks = Array.isArray(source.tasks)
    ? source.tasks
        .filter(
          (item) =>
            item &&
            typeof item === 'object' &&
            typeof /** @type {any} */ (item).botId === 'string' &&
            ids.has(/** @type {any} */ (item).botId),
        )
        .map(scrubTaskForMember)
        .filter(Boolean)
    : [];
  const ownSchedules = Array.isArray(source.schedules)
    ? source.schedules
        .filter(
          (item) =>
            item &&
            typeof item === 'object' &&
            typeof /** @type {any} */ (item).id === 'string' &&
            scheduleIds.has(/** @type {any} */ (item).id),
        )
        .map(scrubScheduleForMember)
        .filter(Boolean)
    : [];
  const messages = Array.isArray(opts.defaultMessages)
    ? opts.defaultMessages.map(scrubMessageForMember).filter(Boolean)
    : [];
  return {
    threadId: profileId ? `member-thread-${profileId}` : 'member-thread',
    hasMore: false,
    messages,
    bots: ownBots,
    turns: ownByBotId(source.turns, TURN_FIELDS),
    activity: ownByBotId(source.activity, ACTIVITY_FIELDS),
    tasks: ownTasks,
    schedules: ownSchedules,
    approvals: [],
    ready: true,
  };
}

/**
 * Scrub one SSE event for a member phone. The real engine sends only
 * `data: {"type": ...}` frames; the type comes from data.type when present,
 * otherwise from an explicit event line. Only allowlisted types and exact
 * field names pass. Owner main-chat and other-bot events are dropped (null).
 * Heartbeat and ping payloads always become the fixed constant object.
 * @param {unknown} eventName
 * @param {unknown} data
 * @param {Set<string> | string[] | Iterable<string> | null | undefined} memberBotIds
 * @returns {unknown}
 */
export function scrubSseEventForMember(eventName, data, memberBotIds) {
  const name = typeof eventName === 'string' ? eventName.toLowerCase() : '';
  const ids = botIdSet(memberBotIds);
  if (name === 'heartbeat' || name === 'ping') return { ...MEMBER_SSE_PING };
  if (name === 'state') return scrubStateForMember(data, ids);
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const source = /** @type {Record<string, unknown>} */ (data);
  const declared = typeof source.type === 'string' ? source.type.toLowerCase() : '';
  const type = declared || (name === 'message' || name === '' ? '' : name);

  if (type === 'state') return scrubStateForMember(data, ids);
  if (type === 'refresh') return { type: 'refresh' };
  if (type === 'chrome') return { type: 'chrome' };
  if (type === 'trace') return { type: 'trace' };
  if (type === 'delta') {
    const botId = source.botId;
    if (typeof botId !== 'string' || !ids.has(botId)) return null;
    /** @type {Record<string, unknown>} */
    const out = { type: 'delta', botId };
    if (typeof source.text === 'string') out.text = source.text;
    if (typeof source.streamId === 'string') out.streamId = source.streamId;
    if (typeof source.done === 'boolean') out.done = source.done;
    return out;
  }
  if (type === 'activity') {
    const items = Array.isArray(source.items)
      ? source.items
          .map(scrubActivityForMember)
          .filter((item) => item && typeof item.botId === 'string' && ids.has(item.botId))
      : [];
    return { type: 'activity', items };
  }
  return null;
}
