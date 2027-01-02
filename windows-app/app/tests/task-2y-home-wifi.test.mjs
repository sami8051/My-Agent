// TASK-2Y: Optional Home Wi-Fi (LAN) phone access, opt-in only.
// Private LAN address rules, source-IP guard on 0.0.0.0, opt-in persistence,
// Home Wi-Fi QR code, gateway rebinding and the IPC/UI wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  buildConnectText,
  isPrivateLanHost,
  makeConnectCode,
  normalizeConnectAddress,
  pickHomeWifiAddress,
} from '../connect-code.mjs';
import { isLocalOrPrivateIp, startGateway } from '../gateway.mjs';
import { createPhoneAccess } from '../phone-access.mjs';
import { createPhones } from '../phones.mjs';
import { appRoot, freePort, nodDir, waitFor } from './helpers.mjs';

const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function request(port, { method = 'GET', path: urlPath = '/', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { json = null; }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function startFakeEngine() {
  const server = http.createServer((req, res) => {
    const body = JSON.stringify({ ok: true, url: req.url });
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    origin: `http://127.0.0.1:${port}`,
    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      });
    },
  };
}

test('isPrivateLanHost accepts only RFC1918 IPv4 addresses with strict digits', () => {
  for (const allowed of [
    '10.0.0.1',
    '10.255.255.255',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.0.1',
    '192.168.1.223',
  ]) {
    assert.equal(isPrivateLanHost(allowed), true, `${allowed} must be private LAN`);
  }
  for (const rejected of [
    '172.15.255.1',
    '172.32.0.1',
    '192.169.1.1',
    '11.0.0.1',
    '8.8.8.8',
    '127.0.0.1',
    '192.168.1.256',
    '192.168.1.999',
    '192.168.1',
    '192.168.1.1.1',
    '192.168.01.1',
    '192.168.1.a',
    '192.168.1.1:4310',
    '192.168.1.1 ',
    '-1.0.0.0',
    '::1',
    'localhost',
    '',
    null,
    undefined,
    42,
  ]) {
    assert.equal(isPrivateLanHost(rejected), false, `${String(rejected)} must not be private LAN`);
  }
});

test('normalizeConnectAddress allows plain http only for loopback and private LAN hosts', () => {
  assert.deepEqual(normalizeConnectAddress('http://192.168.1.223:4310'), {
    ok: true,
    url: 'http://192.168.1.223:4310',
  });
  assert.deepEqual(normalizeConnectAddress('192.168.1.223:4310'), {
    ok: true,
    url: 'http://192.168.1.223:4310',
  });
  assert.deepEqual(normalizeConnectAddress('10.0.0.5:4310'), {
    ok: true,
    url: 'http://10.0.0.5:4310',
  });
  assert.deepEqual(normalizeConnectAddress('172.20.1.5:4310'), {
    ok: true,
    url: 'http://172.20.1.5:4310',
  });
  assert.deepEqual(normalizeConnectAddress('https://192.168.1.223:4310'), {
    ok: true,
    url: 'https://192.168.1.223:4310',
  });
  assert.deepEqual(normalizeConnectAddress('8.8.8.8:4310'), {
    ok: true,
    url: 'https://8.8.8.8:4310',
  });
  assert.deepEqual(normalizeConnectAddress('example.com'), {
    ok: true,
    url: 'https://example.com',
  });

  for (const rejected of [
    'http://8.8.8.8:4310',
    'http://example.com',
    'http://172.32.0.1:4310',
    'http://192.169.1.1:4310',
    'http://127.0.0.2:4310',
    'http://10.0.0.256:4310',
    'ftp://192.168.1.223:4310',
    'http://192.168.1.223:4310/?x=1',
    'http://192.168.1.223:4310#x',
  ]) {
    assert.equal(normalizeConnectAddress(rejected).ok, false, `${rejected} must be rejected`);
  }

  const code = makeConnectCode({
    address: '192.168.1.223:4310',
    token: 'home-wifi-token-0123456789-abcdefghijklmnop',
  });
  const parsed = JSON.parse(buildConnectText({
    address: 'http://192.168.1.223:4310',
    token: 'home-wifi-token-0123456789-abcdefghijklmnop',
  }));
  assert.equal(parsed.address, 'http://192.168.1.223:4310');
  assert.ok(code.svg.startsWith('<svg'));
  assert.equal(code.svg.includes('home-wifi-token'), false);
  assert.throws(() => buildConnectText({ address: 'http://8.8.8.8:4310', token: 'token' }));
});

