// Tests for the older Docker My Agent beside the new app (TASK-2F): the older
// setup is known by its two files, the new app never listens on its ports and
// never calls Tailscale while it is there, My apps still works in the window
// on the next free port, and the gateway opens only from the first Add phone
// or when phones exist. A test profile names the older folder with an env
// value; a normal build ignores that value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPhoneAccess,
  olderMyAgentFolder,
  olderMyAgentPresent,
  OLDER_SETUP_MESSAGE,
  resolveTestProfileConfig,
} from '../phone-access.mjs';
import { createPhones } from '../phones.mjs';
import { freePort, waitFor } from './helpers.mjs';
import { startFakeDesktopEngine } from './fake-engine.mjs';

const ENGINE_KEY = 'engine-secret-key-for-older-setup-tests-0123456789';
const FAKE_TAILSCALE = fileURLToPath(new URL('./fake-tailscale.mjs', import.meta.url));

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeOlderFolder(files = ['setup.ps1', 'nod.version']) {
  const folder = tempDir('older-my-agent-');
  for (const name of files) fs.writeFileSync(path.join(folder, name), name === 'setup.ps1' ? '# old setup\n' : '1.2.3\n');
  return folder;
}

function readyTailscaleConfig() {
  return {
    status: {
      BackendState: 'Running',
      Self: { DNSName: 'pc.tail1234.ts.net.' },
      CertDomains: ['pc.tail1234.ts.net'],
    },
    serve: {},
    calls: [],
  };
}

function writeTailscaleConfig(dir, config) {
  const file = path.join(dir, 'tailscale.json');
  fs.writeFileSync(file, JSON.stringify(config));
  return file;
}

function fakeTailscaleCalls(configFile) {
  try {
    return JSON.parse(fs.readFileSync(configFile, 'utf8')).calls ?? [];
  } catch {
    return [];
  }
}

function testEnv(configFile, gatewayPort, appsPort, olderFolder) {
  return {
    ...process.env,
    FAKE_TS_CONFIG: configFile,
    MY_AGENT_TEST_PORTS: `${gatewayPort},${appsPort}`,
    MY_AGENT_TEST_TAILSCALE: FAKE_TAILSCALE,
    MY_AGENT_TEST_OLDER_FOLDER: olderFolder,
  };
}

async function freePortsBlock(count) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const base = 20000 + Math.floor(Math.random() * 25000);
    const servers = [];
    let ok = true;
    for (let i = 0; i < count; i += 1) {
      const server = net.createServer();
      const bound = await new Promise((resolve) => {
        server.once('error', () => resolve(false));
        server.listen(base + i, '127.0.0.1', () => resolve(true));
      });
      if (!bound) {
        ok = false;
        break;
      }
      servers.push(server);
    }
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
    if (ok) return base;
  }
  throw new Error('could not find free ports');
}

function portHasListener(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), 500);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

function startPlainServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function startServerAt(port, handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}

function httpGet(port, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: urlPath, agent: false, timeout: 3000 },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => resolve({ status: res.statusCode, text }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('the request took too long')));
    req.on('error', reject);
  });
}

