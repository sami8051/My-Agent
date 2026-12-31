// TASK-2L item 3: the real packaged window with the real preload, session
// header check, IPC handlers and the real My apps service. A test-profile
// copy, separate ports, one sample app in the My apps database. The
// test-profile hook runs the app view scenario in main and writes pictures
// of the window to .task2l_shots/. No real login entry, scheduled task, WSL
// import or Tailscale is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import nodeOs from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, freePort, nodDir, sleep, waitFor } from './helpers.mjs';

const { Store } = await import(pathToFileURL(path.join(appRoot, '..', 'miniapps', 'src', 'store.mjs')).href);

const packaged = path.join(nodDir(), 'dist', 'windows', 'My Agent-win32-x64');
const webRoot = path.join(packaged, 'resources', 'engine', 'dist', 'web');
const fakeTailscale = path.join(import.meta.dirname, 'fake-tailscale.mjs');
const shotsDir = path.join(appRoot, '.task2l_shots');
const APP_NAME = 'Shopping list';
const SAMPLE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Shopping list</title>
<style>html,body{margin:0;font:16px system-ui,sans-serif;background:#f4f6f9;color:#1a1f26}main{max-width:520px;margin:0 auto;padding:20px 16px}h1{margin:0 0 8px;font-size:22px}li{margin:6px 0}</style>
</head><body><main><h1>Shopping list</h1><ul><li>Milk</li><li>Bread</li><li>Apples</li></ul></main></body></html>`;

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

function seedSampleApp(profile) {
  const directory = path.join(profile, 'phone-access', 'my-apps');
  fs.mkdirSync(directory, { recursive: true });
  const store = new Store(path.join(directory, 'my-apps.db'));
  try {
    const created = store.createApp({
      name: APP_NAME,
      icon: '🛒',
      description: 'A list for the weekly shop.',
      html: SAMPLE_HTML,
      actions: [],
    });
    return created.app.id;
  } finally {
    store.close();
  }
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

function startStandinEngine({ appId, appName }) {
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
  let origin = '';
  const state = () => ({
    eventRevision: '1',
    threadId: '22222222-2222-4222-8222-222222222222',
    hasEarlierMessages: false,
    messages: [
      {
        id: '33333333-3333-4333-8333-333333333331',
        role: 'user',
        text: 'Make me a shopping list app.',
        turnId: null,
        createdAt: '2026-12-31T09:00:00.000Z',
        attachments: [],
      },
      {
        id: '33333333-3333-4333-8333-333333333332',
        role: 'assistant',
        text: `I made it for you: [${appName}](${origin}/my-apps/open/${appId})`,
        turnId: null,
        createdAt: '2026-12-31T09:00:05.000Z',
        attachments: [],
      },
    ],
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
  });
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    if (pathname === '/api/session' || pathname === '/api/account') return json(response, session);
    if (pathname === '/api/state') return json(response, state());
    if (pathname === '/api/configuration') return json(response, state().configuration);
    if (pathname === '/api/preferences') return json(response, {});
    if (pathname === '/api/models') {
      return json(response, { connections: [], selection: null, routes: {}, backups: [], light: null });
    }
    if (pathname === '/api/health') return json(response, { ok: true });
    if (pathname === '/api/apps') return json(response, []);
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
      origin = `http://127.0.0.1:${port}`;
      resolve({
        origin,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          }),
      });
    });
  });
}

