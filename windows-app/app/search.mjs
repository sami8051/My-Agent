// TASK-2S: Search everything for My Agent on Windows.
// One read-only search across chats and messages, files and artifacts, My apps
// and their items, schedules, reminders and to-dos, and memory notes and skills.
// Nothing is stored here: the search asks the local engine and the local My apps
// service on demand, with short timeouts so one slow or off source never blocks
// the rest. The module is pure (no Electron imports) so it can be tested alone.

export const SEARCH_KINDS = ['all', 'chats', 'files', 'apps', 'tasks', 'memory'];
export const DEFAULT_SEARCH_LIMIT = 40;
export const MAX_SEARCH_LIMIT = 100;
export const MAX_QUERY_LENGTH = 200;
export const APPS_OFF_WARNING =
  'My apps is not running on this PC, so My apps results are not shown.';

const SOURCE_TIMEOUT_MS = 2500;
const ITEM_TIMEOUT_MS = 2500;
const ITEM_CONCURRENCY = 4;
const MAX_BOT_CHATS = 50;

const ALLOWED_FIELDS = ['query', 'kind', 'from', 'to', 'limit'];
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isRealDate(value) {
  const match = DATE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1];
}

/**
 * Validate one search request from the window.
 * Only query, kind, from, to and limit are allowed. Dates are real
 * YYYY-MM-DD days, from must not be after to, and limit is clamped to 1..100.
 * @returns {{ ok: true, query: string, kind: string, from: string | null, to: string | null, limit: number } | { ok: false, message: string }}
 */
export function validateSearchQuery(payload) {
  if (!isPlain(payload)) return { ok: false, message: 'The search request is not valid.' };
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_FIELDS.includes(key)) {
      return { ok: false, message: `The field "${String(key).slice(0, 40)}" is not allowed.` };
    }
  }
  if (typeof payload.query !== 'string') {
    return { ok: false, message: 'Type something to search for.' };
  }
  const query = payload.query.trim();
  const length = Array.from(query).length;
  if (length < 1 || length > MAX_QUERY_LENGTH) {
    return { ok: false, message: `The search text must be 1 to ${MAX_QUERY_LENGTH} characters.` };
  }
  let kind = 'all';
  if (payload.kind !== undefined && payload.kind !== null) {
    if (typeof payload.kind !== 'string' || !SEARCH_KINDS.includes(payload.kind)) {
      return { ok: false, message: 'Choose one of the search kinds.' };
    }
    kind = payload.kind;
  }
  const readDate = (name, value) => {
    if (value === undefined || value === null || value === '') return { ok: true, value: null };
    if (typeof value !== 'string' || !isRealDate(value)) {
      return { ok: false, message: `${name} must be a real date in the form YYYY-MM-DD.` };
    }
    return { ok: true, value };
  };
  const from = readDate('from', payload.from);
  if (!from.ok) return from;
  const to = readDate('to', payload.to);
  if (!to.ok) return to;
  if (from.value && to.value && from.value > to.value) {
    return { ok: false, message: 'The from date must not be after the to date.' };
  }
  let limit = DEFAULT_SEARCH_LIMIT;
  if (payload.limit !== undefined && payload.limit !== null && payload.limit !== '') {
    if (
      typeof payload.limit !== 'number' ||
      !Number.isFinite(payload.limit) ||
      !Number.isInteger(payload.limit)
    ) {
      return { ok: false, message: 'The result limit must be a whole number.' };
    }
    limit = Math.max(1, Math.min(MAX_SEARCH_LIMIT, payload.limit));
  }
  return { ok: true, query, kind, from: from.value, to: to.value, limit };
}

function toLower(text) {
  return String(text ?? '').toLocaleLowerCase();
}

