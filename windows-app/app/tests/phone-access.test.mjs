// Tests for the phone access module: start order, first "Add phone", connect,
// rename, remove, cancel, engine restart, taken ports, quit time limits and the
// test-profile rules. Fake engine applies the desktop access rule; Tailscale is
// the fake program; My apps is the real ../miniapps service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createPhoneAccess,
  defaultServerDir,
  resolveTestProfileConfig,
  TAILSCALE_DOWNLOAD_URL,
  TAILSCALE_SIGN_IN_URL,
} from '../phone-access.mjs';
import { makeConnectCode } from '../connect-code.mjs';
import { freePort, waitFor } from './helpers.mjs';
import { startFakeDesktopEngine } from './fake-engine.mjs';

const ENGINE_KEY = 'engine-secret-key-for-phone-access-tests-012345';
const TS_NAME = 'pc.tail1234.ts.net';
const FAKE_TAILSCALE = fileURLToPath(new URL('./fake-tailscale.mjs', import.meta.url));

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeTailscaleConfig(dir, config) {
  const file = path.join(dir, 'tailscale.json');
  fs.writeFileSync(file, JSON.stringify(config));
  return file;
}

function readyTailscaleConfig() {
  return {
    status: {
      BackendState: 'Running',
      Self: { DNSName: `${TS_NAME}.` },
      CertDomains: [TS_NAME],
    },
    serve: {},
    calls: [],
  };
}

function testEnv(configFile, gatewayPort, appsPort) {
  return {
    ...process.env,
    FAKE_TS_CONFIG: configFile,
    MY_AGENT_TEST_PORTS: `${gatewayPort},${appsPort}`,
    MY_AGENT_TEST_TAILSCALE: FAKE_TAILSCALE,
  };
}

function request(port, { method = 'GET', path: urlPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? null : JSON.stringify(body);
    const finalHeaders = { ...headers };
    if (text !== null) {
      finalHeaders['content-type'] = 'application/json';
      finalHeaders['content-length'] = Buffer.byteLength(text);
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: finalHeaders, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(raw); } catch { json = null; }
          resolve({ status: res.statusCode, headers: res.headers, text: raw, json });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    if (text !== null) req.end(text);
    else req.end();
  });
}

function startPlainServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}

test('the test profile reads ports and command only in a test profile', () => {
  const env = {
    MY_AGENT_TEST_PORTS: '5101,5202',
    MY_AGENT_TEST_TAILSCALE: 'C:\\fake\\tailscale.mjs',
  };
  const normal = resolveTestProfileConfig({ testProfile: false, env });
  assert.equal(normal.gatewayPort, 4310);
  assert.equal(normal.appsPort, 4320);
  assert.equal(normal.tailscaleCommand, 'tailscale');
  assert.deepEqual(normal.tailscaleBaseArgs, []);

  const testBuild = resolveTestProfileConfig({ testProfile: true, env });
  assert.equal(testBuild.gatewayPort, 5101);
  assert.equal(testBuild.appsPort, 5202);
  assert.equal(testBuild.tailscaleCommand, process.execPath);
  assert.deepEqual(testBuild.tailscaleBaseArgs, ['C:\\fake\\tailscale.mjs']);

  const plain = resolveTestProfileConfig({
    testProfile: true,
    env: { MY_AGENT_TEST_TAILSCALE: 'C:\\fake\\tailscale.cmd' },
  });
  assert.equal(plain.tailscaleCommand, 'C:\\fake\\tailscale.cmd');
  assert.deepEqual(plain.tailscaleBaseArgs, []);
  assert.equal(plain.gatewayPort, 4310);
  assert.equal(plain.appsPort, 4320);

  assert.throws(
    () => resolveTestProfileConfig({ testProfile: true, env: { MY_AGENT_TEST_PORTS: '5101,5101' } }),
    /two different ports/,
  );
  assert.throws(
    () => resolveTestProfileConfig({ testProfile: true, env: { MY_AGENT_TEST_PORTS: '5101' } }),
    /two different ports/,
  );
  assert.throws(
    () => resolveTestProfileConfig({ testProfile: true, env: { MY_AGENT_TEST_PORTS: '0,5202' } }),
    /two different ports/,
  );
  assert.equal(defaultServerDir().length > 0, true);
});

