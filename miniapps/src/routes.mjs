// HTTP routes: health, phone API under /api, and MCP under /mcp.

import { createHash, timingSafeEqual, randomBytes } from 'node:crypto';
import {
  AppError, isPlainObject, isUuid, checkCollection, checkFields, rejectUnknown,
  checkAppears, checkLayoutShape, checkReminder, checkClientId, checkChangeAt,
  checkDailyAt, checkDate, checkSnooze, BUILT_IN_ENTRIES,
} from './checks.mjs';
import { createMcp, appLink } from './mcp.mjs';
import { formatBytes } from './media-common.mjs';
import { SHARED_SETTING_NAMES, checkSharedSetting, defaultSharedSettings } from './shared-settings.mjs';
import { MAX_PICTURE_BYTES, checkPictureForUpload } from './pictures.mjs';
import { createToolboxService } from './toolbox-service.mjs';
import { createHandoffService } from './handoff.mjs';
import { createObsidianService } from './obsidian.mjs';
import { createTriggersService } from './triggers.mjs';
import { createComputerAuditService } from './computer-audit.mjs';
import { createSpacesService } from './spaces.mjs';
import { createWorkflowsService } from './workflows.mjs';
import { createMemoryLayersService } from './memory-layers.mjs';
import { createAgenticRagService, rewriteQuery } from './agentic-rag.mjs';
import { createMiddlewareService } from './middleware.mjs';
import { createTracesService } from './traces.mjs';
import { checkProfileId } from './lc-common.mjs';

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_WAITERS = 20;

const CONNECT_PAGES = {
  connected: { ok: true, sentence: 'OpenRouter is connected.' },
  denied: { ok: false, sentence: 'The OpenRouter connection was cancelled.' },
  state: { ok: false, sentence: 'This connection link is not valid or has expired. Start again from the app.' },
  exchange: { ok: false, sentence: 'OpenRouter could not be connected. Start again from the app.' },
};

/**
 * Sent before every app page, so that no app is wider than the screen, also with large system text.
 * Zero specificity: each rule of the app itself wins. The stored page stays as the assistant wrote it.
 */
export const FIT_STYLE = '<style>:where(body,main,section,article,aside,header,footer,nav,form,fieldset,div,ul,ol,li,dl,label,p,h1,h2,h3,h4,table,input,textarea,select,details){min-width:0}:where(input,textarea,select,img,video,canvas,svg,table,pre){max-width:100%}:where(body){overflow-wrap:break-word}</style>';

const SMALL_PAGE_CSS = `:root { color-scheme: light dark; --bg: #f5f5f4; --card: #ffffff; --ink: #1c1917; --accent: #0f766e; --accent-ink: #ffffff; }
@media (prefers-color-scheme: dark) { :root { --bg: #0c0a09; --card: #1c1917; --ink: #f5f5f4; --accent: #2dd4bf; --accent-ink: #042f2e; } }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
main { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; }
section { width: 100%; max-width: 420px; background: var(--card); border-radius: 16px; padding: 28px 24px; text-align: center; }
p { margin: 0 0 20px; font-size: 18px; line-height: 1.4; }
a.button { display: inline-block; padding: 14px 22px; border-radius: 12px; background: var(--accent); color: var(--accent-ink); font-size: 17px; font-weight: 600; text-decoration: none; }`;

/**
 * Send one self-contained HTML page with the shared headers and strict CSP.
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {string} html
 * @param {string} nonce
 */
function sendHtmlPage(res, status, html, nonce) {
  if (res.writableEnded) return;
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(html),
  });
  res.end(html);
}

/**
 * Self-contained HTML page for the one-tap connection answer. No input text goes into it.
 * @param {{ ok: boolean, sentence: string }} page
 */
function connectPageHtml(page) {
  const nonce = randomBytes(16).toString('base64');
  const target = page.ok ? 'myagent:///media-settings?openrouter=connected' : 'myagent:///media-settings?openrouter=failed';
  const script = page.ok
    ? `<script nonce="${nonce}">window.setTimeout(function () { window.location.href = "${target}"; }, 60);</script>`
    : '';
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.ok ? 'OpenRouter connected' : 'OpenRouter not connected'}</title>
<style nonce="${nonce}">
${SMALL_PAGE_CSS}
</style>
</head>
<body>
<main>
<section>
<p>${page.sentence}</p>
<a class="button" href="${target}">Back to My Agent</a>
</section>
</main>
${script}
</body>
</html>`;
  return { html, nonce };
}

/**
 * Self-contained page for an app link. It only carries the app id and opens the app in My Agent.
 * @param {string} id
 */
function openAppPageHtml(id) {
  const nonce = randomBytes(16).toString('base64');
  const target = `myagent:///my-app/${id}`;
  const script = `<script nonce="${nonce}">window.setTimeout(function () { window.location.href = "${target}"; }, 60);</script>`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open in My Agent</title>