function collapse(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function matches(text, needle) {
  return toLower(text).includes(needle);
}

function snippet(text, needle, max = 220) {
  const clean = collapse(text);
  if (clean.length <= max) return clean;
  const index = toLower(clean).indexOf(needle);
  if (index < 0) return `${clean.slice(0, max - 1).trimEnd()}…`;
  const start = Math.max(0, index - Math.floor((max - needle.length) / 2));
  const part = clean.slice(start, start + max).trim();
  return `${start > 0 ? '…' : ''}${part}${start + max < clean.length ? '…' : ''}`;
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function engineJson(engineCall, path, timeoutMs) {
  if (typeof engineCall !== 'function') throw new Error('My Agent is not available.');
  const answer = await withTimeout(
    Promise.resolve().then(() =>
      engineCall(path, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      }),
    ),
    timeoutMs + 250,
  );
  if (!answer || typeof answer !== 'object') throw new Error('My Agent did not answer.');
  const status = typeof answer.status === 'number' ? answer.status : 200;
  const body = typeof answer.json === 'function' ? await answer.json() : answer.json;
  const ok = answer.ok === undefined ? status >= 200 && status < 300 : answer.ok === true;
  if (!ok || status >= 400) throw new Error('My Agent did not answer.');
  return body;
}

async function serviceJson(serviceCall, method, apiPath, timeoutMs) {
  if (typeof serviceCall !== 'function') throw new Error('My apps is not available.');
  const answer = await withTimeout(
    Promise.resolve().then(() => serviceCall(method, apiPath, { timeoutMs })),
    timeoutMs + 250,
  );
  if (!answer || typeof answer !== 'object') throw new Error('My apps did not answer.');
  const status = Number(answer.status ?? 0);
  if (status === 0 || status >= 400) throw new Error('My apps did not answer.');
  if (answer.json === undefined || answer.json === null) {
    throw new Error('My apps did not answer.');
  }
  return answer.json;
}

async function mapLimited(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  }
  const workers = Math.min(Math.max(1, limit), items.length);
  await Promise.all(Array.from({ length: workers }, run));
  return results;
}

function dayOf(at) {
  if (typeof at === 'string' && at.trim() !== '') {
    const text = at.trim();
    const match = /^(\d{4}-\d{2}-\d{2})/.exec(text);
    if (match) return match[1];
    const time = Date.parse(text);
    if (Number.isFinite(time)) return new Date(time).toISOString().slice(0, 10);
    return null;
  }
  if (typeof at === 'number' && Number.isFinite(at)) {
    return new Date(at).toISOString().slice(0, 10);
  }
  if (at instanceof Date && !Number.isNaN(at.getTime())) {
    return at.toISOString().slice(0, 10);
  }
  return null;
}

function inDateRange(result, from, to) {
  if (!from && !to) return true;
  const day = dayOf(result.at);
  if (!day) return false;
  if (from && day < from) return false;
  if (to && day > to) return false;
  return true;
}

function normalizeAt(value) {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  return null;
}

async function searchChats({ engineCall, query, needle }) {
  const [state, mainMessages] = await Promise.all([
    engineJson(engineCall, '/api/state', SOURCE_TIMEOUT_MS).catch(() => null),
    engineJson(engineCall, `/api/messages/search?q=${encodeURIComponent(query)}`, SOURCE_TIMEOUT_MS),
  ]);
  const bots = state && Array.isArray(state.bots) ? state.bots : [];
  const botNames = new Map();
  const botIds = [];
  for (const bot of bots) {
    if (!bot || typeof bot !== 'object' || typeof bot.id !== 'string' || !bot.id) continue;
    if (typeof bot.name === 'string') botNames.set(bot.id, bot.name);
    botIds.push(bot.id);
  }
  const results = [];
  const addMessages = (messages, fallbackBotId) => {
    if (!Array.isArray(messages)) return;
    for (const message of messages) {
      if (!message || typeof message !== 'object' || typeof message.id !== 'string') continue;
      const botId =
        typeof message.botId === 'string' && message.botId
          ? message.botId
          : fallbackBotId || undefined;
      const botName = botId ? botNames.get(botId) : undefined;
      const title = botId ? (botName ? `Chat with ${botName}` : 'Chat') : 'Main chat';
      const rawText =
        typeof message.snippet === 'string' && message.snippet.trim()
          ? message.snippet
          : typeof message.text === 'string'
            ? message.text
            : '';
      results.push({
        kind: 'chats',
        id: message.id,
        title,
        snippet: snippet(rawText, needle),
        at: normalizeAt(message.createdAt),
        route: botId ? `/bot/${botId}` : '/',
        messageId: message.id,
        ...(botId ? { botId } : {}),
      });
    }
  };
  addMessages(mainMessages, undefined);
  const botLists = await mapLimited(botIds.slice(0, MAX_BOT_CHATS), ITEM_CONCURRENCY, (botId) =>
    engineJson(
      engineCall,
      `/api/messages/search?q=${encodeURIComponent(query)}&botId=${encodeURIComponent(botId)}`,
      SOURCE_TIMEOUT_MS,
    ).catch(() => []),
  );
  for (let index = 0; index < botLists.length; index += 1) {
    addMessages(botLists[index], botIds[index]);
  }
  return results;
}