test('the real packaged window opens an app, goes back every way, follows resize, hides for overlays and reports a failed load', { timeout: 240_000 }, async () => {
  const base = fs.mkdtempSync(path.join(nodeOs.tmpdir(), 'myagent-real-view-'));
  let standin = null;
  let running = null;
  try {
    const app = makeTestAppCopy(base);
    const profile = path.join(base, 'profile');
    fs.mkdirSync(profile, { recursive: true });
    const appId = seedSampleApp(profile);
    const gatewayPort = await freePort();
    const appsPort = await freePort();
    assert.notEqual(gatewayPort, 4310);
    assert.notEqual(appsPort, 4320);
    standin = await startStandinEngine({ appId, appName: APP_NAME });
    fs.mkdirSync(shotsDir, { recursive: true });
    for (const name of fs.readdirSync(shotsDir)) {
      if (name.endsWith('.png')) fs.rmSync(path.join(shotsDir, name), { force: true });
    }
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
    const resultFile = path.join(base, 'view-result.json');
    running = startApp(app.executable, profile, app.directory, {
      FAKE_TS_CONFIG: tailscaleConfig,
      MY_AGENT_TEST_PORTS: `${gatewayPort},${appsPort}`,
      MY_AGENT_TEST_TAILSCALE: fakeTailscale,
      MY_AGENT_TEST_STANDIN: standin.origin,
      MY_AGENT_TEST_RESULT: resultFile,
      MY_AGENT_TEST_APP_VIEW_SHOTS: shotsDir,
      MY_AGENT_TEST_APP_ID: appId,
      MY_AGENT_TEST_APP_NAME: APP_NAME,
    });
    const done = await waitFor(() => fs.existsSync(resultFile), 200_000, 200);
    assert.equal(done, true, `the app did not write its app view results: ${running.output()}`);
    const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    const startupLog = path.join(profile, 'profiles', 'local', 'logs', 'startup.log');
    const refusalLog = fs.existsSync(startupLog)
      ? fs
          .readFileSync(startupLog, 'utf8')
          .split('\n')
          .filter((line) => line.includes('app view'))
          .join('\n')
      : '';
    assert.deepEqual(result.errors, [], `the stand-in app reported errors: ${JSON.stringify(result.errors)}`);
    assert.deepEqual(
      result.consoleErrors,
      [],
      `the page logged errors: ${JSON.stringify(result.consoleErrors)}`,
    );
    const view = result.appView;
    assert.ok(view, 'the app view scenario did not run');
    assert.deepEqual(
      view.errors,
      [],
      `the app view scenario reported errors: ${JSON.stringify(view.errors)} | ${refusalLog}`,
    );
    for (const step of view.steps) {
      assert.equal(step.ok, true, `${step.name}: ${step.error || 'failed'}`);
    }
    const byName = (part) => {
      const found = view.steps.find((step) => step.name.includes(part));
      assert.ok(found, `no app view step with "${part}" in its name`);
      return found;
    };

    // Pictures of the real window.
    assert.ok(view.shots.length >= 12, `expected at least 12 pictures, got ${view.shots.length}`);
    for (const shotInfo of view.shots) {
      assert.equal(shotInfo.error, undefined, `picture ${shotInfo.name}: ${shotInfo.error}`);
      const file = path.join(shotsDir, shotInfo.name);
      assert.ok(fs.existsSync(file), `picture is missing: ${shotInfo.name}`);
      const bytes = fs.statSync(file).size;
      assert.ok(bytes > 8000, `picture ${shotInfo.name} is too small (${bytes} bytes)`);
      assert.equal(bytes, shotInfo.bytes, `picture ${shotInfo.name} size`);
      assert.ok(shotInfo.width > 400 && shotInfo.height > 300, `picture ${shotInfo.name} is ${shotInfo.width}x${shotInfo.height}`);
    }

    // Library, app, Back.
    const library = byName('library: open an app and return with Back');
    assert.equal(library.path, `/my-apps/${appId}`);
    assert.equal(library.title, APP_NAME, 'the bar shows the app name');
    assert.equal(library.menuButton, true, 'the bar has the app menu');
    assert.equal(library.back.path, '/library');
    assert.equal(library.back.focused, `library-app-${appId}`, 'focus returns to the pressed Library tile');
    assert.match(library.viewText, /Shopping list/);
    assert.match(library.viewText, /Milk/);
    assert.match(library.viewText, /Bread/);
    assert.ok(library.bounds.x >= library.measured.sidebarRight);
    assert.ok(library.bounds.y >= library.measured.barBottom);

    // Chat card, app, Back to the same place.
    const chat = byName('chat card');
    assert.equal(chat.before.path, '/');
    assert.match(chat.before.card, /Shopping list/);
    assert.equal(chat.title, APP_NAME);
    assert.equal(chat.back.path, '/');
    assert.equal(chat.back.focused, `app-${appId}`, 'focus returns to the pressed chat card');

    // Side menu click with the app open.
    const side = byName('side menu click');
    assert.equal(side.path, '/library');

    // Escape and Alt+Left.
    const escape = byName('Escape');
    assert.equal(escape.after.path, '/library');
    assert.equal(escape.after.focused, `library-app-${appId}`);
    const alt = byName('Alt+Left');
    assert.equal(alt.after.path, '/library');
    assert.equal(alt.after.focused, `library-app-${appId}`);

    // An app menu and a shell dialog hide the view.
    const overlay = byName('app menu and a shell dialog');
    assert.deepEqual(overlay.menu.labels, ['Open in Library', 'Reload']);
    assert.equal(overlay.closedMenu.menuOpen, false);
    assert.equal(overlay.dialog.role, 'dialog');
    assert.equal(overlay.dialog.settings, true);
    assert.equal(overlay.dialog.barStillThere, true, 'the app bar stays under the settings dialog');
    assert.equal(overlay.dialog.path, '/settings', 'Settings opens over the app view route');
    assert.equal(overlay.closedDialog.dialogOpen, false);

    // Small and large window.
    const resize = byName('small and a large window');
    assert.ok(resize.small.bounds.width < resize.initial.bounds.width, 'the view got smaller with the window');
    assert.ok(resize.small.bounds.height < resize.initial.bounds.height);
    assert.ok(resize.large.bounds.width > resize.small.bounds.width, 'the view got larger with the window');
    assert.ok(resize.small.bounds.width >= 200, 'the view keeps a usable width in a small window');

    // A failed load shows Try again and Back.
    const failed = byName('fails to load');
    assert.equal(failed.failed.bar, true, 'the bar stays over the failed app');
    assert.match(failed.failed.heading, /did not open/);
    assert.match(failed.failed.text, /App not found/);
    assert.deepEqual(failed.failed.buttons, ['Try again', 'Back']);
    assert.match(failed.failed.path, /^\/my-apps\//);
    assert.notEqual(failed.failed.path, `/my-apps/${appId}`);
    assert.equal(failed.retry.stillFailed, true);
    assert.equal(failed.after.path, '/my-apps');

    // The other page routes still render in the same real window.
    assert.ok(result.routes['/library'], 'the route loop ran');
    assert.equal(result.routes['/library'].couldNotDisplay, false);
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
