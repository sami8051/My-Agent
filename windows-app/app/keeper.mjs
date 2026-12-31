// The keeper keeps My Agent running on Windows: a per-user scheduled task
// starts "My Agent.exe --background --keeper" at sign-in and every 5 minutes.
// Keeper decisions are pure functions so tests can use a fake clock. Keeper
// files live in the app data folder (userData): a small stop marker written
// when the owner quits, and a small state file for crash pause and the notice.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import nodeOs from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const KEEPER_TASK_NAME = 'My Agent keeper';
export const KEEPER_FLAG = '--keeper';
export const BACKGROUND_FLAG = '--background';
export const KEEPER_ARGS = [BACKGROUND_FLAG, KEEPER_FLAG];
export const MARKER_FILE = 'keeper-off.json';
export const STATE_FILE = 'keeper-state.json';
export const CRASH_WINDOW_MS = 15 * 60 * 1000;
export const CRASH_LIMIT = 3;
export const CRASH_PAUSE_MS = 60 * 60 * 1000;
export const KEEPER_INTERVAL_MS = 5 * 60 * 1000;
export const KEEPER_NOTICE_SENTENCE =
  'My Agent closed several times in a few minutes, so it was not started again for an hour.';
export const KEEPER_NOTICE_BUTTON = 'Open the log';
export const LOGIN_ENTRY_NAME = 'MyAgent';

function objectOrNull(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

/** A clean keeper state. Damaged or missing data starts a fresh state. */
export function normalizeKeeperState(value) {
  const raw = objectOrNull(value) ?? {};
  const starts = Array.isArray(raw.starts)
    ? raw.starts
        .filter((entry) => typeof entry === 'number' && Number.isFinite(entry) && entry >= 0)
        .slice(-32)
    : [];
  const pausedUntil =
    typeof raw.pausedUntil === 'number' && Number.isFinite(raw.pausedUntil) && raw.pausedUntil > 0
      ? raw.pausedUntil
      : 0;
  return {
    version: 1,
    starts,
    pausedUntil,
    notice: raw.notice === true,
  };
}

/**
 * Decide what the keeper does now.
 * - running: the app already runs; do nothing and clear the crash streak.
 * - stoppedByOwner: the owner quit My Agent; do nothing until a normal start.
 * - pausedUntil in the future: the keeper waits out the one hour pause.
 * - 3 keeper starts within 15 minutes: wait one hour and set the notice.
 * - otherwise: start the app in the background and record the start.
 * @returns {{ action: 'noop' | 'wait' | 'launch', reason: string, state: object }}
 */
export function decideKeeper({
  now = Date.now(),
  running = false,
  stoppedByOwner = false,
  state,
} = {}) {
  const base = normalizeKeeperState(state);
  if (running) {
    return { action: 'noop', reason: 'running', state: { ...base, starts: [] } };
  }
  if (stoppedByOwner) {
    return { action: 'noop', reason: 'stopped-by-owner', state: base };
  }
  if (base.pausedUntil > now) {
    return { action: 'wait', reason: 'paused', state: base };
  }
  const recent = base.starts.filter(
    (at) => now - at >= 0 && now - at <= CRASH_WINDOW_MS,
  );
  if (recent.length >= CRASH_LIMIT) {
    return {
      action: 'wait',
      reason: 'too-many-crashes',
      state: {
        ...base,
        starts: recent,
        pausedUntil: now + CRASH_PAUSE_MS,
        notice: true,
      },
    };
  }
  return {
    action: 'launch',
    reason: 'not-running',
    state: { ...base, starts: [...recent, now], pausedUntil: 0 },
  };
}

/** True for a keeper run: both --background and --keeper are present. */
export function isKeeperStart(argv = []) {
  return argv.includes(KEEPER_FLAG) && argv.includes(BACKGROUND_FLAG);
}

/** The small marker written when the app stops for the owner's reasons. */
export function stopMarkerFor(reason, now = Date.now()) {
  return {
    version: 1,
    reason: typeof reason === 'string' && reason ? reason.slice(0, 40) : 'quit',
    at: now,
  };
}

export function stopMarkerPath(userData) {
  return path.join(userData, MARKER_FILE);
}

export function keeperStatePath(userData) {
  return path.join(userData, STATE_FILE);
}

function writeTextAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      // The temporary file is gone or cannot be removed now.
    }
  }
}

