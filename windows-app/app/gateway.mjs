// Phone gateway: loopback only. Checks the phone's bearer key, then passes the
// request to the engine or to My apps service with that service's own key.
import http from 'node:http';
import https from 'node:https';
import { senderOfRequest } from './phones.mjs';
import {
  buildForwardedProfileHeader,
  isAllowedPhoneProfileId,
  isMemberProfileId,
} from './shared-spaces-bridge.mjs';
import { isPrivateLanHost } from './connect-code.mjs';
import {
  classifyMemberRoute,
  isOwnerProfile,
  scrubBotForMember,
  scrubMessageForMember,
  scrubSessionForMember,
  scrubSseEventForMember,
  scrubStateForMember,
} from './member-isolation.mjs';

const DEFAULT_HEADER_LIMIT_BYTES = 16 * 1024;
const DEFAULT_IDLE_MS = 30_000;
const DEFAULT_MAX_CONNECTIONS_PER_PHONE = 16;
const DEFAULT_MAX_HEADER_COUNT = 100;
const DEFAULT_RETRY_AFTER_SECONDS = 3;
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_HEADERS_TIMEOUT_MS = 120_000;
const DEFAULT_UPLOAD_IDLE_MS = 30_000;
const DEFAULT_MAX_CONNECTIONS = 256;
const DEFAULT_MAX_UNAUTHENTICATED_CONNECTIONS = 32;
const DEFAULT_MEMBER_MAX_BUFFERED_RESPONSE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MEMBER_MAX_STREAM_RESPONSE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MEMBER_MAX_SSE_FRAME_BYTES = 1024 * 1024;
const DEFAULT_MEMBER_MAX_REQUEST_BODY_BYTES = 256 * 1024;
const DEFAULT_MEMBER_RESPONSE_IDLE_MS = 30_000;
const DEFAULT_MEMBER_MAX_BOTS_PER_PROFILE = 25;
const DEFAULT_MEMBER_BOT_CREATE_LIMIT = 10;
const DEFAULT_MEMBER_BOT_CREATE_WINDOW_MS = 60_000;
const DEFAULT_MEMBER_MAX_REQUESTS_PER_PROFILE = 8;
const MEMBER_REQUEST_HEADERS = new Set(['accept', 'content-type', 'content-length']);
const BOT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade',
]);
const STRIPPED_REQUEST_HEADERS = new Set(['host', 'origin', 'cookie', 'authorization', 'expect']);
const MAX_UPSTREAM_RESPONSE_HEADERS = 200;
// The desktop engine accepts its key only in x-nod-desktop-token; the My apps
// service accepts its phone key as a bearer token.
const ENGINE_AUTH = { header: 'x-nod-desktop-token', prefix: '' };
const APPS_AUTH = { header: 'authorization', prefix: 'Bearer ' };
const HEADER_NAME_PATTERN = /^[a-z0-9-]{1,64}$/i;
// The two browser pages of the My apps service. A browser has no key:
// OpenRouter's callback and the app open page. They are GET only, exact
// paths, and the service protects them itself (state value, no names).
const BROWSER_APP_OPEN_PATH = /^\/my-apps\/open\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BROWSER_APP_CALLBACK_PATH = '/my-apps/openrouter/callback';
// TASK-3H: browser OAuth connect pages of the local engine (an app or MCP
// connection). They are GET only, exact paths, and protect themselves with a
// one-time capability or state value. Only the local engine key is added; the
// browser key never goes in and the engine key never comes back.
const BROWSER_ENGINE_CONNECT_PATH = /^\/api\/apps\/connect\/[A-Za-z0-9._~-]{8,256}$/;
const BROWSER_ENGINE_CALLBACK_PATH = '/api/apps/callback';

/**
 * Parse an address and key from a provider callback result.
 * Accepts { address, key, host?, authHeader?, authPrefix? } where address is
 * "host:port" or an http(s) URL. The header name comes from the target when it
 * states one, otherwise from the default for this service.
 * Returns null when the provider is not ready or the value is incomplete.
 * @param {unknown} info
 * @param {{ header: string, prefix: string }} auth
 * @returns {{ protocol: string, hostname: string, port: number, hostHeader: string, key: string, basePath: string, authHeader: string, authPrefix: string } | null}
 */
function readTarget(info, auth) {
  if (!info || typeof info !== 'object') return null;
  const raw = typeof info.address === 'string' ? info.address.trim() : '';
  const key = typeof info.key === 'string' ? info.key : '';
  if (!raw || !key) return null;
  const statedHeader =
    typeof info.authHeader === 'string' && HEADER_NAME_PATTERN.test(info.authHeader)
      ? info.authHeader.toLowerCase()
      : '';
  const authHeader = statedHeader || auth.header;
  const authPrefix = statedHeader
    ? typeof info.authPrefix === 'string' && info.authPrefix.length <= 32 && !/[\r\n]/.test(info.authPrefix)
      ? info.authPrefix
      : ''
    : auth.prefix;
  let url;
  try {
    url = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? new URL(raw) : new URL(`http://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname) return null;
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  let hostHeader = url.host;
  if (typeof info.host === 'string' && info.host.trim() !== '') {
    const hostText = info.host.trim();
    try {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(hostText)) {
        const parsed = new URL(hostText);
        hostHeader = parsed.host;
      } else {
        hostHeader = new URL(`http://${hostText}`).host;
      }
    } catch {
      return null;
    }
  }
  if (!hostHeader || /[\r\n]/.test(hostHeader)) return null;
  return {
    protocol: url.protocol,
    hostname: url.hostname,
    port,
    hostHeader,
    key,
    basePath: url.pathname.replace(/\/+$/, ''),
    authHeader,
    authPrefix,
  };
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function bearerToken(value) {
  if (typeof value !== 'string') return null;
  const match = /^Bearer[ ]+(.+)$/i.exec(value);
  return match ? match[1] : null;
}

/**
 * Validate a request path once. Returns the decoded path, or null when refused.
 * Refuses "..", "//", backslash, encoded slashes and dots, and control characters.
 * @param {string} rawUrl
 * @returns {{ rawUrl: string, rawPath: string, decodedPath: string } | null}
 */
