// The real single-instance path in a test profile: the packaged app copy has
// nodBuild.testProfile = true and its data folder is a temporary test profile.
// A keeper run with the owner stop marker exits at once without a window. A
// keeper run while the app is running hands over to the running app and exits
// within a second or so without opening a window or touching the keeper state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import nodeOs from 'node:os';
import path from 'node:path';
import { nodDir } from './helpers.mjs';

const packaged = path.join(nodDir(), 'dist', 'windows', 'My Agent-win32-x64');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 15_000, pollMs = 100) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await predicate()) return true;
    await sleep(pollMs);
  }
  return Boolean(await predicate());
}

function linkTree(source, target, filter = () => true) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (!filter(from, entry)) continue;
    if (entry.isDirectory()) {
      linkTree(from, to, filter);
    } else if (entry.isFile()) {
      try {
        fs.linkSync(from, to);
      } catch (error) {
        if (error.code !== 'EXDEV' && error.code !== 'EPERM') throw error;
        fs.copyFileSync(from, to);
      }
    }
  }
}

function makeTestAppCopy(base) {
  if (!fs.existsSync(path.join(packaged, 'My Agent.exe'))) {
    throw new Error('Run "node build.mjs" first; the packaged app is missing.');
  }
  const target = path.join(base, 'app');
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(packaged, { withFileTypes: true })) {
    if (entry.name === 'resources') continue;
    const from = path.join(packaged, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) linkTree(from, to);
    else if (entry.isFile()) {
      try {
        fs.linkSync(from, to);
      } catch {
        fs.copyFileSync(from, to);
      }
    }
  }
  const resources = path.join(target, 'resources');
  fs.mkdirSync(resources, { recursive: true });
  // The app files and the engine source that the main process reads before the
  // single-instance check are enough for these keeper paths.
  linkTree(path.join(packaged, 'resources', 'app'), path.join(resources, 'app'));
  const configurationPath = path.join(resources, 'app', 'package.json');
  const configuration = JSON.parse(fs.readFileSync(configurationPath, 'utf8'));
  configuration.nodBuild = { ...(configuration.nodBuild || {}), testProfile: true };
  // Do not write through the hard link into the packaged app's package.json.
  fs.rmSync(configurationPath, { force: true });
  fs.writeFileSync(configurationPath, JSON.stringify(configuration, null, 2));
  linkTree(
    path.join(packaged, 'resources', 'engine', 'src'),
    path.join(resources, 'engine', 'src'),
  );
  return { directory: target, executable: path.join(target, 'My Agent.exe') };
}

function startApp(executable, args, profile, cwd) {
  const child = spawn(executable, args, {
    cwd,
    env: {
      ...process.env,
      NOD_DESKTOP_USER_DATA: profile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let output = '';
  child.stdout?.on('data', (chunk) => {
    output += chunk.toString();
  });
  child.stderr?.on('data', (chunk) => {
    output += chunk.toString();
  });
  return {
    child,
    output: () => output,
    exited: new Promise((resolve) => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
    }),
  };
}

function killTree(pid) {
  if (!pid) return;
  spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
    windowsHide: true,
    stdio: 'ignore',
  });
}

function removeDir(directory) {
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}

test('keeper exits at once in a test profile when the owner stop marker exists', { timeout: 90_000 }, async () => {
  const base = fs.mkdtempSync(path.join(nodeOs.tmpdir(), 'myagent-keeper-marker-'));
  try {
    const app = makeTestAppCopy(base);
    const profile = path.join(base, 'profile');
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(
      path.join(profile, 'keeper-off.json'),
      JSON.stringify({ version: 1, reason: 'quit', at: Date.now() }),
    );
    const started = Date.now();
    const processInfo = startApp(app.executable, ['--background', '--keeper'], profile, app.directory);
    const result = await Promise.race([
      processInfo.exited,
      sleep(15_000).then(() => null),
    ]);
    const elapsed = Date.now() - started;
    if (result === null) {
      killTree(processInfo.child.pid);
      assert.fail(`the keeper run did not end: ${processInfo.output()}`);
    }
    assert.equal(result.code, 0, processInfo.output());
    assert.ok(elapsed < 6000, `the keeper run ended in ${elapsed} ms`);
    assert.equal(
      fs.existsSync(path.join(profile, 'keeper-off.json')),
      true,
      'the owner stop marker stays in place',
    );
    const stateFile = path.join(profile, 'keeper-state.json');
    if (fs.existsSync(stateFile)) {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      assert.deepEqual(state.starts, [], 'the keeper did not record a launch');
    }
  } finally {
    removeDir(base);
  }
});