test('pickHomeWifiAddress prefers real Wi-Fi or Ethernet over virtual adapters and ranks ranges', () => {
  const mixed = {
    'vEthernet (WSL)': [
      { address: '172.20.0.1', family: 'IPv4', internal: false },
    ],
    'VirtualBox Host-Only Network': [
      { address: '192.168.56.1', family: 'IPv4', internal: false },
    ],
    'Tailscale': [{ address: '192.168.99.9', family: 'IPv4', internal: false }],
    'DockerNAT': [{ address: '172.17.0.1', family: 'IPv4', internal: false }],
    'Loopback Pseudo-Interface': [{ address: '192.168.5.5', family: 'IPv4', internal: false }],
    'Wi-Fi': [
      { address: 'fe80::1', family: 'IPv6', internal: false },
      { address: '169.254.10.2', family: 'IPv4', internal: false },
      { address: '192.168.1.223', family: 'IPv4', internal: false },
    ],
    'Ethernet': [{ address: '10.0.0.8', family: 'IPv4', internal: false }],
  };
  assert.equal(pickHomeWifiAddress(mixed), '192.168.1.223');

  assert.equal(
    pickHomeWifiAddress({
      'Wi-Fi': [{ address: '10.0.0.8', family: 'IPv4', internal: false }],
      'VirtualBox Host-Only Network': [{ address: '192.168.56.1', family: 'IPv4', internal: false }],
    }),
    '10.0.0.8',
    'a real adapter wins over a virtual adapter with a 192.168 address',
  );
  assert.equal(
    pickHomeWifiAddress({
      'Ethernet': [{ address: '172.20.5.6', family: 'IPv4', internal: false }],
      'Wi-Fi': [{ address: '10.1.2.3', family: 'IPv4', internal: false }],
    }),
    '10.1.2.3',
  );
  assert.equal(
    pickHomeWifiAddress({
      'Ethernet': [{ address: '172.20.5.6', family: 'IPv4', internal: false }],
    }),
    '172.20.5.6',
  );
  assert.equal(
    pickHomeWifiAddress({
      'Wi-Fi': [{ address: '192.168.1.50', family: 'IPv4', internal: true }],
      'Ethernet': [{ address: '8.8.8.8', family: 'IPv4', internal: false }],
    }),
    null,
  );
  assert.equal(
    pickHomeWifiAddress({
      'vEthernet (WSL)': [{ address: '192.168.56.1', family: 'IPv4', internal: false }],
    }),
    '192.168.56.1',
    'a virtual adapter is used only when no real adapter has a private address',
  );
  assert.equal(pickHomeWifiAddress({}), null);
  assert.equal(pickHomeWifiAddress(null), null);
  assert.equal(pickHomeWifiAddress({ 'Wi-Fi': 'nope' }), null);
});

test('isLocalOrPrivateIp accepts loopback and private IPv4, IPv6 and mapped IPv6 only', () => {
  for (const allowed of [
    '127.0.0.1',
    '10.0.0.1',
    '10.255.255.254',
    '172.16.0.1',
    '172.31.255.254',
    '192.168.1.234',
    '::1',
    '::ffff:192.168.1.234',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.7',
    '::FFFF:172.20.1.5',
  ]) {
    assert.equal(isLocalOrPrivateIp(allowed), true, `${allowed} must be local or private`);
  }
  for (const rejected of [
    '8.8.8.8',
    '1.1.1.1',
    '::ffff:8.8.8.8',
    '172.32.0.1',
    '192.169.1.1',
    '169.254.1.2',
    '::ffff:169.254.1.2',
    '2001:db8::1',
    '::2',
    'unknown',
    '',
    null,
    undefined,
  ]) {
    assert.equal(isLocalOrPrivateIp(rejected), false, `${String(rejected)} must be refused`);
  }
});