async function searchFiles({ engineCall, needle }) {
  const body = await engineJson(engineCall, '/api/artifacts', SOURCE_TIMEOUT_MS);
  const list = Array.isArray(body)
    ? body
    : body && Array.isArray(body.artifacts)
      ? body.artifacts
      : [];
  const results = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) continue;
    const artifact =
      item.version && item.version.artifact && typeof item.version.artifact === 'object'
        ? item.version.artifact
        : {};
    const name =
      typeof artifact.name === 'string'
        ? artifact.name
        : typeof item.name === 'string'
          ? item.name
          : '';
    const mimeType =
      typeof artifact.mimeType === 'string'
        ? artifact.mimeType
        : typeof item.mimeType === 'string'
          ? item.mimeType
          : '';
    const type = typeof item.type === 'string' ? item.type : '';
    const title =
      collapse(
        typeof item.title === 'string' && item.title.trim() ? item.title : name || 'File',
      ) || 'File';
    if (!matches([title, name, type, mimeType].join(' '), needle)) continue;
    const detail = [type || 'File', name && name !== title ? name : '', mimeType]
      .filter(Boolean)
      .join(' · ');
    results.push({
      kind: 'files',
      id: item.id,
      title,
      snippet: snippet(detail || title, needle),
      at: normalizeAt(
        item.createdAt ?? (item.version && item.version.createdAt) ?? null,
      ),
      route: '/library',
      artifactId: item.id,
    });
  }
  return results;
}

async function searchApps({ serviceCall, query, needle }) {
  const body = await serviceJson(serviceCall, 'GET', '/api/apps', SOURCE_TIMEOUT_MS);
  const apps = Array.isArray(body) ? body : body && Array.isArray(body.apps) ? body.apps : [];
  const results = [];
  const itemLists = await mapLimited(apps, ITEM_CONCURRENCY, async (app) => {
    if (!app || typeof app !== 'object' || typeof app.id !== 'string' || !app.id) return [];
    const appId = app.id;
    const name = collapse(app.name || 'My app') || 'My app';
    const description = typeof app.description === 'string' ? app.description : '';
    if (matches(`${name} ${description}`, needle)) {
      results.push({
        kind: 'apps',
        id: appId,
        title: name,
        snippet: snippet(description || 'My app', needle),
        at: normalizeAt(app.updatedAt ?? app.createdAt ?? null),
        route: `/my-apps/${appId}`,
        appId,
      });
    }
    let itemsBody;
    try {
      itemsBody = await serviceJson(
        serviceCall,
        'GET',
        `/api/apps/${encodeURIComponent(appId)}/items`,
        ITEM_TIMEOUT_MS,
      );
    } catch {
      return [];
    }
    const items = itemsBody && Array.isArray(itemsBody.items) ? itemsBody.items : [];
    const found = [];
    for (const item of items) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) continue;
      const fields = Object.entries(item)
        .filter(
          ([key, value]) =>
            !['id', 'collection', 'createdAt', 'updatedAt'].includes(key) &&
            typeof value === 'string' &&
            value.trim() !== '',
        )
        .map(([, value]) => collapse(value));
      const collection = typeof item.collection === 'string' ? item.collection : '';
      if (!matches([...fields, collection].join(' '), needle)) continue;
      const titleText = fields.find((value) => value) || name;
      const title =
        Array.from(titleText).length > 200
          ? `${Array.from(titleText).slice(0, 199).join('')}…`
          : titleText;
      const detail = fields.length ? fields.join(' · ') : collection || name;
      found.push({
        kind: 'apps',
        id: `${appId}:${item.id}`,
        title,
        snippet: snippet(detail, needle),
        at: normalizeAt(item.updatedAt ?? item.createdAt ?? null),
        route: `/my-apps/${appId}`,
        appId,
        itemId: item.id,
      });
    }
    return found;
  });
  for (const list of itemLists) if (Array.isArray(list)) results.push(...list);
  return results;
}

