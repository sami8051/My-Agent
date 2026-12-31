// Pure helpers for TASK-18-PC (This PC): Computer use, Your Chrome and PC
// files. Parsers accept partial or older server answers and never throw.
// Rules mirror the engine (../nod/src/server/computer-use.ts,
// chrome-browser.ts, local-files.ts, ../nod/src/shared/public-address.ts).

import type {
  ChromeActiveTab,
  ChromeBrowserState,
  ChromeConnectAnswer,
  ComputerPermission,
  ComputerUsePermissions,
  ComputerUseState,
  LocalFilesKeepOut,
} from '../api/types';
import { OLDER_SERVER_MESSAGE } from './older-server.ts';

export const PC_OLDER_SERVER_MESSAGE = OLDER_SERVER_MESSAGE;
export const HOST_LIMIT = 100;

type Rec = Record<string, unknown>;

function asRecord(raw: unknown): Rec | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Rec) : null;
}

function asString(raw: unknown): string {
  return typeof raw === 'string' ? raw : '';
}

function asNullableString(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() ? raw : null;
}

function asBool(raw: unknown): boolean {
  return raw === true;
}

function asStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0);
}

function asPermission(raw: unknown): ComputerPermission {
  return raw === 'granted' || raw === 'denied' || raw === 'not_required' || raw === 'unknown'
    ? raw
    : 'unknown';
}

/** Reads GET/PATCH/POST /api/computer-use and DELETE /api/computer-use/keep-out. */
export function parseComputerUse(raw: unknown): ComputerUseState {
  const record = asRecord(raw);
  const permissions = asRecord(record?.permissions);
  const parsedPermissions: ComputerUsePermissions = {
    accessibility: asPermission(permissions?.accessibility),
    screen: asPermission(permissions?.screen),
    ready: asBool(permissions?.ready),
    sandboxed: asBool(permissions?.sandboxed),
  };
  if (!record) {
    return {
      available: false,
      platform: '',
      enabled: false,
      keptOut: [],
      permissions: parsedPermissions,
    };
  }
  return {
    available: asBool(record.available),
    platform: asString(record.platform),
    enabled: asBool(record.enabled),
    keptOut: asStringList(record.keptOut),
    permissions: parsedPermissions,
  };
}

function parseActiveTab(raw: unknown): ChromeActiveTab | null {
  const record = asRecord(raw);
  if (!record || typeof record.tabId !== 'number' || typeof record.url !== 'string' || !record.url) {
    return null;
  }
  return {
    tabId: record.tabId,
    url: record.url,
    host: asString(record.host),
    title: asString(record.title),
  };
}

/** Reads GET/PATCH /api/chrome-browser, connect/disconnect/stop and allow-host. */
export function parseChromeBrowser(raw: unknown): ChromeBrowserState {
  const record = asRecord(raw);
  if (!record) {
    return {
      available: false,
      enabled: false,
      allowAllSites: false,
      chromeInstalled: false,
      nativeHostRegistered: false,
      connected: false,
      extensionVersion: null,
      profileName: null,
      activeTab: null,
      bridgeError: null,
      extensionError: null,
      allowedHosts: [],
      onceHosts: [],
    };
  }
  return {
    available: asBool(record.available),
    enabled: asBool(record.enabled),
    allowAllSites: asBool(record.allowAllSites),
    chromeInstalled: asBool(record.chromeInstalled),
    nativeHostRegistered: asBool(record.nativeHostRegistered),
    connected: asBool(record.connected),
    extensionVersion: asNullableString(record.extensionVersion),
    profileName: asNullableString(record.profileName),
    activeTab: parseActiveTab(record.activeTab),
    bridgeError: asNullableString(record.bridgeError),
    extensionError: asNullableString(record.extensionError),
    allowedHosts: asStringList(record.allowedHosts),
    onceHosts: asStringList(record.onceHosts),
  };
}

/** Reads POST /api/chrome-browser/connect: the status plus whether Chrome was opened. */
export function parseChromeConnectAnswer(raw: unknown): ChromeConnectAnswer {
  const record = asRecord(raw);
  return {
    ...parseChromeBrowser(raw),
    opened: asBool(record?.opened),
  };
}

/** Reads GET/DELETE /api/local-files/keep-out. */
export function parseLocalFilesKeepOut(raw: unknown): LocalFilesKeepOut {
  const record = asRecord(raw);
  if (!record) return { available: false, paths: [] };
  return {
    available: asBool(record.available),
    paths: asStringList(record.paths),
  };
}

// --- Allowed Chrome site: normalization and checks ---------------------------

