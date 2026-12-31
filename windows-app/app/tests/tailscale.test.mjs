import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTailscale, extractLoginLink, TailscaleError } from '../tailscale.mjs';

const SCRIPT = path.join(import.meta.dirname, 'fake-tailscale.mjs');
const GATEWAY_PORT = 45123;
const HOST = 'pc.tail1234.ts.net';
const BASE_STATUS = { BackendState: 'Running', Self: { DNSName: `${HOST}.` }, CertDomains: [HOST] };
const ROOT = `http://127.0.0.1:${GATEWAY_PORT}`;
const OLD_APPS = 'http://127.0.0.1:4320';

function makeEnv(initial = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tailscale-test-'));
  const configFile = path.join(dir, 'config.json');
  const config = {
    status: BASE_STATUS,
    serve: {},
    calls: [],
    ...initial,
  };
  fs.writeFileSync(configFile, JSON.stringify(config));
  const spawned = [];
  const spawnImpl = (file, args, options) => {
    spawned.push({ file, args, options });
    return spawn(file, args, options);
  };
  const client = createTailscale({
    command: process.execPath,
    baseArgs: [SCRIPT],
    gatewayPort: GATEWAY_PORT,
    timeLimitMs: 5000,
    env: { ...process.env, FAKE_TS_CONFIG: configFile },
    spawnImpl,
  });
  const readConfig = () => JSON.parse(fs.readFileSync(configFile, 'utf8'));
  const writeConfig = (patch) => {
    const current = readConfig();
    fs.writeFileSync(configFile, JSON.stringify({ ...current, ...patch }));
  };
  const cleanup = () => {
    client.close?.();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { dir, configFile, client, readConfig, writeConfig, spawned, cleanup };
}

function serveWith(handlers, allowFunnel) {
  return {
    Web: { [`${HOST}:443`]: { Handlers: handlers } },
    ...(allowFunnel ? { AllowFunnel: { [`${HOST}:443`]: true } } : {}),
  };
}

function proxyValues(handlers) {
  return Object.values(handlers).map((entry) => (entry && entry.Proxy) || '').filter(Boolean);
}

test('missing Tailscale gives the missing state', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tailscale-missing-'));
  try {
    const client = createTailscale({
      command: path.join(dir, 'no-such-tailscale.exe'),
      gatewayPort: GATEWAY_PORT,
    });
    const result = await client.status();
    assert.equal(result.state, 'missing');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('signed out and no name states', async () => {
  const env = makeEnv({ status: { BackendState: 'NeedsLogin', Self: {} } });
  try {
    assert.equal((await env.client.status()).state, 'signed_out');
    env.writeConfig({ status: { BackendState: 'Stopped', Self: {} } });
    assert.equal((await env.client.status()).state, 'signed_out');
    env.writeConfig({ status: { BackendState: 'Running', Self: { DNSName: '' }, CertDomains: [] } });
    assert.equal((await env.client.status()).state, 'no_name');
    env.writeConfig({ status: { BackendState: 'Running', Self: { DNSName: 'pc.example.com.' }, CertDomains: [] } });
    assert.equal((await env.client.status()).state, 'no_name');
    env.writeConfig({ status: { BackendState: 'Running', Self: { DNSName: 'pc.ts.net.evil.example.' }, CertDomains: [] } });
    assert.equal((await env.client.status()).state, 'no_name');
  } finally {
    env.cleanup();
  }
});

test('missing CertDomains is not treated as HTTPS allowed', async () => {
  const env = makeEnv({
    status: { BackendState: 'Running', Self: { DNSName: `${HOST}.` } },
  });
  try {
    const result = await env.client.status();
    assert.equal(result.state, 'https_not_allowed');
  } finally {
    env.cleanup();
  }
});

test('HTTPS not allowed yet gives the link Tailscale prints, and only that host', async () => {
  const env = makeEnv({
    status: { BackendState: 'Running', Self: { DNSName: `${HOST}.` }, CertDomains: [] },
    httpsNotEnabled: true,
    httpsLink: 'Open this: https://login.tailscale.com/f/https?node=abc (and nothing else)',
  });
  try {
    const status = await env.client.status();
    assert.equal(status.state, 'https_not_allowed');
    assert.equal(status.link, null);
    const result = await env.client.connect();
    assert.equal(result.state, 'https_not_allowed');
    assert.equal(result.link, 'https://login.tailscale.com/f/https?node=abc');
    const calls = env.readConfig().calls;
    assert.deepEqual(calls, [
      ['status', '--json'],
      ['status', '--json'],
      ['serve', 'status', '--json'],
      ['serve', '--bg', String(GATEWAY_PORT)],
    ]);

    env.writeConfig({
      serve: {},
      status: { BackendState: 'Running', Self: { DNSName: `${HOST}.` }, CertDomains: [] },
      httpsNotEnabled: true,
      httpsLink: 'Go to https://login.tailscale.com.evil.example/f/https and http://login.tailscale.com/f/https',
    });
    await assert.rejects(() => env.client.connect(), (err) => err instanceof TailscaleError && err.code === 'SERVE_FAILED');
  } finally {
    env.cleanup();
  }
});

test('extractLoginLink accepts only https://login.tailscale.com/', () => {
  assert.equal(extractLoginLink('see https://login.tailscale.com/f/serve?node=1.'), 'https://login.tailscale.com/f/serve?node=1');
  assert.equal(extractLoginLink('https://login.tailscale.com.evil.example/x'), null);
  assert.equal(extractLoginLink('http://login.tailscale.com/f/serve'), null);
  assert.equal(extractLoginLink('https://evil.example/https://login.tailscale.com/x'), null);
  assert.equal(extractLoginLink('no link here'), null);
});

test('connect opens exactly one share: / to the gateway', async () => {
  const env = makeEnv();
  try {
    const before = await env.client.status();
    assert.equal(before.state, 'ready');
    assert.equal(before.rootShared, false);
    assert.equal(before.old_apps_share, false);

    const result = await env.client.connect();
    assert.equal(result.state, 'ready');
    assert.equal(result.address, `https://${HOST}`);
    assert.equal(result.rootShared, true);
    assert.equal(result.old_apps_share, false);
    assert.equal(result.changed, true);
    assert.equal(result.danger, undefined);

    const config = env.readConfig();
    const handlers = config.serve.Web[`${HOST}:443`].Handlers;
    assert.deepEqual(Object.keys(handlers), ['/']);
    assert.deepEqual(handlers['/'], { Proxy: ROOT });
    for (const value of proxyValues(handlers)) {
      assert.ok(!value.includes(':4320'), `no Tailscale proxy may point at 4320: ${value}`);
      assert.equal(value, ROOT);
    }
    assert.ok(config.calls.some((call) => JSON.stringify(call) === JSON.stringify(['serve', '--bg', String(GATEWAY_PORT)])));
    assert.ok(!config.calls.some((call) => call.includes('--set-path')));
    for (const call of config.calls) {
      assert.ok(!call.includes('reset'));
      assert.ok(!call.includes('funnel'));
    }
    for (const item of env.spawned) {
      assert.equal(item.options.shell, false, 'never through a shell');
      assert.ok(Array.isArray(item.args));
      assert.ok(item.args.every((arg) => typeof arg === 'string'));
    }

    const callsBeforeAgain = env.readConfig().calls.length;
    const again = await env.client.connect();
    assert.equal(again.state, 'ready');
    assert.equal(again.changed, false);
    const laterCalls = env.readConfig().calls.slice(callsBeforeAgain);
    assert.ok(laterCalls.length > 0);
    assert.ok(laterCalls.every((call) => !(call[0] === 'serve' && call[1] === '--bg')), 'a second connect changes nothing');
  } finally {
    env.cleanup();
  }
});

test('connect changes nothing when the root already points to the gateway', async () => {
  const env = makeEnv({ serve: serveWith({ '/': { Proxy: ROOT } }) });
  try {
    const status = await env.client.status();
    assert.equal(status.state, 'ready');
    assert.equal(status.rootShared, true);
    const result = await env.client.connect();
    assert.equal(result.state, 'ready');
    assert.equal(result.changed, false);
    const serveCalls = env.readConfig().calls.filter((call) => call[0] === 'serve' && call[1] === '--bg');
    assert.equal(serveCalls.length, 0);
    assert.ok(env.readConfig().calls.every((call) => !call.includes('--set-path')));
  } finally {
    env.cleanup();
  }
});

test('the old Docker /my-apps share is reported and removed, and only that one', async () => {
  const env = makeEnv({
    serve: serveWith({
      '/': { Proxy: ROOT },
      '/my-apps': { Proxy: OLD_APPS },
    }),
  });
  try {
    const before = await env.client.status();
    assert.equal(before.state, 'ready');
    assert.equal(before.rootShared, true);
    assert.equal(before.old_apps_share, true);

    const result = await env.client.connect();
    assert.equal(result.state, 'ready');
    assert.equal(result.old_apps_share, false);
    assert.equal(result.changed, true);
    const config = env.readConfig();
    const handlers = config.serve.Web[`${HOST}:443`].Handlers;
    assert.deepEqual(Object.keys(handlers), ['/']);
    assert.deepEqual(handlers['/'], { Proxy: ROOT });
    assert.ok(!JSON.stringify(handlers).includes(':4320'));
    const offCalls = config.calls.filter((call) => call.includes('off'));
    assert.deepEqual(offCalls, [['serve', '--set-path', '/my-apps', 'off']]);
    assert.ok(config.calls.every((call) => !(call[0] === 'serve' && call[1] === '--bg')));
  } finally {
    env.cleanup();
  }
});

test('the old /my-apps share is removed when the root share is missing', async () => {
  const env = makeEnv({
    serve: serveWith({ '/my-apps': { Proxy: OLD_APPS } }),
  });
  try {
    const before = await env.client.status();
    assert.equal(before.state, 'ready');
    assert.equal(before.rootShared, false);
    assert.equal(before.old_apps_share, true);
    const result = await env.client.connect();
    assert.equal(result.state, 'ready');
    assert.equal(result.rootShared, true);
    assert.equal(result.old_apps_share, false);
    assert.equal(result.changed, true);
    const config = env.readConfig();
    const handlers = config.serve.Web[`${HOST}:443`].Handlers;
    assert.deepEqual(Object.keys(handlers), ['/']);
    assert.deepEqual(handlers['/'], { Proxy: ROOT });
    assert.ok(config.calls.some((call) => JSON.stringify(call) === JSON.stringify(['serve', '--bg', String(GATEWAY_PORT)])));
    assert.ok(config.calls.some((call) => JSON.stringify(call) === JSON.stringify(['serve', '--set-path', '/my-apps', 'off'])));
  } finally {
    env.cleanup();
  }
});

test('an address used by something else is reported and nothing is changed', async () => {
  for (const handlers of [
    { '/': { Proxy: 'http://127.0.0.1:9999' } },
    { '/': { Proxy: ROOT }, '/my-apps': { Proxy: 'http://127.0.0.1:9998' } },
    { '/': { Proxy: ROOT }, '/other': { Proxy: 'http://127.0.0.1:4321' } },
  ]) {
    const env = makeEnv({ serve: serveWith(handlers) });
    try {
      const before = JSON.stringify(env.readConfig().serve);
      const status = await env.client.status();
      assert.equal(status.state, 'address_in_use');
      assert.equal(status.old_apps_share, false);
      const result = await env.client.connect();
      assert.equal(result.state, 'address_in_use');
      assert.equal(result.changed, false);
      const config = env.readConfig();
      assert.equal(JSON.stringify(config.serve), before, 'serve configuration is unchanged');
      assert.ok(config.calls.every((call) => !(call[0] === 'serve' && call[1] === '--bg')), 'no serve mutation');
      assert.ok(config.calls.every((call) => !call.includes('off') && !call.includes('--set-path')));
    } finally {
      env.cleanup();
    }
  }
});

test('Funnel on for this address is a blocked non-ready state and nothing is changed', async () => {
  const env = makeEnv({ serve: serveWith({ '/': { Proxy: ROOT } }, true) });
  try {
    const status = await env.client.status();
    assert.notEqual(status.state, 'ready');
    assert.equal(status.state, 'blocked_funnel');
    assert.equal(status.danger.code, 'funnel');
    const result = await env.client.connect();
    assert.notEqual(result.state, 'ready');
    assert.equal(result.state, 'blocked_funnel');
    assert.equal(result.danger.code, 'funnel');
    assert.equal(result.changed, false);
    const config = env.readConfig();
    assert.ok(config.calls.every((call) => !call.includes('funnel') && !call.includes('reset')));
    assert.ok(config.calls.every((call) => !(call[0] === 'serve' && call[1] === '--bg')));
  } finally {
    env.cleanup();
  }
});

test('turnOff removes only our root path and the old 4320 /my-apps share', async () => {
  const env = makeEnv({
    serve: serveWith({
      '/': { Proxy: ROOT },
      '/my-apps': { Proxy: OLD_APPS },
      '/other': { Proxy: 'http://127.0.0.1:9999' },
    }),
  });
  try {
    const result = await env.client.turnOff();
    assert.deepEqual(result.removed.sort(), ['/', '/my-apps']);
    const config = env.readConfig();
    const handlers = config.serve.Web[`${HOST}:443`].Handlers;
    assert.equal(handlers['/'], undefined);
    assert.equal(handlers['/my-apps'], undefined);
    assert.deepEqual(handlers['/other'], { Proxy: 'http://127.0.0.1:9999' });
    const offCalls = config.calls.filter((call) => call.includes('off'));
    assert.deepEqual(offCalls, [
      ['serve', '--set-path', '/', 'off'],
      ['serve', '--set-path', '/my-apps', 'off'],
    ]);
    assert.ok(config.calls.every((call) => !call.includes('reset') && !call.includes('funnel')));
  } finally {
    env.cleanup();
  }

  const changed = makeEnv({
    serve: serveWith({
      '/': { Proxy: 'http://127.0.0.1:9999' },
      '/my-apps': { Proxy: 'http://127.0.0.1:9998' },
    }),
  });
  try {
    const result = await changed.client.turnOff();
    assert.deepEqual(result.removed, []);
    const handlers = changed.readConfig().serve.Web[`${HOST}:443`].Handlers;
    assert.deepEqual(handlers['/'], { Proxy: 'http://127.0.0.1:9999' });
    assert.deepEqual(handlers['/my-apps'], { Proxy: 'http://127.0.0.1:9998' });
  } finally {
    changed.cleanup();
  }
});

test('serve status failures and unexpected output are unknown and change nothing', async () => {
  for (const configPatch of [
    { serveStatusExit: 1 },
    { serveStatusRaw: 'not json' },
    { serveStatusRaw: 'null' },
    { serveStatusRaw: '[]' },
  ]) {
    const env = makeEnv(configPatch);
    try {
      const status = await env.client.status();
      assert.equal(status.state, 'unknown');
      const result = await env.client.connect();
      assert.equal(result.state, 'unknown');
      assert.equal(result.changed, false);
      const off = await env.client.turnOff();
      assert.equal(off.state, 'unknown');
      assert.deepEqual(off.removed, []);
      const calls = env.readConfig().calls;
      assert.ok(calls.every((call) => !(call[0] === 'serve' && call[1] === '--bg')), 'no serve mutation');
      assert.ok(calls.every((call) => !call.includes('off') && !call.includes('--set-path')));
    } finally {
      env.cleanup();
    }
  }
});

test('exit code 0 with empty output or {} means no share', async () => {
  for (const raw of ['', '{}']) {
    const env = makeEnv({ serveStatusRawOnce: raw });
    try {
      const status = await env.client.status();
      assert.equal(status.state, 'ready');
      assert.equal(status.rootShared, false);
      assert.equal(status.old_apps_share, false);
      const result = await env.client.connect();
      assert.equal(result.state, 'ready');
      assert.equal(result.rootShared, true);
      assert.equal(result.changed, true);
      const handlers = env.readConfig().serve.Web[`${HOST}:443`].Handlers;
      assert.deepEqual(handlers['/'], { Proxy: ROOT });
      assert.ok(!JSON.stringify(handlers).includes(':4320'));
    } finally {
      env.cleanup();
    }
  }
});

test('every command has a time limit', async () => {
  const env = makeEnv({ delayMs: 1500 });
  try {
    const started = Date.now();
    const client = createTailscale({
      command: process.execPath,
      baseArgs: [SCRIPT],
      gatewayPort: GATEWAY_PORT,
      timeLimitMs: 70,
      env: { ...process.env, FAKE_TS_CONFIG: env.configFile },
    });
    await assert.rejects(() => client.status(), (err) => err instanceof TailscaleError && err.code === 'TIMEOUT');
    assert.ok(Date.now() - started < 1000, 'the call stops near its time limit');
  } finally {
    env.cleanup();
  }
});

test('the time limit settles even when a killed child leaves its output pipes open', async () => {
  const env = makeEnv({ holdPipes: true, delayMs: 5000 });
  try {
    const client = createTailscale({
      command: process.execPath,
      baseArgs: [SCRIPT],
      gatewayPort: GATEWAY_PORT,
      timeLimitMs: 120,
      env: { ...process.env, FAKE_TS_CONFIG: env.configFile },
    });
    const started = Date.now();
    await assert.rejects(
      () => client.status(),
      (err) => err instanceof TailscaleError && err.code === 'TIMEOUT',
    );
    assert.ok(Date.now() - started < 1500, 'the call settles near its time limit, not after the pipes close');
  } finally {
    env.cleanup();
  }
});
