// Pure logic for Connected Apps, custom MCP servers and discovery.
// No network calls here: every function is safe to test on its own.

import type {
  AppSetupStatus,
  AppSetupStatusApp,
  Connection,
  DiscoveryAnswer,
  DiscoveryPath,
} from '../api/types';
import { serverUrlFor } from './address.ts';
import { renameEngineText } from './engine-name.ts';
import { sha256Hex } from './sha256.ts';

export type McpAuthMethod = 'oauth' | 'bearer' | 'x-api-key';

export const MCP_AUTH_OPTIONS: ReadonlyArray<{
  value: McpAuthMethod;
  label: string;
  hint: string;
}> = [
  {
    value: 'oauth',
    label: 'Sign in through your browser',
    hint: 'My Agent opens the server sign-in page in your browser.',
  },
  {
    value: 'bearer',
    label: 'Access token',
    hint: 'Sent to the server as an Authorization: Bearer header.',
  },
  {
    value: 'x-api-key',
    label: 'API key',
    hint: 'Sent to the server in its API key header.',
  },
];

export const APPS_OLDER_SERVER_MESSAGE =
  "This PC's My Agent is older. Update My Agent on your PC to use this app feature.";
export const DISCOVERY_UNAVAILABLE_MESSAGE = 'This sign-in request is no longer available. Start again.';
export const APPS_FALLBACK_MESSAGE = 'Try again.';
export const SETUP_CANCELLED_MESSAGE = 'Setup cancelled. Nothing was connected.';
export const MCP_ACCESS_NOTE =
  'My Agent can only use the tools this server offers. It cannot read your other apps or files.';
export const MCP_SECRET_NOTE = 'The key goes to your PC only. This phone does not keep it.';
export const MCP_EDIT_NOTE =
  'The server address and sign-in stay as they are. To change them, add the server again.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MANUAL_MCP_SERVICE = /^mcp-[0-9a-f]{24}$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function isPrivateIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => part > 255)) return false;
  const [first, second] = parts as [number, number, number, number];
  return (
    first === 10 ||
    first === 127 ||
    (first === 192 && second === 168) ||
    (first === 172 && second >= 16 && second <= 31)
  );
}

/** True for loopback, private LAN addresses and single-label local names. */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (LOOPBACK.has(host)) return true;
  if (isPrivateIpv4(host)) return true;
  if (host.endsWith('.local')) return true;
  if (!host.includes('.') && /^[a-z0-9-]+$/.test(host)) return true;
  return false;
}

export function isMcpAuthMethod(value: unknown): value is McpAuthMethod {
  return value === 'oauth' || value === 'bearer' || value === 'x-api-key';
}

export interface McpServerDraft {
  name: string;
  endpoint: string;
  auth: McpAuthMethod;
  clientIdRequired?: true;
}

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

const NAME_ERROR = 'Enter a name of 1 to 80 characters.';
const URL_ERROR = 'Enter a valid server URL, such as https://example.com/mcp.';

/** Trims and checks a custom MCP server name. */
export function validateMcpName(value: unknown): Validation<string> {
  if (typeof value !== 'string') return { ok: false, error: NAME_ERROR };
  const name = value.replace(/\s+/g, ' ').trim();
  if (!name || name.length > 80 || /[\p{Cc}\p{Cf}]/u.test(name)) {
    return { ok: false, error: NAME_ERROR };
  }
  return { ok: true, value: name };
}

/**
 * Checks a custom MCP server before it is sent to the PC.
 * HTTPS is required for non-local hosts. Local addresses may use http.
 */
