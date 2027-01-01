// Connection code text (the format the phone app reads) and its SVG picture,
// made on this PC with the copied QR maker and its MIT licence.
import qrcode from './qr/qrcode.mjs';

// The phone sends UTF-8; the copied maker's default Byte mode keeps only the
// low byte of each character. Use real UTF-8 bytes for the QR data.
qrcode.stringToBytes = (text) => Array.from(Buffer.from(text, 'utf8'));

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * True only for a valid RFC1918 IPv4 address: 10.0.0.0/8, 172.16.0.0/12,
 * 192.168.0.0/16. Every part must be 0..255 digits only.
 * @param {unknown} hostname
 * @returns {boolean}
 */
export function isPrivateLanHost(hostname) {
  if (typeof hostname !== 'string') return false;
  const parts = hostname.split('.');
  if (parts.length !== 4) return false;
  const numbers = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return false;
    if (part.length > 1 && part.startsWith('0')) return false;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return false;
    numbers.push(value);
  }
  const [first, second] = numbers;
  if (first === 10) return true;
  if (first === 172 && second >= 16 && second <= 31) return true;
  if (first === 192 && second === 168) return true;
  return false;
}

/**
 * True when plain http is allowed for this host: loopback or a home Wi-Fi address.
 * @param {string} hostname
 */
function allowsPlainHttp(hostname) {
  const host = hostname.toLowerCase();
  return LOCAL_HOSTS.has(host) || isPrivateLanHost(host);
}

/**
 * Same address rules as the phone app (../mobile/src/lib/address.ts).
 * @param {unknown} input
 * @returns {{ ok: true, url: string } | { ok: false, error: string }}
 */
export function normalizeConnectAddress(input) {
  if (typeof input !== 'string') return { ok: false, error: 'Enter the server address.' };
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, error: 'Enter the server address.' };
  if (/\s/.test(trimmed)) return { ok: false, error: 'The server address cannot contain spaces.' };
  if (trimmed.includes('@')) return { ok: false, error: 'Remove the user name and password from the address.' };
  let candidate = trimmed;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    const beforePath = candidate.split(/[/?#]/)[0] ?? '';
    const hostPart = beforePath.startsWith('[')
      ? beforePath.slice(0, beforePath.indexOf(']') >= 0 ? beforePath.indexOf(']') + 1 : 0)
      : beforePath.split(':')[0] ?? '';
    candidate = `${allowsPlainHttp(hostPart) ? 'http' : 'https'}://${candidate}`;
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: 'Enter a valid server address, for example https://my-pc.example.com.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'Use an https address. Only localhost, 127.0.0.1 and home Wi-Fi addresses can use http.',
    };
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'Enter a valid server address, for example https://my-pc.example.com.' };
  }
  if (parsed.protocol === 'http:' && !allowsPlainHttp(parsed.hostname)) {
    return {
      ok: false,
      error:
        'Use https for this address. Plain http is allowed only for localhost, 127.0.0.1 and home Wi-Fi addresses.',
    };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'Remove the query or fragment from the server address.' };
  }
  const path = parsed.pathname.replace(/\/+$/, '');
  return { ok: true, url: `${parsed.protocol}//${parsed.host}${path}` };
}

const VIRTUAL_ADAPTER_PATTERN = /(?:virtual|vbox|vmware|vethernet|docker|wsl|tailscale|loopback)/i;

/**
 * Pick the best active home LAN IPv4 address from os.networkInterfaces() shape.
 * Prefers 192.168.*, then 10.*, then 172.16-31.*. Virtual and tunnel adapters
 * are skipped when a real Wi-Fi or Ethernet adapter has a private address.
 * @param {unknown} interfaces
 * @returns {string | null}
 */
export function pickHomeWifiAddress(interfaces) {
  if (!interfaces || typeof interfaces !== 'object') return null;
  const real = [];
  const virtual = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!Array.isArray(entries)) continue;
    const isVirtual = VIRTUAL_ADAPTER_PATTERN.test(name);
    for (const entry of entries) {
      if (!entry || typeof entry !== 'object') continue;
      if (entry.internal === true) continue;
      if (entry.family !== 'IPv4' && entry.family !== 4) continue;
      const address = typeof entry.address === 'string' ? entry.address : '';
      if (!isPrivateLanHost(address)) continue;
      (isVirtual ? virtual : real).push(address);
    }
  }
  const pool = real.length > 0 ? real : virtual;
  if (pool.length === 0) return null;
  const rank = (address) => {
    const first = Number(address.split('.')[0]);
    if (first === 192) return 0;
    if (first === 10) return 1;
    return 2;
  };
  let best = pool[0];
  let bestRank = rank(best);
  for (const address of pool.slice(1)) {
    const nextRank = rank(address);
    if (nextRank < bestRank) {
      best = address;
      bestRank = nextRank;
    }
  }
  return best;
}

/**
 * The text of the QR code: {"app":"my-agent","v":1,"address":"...","token":"..."}
 * @param {{ address: string, token: string }} input
 * @returns {string}
 */
export function buildConnectText({ address, token }) {
  const normalized = normalizeConnectAddress(address);
  if (!normalized.ok) throw new Error(normalized.error);
  if (typeof token !== 'string' || token.trim() === '') throw new Error('The connection key is missing.');
  const cleanToken = token.trim();
  if (/[\u0000-\u001f\u007f]/.test(cleanToken)) throw new Error('The connection key has a character that cannot be used.');
  return JSON.stringify({ app: 'my-agent', v: 1, address: normalized.url, token: cleanToken });
}

/**
 * SVG text of the QR picture.
 * @param {string} text
 * @param {{ cellSize?: number, margin?: number, title?: string, alt?: string }} [options]
 */
export function makeQrSvg(text, { cellSize = 8, margin = 4, title = 'My Agent connection code', alt = 'Connection code' } = {}) {
  if (typeof text !== 'string' || text.length === 0) throw new Error('There is no code to draw.');
  const code = qrcode(0, 'M');
  code.addData(text, 'Byte');
  code.make();
  return code.createSvgTag({
    cellSize,
    margin,
    scalable: false,
    title: title || null,
    alt: alt || null,
  });
}

/**
 * Both parts of the connection code, made on this PC.
 * @param {{ address: string, token: string, cellSize?: number, margin?: number, title?: string, alt?: string }} options
 */
export function makeConnectCode({ address, token, cellSize = 8, margin = 4, title = 'My Agent connection code', alt = 'Connection code' } = /** @type {any} */ ({})) {
  const text = buildConnectText({ address, token });
  const svg = makeQrSvg(text, { cellSize, margin, title, alt });
  return { text, svg };
}

export default makeConnectCode;
