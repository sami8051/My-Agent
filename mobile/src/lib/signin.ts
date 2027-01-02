// Recognises a message that only carries a sign-in link. The server writes
// these as Markdown links with an angle-bracket target:
//   [Sign in to Gmail](<http://localhost:4310/api/apps/connect/abc>)

export interface SignInLink {
  label: string;
  url: string;
}

const LINK_LINE = /^\[([^\]\n]+)\]\((?:<([^<>\n]+)>|([^()\s]+))\)$/;
const BARE_URL_LINE = /^(https?:\/\/\S+)$/i;

function parseLinkLine(line: string): SignInLink | null {
  const markdown = LINK_LINE.exec(line);
  if (markdown) {
    const label = (markdown[1] ?? '').trim();
    const url = (markdown[2] ?? markdown[3] ?? '').trim();
    if (!label || !url) return null;
    return { label, url };
  }
  const bare = BARE_URL_LINE.exec(line);
  if (bare) {
    const url = (bare[1] ?? '').trim();
    if (!safeHttpUrl(url)) return null;
    return { label: 'Sign in', url };
  }
  return null;
}

function safeHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Returns the sign-in link when the whole message is one link (with an optional
 * one-line label above it). Returns null for any other message.
 */
export function parseSignInLink(text: string): SignInLink | null {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0 || lines.length > 2) return null;
  const last = lines[lines.length - 1] ?? '';
  const parsed = parseLinkLine(last);
  if (!parsed || !safeHttpUrl(parsed.url)) return null;
  if (lines.length === 2) {
    const first = lines[0] ?? '';
    if (LINK_LINE.test(first) || BARE_URL_LINE.test(first)) return null;
    return { label: first, url: parsed.url };
  }
  return parsed;
}

/**
 * Rewrites a PC loopback sign-in link to the owner's connected PC gateway.
 *
 * The PC engine sends app connect links as http://127.0.0.1:<port>/api/apps/connect/...
 * or http://localhost:<port>/api/apps/callback.... The phone cannot open the PC's
 * loopback address, so the origin becomes the saved server address while the path,
 * query and hash stay the same. Every other link stays exactly as it was.
 */
export function resolveSignInLink(
  rawUrl: string,
  serverBaseUrl: string | null | undefined,
): string {
  const raw = (rawUrl ?? '').trim();
  if (!raw) return rawUrl;
  const base = typeof serverBaseUrl === 'string' ? serverBaseUrl.trim().replace(/\/+$/, '') : '';
  if (!base) return rawUrl;
  let baseUrl: URL;
  try {
    baseUrl = new URL(base);
  } catch {
    return rawUrl;
  }
  if (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') return rawUrl;

  let target: URL;
  try {
    // Accept a loopback address written without its http scheme.
    const candidate = /^(127\.0\.0\.1|localhost)(?::\d+)?(?:[/?#]|$)/i.test(raw) ? `http://${raw}` : raw;
    target = new URL(candidate);
  } catch {
    return rawUrl;
  }
  if (target.protocol !== 'http:') return rawUrl;
  const host = target.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost') return rawUrl;
  const isConnect = target.pathname.startsWith('/api/apps/connect/');
  const isCallback = target.pathname === '/api/apps/callback' || target.pathname.startsWith('/api/apps/callback/');
  if (!isConnect && !isCallback) return rawUrl;
  return `${base}${target.pathname}${target.search}${target.hash}`;
}
