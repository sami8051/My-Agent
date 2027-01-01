// Pure logic and the native bridge for the Always Active background service
// (Phone 1.8.9). The native service stores the connection in a private
// SharedPreferences file. Nothing here writes the token to a log or a URL.

export const DEFAULT_ALWAYS_ACTIVE = true;
export const ALWAYS_ACTIVE_STORAGE_KEY = 'myagent.alwaysActive.enabled';
export const ALWAYS_ACTIVE_DESCRIPTION =
  'Keeps a quiet connection to your PC so replies, approvals and reminders arrive right away, even when the app is closed or after a restart.';

export interface AlwaysActiveStatus {
  running: boolean;
  enabled: boolean;
  batteryUnrestricted: boolean;
  notificationsEnabled: boolean;
}

export type AlwaysActiveTone = 'ok' | 'attention' | 'off';

export interface AlwaysActiveView {
  tone: AlwaysActiveTone;
  headline: string;
  detail: string;
  needsBatteryAction: boolean;
  needsNotificationAction: boolean;
}

export function classifyAlwaysActiveStatus(status: AlwaysActiveStatus): AlwaysActiveView {
  if (!status || status.enabled !== true) {
    return {
      tone: 'off',
      headline: 'Background connection is off',
      detail: 'My Agent will not check your PC for new replies while it is closed.',
      needsBatteryAction: false,
      needsNotificationAction: false,
    };
  }
  if (status.notificationsEnabled !== true) {
    return {
      tone: 'attention',
      headline: 'Notifications are turned off on this phone',
      detail: 'Allow notifications in the phone settings so replies and approvals can show.',
      needsBatteryAction: false,
      needsNotificationAction: true,
    };
  }
  if (status.batteryUnrestricted !== true) {
    return {
      tone: 'attention',
      headline: 'Battery saving may pause My Agent',
      detail: 'Allow unrestricted battery so background checks are not paused.',
      needsBatteryAction: true,
      needsNotificationAction: false,
    };
  }
  if (status.running === true) {
    return {
      tone: 'ok',
      headline: 'Always active in the background',
      detail: 'Connected to your PC. New replies and approvals arrive right away.',
      needsBatteryAction: false,
      needsNotificationAction: false,
    };
  }
  return {
    tone: 'attention',
    headline: 'Starting background connection…',
    detail: 'My Agent is getting the background connection ready.',
    needsBatteryAction: false,
    needsNotificationAction: false,
  };
}

export interface KeepAliveConfigInput {
  baseUrl?: unknown;
  token?: unknown;
  messagesEnabled?: unknown;
  remindersEnabled?: unknown;
}

