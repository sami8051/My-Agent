// The real packaged app in a test-profile copy, with the real preload, sender
// check and IPC handlers. A small stand-in engine serves the built pages on the
// engine origin and the test-profile hook calls the desktop functions from each
// page route. No real login entry, scheduled task, WSL import or Tailscale is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import nodeOs from 'node:os';
import path from 'node:path';
import { freePort, nodDir, sleep, waitFor } from './helpers.mjs';

const packaged = path.join(nodDir(), 'dist', 'windows', 'My Agent-win32-x64');
const webRoot = path.join(packaged, 'resources', 'engine', 'dist', 'web');
const fakeTailscale = path.join(import.meta.dirname, 'fake-tailscale.mjs');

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

function startApp(executable, profile, cwd, env) {
  const child = spawn(executable, [], {
    cwd,
    env: {
      ...process.env,
      NOD_DESKTOP_USER_DATA: profile,
      MY_AGENT_TEST_NO_REGISTRY: '1',
      ...env,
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

function startStandinEngine() {
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.json': 'application/json',
    '.map': 'application/json',
  };
  const json = (res, body, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const session = {
    user: { id: ownerId, name: 'Sam', email: null, avatarUrl: null },
    settings: {
      theme: 'light',
      onboardingCompleted: true,
      usageData: false,
      traces: false,
      teamBotsNotified: true,
      teamBotsDismissed: true,
      botsIntroSeen: true,
      toolOutputRetentionDays: 30,
    },
    capabilities: { developer: false, turnTraces: false, traces: false, updatesEmail: false },
  };
  const state = {
    eventRevision: '1',
    threadId: '22222222-2222-4222-8222-222222222222',
    hasEarlierMessages: false,
    messages: [],
    turns: [],
    tasks: [],
    bots: [],
    activity: [],
    configuration: {
      provider: '',
      model: '',
      llmReady: false,
      modelReconnect: false,
      integrationsReady: true,
      conversationResetEnabled: false,
    },
  };
  const requests = [];
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    if (pathname.startsWith('/api/')) requests.push(`${request.method} ${pathname}${url.search}`);
    if (pathname === '/api/session' || pathname === '/api/account') return json(response, session);
    if (pathname === '/api/state') return json(response, state);
    if (pathname === '/api/configuration') return json(response, state.configuration);
    if (pathname === '/api/preferences') return json(response, {});
    if (pathname === '/api/models') {
      return json(response, { connections: [], selection: null, routes: {}, backups: [], light: null });
    }
    if (pathname === '/api/health') return json(response, { ok: true });
    if (pathname === '/api/apps') return json(response, []);
    // Lists and views the pages read; each has its real shape so nothing calls
    // .filter on an object.
    if (
      ['/api/schedules', '/api/tasks', '/api/apps/catalog', '/api/vault', '/api/bots', '/api/traces'].includes(
        pathname,
      )
    ) {
      return json(response, []);
    }
    if (pathname === '/api/schedules/ideas') return json(response, { ideas: [] });
    if (pathname === '/api/artifacts') return json(response, { artifacts: [] });
    if (pathname === '/api/channels') return json(response, { channels: [], error: null });
    if (pathname === '/api/channel-settings') return json(response, { ready: true, channels: [] });
    if (pathname === '/api/models/azure') return json(response, { models: [] });
    if (pathname === '/api/memory') {
      return json(response, {
        saving: false,
        sensitive: false,
        notes: [],
        archive: [],
        skills: [],
        skillArchive: [],
        addedSkills: [],
      });
    }
    if (pathname === '/api/trust' || pathname === '/api/trust/entries') {
      return json(response, {
        entries: [],
        next: null,
        week: { things: 0, actions: 0, spentUsd: 0, planUsd: 0 },
        month: {
          start: '2026-12-01T00:00:00Z',
          days: 31,
          elapsedDays: 31,
          spentUsd: 0,
          forecastUsd: 0,
          planUsd: 0,
          daily: [],
          unpriced: false,
          planUsage: false,
          proactiveUsd: 0,
        },
        limit: null,
        taskUsd: null,
      });
    }
    if (pathname === '/api/vault/activity') {
      return json(response, { week: { signIns: 0, payments: 0, held: 0 }, entries: [] });
    }
    if (pathname === '/api/speech') {
      return json(response, {
        transcription: false,
        synthesis: false,
        voices: [],
        speechVoice: null,
        speechReply: 'auto',
      });
    }
    if (pathname === '/api/chrome-browser') {
      return json(response, {
        available: false,
        enabled: false,
        allowAllSites: false,
        chromeInstalled: false,
        nativeHostRegistered: false,
        connected: false,
        extensionVersion: null,
        profileName: null,
        activeTab: null,
        allowedHosts: [],
        onceHosts: [],
      });
    }
    if (pathname === '/api/events') {
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      response.write('data: {"type":"refresh"}\n\n');
      request.on('close', () => response.end());
      return;
    }
    if (pathname.startsWith('/api/')) {
      if (request.method === 'GET') return json(response, {});
      request.resume();
      return json(response, { ok: true });
    }
    let relativePath = decodeURIComponent(pathname).replace(/^[/\\]+/, '');
    let file = path.join(webRoot, relativePath);
    let data;
    try {
      const info = await fs.promises.stat(file);
      if (!info.isFile()) throw new Error('not a file');
      data = await fs.promises.readFile(file);
    } catch {
      file = path.join(webRoot, 'index.html');
      data = await fs.promises.readFile(file);
    }
    response.writeHead(200, {
      'content-type': types[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    response.end(data);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        origin: `http://127.0.0.1:${port}`,
        requests,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          }),
      });
    });
  });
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

