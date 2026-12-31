// The nightly updater (updater/update.ps1) with fake docker, a fake node and a
// test folder only. It checks:
// - n8n: a new image is pulled, the data volume copied first, the new image
//   started and /healthz/readiness checked; the result line is written;
// - n8n: an image that does not answer is rolled back and pinned;
// - Nod: a newer release tag is built in a folder of its own, checked, tested,
//   and installed silently; the last installer is kept; no install when the
//   check fails or the assistant is working.
// No real Docker container or image (only fakes), no real installation and no
// scheduled task is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import nodeOs from 'node:os';
import path from 'node:path';

const appRoot = path.resolve(import.meta.dirname, '..', '..');
const updateScript = path.join(appRoot, 'updater', 'update.ps1');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(nodeOs.tmpdir(), prefix));
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 120_000, ...options });
  if (result.error) throw result.error;
  return result;
}

function git(cwd, args) {
  const result = run('git', ['-C', cwd, ...args]);
  assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stdout}\n${result.stderr}`);
}

// A fake docker: records every call and answers from the files in its folder.
const FAKE_DOCKER = `const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.FAKE_DOCKER_DIR;
const args = process.argv.slice(2);
const callsFile = path.join(dir, 'calls.json');
let calls = [];
try { calls = JSON.parse(fs.readFileSync(callsFile, 'utf8')); } catch {}
calls.push({ args, env: { N8N_IMAGE: process.env.N8N_IMAGE || '' } });
fs.writeFileSync(callsFile, JSON.stringify(calls, null, 2));
const read = (name, fallback) => { try { return fs.readFileSync(path.join(dir, name), 'utf8').trim(); } catch { return fallback; } };
const joined = args.join(' ');
if (args[0] === 'compose' && joined.includes('ps --quiet n8n')) {
  process.stdout.write(read('container', 'n8n-container-1'));
  process.exit(0);
}
if (args[0] === 'inspect' && args.includes('{{.Image}}')) {
  process.stdout.write(read('current-image', 'sha256:old'));
  process.exit(0);
}
if (args[0] === 'compose' && joined.includes('pull --quiet')) {
  fs.writeFileSync(path.join(dir, 'pulled'), '1');
  process.exit(0);
}
if (args[0] === 'image' && args.includes('{{.Id}}')) {
  process.stdout.write(read('latest-image', 'sha256:new'));
  process.exit(0);
}
if (args[0] === 'image' && joined.includes('{{json .Config.Labels}}')) {
  const pinned = String(args[args.length - 1]).includes('previous');
  const pulled = fs.existsSync(path.join(dir, 'pulled'));
  const fallback = pinned ? 'previous-version' : (pulled ? 'new-version' : 'version');
  process.stdout.write(JSON.stringify({ 'org.opencontainers.image.version': read(fallback, read('version', '1.2.3')).trim() }));
  process.exit(0);
}
if (args[0] === 'volume' && args[1] === 'ls') {
  process.stdout.write(read('volumes', 'my-agent_n8n_data'));
  process.exit(0);
}
if (args[0] === 'run' && joined.includes('node:sqlite')) {
  // TASK-2P C5: data counts of the present volume and of the trial copy.
  const trial = joined.includes('trial_');
  process.stdout.write(read(trial ? 'counts-trial' : 'counts-old', '{"workflows":2,"credentials":1,"tables":8}') + '\\n');
  process.exit(0);
}
if (joined.includes(' up --detach')) {
  const pinned = process.env.N8N_IMAGE && process.env.N8N_IMAGE.includes('previous');
  fs.writeFileSync(path.join(dir, 'health.txt'), pinned ? 'ok' : read('new-health', 'ok'));
  process.exit(0);
}
if (args[0] === 'tag' || args[0] === 'stop') {
  process.exit(0);
}
process.exit(0);
`;

// A fake node: logs its calls and acts by the files in its folder.
const FAKE_NODE = `const fs = require('node:fs');
const path = require('node:path');
const dir = process.env.FAKE_NODE_DIR;
const args = process.argv.slice(2);
const callsFile = path.join(dir, 'calls.json');
let calls = [];
try { calls = JSON.parse(fs.readFileSync(callsFile, 'utf8')); } catch {}
calls.push({ args, cwd: process.cwd(), workDir: process.env.MY_AGENT_WORK_DIR || '' });
fs.writeFileSync(callsFile, JSON.stringify(calls, null, 2));
const read = (name, fallback) => { try { return fs.readFileSync(path.join(dir, name), 'utf8').trim(); } catch { return fallback; } };
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : ''; };
if (args[0] === 'build.mjs') {
  const code = Number(read('build-code', '0'));
  if (code === 0) {
    const dist = value('--dist');
    const work = value('--work');
    fs.mkdirSync(dist, { recursive: true });
    fs.writeFileSync(path.join(dist, 'My-Agent-Setup.exe'), 'setup-' + value('--tag'));
    fs.writeFileSync(path.join(dist, 'SHA256SUMS'), 'sums');
    fs.mkdirSync(path.join(work, 'nod'), { recursive: true });
    fs.writeFileSync(path.join(work, 'nod', 'built.txt'), value('--tag'));
    fs.writeFileSync(path.join(dir, 'build-work.txt'), work);
  }
  process.exit(code);
}
if (args[0] === 'check.mjs') process.exit(Number(read('check-code', '0')));
if (args[0] === '--test') process.exit(Number(read('test-code', '0')));
if (args.includes('/S')) {
  const installDir = process.env.FAKE_INSTALL_DIR;
  const version = read('install-version', '');
  if (version) {
    fs.mkdirSync(path.join(installDir, 'resources', 'app'), { recursive: true });
    fs.writeFileSync(path.join(installDir, 'resources', 'app', 'package.json'), JSON.stringify({ version }));
  }
  process.exit(Number(read('install-code', '0')));
}
process.exit(0);
`;

function writeCmd(dir, name, scriptPath) {
  const body = `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`;
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  return file;
}

function setupFakes(base) {
  const dockerDir = path.join(base, 'docker-dir');
  const nodeDir = path.join(base, 'node-dir');
  const binDir = path.join(base, 'bin');
  fs.mkdirSync(dockerDir, { recursive: true });
  fs.mkdirSync(nodeDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  const dockerScript = path.join(base, 'fake-docker.cjs');
  const nodeScript = path.join(base, 'fake-node.cjs');
  fs.writeFileSync(dockerScript, FAKE_DOCKER);
  fs.writeFileSync(nodeScript, FAKE_NODE);
  return {
    dockerDir,
    nodeDir,
    docker: writeCmd(binDir, 'fake-docker.cmd', dockerScript),
    node: writeCmd(binDir, 'fake-node.cmd', nodeScript),
  };
}

function startHealthServer(stateFile, initial) {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      let status = initial;
      try {
        status = fs.readFileSync(stateFile, 'utf8').trim() || initial;
      } catch {}
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ status }));
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          }),
      });
    });
  });
}

function startUpdaterScript(base) {
  const updaterDir = path.join(base, 'updater');
  fs.mkdirSync(updaterDir, { recursive: true });
  fs.copyFileSync(updateScript, path.join(updaterDir, 'update.ps1'));
  return updaterDir;
}

function makeProject(base) {
  const projectDir = path.join(base, 'windows-app');
  fs.mkdirSync(path.join(projectDir, 'app', 'tests'), { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'build.mjs'), '// fake\n');
  fs.writeFileSync(path.join(projectDir, 'check.mjs'), '// fake\n');
  fs.writeFileSync(path.join(projectDir, 'app', 'tests', 'one.test.mjs'), '// fake\n');
  fs.writeFileSync(path.join(projectDir, 'app', 'tests', 'two.test.mjs'), '// fake\n');
  return projectDir;
}

function makeInstalled(base, version) {
  const installDir = path.join(base, 'install');
  fs.mkdirSync(path.join(installDir, 'resources', 'app'), { recursive: true });
  fs.writeFileSync(
    path.join(installDir, 'resources', 'app', 'package.json'),
    JSON.stringify({ version }),
  );
  return installDir;
}

function makeNodSource(base, tags) {
  const source = path.join(base, 'nod');
  fs.mkdirSync(source, { recursive: true });
  git(source, ['init', '--quiet']);
  git(source, ['config', 'user.email', 'test@example.com']);
  git(source, ['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(source, 'file.txt'), 'x\n');
  git(source, ['add', 'file.txt']);
  git(source, ['commit', '--quiet', '-m', 'base']);
  for (const tag of tags) git(source, ['tag', tag]);
  git(source, ['remote', 'add', 'origin', source]);
  return source;
}

// Runs asynchronously so the test's health server can answer while PowerShell waits.
function runUpdater(base, updaterDir, extraArgs, env) {
  const args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.join(updaterDir, 'update.ps1'),
    ...extraArgs,
  ];
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', args, {
      cwd: base,
      env: {
        ...process.env,
        FAKE_DOCKER_DIR: path.join(base, 'docker-dir'),
        FAKE_NODE_DIR: path.join(base, 'node-dir'),
        FAKE_INSTALL_DIR: path.join(base, 'install'),
        ...env,
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    const timer = setTimeout(() => {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    }, 90_000);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr });
    });
  });
}

function lastResult(updaterDir) {
  const text = fs.readFileSync(path.join(updaterDir, 'last-result.json'), 'utf8');
  assert.equal(text.trim().split(/\r?\n/).length, 1, 'last-result.json must be one plain line');
  return JSON.parse(text);
}

test('the updater is plain ASCII and writes one plain result line', () => {
  const text = fs.readFileSync(updateScript, 'utf8');
  assert.equal(/[^\x00-\x7F]/.test(text), false, 'update.ps1 must be plain ASCII');
});

test('n8n: a new image is backed up first, started, health checked; Nod stays when no newer tag', { timeout: 120_000 }, async () => {
  const base = tempDir('myagent-updater-n8n-');
  const health = await startHealthServer(path.join(base, 'docker-dir', 'health.txt'), 'ok');
  try {
    const fakes = setupFakes(base);
    fs.writeFileSync(path.join(fakes.dockerDir, 'new-health'), 'ok');
    const updaterDir = startUpdaterScript(base);
    const projectDir = makeProject(base);
    const installDir = makeInstalled(base, '0.11.4');
    const nodSource = makeNodSource(base, ['nod-v0.11.4', 'nod-v0.10.2']);
    const compose = path.join(base, 'n8n-compose.yml');
    fs.writeFileSync(compose, 'services: {}\n');
    fs.writeFileSync(path.join(fakes.dockerDir, 'current-image'), 'sha256:old');
    fs.writeFileSync(path.join(fakes.dockerDir, 'latest-image'), 'sha256:new');
    fs.writeFileSync(path.join(fakes.dockerDir, 'version'), '1.42.0');

    const result = await runUpdater(
      base,
      updaterDir,
      [
        '-ProjectDir', projectDir,
        '-NodSource', nodSource,
        '-InstallDir', installDir,
        '-N8nCompose', compose,
        '-Docker', fakes.docker,
        '-Node', fakes.node,
        '-N8nPort', String(health.port),
        '-N8nWaitSeconds', '5',
        '-UserDataDir', path.join(base, 'userdata'),
        '-AssistantProcess', 'MyAgentNeverRuns',
      ],
      {},
    );
    assert.equal(result.status, 0, `updater failed: ${result.stdout}\n${result.stderr}`);
    const calls = JSON.parse(fs.readFileSync(path.join(fakes.dockerDir, 'calls.json'), 'utf8')).map(
      (call) => call.args.join(' '),
    );
    const index = (text) => calls.findIndex((line) => line.includes(text));
    assert.ok(index('compose --file') >= 0, 'n8n compose was not used');
    assert.ok(index('pull --quiet') >= 0, 'n8n was not pulled');
    assert.ok(index('tag sha256:old n8nio/n8n:my-agent-previous') >= 0, 'old image was not kept');
    assert.ok(index('compose --file') >= 0 && index(' down') >= 0, 'n8n was not stopped');
    assert.ok(index('volume ls --quiet --filter label=com.docker.compose.project=my-agent') >= 0, 'n8n volumes were not listed');
    assert.ok(index('run --rm --network none --volume my-agent_n8n_data:/from:ro --volume my-agent-backup_n8n_data:/to') >= 0, `n8n data volume was not copied first: ${JSON.stringify(calls)}`);
    assert.ok(index(' up --detach') >= 0, 'new n8n was not started');
    const down = calls.findIndex((line) => line.includes(' down'));
    const backup = calls.findIndex((line) => line.includes('my-agent-backup_n8n_data:/to'));
    const up = calls.findIndex((line) => line.includes(' up --detach'));
    assert.ok(down < backup && backup < up, 'order must be: down, copy data volume, start new');
    assert.equal(
      calls.some((line) => /compose.*my-agent\s/.test(line) && !line.includes('my-agent-nod')),
      true,
    );
    const written = lastResult(updaterDir);
    assert.equal(written.n8n, '1.42.0', JSON.stringify(written) + '\nSTDOUT: ' + result.stdout + '\nSTDERR: ' + result.stderr);
    assert.match(written.result, /n8n 1\.42\.0 was updated/);
    assert.match(written.result, /Nod 0\.11\.4 is current/);
    assert.ok(Date.parse(written.at) > 0, 'at must be a time');
    const nodeCallsFile = path.join(fakes.nodeDir, 'calls.json');
    const nodeCalls = fs.existsSync(nodeCallsFile)
      ? JSON.parse(fs.readFileSync(nodeCallsFile, 'utf8'))
      : [];
    assert.equal(nodeCalls.length, 0, 'nod was built although no newer tag exists');
  } finally {
    await health.close();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('n8n: an image that does not answer is rolled back and pinned', { timeout: 120_000 }, async () => {
  const base = tempDir('myagent-updater-n8n-bad-');
  const health = await startHealthServer(path.join(base, 'docker-dir', 'health.txt'), 'error');
  try {
    const fakes = setupFakes(base);
    fs.writeFileSync(path.join(fakes.dockerDir, 'new-health'), 'error');
    const updaterDir = startUpdaterScript(base);
    const projectDir = makeProject(base);
    const installDir = makeInstalled(base, '0.11.4');
    const nodSource = makeNodSource(base, ['nod-v0.11.4']);
    const compose = path.join(base, 'n8n-compose.yml');
    fs.writeFileSync(compose, 'services: {}\n');
    fs.writeFileSync(path.join(fakes.dockerDir, 'current-image'), 'sha256:old');
    fs.writeFileSync(path.join(fakes.dockerDir, 'latest-image'), 'sha256:new');
    fs.writeFileSync(path.join(fakes.dockerDir, 'version'), '1.42.0');
    fs.writeFileSync(path.join(fakes.dockerDir, 'previous-version'), '1.40.0');

    const result = await runUpdater(
      base,
      updaterDir,
      [
        '-ProjectDir', projectDir,
        '-NodSource', nodSource,
        '-InstallDir', installDir,
        '-N8nCompose', compose,
        '-Docker', fakes.docker,
        '-Node', fakes.node,
        '-N8nPort', String(health.port),
        '-N8nWaitSeconds', '2',
        '-UserDataDir', path.join(base, 'userdata'),
        '-AssistantProcess', 'MyAgentNeverRuns',
      ],
      {},
    );
    assert.equal(result.status, 0, `updater failed: ${result.stdout}\n${result.stderr}`);
    // TASK-2P C4: n8n.pinned holds only the image that failed, so a later, different image is tried again.
    assert.equal(fs.readFileSync(path.join(base, 'n8n.pinned'), 'utf8').trim(), 'sha256:new');
    const calls = JSON.parse(fs.readFileSync(path.join(fakes.dockerDir, 'calls.json'), 'utf8'));
    const restore = calls.find((call) =>
      call.args.join(' ').includes('my-agent_n8n_data:/to'),
    );
    assert.ok(restore, `the data volume was not restored on rollback: ${JSON.stringify(calls.map((call) => call.args.join(' ')))}`);
    const upCalls = calls.filter((call) => call.args.join(' ').includes(' up --detach'));
    assert.ok(upCalls.length >= 2, 'the old n8n was not started again');
    assert.equal(upCalls[upCalls.length - 1].env.N8N_IMAGE, 'n8nio/n8n:my-agent-previous');
    const written = lastResult(updaterDir);
    assert.match(written.result, /old n8n is running again and pinned/);
    assert.match(written.result, /An n8n update failed/);
    assert.match(written.result, /n8n 1\.40\.0 runs/);
    assert.equal(written.n8n, '1.40.0');
    const progress = JSON.parse(fs.readFileSync(path.join(base, 'userdata', 'update-progress.json'), 'utf8'));
    assert.equal(progress.done, true, 'the progress file must end as done');
    assert.match(progress.line, /n8n 1\.40\.0/);
  } finally {
    await health.close();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Nod: a newer tag is built in its own folder, checked, tested and installed silently; the last installer is kept', { timeout: 120_000 }, async () => {
  const base = tempDir('myagent-updater-nod-');
  try {
    const fakes = setupFakes(base);
    const updaterDir = startUpdaterScript(base);
    const projectDir = makeProject(base);
    const installDir = makeInstalled(base, '0.11.4');
    const nodSource = makeNodSource(base, ['nod-v0.11.4', 'nod-v0.12.0', 'nod-v0.9.0']);
    fs.writeFileSync(path.join(fakes.nodeDir, 'install-version'), '0.12.0');

    const result = await runUpdater(
      base,
      updaterDir,
      [
        '-ProjectDir', projectDir,
        '-NodSource', nodSource,
        '-InstallDir', installDir,
        '-N8nCompose', path.join(base, 'no-n8n.yml'),
        '-Docker', fakes.docker,
        '-Node', fakes.node,
        '-Installer', fakes.node,
        '-SkipN8n',
        '-UserDataDir', path.join(base, 'userdata'),
        '-AssistantProcess', 'MyAgentNeverRuns',
      ],
      {},
    );
    assert.equal(result.status, 0, `updater failed: ${result.stdout}\n${result.stderr}`);
    const calls = JSON.parse(fs.readFileSync(path.join(fakes.nodeDir, 'calls.json'), 'utf8'));
    const build = calls.find((call) => call.args[0] === 'build.mjs');
    assert.ok(build, 'build.mjs was not called');
    assert.ok(build.args.includes('--tag') && build.args.includes('nod-v0.12.0'), 'the tag was not passed');
    const work = build.args[build.args.indexOf('--work') + 1];
    const dist = build.args[build.args.indexOf('--dist') + 1];
    assert.ok(work && dist, 'build.mjs needs its own work and dist folders');
    assert.ok(
      !path.resolve(work).startsWith(path.resolve(projectDir)),
      'the build did not run in its own folder',
    );
    assert.ok(!fs.existsSync(path.dirname(work)), 'the build folder was not cleaned up after the install');
    const check = calls.find((call) => call.args[0] === 'check.mjs');
    assert.ok(check && check.args.includes('--work') && check.args.includes(work), 'check.mjs was not run on the new build');
    const tests = calls.find((call) => call.args[0] === '--test');
    assert.ok(tests, 'the app tests were not run');
    assert.equal(tests.workDir, work, 'the tests did not use the new build folder');
    assert.ok(tests.args.filter((arg) => arg.endsWith('.test.mjs')).length === 2, 'not all app tests were given');
    const install = calls.find((call) => call.args.includes('/S'));
    assert.ok(install, 'the installer was not run silently');
    const written = lastResult(updaterDir);
    assert.equal(written.nod, '0.12.0');
    assert.equal(written.myAgent, '0.12.0');
    assert.match(written.result, /Nod 0\.12\.0 is installed/);
    const kept = path.join(updaterDir, 'last-installer');
    assert.equal(fs.readFileSync(path.join(kept, 'My-Agent-Setup.exe'), 'utf8'), 'setup-nod-v0.12.0');
    assert.ok(fs.existsSync(path.join(kept, 'SHA256SUMS')));
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Nod: a failed check keeps the running version; a working assistant waits; the result line says so', { timeout: 120_000 }, async () => {
  const base = tempDir('myagent-updater-nod-fail-');
  try {
    const fakes = setupFakes(base);
    const updaterDir = startUpdaterScript(base);
    const projectDir = makeProject(base);
    const installDir = makeInstalled(base, '0.11.4');
    const nodSource = makeNodSource(base, ['nod-v0.11.4', 'nod-v0.12.0']);
    fs.writeFileSync(path.join(fakes.nodeDir, 'check-code'), '1');
    const args = [
      '-ProjectDir', projectDir,
      '-NodSource', nodSource,
      '-InstallDir', installDir,
      '-N8nCompose', path.join(base, 'no-n8n.yml'),
      '-Docker', fakes.docker,
      '-Node', fakes.node,
      '-Installer', fakes.node,
      '-SkipN8n',
      '-UserDataDir', path.join(base, 'userdata'),
      '-AssistantProcess', 'MyAgentNeverRuns',
    ];
    const failed = await runUpdater(base, updaterDir, args, {});
    assert.equal(failed.status, 0, `updater failed: ${failed.stdout}\n${failed.stderr}`);
    let calls = JSON.parse(fs.readFileSync(path.join(fakes.nodeDir, 'calls.json'), 'utf8'));
    assert.equal(calls.some((call) => call.args.includes('/S')), false, 'installed although the check failed');
    let written = lastResult(updaterDir);
    assert.equal(written.nod, '0.11.4');
    assert.match(written.result, /did not pass the check; Nod 0\.11\.4 stays/);

    // The check passes but the assistant is working: no install.
    fs.writeFileSync(path.join(fakes.nodeDir, 'check-code'), '0');
    fs.rmSync(path.join(fakes.nodeDir, 'calls.json'), { force: true });
    const userData = path.join(base, 'userdata', 'busy');
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(
      path.join(userData, 'assistant-working.json'),
      JSON.stringify({ working: true, at: new Date().toISOString() }),
    );
    const busy = await runUpdater(
      base,
      updaterDir,
      args.map((value) =>
        value === path.join(base, 'userdata')
          ? path.join(base, 'userdata', 'busy')
          : value === 'MyAgentNeverRuns'
            ? 'node'
            : value,
      ),
      {},
    );
    assert.equal(busy.status, 0, `updater failed: ${busy.stdout}\n${busy.stderr}`);
    calls = JSON.parse(fs.readFileSync(path.join(fakes.nodeDir, 'calls.json'), 'utf8'));
    assert.equal(calls.some((call) => call.args.includes('/S')), false, 'installed while the assistant was working');
    written = lastResult(updaterDir);
    assert.match(written.result, /working; the update to Nod 0\.12\.0 waits/);
    // A process with the test name does not exist, so the same file is ignored.
    const notRunning = await runUpdater(base, updaterDir, args, {});
    assert.equal(notRunning.status, 0);
    calls = JSON.parse(fs.readFileSync(path.join(fakes.nodeDir, 'calls.json'), 'utf8'));
    assert.equal(calls.some((call) => call.args.includes('/S')), true, 'did not install when the app was not running');
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Nod: an installer exit code other than 0 starts My Agent again and writes the reason', { timeout: 120_000 }, async () => {
  const base = tempDir('myagent-updater-exit-');
  try {
    const fakes = setupFakes(base);
    const updaterDir = startUpdaterScript(base);
    const projectDir = makeProject(base);
    const installDir = makeInstalled(base, '0.11.4');
    const nodSource = makeNodSource(base, ['nod-v0.11.4', 'nod-v0.12.0']);
    fs.writeFileSync(path.join(fakes.nodeDir, 'install-code'), '1');
    const result = await runUpdater(
      base,
      updaterDir,
      [
        '-ProjectDir', projectDir,
        '-NodSource', nodSource,
        '-InstallDir', installDir,
        '-N8nCompose', path.join(base, 'no-n8n.yml'),
        '-Docker', fakes.docker,
        '-Node', fakes.node,
        '-Installer', fakes.node,
        '-SkipN8n',
        '-UserDataDir', path.join(base, 'userdata'),
        '-AssistantProcess', 'MyAgentNeverRuns',
      ],
      {},
    );
    assert.equal(result.status, 0, `updater failed: ${result.stdout}\n${result.stderr}`);
    const written = lastResult(updaterDir);
    assert.match(written.result, /could not be installed \(code 1/);
    assert.match(written.result, /started again/);
    assert.equal(written.result.includes('stays.'), false, 'a closed app must be started again, not left closed');
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Nod: the nightly update waits when the app window was used in the last 15 minutes or a sign-in window is open, then next night', { timeout: 120_000 }, async () => {
  const base = tempDir('myagent-updater-busy-');
  try {
    const fakes = setupFakes(base);
    const updaterDir = startUpdaterScript(base);
    const projectDir = makeProject(base);
    const installDir = makeInstalled(base, '0.11.4');
    const nodSource = makeNodSource(base, ['nod-v0.11.4', 'nod-v0.12.0']);
    fs.writeFileSync(path.join(fakes.nodeDir, 'install-version'), '0.12.0');
    const args = [
      '-ProjectDir', projectDir,
      '-NodSource', nodSource,
      '-InstallDir', installDir,
      '-N8nCompose', path.join(base, 'no-n8n.yml'),
      '-Docker', fakes.docker,
      '-Node', fakes.node,
      '-Installer', fakes.node,
      '-SkipN8n',
      '-UserDataDir', path.join(base, 'userdata'),
      '-AssistantProcess', 'node',
      '-BusyWaitSeconds', '1',
      '-BusyPollSeconds', '1',
    ];
    const used = await runUpdater(base, updaterDir, args, { MY_AGENT_TEST_IDLE_SECONDS: '60' });
    assert.equal(used.status, 0, `updater failed: ${used.stdout}\n${used.stderr}`);
    let calls = JSON.parse(fs.readFileSync(path.join(fakes.nodeDir, 'calls.json'), 'utf8'));
    assert.equal(calls.some((call) => call.args.includes('/S')), false, 'installed while the window was used 1 minute ago');
    let written = lastResult(updaterDir);
    assert.match(written.result, /waits for the next night/);

    fs.rmSync(path.join(fakes.nodeDir, 'calls.json'), { force: true });
    const signIn = await runUpdater(
      base,
      updaterDir,
      args,
      { MY_AGENT_TEST_IDLE_SECONDS: '3600', MY_AGENT_TEST_SIGNIN_OPEN: '1' },
    );
    assert.equal(signIn.status, 0);
    calls = JSON.parse(fs.readFileSync(path.join(fakes.nodeDir, 'calls.json'), 'utf8'));
    assert.equal(calls.some((call) => call.args.includes('/S')), false, 'installed while a sign-in window was open');
    written = lastResult(updaterDir);
    assert.match(written.result, /sign-in window was open/);

    fs.rmSync(path.join(fakes.nodeDir, 'calls.json'), { force: true });
    const quiet = await runUpdater(base, updaterDir, args, { MY_AGENT_TEST_IDLE_SECONDS: '3600' });
    assert.equal(quiet.status, 0);
    calls = JSON.parse(fs.readFileSync(path.join(fakes.nodeDir, 'calls.json'), 'utf8'));
    assert.equal(calls.some((call) => call.args.includes('/S')), true, 'did not install when nobody used the app for 15 minutes');
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('n8n: the pinned image is skipped; a different image is tried again, and the newest version is written', { timeout: 120_000 }, async () => {
  const base = tempDir('myagent-updater-pin-');
  const health = await startHealthServer(path.join(base, 'docker-dir', 'health.txt'), 'error');
  try {
    const fakes = setupFakes(base);
    fs.writeFileSync(path.join(fakes.dockerDir, 'new-health'), 'error');
    const updaterDir = startUpdaterScript(base);
    const projectDir = makeProject(base);
    const installDir = makeInstalled(base, '0.11.4');
    const nodSource = makeNodSource(base, ['nod-v0.11.4']);
    const compose = path.join(base, 'n8n-compose.yml');
    fs.writeFileSync(compose, 'services: {}\n');
    fs.writeFileSync(path.join(fakes.dockerDir, 'current-image'), 'sha256:old');
    fs.writeFileSync(path.join(fakes.dockerDir, 'latest-image'), 'sha256:bad');
    fs.writeFileSync(path.join(fakes.dockerDir, 'version'), '3.7.9');
    fs.writeFileSync(path.join(fakes.dockerDir, 'new-version'), '3.7.9');
    fs.writeFileSync(path.join(fakes.dockerDir, 'previous-version'), '3.7.8');
    const args = [
      '-ProjectDir', projectDir,
      '-NodSource', nodSource,
      '-InstallDir', installDir,
      '-N8nCompose', compose,
      '-Docker', fakes.docker,
      '-Node', fakes.node,
      '-N8nPort', String(health.port),
      '-N8nWaitSeconds', '2',
      '-UserDataDir', path.join(base, 'userdata'),
      '-AssistantProcess', 'MyAgentNeverRuns',
    ];
    const first = await runUpdater(base, updaterDir, args, {});
    assert.equal(first.status, 0, `updater failed: ${first.stdout}\n${first.stderr}`);
    assert.equal(fs.readFileSync(path.join(base, 'n8n.pinned'), 'utf8').trim(), 'sha256:bad');
    const firstWritten = lastResult(updaterDir);
    assert.equal(firstWritten.n8nNewest, '3.7.9', 'the newest version found must be written');
    assert.match(firstWritten.result, /An n8n update failed/);
    assert.match(firstWritten.result, /n8n 3\.7\.8 runs/);

    // Same image again: it stays pinned and is not tried.
    fs.rmSync(path.join(fakes.dockerDir, 'calls.json'), { force: true });
    const second = await runUpdater(base, updaterDir, args, {});
    assert.equal(second.status, 0, `updater failed: ${second.stdout}\n${second.stderr}`);
    const secondCalls = JSON.parse(fs.readFileSync(path.join(fakes.dockerDir, 'calls.json'), 'utf8')).map((call) => call.args.join(' '));
    assert.equal(secondCalls.some((line) => line.startsWith('tag ')), false, 'the pinned image was tried again');
    assert.equal(secondCalls.some((line) => line.includes(' down')), false, 'the pinned image stopped n8n again');
    const secondWritten = lastResult(updaterDir);
    assert.match(secondWritten.result, /An earlier n8n update failed/);

    // A different image is tried again and works.
    fs.writeFileSync(path.join(fakes.dockerDir, 'latest-image'), 'sha256:good');
    fs.writeFileSync(path.join(fakes.dockerDir, 'new-health'), 'ok');
    fs.writeFileSync(path.join(fakes.dockerDir, 'new-version'), '3.8.0');
    fs.rmSync(path.join(fakes.dockerDir, 'calls.json'), { force: true });
    const third = await runUpdater(base, updaterDir, args, {});
    assert.equal(third.status, 0, `updater failed: ${third.stdout}\n${third.stderr}`);
    const thirdCalls = JSON.parse(fs.readFileSync(path.join(fakes.dockerDir, 'calls.json'), 'utf8')).map((call) => call.args.join(' '));
    assert.ok(thirdCalls.some((line) => line.startsWith('tag ')), 'a different image was not tried again');
    assert.ok(thirdCalls.some((line) => line.includes(' up --detach')), 'the new image was not started');
    assert.equal(fs.existsSync(path.join(base, 'n8n.pinned')), false, 'the pin must be cleared after a good update');
    const thirdWritten = lastResult(updaterDir);
    assert.match(thirdWritten.result, /n8n 3\.8\.0 was updated/);
    assert.equal(thirdWritten.n8nNewest, '3.8.0');
    assert.equal(thirdWritten.n8n, '3.8.0');
  } finally {
    await health.close();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('n8n: a new major version runs a trial on a copy of the data volume first; different counts stop it; good trial updates', { timeout: 120_000 }, async () => {
  const base = tempDir('myagent-updater-major-');
  const health = await startHealthServer(path.join(base, 'docker-dir', 'health.txt'), 'ok');
  try {
    const fakes = setupFakes(base);
    const updaterDir = startUpdaterScript(base);
    const projectDir = makeProject(base);
    const installDir = makeInstalled(base, '0.11.4');
    const nodSource = makeNodSource(base, ['nod-v0.11.4']);
    const compose = path.join(base, 'n8n-compose.yml');
    fs.writeFileSync(compose, 'services: {}\n');
    fs.writeFileSync(path.join(fakes.dockerDir, 'current-image'), 'sha256:old');
    fs.writeFileSync(path.join(fakes.dockerDir, 'latest-image'), 'sha256:new');
    fs.writeFileSync(path.join(fakes.dockerDir, 'version'), '2.50.23');
    fs.writeFileSync(path.join(fakes.dockerDir, 'new-version'), '3.7.9');
    fs.writeFileSync(path.join(fakes.dockerDir, 'counts-old'), '{"workflows":2,"credentials":1,"tables":8}');
    fs.writeFileSync(path.join(fakes.dockerDir, 'counts-trial'), '{"workflows":2,"credentials":1,"tables":8}');
    const args = [
      '-ProjectDir', projectDir,
      '-NodSource', nodSource,
      '-InstallDir', installDir,
      '-N8nCompose', compose,
      '-Docker', fakes.docker,
      '-Node', fakes.node,
      '-N8nPort', String(health.port),
      '-TrialPort', String(health.port),
      '-N8nWaitSeconds', '2',
      '-UserDataDir', path.join(base, 'userdata'),
      '-AssistantProcess', 'MyAgentNeverRuns',
    ];
    const result = await runUpdater(base, updaterDir, args, {});
    assert.equal(result.status, 0, `updater failed: ${result.stdout}\n${result.stderr}`);
    const calls = JSON.parse(fs.readFileSync(path.join(fakes.dockerDir, 'calls.json'), 'utf8')).map((call) => call.args.join(' '));
    const trialCopy = calls.findIndex((line) => line.includes('my-agent-trial_n8n_data:/to'));
    const trialRun = calls.findIndex((line) => line.includes('run --detach --name myagent-trial-n8n'));
    const trialRemove = calls.findLastIndex((line) => line.includes('rm --force myagent-trial-n8n'));
    const trialVolumeRemove = calls.findIndex((line) => line.includes('volume rm --force my-agent-trial_n8n_data'));
    const realDown = calls.findIndex((line) => line.includes(' down'));
    assert.ok(trialCopy >= 0, 'the data volume was not copied for the trial');
    assert.ok(trialRun >= 0, 'the trial container was not started');
    assert.ok(!calls[trialRun].includes(':5678:5678'), 'the trial must not share the n8n port');
    assert.ok(trialRemove > trialRun && trialVolumeRemove > trialRun, 'the trial was not removed afterwards');
    assert.ok(trialRun < realDown, 'the real n8n was stopped before the trial');
    const snapshot = calls.findIndex((line) => line.includes('node:sqlite'));
    assert.ok(snapshot >= 0, 'the data counts were not compared');
    assert.ok(calls.some((line) => line.includes('my-agent_n8n_data:/from:ro') && line.includes('my-agent-trial_n8n_data:/to')));
    const written = lastResult(updaterDir);
    assert.match(written.result, /n8n 3\.7\.9 was updated/);
    assert.equal(written.n8nNewest, '3.7.9');

    // A trial with different data stays on the present version and is pinned.
    fs.writeFileSync(path.join(fakes.dockerDir, 'current-image'), 'sha256:old');
    fs.writeFileSync(path.join(fakes.dockerDir, 'latest-image'), 'sha256:new2');
    fs.writeFileSync(path.join(fakes.dockerDir, 'version'), '2.50.23');
    fs.writeFileSync(path.join(fakes.dockerDir, 'counts-old'), '{"workflows":2,"credentials":1,"tables":8}');
    fs.writeFileSync(path.join(fakes.dockerDir, 'counts-trial'), '{"workflows":1,"credentials":1,"tables":8}');
    fs.rmSync(path.join(fakes.dockerDir, 'pulled'), { force: true });
    fs.rmSync(path.join(fakes.dockerDir, 'calls.json'), { force: true });
    const failed = await runUpdater(base, updaterDir, args, {});
    assert.equal(failed.status, 0, `updater failed: ${failed.stdout}\n${failed.stderr}`);
    const failedCalls = JSON.parse(fs.readFileSync(path.join(fakes.dockerDir, 'calls.json'), 'utf8')).map((call) => call.args.join(' '));
    assert.equal(failedCalls.some((line) => line.startsWith('tag ')), false, 'the real update ran although the trial data differed');
    const failedWritten = lastResult(updaterDir);
    assert.match(failedWritten.result, /did not pass the trial/);
    assert.match(failedWritten.result, /n8n 2\.50\.23 stays/);
    assert.equal(fs.readFileSync(path.join(base, 'n8n.pinned'), 'utf8').trim(), 'sha256:new2');
  } finally {
    await health.close();
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test('Nod started by hand: the progress file holds the steps and the restart question; Now installs without waiting for idle', { timeout: 120_000 }, async () => {
  const base = tempDir('myagent-updater-manual-');
  try {
    const fakes = setupFakes(base);
    const updaterDir = startUpdaterScript(base);
    const projectDir = makeProject(base);
    const installDir = makeInstalled(base, '0.11.4');
    const nodSource = makeNodSource(base, ['nod-v0.11.4', 'nod-v0.12.0']);
    fs.writeFileSync(path.join(fakes.nodeDir, 'install-version'), '0.12.0');
    const userData = path.join(base, 'userdata');
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(path.join(userData, 'update-manual.flag'), '1');
    fs.writeFileSync(path.join(userData, 'update-restart-choice'), 'now\n');
    const result = await runUpdater(
      base,
      updaterDir,
      [
        '-ProjectDir', projectDir,
        '-NodSource', nodSource,
        '-InstallDir', installDir,
        '-N8nCompose', path.join(base, 'no-n8n.yml'),
        '-Docker', fakes.docker,
        '-Node', fakes.node,
        '-Installer', fakes.node,
        '-SkipN8n',
        '-UserDataDir', userData,
        '-AssistantProcess', 'node',
        '-RestartAskSeconds', '2',
        '-BusyWaitSeconds', '1',
        '-BusyPollSeconds', '1',
      ],
      { MY_AGENT_TEST_IDLE_SECONDS: '60' },
    );
    assert.equal(result.status, 0, `updater failed: ${result.stdout}\n${result.stderr}`);
    const calls = JSON.parse(fs.readFileSync(path.join(fakes.nodeDir, 'calls.json'), 'utf8'));
    assert.equal(calls.some((call) => call.args.includes('/S')), true, 'a manual Now update must not wait for the night idle time');
    const progress = JSON.parse(fs.readFileSync(path.join(userData, 'update-progress.json'), 'utf8'));
    assert.ok(Array.isArray(progress.lines), 'the progress file must keep the lines');
    for (const expected of ['Checking...', 'Building Nod 0.12.0...', 'My Agent will restart. Now or tonight?']) {
      assert.ok(progress.lines.some((line) => line.includes(expected)), `progress is missing: ${expected} in ${JSON.stringify(progress.lines)}`);
    }
    assert.equal(progress.done, true);
    assert.equal(fs.existsSync(path.join(userData, 'update-manual.flag')), false, 'the manual flag must be removed');
  } finally {
    fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