function checkPath(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return null;
  if (!rawUrl.startsWith('/')) return null;
  if (/[\u0000-\u001f\u007f]/.test(rawUrl)) return null;
  const queryAt = rawUrl.indexOf('?');
  const rawPath = queryAt === -1 ? rawUrl : rawUrl.slice(0, queryAt);
  if (rawPath.length === 0 || !rawPath.startsWith('/')) return null;
  if (rawPath.includes('\\')) return null;
  if (/%2e|%2f|%5c/i.test(rawPath)) return null;
  if (rawPath.includes('%25')) return null;
  if (rawPath.includes('//')) return null;
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (/%2e|%2f|%5c/i.test(decodedPath)) return null;
  if (decodedPath.includes('\\')) return null;
  if (decodedPath.includes('//')) return null;
  if (decodedPath.includes('..')) return null;
  if (/[\u0000-\u001f\u007f]/.test(decodedPath)) return null;
  if (decodedPath.split('/').some((part) => part === '.' || part === '..')) return null;
  return { rawUrl, rawPath, decodedPath };
}

/**
 * @param {NodeJS.ProcessEnv} headers
 * @returns {Set<string>}
 */
function connectionTokens(headers) {
  const set = new Set();
  const value = headers.connection;
  const text = Array.isArray(value) ? value.join(',') : value;
  if (typeof text === 'string') {
    for (const token of text.split(',')) {
      const name = token.trim().toLowerCase();
      if (name) set.add(name);
    }
  }
  return set;
}

/**
 * True only for the two exact My apps browser paths, with no encoding at all.
 * @param {{ rawPath: string, decodedPath: string }} parsed
 */
function isBrowserAppPath(parsed) {
  if (parsed.rawPath !== parsed.decodedPath) return false;
  if (parsed.decodedPath === BROWSER_APP_CALLBACK_PATH) return true;
  return BROWSER_APP_OPEN_PATH.test(parsed.decodedPath);
}

/**
 * True only for the engine's two browser OAuth paths, with no encoding at all.
 * The query string may be present: checkPath keeps it out of both paths.
 * @param {{ rawPath: string, decodedPath: string }} parsed
 */
function isBrowserEnginePath(parsed) {
  if (parsed.rawPath !== parsed.decodedPath) return false;
  if (parsed.decodedPath === BROWSER_ENGINE_CALLBACK_PATH) return true;
  return BROWSER_ENGINE_CONNECT_PATH.test(parsed.decodedPath);
}

/**
 * Build headers for the upstream request. Removes Origin, Cookie, Authorization
 * from the phone, all X-Forwarded-* and x-nod-* headers from outside, and puts
 * the upstream service's own key and host in place. The key goes only in the
 * header the target stated (x-nod-desktop-token for the engine, a bearer token
 * for My apps). A browser page request gets no key added.
 * @param {import('node:http').IncomingMessage} req
 * @param {{ hostHeader: string, key: string, authHeader: string, authPrefix: string }} target
 * @param {boolean} [addKey]
 * @param {boolean} [memberOnly]
 * @returns {Record<string, string | string[]>}
 */
function upstreamRequestHeaders(req, target, addKey = true, memberOnly = false) {
  const namedByConnection = connectionTokens(req.headers);
  /** @type {Record<string, string | string[]>} */
  const headers = {};
  for (const [rawName, value] of Object.entries(req.headers)) {
    const name = rawName.toLowerCase();
    if (value === undefined) continue;
    if (memberOnly && !MEMBER_REQUEST_HEADERS.has(name)) continue;
    if (STRIPPED_REQUEST_HEADERS.has(name)) continue;
    if (HOP_BY_HOP.has(name) || namedByConnection.has(name)) continue;
    if (name.startsWith('x-forwarded-') || name.startsWith('x-nod-')) continue;
    // TASK-3D anti-spoofing: a client never sets the profile header; only the
    // authenticated phone's saved profile is added below.
    if (name === 'x-myagent-profile') continue;
    headers[name] = value;
  }
  headers.host = target.hostHeader;
  if (addKey) headers[target.authHeader] = `${target.authPrefix}${target.key}`;
  return headers;
}

/**
 * @param {import('node:http').IncomingMessage} proxyRes
 * @returns {Record<string, string | string[]>}
 */
function downstreamResponseHeaders(proxyRes) {
  const namedByConnection = connectionTokens(proxyRes.headers);
  /** @type {Record<string, string | string[]>} */
  const headers = {};
  let count = 0;
  for (const [rawName, value] of Object.entries(proxyRes.headers)) {
    const name = rawName.toLowerCase();
    if (value === undefined) continue;
    if (HOP_BY_HOP.has(name) || namedByConnection.has(name)) continue;
    if (name.startsWith('proxy-')) continue;
    // A service key must never come back to a phone or a browser.
    if (name === 'x-nod-desktop-token' || name === 'authorization') continue;
    headers[name] = value;
    count += 1;
    if (count > MAX_UPSTREAM_RESPONSE_HEADERS) break;
  }
  return headers;
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {string} text
 * @param {Record<string, string | number>} [extraHeaders]
 * @param {boolean} [close]
 */
function sendText(res, status, text, extraHeaders = {}, close = true) {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.from(text, 'utf8');
  /** @type {Record<string, string | number>} */
  const headers = {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...extraHeaders,
  };
  if (close) headers.connection = 'close';
  try {
    res.writeHead(status, headers);
  } catch {
    res.destroy();
    return;
  }
  const req = res.req;
  if (req && req.method === 'HEAD') res.end();
  else res.end(body);
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} value
 * @param {boolean} [close]
 * @param {Record<string, string | number>} [extraHeaders]
 */
function sendJson(res, status, value, close = true, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  /** @type {Record<string, string | number>} */
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    ...extraHeaders,
  };
  if (close) headers.connection = 'close';
  try {
    res.writeHead(status, headers);
  } catch {
    res.destroy();
    return;
  }
  res.end(body);
}

/**
 * True for loopback and home LAN source addresses only: 127.0.0.1, 10.x,
 * 172.16-31.x, 192.168.x, ::1 and IPv4-mapped IPv6 forms of those.
 * @param {unknown} remoteAddress
 * @returns {boolean}
 */
export function isLocalOrPrivateIp(remoteAddress) {
  if (typeof remoteAddress !== 'string') return false;
  let address = remoteAddress.trim();
  if (!address) return false;
  if (address.startsWith('[') && address.endsWith(']')) address = address.slice(1, -1);
  if (address.toLowerCase().startsWith('::ffff:')) address = address.slice(7);
  if (address === '127.0.0.1' || address === '::1') return true;
  return isPrivateLanHost(address);
}

