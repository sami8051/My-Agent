import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { startMyAppsService } from '../my-apps-service.mjs';
import { freePort, sleep, waitFor } from './helpers.mjs';

const ENGINE_KEY = 'engine-secret-key-for-tests-0123456789';

function windowsAclEntries(file) {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const out = execFileSync(path.join(root, 'System32', 'icacls.exe'), [file], { encoding: 'utf8', windowsHide: true });
  const entries = [];
  for (const rawLine of out.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(.*?):((?:\([A-Z,]+\))+)$/.exec(line);
    if (match) entries.push({ principal: match[1].trim(), perms: match[2] });
  }
  return { out, entries };
}

function currentWindowsIdentity() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const who = execFileSync(path.join(root, 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
    encoding: 'utf8',
    windowsHide: true,
  }).trim();
  const sidMatch = /"(S-1-[0-9-]+)"/.exec(who);
  const name = execFileSync(path.join(root, 'System32', 'whoami.exe'), [], { encoding: 'utf8', windowsHide: true }).trim();
  return { sid: sidMatch ? sidMatch[1] : '', name };
}

function json(res, status, value) {
  const text = JSON.stringify(value);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

async function startFakeEngine({ apps = [], failFirstMcp = false } = {}) {
  let appsList = apps;
  let mcpCount = 0;
  const calls = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body = null;
      if (raw.trim() !== '') {
        try { body = JSON.parse(raw); } catch { body = null; }
      }
      calls.push({ method: req.method, url: req.url, headers: { ...req.headers }, raw, body });
      if (req.method === 'GET' && req.url === '/api/apps') return json(res, 200, appsList);
      if (req.method === 'POST' && req.url === '/api/apps/mcp') {
        mcpCount += 1;
        if (failFirstMcp && mcpCount === 1) return json(res, 500, { error: 'not yet' });
        return json(res, 200, { id: 'conn-1' });
      }
      if (req.method === 'POST' && req.url.startsWith('/api/apps/discovery/') && req.url.endsWith('/complete')) {
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { error: 'not found' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    server,
    port,
    calls,
    setApps(value) { appsList = value; },
    info() {
      return { address: `http://127.0.0.1:${port}`, key: ENGINE_KEY };
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

async function fetchHealth(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    await res.text();
    return res.status;
  } catch {
    return null;
  }
}

test('starts the real My apps server with own keys in the environment only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-svc-'));
  const port = await freePort();
  const spawned = [];
  const lines = [];
  const spawnImpl = (file, args, options) => {
    spawned.push({ file, args, options });
    return spawn(file, args, options);
  };
  let service;
  try {
    service = await startMyAppsService({
      dataDir: dir,
      port,
      spawnImpl,
      log: (line) => lines.push(line),
      engine: () => null,
      registerRetryMs: 60000,
      environment: { TZ: 'UTC', OPENROUTER_ORIGIN: 'http://127.0.0.1:9' },
    });
    const target = service.myApps();
    assert.ok(target);
    assert.equal(target.address, `http://127.0.0.1:${port}`);
    assert.ok(target.key.length >= 43);
    assert.equal(spawned.length, 1);
    const record = spawned[0];
    assert.equal(record.file, process.execPath);
    assert.equal(record.options.shell, false);
    assert.equal(record.options.windowsHide, true);
    assert.ok(record.options.stdio.includes('ipc'), 'clean stop message and parent disconnect');
    assert.equal(record.args.length, 1);
    assert.ok(record.args[0].endsWith('server.mjs'));
    assert.ok(!record.args.join(' ').includes(target.key), 'no key in the command line');
    const env = record.options.env;
    assert.equal(env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(env.HOST, '127.0.0.1');
    assert.equal(env.PORT, String(port));
    assert.equal(path.resolve(env.DATA_FILE), path.resolve(dir, 'my-apps.db'));
    assert.equal(env.TZ, 'UTC');
    assert.equal(env.OPENROUTER_ORIGIN, 'http://127.0.0.1:9');
    const expectedSha = createHash('sha256').update(target.key, 'utf8').digest('hex');
    assert.equal(env.PHONE_KEY_SHA256, expectedSha);
    assert.ok(env.MCP_KEY.length >= 32);
    assert.ok(!record.args.join(' ').includes(env.MCP_KEY), 'MCP key is not in the command line');
    assert.equal(fs.readFileSync(path.join(dir, 'my-apps.key'), 'utf8').trim(), env.MCP_KEY);
    if (process.platform === 'win32') {
      const { out, entries } = windowsAclEntries(path.join(dir, 'my-apps.key'));
      const identity = currentWindowsIdentity();
      assert.ok(!out.includes('(I)'), 'the My apps key file is limited to this Windows user');
      assert.ok(!out.includes('BUILTIN\\Users'));
      assert.ok(!out.includes('Everyone'));
      assert.ok(!out.includes('Administrators'));
      assert.equal(entries.length, 1, `only the current user is granted access: ${out}`);
      const principal = entries[0].principal.toLowerCase();
      assert.ok(
        (identity.sid && principal.includes(identity.sid.toLowerCase())) || principal.includes(identity.name.toLowerCase()),
        `the single grant is for the current user: ${entries[0].principal}`,
      );
    }

    assert.equal(await fetchHealth(port), 200);

    const phoneCall = await fetch(`http://127.0.0.1:${port}/api/apps`, {
      headers: { authorization: `Bearer ${target.key}` },
    });
    assert.equal(phoneCall.status, 200);
    const list = await phoneCall.json();
    assert.ok(Array.isArray(list.apps));
    const wrong = await fetch(`http://127.0.0.1:${port}/api/apps`, { headers: { authorization: 'Bearer wrong' } });
    assert.equal(wrong.status, 401);
    await wrong.text();

    const mcp = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.MCP_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
      }),
    });
    assert.equal(mcp.status, 200);
    await mcp.text();
    const phoneOnMcp = await fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${target.key}`, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(phoneOnMcp.status, 403);
    await phoneOnMcp.text();

    const allLogs = lines.join('\n');
    assert.ok(!allLogs.includes(target.key));
    assert.ok(!allLogs.includes(env.MCP_KEY));

    const mcpKey = env.MCP_KEY;
    const oldKey = target.key;
    await service.stop();
    assert.equal(service.myApps(), null);
    assert.equal(service.status().running, false);
    assert.equal(await fetchHealth(port), null);
    await sleep(150);
    assert.equal(service.status().startCount, 1, 'no restart after stop');
    assert.ok(!service.lastOutput().includes(oldKey));
    assert.ok(!service.lastOutput().includes(mcpKey));

    // Restart in the same folder: the MCP key stays, the phone key is new.
    const secondSpawned = [];
    service = await startMyAppsService({
      dataDir: dir,
      port: await freePort(),
      spawnImpl: (file, args, options) => {
        secondSpawned.push({ file, args, options });
        return spawn(file, args, options);
      },
      log: () => {},
      engine: () => null,
      registerRetryMs: 60000,
    });
    assert.equal(secondSpawned[0].options.env.MCP_KEY, mcpKey);
    assert.notEqual(service.myApps().key, oldKey);
  } finally {
    if (service) await service.stop().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PUBLIC_URL reaches the server from the environment and does not leak from the app process', async () => {
  const firstDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-public-1-'));
  const secondDir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-public-2-'));
  const previous = process.env.PUBLIC_URL;
  process.env.PUBLIC_URL = 'https://leak.example';
  let first;
  let second;
  try {
    const spawned = [];
    const spawnImpl = (file, args, options) => {
      spawned.push(options.env);
      return spawn(file, args, options);
    };
    first = await startMyAppsService({
      dataDir: firstDir,
      port: await freePort(),
      spawnImpl,
      log: () => {},
      engine: () => null,
      registerRetryMs: 60000,
      environment: { PUBLIC_URL: 'https://pc.tail1234.ts.net' },
    });
    assert.equal(spawned[0].PUBLIC_URL, 'https://pc.tail1234.ts.net');
    await first.stop();
    first = null;

    second = await startMyAppsService({
      dataDir: secondDir,
      port: await freePort(),
      spawnImpl,
      log: () => {},
      engine: () => null,
      registerRetryMs: 60000,
      environment: {},
    });
    assert.equal(spawned[1].PUBLIC_URL, undefined, 'the app process PUBLIC_URL is not passed to My apps');
  } finally {
    if (first) await first.stop().catch(() => {});
    if (second) await second.stop().catch(() => {});
    if (previous === undefined) delete process.env.PUBLIC_URL;
    else process.env.PUBLIC_URL = previous;
    fs.rmSync(firstDir, { recursive: true, force: true });
    fs.rmSync(secondDir, { recursive: true, force: true });
  }
});

test('a crash starts the service again with growing pauses, and stop ends it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-crash-'));
  const port = await freePort();
  let service;
  try {
    service = await startMyAppsService({
      dataDir: dir,
      port,
      engine: () => null,
      registerRetryMs: 60000,
      restartBaseMs: 60,
      restartMaxMs: 400,
      restartResetMs: 5000,
      log: () => {},
    });
    const first = service.status();
    assert.equal(first.startCount, 1);
    assert.equal(first.ready, true);
    assert.ok(first.pid > 0);
    process.kill(first.pid, 'SIGKILL');
    assert.ok(await waitFor(() => service.status().startCount >= 2 && service.status().ready, 3000), 'started again');
    const second = service.status();
    assert.equal(second.restarts, 1);
    assert.equal(second.lastRestartDelayMs, 60);
    assert.notEqual(second.pid, first.pid);
    assert.equal(await fetchHealth(port), 200);

    process.kill(second.pid, 'SIGKILL');
    assert.ok(await waitFor(() => service.status().startCount >= 3 && service.status().ready, 3000), 'started again a second time');
    const third = service.status();
    assert.equal(third.restarts, 2);
    assert.equal(third.lastRestartDelayMs, 120, 'the pause grows after a quick second crash');
    assert.equal(await fetchHealth(port), 200);

    await service.stop();
    assert.equal(service.status().running, false);
    assert.equal(service.myApps(), null);
    await sleep(250);
    assert.equal(service.status().startCount, 3, 'no restart after stop');
    assert.equal(await fetchHealth(port), null);
  } finally {
    if (service) await service.stop().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('registers My apps once with the engine, like Start-Apps', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-reg-'));
  const port = await freePort();
  const engine = await startFakeEngine();
  const lines = [];
  let service;
  try {
    service = await startMyAppsService({
      dataDir: dir,
      port,
      engine: () => engine.info(),
      log: (line) => lines.push(line),
      registerRetryMs: 60000,
    });
    assert.equal(service.status().registered, true);
    const expectedEndpoint = `http://127.0.0.1:${port}/mcp`;
    const mcpKey = fs.readFileSync(path.join(dir, 'my-apps.key'), 'utf8').trim();
    assert.equal(engine.calls.length, 3);
    assert.equal(engine.calls[0].method, 'GET');
    assert.equal(engine.calls[0].url, '/api/apps');
    assert.equal(engine.calls[0].headers['x-nod-desktop-token'], ENGINE_KEY);
    assert.equal(engine.calls[0].headers.authorization, undefined, 'no bearer token to the engine');
    assert.equal(engine.calls[0].headers.host, `127.0.0.1:${engine.port}`);
    assert.equal(engine.calls[0].headers.origin, undefined);
    assert.equal(engine.calls[0].headers.cookie, undefined);

    assert.equal(engine.calls[1].method, 'POST');
    assert.equal(engine.calls[1].url, '/api/apps/mcp');
    assert.deepEqual(engine.calls[1].body, { name: 'My apps', endpoint: expectedEndpoint, auth: 'bearer' });
    assert.equal(engine.calls[1].headers['x-nod-desktop-token'], ENGINE_KEY);
    assert.equal(engine.calls[1].headers.authorization, undefined);

    assert.equal(engine.calls[2].method, 'POST');
    assert.equal(engine.calls[2].url, '/api/apps/discovery/conn-1/complete');
    assert.deepEqual(engine.calls[2].body, { token: mcpKey, accountName: 'This PC' });
    assert.ok(!engine.calls.some((call) => call.url.includes(mcpKey)), 'key is not in the URL');
    assert.ok(!engine.calls.some((call) => call.url.includes(ENGINE_KEY)));

    await service.register();
    assert.equal(engine.calls.length, 3, 'register once: no second connection');
    const allLogs = lines.join('\n');
    assert.ok(!allLogs.includes(mcpKey));
    assert.ok(!allLogs.includes(ENGINE_KEY));
    assert.ok(!allLogs.includes(service.myApps().key));
  } finally {
    if (service) await service.stop().catch(() => {});
    await engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a connected endpoint is known, so no new connection is made', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-known-'));
  const port = await freePort();
  const endpoint = `http://127.0.0.1:${port}/mcp`;
  const engine = await startFakeEngine({
    apps: [{ status: 'connected', accessPaths: { endpoint: [endpoint] } }],
  });
  let service;
  try {
    service = await startMyAppsService({
      dataDir: dir,
      port,
      engine: () => engine.info(),
      log: () => {},
      registerRetryMs: 60000,
    });
    assert.equal(service.status().registered, true);
    assert.equal(engine.calls.length, 1);
    assert.equal(engine.calls[0].method, 'GET');
    assert.ok(!engine.calls.some((call) => call.method === 'POST'));
  } finally {
    if (service) await service.stop().catch(() => {});
    await engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('registration starts later when the engine is ready and retries after a failure', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-late-'));
  const port = await freePort();
  const engine = await startFakeEngine({ failFirstMcp: true });
  let available = false;
  let service;
  try {
    service = await startMyAppsService({
      dataDir: dir,
      port,
      engine: () => (available ? engine.info() : null),
      log: () => {},
      registerRetryMs: 80,
    });
    assert.equal(service.status().registered, false);
    available = true;
    assert.ok(await service.waitUntilRegistered(3000), 'connected after a failed first try');
    const posts = engine.calls.filter((call) => call.method === 'POST' && call.url === '/api/apps/mcp');
    assert.equal(posts.length, 2, 'one failed try and one right try');
    const completes = engine.calls.filter((call) => call.url.endsWith('/complete'));
    assert.equal(completes.length, 1);
    await service.register();
    assert.equal(engine.calls.filter((call) => call.url.endsWith('/complete')).length, 1);
  } finally {
    if (service) await service.stop().catch(() => {});
    await engine.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a failure to limit the My apps key file is reported and no key is left behind', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-protect-'));
  const port = await freePort();
  const lines = [];
  try {
    await assert.rejects(
      () => startMyAppsService({
        dataDir: dir,
        port,
        protectFile: () => false,
        log: (line) => lines.push(line),
        engine: () => null,
        registerRetryMs: 60000,
      }),
      (err) => /key file|could not be limited/i.test(err.message),
    );
    assert.equal(fs.existsSync(path.join(dir, 'my-apps.key')), false);
    assert.ok(lines.some((line) => /key file|could not be limited/i.test(line)), 'the failure is reported in the log');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an unrelated service on the port, even with /health 200, is refused before spawn and registration', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-squat-'));
  const port = await freePort();
  const squatter = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise((resolve) => squatter.listen(port, '127.0.0.1', resolve));
  const engine = await startFakeEngine();
  const spawned = [];
  let service;
  try {
    await assert.rejects(
      () => startMyAppsService({
        dataDir: dir,
        port,
        engine: () => engine.info(),
        log: () => {},
        registerRetryMs: 60000,
        healthTimeoutMs: 400,
        spawnImpl: (file, args, options) => {
          spawned.push({ file, args, options });
          return spawn(file, args, options);
        },
      }),
      (err) => err.code === 'MY_APPS_NOT_STARTED',
    );
    assert.equal(spawned.length, 0, 'no child is started while another program owns the port');
    assert.equal(engine.calls.length, 0, 'no registration is sent to the engine');
  } finally {
    if (service) await service.stop().catch(() => {});
    await engine.close();
    await new Promise((resolve) => squatter.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a child that reports ready over IPC becomes ready without a health answer', async () => {
  const scripts = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-ipc-scripts-'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-ipc-data-'));
  const port = await freePort();
  const script = [
    "import http from 'node:http';",
    'const port = Number(process.env.PORT);',
    "const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });",
    "server.listen(port, '127.0.0.1', () => { if (process.send) process.send('ready'); });",
    "process.on('message', (message) => { if (message === 'stop') server.close(() => process.exit(0)); });",
    "process.on('disconnect', () => { server.close(); process.exit(0); });",
  ].join('\n');
  fs.writeFileSync(path.join(scripts, 'server.mjs'), script);
  let service;
  try {
    service = await startMyAppsService({
      dataDir: dir,
      serverDir: scripts,
      port,
      engine: () => null,
      registerRetryMs: 60000,
      healthTimeoutMs: 3000,
      log: () => {},
    });
    assert.equal(service.status().ready, true);
    assert.ok(service.myApps(), 'the target is exposed after the IPC ready message');
    await service.stop();
    assert.equal(service.status().running, false);
  } finally {
    if (service) await service.stop().catch(() => {});
    fs.rmSync(scripts, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stop waits for the real exit, force-kills a stubborn child after 4 seconds, and returns only when its PID is gone', async () => {
  const scripts = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-stubborn-scripts-'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-stubborn-data-'));
  const port = await freePort();
  const script = [
    "import http from 'node:http';",
    'const port = Number(process.env.PORT);',
    "const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{\"ok\":true}'); });",
    "server.listen(port, '127.0.0.1');",
    "process.on('message', () => {});",
    "process.on('disconnect', () => {});",
    "process.on('SIGTERM', () => {});",
  ].join('\n');
  fs.writeFileSync(path.join(scripts, 'server.mjs'), script);
  let service;
  try {
    service = await startMyAppsService({
      dataDir: dir,
      serverDir: scripts,
      port,
      engine: () => null,
      registerRetryMs: 60000,
      healthTimeoutMs: 3000,
      log: () => {},
    });
    const pid = service.status().pid;
    assert.ok(pid > 0);
    const started = Date.now();
    await service.stop();
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 3500, `stop waits for the 4 second force limit before killing (elapsed ${elapsed} ms)`);
    assert.ok(elapsed < 9000, `stop returns soon after the force kill (elapsed ${elapsed} ms)`);
    assert.throws(() => process.kill(pid, 0), 'the child PID is gone when stop returns');
    assert.equal(service.status().running, false);
  } finally {
    if (service) await service.stop().catch(() => {});
    fs.rmSync(scripts, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('after 10 crashes in a row the service reports failed and start() starts it again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'my-apps-fail-'));
  const port = await freePort();
  let service;
  try {
    service = await startMyAppsService({
      dataDir: dir,
      port,
      engine: () => null,
      registerRetryMs: 60000,
      restartBaseMs: 1,
      restartMaxMs: 2,
      restartResetMs: 60000,
      log: () => {},
    });
    for (let crashes = 1; crashes <= 10; crashes += 1) {
      const current = service.status();
      assert.equal(current.running, true, `running before crash ${crashes}`);
      process.kill(current.pid, 'SIGKILL');
      if (crashes < 10) {
        assert.ok(
          await waitFor(() => {
            const st = service.status();
            return st.running && st.restarts >= crashes;
          }, 5000),
          `started again after crash ${crashes}`,
        );
      }
    }
    assert.ok(await waitFor(() => service.status().state === 'failed', 5000), 'the service enters the failed state');
    const failedStatus = service.status();
    assert.equal(failedStatus.running, false);
    assert.ok(typeof failedStatus.reason === 'string' && failedStatus.reason.length > 0, 'the reason is reported');
    assert.ok(failedStatus.reason.includes('10'), failedStatus.reason);
    const beforeStart = failedStatus.startCount;
    await service.start();
    const afterStart = service.status();
    assert.equal(afterStart.state, 'ready');
    assert.equal(afterStart.running, true);
    assert.equal(afterStart.reason, undefined);
    assert.ok(afterStart.startCount > beforeStart, 'start() starts a new child on request');
  } finally {
    if (service) await service.stop().catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
