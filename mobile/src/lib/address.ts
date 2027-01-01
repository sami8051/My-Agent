// Server address rules from API.md:
// - Nod accepts only its configured public address.
// - Plain http is allowed only for localhost, loopback (USB or emulator through adb reverse)
//   and RFC1918 private home LAN addresses.
// - Anything else must be https.

export type AddressResult = { ok: true; url: string } | { ok: false; error: string };

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function isLocalHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname.toLowerCase());
}

/** True only for valid RFC1918 private IPv4 addresses (10/8, 172.16/12, 192.168/16). */
export function isPrivateLanHost(hostname: string): boolean {
  const host = hostname || '';
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const parts = match.slice(1);
  if (parts.some((part) => part.length > 1 && part.startsWith('0'))) return false;
  const nums = parts.map(Number);
  if (nums.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const a = nums[0] as number;
  const b = nums[1] as number;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function allowsHttpHost(hostname: string): boolean {
  return isLocalHost(hostname) || isPrivateLanHost(hostname);
}

export function normalizeServerAddress(input: string): AddressResult {
  const trimmed = input.trim();
  if (!trimmed) return { ok: false, error: 'Enter the server address.' };
  if (/\s/.test(trimmed)) return { ok: false, error: 'The server address cannot contain spaces.' };
  if (trimmed.includes('@')) {
    return { ok: false, error: 'Remove the user name and password from the address.' };
  }

  let candidate = trimmed;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    // No scheme typed: localhost and home network addresses use http, everything else uses https.
    const beforePath = candidate.split(/[/?#]/)[0] ?? '';
    const hostPart = beforePath.startsWith('[')
      ? beforePath.slice(0, beforePath.indexOf(']') >= 0 ? beforePath.indexOf(']') + 1 : 0)
      : beforePath.split(':')[0] ?? '';
    candidate = `${allowsHttpHost(hostPart) ? 'http' : 'https'}://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: 'Enter a valid server address, for example https://my-pc.example.com.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: 'Use an https address. Only localhost and your home Wi-Fi network can use http.',
    };
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'Enter a valid server address, for example https://my-pc.example.com.' };
  }
  if (parsed.protocol === 'http:' && !allowsHttpHost(parsed.hostname)) {
    return {
      ok: false,
      error: 'Use https for this address. Only localhost and your home Wi-Fi network can use http.',
    };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'Remove the query or fragment from the server address.' };
  }

  const path = parsed.pathname.replace(/\/+$/, '');
  const url = `${parsed.protocol}//${parsed.host}${path}`;
  return { ok: true, url };
}

/** Turns a server path or absolute URL into a full URL on the server. */
export function resolveServerUrl(baseUrl: string, pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  if (pathOrUrl.startsWith('/')) return `${baseUrl.replace(/\/+$/, '')}${pathOrUrl}`;
  return `${baseUrl.replace(/\/+$/, '')}/${pathOrUrl}`;
}

/**
 * Full URL for a path or URL only when it stays on the server's exact origin.
 * Returns null for protocol-relative references and for any other host.
 * Use this before attaching the bearer token to any request.
 */
export function serverUrlFor(baseUrl: string, pathOrUrl: string): string | null {
  if (!pathOrUrl) return null;
  if (pathOrUrl.startsWith('//')) return null;
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return null;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(pathOrUrl)) {
    let target: URL;
    try {
      target = new URL(pathOrUrl);
    } catch {
      return null;
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return null;
    if (target.origin !== base.origin) return null;
    return target.toString();
  }
  if (pathOrUrl.includes('\\')) return null;
  return resolveServerUrl(baseUrl, pathOrUrl);
}

/**
 * Resolves a link that the owner may open. Only https links, the server's own
 * origin, and localhost/127.0.0.1 with the server's port are allowed. Loopback
 * links are opened on the address the owner entered. Returns null when blocked.
 */
export function resolveAllowedLink(baseUrl: string, link: string): string | null {
  let base: URL;
  let target: URL;
  try {
    base = new URL(baseUrl);
    target = new URL(link, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  } catch {
    return null;
  }
  if (target.protocol === 'https:') {
    if (isLocalHost(target.hostname) && target.port === base.port) return `${base.origin}${target.pathname}${target.search}${target.hash}`;
    return target.toString();
  }
  if (target.protocol !== 'http:') return null;
  if (target.origin === base.origin) return target.toString();
  if (isLocalHost(target.hostname) && target.port === base.port) {
    return `${base.origin}${target.pathname}${target.search}${target.hash}`;
  }
  return null;
}

/**
 * Resolves a download redirect. The bearer token is sent only when the next
 * URL stays on the server's exact origin; other allowed https hosts are
 * followed without the token. Returns null when the redirect is blocked.
 */
export function resolveDownloadRedirect(
  baseUrl: string,
  currentUrl: string,
  location: string,
): { url: string; sendToken: boolean } | null {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return null;
  }
  let target: string;
  try {
    target = new URL(location, currentUrl).toString();
  } catch {
    return null;
  }
  const allowed = resolveAllowedLink(baseUrl, target);
  if (!allowed) return null;
  let allowedOrigin: string;
  try {
    allowedOrigin = new URL(allowed).origin;
  } catch {
    return null;
  }
  return { url: allowed, sendToken: allowedOrigin === base.origin };
}

/**
 * Sign-in links and action links are accepted only when they use https
 * or point at the server's own origin.
 */
export function isAllowedServerLink(baseUrl: string, link: string): boolean {
  return resolveAllowedLink(baseUrl, link) !== null;
}

/** True when the host is a loopback host that works through adb reverse. */
export function isLoopbackAddress(baseUrl: string): boolean {
  try {
    return isLocalHost(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}