export function readStopMarker(userData) {
  try {
    return objectOrNull(JSON.parse(fs.readFileSync(stopMarkerPath(userData), 'utf8')));
  } catch {
    return null;
  }
}

export function hasStopMarker(userData) {
  return readStopMarker(userData) !== null;
}

export function writeStopMarker(userData, reason = 'quit', now = Date.now()) {
  writeTextAtomic(stopMarkerPath(userData), `${JSON.stringify(stopMarkerFor(reason, now), null, 2)}\n`);
}

export function clearStopMarker(userData) {
  try {
    fs.rmSync(stopMarkerPath(userData), { force: true });
  } catch {
    // The marker could not be removed now.
  }
}

export function readKeeperState(userData) {
  try {
    return normalizeKeeperState(JSON.parse(fs.readFileSync(keeperStatePath(userData), 'utf8')));
  } catch {
    return normalizeKeeperState(null);
  }
}

export function writeKeeperState(userData, state) {
  writeTextAtomic(
    keeperStatePath(userData),
    `${JSON.stringify(normalizeKeeperState(state), null, 2)}\n`,
  );
}

/** Remove the marker and the keeper state file (used by the uninstaller). */
export function clearKeeperFiles(userData) {
  for (const file of [stopMarkerPath(userData), keeperStatePath(userData)]) {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // Already gone or cannot be removed now.
    }
  }
}

/**
 * What a keeper run would do now, without writing state. Used before the
 * single-instance lock so a run that will exit never takes the lock.
 */
export function previewKeeperDecision({ userData, now = Date.now(), running = false } = {}) {
  if (typeof userData !== 'string' || !userData) throw new Error('A profile folder is required.');
  return decideKeeper({
    now,
    running,
    stoppedByOwner: hasStopMarker(userData),
    state: readKeeperState(userData),
  });
}

/**
 * Keeper side of a keeper run after the single-instance lock is taken.
 * Reads the marker and state, writes the next state and returns the decision.
 */
export function keeperDecisionForProfile({ userData, now = Date.now(), running = false } = {}) {
  if (typeof userData !== 'string' || !userData) throw new Error('A profile folder is required.');
  const stoppedByOwner = hasStopMarker(userData);
  const previous = readKeeperState(userData);
  const decision = decideKeeper({ now, running, stoppedByOwner, state: previous });
  if (JSON.stringify(decision.state) !== JSON.stringify(previous)) {
    writeKeeperState(userData, decision.state);
  }
  return decision;
}

/**
 * Normal start bookkeeping: clear the stop marker and the crash streak. The
 * notice stays until the owner opens the log in the next window.
 */
export function normalStartKeeperBookkeeping({ userData } = {}) {
  if (typeof userData !== 'string' || !userData) throw new Error('A profile folder is required.');
  clearStopMarker(userData);
  const state = readKeeperState(userData);
  if (state.starts.length || state.pausedUntil) {
    const next = { ...state, starts: [], pausedUntil: 0 };
    writeKeeperState(userData, next);
    return next;
  }
  return state;
}

/** Clear the notice after the owner saw it (the window calls this). */
export function acknowledgeKeeperNotice(userData) {
  if (typeof userData !== 'string' || !userData) throw new Error('A profile folder is required.');
  const state = readKeeperState(userData);
  if (!state.notice) return state;
  const next = { ...state, notice: false };
  writeKeeperState(userData, next);
  return next;
}

/** The current user for the task principal (domain\user when available). */
export function currentKeeperUserId(env = process.env) {
  const userName = typeof env.USERNAME === 'string' ? env.USERNAME.trim() : '';
  const domain = typeof env.USERDOMAIN === 'string' ? env.USERDOMAIN.trim() : '';
  if (!userName) throw new Error('The Windows user name is not available.');
  return domain ? `${domain}\\${userName}` : userName;
}

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