async function searchSchedules({ engineCall, needle }) {
  const body = await engineJson(engineCall, '/api/schedules', SOURCE_TIMEOUT_MS);
  const list = Array.isArray(body)
    ? body
    : body && Array.isArray(body.schedules)
      ? body.schedules
      : [];
  const results = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) continue;
    const title = collapse(item.title || 'Scheduled task') || 'Scheduled task';
    const prompt = typeof item.prompt === 'string' ? item.prompt : '';
    if (!matches(`${title} ${prompt}`, needle)) continue;
    const at = normalizeAt(
      item.nextRun ?? item.runAt ?? (item.lastRun && item.lastRun.createdAt) ?? null,
    );
    results.push({
      kind: 'tasks',
      id: item.id,
      title,
      snippet: snippet(prompt || `Scheduled task · ${item.kind || 'schedule'}`, needle),
      at,
      route: '/tasks',
      scheduleId: item.id,
    });
  }
  return results;
}

async function searchReminders({ serviceCall, needle }) {
  const body = await serviceJson(serviceCall, 'GET', '/api/reminders?full=1', SOURCE_TIMEOUT_MS);
  const list = body && Array.isArray(body.reminders)
    ? body.reminders
    : Array.isArray(body)
      ? body
      : [];
  const results = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) continue;
    const title = collapse(item.text || 'Task') || 'Task';
    const note = typeof item.note === 'string' ? item.note : '';
    if (!matches(`${title} ${note}`, needle)) continue;
    const kindLabel = item.kind === 'timed' ? 'Reminder' : 'To-do';
    const when =
      item.kind === 'timed'
        ? [item.date, item.time].filter((value) => typeof value === 'string' && value).join(' ')
        : item.due
          ? `Due ${item.due}`
          : '';
    const detail = [kindLabel, when, note].filter(Boolean).join(' · ');
    let at = null;
    if (typeof item.date === 'string' && item.date) {
      at = `${item.date}${typeof item.time === 'string' && item.time ? `T${item.time}:00` : ''}`;
    } else if (typeof item.due === 'string' && item.due) {
      at = item.due;
    } else {
      at = normalizeAt(item.updatedAt ?? item.createdAt ?? item.doneAt ?? null);
    }
    results.push({
      kind: 'tasks',
      id: item.id,
      title,
      snippet: snippet(detail || title, needle),
      at,
      route: '/reminders',
      reminderId: item.id,
    });
  }
  return results;
}

async function searchMemory({ engineCall, needle }) {
  const body = await engineJson(engineCall, '/api/memory', SOURCE_TIMEOUT_MS);
  const notes = body && Array.isArray(body.notes) ? body.notes : [];
  const skills = body && Array.isArray(body.skills) ? body.skills : [];
  const results = [];
  for (const note of notes) {
    if (!note || typeof note !== 'object') continue;
    const path = typeof note.path === 'string' ? note.path : '';
    if (!path) continue;
    const area = typeof note.area === 'string' ? note.area : '';
    const text = typeof note.text === 'string' ? note.text : '';
    if (!matches(`${path} ${area} ${text}`, needle)) continue;
    results.push({
      kind: 'memory',
      id: `note:${path}`,
      title: path,
      snippet: snippet(text || path, needle),
      at: normalizeAt(note.updated ?? null),
      route: '/memory',
      memoryKind: 'note',
    });
  }
  for (const skill of skills) {
    if (!skill || typeof skill !== 'object') continue;
    const name = typeof skill.name === 'string' ? skill.name : '';
    if (!name) continue;
    const description = typeof skill.description === 'string' ? skill.description : '';
    const text = typeof skill.body === 'string' ? skill.body : '';
    if (!matches(`${name} ${description} ${text}`, needle)) continue;
    results.push({
      kind: 'memory',
      id: `skill:${name}`,
      title: name,
      snippet: snippet(description || text || name, needle),
      at: normalizeAt(skill.updated ?? null),
      route: '/memory',
      memoryKind: 'skill',
    });
  }
  return results;
}