/**
 * Start the phone gateway on 127.0.0.1 (default) or 0.0.0.0 when the owner
 * turns on Home Wi-Fi mode.
 * @param {{
 *   port: number,
 *   engine: () => ({ address?: string, key?: string, host?: string } | null),
 *   myApps: () => ({ address?: string, key?: string, host?: string } | null),
 *   phones: { authenticate: (token: string, sender: string) => { ok: boolean, phone?: { id: string }, status?: number, retryAfterMs?: number, message?: string }, on?: Function, off?: Function },
 *   log?: (line: string) => void,
 *   publicHost?: () => (string | null),
 *   localRequest?: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, info: { method: string, path: string, phone: { id: string } | null }) => unknown,
 *   headerLimitBytes?: number,
 *   idleMs?: number,
 *   maxConnectionsPerPhone?: number,
 *   maxConnections?: number,
 *   maxUnauthenticatedConnections?: number,
 *   maxHeaderCount?: number,
 *   retryAfterSeconds?: number,
 *   connectTimeoutMs?: number,
 *   headersTimeoutMs?: number,
 *   uploadIdleMs?: number,
 *   memberResponseIdleMs?: number,
 *   memberMaxBufferedResponseBytes?: number,
 *   memberMaxStreamResponseBytes?: number,
 *   memberMaxSseFrameBytes?: number,
 *   memberMaxRequestBodyBytes?: number,
 *   memberMaxBotsPerProfile?: number,
 *   memberBotCreateLimit?: number,
 *   memberBotCreateWindowMs?: number,
 *   memberMaxRequestsPerProfile?: number,
 *   host?: '127.0.0.1' | '0.0.0.0',
 * }} options
 */
