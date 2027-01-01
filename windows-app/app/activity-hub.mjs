// TASK-3A: One calm Activity page for My Agent on Windows.
// Pure helpers (no Electron imports) so they can be tested alone:
// - classifyActionKind: read / sent / deleted / paid / other for any entry.
// - summarizeLast7Days: the last 7 days grouped by app or source, with safe
//   redacted summaries (never raw tokens, keys or passwords) and counts.
// - normalizeRunningTasks: running jobs and tasks from the local engine.
// - validateSteerSentence: one short sentence that changes a running task.
// - getActivitySnapshot: one read-only snapshot from the local engine and the
//   optional local My apps service, with short timeouts and no token leaks.

export const ACTIVITY_WINDOW_DAYS = 7;
export const MAX_ACTIVITY_ENTRIES = 500;
export const MAX_STEER_LENGTH = 400;

const DAY_MS = 86_400_000;
const SOURCE_TIMEOUT_MS = 2500;

const PAID_WORDS =
  /\b(pay|paid|paying|payment|purchase[ds]?|buy|bought|checkout|order(?:ed)?|invoice[ds]?|charge[ds]?|billing|bill|subscription|refund|stripe|donat(?:e|ed|ion)|spend|spent)\b/i;
const DELETE_WORDS =
  /\b(delete[ds]?|deleting|deletion|remov(?:e|ed|ing)|trash(?:ed|ing)?|eras(?:e|ed|ing)|discard(?:ed)?|clear(?:ed)?|purge[ds]?|wipe[ds]?)\b/i;
const SENT_WORDS =
  /\b(send|sending|sent|repl(?:y|ied)|post(?:ed|ing)?|share[ds]?|sharing|publish(?:ed)?|upload(?:ed)?|invit(?:e|ed)|notif(?:y|ied)|transmit(?:ted)?)\b/i;
const READ_WORDS =
  /\b(read|reading|fetch(?:ed|ing)?|get|getting|list(?:ed|ing)?|search(?:ed|ing)?|view(?:ed|ing)?|open(?:ed|ing)?|check(?:ed|ing)?|brows(?:e|ed|ing)|inspect(?:ed|ing)?|scan(?:ned|ning)?|watch(?:ed|ing)?|listen(?:ed|ing)?|find|found|look(?:ed|ing)?|summary|snapshot)\b/i;

const EXPLICIT_KINDS = {
  read: 'read',
  reading: 'read',
  fetch: 'read',
  sent: 'sent',
  send: 'sent',
  deleted: 'deleted',
  delete: 'deleted',
  removed: 'deleted',
  paid: 'paid',
  pay: 'paid',
  payment: 'paid',
  purchase: 'paid',
  bought: 'paid',
};

const RUNNING_STATUSES = new Set([
  'running',
  'working',
  'queued',
  'active',
  'processing',
  'in_progress',
  'in-progress',
  'starting',
  'making',
  'pending',
  'needs_you',
]);

const STOPPED_STATUSES = new Set([
  'done',
  'completed',
  'complete',
  'finished',
  'cancelled',
  'canceled',
  'failed',
  'closed',
  'stopped',
  'error',
  'idle',
  'succeeded',
  'waiting',
  'scheduled',
]);

const SOURCE_LABELS = {
  chat: 'Chat',
  task: 'Task',
  started: 'Task My Agent started',
  schedule: 'Schedule',
  event: 'App event',
  check: 'Activity check',
  resume: 'Continued work',
  web: 'Chat',
};

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function collapse(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return '';
}

function toFiniteNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return null;
}