export function validateMcpServerInput(input: {
  name?: unknown;
  endpoint?: unknown;
  auth?: unknown;
  clientIdRequired?: unknown;
}): Validation<McpServerDraft> {
  const nameCheck = validateMcpName(input.name);
  if (!nameCheck.ok) return nameCheck;
  const name = nameCheck.value;

  if (typeof input.endpoint !== 'string') return { ok: false, error: URL_ERROR };
  const raw = input.endpoint.trim();
  if (!raw || raw.length > 2048 || /\s/.test(raw)) return { ok: false, error: URL_ERROR };
  if (/[?#]/.test(raw)) {
    return { ok: false, error: 'Enter the server URL without ? or #.' };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) && !/^https?:\/\//i.test(raw)) {
    return { ok: false, error: 'Use an https:// server address. Only local addresses can use http://.' };
  }
  const schemeless = !/^https?:\/\//i.test(raw);
  let candidate = raw;
  if (schemeless) {
    const hostPart = raw.startsWith('[')
      ? raw.slice(1, raw.indexOf(']'))
      : (raw.split(/[/:]/)[0] ?? '');
    candidate = `${isLocalHost(hostPart) ? 'http' : 'https'}://${raw}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: URL_ERROR };
  }
  if (!parsed.hostname) return { ok: false, error: URL_ERROR };
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Enter a server URL without a user name or password.' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'Enter the server URL without ? or #.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Use an https:// server address. Only local addresses can use http://.' };
  }
  if (parsed.protocol === 'http:' && !isLocalHost(parsed.hostname)) {
    return {
      ok: false,
      error: 'Use an https:// server address. Plain http is allowed only for local addresses.',
    };
  }
  if (!isMcpAuthMethod(input.auth)) {
    return { ok: false, error: 'Choose how to sign in to this server.' };
  }
  const auth = input.auth;
  if (input.clientIdRequired !== undefined && typeof input.clientIdRequired !== 'boolean') {
    return { ok: false, error: 'A client ID needs OAuth sign-in.' };
  }
  if (input.clientIdRequired === true && auth !== 'oauth') {
    return { ok: false, error: 'A client ID needs OAuth sign-in.' };
  }
  const path = parsed.pathname.replace(/\/+$/, '');
  return {
    ok: true,
    value: {
      name,
      endpoint: `${parsed.protocol}//${parsed.host}${path}`,
      auth,
      ...(input.clientIdRequired === true ? { clientIdRequired: true as const } : {}),
    },
  };
}

function statusOfError(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : null;
}

export function isOlderServerError(error: unknown): boolean {
  const status = statusOfError(error);
  return status === 404 || status === 405 || status === 501;
}

export function appsErrorMessage(error: unknown, fallback: string = APPS_FALLBACK_MESSAGE): string {
  if (isOlderServerError(error)) return APPS_OLDER_SERVER_MESSAGE;
  const message = error instanceof Error ? error.message.trim() : '';
  return message ? renameEngineText(message) : fallback;
}

export function discoveryErrorMessage(error: unknown, fallback: string = APPS_FALLBACK_MESSAGE): string {
  const status = statusOfError(error);
  if (status === 404 || status === 410) return DISCOVERY_UNAVAILABLE_MESSAGE;
  if (status === 405 || status === 501) return APPS_OLDER_SERVER_MESSAGE;
  const message = error instanceof Error ? error.message.trim() : '';
  return message ? renameEngineText(message) : fallback;
}

export function setupErrorMessage(error: unknown, fallback: string = APPS_FALLBACK_MESSAGE): string {
  if (isOlderServerError(error)) return APPS_OLDER_SERVER_MESSAGE;
  const message = error instanceof Error ? error.message.trim() : '';
  return message ? renameEngineText(message) : fallback;
}

function textOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>).flatMap(([key, item]) =>
    typeof item === 'string' && item.trim() ? [[key, item.trim()] as const] : [],
  );
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/** Reads a discovery answer safely, dropping unknown fields. */
export function parseDiscovery(raw: unknown): DiscoveryAnswer {
  const data =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const rawPaths = Array.isArray(data.paths) ? data.paths : [];
  const paths: DiscoveryPath[] = rawPaths.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const item = entry as Record<string, unknown>;
    const kind = textOf(item.kind);
    const auth = textOf(item.auth);
    if (!kind || !auth) return [];
    const path: DiscoveryPath = { kind, auth };
    const endpoint = textOf(item.endpoint);
    if (endpoint) path.endpoint = endpoint;
    const command = textOf(item.command);
    if (command) path.command = command;
    if (Array.isArray(item.env)) {
      const env = item.env.filter((value): value is string => typeof value === 'string');
      if (env.length) path.env = env;
    }
    const scope = textOf(item.scope);
    if (scope) path.scope = scope;
    if (item.clientIdRequired === true) path.clientIdRequired = true;
    return [path];
  });
  const rawStatus = data.oauthStatus;
  const oauthStatus: DiscoveryAnswer['oauthStatus'] =
    rawStatus === 'connected' || rawStatus === 'cancelled' || rawStatus === 'failed'
      ? rawStatus
      : rawStatus === 'pending' || rawStatus === 'completing'
        ? 'pending'
        : null;
  const answer: DiscoveryAnswer = {
    name: textOf(data.name) ?? 'App',
    catalogApp: data.catalogApp === true,
    oauthStatus,
    paths,
    needsAddress: data.needsAddress === true,
  };
  const service = textOf(data.service);
  if (service) answer.service = service;
  const oauthError = textOf(data.oauthError);
  if (oauthError) answer.oauthError = oauthError;
  const authorizationUrl = textOf(data.authorizationUrl);
  if (authorizationUrl) answer.authorizationUrl = authorizationUrl;
  const attempt = textOf(data.attempt);
  if (attempt) answer.attempt = attempt;
  const callbackUrl = textOf(data.callbackUrl);
  if (callbackUrl) answer.callbackUrl = callbackUrl;
  const setupUrl = textOf(data.setupUrl);
  if (setupUrl) answer.setupUrl = setupUrl;
  const setupText = textOf(data.setupText);
  if (setupText) answer.setupText = setupText;
  const localAddress = textOf(data.localAddress);
  if (localAddress) answer.localAddress = localAddress;
  const hints = stringRecord(data.hints);
  if (hints) answer.hints = hints;
  const credentialLabels = stringRecord(data.credentialLabels);
  if (credentialLabels) answer.credentialLabels = credentialLabels;
  return answer;
}

export type DiscoveryStep = 'address' | 'authorize' | 'complete' | 'connected' | 'failed' | 'cancelled';

/** The next action for a discovery answer. */
export function discoveryNextStep(discovery: DiscoveryAnswer): DiscoveryStep {
  if (discovery.oauthStatus === 'connected') return 'connected';
  if (discovery.oauthStatus === 'failed') return 'failed';
  if (discovery.oauthStatus === 'cancelled') return 'cancelled';
  const paths = discovery.paths ?? [];
  if (discovery.needsAddress && paths.length === 0) return 'address';
  const first = paths[0];
  if (!first) return discovery.needsAddress ? 'address' : 'complete';
  return first.auth === 'oauth' ? 'authorize' : 'complete';
}

/** Reads the discovery id from `/apps?connect=<id>` on the owner's server. */
export function discoveryIdFromUrl(value: unknown, baseUrl?: string | null): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  let parsed: URL;
  if (raw.startsWith('/')) {
    if (raw.startsWith('//')) return null;
    try {
      parsed = new URL(raw, 'https://owner.invalid');
    } catch {
      return null;
    }
  } else {
    if (!baseUrl) return null;
    let base: URL;
    try {
      base = new URL(baseUrl);
    } catch {
      return null;
    }
    try {
      parsed = new URL(raw);
    } catch {
      return null;
    }
    if (parsed.origin !== base.origin) return null;
  }
  if (parsed.pathname.replace(/\/+$/, '') !== '/apps') return null;
  const id = parsed.searchParams.get('connect');
  return id && UUID.test(id) ? id : null;
}

