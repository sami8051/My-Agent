// Phone gateway: loopback only. Checks the phone's bearer key, then passes the
// request to the engine or to My apps service with that service's own key.
import http from 'node:http';
import https from 'node:https';
import { senderOfRequest } from './phones.mjs';
import { buildForwardedProfileHeader } from './shared-spaces-bridge.mjs';
import { isPrivateLanHost } from './connect-code.mjs';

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
 * Build headers for the upstream request. Removes Origin, Cookie, Authorization
 * from the phone, all X-Forwarded-* and x-nod-* headers from outside, and puts
 * the upstream service's own key and host in place. The key goes only in the
 * header the target stated (x-nod-desktop-token for the engine, a bearer token
 * for My apps). A browser page request gets no key added.
 * @param {import('node:http').IncomingMessage} req
 * @param {{ hostHeader: string, key: string, authHeader: string, authPrefix: string }} target
 * @param {boolean} [addKey]
 * @returns {Record<string, string | string[]>}
 */
function upstreamRequestHeaders(req, target, addKey = true) {
  const namedByConnection = connectionTokens(req.headers);
  /** @type {Record<string, string | string[]>} */
  const headers = {};
  for (const [rawName, value] of Object.entries(req.headers)) {
    const name = rawName.toLowerCase();
    if (value === undefined) continue;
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
  let actualPort = port;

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
    const token = bearerToken(req.headers.authorization);
    if (!browserPath && (token === null || token === '')) {
      req.resume();
      sendText(res, 401, 'Missing access key.');
      return;
    }

    let auth = null;
    if (!browserPath) {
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
    else if (url.decodedPath.startsWith('/api/')) destination = 'engine';
    else if (url.decodedPath.startsWith('/my-apps/')) destination = 'myApps';
    else {
      req.resume();
      sendText(res, 404, 'Not found.');
      return;
    }

    const phoneId = browserPath ? null : auth.phone.id;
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

    const headers = upstreamRequestHeaders(req, target, !browserPath);
    if (!browserPath && destination === 'myApps' && auth && auth.phone) {
      Object.assign(headers, buildForwardedProfileHeader(auth.phone));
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
    let clearUpstreamTimers = () => {};
    /** @type {any} */
    const entry = {
      phoneId,
      req,
      res,
      proxyReq,
      proxyRes: null,
      destroyed: false,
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
    clearUpstreamTimers = () => {
      if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      if (headersTimer) { clearTimeout(headersTimer); headersTimer = null; }
      if (uploadTimer) { clearTimeout(uploadTimer); uploadTimer = null; }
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
      if (!upstreamSocket.connecting) {
        if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
        return;
      }
      upstreamSocket.once('connect', () => {
        if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      });
      upstreamSocket.once('error', () => {
        if (connectTimer) { clearTimeout(connectTimer); connectTimer = null; }
      });
    });

    proxyReq.on('response', (proxyRes) => {
      clearUpstreamTimers();
      entry.proxyRes = proxyRes;
      if (entry.destroyed || res.destroyed) {
        proxyRes.destroy();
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
      if (entry.destroyed) return;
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

    req.on('aborted', () => {
      entry.destroy();
    });
    req.on('error', () => {
      entry.destroy();
    });
    req.on('data', () => {
      if (!req.complete && !entry.destroyed) armUploadTimer();
    });
    req.on('end', () => clearUploadTimer());
    req.on('close', () => clearUploadTimer());
    res.on('close', () => {
      active.delete(entry);
      clearUpstreamTimers();
      if (!res.writableEnded) entry.destroy();
    });

    safeLog(destination === 'engine' ? 'Phone request to My Agent.' : 'Phone request to My apps.');

    if (res.destroyed || req.destroyed) {
      entry.destroy();
      return;
    }
    armUploadTimer();
    req.pipe(proxyReq);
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