<style nonce="${nonce}">
${SMALL_PAGE_CSS}
</style>
</head>
<body>
<main>
<section>
<p>Open this app in My Agent.</p>
<a class="button" href="${target}">Open in My Agent</a>
</section>
</main>
${script}
</body>
</html>`;
  return { html, nonce };
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {{ ok: boolean, reason: string }} result
 */
function sendConnectPage(res, status, result) {
  if (res.writableEnded) return;
  const page = result.ok ? CONNECT_PAGES.connected : (CONNECT_PAGES[result.reason] ?? CONNECT_PAGES.exchange);
  const { html, nonce } = connectPageHtml(page);
  sendHtmlPage(res, status, html, nonce);
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {string} id
 */
function sendOpenAppPage(res, id) {
  const { html, nonce } = openAppPageHtml(id);
  sendHtmlPage(res, 200, html, nonce);
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {string | null}
 */
function bearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer[ ]+(.+)$/i.exec(header);
  return match ? match[1] : null;
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 * @param {boolean} [close]
 */
function sendJson(res, status, body, close = false) {
  if (res.writableEnded) return;
  const text = JSON.stringify(body);
  /** @type {Record<string, string | number>} */
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  };
  if (close) headers.connection = 'close';
  res.writeHead(status, headers);
  res.end(text);
}

/**
 * @param {string} method
 * @param {string[]} allowed
 */
function requireMethod(method, allowed) {
  if (!allowed.includes(method)) throw new AppError(405, 'This method is not allowed here.');
}

/**
 * Read the body bytes up to a limit. Above the limit stop at once and reject with 413.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} limit
 * @param {string} message
 * @returns {Promise<Buffer>}
 */
function readBytes(req, limit, message) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const cleanup = () => {
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
    };
    const onData = (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        cleanup();
        req.pause();
        reject(new AppError(413, message));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (done) return;
      done = true;
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    const onError = () => {
      if (done) return;
      done = true;
      cleanup();
      reject(new AppError(400, 'The body could not be read.'));
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {number} limit
 * @param {string} message
 * @returns {Promise<string>}
 */
async function readBody(req, limit, message) {
  return (await readBytes(req, limit, message)).toString('utf8');
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {string[]} allowed
 * @returns {Promise<Record<string, any>>}
 */
async function readJson(req, allowed) {
  const raw = await readBody(req, MAX_BODY_BYTES, 'The body must be at most 2 MB.');
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new AppError(400, 'Body must be valid JSON.');
  }
  if (!isPlainObject(body)) throw new AppError(400, 'Body must be a JSON object.');
  rejectUnknown(body, allowed);
  return body;
}

/**
 * Read a JSON object without a field list (webhook and phone event payloads).
 * @param {import('node:http').IncomingMessage} req
 */
async function readJsonAny(req) {
  const raw = await readBody(req, MAX_BODY_BYTES, 'The body must be at most 2 MB.');
  if (raw.trim() === '') return {};
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new AppError(400, 'Body must be valid JSON.');
  }
  if (!isPlainObject(body)) throw new AppError(400, 'Body must be a JSON object.');
  return body;
}

/**
 * Read a JSON body, or {} when the body is empty.
 * @param {import('node:http').IncomingMessage} req
 * @param {string[]} allowed
 */
async function readJsonOptional(req, allowed) {
  const raw = await readBody(req, MAX_BODY_BYTES, 'The body must be at most 2 MB.');
  if (raw.trim() === '') return {};
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new AppError(400, 'Body must be valid JSON.');
  }
  if (!isPlainObject(body)) throw new AppError(400, 'Body must be a JSON object.');
  rejectUnknown(body, allowed);
  return body;
}

/**
 * @param {{ store: import('./store.mjs').Store, settings: { phoneKeySha256: string, mcpKey: string, changesWaitMs: number }, signal?: AbortSignal, media: import('./media.mjs').MediaService }} deps
 */
export function createRoutes({ store, settings, signal, media }) {
  const phoneHash = Buffer.from(settings.phoneKeySha256, 'hex');
  const mcpHash = createHash('sha256').update(settings.mcpKey, 'utf8').digest();
  const toolbox = createToolboxService({ store });
  const handoffs = createHandoffService({ store });
  const obsidian = createObsidianService({ store });
  const triggers = createTriggersService(store.db);
  const computerAudit = createComputerAuditService(store.db);
  const spaces = createSpacesService(store);
  const lcTraces = createTracesService({ store });
  const lcMiddleware = createMiddlewareService({ store });
  const lcRag = createAgenticRagService({ store });
  const lcMemory = createMemoryLayersService({ store });
  const lcWorkflows = createWorkflowsService({
    store, traces: lcTraces, middleware: lcMiddleware, rag: lcRag, signal,
  });
  const mcp = createMcp({
    store, signal, media, boundProfile: 'owner',
    traces: lcTraces, middleware: lcMiddleware, rag: lcRag, memory: lcMemory, workflows: lcWorkflows,
  });
  const publicUrl = media && typeof media.publicUrl === 'string' ? media.publicUrl : null;
  /** @param {any} app */
  const withLink = (app) => ({ ...app, link: appLink(publicUrl, app.id) });
  /** @type {{ since: number, res: import('node:http').ServerResponse, timer: NodeJS.Timeout | null, done: boolean }[]} */
  const waiters = [];

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {'phone' | 'mcp'} kind
   */
  function authenticate(req, kind) {
    const token = bearerToken(req);
    if (token === null) throw new AppError(401, 'Missing access key.');
    const hash = createHash('sha256').update(token, 'utf8').digest();
    const isPhone = timingSafeEqual(hash, phoneHash);
    const isMcp = timingSafeEqual(hash, mcpHash);
    if (kind === 'phone') {
      if (isPhone) return;
      if (isMcp) throw new AppError(403, 'This key is not for the phone API.');
      throw new AppError(401, 'Wrong access key.');
    }
    if (isMcp) return;
    if (isPhone) throw new AppError(403, 'This key is not for the assistant API.');
    throw new AppError(401, 'Wrong access key.');
  }

  /**
   * @param {{ since: number, res: import('node:http').ServerResponse, timer: NodeJS.Timeout | null, done: boolean }} waiter
   * @param {number} revision
   */
  function finishWaiter(waiter, revision) {
    if (waiter.done) return;
    waiter.done = true;
    if (waiter.timer !== null) clearTimeout(waiter.timer);
    const index = waiters.indexOf(waiter);
    if (index !== -1) waiters.splice(index, 1);
    sendJson(waiter.res, 200, { revision });
  }

  store.onChange((revision) => {
    for (const waiter of [...waiters]) {
      if (waiter.since < revision) finishWaiter(waiter, revision);
    }
  });

  /**
   * @param {import('node:http').ServerResponse} res
   * @param {number} since
   */
  function handleChanges(res, since) {
    const current = store.revision();
    if (current > since) return sendJson(res, 200, { revision: current });
    if (waiters.length >= MAX_WAITERS) finishWaiter(waiters[0], store.revision());
    const waiter = { since, res, timer: null, done: false };
    waiter.timer = setTimeout(() => finishWaiter(waiter, store.revision()), settings.changesWaitMs);
    res.on('close', () => {
      if (waiter.done) return;
      waiter.done = true;
      if (waiter.timer !== null) clearTimeout(waiter.timer);
      const index = waiters.indexOf(waiter);
      if (index !== -1) waiters.splice(index, 1);
    });
    waiters.push(waiter);
  }

  /**
   * Read clientId and at from a phone change body.
   * @param {Record<string, any>} body
   */
  function phoneChangeMeta(body) {
    if (body.clientId === undefined) {
      throw new AppError(400, 'clientId is required: a UUID for this change, so it is safe to send twice.');
    }
    const clientId = checkClientId(body.clientId);
    if (body.at === undefined) {
      throw new AppError(400, 'at is required: the date-time of this change, for example 2026-12-30T10:00:00.000Z.');
    }
    const at = checkChangeAt(body.at);
    return { clientId, at };
  }

  async function handleMcp(req, res) {
    const raw = await readBody(req, MAX_BODY_BYTES, 'The body must be at most 2 MB.');
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error: the body must be JSON.' } });
    }
    let reply;
    try {
      reply = await mcp.handleRpc(message);
    } catch {
      reply = { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } };
    }
    if (reply === null) {
      res.writeHead(202, { 'cache-control': 'no-store' });
      res.end();
      return;
    }
    sendJson(res, 200, reply);
  }

  async function handleToolboxApi(req, res, parts, method) {
    if (parts.length === 2) {
      requireMethod(method, ['GET']);
      return sendJson(res, 200, toolbox.list());
    }
    if (parts.length === 3 && parts[2] === 'settings') {
      requireMethod(method, ['PATCH']);
      const body = await readJson(req, ['askBeforeAdding']);
      if (body.askBeforeAdding === undefined) {
        throw new AppError(400, 'askBeforeAdding is required: true or false.');
      }
      return sendJson(res, 200, toolbox.setAskBeforeAdding(body.askBeforeAdding));
    }
    if (parts.length === 3 && parts[2] === 'prune') {
      requireMethod(method, ['POST']);
      await readJsonOptional(req, []);
      return sendJson(res, 200, toolbox.prune());
    }
    if (parts.length === 4 && parts[3] === 'approve') {
      requireMethod(method, ['POST']);
      await readJsonOptional(req, []);
      return sendJson(res, 200, toolbox.approve({ id: parts[2] }));
    }
    if (parts.length === 3) {
      requireMethod(method, ['DELETE']);
      return sendJson(res, 200, toolbox.remove({ id: parts[2] }));
    }
    throw new AppError(404, 'Not found.');
  }

  async function handleMediaApi(req, res, url, parts, method) {
    if (parts.length === 4 && parts[2] === 'key' && parts[3] === 'connect') {
      requireMethod(method, ['POST']);
      await readJsonOptional(req, []);
      return sendJson(res, 200, media.startConnect());
    }
    if (parts.length === 3 && parts[2] === 'key') {
      requireMethod(method, ['GET', 'PUT', 'DELETE']);
      if (method === 'GET') return sendJson(res, 200, media.getKeyStatus());
      if (method === 'DELETE') return sendJson(res, 200, media.deleteKey());
      const body = await readJson(req, ['key']);
      if (body.key === undefined) throw new AppError(400, 'key is required.');
      return sendJson(res, 200, await media.putKey(body.key));
    }
    if (parts.length === 3 && parts[2] === 'models') {
      requireMethod(method, ['GET']);
      const kind = url.searchParams.get('kind');
      if (kind !== 'picture' && kind !== 'video') throw new AppError(400, 'kind must be picture or video.');
      return sendJson(res, 200, await media.cleanModels(kind));
    }
    if (parts.length === 3 && parts[2] === 'settings') {
      requireMethod(method, ['GET', 'PATCH']);
      if (method === 'GET') return sendJson(res, 200, await media.getSettingsView());
      const body = await readJson(req, ['defaultPictureModel', 'defaultVideoModel', 'dailyLimitUsd', 'monthlyLimitUsd']);
      return sendJson(res, 200, await media.patchSettings(body));
    }
    if (parts.length === 3 && parts[2] === 'estimate') {
      requireMethod(method, ['POST']);
      const body = await readJson(req, [
        'kind', 'model', 'prompt', 'count', 'shape', 'size', 'format', 'quality', 'seconds', 'sound', 'inputs', 'firstFrame',
      ]);
      if (body.kind === undefined) throw new AppError(400, 'kind is required: picture or video.');
      return sendJson(res, 200, await media.estimate(body));
    }
    if (parts.length === 3 && parts[2] === 'uploads') {
      requireMethod(method, ['POST']);
      const attachedHeader = req.headers['x-attached-in-chat'];
      const attachedInChat = (typeof attachedHeader === 'string' ? attachedHeader.trim() : '') === '1';
      const bytes = await readBytes(req, media.maxUploadBytes, `The picture must be at most ${formatBytes(media.maxUploadBytes)}.`);
      const upload = media.addUpload(bytes, { attachedInChat });
      return sendJson(res, 201, { upload, revision: store.revision() });
    }
    if (parts.length === 3 && parts[2] === 'jobs') {
      requireMethod(method, ['GET', 'POST']);
      if (method === 'GET') return sendJson(res, 200, { revision: store.revision(), jobs: media.listJobs() });
      const body = await readJson(req, [
        'clientId', 'kind', 'model', 'prompt', 'count', 'shape', 'size', 'format', 'quality', 'seconds', 'sound', 'inputs', 'firstFrame',
      ]);
      if (body.clientId === undefined) {
        throw new AppError(400, 'clientId is required: a UUID for this job, so it is safe to send twice.');
      }
      const clientId = checkClientId(body.clientId);
      if (body.kind === undefined) throw new AppError(400, 'kind is required: picture or video.');
      const { job, revision } = await media.createJob(body, { clientId });
      return sendJson(res, 201, { job, revision });
    }
    if (parts.length === 4 && parts[2] === 'jobs') {
      requireMethod(method, ['GET']);
      const id = parts[3];
      const job = media.getJob(id);
      if (!job) throw new AppError(404, 'Job not found.');
      return sendJson(res, 200, { revision: store.revision(), job });
    }
    if (parts.length === 5 && parts[2] === 'jobs' && (parts[4] === 'confirm' || parts[4] === 'stop' || parts[4] === 'retry')) {
      requireMethod(method, ['POST']);
      const id = parts[3];
      if (!isUuid(id)) throw new AppError(404, 'Job not found.');
      if (parts[4] === 'confirm') {
        const body = await readJson(req, ['estimate']);
        if (body.estimate === undefined) {
          throw new AppError(400, 'estimate is required: the number the owner saw, or null for an unknown price.');
        }
        const { job, revision } = await media.confirmJob(id, body.estimate);
        return sendJson(res, 200, { job, revision });
      }
      await readJsonOptional(req, []);
      if (parts[4] === 'retry') {
        const { job, revision } = await media.retryJob(id);
        return sendJson(res, 200, { job, revision });
      }
      const { job, revision } = await media.stopJob(id);
      return sendJson(res, 200, { job, revision });
    }
    if (parts.length === 4 && parts[3] === 'file') {
      requireMethod(method, ['GET', 'HEAD']);
      return media.serveFile(req, res, parts[2]);
    }
    if (parts.length === 3) {
      requireMethod(method, ['DELETE']);
      const result = media.deleteMedia(parts[2]);
      return sendJson(res, 200, result);
    }
    throw new AppError(404, 'Not found.');
  }

  async function handleHandoffsApi(req, res, parts, method) {
    if (parts.length === 2) {
      requireMethod(method, ['GET']);
      return sendJson(res, 200, handoffs.overview());
    }
    if (parts.length === 3 && parts[2] === 'rules') {
      requireMethod(method, ['PUT']);
      const body = await readJson(req, ['fromChatId', 'toChatId', 'policy']);
      if (body.fromChatId === undefined) throw new AppError(400, 'fromChatId is required.');
      if (body.toChatId === undefined) throw new AppError(400, 'toChatId is required.');
      if (body.policy === undefined) throw new AppError(400, 'policy is required: allow, ask or deny.');
      return sendJson(res, 200, { rule: handoffs.setRule(body) });
    }
    if (parts.length === 4 && (parts[3] === 'approve' || parts[3] === 'deny')) {
      requireMethod(method, ['POST']);
      await readJsonOptional(req, []);
      const handoff = parts[3] === 'approve' ? handoffs.approve(parts[2]) : handoffs.deny(parts[2]);
      return sendJson(res, 200, { handoff });
    }
    throw new AppError(404, 'Not found.');
  }

  async function handleTriggersApi(req, res, url, parts, method) {
    if (parts.length === 2) {
      requireMethod(method, ['GET', 'POST']);
      if (method === 'GET') return sendJson(res, 200, { triggers: triggers.listTriggers() });
      const body = await readJson(req, ['kind', 'name', 'url', 'intervalMinutes', 'maxPerHour', 'hourlyBudgetUsd', 'events']);
      const created = triggers.createTrigger(body);
      /** @type {Record<string, unknown>} */
      const answer = { trigger: created };
      if (typeof created.webhookKey === 'string') answer.webhookKey = created.webhookKey;
      return sendJson(res, 201, answer);
    }
    if (parts.length === 3) {
      requireMethod(method, ['PATCH', 'DELETE']);
      const id = parts[2];
      if (method === 'PATCH') {
        const body = await readJson(req, ['name', 'url', 'intervalMinutes', 'maxPerHour', 'hourlyBudgetUsd', 'enabled', 'events']);
        return sendJson(res, 200, { trigger: triggers.updateTrigger(id, body) });
      }
      return sendJson(res, 200, triggers.deleteTrigger(id));
    }
    if (parts.length === 4 && parts[3] === 'events') {
      requireMethod(method, ['GET']);
      const limitText = url.searchParams.get('limit');
      let limit = 50;
      if (limitText !== null) {
        if (!/^\d+$/.test(limitText)) throw new AppError(400, 'limit must be a whole number from 1 to 200.');
        limit = Number(limitText);
      }
      return sendJson(res, 200, { events: triggers.listEvents(parts[2], limit) });
    }
    if (parts.length === 4 && parts[3] === 'phone-event') {
      requireMethod(method, ['POST']);
      const payload = await readJsonAny(req);
      const event = triggers.firePhoneEvent(parts[2], payload);
      return sendJson(res, 200, { event });
    }
    throw new AppError(404, 'Not found.');
  }

  async function handleWebhook(req, res, rawId) {
    if ((req.method ?? '') !== 'POST') throw new AppError(405, 'This method is not allowed here.');
    let id;
    try {
      id = decodeURIComponent(rawId);
    } catch {
      throw new AppError(404, 'Trigger not found.');
    }
    if (!isUuid(id)) throw new AppError(404, 'Trigger not found.');
    const header = req.headers['x-trigger-key'];
    const providedKey = typeof header === 'string' ? header : null;
    // Check the webhook key before reading or parsing the body.
    triggers.verifyWebhookKey(id, providedKey);
    const payload = await readJsonAny(req);
    const event = triggers.fireWebhook(id, providedKey, payload);
    return sendJson(res, 200, { event });
  }

  async function handleComputerApi(req, res, url, parts, method) {
    if (parts.length === 3 && parts[2] === 'audit') {
      requireMethod(method, ['GET', 'POST']);
      if (method === 'GET') {
        const limitText = url.searchParams.get('limit');
        let limit = 100;
        if (limitText !== null) {
          if (!/^\d+$/.test(limitText)) throw new AppError(400, 'limit must be a whole number from 1 to 500.');
          limit = Number(limitText);
        }
        const app = url.searchParams.get('app');
        const entries = computerAudit.listAudit({ limit, app });
        return sendJson(res, 200, { entries, count: entries.length });
      }
      const body = await readJson(req, [
        'app', 'action', 'summary', 'approvedBy', 'hasScreenshot', 'screenshotId', 'isPasswordField', 'at',
      ]);
      const entry = computerAudit.recordAudit(body);
      return sendJson(res, 201, { entry });
    }
    if (parts.length === 4 && parts[2] === 'audit' && parts[3] === 'prune') {
      requireMethod(method, ['POST']);
      await readJsonOptional(req, []);
      const cleared = computerAudit.pruneExpiredScreenshots();
      return sendJson(res, 200, { ok: true, cleared });
    }
    if (parts.length === 3 && parts[2] === 'skills') {
      requireMethod(method, ['GET', 'POST']);
      if (method === 'GET') {
        const skills = computerAudit.listTaughtSkills();
        return sendJson(res, 200, { skills, count: skills.length });
      }
      const body = await readJson(req, ['name', 'description', 'steps', 'durationMs']);
      const saved = computerAudit.saveTaughtSkill(body);
      return sendJson(res, 201, { skill: saved.skill, warnings: saved.warnings });
    }
    if (parts.length === 4 && parts[2] === 'skills') {
      requireMethod(method, ['PATCH', 'DELETE']);
      const id = parts[3];
      if (method === 'DELETE') {
        return sendJson(res, 200, computerAudit.deleteTaughtSkill(id));
      }
      const body = await readJson(req, ['name', 'description', 'markdown', 'steps']);
      return sendJson(res, 200, { skill: computerAudit.updateTaughtSkill(id, body) });
    }
    throw new AppError(404, 'Not found.');
  }

  async function handleObsidianApi(req, res, parts, method) {
    if (parts.length === 3 && parts[2] === 'settings') {
      requireMethod(method, ['GET', 'PATCH']);
      if (method === 'GET') return sendJson(res, 200, obsidian.getSettings());
      const body = await readJson(req, ['enabled', 'vaultPath']);
      if (body.enabled === undefined) throw new AppError(400, 'enabled is required: true or false.');
      return sendJson(res, 200, obsidian.patchSettings(body));
    }
    throw new AppError(404, 'Not found.');
  }

  async function handleSpacesApi(req, res, url, parts, method) {
    /** @param {...string} names */
    const queryOne = (...names) => {
      for (const name of names) {
        const value = url.searchParams.get(name);
        if (value !== null && value !== '') return value;
      }
      return undefined;
    };
    /** @param {string} [fallback] */
    const queryLimit = (fallback = 50) => {
      const text = url.searchParams.get('limit');
      if (text === null || text === '') return fallback;
      if (!/^\d+$/.test(text)) throw new AppError(400, 'limit must be a whole number from 1 to 200.');
      const value = Number(text);
      if (!Number.isSafeInteger(value) || value < 1 || value > 200) {
        throw new AppError(400, 'limit must be a whole number from 1 to 200.');
      }
      return value;
    };

    if (parts[2] === 'shared') {
      const actorFromQuery = queryOne('actorProfileId', 'profileId');
      if (parts.length === 3) {
        requireMethod(method, ['GET', 'POST']);
        if (method === 'GET') {
          const profileId = actorFromQuery ?? 'owner';
          const sharedSpaces = spaces.listSharedSpaces(profileId);
          return sendJson(res, 200, { profileId, spaces: sharedSpaces, count: sharedSpaces.length });
        }
        const body = await readJson(req, ['name', 'description', 'profileId', 'actorProfileId', 'ownerProfileId']);
        const space = spaces.createSharedSpace({
          ownerProfileId: body.ownerProfileId ?? body.profileId ?? body.actorProfileId,
          name: body.name,
          description: body.description,
        });
        return sendJson(res, 201, { space });
      }
      if (parts.length === 4) {
        requireMethod(method, ['DELETE']);
        const body = await readJsonOptional(req, ['actorProfileId', 'profileId', 'ownerProfileId']);
        const actorProfileId = actorFromQuery ?? body.actorProfileId ?? body.profileId ?? body.ownerProfileId ?? 'owner';
        const space = spaces.deleteSharedSpace(parts[3], actorProfileId);
        return sendJson(res, 200, { ok: true, space });
      }
      if (parts.length === 5 && parts[4] === 'members') {
        requireMethod(method, ['POST']);
        const body = await readJson(req, ['actorProfileId', 'profileId', 'targetProfileId', 'memberProfileId', 'role']);
        const member = spaces.inviteSharedSpaceMember({
          spaceId: parts[3],
          actorProfileId: body.actorProfileId ?? body.profileId ?? 'owner',
          targetProfileId: body.targetProfileId ?? body.memberProfileId,
          role: body.role,
        });
        return sendJson(res, 201, { member });
      }
      if (parts.length === 6 && parts[4] === 'members') {
        requireMethod(method, ['PATCH', 'DELETE']);
        if (method === 'PATCH') {
          const body = await readJson(req, ['actorProfileId', 'profileId', 'role']);
          const member = spaces.updateSharedSpaceMember({
            spaceId: parts[3],
            actorProfileId: actorFromQuery ?? body.actorProfileId ?? body.profileId ?? 'owner',
            targetProfileId: parts[5],
            role: body.role,
          });
          return sendJson(res, 200, { member });
        }
        const body = await readJsonOptional(req, ['actorProfileId', 'profileId']);
        const actorProfileId = actorFromQuery ?? body.actorProfileId ?? body.profileId ?? 'owner';
        const removed = spaces.removeSharedSpaceMember({
          spaceId: parts[3],
          actorProfileId,
          targetProfileId: parts[5],
        });
        return sendJson(res, 200, { ok: true, removed });
      }
      if (parts.length === 5 && parts[4] === 'items') {
        requireMethod(method, ['GET', 'POST']);
        if (method === 'GET') {
          const profileId = actorFromQuery ?? 'owner';
          const items = spaces.listSharedSpaceItems(parts[3], profileId);
          return sendJson(res, 200, { spaceId: parts[3], profileId, items, count: items.length });
        }
        const body = await readJson(req, ['actorProfileId', 'profileId', 'kind', 'title', 'content']);
        const item = spaces.postSharedSpaceItem({
          spaceId: parts[3],
          actorProfileId: body.actorProfileId ?? body.profileId ?? 'owner',
          kind: body.kind,
          title: body.title,
          content: body.content,
        });
        return sendJson(res, 201, { item });
      }
      if (parts.length === 6 && parts[4] === 'items') {
        requireMethod(method, ['PATCH']);
        const body = await readJson(req, ['actorProfileId', 'profileId', 'title', 'content']);
        const item = spaces.updateSharedSpaceItem({
          spaceId: parts[3],
          itemId: parts[5],
          actorProfileId: body.actorProfileId ?? body.profileId ?? 'owner',
          title: body.title,
          content: body.content,
        });
        return sendJson(res, 200, { item });
      }
      if (parts.length === 5 && parts[4] === 'proposals') {
        requireMethod(method, ['POST']);
        const body = await readJson(req, ['actorProfileId', 'profileId', 'targetProfileId', 'summary', 'title']);
        const proposal = spaces.proposeSharedSpaceAction({
          spaceId: parts[3],
          actorProfileId: body.actorProfileId ?? body.profileId ?? 'owner',
          targetProfileId: body.targetProfileId,
          summary: body.summary,
          title: body.title,
        });
        return sendJson(res, 201, { proposal, item: proposal });
      }
      throw new AppError(404, 'Not found.');
    }

    if (parts.length === 3 && parts[2] === 'profiles') {
      requireMethod(method, ['GET', 'POST']);
      if (method === 'GET') {
        const profiles = spaces.listProfiles();
        return sendJson(res, 200, { profiles, count: profiles.length });
      }
      const body = await readJson(req, ['displayName', 'profileId']);
      return sendJson(res, 201, { profile: spaces.createProfile(body) });
    }

    if (parts.length === 3 && parts[2] === 'items') {
      requireMethod(method, ['GET', 'POST']);
      if (method === 'GET') {
        const profileId = queryOne('profileId', 'actorProfileId') ?? 'owner';
        const itemId = queryOne('itemId', 'id');
        const ownerProfileId = queryOne('ownerProfileId');
        const scope = queryOne('scope');
        if (scope !== undefined && scope !== 'mine' && scope !== 'shared') {
          throw new AppError(400, 'scope must be mine or shared.');
        }
        if (itemId !== undefined) {
          const item = spaces.getItem(profileId, itemId);
          return sendJson(res, 200, { profileId, item, items: [item], count: 1 });
        }
        if (ownerProfileId !== undefined && ownerProfileId !== profileId) {
          throw new AppError(403, 'A profile cannot read the private items of another profile.');
        }
        if (scope === 'shared') {
          const items = spaces.listSharedItems(profileId);
          return sendJson(res, 200, { profileId, scope: 'shared', items, count: items.length });
        }
        const items = spaces.listItems(profileId);
        return sendJson(res, 200, { profileId, scope: 'mine', items, count: items.length });
      }
      const body = await readJson(req, [
        'profileId', 'actorProfileId', 'ownerProfileId', 'itemId', 'id', 'kind', 'title', 'content',
      ]);
      const profileId = body.profileId ?? body.actorProfileId ?? body.ownerProfileId ?? 'owner';
      const itemId = body.itemId ?? body.id;
      if (itemId !== undefined) {
        const item = spaces.updateItem({
          profileId,
          ownerProfileId: body.ownerProfileId,
          itemId,
          kind: body.kind,
          title: body.title,
          content: body.content,
        });
        return sendJson(res, 200, { item });
      }
      const item = spaces.createItem({
        profileId,
        ownerProfileId: body.ownerProfileId,
        kind: body.kind,
        title: body.title,
        content: body.content,
      });
      return sendJson(res, 201, { item });
    }

    if (parts.length === 3 && parts[2] === 'grants') {
      requireMethod(method, ['GET', 'POST']);
      if (method === 'GET') {
        const includeRevokedText = queryOne('includeRevoked');
        let includeRevoked = true;
        if (includeRevokedText !== undefined) {
          if (includeRevokedText === 'true' || includeRevokedText === '1') includeRevoked = true;
          else if (includeRevokedText === 'false' || includeRevokedText === '0') includeRevoked = false;
          else throw new AppError(400, 'includeRevoked must be true or false.');
        }
        const grants = spaces.listGrants({
          profileId: queryOne('profileId', 'actorProfileId'),
          ownerProfileId: queryOne('ownerProfileId'),
          targetProfileId: queryOne('targetProfileId'),
          includeRevoked,
        });
        return sendJson(res, 200, { grants, count: grants.length });
      }
      const body = await readJson(req, [
        'profileId', 'actorProfileId', 'ownerProfileId', 'targetProfileId', 'resourceKind', 'resourceId', 'permission',
      ]);
      const grant = spaces.shareGrant({
        ownerProfileId: body.ownerProfileId ?? body.profileId ?? body.actorProfileId,
        targetProfileId: body.targetProfileId,
        resourceKind: body.resourceKind,
        resourceId: body.resourceId,
        permission: body.permission,
      });
      return sendJson(res, 201, { grant });
    }

    if (parts.length === 4 && parts[2] === 'grants') {
      requireMethod(method, ['DELETE']);
      const actorFromQuery = queryOne('actorProfileId', 'profileId');
      const body = await readJsonOptional(req, ['actorProfileId', 'profileId', 'ownerProfileId']);
      const actorProfileId = actorFromQuery ?? body.actorProfileId ?? body.profileId ?? body.ownerProfileId ?? 'owner';
      const grant = spaces.revokeGrant(parts[3], actorProfileId);
      return sendJson(res, 200, { ok: true, grant });
    }

    if (parts.length === 3 && parts[2] === 'sentinel') {
      requireMethod(method, ['PUT']);
      const body = await readJson(req, [
        'profileId', 'actorProfileId', 'ownerProfileId', 'neverShare', 'peerProfileId', 'level',
      ]);
      const result = spaces.setSentinel({
        profileId: body.profileId ?? body.actorProfileId ?? body.ownerProfileId,
        neverShare: body.neverShare,
        peerProfileId: body.peerProfileId,
        level: body.level,
      });
      return sendJson(res, 200, { ...result, neverShare: result.profile.neverShare });
    }

    if (parts.length === 3 && parts[2] === 'peer-messages') {
      requireMethod(method, ['GET', 'POST']);
      if (method === 'GET') {
        const profileId = queryOne('profileId', 'actorProfileId');
        const box = queryOne('box') ?? (profileId === undefined ? 'all' : 'inbox');
        const status = queryOne('status');
        const messages = spaces.listPeerMessages({
          profileId,
          box,
          status,
          limit: queryLimit(50),
        });
        return sendJson(res, 200, { messages, count: messages.length });
      }
      const body = await readJson(req, ['fromProfileId', 'profileId', 'actorProfileId', 'toProfileId', 'text', 'message', 'kind']);
      const message = spaces.sendPeerMessage({
        fromProfileId: body.fromProfileId ?? body.profileId ?? body.actorProfileId,
        toProfileId: body.toProfileId,
        text: body.text !== undefined ? body.text : body.message,
        kind: body.kind,
      });
      return sendJson(res, 201, { message });
    }

    if (parts.length === 5 && parts[2] === 'peer-messages' && (parts[4] === 'approve' || parts[4] === 'deny')) {
      requireMethod(method, ['POST']);
      const actorFromQuery = queryOne('actorProfileId', 'profileId');
      if (parts[4] === 'approve') {
        const body = await readJsonOptional(req, ['actorProfileId', 'profileId', 'replyText', 'reply']);
        const actorProfileId = actorFromQuery ?? body.actorProfileId ?? body.profileId ?? 'owner';
        const message = spaces.approvePeerMessage({
          messageId: parts[3],
          actorProfileId,
          replyText: body.replyText !== undefined ? body.replyText : body.reply,
        });
        return sendJson(res, 200, { message });
      }
      const body = await readJsonOptional(req, ['actorProfileId', 'profileId']);
      const actorProfileId = actorFromQuery ?? body.actorProfileId ?? body.profileId ?? 'owner';
      const message = spaces.denyPeerMessage({ messageId: parts[3], actorProfileId });
      return sendJson(res, 200, { message });
    }

    throw new AppError(404, 'Not found.');
  }

  async function handleLcApi(req, res, url, parts, method) {
    /** @param {string} name @param {number} min @param {number} max @param {number} fallback */
    const queryInt = (name, min, max, fallback) => {
      const text = url.searchParams.get(name);
      if (text === null || text === '') return fallback;
      if (!/^\d+$/.test(text)) throw new AppError(400, `${name} must be a whole number from ${min} to ${max}.`);
      const value = Number(text);
      if (!Number.isSafeInteger(value) || value < min || value > max) {
        throw new AppError(400, `${name} must be a whole number from ${min} to ${max}.`);
      }
      return value;
    };
    if (url.searchParams.has('profileId') || url.searchParams.has('actorProfileId')) {
      throw new AppError(403, 'profileId and actorProfileId are not accepted in the query; the profile comes from X-MyAgent-Profile.');
    }
    /** @param {import('node:http').IncomingMessage} request */
    const isLoopbackRequest = (request) => {
      const address = request.socket && request.socket.remoteAddress;
      return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
    };
    /** @param {Record<string, any>} body */
    const resolveProfile = (body = {}) => {
      if (body.profileId !== undefined || body.actorProfileId !== undefined) {
        throw new AppError(403, 'Do not send profileId or actorProfileId; the profile comes from X-MyAgent-Profile.');
      }
      if (!isLoopbackRequest(req)) {
        throw new AppError(403, 'Profile identity is accepted only from the local gateway.');
      }
      const header = req.headers['x-myagent-profile'];
      if (typeof header === 'string' && header.trim() !== '') {
        const fromHeader = checkProfileId(header.trim(), 'X-MyAgent-Profile');
        if (!spaces.getProfile(fromHeader)) {
          throw new AppError(403, 'Unknown profile.');
        }
        return fromHeader;
      }
      return checkProfileId('owner');
    };
    /** @param {Record<string, any>} body @param {string[]} keys */
    const pick = (body, keys) => {
      /** @type {Record<string, any>} */
      const out = {};
      for (const key of keys) {
        if (body[key] !== undefined) out[key] = body[key];
      }
      return out;
    };

    const section = parts[2];

    if (section === 'workflows') {
      if (parts.length === 3) {
        requireMethod(method, ['GET', 'POST']);
        if (method === 'GET') {
          const profileId = resolveProfile();
          const workflows = lcWorkflows.listWorkflows(profileId);
          return sendJson(res, 200, { profileId, workflows, count: workflows.length });
        }
        const body = await readJson(req, [
          'profileId', 'actorProfileId', 'name', 'description', 'entryNode', 'nodes', 'edges', 'maxSteps',
        ]);
        const profileId = resolveProfile(body);
        const workflow = lcWorkflows.createWorkflow(profileId, pick(body, [
          'name', 'description', 'entryNode', 'nodes', 'edges', 'maxSteps',
        ]));
        return sendJson(res, 201, { workflow });
      }
      if (parts.length === 4) {
        requireMethod(method, ['GET', 'DELETE']);
        const profileId = resolveProfile();
        if (method === 'GET') {
          const workflow = lcWorkflows.getWorkflow(profileId, parts[3]);
          return sendJson(res, 200, { workflow });
        }
        return sendJson(res, 200, lcWorkflows.deleteWorkflow(profileId, parts[3]));
      }
      if (parts.length === 5 && parts[4] === 'run') {
        requireMethod(method, ['POST']);
        const body = await readJsonOptional(req, ['initialState', 'profileId', 'actorProfileId']);
        const profileId = resolveProfile(body);
        const run = await lcWorkflows.startRun(profileId, parts[3], body.initialState === undefined ? {} : body.initialState);
        return sendJson(res, 201, { run });
      }
      throw new AppError(404, 'Not found.');
    }

    if (section === 'runs') {
      if (parts.length === 3) {
        requireMethod(method, ['GET']);
        const profileId = resolveProfile();
        const workflowId = url.searchParams.get('workflowId') ?? undefined;
        const limit = queryInt('limit', 1, 200, 50);
        const offset = queryInt('offset', 0, Number.MAX_SAFE_INTEGER, 0);
        const runs = lcWorkflows.listRuns(profileId, { workflowId, limit, offset });
        return sendJson(res, 200, { profileId, runs, count: runs.length });
      }
      if (parts.length === 4) {
        requireMethod(method, ['GET']);
        const profileId = resolveProfile();
        return sendJson(res, 200, { run: lcWorkflows.getRun(profileId, parts[3]) });
      }
      if (parts.length === 5 && parts[4] === 'resume') {
        requireMethod(method, ['POST']);
        const body = await readJson(req, ['approved', 'statePatch', 'note', 'profileId', 'actorProfileId']);
        const profileId = resolveProfile(body);
        const options = pick(body, ['approved', 'statePatch', 'note']);
        const run = await lcWorkflows.resumeRun(profileId, parts[3], options);
        return sendJson(res, 200, { run });
      }
      if (parts.length === 5 && parts[4] === 'rewind') {
        requireMethod(method, ['POST']);
        const body = await readJson(req, ['checkpointId', 'statePatch', 'profileId', 'actorProfileId']);
        const profileId = resolveProfile(body);
        const options = pick(body, ['statePatch']);
        const run = lcWorkflows.rewindRun(profileId, parts[3], body.checkpointId, options);
        return sendJson(res, 200, { run });
      }
      throw new AppError(404, 'Not found.');
    }

    if (section === 'memory') {
      if (parts.length === 3) {
        requireMethod(method, ['GET', 'POST']);
        if (method === 'GET') {
          const profileId = resolveProfile();
          const layers = url.searchParams.getAll('layers').filter((entry) => entry !== '');
          const memories = lcMemory.list(profileId, {
            layer: url.searchParams.get('layer') ?? undefined,
            layers: layers.length > 0 ? layers : undefined,
            namespace: url.searchParams.get('namespace') ?? undefined,
            limit: queryInt('limit', 1, 200, 50),
            offset: queryInt('offset', 0, Number.MAX_SAFE_INTEGER, 0),
          });
          return sendJson(res, 200, { profileId, memories, count: memories.length });
        }
        const body = await readJson(req, [
          'profileId', 'actorProfileId', 'id', 'layer', 'namespace', 'key', 'content', 'tags', 'confidence', 'sourceRunId',
        ]);
        const profileId = resolveProfile(body);
        const memory = lcMemory.put(profileId, pick(body, [
          'id', 'layer', 'namespace', 'key', 'content', 'tags', 'confidence', 'sourceRunId',
        ]));
        return sendJson(res, 201, { memory });
      }
      if (parts.length === 4 && parts[3] === 'recall' && method === 'POST') {
        requireMethod(method, ['POST']);
        const body = await readJson(req, ['query', 'layers', 'layer', 'namespace', 'limit', 'profileId', 'actorProfileId']);
        const profileId = resolveProfile(body);
        const memories = lcMemory.recall(profileId, pick(body, ['query', 'layers', 'layer', 'namespace', 'limit']));
        return sendJson(res, 200, { profileId, memories, count: memories.length });
      }
      if (parts.length === 4) {
        requireMethod(method, ['PATCH', 'DELETE']);
        if (method === 'PATCH') {
          const body = await readJson(req, [
            'content', 'tags', 'confidence', 'layer', 'namespace', 'key', 'sourceRunId', 'profileId', 'actorProfileId',
          ]);
          const profileId = resolveProfile(body);
          const memory = lcMemory.update(profileId, parts[3], pick(body, [
            'content', 'tags', 'confidence', 'layer', 'namespace', 'key', 'sourceRunId',
          ]));
          return sendJson(res, 200, { memory });
        }
        const profileId = resolveProfile();
        return sendJson(res, 200, lcMemory.delete(profileId, parts[3]));
      }
      throw new AppError(404, 'Not found.');
    }

    if (section === 'rag') {
      if (parts.length === 4 && parts[3] === 'docs') {
        requireMethod(method, ['GET', 'POST']);
        if (method === 'GET') {
          const profileId = resolveProfile();
          const documents = lcRag.listDocuments(profileId);
          return sendJson(res, 200, { profileId, documents, count: documents.length });
        }
        const body = await readJson(req, [
          'profileId', 'actorProfileId', 'docId', 'title', 'sourceType', 'sourceRef', 'content', 'chunkSize', 'chunkOverlap',
        ]);
        const profileId = resolveProfile(body);
        const document = lcRag.indexDocument(profileId, pick(body, [
          'docId', 'title', 'sourceType', 'sourceRef', 'content', 'chunkSize', 'chunkOverlap',
        ]));
        return sendJson(res, 201, { document });
      }
      if (parts.length === 5 && parts[3] === 'docs') {
        requireMethod(method, ['DELETE']);
        const profileId = resolveProfile();
        return sendJson(res, 200, lcRag.deleteDocument(profileId, parts[4]));
      }
      if (parts.length === 4 && parts[3] === 'retrieve') {
        requireMethod(method, ['POST']);
        const body = await readJson(req, ['query', 'topK', 'sourceTypes', 'rewriteQueries', 'profileId', 'actorProfileId']);
        const profileId = resolveProfile(body);
        const results = lcRag.retrieve(profileId, pick(body, ['query', 'topK', 'sourceTypes', 'rewriteQueries']));
        const variants = rewriteQuery(body.query);
        const rewrittenQueries = body.rewriteQueries === false ? variants.slice(0, 1) : variants;
        return sendJson(res, 200, { profileId, query: body.query, rewrittenQueries, results, count: results.length });
      }
      throw new AppError(404, 'Not found.');
    }

    if (section === 'middleware') {
      if (parts.length === 3) {
        requireMethod(method, ['GET', 'POST']);
        if (method === 'GET') {
          const profileId = resolveProfile();
          const rules = lcMiddleware.listRules(profileId);
          return sendJson(res, 200, { profileId, rules, count: rules.length });
        }
        const body = await readJson(req, ['kind', 'name', 'priority', 'enabled', 'config', 'profileId', 'actorProfileId']);
        const profileId = resolveProfile(body);
        const rule = lcMiddleware.createRule(profileId, pick(body, ['kind', 'name', 'priority', 'enabled', 'config']));
        return sendJson(res, 201, { rule });
      }
      if (parts.length === 4 && parts[3] === 'check' && method === 'POST') {
        requireMethod(method, ['POST']);
        const body = await readJson(req, ['toolName', 'args', 'estimatedCostUsd', 'profileId', 'actorProfileId']);
        const profileId = resolveProfile(body);
        const evaluation = lcMiddleware.evaluateBeforeTool(profileId, pick(body, ['toolName', 'args', 'estimatedCostUsd']));
        return sendJson(res, 200, { profileId, ...evaluation });
      }
      if (parts.length === 4) {
        requireMethod(method, ['PATCH', 'DELETE']);
        if (method === 'PATCH') {
          const body = await readJson(req, ['name', 'priority', 'enabled', 'config', 'profileId', 'actorProfileId']);
          const profileId = resolveProfile(body);
          const rule = lcMiddleware.updateRule(profileId, parts[3], pick(body, ['name', 'priority', 'enabled', 'config']));
          return sendJson(res, 200, { rule });
        }
        const profileId = resolveProfile();
        return sendJson(res, 200, lcMiddleware.deleteRule(profileId, parts[3]));
      }
      throw new AppError(404, 'Not found.');
    }

    if (section === 'traces') {
      if (parts.length === 3) {
        requireMethod(method, ['GET']);
        const profileId = resolveProfile();
        const traces = lcTraces.listTraces(profileId, {
          limit: queryInt('limit', 1, 200, 50),
          offset: queryInt('offset', 0, Number.MAX_SAFE_INTEGER, 0),
        });
        return sendJson(res, 200, { profileId, traces, count: traces.length });
      }
      if (parts.length === 4) {
        requireMethod(method, ['GET', 'DELETE']);
        const profileId = resolveProfile();
        if (method === 'GET') {
          return sendJson(res, 200, lcTraces.getTrace(profileId, parts[3]));
        }
        return sendJson(res, 200, lcTraces.deleteTrace(profileId, parts[3]));
      }
      if (parts.length === 5 && parts[4] === 'eval') {
        requireMethod(method, ['POST']);
        const body = await readJson(req, ['checks', 'profileId', 'actorProfileId']);
        const profileId = resolveProfile(body);
        const evaluation = lcTraces.evaluateTrace(profileId, parts[3], body.checks);
        return sendJson(res, 201, { evaluation });
      }
      throw new AppError(404, 'Not found.');
    }

    if (section === 'evals') {
      if (parts.length === 3) {
        requireMethod(method, ['GET']);
        const profileId = resolveProfile();
        const traceId = url.searchParams.get('traceId') ?? undefined;
        const evaluations = lcTraces.listEvals(profileId, {
          traceId,
          limit: queryInt('limit', 1, 200, 50),
        });
        return sendJson(res, 200, { profileId, evaluations, count: evaluations.length });
      }
      throw new AppError(404, 'Not found.');
    }

    throw new AppError(404, 'Not found.');
  }

  async function handleApi(req, res, url, path) {
    let parts;
    try {
      parts = path.split('/').filter(Boolean).map(decodeURIComponent);
    } catch {
      throw new AppError(400, 'The path is not valid.');
    }
    const method = req.method ?? '';

    if (parts.length >= 2 && parts[1] === 'spaces') {
      return handleSpacesApi(req, res, url, parts, method);
    }

    if (parts.length >= 2 && parts[1] === 'lc') {
      return handleLcApi(req, res, url, parts, method);
    }

    if (parts.length >= 2 && parts[1] === 'toolbox') {
      return handleToolboxApi(req, res, parts, method);
    }

    if (parts.length >= 2 && parts[1] === 'media') {
      return handleMediaApi(req, res, url, parts, method);
    }

    if (parts.length >= 2 && parts[1] === 'handoffs') {
      return handleHandoffsApi(req, res, parts, method);
    }

    if (parts.length >= 2 && parts[1] === 'obsidian') {
      return handleObsidianApi(req, res, parts, method);
    }

    if (parts.length >= 2 && parts[1] === 'triggers') {
      return handleTriggersApi(req, res, url, parts, method);
    }

    if (parts.length >= 2 && parts[1] === 'computer') {
      return handleComputerApi(req, res, url, parts, method);
    }

    if (parts.length === 2 && parts[1] === 'shared-settings') {
      requireMethod(method, ['GET', 'PATCH']);
      if (method === 'GET') {
        return sendJson(res, 200, {
          revision: store.revision(),
          ...defaultSharedSettings(),
          ...store.getSharedSettings(),
        });
      }
      const body = await readJson(req, ['revision', ...SHARED_SETTING_NAMES]);
      if (body.revision === undefined) {
        throw new AppError(400, 'revision is required. Read the settings first with GET /api/shared-settings.');
      }
      if (!Number.isSafeInteger(body.revision) || body.revision < 1) {
        throw new AppError(400, 'revision must be a whole number.');
      }
      const patch = {};
      for (const name of SHARED_SETTING_NAMES) {
        if (body[name] !== undefined) patch[name] = checkSharedSetting(name, body[name]);
      }
      if (Object.keys(patch).length === 0) throw new AppError(400, 'Give at least one setting to change.');
      const saved = store.patchSharedSettings(body.revision, patch);
      return sendJson(res, 200, {
        revision: saved.revision,
        ...defaultSharedSettings(),
        ...saved.values,
      });
    }

    if (parts.length === 2 && parts[1] === 'changes') {
      requireMethod(method, ['GET']);
      const sinceText = url.searchParams.get('since');
      if (sinceText === null || !/^\d+$/.test(sinceText)) throw new AppError(400, 'since must be a whole number.');
      const since = Number(sinceText);
      if (!Number.isSafeInteger(since)) throw new AppError(400, 'since must be a whole number.');
      return handleChanges(res, since);
    }

    if (parts.length === 2 && parts[1] === 'layout') {
      requireMethod(method, ['GET', 'PUT']);
      const newPhone = url.searchParams.get('builtins') === '2';
      if (method === 'GET') {
        const layout = store.getLayout();
        if (newPhone) return sendJson(res, 200, layout);
        return sendJson(res, 200, { ...layout, tabs: layout.tabs.filter((entry) => entry !== 'todo') });
      }
      const body = await readJson(req, ['revision', 'tabs', 'hidden']);
      if (body.revision === undefined) throw new AppError(400, 'revision is required. Read the layout first with GET /api/layout.');
      if (!Number.isSafeInteger(body.revision) || body.revision < 1) throw new AppError(400, 'revision must be a whole number.');
      if (body.tabs === undefined) throw new AppError(400, 'tabs is required.');
      if (body.hidden === undefined) throw new AppError(400, 'hidden is required.');
      checkLayoutShape(body.tabs, body.hidden);
      if (newPhone) {
        const missing = BUILT_IN_ENTRIES.filter((entry) => !body.tabs.includes(entry));
        if (missing.length > 0) {
          throw new AppError(400, `tabs must name every built-in entry once: ${BUILT_IN_ENTRIES.join(', ')}.`);
        }
      } else if (body.tabs.includes('todo')) {
        throw new AppError(400, 'Each tab must be feed, ideas, goals, library or app:<uuid>.');
      }
      return sendJson(res, 200, store.setLayout(body.revision, body.tabs, body.hidden, { oldPhone: !newPhone }));
    }

    if (parts.length === 2 && parts[1] === 'apps') {
      requireMethod(method, ['GET']);
      return sendJson(res, 200, { revision: store.revision(), apps: store.listApps().map(withLink) });
    }

    if (parts.length === 3 && parts[1] === 'apps') {
      requireMethod(method, ['GET', 'PATCH', 'DELETE']);
      const id = parts[2];
      if (!isUuid(id)) throw new AppError(404, 'App not found.');
      if (method === 'GET') {
        const app = store.getApp(id);
        if (!app) throw new AppError(404, 'App not found.');
        return sendJson(res, 200, { ...withLink(app), html: FIT_STYLE + app.html, revision: store.revision() });
      }
      if (method === 'PATCH') {
        const body = await readJson(req, ['appears']);
        if (body.appears === undefined) throw new AppError(400, 'appears is required. Use null to show the app always.');
        const appears = checkAppears(body.appears);
        const { app, revision } = store.setAppAppears(id, appears);
        return sendJson(res, 200, { ...withLink(app), revision });
      }
      const { revision } = store.deleteApp(id);
      return sendJson(res, 200, { ok: true, revision });
    }

    if (parts.length === 4 && parts[1] === 'apps' && parts[3] === 'pictures') {
      requireMethod(method, ['POST']);
      const appId = parts[2];
      if (!isUuid(appId)) throw new AppError(404, 'App not found.');
      if (!store.getAppRow(appId)) throw new AppError(404, 'App not found.');
      const bytes = await readBytes(req, MAX_PICTURE_BYTES, 'The picture must be at most 1.5 MB.');
      const header = req.headers['content-type'];
      const type = checkPictureForUpload(typeof header === 'string' ? header : '', bytes);
      const { picture, revision } = store.addPicture(appId, type, bytes);
      return sendJson(res, 201, { picture, reference: `picture:${picture.id}`, revision });
    }

    if (parts.length === 5 && parts[1] === 'apps' && parts[3] === 'pictures') {
      requireMethod(method, ['GET']);
      const appId = parts[2];
      const pictureId = parts[4];
      if (!isUuid(appId)) throw new AppError(404, 'App not found.');
      if (!isUuid(pictureId)) throw new AppError(404, 'Picture not found.');
      const picture = store.getPicture(appId, pictureId);
      if (res.writableEnded) return;
      res.writeHead(200, {
        'content-type': picture.type,
        'content-length': picture.size,
        'cache-control': 'private, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
      });
      res.end(picture.bytes);
      return;
    }

    if (parts.length === 2 && parts[1] === 'todos') {
      requireMethod(method, ['GET']);
      return sendJson(res, 200, store.getTodos());
    }

    if (parts.length === 3 && parts[1] === 'todos' && parts[2] === 'settings') {
      requireMethod(method, ['PATCH']);
      const body = await readJson(req, ['dailyAt']);
      if (body.dailyAt === undefined) {
        throw new AppError(400, 'dailyAt is required: a time HH:mm or null to turn the daily line off.');
      }
      const dailyAt = checkDailyAt(body.dailyAt);
      const saved = store.setDailyAt(dailyAt);
      return sendJson(res, 200, { ok: true, dailyAt: saved.dailyAt, revision: saved.revision });
    }

    if (parts.length === 2 && parts[1] === 'reminders') {
      requireMethod(method, ['GET', 'POST']);
      if (method === 'GET') {
        const full = url.searchParams.get('full') === '1';
        return sendJson(res, 200, {
          revision: store.revision(),
          reminders: full ? store.listRemindersFull() : store.listRemindersLegacy(),
        });
      }
      const body = await readJson(req, [
        'clientId', 'at', 'text', 'date', 'time', 'repeat', 'days', 'appId',
        'kind', 'due', 'againEvery', 'againUntil', 'note',
      ]);
      const { clientId, at } = phoneChangeMeta(body);
      const checked = checkReminder(body);
      let appId = null;
      if (body.appId !== undefined && body.appId !== null) {
        if (typeof body.appId !== 'string' || body.appId === '') {
          throw new AppError(400, 'appId must be an app id from apps_list or null.');
        }
        appId = body.appId;
      }
      const { reminder, revision } = store.createReminder({ ...checked, appId }, { at, clientId });
      return sendJson(res, 201, { reminder, revision });
    }

    if (parts.length === 3 && parts[1] === 'reminders') {
      requireMethod(method, ['PATCH', 'DELETE']);
      const id = parts[2];
      if (!isUuid(id)) throw new AppError(404, 'Reminder not found.');
      if (method === 'DELETE') {
        const { revision } = store.cancelReminder(id);
        return sendJson(res, 200, { ok: true, revision });
      }
      const body = await readJson(req, [
        'clientId', 'at', 'text', 'date', 'time', 'repeat', 'days', 'appId',
        'kind', 'due', 'againEvery', 'againUntil', 'note', 'state', 'snoozedTo',
      ]);
      const { clientId, at } = phoneChangeMeta(body);
      const patch = { ...body };
      delete patch.clientId;
      delete patch.at;
      if (Object.keys(patch).length === 0) throw new AppError(400, 'Give at least one field to change.');
      const { reminder, revision } = store.updateReminder(id, patch, { at, clientId });
      return sendJson(res, 200, { reminder, revision });
    }

    if (parts.length === 4 && parts[1] === 'reminders' && (parts[3] === 'done' || parts[3] === 'undo' || parts[3] === 'snooze')) {
      requireMethod(method, ['POST']);
      const id = parts[2];
      const action = parts[3];
      if (!isUuid(id)) throw new AppError(404, 'Reminder not found.');
      if (action === 'snooze') {
        const body = await readJson(req, ['clientId', 'at', 'date', 'time']);
        const { clientId, at } = phoneChangeMeta(body);
        if (body.date === undefined) throw new AppError(400, 'date is required for a snooze.');
        if (body.time === undefined) throw new AppError(400, 'time is required for a snooze.');
        const snoozed = checkSnooze(body.date, body.time);
        const { reminder, revision } = store.snoozeReminder(id, { ...snoozed, at, clientId });
        return sendJson(res, 200, { reminder, revision });
      }
      const body = await readJson(req, ['clientId', 'at', 'date']);
      const { clientId, at } = phoneChangeMeta(body);
      let date = null;
      if (body.date !== undefined && body.date !== null) date = checkDate(body.date);
      const result = action === 'done'
        ? store.doneReminder(id, { date, at, clientId })
        : store.undoReminder(id, { date, at, clientId });
      return sendJson(res, 200, { reminder: result.reminder, revision: result.revision });
    }

    if (parts.length === 4 && parts[1] === 'apps' && parts[3] === 'items') {
      requireMethod(method, ['GET', 'POST']);
      const appId = parts[2];
      if (!isUuid(appId)) throw new AppError(404, 'App not found.');
      if (method === 'GET') {
        const { revision, items } = store.listItems(appId, { limit: null });
        return sendJson(res, 200, { revision, items });
      }
      const body = await readJson(req, ['id', 'collection', 'fields']);
      let id = null;
      if (body.id !== undefined) {
        if (!isUuid(body.id)) throw new AppError(400, 'id must be a UUID.');
        id = body.id;
      }
      if (body.collection === undefined) throw new AppError(400, 'collection is required.');
      const collection = checkCollection(body.collection);
      if (body.fields === undefined) throw new AppError(400, 'fields is required.');
      const fields = checkFields(body.fields);
      const { item, revision } = store.addItem(appId, { id, collection, fields });
      return sendJson(res, 201, { item, revision });
    }

    if (parts.length === 5 && parts[1] === 'apps' && parts[3] === 'items') {
      requireMethod(method, ['PATCH', 'DELETE']);
      const appId = parts[2];
      const itemId = parts[4];
      if (!isUuid(appId)) throw new AppError(404, 'App not found.');
      if (method === 'PATCH') {
        const body = await readJson(req, ['fields']);
        if (body.fields === undefined) throw new AppError(400, 'fields is required.');
        const fields = checkFields(body.fields, { patch: true });
        const { item, revision } = store.updateItem(appId, itemId, fields);
        return sendJson(res, 200, { item, revision });
      }
      const result = store.removeItem(appId, itemId);
      return sendJson(res, 200, { ok: true, revision: result.revision });
    }

    throw new AppError(404, 'Not found.');
  }

  async function handle(req, res) {
    if (req.headers.origin !== undefined) {
      throw new AppError(403, 'Requests from browser pages are not allowed.');
    }
    if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')) {
      throw new AppError(404, 'Not found.');
    }
    let url;
    try {
      url = new URL(req.url, 'http://my-apps.invalid');
    } catch {
      throw new AppError(400, 'The path is not valid.');
    }
    let path = url.pathname;
    let prefixed = false;
    if (path === '/my-apps' || path.startsWith('/my-apps/')) {
      prefixed = true;
      path = path.slice('/my-apps'.length) || '/';
    }
    if (path === '/openrouter/callback') {
      if ((req.method ?? '') !== 'GET') throw new AppError(405, 'This method is not allowed here.');
      let result;
      try {
        result = await media.finishConnect(url.searchParams);
      } catch {
        result = { ok: false, reason: 'exchange' };
      }
      const status = result.ok ? 200 : (result.reason === 'exchange' ? 502 : 400);
      sendConnectPage(res, status, result);
      return;
    }
    const openMatch = /^\/open\/([^/]+)$/.exec(path);
    if (openMatch !== null) {
      if ((req.method ?? '') !== 'GET') throw new AppError(405, 'This method is not allowed here.');
      let id = null;
      try {
        id = decodeURIComponent(openMatch[1]);
      } catch {
        id = null;
      }
      if (!isUuid(id)) throw new AppError(404, 'Not found.');
      sendOpenAppPage(res, id);
      return;
    }
    if (path === '/health') {
      if (req.method !== 'GET') throw new AppError(405, 'This method is not allowed here.');
      return sendJson(res, 200, { ok: true });
    }
    if (path === '/mcp') {
      if (prefixed) throw new AppError(404, 'Not found.');
      authenticate(req, 'mcp');
      if (req.method !== 'POST') throw new AppError(405, 'Use POST for this path.');
      return handleMcp(req, res);
    }
    const webhookMatch = /^\/api\/webhooks\/([^/]+)$/.exec(path);
    if (webhookMatch !== null) {
      return handleWebhook(req, res, webhookMatch[1]);
    }
    if (path === '/api' || path.startsWith('/api/')) {
      authenticate(req, 'phone');
      return handleApi(req, res, url, path);
    }
    throw new AppError(404, 'Not found.');
  }

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   */
  function handler(req, res) {
    handle(req, res).catch((err) => {
      if (res.writableEnded) return;
      if (err instanceof AppError) {
        const close = err.status === 413;
        if (close) res.shouldKeepAlive = false;
        const body = err.code ? { error: err.message, code: err.code } : { error: err.message };
        return sendJson(res, err.status, body, close);
      }
      sendJson(res, 500, { error: 'Something went wrong.' });
    });
  }

  function closeWaiters() {
    for (const waiter of [...waiters]) finishWaiter(waiter, store.revision());
  }

  return { handler, closeWaiters };
}