export type HostCheck = { ok: true; host: string } | { ok: false; error: string };

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan'];

/** Same public IPv4 ranges as the engine (../nod/src/shared/public-address.ts). */
export function isPublicIpv4(address: string): boolean {
  const octets = address.split('.').map(Number);
  if (
    octets.length !== 4 ||
    octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return false;
  }
  const a = octets[0] ?? 0;
  const b = octets[1] ?? 0;
  const c = octets[2] ?? 0;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && ((b === 0 && (c === 0 || c === 2)) || b === 168 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

function isPublicIpv6(hostname: string): boolean {
  const cleaned = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(cleaned);
  if (mappedHex) {
    const [high, low] = [parseInt(mappedHex[1] ?? '0', 16), parseInt(mappedHex[2] ?? '0', 16)];
    return isPublicIpv4([high >> 8, high & 255, low >> 8, low & 255].join('.'));
  }
  if (cleaned.startsWith('::ffff:')) {
    const mapped = cleaned.slice('::ffff:'.length);
    return mapped.includes('.') ? isPublicIpv4(mapped) : false;
  }
  const nat64 = /^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(cleaned);
  if (nat64) {
    const [high, low] = [parseInt(nat64[1] ?? '0', 16), parseInt(nat64[2] ?? '0', 16)];
    return isPublicIpv4([high >> 8, high & 255, low >> 8, low & 255].join('.'));
  }
  return (
    /^[23][0-9a-f]{3}:/.test(cleaned) &&
    !/^2002:/.test(cleaned) &&
    !/^2001:(?::|0:|db8:|2:|10:|20:)/.test(cleaned) &&
    !/^3fff:[0-9a-f]{0,3}:/.test(cleaned)
  );
}

/**
 * Turns typed text into the lowercase public host the engine stores.
 * Rejects schemes, paths, spaces, credentials, local names, and private IPs
 * with a plain-English error.
 */
export function normalizeAllowedHost(raw: string): HostCheck {
  const input = (raw ?? '').trim();
  if (!input) return { ok: false, error: 'Type the website address, such as vercel.com.' };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input) || /^(javascript|data|file|mailto|about|view-source):/i.test(input)) {
    return { ok: false, error: 'Type only the website address, such as vercel.com.' };
  }
  if (/\s/.test(input)) return { ok: false, error: 'A website address cannot have spaces.' };
  if (/[/?#@\\]/.test(input)) {
    return { ok: false, error: 'Type only the website address, with no path or sign-in.' };
  }
  if (input.length > 255) return { ok: false, error: 'That website address is too long.' };

  let host = input.toLowerCase();
  if (host.startsWith('[')) {
    host = host.replace(/\]:\d+$/, ']');
  } else {
    const colon = host.indexOf(':');
    if (colon >= 0) {
      const port = host.slice(colon + 1);
      if (!/^\d+$/.test(port)) return { ok: false, error: 'Enter a valid website address, such as vercel.com.' };
      host = host.slice(0, colon);
    }
  }
  host = host.replace(/\.$/, '');
  if (!host) return { ok: false, error: 'Enter a valid website address, such as vercel.com.' };
  if (host === 'localhost' || BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return { ok: false, error: 'Local and private network addresses are not allowed.' };
  }
  if (/^\d+(?:\.\d+){3}$/.test(host)) {
    if (!isPublicIpv4(host)) {
      return { ok: false, error: 'Private or loopback IP addresses are not allowed.' };
    }
    return { ok: true, host };
  }
  if (host.includes(':')) {
    if (!isPublicIpv6(host)) {
      return { ok: false, error: 'Private or loopback IPv6 addresses are not allowed.' };
    }
    return { ok: true, host };
  }
  if (!host.includes('.')) {
    return { ok: false, error: 'Type a full public website address, such as vercel.com.' };
  }
  if (
    !/^[a-z0-9.-]+$/.test(host) ||
    host.startsWith('-') ||
    host.includes('..') ||
    host.split('.').some((label) => !label || label.length > 63 || label.startsWith('-') || label.endsWith('-'))
  ) {
    return { ok: false, error: 'Enter a valid website address, such as vercel.com.' };
  }
  return { ok: true, host };
}

// --- Older server fallback (404/405) ----------------------------------------

export function isOlderServerStatus(status: number | null | undefined): boolean {
  return status === 404 || status === 405;
}

export function isOlderServerError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' && isOlderServerStatus(status);
}