/**
 * Scheduled task XML for "My Agent keeper": no administrator rights, runs on
 * battery, hidden, no time limit, ignores a new run while one runs, starts at
 * sign-in and repeats every 5 minutes.
 */
export function buildKeeperTaskXml({
  taskName = KEEPER_TASK_NAME,
  exePath,
  userId,
  startBoundary = '2026-01-01T00:00:00',
} = {}) {
  if (typeof taskName !== 'string' || !taskName.trim() || /[\u0000-\u001f]/.test(taskName)) {
    throw new Error('The keeper task name is not valid.');
  }
  if (typeof exePath !== 'string' || !exePath.trim()) throw new Error('The app path is required.');
  if (typeof userId !== 'string' || !userId.trim()) throw new Error('The Windows user is required.');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(startBoundary)) {
    throw new Error('The task start time is not valid.');
  }
  const name = xmlEscape(taskName.trim());
  const user = xmlEscape(userId.trim());
  const exe = xmlEscape(exePath.trim());
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    `    <URI>\\${name}</URI>`,
    '    <Description>Starts My Agent again when it is not running.</Description>',
    '  </RegistrationInfo>',
    '  <Triggers>',
    '    <LogonTrigger>',
    '      <Enabled>true</Enabled>',
    `      <UserId>${user}</UserId>`,
    '    </LogonTrigger>',
    '    <TimeTrigger>',
    '      <Repetition>',
    '        <Interval>PT5M</Interval>',
    '        <StopAtDurationEnd>false</StopAtDurationEnd>',
    '      </Repetition>',
    `      <StartBoundary>${startBoundary}</StartBoundary>`,
    '      <Enabled>true</Enabled>',
    '    </TimeTrigger>',
    '  </Triggers>',
    '  <Principals>',
    '    <Principal id="Author">',
    `      <UserId>${user}</UserId>`,
    '      <LogonType>InteractiveToken</LogonType>',
    '      <RunLevel>LeastPrivilege</RunLevel>',
    '    </Principal>',
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <AllowHardTerminate>true</AllowHardTerminate>',
    '    <StartWhenAvailable>true</StartWhenAvailable>',
    '    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>',
    '    <IdleSettings>',
    '      <StopOnIdleEnd>false</StopOnIdleEnd>',
    '      <RestartOnIdle>false</RestartOnIdle>',
    '    </IdleSettings>',
    '    <AllowStartOnDemand>true</AllowStartOnDemand>',
    '    <Enabled>true</Enabled>',
    '    <Hidden>true</Hidden>',
    '    <RunOnlyIfIdle>false</RunOnlyIfIdle>',
    '    <WakeToRun>false</WakeToRun>',
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '    <Priority>7</Priority>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    `      <Command>"${exe}"</Command>`,
    `      <Arguments>${KEEPER_ARGS.join(' ')}</Arguments>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    '',
  ].join('\n');
}

export function schtasksPath(env = process.env) {
  return path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'schtasks.exe');
}

/** Run a command without a window and return its exit status and output. */
export function defaultRun(command, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024, ...options },
      (error, stdout, stderr) => {
        const status =
          error === null
            ? 0
            : typeof error.code === 'number'
              ? error.code
              : 1;
        resolve({
          status,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          ...(error && typeof error.code !== 'number' ? { error: error.message } : {}),
        });
      },
    );
  });
}

/** Create or replace the per-user keeper task. */
export async function registerKeeperTask({
  taskName = KEEPER_TASK_NAME,
  exePath,
  userId,
  run = defaultRun,
  tmpDir = nodeOs.tmpdir(),
  env = process.env,
  startBoundary,
} = {}) {
  if (typeof run !== 'function') throw new Error('A task runner is required.');
  const xml = buildKeeperTaskXml({
    taskName,
    exePath,
    userId,
    ...(startBoundary ? { startBoundary } : {}),
  });
  fs.mkdirSync(tmpDir, { recursive: true });
  const xmlPath = path.join(tmpDir, `myagent-keeper-${randomUUID()}.xml`);
  try {
    fs.writeFileSync(xmlPath, Buffer.from(`\ufeff${xml}`, 'utf16le'), { mode: 0o600 });
    const result = await run(schtasksPath(env), [
      '/Create',
      '/TN',
      taskName,
      '/XML',
      xmlPath,
      '/F',
    ]);
    if (!result || result.status !== 0) {
      const detail = result && result.stderr ? ` ${String(result.stderr).trim().slice(0, 200)}` : '';
      throw new Error(`The scheduled task could not be created.${detail}`);
    }
    return result;
  } finally {
    try {
      fs.rmSync(xmlPath, { force: true });
    } catch {
      // The temporary XML file is already gone.
    }
  }
}

/** Delete the per-user keeper task. A missing task is not an error. */
export async function removeKeeperTask({
  taskName = KEEPER_TASK_NAME,
  run = defaultRun,
  env = process.env,
} = {}) {
  if (typeof run !== 'function') throw new Error('A task runner is required.');
  const result = await run(schtasksPath(env), ['/Delete', '/TN', taskName, '/F']);
  return { removed: Boolean(result && result.status === 0), result };
}

/** True while the keeper task is still registered in Task Scheduler. */
export async function keeperTaskExists({
  taskName = KEEPER_TASK_NAME,
  run = defaultRun,
  env = process.env,
} = {}) {
  if (typeof run !== 'function') throw new Error('A task runner is required.');
  const result = await run(schtasksPath(env), ['/Query', '/TN', taskName]);
  return Boolean(result && result.status === 0);
}

/**
 * Turn the keeper and the Windows login entry on or off together.
 * In a test profile this never touches Windows login entries or tasks.
 */
export async function applyKeeperPreference({
  enabled,
  exePath,
  userId,
  taskName = KEEPER_TASK_NAME,
  run = defaultRun,
  login,
  env = process.env,
  testProfile = false,
} = {}) {
  if (typeof enabled !== 'boolean') throw new Error('Choose whether My Agent keeps running.');
  if (typeof login !== 'function') throw new Error('A login entry action is required.');
  if (testProfile) return { skipped: true, enabled };
  login(enabled);
  if (enabled) {
    await registerKeeperTask({ taskName, exePath, userId, run, env });
    if (!(await keeperTaskExists({ taskName, run, env }))) {
      throw new Error(
        'My Agent could not turn on “Keep My Agent running”. The scheduled task was not found after it was saved. Try again.',
      );
    }
  } else {
    const removal = await removeKeeperTask({ taskName, run, env });
    if (!removal.removed) {
      throw new Error(
        'My Agent could not turn off “Keep My Agent running”. The scheduled task is still there. Try again as the same Windows user.',
      );
    }
    if (await keeperTaskExists({ taskName, run, env })) {
      throw new Error(
        'My Agent could not turn off “Keep My Agent running”. The scheduled task is still there. Try again as the same Windows user.',
      );
    }
  }
  return { skipped: false, enabled };
}

/**
 * The Settings switch and installer path: apply the preference and clear the
 * owner's stop marker when it turns on.
 */
export async function applyKeeperSetup({
  enabled,
  exePath,
  userId,
  taskName = KEEPER_TASK_NAME,
  run = defaultRun,
  login,
  userData,
  env = process.env,
  testProfile = false,
  now = Date.now(),
} = {}) {
  if (testProfile) return { skipped: true, enabled };
  if (enabled && userData) {
    clearStopMarker(userData);
    const state = readKeeperState(userData);
    if (state.starts.length || state.pausedUntil) {
      writeKeeperState(userData, { ...state, starts: [], pausedUntil: 0 });
    }
  }
  return applyKeeperPreference({
    enabled,
    exePath,
    userId,
    taskName,
    run,
    login,
    env,
    testProfile,
    now,
  });
}

export default {
  KEEPER_TASK_NAME,
  decideKeeper,
  isKeeperStart,
  buildKeeperTaskXml,
  registerKeeperTask,
  removeKeeperTask,
  keeperTaskExists,
  applyKeeperPreference,
  applyKeeperSetup,
  previewKeeperDecision,
  keeperDecisionForProfile,
  normalStartKeeperBookkeeping,
};
