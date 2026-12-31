// The start flags that must end by themselves: --register-keeper and
// --unregister-keeper (and --quit when no other instance runs). The real
// packaged app is used in a test-profile copy, so no login entry or scheduled
// task is touched. The old code awaited app.whenReady() at top level in the
// maintenance branch and never ended; this test fails then.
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

function linkTree(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) {
      linkTree(from, to);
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

for (const flag of ['--register-keeper', '--unregister-keeper']) {
  test(`the real app ends by itself with 0 within 10 s for ${flag}`, { timeout: 90_000 }, async () => {
    const base = fs.mkdtempSync(path.join(nodeOs.tmpdir(), 'myagent-maintenance-'));
    let running = null;
    try {
      const app = makeTestAppCopy(base);
      const profile = path.join(base, 'profile');
      fs.mkdirSync(profile, { recursive: true });
      const started = Date.now();
      running = startApp(app.executable, [flag], profile, app.directory);
      const result = await Promise.race([running.exited, sleep(10_000).then(() => null)]);
      const elapsed = Date.now() - started;
      if (result === null) {
        killTree(running.child.pid);
        assert.fail(`the ${flag} run did not end within 10 s: ${running.output()}`);
      }
      assert.equal(result.code, 0, `${flag}: ${running.output()}`);
      assert.ok(elapsed < 10_000, `${flag} took ${elapsed} ms`);
      assert.equal(
        fs.existsSync(path.join(profile, 'logs', 'startup.log')),
        false,
        `${flag} must not start the app`,
      );
    } finally {
      if (running?.child?.pid) killTree(running.child.pid);
      await sleep(300);
      try {
        removeDir(base);
      } catch {
        // A locked file can stay in the temporary folder for a moment.
      }
    }
  });
}

test('the real app ends by itself with 0 within 10 s for --quit when no other instance runs', { timeout: 90_000 }, async () => {
  const base = fs.mkdtempSync(path.join(nodeOs.tmpdir(), 'myagent-quit-flag-'));
  let running = null;
  try {
    const app = makeTestAppCopy(base);
    const profile = path.join(base, 'profile');
    fs.mkdirSync(profile, { recursive: true });
    const started = Date.now();
    running = startApp(app.executable, ['--quit'], profile, app.directory);
    const result = await Promise.race([running.exited, sleep(10_000).then(() => null)]);
    const elapsed = Date.now() - started;
    if (result === null) {
      killTree(running.child.pid);
      assert.fail(`the --quit run did not end within 10 s: ${running.output()}`);
    }
    assert.equal(result.code, 0, `--quit: ${running.output()}`);
    assert.ok(elapsed < 10_000, `--quit took ${elapsed} ms`);
    assert.equal(
      fs.existsSync(path.join(profile, 'keeper-off.json')),
      true,
      '--quit wrote the keeper stop marker',
    );
  } finally {
    if (running?.child?.pid) killTree(running.child.pid);
    await sleep(300);
    try {
      removeDir(base);
    } catch {
      // A locked file can stay in the temporary folder for a moment.
    }
  }
});