/** Message for a failed call: the older-server notice on 404/405, else the error text. */
export function pcErrorMessage(error: unknown, fallback: string): string {
  if (isOlderServerError(error)) return PC_OLDER_SERVER_MESSAGE;
  if (error instanceof Error && error.message.trim()) return error.message;
  return fallback;
}

// --- Plain-English summaries ------------------------------------------------

export const COMPUTER_USE_EXPLANATION =
  'Computer use lets My Agent open apps on your PC when your request names them or needs them. It asks before a step that sends, saves over, deletes or buys anything. Browsers and code editors stay view-only. Known terminals, system settings, File Explorer and password managers are never used.';

export const COMPUTER_USE_UNAVAILABLE = 'Computer use works in My Agent on your PC.';

export const CHROME_EXPLANATION =
  'Your Chrome lets My Agent work on websites you are already signed into in Chrome on your PC. It opens tabs in its own tab group, never reads password fields, and asks before sending, submitting or changing anything.';

export const CHROME_UNAVAILABLE = 'Your Chrome works in My Agent on your PC.';

export const PC_FILES_EXPLANATION =
  'My Agent never opens or changes anything in these folders on your PC. Tell My Agent to add one; only you can remove it here.';

export function computerUseSummary(state: ComputerUseState): string {
  if (!state.available) return COMPUTER_USE_UNAVAILABLE;
  if (!state.enabled) return 'Computer use is off.';
  const waiting = pendingPermissions(state);
  if (waiting.length === 0) return 'Computer use is on and its permissions are allowed.';
  return `Computer use is on. Permission needed: ${waiting.map((which) => permissionLabel(which)).join(', ')}.`;
}

export function permissionLabel(which: 'accessibility' | 'screen'): string {
  return which === 'accessibility' ? 'Accessibility' : 'Screen Recording';
}

export function permissionText(which: 'accessibility' | 'screen'): string {
  return which === 'accessibility'
    ? 'Lets My Agent read app windows and press their controls.'
    : 'Lets My Agent take a picture of one app window when its controls aren’t enough.';
}

export function permissionStatusText(permission: ComputerPermission): string {
  if (permission === 'granted') return 'Allowed';
  if (permission === 'denied') return 'Not allowed';
  if (permission === 'not_required') return 'Not needed on this computer';
  return 'Not checked yet';
}

/**
 * Permissions the screen shows and can request, as on the PC: on macOS both
 * Accessibility and Screen Recording; on other computers Accessibility only.
 */
export function shownPermissions(state: ComputerUseState): Array<'accessibility' | 'screen'> {
  const mac = state.platform === 'darwin';
  return (['accessibility', 'screen'] as const).filter(
    (which) => state.permissions[which] !== 'not_required' && (mac || which === 'accessibility'),
  );
}

/** Shown permissions that are not allowed yet and can be asked for. */
export function pendingPermissions(state: ComputerUseState): Array<'accessibility' | 'screen'> {
  if (!state.available) return [];
  const mac = state.platform === 'darwin';
  return shownPermissions(state).filter((which) => state.permissions[which] !== 'granted' && (mac || which === 'accessibility'));
}

export function chromeConnectionSummary(state: ChromeBrowserState): string {
  if (!state.available) return CHROME_UNAVAILABLE;
  if (state.connected) {
    const profile = state.profileName || 'Chrome';
    return `Connected (${profile}${state.extensionVersion ? `, v${state.extensionVersion}` : ''})`;
  }
  if (state.bridgeError) return `Chrome bridge error: ${state.bridgeError}`;
  if (state.chromeInstalled) return 'Not connected';
  return 'Google Chrome not detected';
}

export function chromeConnectHint(state: ChromeBrowserState): string {
  if (state.connected) return 'My Agent on your PC pairs with the Chrome extension automatically.';
  return 'Add the My Agent extension to Chrome once; it then connects automatically. If you already added it and disconnected, select Connect, then open the extension in Chrome and select Reconnect.';
}

export const THIS_PC_SUBTITLE_DEFAULT =
  'Control Computer use, Chrome and kept-out folders on your PC';

/** Short line under the This PC row in Settings. */
export function thisPcSubtitle(
  computerUse: ComputerUseState | null,
  chrome: ChromeBrowserState | null,
): string {
  const parts: string[] = [];
  if (computerUse?.available) {
    parts.push(computerUse.enabled ? 'Computer use on' : 'Computer use off');
  }
  if (chrome?.available) {
    parts.push(chrome.connected ? 'Chrome connected' : chrome.enabled ? 'Chrome on' : 'Chrome off');
  }
  return parts.length > 0 ? parts.join(' · ') : THIS_PC_SUBTITLE_DEFAULT;
}