export function setupHashForUrl(url: string): string {
  return sha256Hex(url.trim());
}

/** Reads a setup status answer safely. */
export function parseSetupStatus(raw: unknown): AppSetupStatus {
  const data =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const completed = Array.isArray(data.completed)
    ? data.completed.filter((value): value is string => typeof value === 'string' && value.length > 0)
    : [];
  const apps: AppSetupStatusApp[] = Array.isArray(data.apps)
    ? data.apps.flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return [];
        const row = entry as Record<string, unknown>;
        if (typeof row.hash !== 'string' || typeof row.slug !== 'string' || typeof row.name !== 'string') {
          return [];
        }
        const app: AppSetupStatusApp = { hash: row.hash, slug: row.slug, name: row.name };
        if (typeof row.available === 'boolean') app.available = row.available;
        const error = textOf(row.error);
        if (error) app.error = renameEngineText(error);
        const logoUrl = textOf(row.logoUrl);
        if (logoUrl) app.logoUrl = logoUrl;
        if (row.pairingConfirmed === true) app.pairingConfirmed = true;
        return [app];
      })
    : [];
  return { completed, apps };
}

export function setupCompleted(status: AppSetupStatus, hash: string): boolean {
  return status.completed.includes(hash);
}

export function setupAppFor(status: AppSetupStatus, hash: string): AppSetupStatusApp | undefined {
  return status.apps.find((app) => app.hash === hash);
}

export function appIconPathForConnection(connectionId: string): string {
  return `/api/apps/${encodeURIComponent(connectionId)}/icon`;
}

export function appIconPathForCatalog(slug: string): string {
  return `/api/apps/catalog/${encodeURIComponent(slug)}/icon`;
}

/** Icon sources to try in order before falling back to the first letter. */
export function appIconCandidates(input: {
  slug?: string;
  logoUrl?: string;
  connectionId?: string;
}): string[] {
  const list: string[] = [];
  const add = (value?: string) => {
    const clean = value?.trim();
    if (clean && !list.includes(clean)) list.push(clean);
  };
  add(input.logoUrl);
  if (input.connectionId) add(appIconPathForConnection(input.connectionId));
  if (input.slug) add(appIconPathForCatalog(input.slug));
  return list;
}

/** True only when an icon address stays on the owner's server origin. */
export function isSameOriginIconUrl(baseUrl: string, rawUrl: string): boolean {
  return serverUrlFor(baseUrl, rawUrl) !== null;
}

/**
 * The address that may be opened for OAuth or browser sign-in:
 * only https addresses or the owner's server origin, never with a user name.
 */
export function allowedAuthUrl(baseUrl: string | null | undefined, rawUrl: string): string | null {
  if (!rawUrl) return null;
  const value = rawUrl.trim();
  if (!value || value.startsWith('//') || /[\u0000-\u001f]/.test(value)) return null;
  let target: URL;
  if (!baseUrl) {
    try {
      target = new URL(value);
    } catch {
      return null;
    }
    if (target.protocol !== 'https:' || target.username || target.password) return null;
    return target.href;
  }
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return null;
  }
  try {
    target = new URL(value, base.href.endsWith('/') ? base.href : `${base.href}/`);
  } catch {
    return null;
  }
  if (target.username || target.password) return null;
  if (target.protocol === 'https:') return target.href;
  if (target.protocol === 'http:' && target.origin === base.origin) return target.href;
  return null;
}

/** The host of an MCP server address, used as a calm account label. */
export function hostFromEndpoint(endpoint: string): string {
  try {
    return new URL(endpoint).host || endpoint;
  } catch {
    return endpoint;
  }
}

export function isCustomMcpSlug(slug: string): boolean {
  return MANUAL_MCP_SERVICE.test(slug);
}

export function isCustomMcpConnection(connection: Pick<Connection, 'slug'>): boolean {
  return isCustomMcpSlug(connection.slug);
}
