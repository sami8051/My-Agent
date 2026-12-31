// Pictures: type checks, public address checks and the safe fetch for picture_add.

import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import { AppError } from './checks.mjs';

export const MAX_PICTURE_BYTES = 1536 * 1024;
export const PICTURE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const TOO_SLOW = 'The picture took too long to load. Use a smaller picture or a faster link.';
const NOT_PUBLIC = 'The picture address must be a public internet address. Use a link to a public picture.';
const NOT_LOADED = 'The picture could not be loaded. Check the link and try again.';

/**
 * @param {Uint8Array} bytes
 * @returns {string | null}
 */
export function detectPictureType(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  return null;
}

/**
 * Check the content type header and the first bytes of an uploaded picture.
 * @param {string} contentType
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function checkPictureForUpload(contentType, bytes) {
  const type = String(contentType).split(';')[0].trim().toLowerCase();
  if (!PICTURE_TYPES.includes(type)) {
    throw new AppError(400, 'The picture must be a JPEG, PNG or WebP image.');
  }
  const detected = detectPictureType(bytes);
  if (detected === null || detected !== type) {
    throw new AppError(400, 'The picture content must be a JPEG, PNG or WebP image that matches its type.');
  }
  return type;
}

/**
 * @param {string} address
 */
function parseIPv4(address) {
  if (!net.isIPv4(address)) return null;
  const parts = address.split('.').map(Number);
  if (parts.length !== 4) return null;
  for (const part of parts) {
    if (!Number.isInteger(part) || part < 0 || part > 255) return null;
  }
  return parts;
}

/**
 * @param {number[]} parts
 */
function ipv4Public(parts) {
  const [a, b, c] = parts;
  if (a === 0) return false;
  if (a === 10) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 192 && b === 0 && c === 2) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a >= 224) return false;
  return true;
}

/**
 * @param {string} address
 * @returns {number[] | null}
 */
function parseIPv6(address) {
  if (!net.isIPv6(address)) return null;
  let text = address.toLowerCase();
  const zone = text.indexOf('%');
  if (zone !== -1) text = text.slice(0, zone);
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    const parts = parseIPv4(v4[1]);
    if (!parts) return null;
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    text = `${text.slice(0, v4.index)}${hi}:${lo}`;
  }
  const double = text.split('::');
  if (double.length > 2) return null;
  let groups;
  if (double.length === 2) {
    const left = double[0] === '' ? [] : double[0].split(':');
    const right = double[1] === '' ? [] : double[1].split(':');
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...Array(missing).fill('0'), ...right];
  } else {
    groups = text.split(':');
    if (groups.length !== 8) return null;
  }
  const bytes = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    const value = parseInt(group, 16);
    bytes.push(value >> 8, value & 0xff);
  }
  return bytes;
}

/**
 * @param {number[]} b
 */
function ipv6Public(b) {
  if (b.every((x) => x === 0)) return false;
  if (b.slice(0, 15).every((x) => x === 0) && b[15] === 1) return false;
  if (b[0] === 0xff) return false;
  if ((b[0] & 0xfe) === 0xfc) return false;
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return false;
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return false;
  if (b.slice(0, 10).every((x) => x === 0) && b[10] === 0xff && b[11] === 0xff) return false;
  if (b.slice(0, 12).every((x) => x === 0)) return false;
  if (b[0] === 0x01 && b[1] === 0x00 && b.slice(2, 8).every((x) => x === 0)) return false;
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b.slice(4, 12).every((x) => x === 0)) return false;
  if ((b[0] & 0xe0) !== 0x20) return false;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false;
  if (b[0] === 0x20 && b[1] === 0x02) return false;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00) return false;
  return true;
}

/**
 * True only for a public IPv4 or IPv6 address.
 * @param {string} address
 * @returns {boolean}
 */
export function isPublicAddress(address) {
  if (typeof address !== 'string') return false;
  if (net.isIPv4(address)) {
    const parts = parseIPv4(address);
    return parts !== null && ipv4Public(parts);
  }
  if (net.isIPv6(address)) {
    const bytes = parseIPv6(address);
    return bytes !== null && ipv6Public(bytes);
  }
  return false;
}

