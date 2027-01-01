// Pure logic for TASK-19-COMPUTER-USE: the phone side of Advanced Computer Use.
// No React Native or network code lives here so node --test can load it directly.

/** Locks the live control session after 10 idle minutes. */
export const COMPUTER_IDLE_LOCK_MS = 10 * 60_000;
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;
export const COMPUTER_CONTROL_PRIVACY_NOTE =
  'Opens only after fingerprint or screen lock and locks after 10 idle minutes. My Agent never controls itself, passwords, banks or admin prompts.';

export const COMMAND_MAX_LENGTH = 2000;
export const DEFAULT_COMMAND_TIMEOUT_SEC = 120;
export const MIN_COMMAND_TIMEOUT_SEC = 1;
export const MAX_COMMAND_TIMEOUT_SEC = 120;

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

// ---------------------------------------------------------------------------
// Session lock
// ---------------------------------------------------------------------------

export interface ComputerSessionInput {
  unlockedAtMs: number;
  lastActivityMs: number;
  nowMs: number;
  signedOut?: boolean;
}

/** True after 10 idle minutes or when the owner signed out. */
export function shouldLockComputerSession(input: ComputerSessionInput): boolean {
  if (input.signedOut === true) return true;
  const unlockedAt = finiteOr(input.unlockedAtMs, 0);
  const lastActivity = finiteOr(input.lastActivityMs, 0);
  const now = finiteOr(input.nowMs, unlockedAt);
  const last = Math.max(unlockedAt, lastActivity);
  return now - last >= COMPUTER_IDLE_LOCK_MS;
}

/** Keeps zoom inside the supported range (1x to 4x). */
export function clampZoom(zoom: unknown): number {
  return clamp(finiteOr(zoom, MIN_ZOOM), MIN_ZOOM, MAX_ZOOM);
}

/**
 * Clamps a pan offset (in view pixels) so the zoomed monitor always covers
 * the view. Pan is the top-left corner of the zoomed content, so it stays
 * between viewSize * (1 - zoom) and 0.
 */
export function clampPan(pan: unknown, viewSize: number, zoom: unknown): number {
  const size = finiteOr(viewSize, 0);
  if (size <= 0) return 0;
  const z = clampZoom(zoom);
  const min = size * (1 - z);
  return clamp(finiteOr(pan, 0), min, 0);
}

// ---------------------------------------------------------------------------
// Monitor coordinate mapper
// ---------------------------------------------------------------------------

export interface MonitorMapInput {
  viewX: number;
  viewY: number;
  viewWidth: number;
  viewHeight: number;
  monitorWidth: number;
  monitorHeight: number;
  zoom?: number;
  panX?: number;
  panY?: number;
}

export interface MonitorPoint {
  x: number;
  y: number;
}

/**
 * Converts a phone touch on the preview surface into a clamped pixel on the
 * PC monitor. Works for ultrawide monitors (for example 3440x1440) with zoom
 * and pan.
 */
export function mapTouchToMonitor(input: MonitorMapInput): MonitorPoint {
  const viewWidth = finiteOr(input.viewWidth, 0);
  const viewHeight = finiteOr(input.viewHeight, 0);
  const monitorWidth = finiteOr(input.monitorWidth, 0);
  const monitorHeight = finiteOr(input.monitorHeight, 0);
  if (viewWidth <= 0 || viewHeight <= 0 || monitorWidth <= 0 || monitorHeight <= 0) {
    return { x: 0, y: 0 };
  }
  const zoom = clampZoom(input.zoom);
  const panX = clampPan(input.panX, viewWidth, zoom);
  const panY = clampPan(input.panY, viewHeight, zoom);
  const touchX = clamp(finiteOr(input.viewX, 0), 0, viewWidth);
  const touchY = clamp(finiteOr(input.viewY, 0), 0, viewHeight);
  const contentX = (touchX - panX) / zoom;
  const contentY = (touchY - panY) / zoom;
  const x = Math.round((contentX / viewWidth) * monitorWidth);
  const y = Math.round((contentY / viewHeight) * monitorHeight);
  return {
    x: clamp(x, 0, monitorWidth - 1),
    y: clamp(y, 0, monitorHeight - 1),
  };
}

