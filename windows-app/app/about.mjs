// About page data and the "Update now" action (TASK-2M, TASK-2P C).
// The nightly update writes update-result.json and update-progress.json into
// %APPDATA%\MyAgent. When the result file is older than the running automation
// container, the version is read from the container itself.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const UPDATE_TASK_NAME = 'My Agent nightly update';
export const UPDATE_CHECK_MISSING = 'The update check task is not set up on this PC.';
export const UPDATE_CHECK_FAILED = 'The update check could not be started.';
export const UPDATE_ALREADY_RUNNING = 'An update is already running.';
export const UPDATE_QUESTION = 'My Agent will restart. Now or tonight?';
const RUNNING_MS = 15 * 60 * 1000;

function cleanEnv(env) {
  return env && typeof env === 'object' ? env : {};
}

/** True only when there is a real data folder (or a test file override). */
function hasDataDir({ appData, testInstall = false, env = process.env } = {}) {
  const source = cleanEnv(env);
  if (
    testInstall &&
    typeof source.MY_AGENT_TEST_UPDATER_RESULT === 'string' &&
    source.MY_AGENT_TEST_UPDATER_RESULT.trim() !== ''
  ) {
    return true;
  }
  return typeof appData === 'string' && appData.trim() !== '';
}

/** Where the nightly update writes its last result for the app to show. */
export function updateResultPath({ appData, testInstall = false, env = process.env } = {}) {
  const source = cleanEnv(env);
  if (testInstall && typeof source.MY_AGENT_TEST_UPDATER_RESULT === 'string') {
    const override = source.MY_AGENT_TEST_UPDATER_RESULT.trim();
    if (override) return override;
  }
  return path.join(String(appData || ''), 'MyAgent', 'update-result.json');
}

/** The progress file that updater/update.ps1 writes beside update-result.json. */
export function updateProgressPath({ appData, testInstall = false, env = process.env } = {}) {
  const result = updateResultPath({ appData, testInstall, env });
  if (testInstall && typeof cleanEnv(env).MY_AGENT_TEST_UPDATER_PROGRESS === 'string') {
    const override = cleanEnv(env).MY_AGENT_TEST_UPDATER_PROGRESS.trim();
    if (override) return override;
  }
  return path.join(path.dirname(result), 'update-progress.json');
}

export function manualFlagPath({ appData, testInstall = false, env = process.env } = {}) {
  return path.join(path.dirname(updateResultPath({ appData, testInstall, env })), 'update-manual.flag');
}

export function restartChoicePath({ appData, testInstall = false, env = process.env } = {}) {
  return path.join(path.dirname(updateResultPath({ appData, testInstall, env })), 'update-restart-choice');
}

/** Read update-result.json. Damaged or missing data gives an empty result. */
export function readUpdateResult(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return {
      at: typeof parsed.at === 'string' ? parsed.at : null,
      automation: typeof parsed.n8n === 'string' ? parsed.n8n : '',
      newest: typeof parsed.n8nNewest === 'string' ? parsed.n8nNewest : '',
      result: typeof parsed.result === 'string' ? parsed.result : '',
    };
  } catch {
    return {};
  }
}

/** Read update-progress.json. Empty when absent or damaged. */
export function readProgress(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return {
      at: typeof parsed.at === 'string' ? parsed.at : null,
      step: typeof parsed.step === 'string' ? parsed.step : '',
      line: typeof parsed.line === 'string' ? parsed.line : '',
      done: parsed.done === true,
      question: typeof parsed.question === 'string' ? parsed.question : '',
      lines: Array.isArray(parsed.lines)
        ? parsed.lines.filter((entry) => typeof entry === 'string').slice(-12)
        : [],
    };
  } catch {
    return null;
  }
}

/** True when a progress file shows an update that is still running. */
export function progressIsRunning(progress, now = Date.now()) {
  if (!progress || progress.done) return false;
  const at = typeof progress.at === 'string' ? Date.parse(progress.at) : Number.NaN;
  if (!Number.isFinite(at)) return false;
  return now - at < RUNNING_MS;
}