function rankScore(result, needle) {
  const title = toLower(result.title);
  if (title === needle) return 3;
  if (title.startsWith(needle)) return 2;
  if (title.includes(needle)) return 1;
  return 0;
}

function timeOf(result) {
  const time = result.at ? Date.parse(result.at) : Number.NaN;
  return Number.isFinite(time) ? time : 0;
}

/**
 * Run one unified search. The window never calls a source itself: the main
 * process gives narrow callbacks for the local engine and the local My apps
 * service, and this function fans out only to the sources the kind needs.
 * @returns {Promise<{ ok: true, results: Array<Record<string, unknown>>, counts: Record<string, number>, warnings: string[] } | { ok: false, message: string }>}
 */
export async function runUnifiedSearch(input) {
  if (!isPlain(input)) return { ok: false, message: 'The search request is not valid.' };
  const checked = validateSearchQuery({
    query: input.query,
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    ...(input.from !== undefined ? { from: input.from } : {}),
    ...(input.to !== undefined ? { to: input.to } : {}),
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  });
  if (!checked.ok) return checked;
  const { query, kind, from, to, limit } = checked;
  const needle = toLower(query);
  const { engineCall, serviceCall } = input;
  const warnings = [];
  const warn = (message) => {
    if (message && !warnings.includes(message)) warnings.push(message);
  };
  const want = (name) => kind === 'all' || kind === name;

  const [chatResults, fileResults, appResults, scheduleResults, reminderResults, memoryResults] =
    await Promise.all([
      want('chats')
        ? searchChats({ engineCall, query, needle }).catch(() => {
            warn('Chats could not be searched right now.');
            return [];
          })
        : Promise.resolve([]),
      want('files')
        ? searchFiles({ engineCall, needle }).catch(() => {
            warn('Files could not be searched right now.');
            return [];
          })
        : Promise.resolve([]),
      want('apps')
        ? searchApps({ serviceCall, query, needle }).catch(() => {
            warn(APPS_OFF_WARNING);
            return [];
          })
        : Promise.resolve([]),
      want('tasks')
        ? searchSchedules({ engineCall, needle }).catch(() => {
            warn('Schedules could not be searched right now.');
            return [];
          })
        : Promise.resolve([]),
      want('tasks')
        ? searchReminders({ serviceCall, needle }).catch(() => {
            warn(APPS_OFF_WARNING);
            return [];
          })
        : Promise.resolve([]),
      want('memory')
        ? searchMemory({ engineCall, needle }).catch(() => {
            warn('Memory could not be searched right now.');
            return [];
          })
        : Promise.resolve([]),
    ]);

  const all = [
    ...(Array.isArray(chatResults) ? chatResults : []),
    ...(Array.isArray(fileResults) ? fileResults : []),
    ...(Array.isArray(appResults) ? appResults : []),
    ...(Array.isArray(scheduleResults) ? scheduleResults : []),
    ...(Array.isArray(reminderResults) ? reminderResults : []),
    ...(Array.isArray(memoryResults) ? memoryResults : []),
  ];
  const filtered = all.filter((result) => inDateRange(result, from, to));
  const sorted = [...filtered].sort(
    (first, second) =>
      rankScore(second, needle) - rankScore(first, needle) ||
      timeOf(second) - timeOf(first) ||
      String(first.title).localeCompare(String(second.title)),
  );
  const seen = new Set();
  const unique = [];
  for (const result of sorted) {
    const key = `${result.kind}:${result.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(result);
  }
  const counts = { all: unique.length, chats: 0, files: 0, apps: 0, tasks: 0, memory: 0 };
  for (const result of unique) {
    if (Object.hasOwn(counts, result.kind) && result.kind !== 'all') counts[result.kind] += 1;
  }
  return {
    ok: true,
    results: unique.slice(0, limit),
    counts,
    warnings,
  };
}

export default {
  SEARCH_KINDS,
  DEFAULT_SEARCH_LIMIT,
  MAX_SEARCH_LIMIT,
  MAX_QUERY_LENGTH,
  APPS_OFF_WARNING,
  validateSearchQuery,
  runUnifiedSearch,
};