test('starts phones, My apps, gateway and Tailscale once in order, and stops gateway then My apps', async () => {
  const dir = tempDir('phone-access-order-');
  fs.writeFileSync(
    path.join(dir, 'phone-access.json'),
    `${JSON.stringify({ version: 1, enabled: true })}\n`,
  );
  const order = [];
  const stops = [];
  const makePhones = () => {
    order.push('phones');
    const emitter = new EventEmitter();
    return Object.assign(emitter, {
      list: () => [],
      notices: () => [],
      get: () => null,
      add: () => { throw new Error('not used'); },
      rename: () => { throw new Error('not used'); },
      remove: () => false,
      cancelPending: () => false,
      authenticate: () => ({ ok: false, status: 401 }),
      close: () => { stops.push('phones'); },
    });
  };
  const apps = {
    port: 4390,
    myApps: () => null,
    status: () => ({ state: 'ready', running: true, ready: true }),
    stop: async () => {
      stops.push('apps');
      await new Promise((resolve) => setTimeout(resolve, 30));
    },
  };
  const gateway = {
    close: async () => {
      stops.push('gateway');
      await new Promise((resolve) => setTimeout(resolve, 30));
    },
  };
  const tailscale = {
    status: async () => ({ state: 'ready', name: TS_NAME, address: `https://${TS_NAME}`, rootShared: false }),
    connect: async () => ({ state: 'ready', name: TS_NAME, address: `https://${TS_NAME}`, rootShared: true }),
    turnOff: async () => ({ state: 'ready', removed: [] }),
    log: () => {},
  };
  let createPhonesCalls = 0;
  let appsCalls = 0;
  let gatewayCalls = 0;
  let tailscaleCalls = 0;
  const access = createPhoneAccess({
    dataDir: dir,
    testProfile: true,
    env: {},
    createPhonesImpl: () => {
      createPhonesCalls += 1;
      return makePhones();
    },
    startMyAppsServiceImpl: async () => {
      order.push('apps');
      appsCalls += 1;
      return apps;
    },
    startGatewayImpl: async () => {
      order.push('gateway');
      gatewayCalls += 1;
      return gateway;
    },
    createTailscaleImpl: () => {
      order.push('tailscale');
      tailscaleCalls += 1;
      return tailscale;
    },
  });
  try {
    const first = access.start();
    const second = access.start();
    assert.equal(first, second, 'start runs once and returns the same promise');
    await first;
    const repeated = access.start();
    assert.equal(repeated, first);
    await repeated;
    assert.deepEqual(order, ['phones', 'apps', 'gateway', 'tailscale']);
    assert.equal(createPhonesCalls, 1);
    assert.equal(appsCalls, 1);
    assert.equal(gatewayCalls, 1);
    assert.equal(tailscaleCalls, 1);
    assert.equal(access.config.gatewayPort, 4310);
    assert.equal(access.config.appsPort, 4320);

    await access.stop();
    await access.stop();
    assert.deepEqual(stops, ['gateway', 'apps', 'phones']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stop waits only to its time limits when gateway close or My apps stop hangs', async () => {
  const dir = tempDir('phone-access-stop-');
  fs.writeFileSync(
    path.join(dir, 'phone-access.json'),
    `${JSON.stringify({ version: 1, enabled: true })}\n`,
  );
  const logs = [];
  const never = new Promise(() => {});
  const access = createPhoneAccess({
    dataDir: dir,
    testProfile: true,
    env: {},
    log: (line) => logs.push(line),
    gatewayCloseTimeoutMs: 80,
    appsStopTimeoutMs: 80,
    createPhonesImpl: () => {
      const emitter = new EventEmitter();
      return Object.assign(emitter, {
        list: () => [],
        notices: () => [],
        close: () => {},
      });
    },
    startMyAppsServiceImpl: async () => ({
      port: 4391,
      myApps: () => null,
      status: () => ({ state: 'ready' }),
      stop: () => never,
    }),
    startGatewayImpl: async () => ({ close: () => never }),
    createTailscaleImpl: () => ({
      status: async () => ({ state: 'ready', rootShared: false }),
      connect: async () => ({ state: 'ready', rootShared: true }),
      turnOff: async () => ({ state: 'ready', removed: [] }),
      log: () => {},
    }),
  });
  try {
    await access.start();
    const started = Date.now();
    const snapshot = await access.stop();
    const took = Date.now() - started;
    assert.ok(took < 1500, `stop returned in ${took} ms`);
    assert.equal(snapshot.gatewayRunning, false);
    assert.equal(logs.some((line) => line.includes('phone gateway did not close in time')), true);
    assert.equal(logs.some((line) => line.includes('My apps did not stop in time')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('first Add phone turns phone access on, shows the code window, connects, renames and removes', async () => {
  const dataDir = tempDir('phone-access-flow-');
  const tsDir = tempDir('phone-access-ts-');
  const configFile = writeTailscaleConfig(tsDir, readyTailscaleConfig());
  const gatewayPort = await freePort();
  const appsPort = await freePort();
  const engine = await startFakeDesktopEngine({ key: ENGINE_KEY });
  let engineUp = true;
  const logs = [];
  const changed = [];
  const codeWindowEvents = [];
  let showCount = 0;
  let closeCount = 0;
  let captured = null;
  const access = createPhoneAccess({
    dataDir,
    log: (line) => logs.push(line),
    testProfile: true,
    env: testEnv(configFile, gatewayPort, appsPort),
    getEngine: () => (engineUp ? engine.info() : null),
    phonesOptions: { wrongPauseBaseMs: 0, wrongPauseMaxMs: 0 },
    codeWindow: {
      show: (value) => {
        showCount += 1;
        codeWindowEvents.push(value);
      },
      close: () => {
        closeCount += 1;
      },
    },
    makeConnectCodeImpl: (options) => {
      const result = makeConnectCode(options);
      captured = result;
      return result;
    },
  });
  access.on('changed', () => changed.push(access.snapshot()));
  try {
    const initial = await access.start();
    assert.equal(initial.started, true);
    assert.equal(initial.enabled, false, 'phone access is off before the first Add phone');
    assert.equal(initial.portProblem, null);
    assert.equal(initial.phones.length, 0);
    assert.equal(initial.gatewayRunning, false, 'no gateway port is open before the first Add phone');
    await assert.rejects(
      () => request(gatewayPort, { path: '/api/state' }),
      /ECONNREFUSED|socket hang up/,
      'nothing listens on the gateway port yet',
    );
    assert.equal(initial.appsState, 'ready');
    assert.equal(fs.existsSync(path.join(dataDir, 'phone-access.json')), false);
    assert.equal(access.config.gatewayPort, gatewayPort);
    assert.equal(access.config.appsPort, appsPort);

    await assert.rejects(() => access.addPhone('   '), /must not be empty/);
    await assert.rejects(() => access.addPhone('x'.repeat(61)), /at most 60/);
    await assert.rejects(() => access.addPhone(5), /must be text/);

    const afterAdd = await access.addPhone('Alice');
    assert.equal(afterAdd.enabled, true);
    assert.equal(afterAdd.gatewayRunning, true, 'the first Add phone opens the gateway port');
    assert.equal(fs.existsSync(path.join(dataDir, 'phone-access.json')), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'phone-access.json'), 'utf8')), {
      version: 1,
      enabled: true,
    });
    assert.equal(afterAdd.tailscale.state, 'ready');
    assert.equal(afterAdd.tailscale.rootShared, true);
    assert.equal(access.publicHost(), TS_NAME);
    assert.equal(afterAdd.pending.name, 'Alice');
    assert.equal(showCount, 1);
    assert.equal(codeWindowEvents[0].phoneName, 'Alice');
    assert.equal(typeof codeWindowEvents[0].svg, 'string');
    assert.ok(codeWindowEvents[0].svg.startsWith('<svg'));
    assert.equal(typeof codeWindowEvents[0].expiresAt, 'string');
    assert.equal(captured.text.includes('"app":"my-agent"'), true);
    const code = JSON.parse(captured.text);
    assert.equal(code.v, 1);
    assert.equal(code.address, `https://${TS_NAME}`);
    assert.ok(code.token.length >= 43, 'the code holds a key of 43 characters or more');

    const snapshotText = JSON.stringify(afterAdd);
    assert.ok(!snapshotText.includes(code.token), 'the phone key is not in the snapshot');
    assert.ok(!snapshotText.includes(captured.text), 'the code text is not in the snapshot');
    assert.ok(!snapshotText.includes(ENGINE_KEY));

    const phoneAuth = { authorization: `Bearer ${code.token}` };
    const viaHost = await request(gatewayPort, {
      path: '/api/state',
      headers: { ...phoneAuth, host: TS_NAME },
    });
    assert.equal(viaHost.status, 200, viaHost.text);
    assert.equal(viaHost.json.tokenHeader, true, 'the phone reached the engine with its own header rule');
    const connected = await waitFor(() => closeCount >= 1, 2000);
    assert.equal(connected, true, 'the code window closes as soon as the phone connects');
    const snapshot = await access.state();
    assert.equal(snapshot.pending, null);
    assert.equal(snapshot.phones.length, 1);
    const phone = snapshot.phones[0];
    assert.equal(phone.name, 'Alice');
    assert.equal(phone.addedAt.length > 0, true);
    assert.equal(phone.lastSeen !== null, true);
    assert.deepEqual(snapshot.connected, { id: phone.id, name: 'Alice' });
    assert.ok(!JSON.stringify(snapshot).includes(code.token));

    const renamed = access.renamePhone(phone.id, 'Alice phone');
    assert.equal(renamed.phones[0].name, 'Alice phone');
    assert.deepEqual(renamed.connected, { id: phone.id, name: 'Alice phone' });
    assert.throws(() => access.renamePhone('not-a-uuid', 'Name'), /Phone not found/);
    assert.throws(() => access.renamePhone(phone.id, ''), /must not be empty/);

    const apps = await access.listMyApps();
    assert.equal(apps.ok, true);
    assert.ok(Array.isArray(apps.apps));
    const layout = await request(gatewayPort, { path: '/my-apps/api/layout', headers: phoneAuth });
    assert.equal(layout.status, 200, layout.text);

    engineUp = false;
    const restarting = await request(gatewayPort, { path: '/api/state', headers: phoneAuth });
    assert.equal(restarting.status, 503);
    assert.ok(restarting.text.includes('My Agent is starting'));
    engineUp = true;
    const back = await request(gatewayPort, { path: '/api/state', headers: phoneAuth });
    assert.equal(back.status, 200, back.text);

    const second = await access.addPhone('Bob');
    assert.equal(showCount, 2);
    assert.equal(second.pending.name, 'Bob');
    const bobToken = JSON.parse(captured.text).token;
    const cancelled = access.cancelCode();
    assert.equal(cancelled.pending, null);
    assert.equal(closeCount, 2);
    const bobRefused = await request(gatewayPort, {
      path: '/api/state',
      headers: { authorization: `Bearer ${bobToken}` },
    });
    assert.equal(bobRefused.status, 401);

    const removed = access.removePhone(phone.id);
    assert.equal(removed.phones.length, 0);
    assert.equal(removed.connected, null);
    const refused = await request(gatewayPort, { path: '/api/state', headers: phoneAuth });
    assert.equal(refused.status, 401, 'a removed phone is refused at once');
    assert.throws(() => access.removePhone('bad'), /Phone not found/);

    const allText = `${logs.join('\n')}\n${JSON.stringify(changed)}`;
    assert.ok(!allText.includes(code.token), 'the phone key is never logged or sent in a change');
    assert.ok(!allText.includes(bobToken));
    assert.ok(!allText.includes(ENGINE_KEY), 'the engine key is never logged or sent');
    assert.ok(!allText.includes(captured.text), 'the code text is never logged or sent');

    const stopped = await access.stop();
    assert.equal(stopped.gatewayRunning, false);
    assert.equal(stopped.appsState, 'off');
    await assert.rejects(
      () => request(gatewayPort, { path: '/api/state', headers: phoneAuth }),
      /ECONNREFUSED|socket hang up/,
    );
  } finally {
    await access.stop().catch(() => {});
    await engine.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('phone access stays on for the next start after the first Add phone', async () => {
  const dataDir = tempDir('phone-access-once-');
  fs.writeFileSync(
    path.join(dataDir, 'phone-access.json'),
    `${JSON.stringify({ version: 1, enabled: true })}\n`,
  );
  const access = createPhoneAccess({
    dataDir,
    testProfile: true,
    env: {},
    createPhonesImpl: () => {
      const emitter = new EventEmitter();
      return Object.assign(emitter, {
        list: () => [],
        notices: () => [],
        close: () => {},
      });
    },
    startMyAppsServiceImpl: async () => ({
      port: 4392,
      myApps: () => null,
      status: () => ({ state: 'ready' }),
      stop: async () => {},
    }),
    startGatewayImpl: async () => ({ close: async () => {} }),
    createTailscaleImpl: () => ({
      status: async () => ({ state: 'signed_out', message: 'Sign in to Tailscale on this PC.' }),
      connect: async () => ({ state: 'signed_out', message: 'Sign in to Tailscale on this PC.' }),
      turnOff: async () => ({ state: 'ready', removed: [] }),
      log: () => {},
    }),
  });
  try {
    await access.start();
    const snapshot = await waitFor(() => access.snapshot().tailscaleChecked, 2000)
      ? access.snapshot()
      : access.snapshot();
    assert.equal(snapshot.enabled, true);
    assert.equal(snapshot.tailscale.state, 'signed_out');
    assert.equal(snapshot.tailscaleChecked, true);
    assert.equal(access.publicHost(), null);
  } finally {
    await access.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a taken gateway port gives a plain message, never stops the other program, and Try again works', async () => {
  const dataDir = tempDir('phone-access-port-gw-');
  const tsDir = tempDir('phone-access-port-ts-');
  const configFile = writeTailscaleConfig(tsDir, readyTailscaleConfig());
  const appsPort = await freePort();
  const other = await startPlainServer((req, res) => {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not mine');
  });
  const gatewayPort = other.address().port;
  const logs = [];
  const access = createPhoneAccess({
    dataDir,
    log: (line) => logs.push(line),
    testProfile: true,
    env: testEnv(configFile, gatewayPort, appsPort),
    getEngine: () => null,
  });
  try {
    const snapshot = await access.start();
    assert.equal(snapshot.portProblem, null, 'the gateway port is only tried on the first Add phone');
    assert.equal(snapshot.gatewayRunning, false);

    await assert.rejects(() => access.addPhone('Phone'), new RegExp(`Port ${gatewayPort}`));
    const taken = await access.state();
    assert.equal(other.listening, true, 'the other program keeps running');
    assert.deepEqual(taken.portProblem, {
      service: 'gateway',
      port: gatewayPort,
      older: false,
      message: `Port ${gatewayPort} is used by another program. Close it, then try again.`,
    });
    assert.equal(taken.gatewayRunning, false);

    const stillTaken = await access.retryPorts();
    assert.equal(stillTaken.portProblem.service, 'gateway');

    await closeServer(other);
    const retried = await access.retryPorts();
    assert.equal(retried.portProblem, null);
    assert.equal(retried.gatewayRunning, true);
    assert.equal(logs.join('\n').includes(ENGINE_KEY), false);
  } finally {
    await access.stop().catch(() => {});
    await closeServer(other).catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('an older My Agent on the My apps port is named plainly and is not changed', async () => {
  const dataDir = tempDir('phone-access-port-apps-');
  const tsDir = tempDir('phone-access-port-apps-ts-');
  const configFile = writeTailscaleConfig(tsDir, readyTailscaleConfig());
  const gatewayPort = await freePort();
  const other = await startPlainServer((req, res) => {
    if (req.url === '/health' || req.url === '/api/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  const appsPort = other.address().port;
  const access = createPhoneAccess({
    dataDir,
    testProfile: true,
    env: testEnv(configFile, gatewayPort, appsPort),
    getEngine: () => null,
  });
  try {
    const snapshot = await access.start();
    assert.equal(other.listening, true);
    assert.deepEqual(snapshot.portProblem, {
      service: 'apps',
      port: appsPort,
      older: true,
      message: 'The older My Agent on this PC still answers your phone.',
    });
    assert.equal(snapshot.gatewayRunning, false, 'the gateway does not start while My apps is blocked');
    assert.equal(snapshot.appsState, 'blocked');

    await closeServer(other);
    const retried = await access.retryPorts();
    assert.equal(retried.portProblem, null);
    assert.equal(retried.gatewayRunning, false, 'phone access was never switched on, so no gateway port opens');
    assert.equal(retried.appsState, 'ready');
  } finally {
    await access.stop().catch(() => {});
    await closeServer(other).catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});

test('My apps gets PUBLIC_URL when Tailscale is ready, also when phone access is turned on later', async () => {
  const dataDir = tempDir('phone-access-public-');
  const starts = [];
  const stops = [];
  const makePhones = () => {
    const emitter = new EventEmitter();
    return Object.assign(emitter, {
      list: () => [],
      notices: () => [],
      get: () => null,
      add: (name) => ({
        id: '11111111-1111-4111-8111-111111111111',
        name,
        token: 'k'.repeat(43),
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      }),
      cancelPending: () => false,
      authenticate: () => ({ ok: false, status: 401 }),
      close: () => {},
    });
  };
  let tailscaleResult = { state: 'ready', name: TS_NAME, address: `https://${TS_NAME}`, rootShared: false };
  const access = createPhoneAccess({
    dataDir,
    testProfile: true,
    env: {},
    codeWindow: { show: () => {}, close: () => {} },
    createPhonesImpl: makePhones,
    startMyAppsServiceImpl: async (options) => {
      starts.push({ ...options.environment });
      const index = starts.length;
      return {
        port: 4390,
        myApps: () => ({ address: 'http://127.0.0.1:4390', key: 'apps-phone-key' }),
        status: () => ({ state: 'ready', running: true, ready: true }),
        stop: async () => {
          stops.push(index);
        },
      };
    },
    startGatewayImpl: async () => ({ close: async () => {} }),
    createTailscaleImpl: () => ({
      status: async () => tailscaleResult,
      connect: async () => tailscaleResult,
      turnOff: async () => ({ state: 'ready', removed: [] }),
      log: () => {},
    }),
  });
  try {
    const initial = await access.start();
    assert.equal(initial.enabled, false);
    assert.equal(starts.length, 1);
    assert.equal(starts[0].PUBLIC_URL, undefined, 'no public address before Tailscale is ready');

    // Phone access is turned on later: connect gives the public address.
    tailscaleResult = { state: 'ready', name: TS_NAME, address: `https://${TS_NAME}`, rootShared: true };
    await access.addPhone('Alice');
    assert.ok(await waitFor(() => starts.length === 2, 2000), 'My apps starts again with the public address');
    assert.equal(starts[1].PUBLIC_URL, `https://${TS_NAME}`);
    assert.equal(stops.length, 1, 'the service without PUBLIC_URL was stopped first');
    assert.equal(access.publicHost(), TS_NAME);

    // The public address goes away: My apps starts again without PUBLIC_URL.
    tailscaleResult = { state: 'ready', name: TS_NAME, address: `https://${TS_NAME}`, rootShared: false };
    await access.checkAgain();
    assert.ok(await waitFor(() => starts.length === 3, 2000), 'My apps starts again without PUBLIC_URL');
    assert.equal(starts[2].PUBLIC_URL, undefined);
    assert.equal(stops.length, 2);
  } finally {
    await access.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('My apps gets PUBLIC_URL at start when phone access was already on', async () => {
  const dataDir = tempDir('phone-access-public-on-');
  fs.writeFileSync(
    path.join(dataDir, 'phone-access.json'),
    `${JSON.stringify({ version: 1, enabled: true })}\n`,
  );
  const starts = [];
  const access = createPhoneAccess({
    dataDir,
    testProfile: true,
    env: {},
    createPhonesImpl: () => {
      const emitter = new EventEmitter();
      return Object.assign(emitter, {
        list: () => [],
        notices: () => [],
        close: () => {},
      });
    },
    startMyAppsServiceImpl: async (options) => {
      starts.push({ ...options.environment });
      return {
        port: 4391,
        myApps: () => null,
        status: () => ({ state: 'ready', running: true, ready: true }),
        stop: async () => {},
      };
    },
    startGatewayImpl: async () => ({ close: async () => {} }),
    createTailscaleImpl: () => ({
      status: async () => ({ state: 'ready', name: TS_NAME, address: `https://${TS_NAME}`, rootShared: true }),
      connect: async () => ({ state: 'ready', name: TS_NAME, address: `https://${TS_NAME}`, rootShared: true }),
      turnOff: async () => ({ state: 'ready', removed: [] }),
      log: () => {},
    }),
  });
  try {
    await access.start();
    assert.ok(
      await waitFor(() => starts.some((env) => env.PUBLIC_URL === `https://${TS_NAME}`), 3000),
      'My apps is given the public Tailscale address',
    );
    assert.equal(access.publicHost(), TS_NAME);
  } finally {
    await access.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('states with plain words and the two official Tailscale links', async () => {
  const dataDir = tempDir('phone-access-states-');
  const tsDir = tempDir('phone-access-states-ts-');
  const opened = [];
  const configFile = writeTailscaleConfig(tsDir, {
    status: { BackendState: 'Stopped' },
    serve: {},
    calls: [],
  });
  const gatewayPort = await freePort();
  const appsPort = await freePort();
  let engineAvailable = false;
  const access = createPhoneAccess({
    dataDir,
    testProfile: true,
    env: testEnv(configFile, gatewayPort, appsPort),
    openExternal: async (url) => opened.push(url),
    getEngine: () => null,
  });
  try {
    await access.start();
    const missing = await access.checkAgain();
    assert.equal(missing.tailscale.state, 'signed_out');
    assert.equal(access.publicHost(), null);

    await access.installTailscale();
    await access.signInTailscale();
    assert.deepEqual(opened, [TAILSCALE_DOWNLOAD_URL, TAILSCALE_SIGN_IN_URL]);

    fs.writeFileSync(
      configFile,
      JSON.stringify({
        status: {
          BackendState: 'Running',
          Self: { DNSName: `${TS_NAME}.` },
          CertDomains: [TS_NAME],
        },
        serve: {},
        httpsNotEnabled: true,
        httpsLink: `Open https://login.tailscale.com/allow-https?x=1 to allow HTTPS.`,
        calls: [],
      }),
    );
    const https = await access.checkAgain();
    assert.equal(https.tailscale.state, 'https_not_allowed');
    assert.equal(https.tailscale.canOpenLink, true);
    await access.openCheckedLink();
    assert.equal(opened.at(-1), 'https://login.tailscale.com/allow-https?x=1');
    assert.equal(engineAvailable, false);
  } finally {
    await access.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(tsDir, { recursive: true, force: true });
  }
});