test('the real app window reaches its desktop functions on every menu and Settings route', { timeout: 150_000 }, async () => {
  const base = fs.mkdtempSync(path.join(nodeOs.tmpdir(), 'myagent-real-pages-'));
  let standin = null;
  let running = null;
  try {
    const app = makeTestAppCopy(base);
    const profile = path.join(base, 'profile');
    fs.mkdirSync(profile, { recursive: true });
    const gatewayPort = await freePort();
    const appsPort = await freePort();
    standin = await startStandinEngine();
    const tailscaleConfig = path.join(base, 'tailscale.json');
    fs.writeFileSync(
      tailscaleConfig,
      JSON.stringify({
        status: {
          BackendState: 'Running',
          Self: { DNSName: 'pc.test-tail.ts.net.' },
          CertDomains: ['pc.test-tail.ts.net'],
        },
        serve: {},
        calls: [],
      }),
    );
    const resultFile = path.join(base, 'pages-result.json');
    const updaterAt = '2026-12-31T03:00:00Z';
    const updaterResultFile = path.join(base, 'last-result.json');
    const schtasksLog = path.join(base, 'schtasks-calls.jsonl');
    const dockerLog = path.join(base, 'docker-calls.jsonl');
    fs.writeFileSync(
      updaterResultFile,
      `${JSON.stringify({ at: updaterAt, myAgent: '0.11.4', nod: '0.11.4', n8n: '1.42.0', result: 'n8n 1.42.0 was updated. Nod 0.11.4 is current.' })}\n`,
    );
    running = startApp(app.executable, profile, app.directory, {
      FAKE_TS_CONFIG: tailscaleConfig,
      MY_AGENT_TEST_PORTS: `${gatewayPort},${appsPort}`,
      MY_AGENT_TEST_TAILSCALE: fakeTailscale,
      MY_AGENT_TEST_STANDIN: standin.origin,
      MY_AGENT_TEST_RESULT: resultFile,
      MY_AGENT_TEST_UPDATER_RESULT: updaterResultFile,
      MY_AGENT_TEST_SCHTASKS: path.join(import.meta.dirname, 'fake-schtasks.mjs'),
      FAKE_SCHTASKS_LOG: schtasksLog,
      MY_AGENT_TEST_DOCKER: path.join(import.meta.dirname, 'fake-docker.mjs'),
      FAKE_DOCKER_LOG: dockerLog,
      FAKE_DOCKER_STARTED_AT: '2026-01-01T00:00:00Z',
      FAKE_DOCKER_VERSION: '1.42.0',
    });
    const done = await waitFor(() => fs.existsSync(resultFile), 120_000, 200);
    assert.equal(done, true, `the app did not write its page results: ${running.output()}`);
    const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    assert.deepEqual(result.errors, [], `the stand-in app reported errors: ${JSON.stringify(result.errors)}`);
    // Every listener-only bridge function must return a stopper and never throw.
    // The old preload (no subscribe()) failed here and on /phones and /library.
    assert.deepEqual(
      result.listeners,
      { onPage: 'stopper', 'phones.onChanged': 'stopper', 'apps.onClosed': 'stopper' },
      `the listener-only desktop functions must return a stopper: ${JSON.stringify(result.listeners)}`,
    );
    assert.deepEqual(
      result.consoleErrors,
      [],
      `the page logged errors: ${JSON.stringify(result.consoleErrors)}\nAPI calls: ${JSON.stringify(standin.requests.slice(-25))}`,
    );
    const appPages = JSON.parse(
      fs.readFileSync(path.join(nodDir(), 'src', 'shared', 'app-pages.json'), 'utf8'),
    );
    const groups = JSON.parse(
      fs.readFileSync(path.join(nodDir(), 'src', 'shared', 'app-route-groups.json'), 'utf8'),
    );
    const required = new Set([
      '/',
      '/library',
      '/apps',
      '/phones',
      '/channels',
      '/settings',
      '/settings/phones',
      ...groups.sidebar,
      ...groups.settings,
    ]);
    for (const route of required) {
      assert.ok(Object.hasOwn(appPages, route), `${route} is not in app-pages.json`);
    }
    // Every page of app-pages.json is rendered for real with the real preload.
    for (const route of Object.keys(appPages)) {
      const entry = result.routes[route];
      assert.ok(entry, `no result for ${route}`);
      assert.equal(entry.error, undefined, `${route}: the page check threw: ${entry.error}`);
      assert.equal(
        entry.couldNotDisplay,
        false,
        `${route}: the page showed "The workspace could not be displayed."`,
      );
      assert.ok(
        typeof entry.textLength === 'number' && entry.textLength > 0,
        `${route}: the page drew nothing (text length ${entry.textLength})`,
      );
      assert.deepEqual(entry.pageErrors, [], `${route}: page errors: ${JSON.stringify(entry.pageErrors)}`);
      assert.equal(entry.phonesError, undefined, `${route}: phones.state failed: ${entry.phonesError}`);
      assert.equal(entry.appsError, undefined, `${route}: apps.list failed: ${entry.appsError}`);
      assert.equal(
        entry.settingsError,
        undefined,
        `${route}: saveSettings failed: ${entry.settingsError}`,
      );
      assert.equal(
        entry.preferencesError,
        undefined,
        `${route}: getPreferences failed: ${entry.preferencesError}`,
      );
      assert.ok(entry.phones && typeof entry.phones === 'object', `${route}: no phone state`);
      assert.equal(entry.phones.started, true, `${route}: phone access did not start`);
      assert.equal(entry.apps?.ok, true, `${route}: app list failed: ${JSON.stringify(entry.apps)}`);
      assert.ok(entry.settings?.theme === 'light' || entry.settings?.theme === 'dark', `${route}: setting was not saved`);
      assert.ok(entry.preferences?.theme === 'light' || entry.preferences?.theme === 'dark', `${route}: preferences were not read`);
    }
    // The About versions come from the same handler the Settings page uses.
    assert.equal(result.aboutError, undefined, `about() failed: ${result.aboutError}`);
    assert.ok(result.about && typeof result.about === 'object', 'no about result');
    const configuration = JSON.parse(
      fs.readFileSync(path.join(packaged, 'resources', 'app', 'package.json'), 'utf8'),
    );
    assert.equal(result.about.myAgent, configuration.version, 'My Agent version');
    const manifest = JSON.parse(
      fs.readFileSync(
        path.join(packaged, 'resources', 'engine', 'windows-runtime', 'manifest.json'),
        'utf8',
      ),
    );
    assert.equal(result.about.nod, manifest.releaseTag.replace(/^nod-v/, ''), 'Nod version');
    assert.equal(result.about.n8n, '1.42.0', 'n8n version');
    assert.equal(result.about.lastLook, updaterAt, 'last look time');
    assert.match(result.about.lastResult, /n8n 1\.42\.0 was updated/, 'last result text');
    // Check now starts only the fixed nightly task, through the fake scheduler.
    assert.equal(result.aboutCheckError, undefined, `aboutCheck() failed: ${result.aboutCheckError}`);
    assert.deepEqual(result.aboutCheck, { ok: true }, 'Check now did not start the task');
    const taskCalls = fs
      .readFileSync(schtasksLog, 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      taskCalls,
      [
        ['/Query', '/TN', 'My Agent nightly update'],
        ['/Run', '/TN', 'My Agent nightly update'],
      ],
      'Check now must use only the fixed task name with no other arguments',
    );
    assert.match(
      fs.readFileSync(dockerLog, 'utf8'),
      /com\.docker\.compose\.project=my-agent/,
      'the About handler did not read the running container from the fake Docker',
    );
  } finally {
    if (running?.child?.pid) killTree(running.child.pid);
    if (standin) await standin.close().catch(() => {});
    await sleep(400);
    try {
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    } catch {
      // A locked file can stay in the temporary folder for a moment.
    }
  }
});