export async function startGateway({
  port,
  host = '127.0.0.1',
  engine,
  myApps,
  phones,
  log = () => {},
  publicHost = () => null,
  localRequest = null,
  headerLimitBytes = DEFAULT_HEADER_LIMIT_BYTES,
  idleMs = DEFAULT_IDLE_MS,
  maxConnectionsPerPhone = DEFAULT_MAX_CONNECTIONS_PER_PHONE,
  maxConnections = DEFAULT_MAX_CONNECTIONS,
  maxUnauthenticatedConnections = DEFAULT_MAX_UNAUTHENTICATED_CONNECTIONS,
  maxHeaderCount = DEFAULT_MAX_HEADER_COUNT,
  retryAfterSeconds = DEFAULT_RETRY_AFTER_SECONDS,
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  headersTimeoutMs = DEFAULT_HEADERS_TIMEOUT_MS,
  uploadIdleMs = DEFAULT_UPLOAD_IDLE_MS,
  memberResponseIdleMs = DEFAULT_MEMBER_RESPONSE_IDLE_MS,
  memberMaxBufferedResponseBytes = DEFAULT_MEMBER_MAX_BUFFERED_RESPONSE_BYTES,
  memberMaxStreamResponseBytes = DEFAULT_MEMBER_MAX_STREAM_RESPONSE_BYTES,
  memberMaxSseFrameBytes = DEFAULT_MEMBER_MAX_SSE_FRAME_BYTES,
  memberMaxRequestBodyBytes = DEFAULT_MEMBER_MAX_REQUEST_BODY_BYTES,
  memberMaxBotsPerProfile = DEFAULT_MEMBER_MAX_BOTS_PER_PROFILE,
  memberBotCreateLimit = DEFAULT_MEMBER_BOT_CREATE_LIMIT,
  memberBotCreateWindowMs = DEFAULT_MEMBER_BOT_CREATE_WINDOW_MS,
  memberMaxRequestsPerProfile = DEFAULT_MEMBER_MAX_REQUESTS_PER_PROFILE,
}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('The gateway port must be a whole number from 0 to 65535.');
  if (host !== '127.0.0.1' && host !== '0.0.0.0') {
    throw new Error('The gateway host must be 127.0.0.1 or 0.0.0.0.');
  }
  if (typeof engine !== 'function') throw new Error('The engine callback is required.');
  if (typeof myApps !== 'function') throw new Error('The My apps callback is required.');
  if (!phones || typeof phones.authenticate !== 'function') throw new Error('A phones store is required.');
  if (typeof publicHost !== 'function') throw new Error('The publicHost option must be a function.');
  if (!Number.isInteger(maxConnections) || maxConnections < 1) throw new Error('The connection limit must be a positive whole number.');
  if (!Number.isInteger(maxUnauthenticatedConnections) || maxUnauthenticatedConnections < 1) throw new Error('The connection limit without a key must be a positive whole number.');

  const safeLog = (line) => {
    try {
      log(line);
    } catch {
      // A log callback must never stop the gateway.
    }
  };

  /** @type {Set<{ phoneId: string, req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, proxyReq: import('node:http').ClientRequest, proxyRes: import('node:http').IncomingMessage | null, destroy: () => void, destroyed: boolean }>} */
  const active = new Set();
  /** @type {Map<string, Set<import('node:net').Socket>>} */
  const phoneSockets = new Map();
  /** @type {WeakMap<import('node:net').Socket, Set<string>>} */
  const socketPhones = new WeakMap();
  /** @type {WeakMap<import('node:net').Socket, NodeJS.Timeout>} */
  const idleTimers = new WeakMap();
  /** @type {Set<import('node:net').Socket>} */
  const allSockets = new Set();
  /** @type {Set<import('node:net').Socket>} */
  const unauthSockets = new Set();
  /** @type {Map<string, number[]>} */
  const memberBotCreations = new Map();
  /** @type {Map<string, number>} */
  const memberActiveRequests = new Map();
  let actualPort = port;

  /**
   * Sliding-window rate limit for member bot creation per profile.
   * @param {string} profileId
   * @returns {number} wait in ms, or 0 when allowed (the attempt is recorded)
   */
  function memberBotCreateWaitMs(profileId) {
    if (memberBotCreateLimit <= 0) return 0;
    const now = Date.now();
    const windowStart = now - memberBotCreateWindowMs;
    const list = (memberBotCreations.get(profileId) ?? []).filter((at) => at > windowStart);
    if (list.length >= memberBotCreateLimit) {
      const wait = Math.max(1, list[0] + memberBotCreateWindowMs - now);
      memberBotCreations.set(profileId, list);
      return wait;
    }
    list.push(now);
    memberBotCreations.set(profileId, list);
    if (memberBotCreations.size > 1024) {
      for (const [key, stamps] of memberBotCreations) {
        if (stamps.length === 0 || stamps[stamps.length - 1] <= windowStart) memberBotCreations.delete(key);
      }
    }
    return 0;
  }

  function closeSocketQuietly(socket) {
    try { socket.destroy(); } catch { /* already gone */ }
  }

  function evictOldestUnauthenticated() {
    const oldest = unauthSockets.values().next().value;
    if (oldest === undefined) return false;
    unauthSockets.delete(oldest);
    allSockets.delete(oldest);
    clearIdle(oldest);
    closeSocketQuietly(oldest);
    return true;
  }

  function clearIdle(socket) {
    const timer = idleTimers.get(socket);
    if (timer !== undefined) {
      clearTimeout(timer);
      idleTimers.delete(socket);
    }
  }

  function armIdle(socket) {
    if (!socket || socket.destroyed) return;
    clearIdle(socket);
    if (idleMs <= 0) return;
    const timer = setTimeout(() => {
      idleTimers.delete(socket);
      socket.destroy();
    }, idleMs);
    if (typeof timer.unref === 'function') timer.unref();
    idleTimers.set(socket, timer);
  }

  const server = http.createServer({ maxHeaderSize: headerLimitBytes }, handleRequest);
  server.maxHeadersCount = 0;
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.keepAliveTimeout = idleMs > 0 ? idleMs : 5000;

  server.on('connection', (socket) => {
    socket.on('error', () => {
      // A client that goes away is normal for a phone gateway.
    });
    if (allSockets.size >= maxConnections) {
      if (!evictOldestUnauthenticated()) {
        try {
          socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        } catch {
          closeSocketQuietly(socket);
          return;
        }
        const killTimer = setTimeout(() => closeSocketQuietly(socket), 200);
        if (typeof killTimer.unref === 'function') killTimer.unref();
        return;
      }
    }
    allSockets.add(socket);
    unauthSockets.add(socket);
    while (unauthSockets.size > maxUnauthenticatedConnections) {
      if (!evictOldestUnauthenticated()) break;
    }
    armIdle(socket);
    socket.on('close', () => {
      allSockets.delete(socket);
      unauthSockets.delete(socket);
      clearIdle(socket);
      const ids = socketPhones.get(socket);
      if (ids) {
        for (const id of ids) {
          const set = phoneSockets.get(id);
          if (set) {
            set.delete(socket);
            if (set.size === 0) phoneSockets.delete(id);
          }
        }
        socketPhones.delete(socket);
      }
    });
  });

  // The phone app uses HTTP and server-sent events only (no WebSocket anywhere
  // in ../mobile/src), so every upgrade is refused.
  server.on('upgrade', (req, socket) => {
    if (host === '0.0.0.0' && !isLocalOrPrivateIp(req && req.socket ? req.socket.remoteAddress : undefined)) {
      const text = 'Only devices on your home Wi-Fi can connect here.';
      try {
        socket.write(
          `HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
        );
      } catch {
        // The socket may already be closed.
      }
      socket.destroy();
      return;
    }
    try {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    } catch {
      // The socket may already be closed.
    }
    socket.destroy();
  });

  server.on('clientError', (err, socket) => {
    if (!socket.writable) return;
    const status = err && err.code === 'HPE_HEADER_OVERFLOW'
      ? '431 Request Header Fields Too Large'
      : '400 Bad Request';
    try {
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    } catch {
      socket.destroy();
    }
  });

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   */
  function handleRequest(req, res) {
    if (host === '0.0.0.0' && !isLocalOrPrivateIp(req && req.socket ? req.socket.remoteAddress : undefined)) {
      if (typeof req.resume === 'function') req.resume();
      sendText(res, 403, 'Only devices on your home Wi-Fi can connect here.');
      return;
    }
    const socket = req.socket;
    clearIdle(socket);
    res.on('finish', () => armIdle(socket));
    res.on('close', () => armIdle(socket));

    if (req.rawHeaders.length / 2 > maxHeaderCount) {
      req.resume();
      sendText(res, 431, 'Too many request headers.');
      return;
    }

    const hostHeader = typeof req.headers.host === 'string' ? req.headers.host.trim().toLowerCase() : '';
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== '') {
      req.resume();
      sendText(res, 403, 'Requests from browser pages are not allowed.');
      return;
    }

    const allowedHosts = new Set([
      `127.0.0.1:${actualPort}`,
      `localhost:${actualPort}`,
    ]);
    // In Home Wi-Fi mode the phone connects by this PC's own LAN address.
    if (host === '0.0.0.0') {
      const colonAt = hostHeader.lastIndexOf(':');
      if (colonAt > 0) {
        const name = hostHeader.slice(0, colonAt);
        const portNumber = Number(hostHeader.slice(colonAt + 1));
        if (portNumber === actualPort && isPrivateLanHost(name)) allowedHosts.add(hostHeader);
      }
    }
    try {
      const publicValue = publicHost();
      if (typeof publicValue === 'string' && publicValue.trim() !== '') {
        allowedHosts.add(publicValue.trim().toLowerCase());
      }
    } catch {
      // A broken public host hint must not open the gateway to other hosts.
    }
    if (hostHeader === '' || !allowedHosts.has(hostHeader)) {
      req.resume();
      sendText(res, 403, 'This address is not allowed.');
      return;
    }

    const parsedUrl = checkPath(req.url ?? '/');
    const browserPath = req.method === 'GET' && parsedUrl !== null && isBrowserAppPath(parsedUrl);
    const browserEnginePath =
      req.method === 'GET' && parsedUrl !== null && isBrowserEnginePath(parsedUrl);
    const browserRequest = browserPath || browserEnginePath;
    const token = bearerToken(req.headers.authorization);
    if (!browserRequest && (token === null || token === '')) {
      req.resume();
      sendText(res, 401, 'Missing access key.');
      return;
    }

    let auth = null;
    if (!browserRequest) {
      const sender = senderOfRequest(req);
      try {
        auth = phones.authenticate(token, sender);
      } catch {
        req.resume();
        sendText(res, 401, 'Wrong access key.');
        return;
      }
      if (!auth || !auth.ok || !auth.phone || typeof auth.phone.id !== 'string') {
        req.resume();
        const status = auth && auth.status === 429 ? 429 : 401;
        /** @type {Record<string, string | number>} */
        const extra = {};
        if (status === 429) {
          const waitMs = auth && Number.isFinite(auth.retryAfterMs) ? auth.retryAfterMs : 1000;
          extra['retry-after'] = String(Math.max(1, Math.ceil(waitMs / 1000)));
        }
        const text = status === 429
          ? 'Too many wrong keys. Wait a moment and try again.'
          : 'Wrong access key.';
        sendText(res, status, text, extra);
        return;
      }
      unauthSockets.delete(socket);
    }

    const url = parsedUrl;
    if (!url) {
      req.resume();
      sendText(res, 400, 'The path is not valid.');
      return;
    }

    // TASK-3F: owner phones keep the unchanged behavior. Every other phone is
    // an isolated member and must pass the strict fail-closed allowlist.
    let memberMode = null;
    let memberBotIds = new Set();
    let memberProfileId = null;
    let memberBotId = null;
    if (!browserRequest && auth && auth.phone && !isOwnerProfile(auth.phone.profileId)) {
      memberProfileId = auth.phone.profileId;
      // Missing or invalid profile ids fail closed to 403 (never owner).
      if (
        typeof memberProfileId !== 'string' ||
        !isAllowedPhoneProfileId(memberProfileId) ||
        !isMemberProfileId(memberProfileId)
      ) {
        req.resume();
        sendJson(res, 403, { error: 'This section is available only to the owner.' });
        return;
      }
      try {
        const ids =
          typeof phones.getMemberBotIds === 'function'
            ? phones.getMemberBotIds(memberProfileId)
            : new Set();
        memberBotIds = ids instanceof Set ? ids : new Set(Array.isArray(ids) ? ids : []);
      } catch {
        memberBotIds = new Set();
      }
      if (
        (url.decodedPath === '/my-apps' || url.decodedPath.startsWith('/my-apps/')) &&
        url.rawPath !== url.decodedPath
      ) {
        req.resume();
        sendJson(res, 403, { error: 'This section is available only to the owner.' });
        return;
      }
      const route = classifyMemberRoute(req.method || 'GET', url.decodedPath, memberBotIds);
      if (!route.allow) {
        req.resume();
        sendJson(res, route.status || 403, { error: route.error });
        return;
      }
      if (route.mode === 'member_empty_main') {
        req.resume();
        sendJson(res, 200, { messages: [], hasMore: false });
        return;
      }
      if (route.mode === 'member_create_bot') {
        if (memberBotIds.size >= memberMaxBotsPerProfile) {
          req.resume();
          sendJson(res, 403, { error: 'This profile already has the maximum number of chats.' });
          return;
        }
        const waitMs = memberBotCreateWaitMs(memberProfileId);
        if (waitMs > 0) {
          req.resume();
          sendJson(
            res,
            429,
            { error: 'Too many new chats. Wait a moment and try again.' },
            true,
            { 'retry-after': String(Math.max(1, Math.ceil(waitMs / 1000))) },
          );
          return;
        }
      }
      if (route.botId) memberBotId = route.botId;
      memberMode = route.mode;
    }

    // TASK-2P C6: the PC's own About routes stay on this PC. The phone key was
    // already checked above; nothing from the phone is sent to the engine.
    if (typeof localRequest === 'function' && url.decodedPath.startsWith('/api/myagent/')) {
      const failLocal = () => {
        if (!res.headersSent && !res.destroyed) {
          req.resume();
          sendText(res, 500, 'My Agent did not answer.');
        } else {
          try { res.destroy(); } catch { /* already gone */ }
        }
      };
      try {
        const pending = localRequest(req, res, {
          method: req.method || 'GET',
          path: url.decodedPath,
          phone: auth && auth.phone ? { id: auth.phone.id } : null,
        });
        if (pending && typeof pending.catch === 'function') pending.catch(failLocal);
      } catch {
        failLocal();
      }
      return;
    }

    let destination;
    if (browserPath) destination = 'myApps';
    else if (browserEnginePath) destination = 'engine';
    else if (memberMode !== null) destination = memberMode === 'member_my_apps' ? 'myApps' : 'engine';
    else if (url.decodedPath.startsWith('/api/')) destination = 'engine';
    else if (url.decodedPath.startsWith('/my-apps/')) destination = 'myApps';
    else {
      req.resume();
      sendText(res, 404, 'Not found.');
      return;
    }

    const phoneId = browserRequest ? null : auth.phone.id;
    if (phoneId !== null) {
      let idsOnSocket = socketPhones.get(socket);
      if (!idsOnSocket) {
        idsOnSocket = new Set();
        socketPhones.set(socket, idsOnSocket);
      }
      if (!idsOnSocket.has(phoneId)) {
        let set = phoneSockets.get(phoneId);
        if (!set) {
          set = new Set();
          phoneSockets.set(phoneId, set);
        }
        if (set.size >= maxConnectionsPerPhone) {
          req.resume();
          sendText(res, 429, 'Too many open connections from this phone.', { 'retry-after': '1' });
          return;
        }
        set.add(socket);
        idsOnSocket.add(phoneId);
      }
    }

    let targetInfo;
    try {
      targetInfo = destination === 'engine' ? engine() : myApps();
    } catch {
      targetInfo = null;
    }
    const target = readTarget(targetInfo, destination === 'engine' ? ENGINE_AUTH : APPS_AUTH);
    if (!target) {
      req.resume();
      const text = destination === 'engine'
        ? 'My Agent is starting. Try again in a moment.'
        : 'My apps is starting. Try again in a moment.';
      sendText(res, 503, text, { 'retry-after': String(retryAfterSeconds) });
      return;
    }

    const headers = upstreamRequestHeaders(req, target, !browserPath, memberProfileId !== null);
    if (!browserPath && destination === 'myApps' && auth && auth.phone) {
      const profileHeader = buildForwardedProfileHeader(auth.phone);
      if (!profileHeader) {
        req.resume();
        sendJson(res, 403, { error: 'This section is available only to the owner.' });
        return;
      }
      Object.assign(headers, profileHeader);
    }
    if (memberProfileId !== null) {
      const activeCount = memberActiveRequests.get(memberProfileId) ?? 0;
      if (activeCount >= memberMaxRequestsPerProfile) {
        req.resume();
        sendJson(
          res,
          429,
          { error: 'Too many open requests for this profile. Try again.' },
          true,
          { 'retry-after': '1' },
        );
        return;
      }
      memberActiveRequests.set(memberProfileId, activeCount + 1);
    }

    const transport = target.protocol === 'https:' ? https : http;
    const upstreamPath = `${target.basePath}${url.rawUrl}`;
    const proxyReq = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method: req.method,
      path: upstreamPath,
      headers,
      agent: false,
      setHost: false,
    });

    let connectTimer = null;
    let headersTimer = null;
    let uploadTimer = null;
    let responseTimer = null;
    let clearUpstreamTimers = () => {};
    /** @type {any} */
    const entry = {
      phoneId,
      req,
      res,
      proxyReq,
      proxyRes: null,
      destroyed: false,
      aborted: false,
      releaseMember() {
        if (memberProfileId === null) return;
        const current = memberActiveRequests.get(memberProfileId);
        if (current === undefined) return;
        if (current <= 1) memberActiveRequests.delete(memberProfileId);
        else memberActiveRequests.set(memberProfileId, current - 1);
      },
      destroy() {
        if (entry.destroyed) return;
        entry.destroyed = true;
        clearUpstreamTimers();
        try { proxyReq.destroy(); } catch { /* already gone */ }
        try { if (entry.proxyRes) entry.proxyRes.destroy(); } catch { /* already gone */ }
        try { res.destroy(); } catch { /* already gone */ }
        try { req.destroy(); } catch { /* already gone */ }
      },
    };
    active.add(entry);

    connectTimer = setTimeout(() => {
      if (!entry.destroyed && !entry.proxyRes) proxyReq.destroy(new Error('connect timeout'));
    }, connectTimeoutMs);
    if (typeof connectTimer.unref === 'function') connectTimer.unref();
    headersTimer = setTimeout(() => {
      if (!entry.destroyed && !entry.proxyRes) proxyReq.destroy(new Error('headers timeout'));
    }, headersTimeoutMs);
    if (typeof headersTimer.unref === 'function') headersTimer.unref();
    const armResponseIdle = () => {
      if (responseTimer) {
        clearTimeout(responseTimer);
        responseTimer = null;
      }
      if (memberProfileId === null || memberResponseIdleMs <= 0 || entry.destroyed) return;
      responseTimer = setTimeout(() => {
        responseTimer = null;
        if (!entry.destroyed) entry.destroy();
      }, memberResponseIdleMs);
      if (typeof responseTimer.unref === 'function') responseTimer.unref();
    };
    clearUpstreamTimers = () => {
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      if (headersTimer) { clearTimeout(headersTimer); headersTimer = null; }
      if (uploadTimer) { clearTimeout(uploadTimer); uploadTimer = null; }
      if (responseTimer) { clearTimeout(responseTimer); responseTimer = null; }
    };

    const clearUploadTimer = () => {
      if (uploadTimer) { clearTimeout(uploadTimer); uploadTimer = null; }
    };
    const armUploadTimer = () => {
      clearUploadTimer();
      if (uploadIdleMs <= 0 || req.complete || entry.destroyed) return;
      uploadTimer = setTimeout(() => {
        uploadTimer = null;
        if (entry.destroyed) return;
        if (!res.headersSent && !res.destroyed) {
          req.resume();
          sendText(res, 408, 'The upload stopped before it was finished.');
        }
        entry.destroy();
      }, uploadIdleMs);
      if (typeof uploadTimer.unref === 'function') uploadTimer.unref();
    };

    proxyReq.on('socket', (upstreamSocket) => {
      // Late socket errors after a finished response must never become an
      // uncaught error in the main process.
      upstreamSocket.on('error', () => {
        if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      });
      if (!upstreamSocket.connecting) {
        if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
        return;
      }
      upstreamSocket.once('connect', () => {
        if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      });
    });

    function handleMemberBuffered(proxyRes) {
      const chunks = [];
      let totalBytes = 0;
      let done = false;
      const finish = (status, payload) => {
        if (done || res.writableEnded || res.destroyed) return;
        done = true;
        sendJson(res, status, payload);
      };
      const tooLarge = () => {
        if (done) return;
        done = true;
        try { proxyRes.destroy(); } catch { /* already gone */ }
        if (!res.headersSent && !res.destroyed) sendJson(res, 502, { error: 'My Agent sent too much data.' });
        else if (!res.writableEnded) res.destroy();
      };
      proxyRes.on('data', (chunk) => {
        if (done) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > memberMaxBufferedResponseBytes) {
          tooLarge();
          return;
        }
        chunks.push(buf);
      });
      proxyRes.on('error', () => {
        if (done) return;
        if (!res.headersSent && !res.destroyed) finish(502, { error: 'My Agent is not reachable.' });
        else if (!res.writableEnded) res.destroy();
      });
      proxyRes.on('aborted', () => {
        if (done) return;
        if (!res.headersSent && !res.destroyed) finish(502, { error: 'My Agent is not reachable.' });
        else if (!res.writableEnded) res.destroy();
      });
      proxyRes.on('end', () => {
        if (done || res.writableEnded || res.destroyed) return;
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        let wasJson = false;
        try {
          parsed = JSON.parse(text);
          wasJson = true;
        } catch {
          wasJson = false;
        }
        const status = proxyRes.statusCode || 502;
        const success = status >= 200 && status < 300;
        const isObject = wasJson && parsed && typeof parsed === 'object' && !Array.isArray(parsed);
        const errorAnswer = () => {
          if (!success) {
            const errorStatus = status >= 400 && status < 500 ? status : 502;
            const message =
              isObject && typeof parsed.error === 'string' && parsed.error.length <= 200
                ? parsed.error
                : 'My Agent did not answer.';
            finish(errorStatus, { error: message });
          } else {
            finish(502, { error: 'My Agent did not answer.' });
          }
        };
        if (memberMode === 'member_create_bot') {
          if (!success || status !== 200 && status !== 201) {
            errorAnswer();
            return;
          }
          if (!isObject) {
            finish(502, { error: 'My Agent did not answer.' });
            return;
          }
          const wrapped =
            parsed.bot && typeof parsed.bot === 'object' && !Array.isArray(parsed.bot);
          const sourceBot = wrapped ? parsed.bot : parsed;
          const createdId = typeof sourceBot.id === 'string' ? sourceBot.id : '';
          if (
            !createdId ||
            createdId.length > 256 ||
            !BOT_ID_PATTERN.test(createdId)
          ) {
            finish(502, { error: 'My Agent did not answer.' });
            return;
          }
          const cleanBot = scrubBotForMember(sourceBot);
          if (!cleanBot || cleanBot.id !== createdId) {
            finish(502, { error: 'My Agent did not answer.' });
            return;
          }
          try {
            if (typeof phones.addMemberBot !== 'function') {
              finish(500, { error: 'The new chat could not be saved.' });
              return;
            }
            phones.addMemberBot(memberProfileId, createdId);
          } catch (error) {
            const message = error && error.message ? error.message : '';
            if (String(message).includes('maximum number of chats')) {
              finish(403, { error: 'This profile already has the maximum number of chats.' });
            } else {
              finish(500, { error: 'The new chat could not be saved.' });
            }
            return;
          }
          finish(status, wrapped ? { ...parsed, bot: cleanBot } : cleanBot);
          return;
        }
        if (memberMode === 'member_bot' && req.method === 'DELETE') {
          if (!success) {
            errorAnswer();
            return;
          }
          try {
            if (typeof phones.removeMemberBot === 'function' && memberBotId) {
              phones.removeMemberBot(memberProfileId, memberBotId);
            }
          } catch {
            // The bot is gone in the engine; a save error must not keep access.
          }
          finish(200, { ok: true });
          return;
        }
        if (!success) {
          errorAnswer();
          return;
        }
        if (!isObject) {
          finish(502, { error: 'My Agent did not answer.' });
          return;
        }
        if (memberMode === 'member_state') {
          finish(200, scrubStateForMember(parsed, memberBotIds));
          return;
        }
        if (memberMode === 'member_bot') {
          const wrapped =
            parsed.bot && typeof parsed.bot === 'object' && !Array.isArray(parsed.bot) && !parsed.id;
          const cleanBot = scrubBotForMember(wrapped ? parsed.bot : parsed);
          if (!cleanBot) {
            finish(502, { error: 'My Agent did not answer.' });
            return;
          }
          finish(status, wrapped ? { ...parsed, bot: cleanBot } : cleanBot);
          return;
        }
        if (memberMode === 'member_bot_messages') {
          if (Array.isArray(parsed.messages)) {
            const messages = parsed.messages.map(scrubMessageForMember).filter(Boolean);
            finish(200, { messages, hasMore: parsed.hasMore === true });
            return;
          }
          if (req.method === 'POST') {
            const single = parsed.message && typeof parsed.message === 'object' ? parsed.message : parsed;
            const clean = scrubMessageForMember(single);
            finish(status, clean ?? { ok: true });
            return;
          }
          finish(502, { error: 'My Agent did not answer.' });
          return;
        }
        const label = auth && auth.phone && typeof auth.phone.name === 'string' ? auth.phone.name : 'Member';
        finish(200, scrubSessionForMember(parsed, label));
      });
      res.on('close', () => {
        if (!res.writableEnded) proxyRes.destroy();
      });
    }

    function handleMemberSse(proxyRes) {
      const status = proxyRes.statusCode || 502;
      if (status !== 200) {
        proxyRes.resume();
        proxyRes.destroy();
        sendJson(res, 502, { error: 'My Agent is not reachable.' });
        return;
      }
      let responseHeaders;
      try {
        responseHeaders = downstreamResponseHeaders(proxyRes);
      } catch {
        responseHeaders = {};
      }
      delete responseHeaders['content-length'];
      delete responseHeaders['content-encoding'];
      delete responseHeaders['transfer-encoding'];
      responseHeaders['content-type'] = 'text/event-stream; charset=utf-8';
      responseHeaders['cache-control'] = 'no-cache';
      try {
        res.writeHead(200, responseHeaders);
      } catch {
        proxyRes.destroy();
        res.destroy();
        return;
      }
      let buffer = '';
      let paused = false;
      let overflowed = false;
      const overflow = () => {
        if (overflowed) return;
        overflowed = true;
        buffer = '';
        try { proxyRes.destroy(); } catch { /* already gone */ }
        if (!res.writableEnded) {
          try { res.destroy(); } catch { /* already gone */ }
        }
      };
      const writeFrame = (frame) => {
        if (overflowed || res.writableEnded || res.destroyed) return;
        const accepted = res.write(frame);
        if (!accepted && !paused) {
          paused = true;
          proxyRes.pause();
          res.once('drain', () => {
            paused = false;
            if (!res.destroyed && !overflowed) proxyRes.resume();
          });
        }
      };
      const emitFrame = (eventName, data) => {
        const scrubbed = scrubSseEventForMember(eventName, data, memberBotIds);
        if (scrubbed === null || scrubbed === undefined) return;
        const payload = JSON.stringify(scrubbed);
        writeFrame(`data: ${payload}\n\n`);
      };
      const processFrame = (frameText) => {
        if (!frameText) return;
        let eventName = 'message';
        const dataLines = [];
        for (const rawLine of frameText.split(/\r?\n/)) {
          if (!rawLine || rawLine.startsWith(':')) continue;
          const colon = rawLine.indexOf(':');
          const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
          let value = colon === -1 ? '' : rawLine.slice(colon + 1);
          if (value.startsWith(' ')) value = value.slice(1);
          if (field === 'event') eventName = value;
          else if (field === 'data') dataLines.push(value);
        }
        if (dataLines.length === 0) return;
        const dataText = dataLines.join('\n');
        let data;
        try {
          data = JSON.parse(dataText);
        } catch {
          data = dataText;
        }
        emitFrame(eventName, data);
      };
      const drain = (final) => {
        if (overflowed) return;
        for (;;) {
          const match = /\r?\n\r?\n/.exec(buffer);
          if (!match) break;
          const frameText = buffer.slice(0, match.index);
          buffer = buffer.slice(match.index + match[0].length);
          if (Buffer.byteLength(frameText, 'utf8') > memberMaxSseFrameBytes) {
            overflow();
            return;
          }
          processFrame(frameText);
        }
        if (final && buffer.trim() !== '') {
          const tail = buffer;
          buffer = '';
          if (Buffer.byteLength(tail, 'utf8') > memberMaxSseFrameBytes) {
            overflow();
            return;
          }
          processFrame(tail);
        }
        if (!final && Buffer.byteLength(buffer, 'utf8') > memberMaxSseFrameBytes) overflow();
      };
      proxyRes.setEncoding('utf8');
      proxyRes.on('data', (chunk) => {
        if (overflowed || res.writableEnded || res.destroyed) return;
        buffer += chunk;
        drain(false);
      });
      proxyRes.on('end', () => {
        drain(true);
        if (!overflowed && !res.writableEnded) res.end();
      });
      proxyRes.on('aborted', () => {
        if (!res.writableEnded) res.destroy();
      });
      proxyRes.on('error', () => {
        if (!res.writableEnded) res.destroy();
      });
      res.on('close', () => {
        if (!res.writableEnded) proxyRes.destroy();
      });
    }

    function handleMemberStream(proxyRes) {
      let responseHeaders;
      try {
        responseHeaders = downstreamResponseHeaders(proxyRes);
      } catch {
        responseHeaders = {};
      }
      try {
        res.writeHead(proxyRes.statusCode || 502, responseHeaders);
      } catch {
        proxyRes.destroy();
        res.destroy();
        return;
      }
      let totalBytes = 0;
      proxyRes.on('data', (chunk) => {
        if (res.writableEnded || res.destroyed) {
          proxyRes.destroy();
          return;
        }
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > memberMaxStreamResponseBytes) {
          proxyRes.destroy();
          res.destroy();
          return;
        }
        const accepted = res.write(buf);
        if (!accepted) {
          proxyRes.pause();
          res.once('drain', () => {
            if (!res.destroyed) proxyRes.resume();
          });
        }
      });
      proxyRes.on('end', () => {
        if (!res.writableEnded) res.end();
      });
      proxyRes.on('aborted', () => {
        if (!res.writableEnded) res.destroy();
      });
      proxyRes.on('error', () => {
        if (!res.writableEnded) res.destroy();
      });
      res.on('close', () => {
        if (!res.writableEnded) proxyRes.destroy();
      });
    }

    proxyReq.on('response', (proxyRes) => {
      clearUpstreamTimers();
      entry.proxyRes = proxyRes;
      if (proxyRes.socket && typeof proxyRes.socket.on === 'function') {
        proxyRes.socket.on('error', () => {});
      }
      if (entry.destroyed || res.destroyed) {
        proxyRes.destroy();
        return;
      }
      if (memberProfileId !== null) {
        armResponseIdle();
        proxyRes.on('data', () => armResponseIdle());
        res.on('drain', () => armResponseIdle());
      }
      if (
        memberMode === 'member_state' ||
        memberMode === 'member_session' ||
        memberMode === 'member_create_bot' ||
        memberMode === 'member_bot' ||
        memberMode === 'member_bot_messages'
      ) {
        handleMemberBuffered(proxyRes);
        return;
      }
      if (memberMode === 'member_sse') {
        handleMemberSse(proxyRes);
        return;
      }
      if (memberMode === 'member_my_apps') {
        handleMemberStream(proxyRes);
        return;
      }
      let responseHeaders;
      try {
        responseHeaders = downstreamResponseHeaders(proxyRes);
      } catch {
        responseHeaders = {};
      }
      try {
        res.writeHead(proxyRes.statusCode || 502, responseHeaders);
      } catch {
        proxyRes.destroy();
        res.destroy();
        return;
      }
      proxyRes.on('aborted', () => {
        if (!res.writableEnded) res.destroy();
      });
      proxyRes.on('error', () => {
        if (!res.writableEnded) res.destroy();
      });
      res.on('close', () => {
        if (!res.writableEnded) proxyRes.destroy();
      });
      if (req.method === 'HEAD') {
        proxyRes.resume();
        res.end();
        return;
      }
      proxyRes.pipe(res);
    });

    proxyReq.on('error', () => {
      clearUpstreamTimers();
      if (entry.destroyed || entry.aborted) return;
      if (!res.headersSent && !res.destroyed) {
        req.resume();
        const text = destination === 'engine'
          ? 'My Agent is not reachable.'
          : 'My apps is not reachable.';
        sendText(res, 502, text);
      } else {
        try { res.destroy(); } catch { /* already gone */ }
      }
    });

    let memberBodyBytes = 0;
    let memberBodyRejected = false;
    const memberBodyChunks = [];
    const rejectMemberBody = () => {
      if (memberBodyRejected) return;
      memberBodyRejected = true;
      entry.aborted = true;
      clearUpstreamTimers();
      try { proxyReq.destroy(); } catch { /* already gone */ }
      if (!res.headersSent && !res.destroyed) {
        sendJson(res, 413, { error: 'The request is too large.' });
      }
      req.resume();
    };

    req.on('aborted', () => {
      entry.destroy();
    });
    req.on('error', () => {
      entry.destroy();
    });
    req.on('data', (chunk) => {
      if (!req.complete && !entry.destroyed) armUploadTimer();
      if (memberProfileId === null || memberBodyRejected) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      memberBodyBytes += buf.length;
      if (memberBodyBytes > memberMaxRequestBodyBytes) {
        rejectMemberBody();
        return;
      }
      memberBodyChunks.push(buf);
    });
    req.on('end', () => {
      clearUploadTimer();
      if (memberProfileId !== null) {
        if (!memberBodyRejected && !entry.aborted && !entry.destroyed) {
          proxyReq.end(Buffer.concat(memberBodyChunks));
        }
      }
    });
    req.on('close', () => clearUploadTimer());
    res.on('close', () => {
      active.delete(entry);
      entry.releaseMember();
      clearUpstreamTimers();
      if (!res.writableEnded) entry.destroy();
    });
    res.on('finish', () => entry.releaseMember());

    safeLog(destination === 'engine' ? 'Phone request to My Agent.' : 'Phone request to My apps.');

    if (res.destroyed || req.destroyed) {
      entry.destroy();
      entry.releaseMember();
      return;
    }
    armUploadTimer();
    if (memberProfileId !== null) {
      if (req.readableEnded && !memberBodyRejected && !entry.aborted && !entry.destroyed) {
        proxyReq.end(Buffer.concat(memberBodyChunks));
      }
    } else {
      req.pipe(proxyReq);
    }
  }

  function onPhoneRemoved(id) {
    for (const entry of [...active]) {
      if (entry.phoneId === id) entry.destroy();
    }
    const set = phoneSockets.get(id);
    if (set) {
      phoneSockets.delete(id);
      for (const socket of [...set]) {
        try { socket.destroy(); } catch { /* already gone */ }
      }
    }
    safeLog('A phone was removed. Its open connections were closed.');
  }

  if (typeof phones.on === 'function') phones.on('removed', onPhoneRemoved);

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      if (err && err.code === 'EADDRINUSE') {
        const clear = new Error(`Port ${port} is already in use by another program. Close it and try again.`);
        clear.code = 'PORT_IN_USE';
        clear.port = port;
        clear.cause = err;
        reject(clear);
      } else {
        reject(err);
      }
    };
    server.once('error', onError);
    server.listen(port, host, () => {
      server.off('error', onError);
      resolve(undefined);
    });
  });

  server.on('error', () => {
    safeLog('The phone gateway had a server error.');
  });

  const address = server.address();
  actualPort = address && typeof address === 'object' ? address.port : port;
  safeLog(`Phone gateway is listening on ${host}:${actualPort}.`);

  async function close() {
    if (typeof phones.off === 'function') phones.off('removed', onPhoneRemoved);
    for (const entry of [...active]) entry.destroy();
    active.clear();
    for (const socket of [...allSockets]) {
      try { socket.destroy(); } catch { /* already gone */ }
    }
    allSockets.clear();
    unauthSockets.clear();
    await new Promise((resolve) => {
      server.close(() => resolve(undefined));
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  }

  return { server, port: actualPort, address: host, close };
}

export default startGateway;