// ---------------------------------------------------------------------------
// Gestures and keyboard input
// ---------------------------------------------------------------------------

export type ComputerGestureKind =
  | 'tap'
  | 'right_click'
  | 'double_tap'
  | 'scroll'
  | 'drag'
  | 'type'
  | 'key';

export interface ComputerGesture {
  kind: ComputerGestureKind;
  x?: number;
  y?: number;
  deltaX?: number;
  deltaY?: number;
  text?: string;
  key?: string;
  locked?: boolean;
}

export interface FormattedComputerGesture {
  kind: ComputerGestureKind;
  label: string;
  text: string;
  key: string;
  allowed: boolean;
  reason: string;
}

const SPECIAL_KEYS: Record<string, string> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  alt: 'Alt',
  option: 'Alt',
  esc: 'Esc',
  escape: 'Esc',
  win: 'Win',
  windows: 'Win',
  meta: 'Win',
  cmd: 'Win',
  command: 'Win',
  super: 'Win',
  shift: 'Shift',
  tab: 'Tab',
  enter: 'Enter',
  return: 'Enter',
  delete: 'Delete',
  del: 'Delete',
  backspace: 'Backspace',
};

/** Returns the canonical special-key name, or null for an ordinary key. */
export function normalizeSpecialKey(key: unknown): string | null {
  const clean = String(key ?? '').trim().toLowerCase();
  if (!clean) return null;
  const known = SPECIAL_KEYS[clean];
  if (known) return known;
  if (/^f([1-9]|1[0-2])$/.test(clean)) return clean.toUpperCase();
  return null;
}