test('the real app with the older setup there keeps its ports and Tailscale to itself and My apps works in the window', { timeout: 150_000 }, async () => {
  const base = fs.mkdtempSync(path.join(nodeOs.tmpdir(), 'myagent-real-older-'));
  let standin = null;
  let running = null;
  try {
    const app = makeTestAppCopy(base);
    const profile = path.join(base, 'profile');
    fs.mkdirSync(profile, { recursive: true });
    const block = await freePortsBlock(12);
    const gatewayPort = block;
    const appsPort = block + 1;
    const olderFolder = path.join(base, 'older-my-agent');
    fs.mkdirSync(olderFolder, { recursive: true });
    fs.writeFileSync(path.join(olderFolder, 'setup.ps1'), '# older setup\n');
    fs.writeFileSync(path.join(olderFolder, 'nod.version'), '0.9.0\n');
    standin = await startStandinEngine();
    const tailscaleConfig = path.join(base, 'tailscale.json');
    fs.writeFileSync(
      tailscaleConfig,
      JSON.stringify({
        status: {
          BackendState: 'Running',
          Self: { DNSName: 'pc.test-tail.ts.net.' },
          CertDomains: ['pc.test-tail.ts.net'],
        },
        serve: {},
        calls: [],
      }),
    );
    const resultFile = path.join(base, 'older-result.json');
    running = startApp(app.executable, profile, app.directory, {
      FAKE_TS_CONFIG: tailscaleConfig,
      MY_AGENT_TEST_PORTS: `${gatewayPort},${appsPort}`,
      MY_AGENT_TEST_TAILSCALE: fakeTailscale,
      MY_AGENT_TEST_OLDER_FOLDER: olderFolder,
      MY_AGENT_TEST_STANDIN: standin.origin,
      MY_AGENT_TEST_RESULT: resultFile,
    });
    const done = await waitFor(() => fs.existsSync(resultFile), 90_000, 200);
    assert.equal(done, true, `the app did not write its older-setup results: ${running.output()}`);
    const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    assert.deepEqual(result.errors, [], `the stand-in app reported errors: ${JSON.stringify(result.errors)}`);
    assert.deepEqual(
      result.consoleErrors,
      [],
      `the page logged errors: ${JSON.stringify(result.consoleErrors)}\nAPI calls: ${JSON.stringify(standin.requests.slice(-25))}`,
    );
    assert.deepEqual(result.listeners, { onPage: 'stopper', 'phones.onChanged': 'stopper', 'apps.onClosed': 'stopper' });
    assert.ok(result.routes['/phones'], 'no phones result');
    for (const [route, entry] of Object.entries(result.routes)) {
      assert.equal(entry.couldNotDisplay, false, `${route}: "The workspace could not be displayed."`);
      assert.deepEqual(entry.pageErrors, [], `${route}: page errors: ${JSON.stringify(entry.pageErrors)}`);
      assert.equal(entry.phonesError, undefined, `${route}: ${entry.phonesError}`);
      assert.equal(entry.appsError, undefined, `${route}: ${entry.appsError}`);
      assert.equal(entry.phones?.started, true, `${route}: phone access did not start`);
      assert.equal(entry.phones?.olderSetup, true, `${route}: the older setup was not seen`);
      assert.equal(entry.phones?.gatewayRunning, false, `${route}: the gateway listens with the older setup there`);
      const appsPortSeen = entry.phones?.appsPort;
      assert.ok(
        appsPortSeen >= appsPort + 1 && appsPortSeen <= appsPort + 9,
        `${route}: My apps port is ${appsPortSeen}`,
      );
      assert.notEqual(appsPortSeen, appsPort, `${route}: My apps used the configured port`);
      assert.ok(entry.apps?.ok === true, `${route}: My apps failed: ${JSON.stringify(entry.apps)}`);
    }
    const calls = JSON.parse(fs.readFileSync(tailscaleConfig, 'utf8')).calls ?? [];
    assert.deepEqual(calls, [], 'Tailscale was called while the older setup was there');
    await sleep(1000);
    assert.equal(await portHasListener(gatewayPort), false, 'a listener stayed on the gateway port');
    assert.equal(await portHasListener(appsPort), false, 'a listener stayed on the My apps port');
  } finally {
    if (running?.child?.pid) killTree(running.child.pid);
    if (standin) await standin.close().catch(() => {});
    await sleep(400);
    try {
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    } catch {
      // A locked file can stay in the temporary folder for a moment.
    }
  }
});