/** Run a command without a window and return its exit status and output. */
export function defaultRun(command, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        windowsHide: true,
        timeout: 20_000,
        maxBuffer: 1024 * 1024,
        // In the packaged app process.execPath is the Electron program; this
        // lets a fake test tool run as a plain Node script.
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        ...options,
      },
      (error, stdout, stderr) => {
        const status = error === null ? 0 : typeof error.code === 'number' ? error.code : 1;
        resolve({
          status,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      },
    );
  });
}

function toolFor(env, name) {
  const source = cleanEnv(env);
  const fake = typeof source[name] === 'string' ? source[name].trim() : '';
  if (!fake) return null;
  if (/\.(?:mjs|cjs|js)$/i.test(fake)) return { command: process.execPath, baseArgs: [fake] };
  return { command: fake, baseArgs: [] };
}

export function dockerCommand(env = process.env) {
  return toolFor(env, 'MY_AGENT_TEST_DOCKER') ?? { command: 'docker', baseArgs: [] };
}

export function schtasksCommand(env = process.env) {
  const fake = toolFor(env, 'MY_AGENT_TEST_SCHTASKS');
  if (fake) return fake;
  const source = cleanEnv(env);
  const windows = source.SystemRoot || 'C:\\Windows';
  return { command: path.join(windows, 'System32', 'schtasks.exe'), baseArgs: [] };
}

function firstLine(text) {
  return (
    String(text || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) || ''
  );
}

/**
 * The version and start time of the running automation container
 * (compose project my-agent). Empty values when it is not running.
 * Test installs never call the real Docker unless a fake Docker is given.
 */
export async function runningAutomation({
  run = defaultRun,
  env = process.env,
  testInstall = false,
} = {}) {
  const source = cleanEnv(env);
  const fake =
    typeof source.MY_AGENT_TEST_DOCKER === 'string' && source.MY_AGENT_TEST_DOCKER.trim();
  if (testInstall && !fake) return { version: '', startedAt: null };
  if (typeof run !== 'function') return { version: '', startedAt: null };
  const docker = dockerCommand(source);
  const call = (args) => run(docker.command, [...docker.baseArgs, ...args]);
  const listed = await call([
    'ps',
    '--quiet',
    '--filter',
    'label=com.docker.compose.project=my-agent',
  ]);
  if (!listed || listed.status !== 0) return { version: '', startedAt: null };
  const id = firstLine(listed.stdout);
  if (!id) return { version: '', startedAt: null };
  const info = await call(['inspect', '--format', '{{.State.StartedAt}}|{{.Config.Image}}', id]);
  if (!info || info.status !== 0) return { version: '', startedAt: null };
  const line = firstLine(info.stdout);
  const split = line.indexOf('|');
  if (split < 0) return { version: '', startedAt: null };
  const startedAt = line.slice(0, split).trim();
  const image = line.slice(split + 1).trim();
  if (!image) return { version: '', startedAt };
  const labels = await call([
    'image',
    'inspect',
    '--format',
    '{{json .Config.Labels}}',
    image,
  ]);
  if (!labels || labels.status !== 0) return { version: '', startedAt };
  try {
    const parsed = JSON.parse(firstLine(labels.stdout));
    const version =
      parsed && typeof parsed === 'object' ? parsed['org.opencontainers.image.version'] : '';
    return { version: typeof version === 'string' ? version.trim() : '', startedAt };
  } catch {
    return { version: '', startedAt };
  }
}

/** True when the result file is absent or older than the container start. */
export function fileIsOlderThanContainer(fileAt, startedAt) {
  const fileTime = typeof fileAt === 'string' ? Date.parse(fileAt) : Number.NaN;
  if (!Number.isFinite(fileTime)) return true;
  const containerTime = typeof startedAt === 'string' ? Date.parse(startedAt) : Number.NaN;
  if (!Number.isFinite(containerTime)) return false;
  return fileTime < containerTime;
}

