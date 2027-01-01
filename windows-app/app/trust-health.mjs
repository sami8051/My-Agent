// TASK-2T: Done means done. Proof badges, connection health and low-credit forecast.
// Pure helpers (no Electron imports) for My Agent on Windows:
// - evaluateCompletionProof: shows Done only when a run carries concrete proof
//   (a safe http/https link, a reference ID, or a file/artifact).
// - checkConnectionsHealth: finds connected apps and channels that dropped or expired.
// - evaluateCreditForecast: warns a day ahead when a budget will run out, or at 85% used.
// - getDoneHealthSnapshot: one read-only snapshot from the local engine and local
//   My apps service, with short timeouts and plain-English warnings.

const SOURCE_TIMEOUT_MS = 2500;
const MAX_PROOFS = 6;
const MAX_RECENT_RUNS = 8;

const NEVER_CONNECTED_STATUSES = new Set([
  'available',
  'not_connected',
  'not_configured',
  'never_connected',
]);

const UNHEALTHY_STATUSES = new Set([
  'disconnected',
  'expired',
  'error',
  'needs_reconnect',
  'needs_reauth',
  'auth_error',
  'revoked',
  'offline',
  'unauthorized',
  'invalid',
  'failed',
  'token_expired',
]);

const HEALTHY_STATUSES = new Set([
  'connected',
  'configured',
  'active',
  'ok',
  'healthy',
  'enabled',
]);

const REFERENCE_FIELDS = {
  referenceId: 'Reference ID',
  confirmationId: 'Confirmation ID',
  orderId: 'Order ID',
  ticketId: 'Ticket ID',
  messageId: 'Message ID',
  receiptId: 'Receipt ID',
  recordId: 'Record ID',
  bookingId: 'Booking ID',
  trackingId: 'Tracking ID',
  invoiceId: 'Invoice ID',
  caseId: 'Case ID',
  reservationId: 'Reservation ID',
};

const URL_FIELDS = ['receiptUrl', 'url', 'link', 'proofUrl', 'receiptLink', 'confirmationUrl'];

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