test('startGateway keeps 127.0.0.1 by default and enforces the private source guard on 0.0.0.0', async () => {
  const dir = tempDir('task-2y-gateway-');
  const phones = createPhones({ file: path.join(dir, 'phones.json'), log: () => {}, protectFile: () => true });
  const engine = await startFakeEngine();
  const added = phones.add('Home phone');
  phones.authenticate(added.token, 'setup');
  const auth = { authorization: `Bearer ${added.token}` };
  const baseOptions = {
    engine: () => ({ address: engine.origin, key: 'engine-key-task-2y-0123456789' }),
    myApps: () => null,
    phones,
    log: () => {},
  };
  let defaultGateway = null;
  let homeGateway = null;
  try {
    const defaultPort = await freePort();
    defaultGateway = await startGateway({ ...baseOptions, port: defaultPort });
    assert.equal(defaultGateway.address, '127.0.0.1');
    assert.equal(defaultGateway.server.address().address, '127.0.0.1');
    const normal = await request(defaultPort, {
      path: '/api/state',
      headers: { ...auth, host: `127.0.0.1:${defaultPort}` },
    });
    assert.equal(normal.status, 200, normal.text);

    await assert.rejects(
      () => startGateway({ ...baseOptions, port: 0, host: '192.168.1.223' }),
      /127\.0\.0\.1 or 0\.0\.0\.0/,
    );
    await assert.rejects(
      () => startGateway({ ...baseOptions, port: 0, host: 'localhost' }),
      /127\.0\.0\.1 or 0\.0\.0\.0/,
    );

    const homePort = await freePort();
    homeGateway = await startGateway({ ...baseOptions, port: homePort, host: '0.0.0.0' });
    assert.equal(homeGateway.address, '0.0.0.0');
    assert.equal(homeGateway.server.address().address, '0.0.0.0');

    const missingKey = await request(homePort, {
      path: '/api/state',
      headers: { host: `192.168.1.223:${homePort}` },
    });
    assert.equal(missingKey.status, 401, 'LAN Host header is accepted; auth is still required');

    const wrongKey = await request(homePort, {
      path: '/api/state',
      headers: { authorization: 'Bearer wrong-key', host: `192.168.1.223:${homePort}` },
    });
    assert.equal(wrongKey.status, 401);

    const viaLanHost = await request(homePort, {
      path: '/api/state',
      headers: { ...auth, host: `192.168.1.223:${homePort}` },
    });
    assert.equal(viaLanHost.status, 200, viaLanHost.text);
    assert.equal(viaLanHost.json.ok, true);

    const viaLoopback = await request(homePort, {
      path: '/api/state',
      headers: { ...auth, host: `127.0.0.1:${homePort}` },
    });
    assert.equal(viaLoopback.status, 200, 'Tailscale Serve on loopback still works');

    const publicHost = await request(homePort, {
      path: '/api/state',
      headers: { ...auth, host: `evil.example:${homePort}` },
    });
    assert.equal(publicHost.status, 403);
    const wrongPort = await request(homePort, {
      path: '/api/state',
      headers: { ...auth, host: `192.168.1.223:${homePort + 1}` },
    });
    assert.equal(wrongPort.status, 403);

    const fakeResponse = () => ({
      writableEnded: false,
      destroyed: false,
      status: 0,
      body: '',
      req: { method: 'GET' },
      on() {},
      writeHead(status) { this.status = status; },
      end(body) {
        this.body = Buffer.isBuffer(body) ? body.toString('utf8') : String(body || '');
        this.writableEnded = true;
      },
    });
    const emitRequest = (remoteAddress, hostHeader) => {
      const res = fakeResponse();
      homeGateway.server.emit('request', {
        socket: { remoteAddress, on() {}, write() {}, end() {} },
        headers: { host: hostHeader },
        rawHeaders: [],
        resume() {},
        method: 'GET',
        url: '/api/state',
        on() {},
      }, res);
      return res;
    };

    const publicRemote = emitRequest('8.8.8.8', `192.168.1.223:${homePort}`);
    assert.equal(publicRemote.status, 403);
    assert.equal(publicRemote.body, 'Only devices on your home Wi-Fi can connect here.');
    assert.equal(publicRemote.writableEnded, true);

    const mappedPublic = emitRequest('::ffff:8.8.8.8', `192.168.1.223:${homePort}`);
    assert.equal(mappedPublic.status, 403);

    const privateRemote = emitRequest('192.168.1.50', `192.168.1.223:${homePort}`);
    assert.equal(privateRemote.status, 401, 'a private LAN source passes the guard and still needs a key');

    const mappedPrivate = emitRequest('::ffff:192.168.1.50', `192.168.1.223:${homePort}`);
    assert.equal(mappedPrivate.status, 401, 'a mapped private LAN source passes the guard');

    const fakeSocket = () => ({
      written: [],
      destroyed: false,
      write(text) { this.written.push(String(text)); },
      destroy() { this.destroyed = true; },
    });
    const publicUpgrade = fakeSocket();
    homeGateway.server.emit('upgrade', { socket: { remoteAddress: '203.0.113.9' } }, publicUpgrade);
    assert.ok(publicUpgrade.written.join('').startsWith('HTTP/1.1 403'));
    assert.ok(publicUpgrade.written.join('').includes('Only devices on your home Wi-Fi can connect here.'));
    assert.equal(publicUpgrade.destroyed, true);

    const privateUpgrade = fakeSocket();
    homeGateway.server.emit('upgrade', { socket: { remoteAddress: '192.168.1.50' } }, privateUpgrade);
    assert.ok(privateUpgrade.written.join('').startsWith('HTTP/1.1 404'));
    assert.equal(privateUpgrade.destroyed, true);

    const defaultUpgrade = fakeSocket();
    defaultGateway.server.emit('upgrade', { socket: { remoteAddress: '203.0.113.9' } }, defaultUpgrade);
    assert.ok(defaultUpgrade.written.join('').startsWith('HTTP/1.1 404'), 'default loopback host keeps the upgrade rule');
  } finally {
    if (homeGateway) await homeGateway.close();
    if (defaultGateway) await defaultGateway.close();
    await engine.close();
    phones.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Home Wi-Fi preference persists, rebinds the gateway, and makes a Home Wi-Fi QR code', async () => {
  const dataDir = tempDir('task-2y-home-');
  const gatewayStarts = [];
  const gatewayCloses = [];
  const codeWindowEvents = [];
  const captured = [];
  const network = () => ({
    'vEthernet (WSL)': [{ address: '172.20.0.1', family: 'IPv4', internal: false }],
    'Tailscale': [{ address: '192.168.99.9', family: 'IPv4', internal: false }],
    'Wi-Fi': [{ address: '192.168.1.223', family: 'IPv4', internal: false }],
  });
  const access = createPhoneAccess({
    dataDir,
    testProfile: true,
    env: {},
    log: () => {},
    getNetworkInterfaces: network,
    phonesOptions: { protectFile: () => true },
    codeWindow: {
      show: (value) => codeWindowEvents.push(value),
      close: () => {},
    },
    makeConnectCodeImpl: (options) => {
      const result = makeConnectCode(options);
      captured.push(result);
      return result;
    },
    startMyAppsServiceImpl: async () => ({
      port: 4390,
      myApps: () => null,
      status: () => ({ state: 'ready' }),
      stop: async () => {},
    }),
    startGatewayImpl: async (options) => {
      const instance = {
        port: options.port,
        address: options.host || '127.0.0.1',
        close: async () => { gatewayCloses.push(options.host || '127.0.0.1'); },
      };
      gatewayStarts.push({ port: options.port, host: options.host });
      return instance;
    },
    createTailscaleImpl: () => ({
      status: async () => ({ state: 'signed_out', message: 'Sign in to Tailscale on this PC.' }),
      connect: async () => ({ state: 'signed_out', message: 'Sign in to Tailscale on this PC.' }),
      turnOff: async () => ({ state: 'ready', removed: [] }),
      log: () => {},
    }),
  });
  try {
    const initial = await access.start();
    assert.equal(initial.homeWifiEnabled, false);
    assert.equal(initial.homeWifiAddress, null);
    assert.equal(initial.homeWifiQrSvg, null);
    assert.equal(gatewayStarts.length, 0, 'the default stays Tailscale-only and starts no gateway');

    await assert.rejects(() => access.setHomeWifi('yes'), /on or off/i);
    await assert.rejects(() => access.setHomeWifi(1), /on or off/i);

    const on = await access.setHomeWifi(true);
    assert.equal(on.homeWifiEnabled, true);
    assert.equal(on.homeWifiAddress, 'http://192.168.1.223:4310');
    assert.equal(on.homeWifiQrSvg, null, 'no Home Wi-Fi QR code before a pairing code is active');
    assert.equal(gatewayStarts.length, 1);
    assert.deepEqual(gatewayStarts[0], { port: 4310, host: '0.0.0.0' });
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(dataDir, 'phone-access.json'), 'utf8')),
      { version: 1, enabled: true, homeWifiEnabled: true },
    );

    const added = await access.addPhone('Sam', { mode: 'home-wifi' });
    assert.equal(added.pending.name, 'Sam');
    assert.equal(added.homeWifiEnabled, true);
    assert.equal(added.homeWifiAddress, 'http://192.168.1.223:4310');
    assert.equal(typeof added.homeWifiQrSvg, 'string');
    assert.ok(added.homeWifiQrSvg.startsWith('<svg'));
    assert.equal(codeWindowEvents.length, 1);
    assert.ok(codeWindowEvents[0].svg.startsWith('<svg'));
    const codeWindowText = captured[0].text;
    const parsedCode = JSON.parse(codeWindowText);
    assert.equal(parsedCode.address, 'http://192.168.1.223:4310');
    assert.ok(parsedCode.token.length >= 43);
    assert.ok(captured.every((entry) => JSON.parse(entry.text).address === 'http://192.168.1.223:4310'));
    const snapshotText = JSON.stringify(added);
    assert.equal(snapshotText.includes(parsedCode.token), false, 'the phone key is not in the snapshot');
    assert.equal(snapshotText.includes(codeWindowText), false, 'the code text is not in the snapshot');

    const off = await access.setHomeWifi(false);
    assert.equal(off.homeWifiEnabled, false);
    assert.equal(off.homeWifiAddress, null);
    assert.equal(off.homeWifiQrSvg, null);
    assert.equal(gatewayCloses.length, 1);
    assert.equal(gatewayStarts.length, 2);
    assert.deepEqual(gatewayStarts[1], { port: 4310, host: '127.0.0.1' });
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(dataDir, 'phone-access.json'), 'utf8')),
      { version: 1, enabled: true },
      'turning Home Wi-Fi off keeps phone access on with the default loopback bind',
    );

    const sameAgain = await access.setHomeWifi(false);
    assert.equal(sameAgain.homeWifiEnabled, false);
    assert.equal(gatewayStarts.length, 2, 'no extra restart when the value did not change');

    await access.stop();
  } finally {
    await access.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('a saved Home Wi-Fi setting starts the gateway on 0.0.0.0 and stays off for the default state', async () => {
  const dataDir = tempDir('task-2y-saved-');
  fs.writeFileSync(
    path.join(dataDir, 'phone-access.json'),
    `${JSON.stringify({ version: 1, enabled: true, homeWifiEnabled: true })}\n`,
  );
  const starts = [];
  const access = createPhoneAccess({
    dataDir,
    testProfile: true,
    env: {},
    log: () => {},
    getNetworkInterfaces: () => ({
      'Wi-Fi': [{ address: '10.0.0.9', family: 'IPv4', internal: false }],
    }),
    phonesOptions: { protectFile: () => true },
    startMyAppsServiceImpl: async () => ({
      port: 4391,
      myApps: () => null,
      status: () => ({ state: 'ready' }),
      stop: async () => {},
    }),
    startGatewayImpl: async (options) => {
      starts.push({ port: options.port, host: options.host });
      return { close: async () => {} };
    },
    createTailscaleImpl: () => ({
      status: async () => ({ state: 'signed_out' }),
      connect: async () => ({ state: 'signed_out' }),
      turnOff: async () => ({ state: 'ready', removed: [] }),
      log: () => {},
    }),
  });
  try {
    const snapshot = await access.start();
    assert.equal(snapshot.homeWifiEnabled, true);
    assert.equal(snapshot.homeWifiAddress, 'http://10.0.0.9:4310');
    assert.equal(starts.length, 1);
    assert.deepEqual(starts[0], { port: 4310, host: '0.0.0.0' });
  } finally {
    await access.stop().catch(() => {});
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Home Wi-Fi IPC, preload, bridge, UI and patch 45 are wired with the owner guard', () => {
  const main = read('desktop/main/main.mjs');
  assert.match(
    main,
    /ipcMain\.handle\('myagent:phones:set-home-wifi', async \(event, enabled\) => \{\n\s+if \(!isEngine\(event\)\) throw new Error\('This action is unavailable\.'\);\n\s+if \(typeof enabled !== 'boolean'\) throw new Error\('Choose on or off\.'\);\n\s+if \(!phoneAccess\) throw new Error\('Phone access is not ready\. Try again\.'\);\n\s+return phoneAccess\.setHomeWifi\(enabled\);/,
  );
  assert.match(
    main,
    /ipcMain\.handle\('myagent:phones:add', async \(event, name, mode, audience\) => \{\n\s+if \(!isEngine\(event\)\) throw new Error\('This action is unavailable\.'\);\n\s+if \(!phoneAccess\) throw new Error\('Phone access is not ready\. Try again\.'\);\n\s+return phoneAccess\.addPhone\(name, \{\n\s+\.\.\.\(mode \? \{ mode \} : \{\}\),\n\s+\.\.\.\(audience \? \{ audience \} : \{\}\),\n\s+\}\);/,
  );

  const preload = read('desktop/preload/engine.cjs');
  for (const needed of [
    "add: (name, mode, audience) => invoke('myagent:phones:add', name, mode, audience),",
    "setHomeWifi: (enabled) => invoke('myagent:phones:set-home-wifi', enabled),",
  ]) {
    assert.ok(preload.includes(needed), `preload is missing: ${needed}`);
  }

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'homeWifiEnabled: boolean;',
    'homeWifiAddress: string | null;',
    'homeWifiQrSvg: string | null;',
    "add(\n      name: string,\n      mode?: 'tailscale' | 'home-wifi',\n      audience?: 'owner' | 'member',\n    ): Promise<PhoneAccessSnapshot>;",
    'setHomeWifi(enabled: boolean): Promise<PhoneAccessSnapshot>;',
  ]) {
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }
  assert.equal(bridge.includes('myagent:phones:set-home-wifi'), false, 'the bridge must not name IPC channels');

  const page = read('src/web/pages/phones.tsx');
  for (const needed of [
    'Allow phones on Home Wi-Fi (no Tailscale)',
    'Works only on your home Wi-Fi. Traffic on your home Wi-Fi uses plain HTTP; use',
    'Tailscale outside home.',
    'Home Wi-Fi address:',
    'Show Home Wi-Fi QR code',
    'Hide Home Wi-Fi QR code',
    'role="switch"',
    'aria-checked={snapshot.homeWifiEnabled}',
    'bridge.phones.setHomeWifi(enabled)',
    'snapshot.homeWifiAddress',
    'snapshot.homeWifiQrSvg',
    "bridge.phones.add(name.trim(), chosen, audience)",
    'Home Wi-Fi (at home, no Tailscale)',
  ]) {
    assert.ok(page.includes(needed), `phones.tsx is missing: ${needed}`);
  }
  assert.equal(page.includes('myagent:phones:'), false, 'the page must not name IPC channels');

  const css = read('src/web/pages/phones.css');
  for (const needed of ['.ma-home-wifi', '.ma-switch', '.ma-home-wifi-qr-svg', '.ma-mode-picker']) {
    assert.ok(css.includes(needed), `phones.css is missing: ${needed}`);
  }

  const patchFile = path.join(appRoot, 'rebrand', 'patches', '45-task-2y-home-wifi.patch');
  assert.equal(fs.existsSync(patchFile), true, 'patch 45 must exist');
  const patchText = fs.readFileSync(patchFile, 'utf8');
  for (const needed of [
    'myagent:phones:set-home-wifi',
    'myagent:phones:add',
    'isEngine(event)',
    'desktop/preload/engine.cjs',
    'src/web/lib/myagent-desktop.ts',
    'src/web/pages/phones.tsx',
    'src/web/pages/phones.css',
    'Allow phones on Home Wi-Fi (no Tailscale)',
    'homeWifiAddress',
    'homeWifiQrSvg',
    'setHomeWifi(enabled)',
  ]) {
    assert.ok(patchText.includes(needed), `patch 45 is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(patchText), false, 'patch 45 must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(patchText), false, 'patch 45 must not say old names');

  for (const file of ['app/connect-code.mjs', 'app/gateway.mjs', 'app/phone-access.mjs']) {
    const text = fs.readFileSync(path.join(appRoot, file), 'utf8');
    assert.equal(/\bTODO\b|\bFIXME\b/.test(text), false, `${file} must have no TODO`);
  }
  const gatewayText = fs.readFileSync(path.join(appRoot, 'app', 'gateway.mjs'), 'utf8');
  assert.ok(gatewayText.includes("Only devices on your home Wi-Fi can connect here."));
  assert.equal(gatewayText.includes("server.listen(port, '127.0.0.1'"), false, 'the gateway must use the host option');
});