test('a normal start clears the owner stop marker in a test profile', { timeout: 90_000 }, async () => {
  const base = fs.mkdtempSync(path.join(nodeOs.tmpdir(), 'myagent-normal-start-'));
  let running = null;
  try {
    const app = makeTestAppCopy(base);
    const profile = path.join(base, 'profile');
    fs.mkdirSync(profile, { recursive: true });
    const marker = path.join(profile, 'keeper-off.json');
    fs.writeFileSync(marker, JSON.stringify({ version: 1, reason: 'quit', at: Date.now() }));
    running = startApp(app.executable, [], profile, app.directory);
    const cleared = await waitFor(() => !fs.existsSync(marker), 25_000);
    assert.equal(cleared, true, `the normal start did not clear the marker: ${running.output()}`);
    assert.equal(running.child.exitCode, null, 'the normal start stays on');
  } finally {
    if (running?.child?.pid) killTree(running.child.pid);
    await sleep(500);
    try {
      removeDir(base);
    } catch {
      // A locked file can stay in the temporary folder for a moment.
    }
  }
});

test('a keeper run with the stop marker does not block the normal start at sign-in', { timeout: 90_000 }, async () => {
  const base = fs.mkdtempSync(path.join(nodeOs.tmpdir(), 'myagent-signin-'));
  let keeper = null;
  let normal = null;
  try {
    const app = makeTestAppCopy(base);
    const profile = path.join(base, 'profile');
    fs.mkdirSync(profile, { recursive: true });
    const marker = path.join(profile, 'keeper-off.json');
    fs.writeFileSync(marker, JSON.stringify({ version: 1, reason: 'quit', at: Date.now() }));
    keeper = startApp(app.executable, ['--background', '--keeper'], profile, app.directory);
    normal = startApp(app.executable, ['--background'], profile, app.directory);
    const keeperExited = await Promise.race([keeper.exited, sleep(15_000).then(() => null)]);
    if (keeperExited === null) {
      killTree(keeper.child.pid);
      assert.fail(`the keeper run did not end: ${keeper.output()}`);
    }
    assert.equal(keeperExited.code, 0, keeper.output());
    const cleared = await waitFor(() => !fs.existsSync(marker), 25_000);
    assert.equal(cleared, true, `the normal start did not clear the marker: ${normal.output()}`);
    const stayed = await waitFor(() => normal.child.exitCode === null, 5_000);
    assert.equal(stayed, true, `no app stayed after sign-in: ${normal.output()}`);
    if (normal.child.exitCode !== null) assert.fail('the normal start exited at sign-in');
  } finally {
    if (keeper?.child?.pid) killTree(keeper.child.pid);
    if (normal?.child?.pid) killTree(normal.child.pid);
    await sleep(500);
    try {
      removeDir(base);
    } catch {
      // A locked file can stay in the temporary folder for a moment.
    }
  }
});

test('keeper hands over to the running app in a test profile and exits within a second or so', { timeout: 90_000 }, async () => {
  const base = fs.mkdtempSync(path.join(nodeOs.tmpdir(), 'myagent-keeper-running-'));
  let first = null;
  try {
    const app = makeTestAppCopy(base);
    const profile = path.join(base, 'profile');
    fs.mkdirSync(profile, { recursive: true });
    first = startApp(app.executable, [], profile, app.directory);
    // The log line is written after the app is ready and holds the single-instance lock.
    const lockReady = await waitFor(
      () => fs.existsSync(path.join(profile, 'profiles', 'local', 'logs', 'startup.log')),
      20_000,
    );
    assert.equal(lockReady, true, `the first app instance did not start: ${first.output()}`);
    // Let the running app finish opening its setup window and settle.
    await sleep(1500);

    const started = Date.now();
    const second = startApp(app.executable, ['--background', '--keeper'], profile, app.directory);
    const result = await Promise.race([second.exited, sleep(15_000).then(() => null)]);
    const elapsed = Date.now() - started;
    if (result === null) {
      killTree(second.child.pid);
      assert.fail(`the second keeper run did not end: ${second.output()}`);
    }
    assert.equal(result.code, 0, second.output());
    assert.ok(elapsed < 5000, `the second keeper run ended in ${elapsed} ms`);
    assert.equal(first.child.exitCode, null, 'the running app stays on');
    const stateFile = path.join(profile, 'keeper-state.json');
    assert.equal(
      fs.existsSync(stateFile),
      false,
      'the second run does nothing and writes no keeper launch state',
    );
  } finally {
    if (first?.child?.pid) killTree(first.child.pid);
    await sleep(500);
    try {
      removeDir(base);
    } catch {
      // A locked file can stay in the temporary folder for a moment.
    }
  }
});