/** Shortens long typed text for a calm one-line label. */
function previewText(text: string): string {
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

/**
 * Normalizes one gesture for the PC: Persian and English text is kept as is,
 * and special keys (Ctrl, Alt, Esc, Win and others) are blocked while locked.
 */
export function formatComputerGesture(gesture: ComputerGesture): FormattedComputerGesture {
  const kind = gesture.kind;
  const locked = gesture.locked === true;
  const base: FormattedComputerGesture = {
    kind,
    label: '',
    text: '',
    key: '',
    allowed: true,
    reason: '',
  };

  if (kind === 'type') {
    const text = String(gesture.text ?? '')
      .normalize('NFC')
      .trim();
    if (!text) {
      return { ...base, allowed: false, reason: 'Type some text first.' };
    }
    if (text.length > COMMAND_MAX_LENGTH) {
      return {
        ...base,
        text,
        allowed: false,
        reason: `Typed text must be ${COMMAND_MAX_LENGTH} characters or fewer.`,
      };
    }
    return { ...base, text, label: `Type “${previewText(text)}”` };
  }

  if (kind === 'key') {
    const raw = String(gesture.key ?? '').trim();
    const tokens = raw.split('+').map((token) => token.trim());
    const specials = tokens.map((token) => normalizeSpecialKey(token));
    if (!raw || tokens.some((token) => !token)) {
      return { ...base, allowed: false, reason: 'Pick a key first.' };
    }
    const key = tokens
      .map((token, index) => specials[index] ?? (token.length === 1 ? token.toUpperCase() : token))
      .join('+');
    const special = specials.find((name) => name !== null) ?? null;
    if (locked) {
      const hasSpecial = special !== null;
      const multiToken = tokens.length > 1;
      const singlePrintable = tokens.length === 1 && raw.length === 1 && /[^\s]/.test(raw);
      if (hasSpecial || multiToken || !singlePrintable) {
        return {
          ...base,
          key,
          allowed: false,
          label: `${special ? `Special key ${special}` : `Key ${key}`} blocked while locked`,
          reason: 'Unlock with your fingerprint or screen lock to use special keys.',
        };
      }
    }
    return { ...base, key, label: `Press ${key}` };
  }

  if (kind === 'scroll') {
    const deltaY = finiteOr(gesture.deltaY, 0);
    const deltaX = finiteOr(gesture.deltaX, 0);
    const direction =
      Math.abs(deltaY) >= Math.abs(deltaX)
        ? deltaY < 0
          ? 'up'
          : deltaY > 0
            ? 'down'
            : ''
        : deltaX < 0
          ? 'left'
          : 'right';
    return { ...base, label: direction ? `Scroll ${direction}` : 'Scroll' };
  }

  if (kind === 'right_click') {
    return { ...base, label: 'Right-click' };
  }
  if (kind === 'double_tap') {
    return { ...base, label: 'Double-tap' };
  }
  if (kind === 'drag') {
    return { ...base, label: 'Drag' };
  }
  const x = finiteOr(gesture.x, NaN);
  const y = finiteOr(gesture.y, NaN);
  if (Number.isFinite(x) && Number.isFinite(y)) {
    return { ...base, label: `Tap at ${Math.round(x)}, ${Math.round(y)}` };
  }
  return { ...base, label: 'Tap' };
}

// ---------------------------------------------------------------------------
// PowerShell command approval preview
// ---------------------------------------------------------------------------

export type CommandPreviewInput =
  | string
  | {
      command?: unknown;
      timeoutSec?: unknown;
    };

export interface CommandPreview {
  command: string;
  timeoutSec: number;
  highRisk: boolean;
  warning: string;
}

const HIGH_RISK_RULES: Array<{ pattern: RegExp; warning: string }> = [
  {
    pattern: /\bRemove-Item\b[^\r\n]*?(?:-Recurse|-r)\b/i,
    warning:
      'This command deletes files or folders and everything inside them. Check the path before you approve it.',
  },
  {
    pattern: /\bFormat-Volume\b/i,
    warning: 'This command formats a disk or drive and erases its contents.',
  },
  {
    pattern: /\breg(?:\.exe)?\s+delete\b/i,
    warning: 'This command deletes Windows registry keys. It can break apps or Windows.',
  },
  {
    pattern: /\bSet-MpPreference\b/i,
    warning: 'This command changes Microsoft Defender protection settings.',
  },
  {
    pattern: /\bDisableRealtimeMonitoring\b/i,
    warning: 'This command turns off Microsoft Defender real-time protection.',
  },
  {
    pattern: /\bbcdedit(?:\.exe)?\b/i,
    warning: 'This command changes Windows boot settings. It can stop Windows from starting.',
  },
];

export function isHighRiskCommand(command: string): boolean {
  return HIGH_RISK_RULES.some((rule) => rule.pattern.test(command));
}

function timeoutValue(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.round(raw);
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) return Math.round(parsed);
  }
  return DEFAULT_COMMAND_TIMEOUT_SEC;
}

/** Checks the command text and timeout before the phone shows the approval card. */
export function evaluateCommandPreview(input: CommandPreviewInput): CommandPreview {
  const record =
    typeof input === 'string'
      ? { command: input, timeoutSec: undefined }
      : input && typeof input === 'object'
        ? input
        : { command: undefined, timeoutSec: undefined };
  const rawCommand = typeof record.command === 'string' ? record.command : '';
  const command = rawCommand.trim();
  const timeoutSec = clamp(
    timeoutValue(record.timeoutSec),
    MIN_COMMAND_TIMEOUT_SEC,
    MAX_COMMAND_TIMEOUT_SEC,
  );
  if (!command) {
    return {
      command: '',
      timeoutSec,
      highRisk: false,
      warning: 'Type a PowerShell command to preview it.',
    };
  }
  if (command.length > COMMAND_MAX_LENGTH) {
    return {
      command,
      timeoutSec,
      highRisk: false,
      warning: `Commands must be ${COMMAND_MAX_LENGTH} characters or fewer.`,
    };
  }
  const rule = HIGH_RISK_RULES.find((entry) => entry.pattern.test(command));
  if (rule) {
    return { command, timeoutSec, highRisk: true, warning: rule.warning };
  }
  return { command, timeoutSec, highRisk: false, warning: '' };
}