function safeHttpUrl(value) {
  if (typeof value !== 'string') return null;
  if (/["'<>`]/.test(value)) return null;
  let text = value.trim();
  text = text.replace(/^[<(]+/, '').replace(/[>),.;:!?'"]+$/, '');
  if (!text || text.length > 2048) return null;
  if (!/^https?:\/\//i.test(text)) return null;
  if (/[\s\u0000-\u001f]/.test(text)) return null;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return text;
  } catch {
    return null;
  }
}

function normalizeAt(value) {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  return null;
}

/**
 * Inspect one completed run/task and extract concrete proof of what it did.
 * A run is "Done" only when it carries a safe link, a reference ID, or an artifact.
 * @param {unknown} run
 * @returns {{ status: 'confirmed' | 'unconfirmed', badge: 'Done' | 'Not confirmed', reason: string, proofs: Array<{ kind: 'link' | 'reference' | 'artifact', label: string, value: string }> }}
 */
export function evaluateCompletionProof(run) {
  const proofs = [];
  const seen = new Set();
  const texts = [];

  const addProof = (kind, label, value) => {
    if (proofs.length >= MAX_PROOFS) return;
    if (typeof value !== 'string') return;
    const clean = value.trim();
    if (!clean || clean.length > 2048) return;
    const key = `${kind}|${clean.toLocaleLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    proofs.push({ kind, label: label || (kind === 'link' ? 'Link' : kind === 'reference' ? 'Reference' : 'File'), value: clean });
  };

  const collectText = (value, depth = 0) => {
    if (typeof value === 'string') {
      if (value.trim()) texts.push(value);
      return;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      texts.push(String(value));
      return;
    }
    if (Array.isArray(value)) {
      if (depth > 2) return;
      for (const item of value) collectText(item, depth + 1);
      return;
    }
    if (isPlain(value) && depth <= 2) {
      for (const key of [
        'summary',
        'output',
        'result',
        'text',
        'message',
        'note',
        'description',
        'title',
        'subject',
        'body',
        'reply',
      ]) {
        if (value[key] !== undefined) collectText(value[key], depth + 1);
      }
    }
  };

  const addArtifact = (item) => {
    if (typeof item === 'string') {
      const name = item.trim();
      if (!name || name.length > 300) return;
      // A bare string counts only when it looks like a file name, not a bare URL scheme.
      if (/^[a-z][a-z0-9+.-]*:/i.test(name) && !/^https?:\/\//i.test(name)) return;
      if (/^https?:\/\//i.test(name)) {
        const url = safeHttpUrl(name);
        if (url) addProof('link', 'Link', url);
        return;
      }
      addProof('artifact', 'File', name);
      return;
    }
    if (!isPlain(item)) return;
    const name = firstString(item.name, item.filename, item.fileName, item.title, item.label);
    const id = firstString(item.id, item.artifactId, item.fileId, item.key);
    const url = safeHttpUrl(item.url ?? item.href ?? item.downloadUrl ?? item.src);
    const type = firstString(item.mimeType, item.type, item.kind).toLocaleLowerCase();
    if (!name && !id && !url) return;
    const picture = /^image\//.test(type) || type === 'picture' || type === 'image' || type === 'photo';
    addProof('artifact', picture ? 'Picture' : 'File', name || id || url);
  };

  const scan = (object, depth) => {
    if (!isPlain(object) || depth > 2) return;
    for (const key of [
      'summary',
      'output',
      'result',
      'text',
      'message',
      'note',
      'description',
      'title',
      'subject',
      'body',
      'reply',
    ]) {
      if (object[key] !== undefined) collectText(object[key], 0);
    }
    for (const key of URL_FIELDS) {
      const url = safeHttpUrl(object[key]);
      if (url) addProof('link', 'Link', url);
    }
    for (const [key, label] of Object.entries(REFERENCE_FIELDS)) {
      const value = object[key];
      if (typeof value === 'string' && value.trim()) addProof('reference', label, value);
      else if (typeof value === 'number' && Number.isFinite(value)) addProof('reference', label, String(value));
    }
    for (const key of ['links', 'urls', 'proofLinks']) {
      const list = object[key];
      if (typeof list === 'string') {
        const url = safeHttpUrl(list);
        if (url) addProof('link', 'Link', url);
      } else if (Array.isArray(list)) {
        for (const entry of list) {
          if (typeof entry === 'string') {
            const url = safeHttpUrl(entry);
            if (url) addProof('link', 'Link', url);
          } else if (isPlain(entry)) {
            const url = safeHttpUrl(entry.url ?? entry.href ?? entry.link);
            if (url) addProof('link', firstString(entry.label) || 'Link', url);
          }
        }
      }
    }
    for (const key of ['artifacts', 'attachments', 'files', 'outputs']) {
      const list = object[key];
      if (Array.isArray(list)) {
        for (const entry of list) addArtifact(entry);
      } else if (list !== undefined && list !== null) {
        addArtifact(list);
      }
    }
    const artifact = object.artifact ?? object.attachment ?? object.file;
    if (artifact !== undefined && artifact !== null) addArtifact(artifact);
    // Nested result/output objects can carry their own proof fields.
    for (const key of ['result', 'output', 'run', 'data', 'details']) {
      if (isPlain(object[key])) scan(object[key], depth + 1);
    }
  };

  if (isPlain(run)) scan(run, 0);
  else if (typeof run === 'string') collectText(run, 0);

  // Scan free text for safe links and clear reference tokens.
  for (const text of texts) {
    for (const match of text.matchAll(/https?:\/\/[^\s<>"'`)\]}]+/gi)) {
      const url = safeHttpUrl(match[0]);
      if (url) addProof('link', 'Link', url);
    }
    for (const match of text.matchAll(
      /\b(order|confirmation|ticket|booking|reference|ref|receipt|record|message|invoice|case|reservation)\s*(?:id|no\.?|number|num|#)?\s*[:#]\s*(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9][A-Za-z0-9_-]{2,40}\b/gi,
    )) {
      const keyword = match[1].toLocaleLowerCase();
      const value = match[0].split(/[:#]/).slice(1).join('').trim() || match[0].trim();
      const label =
        {
          order: 'Order ID',
          confirmation: 'Confirmation ID',
          ticket: 'Ticket ID',
          booking: 'Booking ID',
          reference: 'Reference ID',
          ref: 'Reference ID',
          receipt: 'Receipt ID',
          record: 'Record ID',
          message: 'Message ID',
          invoice: 'Invoice ID',
          case: 'Case ID',
          reservation: 'Reservation ID',
        }[keyword] || 'Reference';
      if (value) addProof('reference', label, value);
    }
    for (const match of text.matchAll(/(?<![\w&])#(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{3,40}\b/gi)) {
      addProof('reference', 'Reference', match[0]);
    }
  }

  if (proofs.length > 0) {
    const kinds = [...new Set(proofs.map((proof) => proof.kind))];
    return {
      status: 'confirmed',
      badge: 'Done',
      reason: `Done with proof: ${kinds.join(', ')}.`,
      proofs,
    };
  }
  return {
    status: 'unconfirmed',
    badge: 'Not confirmed',
    reason: 'No link, number, or file proof was attached.',
    proofs: [],
  };
}

function statusOf(item) {
  return String(item?.status ?? item?.state ?? '').trim().toLocaleLowerCase();
}

function hasExplicitProblem(item) {
  if (!isPlain(item)) return false;
  if (typeof item.error === 'string' && item.error.trim()) return true;
  if (typeof item.lastError === 'string' && item.lastError.trim()) return true;
  if (item.needsReauth === true || item.needsReconnect === true) return true;
  if (item.reconnectRequired === true) return true;
  return false;
}

function problemReason(name, status, item) {
  if (status === 'expired' || status === 'token_expired') return `${name} expired and needs to reconnect before the next task runs.`;
  if (status === 'revoked') return `${name} access was revoked. Reconnect to use it again.`;
  if (status === 'auth_error' || status === 'unauthorized' || status === 'needs_reauth') return `${name} needs you to sign in again before the next task runs.`;
  if (status === 'offline') return `${name} is offline. Reconnect it before the next task runs.`;
  if (status === 'error' || status === 'failed') return `${name} reported an error. Reconnect it before the next task runs.`;
  if (status === 'needs_reconnect' || status === 'disconnected') return `${name} needs to reconnect before the next task runs.`;
  if (isPlain(item)) {
    const detail = firstString(item.lastError, item.error);
    if (detail) return `${name} reported a problem. Reconnect before the next task runs.`;
    if (item.needsReauth === true || item.needsReconnect === true || item.reconnectRequired === true) {
      return `${name} needs to reconnect before the next task runs.`;
    }
  }
  return `${name} needs to reconnect before the next task runs.`;
}

function hasFieldValue(value) {
  if (typeof value === 'string') return value.trim() !== '';
  if (typeof value === 'number') return Number.isFinite(value);
  return false;
}

// TASK-2Z: a catalog app can say status 'disconnected' without ever being connected.
// Only treat 'disconnected' as a dropped connection when there is evidence of a prior connection.
function hasConnectionEvidence(item) {
  if (!isPlain(item)) return false;
  for (const key of [
    'connectionId',
    'accountId',
    'accountEmail',
    'accountName',
    'connectedAt',
    'lastConnectedAt',
  ]) {
    if (hasFieldValue(item[key])) return true;
  }
  if (item.wasConnected === true || item.previouslyConnected === true) return true;
  for (const key of ['accounts', 'connections']) {
    if (Array.isArray(item[key]) && item[key].length > 0) return true;
  }
  return false;
}

// When an app carries its own connection list, check that list instead of the catalog item.
function connectionEntries(item) {
  for (const key of ['connections', 'accounts']) {
    const list = item[key];
    if (Array.isArray(list) && list.length > 0) return list;
  }
  return [item];
}

function evaluateConnectionList(list, kind) {
  const issues = [];
  let totalChecked = 0;
  if (!Array.isArray(list)) return { totalChecked, issues };
  for (const item of list) {
    if (!isPlain(item)) continue;
    for (const entry of connectionEntries(item)) {
      if (!isPlain(entry)) continue;
      const status = statusOf(entry);
      if (NEVER_CONNECTED_STATUSES.has(status)) continue;
      const problem = hasExplicitProblem(entry);
      const unhealthy = UNHEALTHY_STATUSES.has(status);
      if (!problem) {
        if (status === 'disconnected') {
          // Ignore a bare catalog 'disconnected' entry with no sign it was ever connected.
          if (!hasConnectionEvidence(entry)) continue;
        } else if (!unhealthy) {
          if (HEALTHY_STATUSES.has(status)) totalChecked += 1;
          // Unknown or empty status: skip unless it looks unhealthy.
          continue;
        }
      }
      totalChecked += 1;
      const id = firstString(
        entry.id,
        entry.slug,
        entry.connectionId,
        entry.provider,
        entry.name,
        entry.accountId,
        item.id,
        item.slug,
        item.name,
        `${kind}-${issues.length + 1}`,
      );
      const name = firstString(
        entry.name,
        entry.accountName,
        entry.accountEmail,
        entry.label,
        entry.title,
        entry.provider,
        entry.slug,
        item.name,
        item.accountName,
        item.label,
        item.title,
        kind === 'app' ? 'Connected app' : 'Channel',
      );
      const effectiveStatus =
        status ||
        (entry.needsReauth === true || entry.needsReconnect === true || entry.reconnectRequired === true
          ? 'needs_reconnect'
          : 'error');
      issues.push({
        id,
        name,
        kind,
        status: effectiveStatus,
        reason: problemReason(name, effectiveStatus, entry),
        reconnectRoute: kind === 'app' ? '/apps' : '/channels',
      });
    }
  }
  return { totalChecked, issues };
}

/**
 * Check connected apps and channels for dropped, expired or errored connections.
 * Apps that were never connected are ignored.
 * @param {unknown} apps
 * @param {unknown} channels
 * @returns {{ healthy: boolean, totalChecked: number, issues: Array<{ id: string, name: string, kind: 'app' | 'channel', status: string, reason: string, reconnectRoute: string }> }}
 */
export function checkConnectionsHealth(apps, channels) {
  const appList = Array.isArray(apps)
    ? apps
    : isPlain(apps) && Array.isArray(apps.apps)
      ? apps.apps
      : [];
  const channelList = Array.isArray(channels)
    ? channels
    : isPlain(channels) && Array.isArray(channels.channels)
      ? channels.channels
      : Array.isArray(apps) && channels === undefined
        ? []
        : [];
  const appsResult = evaluateConnectionList(appList, 'app');
  const channelsResult = evaluateConnectionList(channelList, 'channel');
  const issues = [...appsResult.issues, ...channelsResult.issues];
  return {
    healthy: issues.length === 0,
    totalChecked: appsResult.totalChecked + channelsResult.totalChecked,
    issues,
  };
}

function money(value) {
  const number = typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return `$${number.toFixed(2)}`;
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function evaluateOneBudget(input) {
  const bucket = isPlain(input) ? input : {};
  const label = typeof bucket.label === 'string' && bucket.label.trim() ? bucket.label.trim() : 'Credit';
  const rawLimit = toFiniteNumber(bucket.limitUsd);
  const limitUsd = rawLimit !== null && rawLimit > 0 ? rawLimit : 0;
  const rawUsed = toFiniteNumber(bucket.usedUsd);
  const usedUsd = rawUsed !== null && rawUsed > 0 ? rawUsed : 0;
  if (limitUsd <= 0) {
    return {
      label,
      level: 'ok',
      warning: false,
      headline: 'No credit limit set',
      detail: 'No monthly credit limit is set for this budget.',
      usedUsd,
      limitUsd: 0,
      remainingUsd: 0,
      usedPercent: 0,
      estimatedHoursLeft: null,
      burnRateUsdPerDay: null,
    };
  }
  const remainingUsd = Math.max(0, round1((limitUsd - usedUsd) * 100) / 100);
  const usedPercent = round1((usedUsd / limitUsd) * 100);
  const recentRaw = toFiniteNumber(bucket.recent24hUsd);
  const recent24hUsd = recentRaw !== null && recentRaw >= 0 ? recentRaw : null;
  const elapsedRaw = toFiniteNumber(bucket.periodDaysElapsed);
  const elapsedDays = elapsedRaw !== null && elapsedRaw > 0 ? elapsedRaw : 0;
  let burnRateUsdPerDay = null;
  if (recent24hUsd !== null && recent24hUsd > 0) burnRateUsdPerDay = recent24hUsd;
  else if (usedUsd > 0) burnRateUsdPerDay = usedUsd / Math.max(0.25, elapsedDays);
  let estimatedHoursLeft = null;
  if (remainingUsd <= 0) estimatedHoursLeft = 0;
  else if (burnRateUsdPerDay !== null && burnRateUsdPerDay > 0) {
    estimatedHoursLeft = round1((remainingUsd / burnRateUsdPerDay) * 24);
  }
  const base = {
    label,
    usedUsd,
    limitUsd,
    remainingUsd,
    usedPercent,
    estimatedHoursLeft,
    burnRateUsdPerDay: burnRateUsdPerDay === null ? null : round1(burnRateUsdPerDay * 100) / 100,
  };
  if (remainingUsd <= 0) {
    return {
      ...base,
      level: 'exhausted',
      warning: true,
      headline: 'Credit limit reached',
      detail: `${money(usedUsd)} of ${money(limitUsd)} used. ${label} has no allowance left.`,
    };
  }
  const hoursLeftText =
    estimatedHoursLeft === null
      ? ''
      : estimatedHoursLeft <= 48
        ? `about ${Math.max(1, Math.round(estimatedHoursLeft))} hours`
        : `about ${round1(estimatedHoursLeft / 24)} days`;
  if ((estimatedHoursLeft !== null && estimatedHoursLeft <= 24) || usedPercent >= 85) {
    let detail = `${money(remainingUsd)} left of ${money(limitUsd)}.`;
    if (hoursLeftText) detail += ` At the current pace, ${hoursLeftText} left.`;
    else detail += ` ${usedPercent}% used.`;
    return {
      ...base,
      level: 'low',
      warning: true,
      headline: 'Credit running low',
      detail,
    };
  }
  let detail = `${money(remainingUsd)} left of ${money(limitUsd)}.`;
  if (hoursLeftText) detail += ` At the current pace, ${hoursLeftText} left.`;
  return {
    ...base,
    level: 'ok',
    warning: false,
    headline: 'Credit is fine',
    detail,
  };
}

const LEVEL_RANK = { ok: 0, low: 1, exhausted: 2 };

/**
 * Evaluate one budget bucket, or several (for example the engine monthly budget
 * and the shared media budget). The most severe bucket becomes the headline.
 * @param {unknown} input
 */
export function evaluateCreditForecast(input) {
  const list = Array.isArray(input) ? input.filter(isPlain) : [input];
  const buckets = list.map(evaluateOneBudget);
  if (buckets.length === 0) buckets.push(evaluateOneBudget({ limitUsd: 0 }));
  let worst = buckets[0];
  for (const bucket of buckets) {
    if (LEVEL_RANK[bucket.level] > LEVEL_RANK[worst.level]) worst = bucket;
    else if (LEVEL_RANK[bucket.level] === LEVEL_RANK[worst.level] && bucket.warning && !worst.warning) worst = bucket;
  }
  return { ...worst, buckets };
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

async function readEngine(engineCall, path, timeoutMs = SOURCE_TIMEOUT_MS) {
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
  const ok = answer.ok === undefined ? status >= 200 && status < 300 : answer.ok === true;
  const body = typeof answer.json === 'function' ? await answer.json().catch(() => null) : (answer.json ?? null);
  if (!ok || status >= 400) throw new Error('My Agent did not answer.');
  return body;
}

async function readService(serviceCall, method, path, timeoutMs = SOURCE_TIMEOUT_MS) {
  if (typeof serviceCall !== 'function') throw new Error('My apps is not available.');
  const answer = await withTimeout(
    Promise.resolve().then(() => serviceCall(method, path, { timeoutMs })),
    timeoutMs + 250,
  );
  if (!answer || typeof answer !== 'object') throw new Error('My apps did not answer.');
  const status = Number(answer.status ?? 0);
  if (status === 0 || status >= 400) throw new Error('My apps did not answer.');
  if (answer.json === undefined || answer.json === null) throw new Error('My apps did not answer.');
  return answer.json;
}

function usageToBucket(body, label) {
  if (!isPlain(body)) return null;
  if (isPlain(body.limit) && isPlain(body.month)) {
    const limitUsd = toFiniteNumber(body.limit.monthlyUsd);
    const usedUsd = toFiniteNumber(body.month.spentUsd);
    const daily = Array.isArray(body.month.daily) ? body.month.daily.filter((value) => Number.isFinite(value)) : [];
    return {
      label,
      usedUsd: usedUsd ?? 0,
      limitUsd: limitUsd ?? 0,
      periodDaysElapsed: toFiniteNumber(body.month.elapsedDays) ?? 1,
      periodDaysTotal: toFiniteNumber(body.month.days) ?? 30,
      recent24hUsd: daily.length ? daily[daily.length - 1] : null,
    };
  }
  const limitUsd = toFiniteNumber(body.limitUsd ?? body.monthlyUsd ?? body.limit);
  const usedUsd = toFiniteNumber(body.usedUsd ?? body.spentUsd ?? body.spentThisMonth ?? body.used);
  if (limitUsd === null && usedUsd === null) return null;
  return {
    label,
    usedUsd: usedUsd ?? 0,
    limitUsd: limitUsd ?? 0,
    periodDaysElapsed: toFiniteNumber(body.periodDaysElapsed ?? body.elapsedDays) ?? 1,
    periodDaysTotal: toFiniteNumber(body.periodDaysTotal ?? body.days) ?? 30,
    recent24hUsd: toFiniteNumber(body.recent24hUsd ?? body.last24hUsd),
  };
}

function mediaBucket(mediaSettings, shared, nowDate, label) {
  const media = isPlain(mediaSettings) ? mediaSettings : {};
  const sharedValues = isPlain(shared) ? shared : {};
  const limitUsd = toFiniteNumber(
    media.monthlyLimitUsd ??
      sharedValues.mediaMonthlyLimitUsd ??
      sharedValues.mediaMonthlyBudgetUsd,
  );
  const spent = toFiniteNumber(
    media.spentThisMonth ?? sharedValues.mediaSpentThisMonth ?? sharedValues.mediaSpentThisMonthUsd,
  );
  if (limitUsd === null && spent === null) return null;
  if (limitUsd === null) return null;
  if (limitUsd <= 0) return null;
  const elapsed = nowDate.getUTCDate();
  const total = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() + 1, 0)).getUTCDate();
  const recent = toFiniteNumber(media.spentToday ?? sharedValues.mediaSpentToday);
  return {
    label,
    usedUsd: spent ?? 0,
    limitUsd,
    periodDaysElapsed: elapsed,
    periodDaysTotal: total,
    recent24hUsd: recent,
  };
}

function pushWarning(warnings, message) {
  if (message && !warnings.includes(message)) warnings.push(message);
}

function buildRecentRuns(tasksBody, schedulesBody) {
  const tasks = Array.isArray(tasksBody)
    ? tasksBody
    : isPlain(tasksBody) && Array.isArray(tasksBody.tasks)
      ? tasksBody.tasks
      : [];
  const schedules = Array.isArray(schedulesBody)
    ? schedulesBody
    : isPlain(schedulesBody) && Array.isArray(schedulesBody.schedules)
      ? schedulesBody.schedules
      : [];
  const runs = [];
  for (const task of tasks) {
    if (!isPlain(task)) continue;
    const status = statusOf(task);
    const completed =
      ['done', 'completed', 'complete', 'finished', 'succeeded', 'closed'].includes(status) ||
      Boolean(task.closedAt);
    if (!completed) continue;
    const proof = evaluateCompletionProof({ ...task, summary: task.title ?? task.summary, status });
    runs.push({
      id: firstString(task.id, task.title, `task-${runs.length + 1}`),
      title: collapse(task.title || task.name || 'Finished task') || 'Finished task',
      at: normalizeAt(task.closedAt ?? task.updatedAt ?? task.createdAt),
      status,
      count: 1,
      proofs: proof.proofs.length,
      proof,
    });
  }
  for (const schedule of schedules) {
    if (!isPlain(schedule) || !isPlain(schedule.lastRun)) continue;
    const lastRun = schedule.lastRun;
    const status = statusOf(lastRun);
    const completed =
      ['done', 'completed', 'complete', 'finished', 'succeeded'].includes(status) ||
      Boolean(lastRun.finishedAt || lastRun.completedAt);
    if (!completed) continue;
    const proof = evaluateCompletionProof({
      ...lastRun,
      summary: lastRun.summary ?? schedule.title,
      output: lastRun.output ?? lastRun.result ?? lastRun.message,
      status,
    });
    runs.push({
      id: firstString(lastRun.id, schedule.id, `schedule-${runs.length + 1}`),
      title: collapse(schedule.title || 'Scheduled run') || 'Scheduled run',
      at: normalizeAt(lastRun.finishedAt ?? lastRun.completedAt ?? lastRun.createdAt ?? schedule.lastRun),
      status,
      count: 1,
      proofs: proof.proofs.length,
      proof,
    });
  }
  const seen = new Set();
  const sorted = [...runs].sort((first, second) => {
    const a = first.at ? Date.parse(first.at) : 0;
    const b = second.at ? Date.parse(second.at) : 0;
    return (Number.isFinite(b) ? b : 0) - (Number.isFinite(a) ? a : 0);
  });
  const unique = [];
  for (const run of sorted) {
    if (seen.has(run.id)) continue;
    seen.add(run.id);
    unique.push(run);
    if (unique.length >= MAX_RECENT_RUNS) break;
  }
  return unique;
}

/**
 * Build one read-only snapshot of connection health, credit forecast and
 * recent completed runs. Optional endpoints and the local service may be off.
 * @param {{ engineCall?: Function, serviceCall?: Function | null, now?: Date | string | number }} input
 */
export async function getDoneHealthSnapshot(input = {}) {
  const { engineCall, serviceCall } = isPlain(input) ? input : {};
  const nowInput = input && input.now !== undefined ? input.now : undefined;
  let nowDate = nowInput instanceof Date ? nowInput : nowInput !== undefined ? new Date(nowInput) : new Date();
  if (Number.isNaN(nowDate.getTime())) nowDate = new Date();
  const warnings = [];

  const [appsBody, channelsBody, trustBody, usageBody, schedulesBody, tasksBody, sharedBody, mediaBody] =
    await Promise.all([
      readEngine(engineCall, '/api/apps').catch(() => {
        pushWarning(warnings, 'Connections could not be checked right now.');
        return null;
      }),
      readEngine(engineCall, '/api/channels').catch(() => null),
      readEngine(engineCall, '/api/trust').catch(() => null),
      readEngine(engineCall, '/api/usage').catch(() => null),
      readEngine(engineCall, '/api/schedules').catch(() => null),
      readEngine(engineCall, '/api/tasks').catch(() => null),
      readService(serviceCall, 'GET', '/api/shared-settings').catch(() => null),
      readService(serviceCall, 'GET', '/api/media/settings').catch(() => null),
    ]);

  if (!trustBody && !usageBody) {
    pushWarning(warnings, 'Credit usage could not be read right now.');
  }
  const serviceOnline = sharedBody !== null || mediaBody !== null;
  if (!serviceOnline) {
    pushWarning(warnings, 'My apps is not running on this PC, so media limits are not checked.');
  }

  const connections = checkConnectionsHealth(appsBody, channelsBody);

  const buckets = [];
  const trustSource = trustBody ?? usageBody;
  const trustBucket = usageToBucket(trustSource, 'My Agent credit');
  if (trustBucket) buckets.push(trustBucket);
  const media = mediaBucket(mediaBody, sharedBody, nowDate, 'Media budget');
  if (media) buckets.push(media);
  const credit = evaluateCreditForecast(buckets.length ? buckets : { limitUsd: 0 });

  const recentRuns = buildRecentRuns(tasksBody, schedulesBody);

  return {
    ok: true,
    checkedAt: nowDate.toISOString(),
    connections,
    credit,
    recentRuns,
    warnings,
  };
}

export default {
  evaluateCompletionProof,
  checkConnectionsHealth,
  evaluateCreditForecast,
  getDoneHealthSnapshot,
};