test('the older setup is known by its two files, never read, and a folder that cannot be read counts as there', () => {
  const both = writeOlderFolder();
  assert.equal(olderMyAgentPresent({ testProfile: true, env: { MY_AGENT_TEST_OLDER_FOLDER: both } }), true);

  const onlyOne = writeOlderFolder(['setup.ps1']);
  assert.equal(olderMyAgentPresent({ testProfile: true, env: { MY_AGENT_TEST_OLDER_FOLDER: onlyOne } }), false);
  const onlyOther = writeOlderFolder(['nod.version']);
  assert.equal(olderMyAgentPresent({ testProfile: true, env: { MY_AGENT_TEST_OLDER_FOLDER: onlyOther } }), false);
  const empty = tempDir('empty-older-');
  assert.equal(olderMyAgentPresent({ testProfile: true, env: { MY_AGENT_TEST_OLDER_FOLDER: empty } }), false);
  assert.equal(
    olderMyAgentPresent({ testProfile: true, env: { MY_AGENT_TEST_OLDER_FOLDER: path.join(empty, 'missing') } }),
    false,
  );
  assert.equal(olderMyAgentPresent({ testProfile: true, env: {} }), false, 'no folder in a test profile means none');

  const denied = () => {
    const error = new Error('denied');
    error.code = 'EACCES';
    throw error;
  };
  assert.equal(
    olderMyAgentPresent({ testProfile: true, env: { MY_AGENT_TEST_OLDER_FOLDER: both }, statImpl: denied }),
    true,
    'a folder that cannot be read counts as there',
  );
  const notFound = () => {
    const error = new Error('missing');
    error.code = 'ENOENT';
    throw error;
  };
  assert.equal(
    olderMyAgentPresent({ testProfile: true, env: { MY_AGENT_TEST_OLDER_FOLDER: both }, statImpl: notFound }),
    false,
  );

  // A normal build uses LOCALAPPDATA and ignores the test value.
  const local = tempDir('localappdata-');
  const olderInLocal = path.join(local, 'Programs', 'My Agent');
  fs.mkdirSync(olderInLocal, { recursive: true });
  fs.writeFileSync(path.join(olderInLocal, 'setup.ps1'), '# old\n');
  fs.writeFileSync(path.join(olderInLocal, 'nod.version'), '1.2.3\n');
  const normalWithTestValue = olderMyAgentPresent({
    testProfile: false,
    env: { LOCALAPPDATA: local, MY_AGENT_TEST_OLDER_FOLDER: empty },
  });
  assert.equal(normalWithTestValue, true, 'a normal build reads LOCALAPPDATA, not the test value');
  const emptyLocal = tempDir('localappdata-empty-');
  const normalWithout = olderMyAgentPresent({
    testProfile: false,
    env: { LOCALAPPDATA: emptyLocal, MY_AGENT_TEST_OLDER_FOLDER: both },
  });
  assert.equal(normalWithout, false, 'a normal build ignores the test folder');
  assert.equal(
    olderMyAgentFolder({ testProfile: false, env: { LOCALAPPDATA: local, MY_AGENT_TEST_OLDER_FOLDER: empty } }),
    olderInLocal,
  );
  assert.equal(resolveTestProfileConfig({ testProfile: false, env: {} }).gatewayPort, 4310);
  assert.equal(resolveTestProfileConfig({ testProfile: false, env: {} }).appsPort, 4320);

  for (const dir of [both, onlyOne, onlyOther, empty, local, emptyLocal]) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('older setup there with both ports free: no listener on them, no Tailscale call, My apps on the next port (first start and keeper start)', async () => {
  const base = await freePortsBlock(12);
  const gatewayPort = base;
  const appsPort = base + 1;
  const olderFolder = writeOlderFolder();
  const tsDir = tempDir('older-ts-');
  const configFile = writeTailscaleConfig(tsDir, readyTailscaleConfig());
  const engine = await startFakeDesktopEngine({ key: ENGINE_KEY });

  async function runOnce(label, prepareDir) {
    const dataDir = tempDir(`older-start-${label}-`);
    if (prepareDir) prepareDir(dataDir);
    const logs = [];
    const access = createPhoneAccess({
      dataDir,
      log: (line) => logs.push(line),
      testProfile: true,
      env: testEnv(configFile, gatewayPort, appsPort, olderFolder),
      getEngine: () => engine.info(),
      codeWindow: { show: () => {}, close: () => {} },
    });
    try {
      const snapshot = await access.start();
      assert.equal(snapshot.olderSetup, true, label);
      assert.equal(snapshot.gatewayRunning, false, `${label}: no gateway`);
      assert.equal(snapshot.portProblem, null, label);
      assert.equal(snapshot.appsState, 'ready', label);
      assert.equal(snapshot.appsPort, appsPort + 1, `${label}: My apps uses the next free port`);
      assert.equal(await portHasListener(gatewayPort), false, `${label}: nothing listens on the gateway port`);
      assert.equal(await portHasListener(appsPort), false, `${label}: nothing listens on the My apps port`);
      assert.deepEqual(fakeTailscaleCalls(configFile), [], `${label}: no Tailscale call at start`);

      const health = await httpGet(snapshot.appsPort, '/health');
      assert.equal(health.status, 200, `${label}: My apps answers on its real port`);

      const list = await access.listMyApps();
      assert.equal(list.ok, true, `${label}: My apps works in the window`);
      assert.ok(Array.isArray(list.apps), label);
      assert.deepEqual(fakeTailscaleCalls(configFile), [], `${label}: listing apps makes no Tailscale call`);

      const engineConnected = await waitFor(
        () => engine.mcpRequest()?.endpoint === `http://127.0.0.1:${snapshot.appsPort}/mcp`,
        5000,
      );
      assert.equal(engineConnected, true, `${label}: the engine connection follows the real port`);

      const state = await access.state();
      assert.equal(state.olderSetup, true, label);
      assert.deepEqual(fakeTailscaleCalls(configFile), [], `${label}: state() makes no Tailscale call`);

      const checked = await access.checkAgain();
      assert.equal(checked.olderSetup, true, label);
      assert.deepEqual(fakeTailscaleCalls(configFile), [], `${label}: check again makes no Tailscale call`);

      const retried = await access.retryPorts();
      assert.equal(retried.olderSetup, true, label);
      assert.deepEqual(fakeTailscaleCalls(configFile), [], `${label}: retry makes no Tailscale call`);

      await assert.rejects(() => access.addPhone('Alice'), (error) => {
        assert.equal(error.message, OLDER_SETUP_MESSAGE);
        return true;
      });
      assert.deepEqual(fakeTailscaleCalls(configFile), [], `${label}: add phone makes no Tailscale call`);
      assert.equal(await portHasListener(gatewayPort), false, `${label}: add phone opens no gateway port`);
      assert.equal((await access.snapshot()).pending, null, `${label}: no code was made`);
      assert.equal(fs.existsSync(path.join(dataDir, 'phone-access.json')), label === 'keeper', `${label}: no new phone access setting`);

      const stopped = await access.stop();
      assert.equal(stopped.appsState, 'off', label);
      assert.equal(await portHasListener(snapshot.appsPort), false, `${label}: My apps stops with the app`);
      assert.equal(await portHasListener(gatewayPort), false, `${label}: nothing listens on the gateway port`);
      assert.equal(await portHasListener(appsPort), false, `${label}: nothing listens on the My apps port`);
      assert.deepEqual(fakeTailscaleCalls(configFile), [], `${label}: turning the app off makes no Tailscale call`);
      assert.equal(logs.join('\n').includes(ENGINE_KEY), false, label);
    } finally {
      await access.stop().catch(() => {});
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }

  try {
    await runOnce('first', null);
    await runOnce('keeper', (dataDir) => {
      // A keeper start after phone access was switched on before the older setup came back.
      fs.writeFileSync(
        path.join(dataDir, 'phone-access.json'),
        `${JSON.stringify({ version: 1, enabled: true })}\n`,
      );
    });
  } finally {
    await engine.close();
    fs.rmSync(olderFolder, { recursive: true, force: true });
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('older setup there with both ports taken: the other programs stay and My apps still works inside the window', async () => {
  const base = await freePortsBlock(12);
  const gatewayPort = base;
  const appsPort = base + 1;
  const olderFolder = writeOlderFolder();
  const tsDir = tempDir('older-ts-taken-');
  const configFile = writeTailscaleConfig(tsDir, readyTailscaleConfig());
  const gatewayOther = await startServerAt(gatewayPort, (req, res) => {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('gateway not mine');
  });
  const appsFixed = await startServerAt(appsPort, (req, res) => {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('apps not mine');
  });
  const dataDir = tempDir('older-taken-');
  const access = createPhoneAccess({
    dataDir,
    testProfile: true,
    env: testEnv(configFile, gatewayPort, appsPort, olderFolder),
    getEngine: () => null,
    codeWindow: { show: () => {}, close: () => {} },
  });
  try {
    const snapshot = await access.start();
    assert.equal(snapshot.olderSetup, true);
    assert.equal(snapshot.gatewayRunning, false);
    assert.equal(snapshot.portProblem, null);
    assert.equal(snapshot.appsState, 'ready');
    assert.equal(snapshot.appsPort, appsPort + 1, 'My apps takes the next free port');
    assert.equal(gatewayOther.listening, true, 'the program on the gateway port stays');
    assert.equal(appsFixed.listening, true, 'the program on the My apps port stays');
    assert.equal((await httpGet(gatewayPort, '/')).text, 'gateway not mine');
    assert.equal((await httpGet(appsPort, '/')).text, 'apps not mine');
    assert.deepEqual(fakeTailscaleCalls(configFile), []);
    const list = await access.listMyApps();
    assert.equal(list.ok, true);
    await assert.rejects(() => access.addPhone('Alice'), new RegExp(OLDER_SETUP_MESSAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.deepEqual(fakeTailscaleCalls(configFile), []);
    await access.stop();
    assert.equal(gatewayOther.listening, true);
    assert.equal(appsFixed.listening, true);
  } finally {
    await access.stop().catch(() => {});
    await closeServer(gatewayOther).catch(() => {});
    await closeServer(appsFixed).catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(olderFolder, { recursive: true, force: true });
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('older setup there and the next port is taken: My apps uses the one after it', async () => {
  const base = await freePortsBlock(12);
  const gatewayPort = base;
  const appsPort = base + 1;
  const firstFallback = appsPort + 1;
  const olderFolder = writeOlderFolder();
  const tsDir = tempDir('older-ts-next-');
  const configFile = writeTailscaleConfig(tsDir, readyTailscaleConfig());
  const taken = await startServerAt(firstFallback, (req, res) => {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('first fallback not mine');
  });
  const dataDir = tempDir('older-next-');
  const access = createPhoneAccess({
    dataDir,
    testProfile: true,
    env: testEnv(configFile, gatewayPort, appsPort, olderFolder),
    getEngine: () => null,
    codeWindow: { show: () => {}, close: () => {} },
  });
  try {
    const snapshot = await access.start();
    assert.equal(snapshot.olderSetup, true);
    assert.equal(snapshot.appsState, 'ready');
    assert.equal(snapshot.appsPort, appsPort + 2, 'the next free port after the taken one');
    assert.equal(taken.listening, true);
    assert.equal((await httpGet(firstFallback, '/')).text, 'first fallback not mine');
    assert.equal(await portHasListener(gatewayPort), false);
    assert.equal(await portHasListener(appsPort), false);
    assert.deepEqual(fakeTailscaleCalls(configFile), []);
    assert.equal((await access.listMyApps()).ok, true);
    await access.stop();
  } finally {
    await access.stop().catch(() => {});
    await closeServer(taken).catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(olderFolder, { recursive: true, force: true });
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('without the older setup: the gateway opens only from the first Add phone or when phones exist', async () => {
  const base = await freePortsBlock(12);
  const gatewayPort = base;
  const appsPort = base + 1;
  const tsDir = tempDir('no-older-ts-');
  const configFile = writeTailscaleConfig(tsDir, readyTailscaleConfig());
  const noOlder = path.join(tsDir, 'not-there');

  const dataDir = tempDir('no-older-first-');
  const access = createPhoneAccess({
    dataDir,
    testProfile: true,
    env: testEnv(configFile, gatewayPort, appsPort, noOlder),
    getEngine: () => null,
    codeWindow: { show: () => {}, close: () => {} },
  });
  try {
    const initial = await access.start();
    assert.equal(initial.olderSetup, false);
    assert.equal(initial.enabled, false);
    assert.equal(initial.appsPort, appsPort, 'My apps uses its usual port');
    assert.equal(initial.gatewayRunning, false, 'no gateway port is open before the first Add phone');
    assert.equal(await portHasListener(gatewayPort), false);
    assert.deepEqual(fakeTailscaleCalls(configFile), [], 'no Tailscale call before phone access is on');

    const afterAdd = await access.addPhone('Alice');
    assert.equal(afterAdd.enabled, true);
    assert.equal(afterAdd.gatewayRunning, true);
    assert.equal(await portHasListener(gatewayPort), true, 'the gateway listens from the first Add phone on');
    assert.ok(fakeTailscaleCalls(configFile).length > 0, 'Tailscale was used without the older setup');
    await access.stop();
    assert.equal(await portHasListener(gatewayPort), false);
    assert.equal(await portHasListener(appsPort), false);
  } finally {
    await access.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  // Saved phones exist but phone access was never switched on: the gateway runs.
  const phonesDir = tempDir('no-older-phones-');
  const store = createPhones({ file: path.join(phonesDir, 'phones.json'), log: () => {} });
  const added = store.add('Saved phone');
  store.authenticate(added.token, 'setup-sender');
  store.close();
  const access2 = createPhoneAccess({
    dataDir: phonesDir,
    testProfile: true,
    env: testEnv(configFile, gatewayPort, appsPort, noOlder),
    getEngine: () => null,
    codeWindow: { show: () => {}, close: () => {} },
  });
  try {
    const snapshot = await access2.start();
    assert.equal(snapshot.olderSetup, false);
    assert.equal(snapshot.phones.length, 1);
    assert.equal(snapshot.gatewayRunning, true, 'saved phones keep the gateway open');
    assert.equal(await portHasListener(gatewayPort), true);
    await access2.stop();
  } finally {
    await access2.stop().catch(() => {});
    fs.rmSync(phonesDir, { recursive: true, force: true });
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('when the older setup has gone, the next start uses the normal ports again and calls Tailscale', async () => {
  const base = await freePortsBlock(12);
  const gatewayPort = base;
  const appsPort = base + 1;
  const olderFolder = writeOlderFolder();
  const tsDir = tempDir('older-gone-ts-');
  const configFile = writeTailscaleConfig(tsDir, readyTailscaleConfig());
  const dataDir = tempDir('older-gone-');
  fs.writeFileSync(
    path.join(dataDir, 'phone-access.json'),
    `${JSON.stringify({ version: 1, enabled: true })}\n`,
  );
  const env = testEnv(configFile, gatewayPort, appsPort, olderFolder);
  const first = createPhoneAccess({
    dataDir,
    testProfile: true,
    env,
    getEngine: () => null,
    codeWindow: { show: () => {}, close: () => {} },
  });
  try {
    const snapshot = await first.start();
    assert.equal(snapshot.olderSetup, true);
    assert.equal(snapshot.gatewayRunning, false);
    assert.equal(snapshot.appsPort, appsPort + 1);
    assert.deepEqual(fakeTailscaleCalls(configFile), []);
    await first.stop();
  } finally {
    await first.stop().catch(() => {});
  }

  fs.rmSync(path.join(olderFolder, 'setup.ps1'), { force: true });
  const second = createPhoneAccess({
    dataDir,
    testProfile: true,
    env,
    getEngine: () => null,
    codeWindow: { show: () => {}, close: () => {} },
  });
  try {
    const snapshot = await second.start();
    assert.equal(snapshot.olderSetup, false);
    assert.equal(snapshot.gatewayRunning, true, 'the next start uses the normal gateway port');
    assert.equal(snapshot.appsPort, appsPort, 'the next start uses the normal My apps port');
    assert.equal(await portHasListener(gatewayPort), true);
    assert.equal(await portHasListener(appsPort + 1), false, 'no fallback port is open in this start');
    assert.equal(
      await waitFor(() => fakeTailscaleCalls(configFile).length > 0, 3000),
      true,
      'Tailscale is used again without the older setup',
    );
    await second.stop();
    assert.equal(await portHasListener(gatewayPort), false);
  } finally {
    await second.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(olderFolder, { recursive: true, force: true });
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

// A fake docker for "Use this app for my phone": it records every call, lists
// containers for the two older projects only and can be told to fail.
const FAKE_USE_DOCKER = `import fs from 'node:fs';
const log = process.env.FAKE_DOCKER_LOG;
const args = process.argv.slice(2);
let calls = [];
try { calls = JSON.parse(fs.readFileSync(log, 'utf8')); } catch {}
calls.push(args);
fs.writeFileSync(log, JSON.stringify(calls));
if (process.env.FAKE_DOCKER_FAIL_FILE && fs.existsSync(process.env.FAKE_DOCKER_FAIL_FILE)) {
  process.stderr.write('docker failed\\n');
  process.exit(1);
}
const filter = args.find((value) => value.startsWith('label=com.docker.compose.project='));
if (args[0] === 'ps' && filter) {
  const project = filter.split('=').pop();
  if (project === 'my-agent-nod') process.stdout.write('nod-a\\nnod-b\\n');
  if (project === 'my-agent-apps') process.stdout.write('apps-a\\n');
  process.exit(0);
}
if (args[0] === 'stop') process.exit(0);
process.exit(0);
`;

test('Use this app for my phone stops only the older projects, sets setup.ps1 aside, deletes nothing, and goes on in the same app', async () => {
  const base = await freePortsBlock(12);
  const gatewayPort = base;
  const appsPort = base + 1;
  const olderFolder = writeOlderFolder();
  const tsDir = tempDir('use-this-app-ts-');
  const configFile = writeTailscaleConfig(tsDir, readyTailscaleConfig());
  const dockerScript = path.join(tsDir, 'fake-docker.mjs');
  fs.writeFileSync(dockerScript, FAKE_USE_DOCKER);
  const dockerLog = path.join(tsDir, 'docker-calls.json');
  const dataDir = tempDir('use-this-app-');
  const logs = [];
  const access = createPhoneAccess({
    dataDir,
    testProfile: true,
    env: {
      ...testEnv(configFile, gatewayPort, appsPort, olderFolder),
      MY_AGENT_TEST_DOCKER: dockerScript,
      FAKE_DOCKER_LOG: dockerLog,
    },
    getEngine: () => null,
    codeWindow: { show: () => {}, close: () => {} },
    log: (line) => logs.push(line),
  });
  try {
    const before = await access.start();
    assert.equal(before.olderSetup, true);
    assert.equal(before.appsPort, appsPort + 1, 'My apps starts beside the older setup');
    assert.equal(before.gatewayRunning, false, 'no gateway before the move');
    assert.deepEqual(fakeTailscaleCalls(configFile), []);

    const after = await access.useThisApp();
    assert.equal(after.olderSetup, false, 'the older setup is no longer in the way');
    assert.equal(after.appsPort, appsPort, 'My apps uses its normal port in the same run');
    assert.equal(after.appsState, 'ready');
    assert.equal(after.portProblem, null);
    assert.equal(after.gatewayRunning, false, 'no phones yet, so the gateway stays closed');
    assert.equal((await httpGet(appsPort, '/health')).status, 200, 'My apps answers on its normal port');
    assert.equal(await portHasListener(appsPort + 1), false, 'the fallback port is closed');

    const calls = JSON.parse(fs.readFileSync(dockerLog, 'utf8')).map((args) => args.join(' '));
    assert.ok(calls.includes('ps --quiet --filter label=com.docker.compose.project=my-agent-nod'));
    assert.ok(calls.includes('ps --quiet --filter label=com.docker.compose.project=my-agent-apps'));
    assert.ok(calls.includes('stop nod-a nod-b'), `the older app containers must be stopped: ${JSON.stringify(calls)}`);
    assert.ok(calls.includes('stop apps-a'), `the older My apps containers must be stopped: ${JSON.stringify(calls)}`);
    assert.equal(
      calls.some((line) => line.includes('label=com.docker.compose.project=my-agent') && !line.includes('my-agent-nod') && !line.includes('my-agent-apps')),
      false,
      'the n8n project my-agent must never be touched',
    );
    assert.equal(calls.some((line) => /n8n/i.test(line)), false, 'n8n must never be touched');
    assert.equal(calls.filter((line) => line.startsWith('stop ')).length, 2, 'stops only the listed containers');

    assert.equal(fs.existsSync(path.join(olderFolder, 'setup.ps1')), false, 'setup.ps1 is moved aside');
    assert.equal(
      fs.readFileSync(path.join(olderFolder, 'setup.ps1.set-aside'), 'utf8'),
      '# old setup\n',
      'the old setup file is kept unchanged',
    );
    assert.equal(fs.readFileSync(path.join(olderFolder, 'nod.version'), 'utf8'), '1.2.3\n', 'nothing is deleted');
    assert.equal(logs.join('\n').includes('Phone access moved to this app'), true);
    assert.deepEqual(fakeTailscaleCalls(configFile), [], 'the move makes no Tailscale call');

    const state = await access.state();
    assert.equal(state.olderSetup, false);
    const listed = await access.listMyApps();
    assert.equal(listed.ok, true, 'My apps works in the window after the move');

    // The same app goes on: the next start finds no older setup and uses the normal ports.
    const restarted = await access.retryPorts();
    assert.equal(restarted.olderSetup, false);
    assert.equal(restarted.appsPort, appsPort);

    // A second call is a no-op.
    const beforeAgain = JSON.parse(fs.readFileSync(dockerLog, 'utf8')).length;
    const again = await access.useThisApp();
    assert.equal(again.olderSetup, false);
    assert.equal(JSON.parse(fs.readFileSync(dockerLog, 'utf8')).length, beforeAgain, 'no docker call when the older setup is gone');
    await access.stop();
  } finally {
    await access.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(olderFolder, { recursive: true, force: true });
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

function serveWithOldApps(gatewayPort) {
  return {
    Web: {
      'pc.tail1234.ts.net:443': {
        Handlers: {
          '/': { Proxy: `http://127.0.0.1:${gatewayPort}` },
          '/my-apps': { Proxy: 'http://127.0.0.1:4320' },
        },
      },
    },
  };
}

test('the old /my-apps share is removed by addPhone when the root already matches, and once at a start with phone access on', async () => {
  const base = await freePortsBlock(12);
  const gatewayPort = base;
  const appsPort = base + 1;
  const tsDir = tempDir('old-share-ts-');
  const noOlder = path.join(tsDir, 'not-there');
  const handlersOf = (configFile, host) => {
    const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    return (config.serve?.Web?.[host]?.Handlers) ?? {};
  };

  // (a) addPhone: the root path matches the gateway already, the old share is still there.
  const configA = writeTailscaleConfig(tsDir, {
    status: {
      BackendState: 'Running',
      Self: { DNSName: 'pc.tail1234.ts.net.' },
      CertDomains: ['pc.tail1234.ts.net'],
    },
    serve: serveWithOldApps(gatewayPort),
    calls: [],
  });
  const dataDirA = tempDir('old-share-add-');
  const accessA = createPhoneAccess({
    dataDir: dataDirA,
    testProfile: true,
    env: testEnv(configA, gatewayPort, appsPort, noOlder),
    getEngine: () => null,
    codeWindow: { show: () => {}, close: () => {} },
  });
  try {
    const started = await accessA.start();
    assert.equal(started.olderSetup, false);
    const beforeAdd = handlersOf(configA, 'pc.tail1234.ts.net:443');
    assert.equal(beforeAdd['/my-apps']?.Proxy, 'http://127.0.0.1:4320', 'the old share is there before addPhone');

    const afterAdd = await accessA.addPhone('Alice');
    assert.ok(afterAdd.pending, 'a connection code waits for the phone');
    assert.equal(afterAdd.gatewayRunning, true, 'the gateway runs for the new phone');
    const after = handlersOf(configA, 'pc.tail1234.ts.net:443');
    assert.equal(after['/my-apps'], undefined, 'the old /my-apps share must be gone after addPhone');
    assert.equal(after['/']?.Proxy, `http://127.0.0.1:${gatewayPort}`, 'the root share stays on the gateway');
    const calls = JSON.parse(fs.readFileSync(configA, 'utf8')).calls;
    assert.ok(
      calls.some((call) => JSON.stringify(call) === JSON.stringify(['serve', '--set-path', '/my-apps', 'off'])),
      'the old share was removed with one Tailscale command',
    );
    assert.equal(
      calls.some((call) => call[0] === 'serve' && call.includes('/my-apps') && !call.includes('off')),
      false,
      'no new /my-apps share was opened',
    );
    await accessA.stop();
  } finally {
    await accessA.stop().catch(() => {});
    fs.rmSync(dataDirA, { recursive: true, force: true });
  }

  // (b) a start with phone access already on: the old share is removed without a user action.
  const configB = writeTailscaleConfig(tsDir, {
    status: {
      BackendState: 'Running',
      Self: { DNSName: 'pc.tail1234.ts.net.' },
      CertDomains: ['pc.tail1234.ts.net'],
    },
    serve: serveWithOldApps(gatewayPort),
    calls: [],
  });
  const dataDirB = tempDir('old-share-start-');
  fs.writeFileSync(
    path.join(dataDirB, 'phone-access.json'),
    `${JSON.stringify({ version: 1, enabled: true })}\n`,
  );
  const accessB = createPhoneAccess({
    dataDir: dataDirB,
    testProfile: true,
    env: testEnv(configB, gatewayPort, appsPort, noOlder),
    getEngine: () => null,
    codeWindow: { show: () => {}, close: () => {} },
  });
  try {
    await accessB.start();
    const cleared = await waitFor(
      () => handlersOf(configB, 'pc.tail1234.ts.net:443')['/my-apps'] === undefined,
      5000,
      100,
    );
    assert.equal(cleared, true, 'the old share must be gone after the start with phone access on');
    assert.equal(
      handlersOf(configB, 'pc.tail1234.ts.net:443')['/']?.Proxy,
      `http://127.0.0.1:${gatewayPort}`,
      'the root share stays on the gateway',
    );
    const state = await accessB.state();
    assert.equal(state.tailscale?.old_apps_share, false);
    await accessB.stop();
  } finally {
    await accessB.stop().catch(() => {});
    fs.rmSync(dataDirB, { recursive: true, force: true });
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('Use this app for my phone when Docker fails keeps the older setup as it is and says what to do', async () => {
  const base = await freePortsBlock(12);
  const gatewayPort = base;
  const appsPort = base + 1;
  const olderFolder = writeOlderFolder();
  const tsDir = tempDir('use-this-app-fail-ts-');
  const configFile = writeTailscaleConfig(tsDir, readyTailscaleConfig());
  const dockerScript = path.join(tsDir, 'fake-docker.mjs');
  fs.writeFileSync(dockerScript, FAKE_USE_DOCKER);
  const dockerLog = path.join(tsDir, 'docker-calls.json');
  const failFile = path.join(tsDir, 'docker-fails');
  const dataDir = tempDir('use-this-app-fail-');
  const access = createPhoneAccess({
    dataDir,
    testProfile: true,
    env: {
      ...testEnv(configFile, gatewayPort, appsPort, olderFolder),
      MY_AGENT_TEST_DOCKER: dockerScript,
      FAKE_DOCKER_LOG: dockerLog,
      FAKE_DOCKER_FAIL_FILE: failFile,
    },
    getEngine: () => null,
    codeWindow: { show: () => {}, close: () => {} },
  });
  try {
    const before = await access.start();
    assert.equal(before.olderSetup, true);
    fs.writeFileSync(failFile, '1');
    await assert.rejects(
      () => access.useThisApp(),
      /The older My Agent could not be stopped\. Start Docker on this PC, then try again\./,
    );
    assert.equal(fs.existsSync(path.join(olderFolder, 'setup.ps1')), true, 'setup.ps1 stays when stopping fails');
    assert.equal(fs.existsSync(path.join(olderFolder, 'setup.ps1.set-aside')), false);
    assert.equal(fs.readFileSync(path.join(olderFolder, 'nod.version'), 'utf8'), '1.2.3\n');
    const snapshot = await access.snapshot();
    assert.equal(snapshot.olderSetup, true, 'the older setup is still there');
    assert.equal(snapshot.appsPort, appsPort + 1, 'My apps still works beside it');
    const calls = JSON.parse(fs.readFileSync(dockerLog, 'utf8')).map((args) => args.join(' '));
    assert.equal(calls.some((line) => line.startsWith('stop ')), false, 'nothing was stopped');
    assert.equal(calls.some((line) => /n8n/i.test(line)), false);
    assert.equal((await httpGet(snapshot.appsPort, '/health')).status, 200);
    await access.stop();
  } finally {
    await access.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(olderFolder, { recursive: true, force: true });
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});