function normalizeAt(value) {
  if (typeof value === 'string' && value.trim() !== '') {
    const time = Date.parse(value.trim());
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  return null;
}

function roundMoney(value) {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function slug(value) {
  return collapse(value)
    .toLocaleLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Make one summary safe to show: collapse spaces, remove auth headers, tokens,
 * keys and passwords, then cap the length.
 */
function redactText(value, max = 220) {
  let text = collapse(value);
  if (!text) return '';
  text = text
    .replace(
      /\b(?:authorization|proxy-authorization)\s*[:=]\s*(?:bearer\s+|basic\s+)?[^\s,;]+/gi,
      'authorization=[redacted]',
    )
    .replace(/\bbearer\s+[A-Za-z0-9._~+/=-]{4,}/gi, 'bearer [redacted]')
    .replace(
      /\b(password|passwd|pwd|passcode|token|access[_-]?token|refresh[_-]?token|api[_-]?key|secret|client[_-]?secret|session[_-]?id)\s+is\s+\S+/gi,
      '$1 is [redacted]',
    )
    .replace(
      /\b(password|passwd|pwd|passcode|token|access[_-]?token|refresh[_-]?token|api[_-]?key|secret|client[_-]?secret|session[_-]?id)\s*[:=]\s*["']?[^\s"'&,;]+/gi,
      '$1=[redacted]',
    )
    .replace(/([?&](?:token|key|api_key|apikey|access_token|password|secret|auth|code)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/\b(?:sk|pk|api|key|tok|ghp|gho|ghs|ghu|xox[baprs]|eyJ)[-_][A-Za-z0-9._-]{6,}\b/g, '[redacted]')
    .replace(/\b[A-Za-z0-9_+/=-]{32,}\b/g, '[redacted]');
  if (text.length > max) text = `${text.slice(0, max - 1).trimEnd()}…`;
  return text;
}

/**
 * Classify one audit or activity entry into read, sent, deleted, paid or other.
 * An explicit kind wins, then a positive amount or cost, then clear words in
 * the action, verb, tool or summary.
 * @param {unknown} entry
 * @returns {'read' | 'sent' | 'deleted' | 'paid' | 'other'}
 */
export function classifyActionKind(entry) {
  const item = typeof entry === 'string' ? { action: entry } : isPlain(entry) ? entry : {};
  for (const key of ['kind', 'type', 'category', 'actionKind', 'operation', 'verb']) {
    const value = typeof item[key] === 'string' ? item[key].trim().toLowerCase() : '';
    if (value && Object.hasOwn(EXPLICIT_KINDS, value)) return EXPLICIT_KINDS[value];
  }
  for (const key of ['amount', 'amountUsd', 'price', 'totalUsd', 'paidUsd']) {
    const value = toFiniteNumber(item[key]);
    if (value !== null && value > 0) return 'paid';
  }
  const text = [
    item.action,
    item.verb,
    item.tool,
    item.kind,
    item.title,
    item.summary,
    item.description,
    item.name,
    item.label,
    typeof entry === 'string' ? entry : '',
  ]
    .filter((value) => typeof value === 'string' && value.trim() !== '')
    .join(' ');
  if (!text) return 'other';
  if (PAID_WORDS.test(text)) return 'paid';
  if (DELETE_WORDS.test(text)) return 'deleted';
  if (SENT_WORDS.test(text)) return 'sent';
  if (READ_WORDS.test(text)) return 'read';
  return 'other';
}

/**
 * Group entries from the last 7 days by app or source. Each item has an ISO
 * timestamp, action kind, safe action and summary text, and optional cost.
 * @param {unknown[]} entries
 * @param {number} [nowMs]
 */
export function summarizeLast7Days(entries, nowMs = Date.now()) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const cutoff = now - ACTIVITY_WINDOW_DAYS * DAY_MS;
  const list = Array.isArray(entries) ? entries : [];
  const collected = [];
  let index = 0;

  for (const raw of list) {
    index += 1;
    if (!isPlain(raw)) continue;
    const at = normalizeAt(
      raw.at ?? raw.timestamp ?? raw.time ?? raw.ts ?? raw.createdAt ?? raw.date ?? raw.when,
    );
    if (!at) continue;
    const time = Date.parse(at);
    if (!Number.isFinite(time) || time < cutoff || time > now) continue;

    const kind = classifyActionKind(raw);
    const appName =
      collapse(
        firstString(raw.appName, raw.app, raw.sourceName, raw.service, raw.source, raw.channel, 'Other'),
      ) || 'Other';
    let appId = collapse(
      firstString(raw.appId, raw.app, raw.sourceId, raw.service, raw.source, raw.channel),
    );
    appId = slug(appId) || slug(appName) || 'other';
    const action = redactText(
      firstString(raw.action, raw.verb, raw.tool, raw.kind, raw.operation, kind),
      120,
    );
    const summary = redactText(
      firstString(raw.summary, raw.title, raw.description, raw.text, raw.name, action),
      240,
    );
    const costValue = toFiniteNumber(
      raw.costUsd ?? raw.cost ?? raw.amountUsd ?? raw.price ?? raw.amount ?? null,
    );
    const costUsd = costValue !== null && costValue >= 0 ? roundMoney(costValue) : null;
    const id = firstString(raw.id, raw.entryId, raw.key) || `${appId}:${time}:${index}`;
    collected.push({
      id,
      time,
      item: {
        id,
        at,
        kind,
        action,
        summary,
        costUsd,
        appName,
        appId,
      },
    });
  }

  collected.sort((first, second) => second.time - first.time || String(second.item.id).localeCompare(String(first.item.id)));
  const limited = collected.slice(0, MAX_ACTIVITY_ENTRIES);

  const groups = new Map();
  const totals = { read: 0, sent: 0, deleted: 0, paid: 0, total: 0, totalCostUsd: 0 };
  for (const { item } of limited) {
    const key = item.appId;
    let group = groups.get(key);
    if (!group) {
      group = {
        appId: item.appId,
        appName: item.appName,
        counts: { read: 0, sent: 0, deleted: 0, paid: 0, other: 0, total: 0, totalCostUsd: 0 },
        items: [],
      };
      groups.set(key, group);
    }
    group.counts[item.kind] += 1;
    group.counts.total += 1;
    if (item.costUsd !== null) group.counts.totalCostUsd = roundMoney(group.counts.totalCostUsd + item.costUsd);
    group.items.push(item);

    if (Object.hasOwn(totals, item.kind)) totals[item.kind] += 1;
    totals.total += 1;
    if (item.costUsd !== null) totals.totalCostUsd = roundMoney(totals.totalCostUsd + item.costUsd);
  }

  const groupList = [...groups.values()].sort(
    (first, second) =>
      second.counts.total - first.counts.total ||
      first.appName.localeCompare(second.appName) ||
      first.appId.localeCompare(second.appId),
  );

  return {
    windowDays: ACTIVITY_WINDOW_DAYS,
    from: new Date(cutoff).toISOString(),
    to: new Date(now).toISOString(),
    totals,
    groups: groupList,
  };
}

function statusOf(item) {
  return collapse(firstString(item.status, item.state)).toLocaleLowerCase();
}

function isMediaJob(item, kind) {
  const work = collapse(firstString(item.work, item.kind, item.type)).toLocaleLowerCase();
  return (
    Boolean(item.jobId) ||
    kind === 'media' ||
    ['picture', 'video', 'studio', 'media'].includes(work) ||
    (item.waitReason !== undefined && item.progress !== undefined)
  );
}

function progressTextOf(item) {
  const parts = [];
  const progress = toFiniteNumber(item.progress);
  if (progress !== null) {
    const percent = progress > 0 && progress <= 1 ? progress * 100 : progress;
    parts.push(`${Math.round(Math.max(0, Math.min(100, percent)))}%`);
  }
  let detail = firstString(
    item.progressText,
    item.waitReason,
    item.step,
    item.now,
    item.summary,
    item.tool,
    item.message,
  );
  if (!detail && Array.isArray(item.steps) && item.steps.length) {
    const index =
      Number.isInteger(item.stepIndex) && item.stepIndex >= 0
        ? Math.min(item.stepIndex, item.steps.length - 1)
        : 0;
    const step = item.steps[index];
    if (typeof step === 'string' && step.trim()) {
      detail = `${index + 1}/${item.steps.length} · ${step.trim()}`;
    }
  }
  if (detail) parts.push(redactText(detail, 160));
  if (!parts.length) {
    const status = statusOf(item);
    if (status) parts.push(status[0].toUpperCase() + status.slice(1));
  }
  return parts.join(' · ') || 'Working';
}

/**
 * Normalize running jobs or tasks from the engine into one calm list.
 * Accepts an array or an object with tasks, jobs, activity or running arrays.
 * @param {unknown} raw
 * @returns {Array<{ id: string, title: string, app: string, progressText: string, startedAt: string | null, canStop: boolean, canSteer: boolean }>}
 */
export function normalizeRunningTasks(raw) {
  const list = Array.isArray(raw)
    ? raw
    : isPlain(raw) && Array.isArray(raw.tasks)
      ? raw.tasks
      : isPlain(raw) && Array.isArray(raw.jobs)
        ? raw.jobs
        : isPlain(raw) && Array.isArray(raw.activity)
          ? raw.activity
          : isPlain(raw) && Array.isArray(raw.running)
            ? raw.running
            : [];
  const result = [];
  const seen = new Set();

  for (const item of list) {
    if (!isPlain(item)) continue;
    const status = statusOf(item);
    const kind = collapse(firstString(item.kind, item.type)).toLocaleLowerCase();
    const media = isMediaJob(item, kind);
    if (STOPPED_STATUSES.has(status)) {
      if (!(status === 'waiting' && media)) continue;
    }
    const hasDoing = typeof item.doing === 'string' && item.doing.trim() !== '';
    const active =
      item.running === true ||
      RUNNING_STATUSES.has(status) ||
      (status === 'waiting' && media) ||
      (status === '' && hasDoing) ||
      (typeof item.progress === 'number' && !STOPPED_STATUSES.has(status));
    if (!active) continue;

    const id = firstString(item.id, item.taskId, item.jobId, item.turnId, item.runId);
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const title =
      collapse(
        redactText(
          firstString(item.title, item.name, item.prompt, item.step, item.summary, item.now, 'Running task'),
          160,
        ),
      ) || 'Running task';
    const app =
      collapse(
        redactText(
          firstString(
            item.appName,
            item.app,
            item.site,
            item.service,
            item.source,
            item.channel,
            media ? 'My apps' : 'My Agent',
          ),
          80,
        ),
      ) || (media ? 'My apps' : 'My Agent');
    const canStop = typeof item.canStop === 'boolean' ? item.canStop : true;
    const canSteer =
      typeof item.canSteer === 'boolean'
        ? item.canSteer
        : !media && status !== 'needs_you';

    result.push({
      id,
      title,
      app,
      progressText: progressTextOf(item),
      startedAt: normalizeAt(
        item.startedAt ?? item.since ?? item.createdAt ?? item.updatedAt ?? null,
      ),
      canStop,
      canSteer,
    });
  }
  return result;
}

/**
 * Validate one sentence that changes a running task. The sentence is trimmed,
 * must be 1 to 400 characters, and must not contain control characters.
 * @param {unknown} sentence
 * @returns {{ ok: true, sentence: string } | { ok: false, message: string }}
 */
export function validateSteerSentence(sentence) {
  if (typeof sentence !== 'string') {
    return { ok: false, message: 'Type a sentence to change the running task.' };
  }
  const trimmed = sentence.trim();
  if (/[\u0000-\u001f\u007f-\u009f]/.test(trimmed)) {
    return { ok: false, message: 'The sentence must not contain control characters.' };
  }
  const length = Array.from(trimmed).length;
  if (length < 1 || length > MAX_STEER_LENGTH) {
    return { ok: false, message: `The sentence must be 1 to ${MAX_STEER_LENGTH} characters.` };
  }
  return { ok: true, sentence: trimmed };
}

function sourceLabel(value) {
  const text = collapse(value);
  if (!text) return 'Other';
  return SOURCE_LABELS[text.toLowerCase()] || text;
}

function appFromTarget(target) {
  if (typeof target !== 'string' || !target.trim()) return '';
  const text = target.trim();
  if (/^https?:\/\//i.test(text)) {
    try {
      return new URL(text).hostname.replace(/^www\./i, '');
    } catch {
      return '';
    }
  }
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text)) return 'Mail';
  return '';
}

// Turn the local engine's trust/audit entries into flat activity entries.
function trustEntriesToActivity(entries) {
  const list = [];
  if (!Array.isArray(entries)) return list;
  for (const entry of entries) {
    if (!isPlain(entry)) continue;
    const at = normalizeAt(entry.at ?? entry.createdAt ?? entry.time);
    const actions = Array.isArray(entry.actions) ? entry.actions.filter(isPlain) : [];
    if (!actions.length) {
      const appName = sourceLabel(entry.channel || entry.source);
      list.push({
        id: firstString(entry.id) || undefined,
        at,
        appName,
        appId: slug(appName) || 'other',
        action: collapse(firstString(entry.source, entry.channel, 'other')),
        summary: collapse(firstString(entry.title, entry.source, entry.channel, '')),
        costUsd: toFiniteNumber(entry.costUsd),
      });
      continue;
    }
    actions.forEach((action, index) => {
      const label = collapse(firstString(action.label));
      const split = /^([^:]{1,60}):\s*(.+)$/.exec(label);
      const appName = split
        ? split[1].trim()
        : appFromTarget(action.target) || sourceLabel(entry.channel || entry.source);
      const actionText = split ? split[2].trim() : label || 'other';
      list.push({
        id: `${firstString(entry.id) || 'entry'}:${index}`,
        at,
        appName,
        appId: slug(appName) || 'other',
        action: actionText,
        summary: collapse(firstString(entry.title, action.target, actionText)),
        costUsd: index === 0 ? toFiniteNumber(entry.costUsd) : null,
      });
    });
  }
  return list;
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

function joinUrl(base, path) {
  if (typeof base !== 'string' || !base.trim()) return null;
  const clean = base.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(clean)) return null;
  return `${clean}${path}`;
}

async function readJson(fetchImpl, url, key, timeoutMs = SOURCE_TIMEOUT_MS) {
  if (typeof fetchImpl !== 'function' || !url) throw new Error('offline');
  const headers = { accept: 'application/json' };
  if (typeof key === 'string' && key.trim() !== '') {
    headers['x-nod-desktop-token'] = key.trim();
    headers.authorization = `Bearer ${key.trim()}`;
  }
  const answer = await withTimeout(
    Promise.resolve().then(() =>
      fetchImpl(url, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      }),
    ),
    timeoutMs + 250,
  );
  if (!answer || typeof answer !== 'object') throw new Error('offline');
  if (answer.ok === false || (typeof answer.status === 'number' && answer.status >= 400)) {
    throw new Error('offline');
  }
  const body = typeof answer.json === 'function' ? await answer.json().catch(() => null) : answer.json;
  return body ?? null;
}

/**
 * Read one snapshot of running work and the last 7 days of activity. Optional
 * endpoints may be missing or off; the snapshot stays usable and never
 * includes auth headers or keys.
 * @param {{ engineUrl?: string, engineKey?: string, myAppsUrl?: string, myAppsKey?: string, fetchImpl?: Function, nowMs?: number }} input
 */
export async function getActivitySnapshot(input = {}) {
  const options = isPlain(input) ? input : {};
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : globalThis.fetch;
  const now = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  const engineUrl = typeof options.engineUrl === 'string' ? options.engineUrl : '';
  const engineKey = typeof options.engineKey === 'string' ? options.engineKey : '';
  const myAppsUrl = typeof options.myAppsUrl === 'string' ? options.myAppsUrl : '';
  const myAppsKey = typeof options.myAppsKey === 'string' ? options.myAppsKey : '';

  const [tasksBody, trustBody, jobsBody] = await Promise.all([
    readJson(fetchImpl, joinUrl(engineUrl, '/api/tasks'), engineKey).catch(() => null),
    readJson(fetchImpl, joinUrl(engineUrl, '/api/trust/entries'), engineKey).catch(() => null),
    readJson(fetchImpl, joinUrl(myAppsUrl, '/api/media/jobs'), myAppsKey).catch(() => null),
  ]);

  const taskList = Array.isArray(tasksBody)
    ? tasksBody
    : isPlain(tasksBody) && Array.isArray(tasksBody.tasks)
      ? tasksBody.tasks
      : [];
  const jobList = Array.isArray(jobsBody)
    ? jobsBody
    : isPlain(jobsBody) && Array.isArray(jobsBody.jobs)
      ? jobsBody.jobs
      : [];
  const running = [];
  const seen = new Set();
  for (const task of [
    ...normalizeRunningTasks({ tasks: taskList }),
    ...normalizeRunningTasks({ jobs: jobList }),
  ]) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    running.push(task);
  }

  const entries = isPlain(trustBody) && Array.isArray(trustBody.entries)
    ? trustBody.entries
    : Array.isArray(trustBody)
      ? trustBody
      : [];
  const last7Days = summarizeLast7Days(trustEntriesToActivity(entries), now);

  return {
    running,
    last7Days,
    fetchedAt: new Date(now).toISOString(),
  };
}

export default {
  ACTIVITY_WINDOW_DAYS,
  MAX_ACTIVITY_ENTRIES,
  MAX_STEER_LENGTH,
  classifyActionKind,
  summarizeLast7Days,
  normalizeRunningTasks,
  validateSteerSentence,
  getActivitySnapshot,
};