/**
 * @param {string} text
 */
function parsePictureUrl(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new AppError(400, 'The picture address must be a full https link.');
  }
  if (url.protocol !== 'https:') throw new AppError(400, 'The picture address must start with https://.');
  if (url.username !== '' || url.password !== '') {
    throw new AppError(400, 'The picture address must not have a user name or password.');
  }
  if (url.port !== '' && url.port !== '443') throw new AppError(400, 'The picture address must use port 443.');
  if (url.hostname === '') throw new AppError(400, 'The picture address must be a full https link.');
  return url;
}

/**
 * Look up a name once and require every address to be public.
 * @param {string} hostname
 * @param {(host: string, options: { all: boolean, verbatim: boolean }) => Promise<{ address: string, family?: number }[] | { address: string, family?: number }>} lookup
 */
export async function resolvePublic(hostname, lookup) {
  const host = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) throw new AppError(400, NOT_PUBLIC);
    return { address: host, family: net.isIPv6(host) ? 6 : 4, host };
  }
  let found;
  try {
    found = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new AppError(400, 'The picture address name could not be found. Check the link.');
  }
  const list = Array.isArray(found) ? found : [found];
  if (list.length === 0) throw new AppError(400, 'The picture address name could not be found. Check the link.');
  for (const entry of list) {
    const address = typeof entry === 'string' ? entry : (entry && entry.address);
    if (typeof address !== 'string' || !isPublicAddress(address)) {
      throw new AppError(400, NOT_PUBLIC);
    }
  }
  const first = typeof list[0] === 'string' ? { address: list[0] } : list[0];
  return {
    address: first.address,
    family: first.family ?? (net.isIPv6(first.address) ? 6 : 4),
    host,
  };
}

/**
 * Connect to the checked address with the right TLS name. No cookies or keys are sent.
 * @param {{ address: string, hostname: string, path: string, url: URL, signal: AbortSignal }} target
 */
function openHttps({ address, hostname, path, url, signal }) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      host: address,
      port: 443,
      path,
      method: 'GET',
      servername: hostname,
      agent: false,
      rejectUnauthorized: true,
      headers: {
        Host: url.host,
        Accept: 'image/jpeg, image/png, image/webp',
        'User-Agent': 'my-apps',
        Connection: 'close',
      },
    }, (res) => {
      resolve({ statusCode: res.statusCode ?? 502, headers: res.headers, body: res });
    });
    const onAbort = () => req.destroy();
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    req.on('error', (err) => {
      cleanup();
      reject(err);
    });
    req.on('close', cleanup);
    if (signal) {
      if (signal.aborted) req.destroy();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    req.end();
  });
}

/**
 * Close a response body on every way out.
 * @param {{ destroy?: Function, cancel?: Function } | null | undefined} body
 */
function closeBody(body) {
  if (!body) return;
  if (typeof body.destroy === 'function') {
    try {
      body.destroy();
    } catch {
      // The body is already gone.
    }
  } else if (typeof body.cancel === 'function') {
    Promise.resolve(body.cancel()).catch(() => {});
  }
}

/**
 * Fetch a public https picture with limits against misuse.
 * One deadline and one abort promise cover the whole fetch: name lookup, connection, redirects and body.
 * @param {string} urlText
 * @param {{ lookup?: Function, open?: Function, timeoutMs?: number, maxRedirects?: number, signal?: AbortSignal }} [deps]
 * @returns {Promise<{ bytes: Buffer, type: string }>}
 */