/** Data for Settings, About. */
export async function readAbout({
  myAgent = '',
  nod = '',
  appData = '',
  testInstall = false,
  env = process.env,
  run = defaultRun,
  now = Date.now(),
} = {}) {
  const file = updateResultPath({ appData, testInstall, env });
  const saved = readUpdateResult(file);
  let automation = saved.automation || '';
  const running = await runningAutomation({ run, env, testInstall });
  if (running.version && fileIsOlderThanContainer(saved.at, running.startedAt)) {
    automation = running.version;
  }
  const progress = readProgress(updateProgressPath({ appData, testInstall, env }));
  const updateRunning = progressIsRunning(progress, now);
  return {
    myAgent,
    nod,
    automation,
    newestAutomation: saved.newest || '',
    lastLook: saved.at || null,
    lastResult: saved.result || '',
    progress: updateRunning ? progress : null,
    updateRunning,
  };
}

/**
 * Start the scheduled task "My Agent nightly update". Only this fixed task
 * name is used, with no extra arguments. A second press while it runs does
 * nothing and says so.
 */
export async function startUpdateCheck({
  appData = '',
  testInstall = false,
  env = process.env,
  run = defaultRun,
  now = Date.now(),
} = {}) {
  const source = cleanEnv(env);
  const fake =
    typeof source.MY_AGENT_TEST_SCHTASKS === 'string' && source.MY_AGENT_TEST_SCHTASKS.trim();
  if (testInstall && !fake) return { ok: false, missing: true, message: UPDATE_CHECK_MISSING };
  if (typeof run !== 'function') return { ok: false, message: UPDATE_CHECK_FAILED };
  const progress = readProgress(updateProgressPath({ appData, testInstall, env }));
  if (progressIsRunning(progress, now)) {
    return { ok: false, running: true, message: UPDATE_ALREADY_RUNNING };
  }
  const task = schtasksCommand(source);
  const call = (args) => run(task.command, [...task.baseArgs, ...args]);
  const found = await call(['/Query', '/TN', UPDATE_TASK_NAME]);
  if (!found || found.status !== 0) {
    return { ok: false, missing: true, message: UPDATE_CHECK_MISSING };
  }
  // A start by hand is marked, so a ready My Agent update asks "Now or tonight?"
  // instead of waiting for the night's idle time. Never write into the current
  // folder when no data folder is known.
  let flagged = false;
  if (hasDataDir({ appData, testInstall, env })) {
    try {
      const flag = manualFlagPath({ appData, testInstall, env });
      fs.mkdirSync(path.dirname(flag), { recursive: true });
      fs.writeFileSync(flag, '1\n', 'utf8');
      flagged = true;
    } catch {
      // Without the marker the update still runs like the nightly one.
    }
  }
  const started = await call(['/Run', '/TN', UPDATE_TASK_NAME]);
  if (!started || started.status !== 0) {
    if (flagged) {
      try {
        fs.rmSync(manualFlagPath({ appData, testInstall, env }), { force: true });
      } catch {}
    }
    return { ok: false, message: UPDATE_CHECK_FAILED };
  }
  return { ok: true };
}

/** Answer the restart question of a My Agent update started by hand. */
export function restartChoice(value, { appData = '', testInstall = false, env = process.env } = {}) {
  if (value !== 'now' && value !== 'tonight') {
    return { ok: false, message: 'Choose Now or Tonight.' };
  }
  if (!hasDataDir({ appData, testInstall, env })) {
    return { ok: false, message: 'The update could not be answered.' };
  }
  try {
    const file = restartChoicePath({ appData, testInstall, env });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${value}\n`, 'utf8');
    return { ok: true, choice: value };
  } catch {
    return { ok: false, message: 'The update could not be answered.' };
  }
}

export default {
  UPDATE_TASK_NAME,
  UPDATE_CHECK_MISSING,
  UPDATE_CHECK_FAILED,
  UPDATE_ALREADY_RUNNING,
  UPDATE_QUESTION,
  updateResultPath,
  updateProgressPath,
  manualFlagPath,
  restartChoicePath,
  readUpdateResult,
  readProgress,
  progressIsRunning,
  runningAutomation,
  fileIsOlderThanContainer,
  readAbout,
  startUpdateCheck,
  restartChoice,
};
