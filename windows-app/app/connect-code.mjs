// Connection code text (the format the phone app reads) and its SVG picture,
// made on this PC with the copied QR maker and its MIT licence.
import qrcode from './qr/qrcode.mjs';

// The phone sends UTF-8; the copied maker's default Byte mode keeps only the
// low byte of each character. Use real UTF-8 bytes for the QR data.
qrcode.stringToBytes = (text) => Array.from(Buffer.from(text, 'utf8'));

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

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
    const hostPart = candidate.split(/[/:?#]/)[0] ?? '';
    candidate = `${LOCAL_HOSTS.has(hostPart.toLowerCase()) ? 'http' : 'https'}://${candidate}`;
  }
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: 'Enter a valid server address, for example https://my-pc.example.com.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Use an https address. Only localhost and 127.0.0.1 can use http.' };
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'Enter a valid server address, for example https://my-pc.example.com.' };
  }
  if (parsed.protocol === 'http:' && !LOCAL_HOSTS.has(parsed.hostname.toLowerCase())) {
    return {
      ok: false,
      error: 'Use https for this address. Plain http is allowed only for localhost and 127.0.0.1.',
    };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'Remove the query or fragment from the server address.' };
  }
  const path = parsed.pathname.replace(/\/+$/, '');
  return { ok: true, url: `${parsed.protocol}//${parsed.host}${path}` };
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