export async function fetchPublicPicture(urlText, deps = {}) {
  const lookup = deps.lookup ?? dns.lookup;
  const open = deps.open ?? openHttps;
  const timeoutMs = deps.timeoutMs ?? 10000;
  const maxRedirects = deps.maxRedirects ?? 3;
  const stopSignal = deps.signal;
  const deadline = Date.now() + timeoutMs;
  const remaining = () => deadline - Date.now();
  const controller = new AbortController();
  let rejectAborted = null;
  let abortedDone = false;
  const aborted = new Promise((_, reject) => { rejectAborted = reject; });
  aborted.catch(() => {});
  const onControllerAbort = () => {
    if (abortedDone) return;
    abortedDone = true;
    if (rejectAborted) rejectAborted(new AppError(400, TOO_SLOW));
  };
  controller.signal.addEventListener('abort', onControllerAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), Math.max(1, remaining()));
  const onStop = () => controller.abort();
  if (stopSignal) {
    if (stopSignal.aborted) controller.abort();
    else stopSignal.addEventListener('abort', onStop, { once: true });
  }
  let current = String(urlText);
  let redirects = 0;
  let totalBytes = 0;

  try {
    while (true) {
      const url = parsePictureUrl(current);
      const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
      if (remaining() <= 0 || controller.signal.aborted) throw new AppError(400, TOO_SLOW);
      const target = await Promise.race([resolvePublic(host, lookup), aborted]);
      if (remaining() <= 0 || controller.signal.aborted) throw new AppError(400, TOO_SLOW);

      let res;
      try {
        res = await Promise.race([
          open({ address: target.address, hostname: target.host, path: url.pathname + url.search, url, signal: controller.signal }),
          aborted,
        ]);
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (controller.signal.aborted) throw new AppError(400, TOO_SLOW);
        throw new AppError(400, NOT_LOADED);
      }
      try {
        const status = Number(res && res.statusCode);
        if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
          redirects += 1;
          if (redirects > maxRedirects) {
            throw new AppError(400, 'The picture link redirects too many times. Use the final link.');
          }
          const location = res.headers && res.headers.location;
          if (typeof location !== 'string' || location === '') {
            throw new AppError(400, 'The picture link is not complete. Use the final link.');
          }
          let next;
          try {
            next = new URL(location, url);
          } catch {
            throw new AppError(400, 'The picture link is not complete. Use the final link.');
          }
          if (next.protocol !== 'https:') throw new AppError(400, 'The picture address must start with https://.');
          current = next.href;
          continue;
        }
        if (status !== 200) {
          throw new AppError(400, `The picture link answered ${status}. Use a link that opens the picture directly.`);
        }
        const headerType = String((res.headers && res.headers['content-type']) ?? '').split(';')[0].trim().toLowerCase();
        if (!PICTURE_TYPES.includes(headerType)) {
          throw new AppError(400, 'The link must be a picture: image/jpeg, image/png or image/webp.');
        }
        const chunks = [];
        let length = 0;
        let iterator = null;
        try {
          if (!res.body || typeof res.body[Symbol.asyncIterator] !== 'function') throw new Error('no body');
          iterator = res.body[Symbol.asyncIterator]();
          while (true) {
            const step = await Promise.race([iterator.next(), aborted]);
            if (step.done) break;
            if (controller.signal.aborted || remaining() <= 0) throw new AppError(400, TOO_SLOW);
            const buf = Buffer.isBuffer(step.value) ? step.value : Buffer.from(step.value);
            length += buf.length;
            totalBytes += buf.length;
            if (length > MAX_PICTURE_BYTES || totalBytes > MAX_PICTURE_BYTES) {
              throw new AppError(400, 'The picture must be at most 1.5 MB.');
            }
            chunks.push(buf);
          }
        } catch (err) {
          if (err instanceof AppError) throw err;
          if (controller.signal.aborted || remaining() <= 0) throw new AppError(400, TOO_SLOW);
          throw new AppError(400, NOT_LOADED);
        } finally {
          if (iterator && typeof iterator.return === 'function') {
            Promise.resolve().then(() => iterator.return()).catch(() => {});
          }
        }
        if (controller.signal.aborted || remaining() <= 0) throw new AppError(400, TOO_SLOW);
        const bytes = Buffer.concat(chunks);
        const detected = detectPictureType(bytes);
        if (detected === null) throw new AppError(400, 'The link must be a JPEG, PNG or WebP picture.');
        if (detected !== headerType) {
          throw new AppError(400, 'The picture type does not match its content. Use a JPEG, PNG or WebP picture.');
        }
        return { bytes, type: detected };
      } finally {
        closeBody(res && res.body);
      }
    }
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener('abort', onControllerAbort);
    if (stopSignal) stopSignal.removeEventListener('abort', onStop);
  }
}
