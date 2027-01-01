// TASK-3C: Advanced Hybrid Computer Use helpers for My Agent.
// Pure module: no Electron imports. It provides:
// - off-by-default capability switches in userData/computer-use-prefs.json
// - snapshot-scoped UI element references with a stale-state guard
// - hard safety blocks for My Agent itself, sensitive apps and non-owner work
// - the mouse-takeover guard for hand control
// - a validated PowerShell runner with a time limit and output caps
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const COMPUTER_SWITCH_KEYS = Object.freeze([
  'apps',
  'files',
  'chrome',
  'commands',
  'liveScreen',
]);

export const DEFAULT_COMPUTER_SWITCHES = Object.freeze({
  apps: false,
  files: false,
  chrome: false,
  commands: false,
  liveScreen: false,
});

export const MAX_COMMAND_LENGTH = 2000;
export const MIN_COMMAND_TIMEOUT_MS = 1000;
export const MAX_COMMAND_TIMEOUT_MS = 120000;
export const DEFAULT_COMMAND_TIMEOUT_MS = 30000;
export const MAX_COMMAND_OUTPUT_BYTES = 32 * 1024;
export const MOUSE_TAKEOVER_THRESHOLD_PX = 20;
export const BLOCKED_ORIGINS = Object.freeze(['proactive', 'external', 'trigger']);
export const READ_ACTION_KINDS = Object.freeze(['read', 'screenshot']);
export const MUTATING_ACTION_KINDS = Object.freeze([
  'click',
  'type',
  'key',
  'command',
  'file_write',
  'install',
]);

const CAPABILITIES = new Set(COMPUTER_SWITCH_KEYS);
const LOCAL_REF_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

const KIND_CAPABILITY = {
  read: 'apps',
  screenshot: 'liveScreen',
  click: 'apps',
  type: 'apps',
  key: 'apps',
  command: 'commands',
  file_write: 'files',
  install: 'commands',
  liveScreen: 'liveScreen',
};

const SELF_PATTERNS = [
  /my[\s._-]?agent/i,
  /\bapp\.myagent\b/i,
  /\bapproval\b/i,
  /\bapprove\s+(?:this|the|access|action|request|dialog)\b/i,
  /\bstop\s+everything\b/i,
  /\bstop\s+button\b/i,
  /\bstop\s+the\s+agent\b/i,
];

const SENSITIVE_PATTERNS = [
  {
    label: 'a password manager',
    pattern: /1password|bitwarden|keepass|lastpass|dashlane/i,
  },
  {
    label: 'a UAC or administrator prompt',
    pattern:
      /\buser account control\b|\buac\b|\bconsent\.exe\b|\bcredentialui\.exe\b|run as administrator/i,
  },
  {
    label: 'Windows Security or Defender',
    pattern:
      /windows security|windows defender|\bdefender\b|sechealthui|virus\s*&\s*threat protection|firewall\s*&\s*network protection/i,
  },
  {
    label: 'a banking or wallet window',
    pattern:
      /\b(?:bank|banking|online banking|wallet|crypto wallet|paypal|venmo|metamask|coinbase|revolut|cash app)\b/i,
  },
];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value, limit = 240) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function normalizeComputerSwitches(value) {
  const source = isPlainObject(value) ? value : {};
  const switches = {};
  for (const key of COMPUTER_SWITCH_KEYS) switches[key] = source[key] === true;
  return switches;
}

function validateSwitchPatch(switches) {
  if (!isPlainObject(switches)) throw new TypeError('Computer switches must be an object.');
  for (const key of Object.keys(switches)) {
    if (!CAPABILITIES.has(key)) throw new TypeError(`Unknown computer switch: ${key}`);
    if (typeof switches[key] !== 'boolean') {
      throw new TypeError(`Computer switch ${key} must be true or false.`);
    }
  }
}

export async function loadComputerSwitches(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return normalizeComputerSwitches();
  try {
    const raw = await readFile(filePath, 'utf8');
    return normalizeComputerSwitches(JSON.parse(raw));
  } catch {
    return normalizeComputerSwitches();
  }
}