export interface KeepAliveConfig {
  baseUrl: string;
  token: string;
  messagesEnabled: boolean;
  remindersEnabled: boolean;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function isPrivateIpv4(host: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  const parts = match.slice(1).map(Number);
  if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const a = parts[0] as number;
  const b = parts[1] as number;
  if (a === 10 || a === 127) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  // Tailscale uses the 100.64.0.0/10 carrier-grade NAT range.
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIpv6(rawHost: string): boolean {
  const host = rawHost.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === '::1') return true;
  if (host.startsWith('fc') || host.startsWith('fd')) return true;
  if (host.startsWith('fe80:')) return true;
  return false;
}

/**
 * Plain http is allowed only for loopback, private LAN, and Tailscale hosts.
 * Every other host must use https so the access key is never sent in clear text.
 */
export function isAlwaysActiveHttpHostAllowed(hostname: string): boolean {
  const host = (hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (isPrivateIpv4(host)) return true;
  if (isPrivateIpv6(host)) return true;
  if (host.endsWith('.ts.net')) return true;
  return false;
}

/** Validates a PC address and access key for the background service. */
export function buildKeepAliveConfig(input: KeepAliveConfigInput | null | undefined): KeepAliveConfig | null {
  if (!input || typeof input !== 'object') return null;
  const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '';
  const token = typeof input.token === 'string' ? input.token.trim() : '';
  if (!baseUrl || !token) return null;
  if (/\s/.test(baseUrl) || baseUrl.includes('@')) return null;
  if (!/^https?:\/\//i.test(baseUrl)) return null;
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (!parsed.hostname) return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash || baseUrl.includes('?') || baseUrl.includes('#')) return null;
  if (parsed.protocol === 'http:' && !isAlwaysActiveHttpHostAllowed(parsed.hostname)) return null;
  return {
    baseUrl,
    token,
    messagesEnabled: input.messagesEnabled !== false,
    remindersEnabled: input.remindersEnabled !== false,
  };
}

interface SecureStoreLike {
  getItemAsync: (key: string) => Promise<string | null>;
  setItemAsync: (key: string, value: string) => Promise<void>;
}

function secureStore(): SecureStoreLike | null {
  try {
    const module = require('expo-secure-store') as Partial<SecureStoreLike>;
    if (module && typeof module.getItemAsync === 'function' && typeof module.setItemAsync === 'function') {
      return module as SecureStoreLike;
    }
    return null;
  } catch {
    return null;
  }
}

/** The owner's Always Active choice. On when it was never saved. */
export async function loadAlwaysActivePreference(): Promise<boolean> {
  const store = secureStore();
  if (!store) return DEFAULT_ALWAYS_ACTIVE;
  try {
    const raw = await store.getItemAsync(ALWAYS_ACTIVE_STORAGE_KEY);
    if (raw === '0') return false;
    if (raw === '1') return true;
    return DEFAULT_ALWAYS_ACTIVE;
  } catch {
    return DEFAULT_ALWAYS_ACTIVE;
  }
}

export async function saveAlwaysActivePreference(enabled: boolean): Promise<void> {
  const store = secureStore();
  if (!store) return;
  try {
    await store.setItemAsync(ALWAYS_ACTIVE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Best effort: the in-memory choice still applies for this session.
  }
}

interface AlwaysActiveNative {
  startService?: (config: Record<string, unknown>) => Promise<unknown>;
  stopService?: (clearAuth: boolean) => Promise<unknown>;
  updateConfig?: (config: Record<string, unknown>) => Promise<unknown>;
  setAppForeground?: (inForeground: boolean) => void;
  markSeen?: (chatKey: string, messageId: string) => void;
  getStatus?: () => Promise<unknown>;
  requestIgnoreBatteryOptimizations?: () => Promise<unknown>;
}

function alwaysActiveNative(): AlwaysActiveNative | null {
  try {
    const reactNative = require('react-native') as {
      NativeModules?: { AlwaysActive?: AlwaysActiveNative };
    };
    return reactNative?.NativeModules?.AlwaysActive ?? null;
  } catch {
    return null;
  }
}

function nativeOk(answer: unknown): boolean {
  if (!answer || typeof answer !== 'object') return false;
  return (answer as { ok?: unknown }).ok !== false;
}

export async function startAlwaysActive(config: KeepAliveConfig): Promise<boolean> {
  const module = alwaysActiveNative();
  if (!module || typeof module.startService !== 'function') return false;
  try {
    return nativeOk(
      await module.startService({
        baseUrl: config.baseUrl,
        token: config.token,
        messagesEnabled: config.messagesEnabled,
        remindersEnabled: config.remindersEnabled,
      }),
    );
  } catch {
    return false;
  }
}

export async function stopAlwaysActive(clearAuth = false): Promise<boolean> {
  const module = alwaysActiveNative();
  if (!module || typeof module.stopService !== 'function') return false;
  try {
    return nativeOk(await module.stopService(clearAuth === true));
  } catch {
    return false;
  }
}

export async function updateAlwaysActiveConfig(config: KeepAliveConfig): Promise<boolean> {
  const module = alwaysActiveNative();
  if (!module || typeof module.updateConfig !== 'function') return false;
  try {
    return nativeOk(
      await module.updateConfig({
        baseUrl: config.baseUrl,
        token: config.token,
        messagesEnabled: config.messagesEnabled,
        remindersEnabled: config.remindersEnabled,
      }),
    );
  } catch {
    return false;
  }
}

export function setAlwaysActiveForeground(inForeground: boolean): void {
  const module = alwaysActiveNative();
  if (!module || typeof module.setAppForeground !== 'function') return;
  try {
    module.setAppForeground(inForeground === true);
  } catch {
    // Best effort.
  }
}

export async function markAlwaysActiveSeen(chatKey: string, messageId: string): Promise<void> {
  if (!chatKey || !messageId) return;
  const module = alwaysActiveNative();
  if (!module || typeof module.markSeen !== 'function') return;
  try {
    module.markSeen(chatKey, messageId);
  } catch {
    // Best effort.
  }
}

export function parseAlwaysActiveStatus(raw: unknown): AlwaysActiveStatus {
  const fallback: AlwaysActiveStatus = {
    running: false,
    enabled: false,
    batteryUnrestricted: false,
    notificationsEnabled: false,
  };
  if (!raw || typeof raw !== 'object') return fallback;
  const data = raw as Record<string, unknown>;
  return {
    running: data.running === true,
    enabled: data.enabled === true,
    batteryUnrestricted: data.batteryUnrestricted === true,
    notificationsEnabled: data.notificationsEnabled === true,
  };
}

export async function getAlwaysActiveStatus(): Promise<AlwaysActiveStatus> {
  const module = alwaysActiveNative();
  if (!module || typeof module.getStatus !== 'function') return parseAlwaysActiveStatus(null);
  try {
    return parseAlwaysActiveStatus(await module.getStatus());
  } catch {
    return parseAlwaysActiveStatus(null);
  }
}

export async function requestBatteryUnrestricted(): Promise<boolean> {
  const module = alwaysActiveNative();
  if (!module || typeof module.requestIgnoreBatteryOptimizations !== 'function') return false;
  try {
    return (await module.requestIgnoreBatteryOptimizations()) === true;
  } catch {
    return false;
  }
}