export async function saveComputerSwitches(filePath, switches) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new TypeError('A switch file path is required.');
  }
  validateSwitchPatch(switches);
  const current = await loadComputerSwitches(filePath);
  const next = normalizeComputerSwitches({ ...current, ...switches });
  await mkdir(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(tempPath, `${JSON.stringify(next, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
  return next;
}

function invalidSnapshotRef(message) {
  return { ok: false, reason: 'invalid_ref', message };
}

export function validateSnapshotRef(currentSnapshotId, ref) {
  const current = typeof currentSnapshotId === 'string' ? currentSnapshotId.trim() : '';
  if (!current) {
    return { ok: false, reason: 'invalid_snapshot', message: 'The current screen look is not valid.' };
  }
  let snapshotId = '';
  let localRef = '';
  if (typeof ref === 'string') {
    const first = ref.indexOf(':');
    if (first <= 0 || first !== ref.lastIndexOf(':')) {
      return invalidSnapshotRef('A screen element reference must look like <snapshotId>:a1.');
    }
    snapshotId = ref.slice(0, first);
    localRef = ref.slice(first + 1);
  } else if (isPlainObject(ref)) {
    if (typeof ref.snapshotId !== 'string' || typeof ref.ref !== 'string') {
      return invalidSnapshotRef('A screen element reference needs snapshotId and ref text.');
    }
    snapshotId = ref.snapshotId;
    localRef = ref.ref;
  } else {
    return invalidSnapshotRef('A screen element reference is not valid.');
  }
  if (!snapshotId || !LOCAL_REF_PATTERN.test(localRef)) {
    return invalidSnapshotRef('A screen element reference is not valid.');
  }
  if (snapshotId !== current) {
    return {
      ok: false,
      reason: 'stale_snapshot',
      snapshotId,
      currentSnapshotId: current,
      message: 'Take a new look at the screen before you act; this reference is out of date.',
    };
  }
  return {
    ok: true,
    reason: null,
    snapshotId: current,
    ref: localRef,
    currentSnapshotId: current,
  };
}

function makeSnapshotId() {
  return `snap-${randomBytes(6).toString('hex')}`;
}

function cleanSnapshotId(value) {
  if (typeof value !== 'string') return '';
  const text = value.trim();
  if (!text || text.includes(':')) return '';
  return text.slice(0, 80);
}

export function createSnapshotRegistry(initialSnapshotId) {
  let current = cleanSnapshotId(initialSnapshotId) || makeSnapshotId();
  let counter = 0;
  return {
    get snapshotId() {
      return current;
    },
    get size() {
      return counter;
    },
    newSnapshot(nextSnapshotId) {
      const requested = cleanSnapshotId(nextSnapshotId);
      current = requested && requested !== current ? requested : makeSnapshotId();
      counter = 0;
      return current;
    },
    nextRef(prefix = 'a') {
      const safePrefix = /^[A-Za-z]$/.test(prefix) ? prefix : 'a';
      counter += 1;
      return `${safePrefix}${counter}`;
    },
    localRef(prefix = 'a') {
      const safePrefix = /^[A-Za-z]$/.test(prefix) ? prefix : 'a';
      return `${safePrefix}${Math.max(1, counter + 1)}`;
    },
    ref(localRef = 'a1') {
      return `${current}:${localRef}`;
    },
    validate(ref) {
      return validateSnapshotRef(current, ref);
    },
  };
}

function blocked(reason, message) {
  return { allowed: false, reason, message, requiresApproval: false, countsAsOwnerWord: false };
}

function describeTarget(action) {
  const label =
    cleanText(action.windowTitle) ||
    cleanText(action.processName) ||
    cleanText(action.appName) ||
    'the target';
  const control =
    cleanText(action.target) ||
    cleanText(action.control) ||
    cleanText(action.ref) ||
    cleanText(action.element) ||
    cleanText(action.selector);
  return control ? `"${control}" in ${label}` : label;
}

function buildPreview(action, capability, kind) {
  switch (kind) {
    case 'command':
      return `Run PowerShell command in ${capability}: ${cleanText(action.command, 300) || '(empty command)'}`;
    case 'file_write':
      return `Write file ${cleanText(action.path || action.filePath || action.file, 240) || '(no path)'}`;
    case 'install':
      return `Install ${cleanText(action.package || action.appName || action.name || action.target, 160) || '(unknown app)'}`;
    case 'type':
      return `Type "${cleanText(action.text ?? action.value, 180)}" in ${describeTarget(action)}`;
    case 'click':
      return `Click ${describeTarget(action)}`;
    case 'key':
      return `Press ${cleanText(action.key || action.keys || action.combo, 80) || '(no key)'} in ${describeTarget(action)}`;
    default:
      return `${kind} in ${describeTarget(action)}`;
  }
}

export function evaluateComputerActionPolicy(
  action,
  switches = DEFAULT_COMPUTER_SWITCHES,
  state = {},
) {
  if (!isPlainObject(action)) return blocked('invalid_action', 'The computer action is not valid.');
  const controlState = isPlainObject(state) ? state : {};
  if (controlState.takenOver === true) {
    return blocked(
      'blocked_taken_over',
      'You have control at the PC. My Agent waits until you give it back.',
    );
  }
  if (controlState.paused === true) {
    return blocked('blocked_paused', 'Computer use is paused.');
  }
  const text = [
    action.processName,
    action.windowTitle,
    action.appName,
    action.targetTitle,
    action.url,
    action.path,
    action.file,
  ]
    .filter((value) => typeof value === 'string' && value.trim())
    .join(' ');

  if (SELF_PATTERNS.some((pattern) => pattern.test(text))) {
    return blocked(
      'blocked_self',
      'My Agent never controls itself, its approval dialogs or its stop controls.',
    );
  }
  if (action.isPasswordField === true) {
    return blocked('blocked_sensitive', 'My Agent never types in a password field.');
  }
  for (const rule of SENSITIVE_PATTERNS) {
    if (rule.pattern.test(text)) {
      return blocked('blocked_sensitive', `My Agent never controls ${rule.label}.`);
    }
  }
  const origin = typeof action.origin === 'string' ? action.origin.trim() : '';
  if (origin !== 'owner') {
    return blocked(
      'blocked_origin',
      'Only the owner can start Computer Use. Work from another chat or another source cannot.',
    );
  }

  const kind = typeof action.kind === 'string' ? action.kind.trim().toLowerCase() : '';
  const derivedCapability = KIND_CAPABILITY[kind] || '';
  if (!derivedCapability) {
    return blocked('invalid_kind', 'The computer action type is not known.');
  }
  if (action.capability !== undefined && action.capability !== null) {
    const requested =
      typeof action.capability === 'string' ? action.capability.trim() : '';
    if (!CAPABILITIES.has(requested)) {
      return blocked('unknown_capability', 'The computer capability is not known.');
    }
    if (requested !== derivedCapability) {
      return blocked(
        'capability_mismatch',
        'The computer capability does not match the action type.',
      );
    }
  }
  const capability = derivedCapability;
  const allSwitches = normalizeComputerSwitches(switches);
  if (allSwitches[capability] !== true) {
    return {
      allowed: false,
      reason: 'switch_off',
      capability,
      message: `Turn on the ${capability} switch first.`,
      requiresApproval: false,
      countsAsOwnerWord: false,
    };
  }

  if (READ_ACTION_KINDS.includes(kind)) {
    return {
      allowed: true,
      reason: null,
      capability,
      kind,
      requiresApproval: false,
      countsAsOwnerWord: false,
      preview: `Look at ${describeTarget(action)}`,
    };
  }
  if (!MUTATING_ACTION_KINDS.includes(kind)) {
    return blocked('invalid_kind', 'The computer action type is not known.');
  }
  return {
    allowed: true,
    reason: null,
    capability,
    kind,
    requiresApproval: true,
    countsAsOwnerWord: false,
    preview: buildPreview(action, capability, kind),
  };
}

export function evaluateMouseTakeover(input = {}) {
  const source = isPlainObject(input) ? input : {};
  const thresholdPx = Number.isFinite(source.thresholdPx)
    ? Math.max(0, source.thresholdPx)
    : MOUSE_TAKEOVER_THRESHOLD_PX;
  const last = source.lastAgentPos;
  const current = source.currentMousePos;
  const validPoint = (point) =>
    isPlainObject(point) && Number.isFinite(point.x) && Number.isFinite(point.y);
  if (!validPoint(last) || !validPoint(current)) {
    return { ownerTookOver: false, distancePx: 0, thresholdPx };
  }
  const distancePx = Math.hypot(current.x - last.x, current.y - last.y);
  return { ownerTookOver: distancePx >= thresholdPx, distancePx, thresholdPx };
}

function clampTimeout(value) {
  const number = Number.isFinite(value) ? Math.trunc(value) : DEFAULT_COMMAND_TIMEOUT_MS;
  return Math.min(MAX_COMMAND_TIMEOUT_MS, Math.max(MIN_COMMAND_TIMEOUT_MS, number));
}

export function validatePowerShellCommand(command, options = {}) {
  if (typeof command !== 'string') {
    return { ok: false, reason: 'invalid_command', message: 'Type a PowerShell command first.' };
  }
  if (command.includes('\0')) {
    return { ok: false, reason: 'null_byte', message: 'The command contains a null byte.' };
  }
  const text = command.trim();
  if (!text) {
    return { ok: false, reason: 'empty_command', message: 'Type a PowerShell command first.' };
  }
  if (text.length > MAX_COMMAND_LENGTH) {
    return {
      ok: false,
      reason: 'too_long',
      message: `A command can be at most ${MAX_COMMAND_LENGTH} characters.`,
    };
  }
  const requested = isPlainObject(options) ? options.timeoutMs : undefined;
  const timeoutMs = clampTimeout(requested);
  const risks = [];
  if (/\bRemove-Item\b/i.test(text) && /(?:^|\s)-(?:Recurse|r)\b/i.test(text)) {
    risks.push('Remove-Item -Recurse');
  }
  if (/\bFormat-Volume\b/i.test(text)) risks.push('Format-Volume');
  if (/\bSet-MpPreference\b/i.test(text)) risks.push('Set-MpPreference');
  if (/\bDisableRealtimeMonitoring\b/i.test(text)) risks.push('DisableRealtimeMonitoring');
  if (/\breg(?:\.exe)?\s+delete\b/i.test(text)) risks.push('reg delete');
  if (/\bbcdedit(?:\.exe)?\b/i.test(text)) risks.push('bcdedit');
  return {
    ok: true,
    reason: null,
    command: text,
    timeoutMs,
    highRisk: risks.length > 0,
    risks,
    message: risks.length
      ? 'This command can change or remove important Windows data. Check it carefully.'
      : 'The command is ready for approval.',
  };
}

function emptyCommandResult(command, overrides = {}) {
  return {
    ok: false,
    reason: null,
    message: '',
    command: typeof command === 'string' ? command.trim() : '',
    code: null,
    stdout: '',
    stderr: '',
    timedOut: false,
    aborted: false,
    truncated: false,
    highRisk: false,
    risks: [],
    timeoutMs: DEFAULT_COMMAND_TIMEOUT_MS,
    ...overrides,
  };
}

export async function runPowerShellCommand(command, options = {}) {
  const settings = isPlainObject(options) ? options : {};
  const state = isPlainObject(settings.state) ? settings.state : {};
  if (settings.takenOver === true || state.takenOver === true) {
    return emptyCommandResult(command, {
      reason: 'blocked_taken_over',
      message: 'You have control at the PC. My Agent waits until you give it back.',
    });
  }
  if (settings.paused === true || state.paused === true) {
    return emptyCommandResult(command, {
      reason: 'blocked_paused',
      message: 'Computer use is paused.',
    });
  }
  if (settings.approved !== true) {
    return emptyCommandResult(command, {
      reason: 'not_approved',
      message: 'The owner must approve the command before it runs.',
    });
  }
  const switches = normalizeComputerSwitches(settings.switches);
  if (switches.commands !== true) {
    return emptyCommandResult(command, {
      reason: 'switch_off',
      message: 'Turn on Commands before a command can run.',
    });
  }
  const checked = validatePowerShellCommand(command, { timeoutMs: settings.timeoutMs });
  if (!checked.ok) {
    return emptyCommandResult(command, {
      reason: checked.reason,
      message: checked.message,
    });
  }
  const base = emptyCommandResult(checked.command, {
    timeoutMs: checked.timeoutMs,
    highRisk: checked.highRisk,
    risks: checked.risks,
  });
  const signal = settings.signal;
  if (signal && signal.aborted) {
    return { ...base, reason: 'aborted', aborted: true, message: 'The command was stopped.' };
  }
  return new Promise((resolve) => {
    let finished = false;
    let timedOut = false;
    let aborted = false;
    let truncated = false;
    let spawnError = null;
    let timer = null;
    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let child;
    const terminateProcessTree = () => {
      const pid = child?.pid;
      if (process.platform === 'win32' && Number.isInteger(pid) && pid > 0) {
        try {
          const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
            windowsHide: true,
            stdio: 'ignore',
          });
          killer.on('error', () => {
            try {
              child.kill();
            } catch {}
          });
          return;
        } catch {}
      }
      try {
        child?.kill();
      } catch {}
    };
    const finish = (code) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (spawnError) {
        resolve({
          ...base,
          ok: false,
          reason: 'spawn_failed',
          message: 'PowerShell could not start.',
          stderr: spawnError,
        });
        return;
      }
      const ok = !timedOut && !aborted && code === 0;
      resolve({
        ...base,
        ok,
        reason: ok ? null : timedOut ? 'timeout' : aborted ? 'aborted' : 'exit_code',
        message: ok
          ? 'The command finished.'
          : timedOut
            ? 'The command ran out of time and was stopped.'
            : aborted
              ? 'The command was stopped.'
              : 'The command finished with an error.',
        code: typeof code === 'number' ? code : null,
        stdout,
        stderr,
        timedOut,
        aborted,
        truncated,
      });
    };
    const onAbort = () => {
      aborted = true;
      terminateProcessTree();
    };
    const collect = (chunk, streamName) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      const total = streamName === 'stdout' ? stdoutBytes : stderrBytes;
      const remaining = MAX_COMMAND_OUTPUT_BYTES - total;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      const part = buffer.length > remaining ? buffer.subarray(0, remaining) : buffer;
      if (buffer.length > remaining) truncated = true;
      if (streamName === 'stdout') {
        stdoutChunks.push(part);
        stdoutBytes += part.length;
      } else {
        stderrChunks.push(part);
        stderrBytes += part.length;
      }
    };
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', checked.command], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        cwd: typeof settings.cwd === 'string' && settings.cwd.trim() ? settings.cwd : undefined,
      });
    } catch (error) {
      spawnError = error instanceof Error ? error.message : String(error);
      finish(null);
      return;
    }
    child.stdout?.on('data', (chunk) => collect(chunk, 'stdout'));
    child.stderr?.on('data', (chunk) => collect(chunk, 'stderr'));
    child.on('error', (error) => {
      spawnError = error instanceof Error ? error.message : String(error);
      finish(null);
    });
    child.on('close', (code) => finish(code));
    timer = setTimeout(() => {
      timedOut = true;
      terminateProcessTree();
    }, checked.timeoutMs);
    if (timer.unref) timer.unref();
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    }
  });
}
