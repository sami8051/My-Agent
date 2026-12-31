// My apps service: starts ../miniapps in its own process with its own keys,
// on 127.0.0.1, restarts it after a crash with growing pauses, stops it with
// the app, and registers it once with the assistant as Start-Apps does.
import { execFileSync, spawn as realSpawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { protectFileForCurrentUser } from './phones.mjs';

const DEFAULT_SERVER_DIR = path.resolve(import.meta.dirname, '..', '..', 'miniapps');

/** @param {number} ms */
function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(true), ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

/**
 * Create the temporary file empty, limit its access first, then write the text.
 * A failure to limit access stops the write for key files.
 * @param {string} file @param {string} text @param {(file: string) => boolean} protectFile
 */
function writePrivateFile(file, text, protectFile) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${randomUUID()}`;
  try {
    fs.writeFileSync(tmp, '', { encoding: 'utf8', mode: 0o600 });
    let protectedOk = false;
    try {
      protectedOk = Boolean(protectFile(tmp));
    } catch {
      protectedOk = false;
    }
    if (!protectedOk) {
      throw new Error('The My apps key file could not be limited to this Windows user.');
    }
    fs.writeFileSync(tmp, text, { encoding: 'utf8' });
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* not made */ }
    throw err;
  }
}

/** @param {string} file @param {(line: string) => void} log @param {(file: string) => boolean} protectFile */
function loadOrCreateMcpKey(file, log, protectFile) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    try {
      const text = fs.readFileSync(file, 'utf8').trim();
      if (text.length >= 32 && !/[\u0000-\u001f\u007f]/.test(text)) {
        let ok = false;
        try {
          ok = Boolean(protectFile(file));
        } catch {
          ok = false;
        }
        if (!ok) throw new Error('The My apps key file could not be limited to this Windows user.');
        return text;
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      let kept = `${file}.damaged-${stamp}`;
      let n = 1;
      while (fs.existsSync(kept)) {
        kept = `${file}.damaged-${stamp}-${n}`;
        n += 1;
      }
      fs.renameSync(file, kept);
      log(`The My apps key file was damaged and was kept as ${kept}.`);
    } catch (err) {
      if (err && /could not be limited/.test(err.message || '')) {
        log('The My apps key file could not be limited to this Windows user.');
        throw err;
      }
      log('The My apps key file could not be read. A new key will be made.');
    }
  }
  const key = randomBytes(32).toString('hex');
  try {
    writePrivateFile(file, `${key}\n`, protectFile);
  } catch (err) {
    log('The My apps key file could not be written safely.');
    throw err;
  }
  return key;
}

/** @param {number} ms */
function waitMs(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** @param {number} port */
function portIsFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.unref();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => {
      probe.close(() => resolve(true));
    });
  });
}

/** @param {number} pid */
function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

/** @param {import('node:child_process').ChildProcess} proc @param {number} pid */
function killProcessTree(proc, pid) {
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
    } catch {
      // The taskkill command may fail if the process is already gone.
    }
  }
  try { proc.kill('SIGKILL'); } catch { /* already gone */ }
}

/**
 * Parse an engine target: { address, key, host? }.
 * @param {unknown} info
 */
function readEngineTarget(info) {
  if (!info || typeof info !== 'object') return null;
  const raw = typeof info.address === 'string' ? info.address.trim() : '';
  const key = typeof info.key === 'string' ? info.key : '';
  if (!raw || !key) return null;
  let url;
  try {
    url = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? new URL(raw) : new URL(`http://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  let hostHeader = url.host;
  if (typeof info.host === 'string' && info.host.trim() !== '') {
    const hostText = info.host.trim();
    try {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(hostText)) hostHeader = new URL(hostText).host;
      else hostHeader = new URL(`http://${hostText}`).host;
    } catch {
      return null;
    }
  }
  if (!hostHeader || /[\r\n]/.test(hostHeader)) return null;
  return {
    protocol: url.protocol,
    hostname: url.hostname,
    port,
    hostHeader,
    key,
    basePath: url.pathname.replace(/\/+$/, ''),
  };
}

/**
 * Small JSON request to the engine. Never logs headers, keys or bodies.
 * @param {{ protocol: string, hostname: string, port: number, hostHeader: string, key: string, basePath: string }} target
 * @param {string} method
 * @param {string} apiPath
 * @param {unknown} [body]
 * @param {number} [timeoutMs]
 */
function engineRequest(target, method, apiPath, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const text = body === undefined ? null : JSON.stringify(body);
    /** @type {Record<string, string | number>} */
    const headers = {
      host: target.hostHeader,
      'x-nod-desktop-token': target.key,
      accept: 'application/json',
    };
    if (text !== null) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(text);
    }
    const transport = target.protocol === 'https:' ? https : http;
    const req = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method,
      path: `${target.basePath}${apiPath}`,
      headers,
      agent: false,
      setHost: false,
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) {
          req.destroy(new Error('answer too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        if (raw.trim() !== '') {
          try { json = JSON.parse(raw); } catch { json = null; }
        }
        resolve({ status: res.statusCode ?? 0, json });
      });
      res.on('error', () => reject(new Error('The engine answer could not be read.')));
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error('The engine did not answer in time.'));
    });
    req.on('error', () => reject(new Error('The engine is not reachable.')));
    if (text !== null) req.end(text);
    else req.end();
  });
}

/**
 * Check the same condition as Start-Apps: connected, with this endpoint.
 * @param {any} app
 * @param {string} endpoint
 */
function isKnownConnection(app, endpoint) {
  if (!app || typeof app !== 'object' || app.status !== 'connected') return false;
  const paths = app.accessPaths;
  if (!paths) return false;
  if (Array.isArray(paths)) {
    return paths.some((item) => {
      if (typeof item === 'string') return item === endpoint;
      if (item && typeof item === 'object') {
        if (typeof item.endpoint === 'string') return item.endpoint === endpoint;
        if (Array.isArray(item.endpoint)) return item.endpoint.includes(endpoint);
      }
      return false;
    });
  }
  if (typeof paths === 'object') {
    if (typeof paths.endpoint === 'string') return paths.endpoint === endpoint;
    if (Array.isArray(paths.endpoint)) return paths.endpoint.includes(endpoint);
  }
  return false;
}

/**
 * The old My apps connections that must be removed so the Connections page
 * shows My apps once: an old port or a second copy with the same endpoint.
 * Keeps one connection that already has this endpoint.
 * @param {any[]} apps
 * @param {string} endpoint
 */
export function myAppsConnectionsToRemove(apps, endpoint) {
  if (!Array.isArray(apps)) return [];
  const mine = apps.filter(
    (app) =>
      app &&
      typeof app === 'object' &&
      app.name === 'My apps' &&
      typeof app.slug === 'string' &&
      typeof app.connectionId === 'string',
  );
  const keep = mine.find((app) => isKnownConnection(app, endpoint));
  return mine
    .filter((app) => app !== keep)
    .map((app) => ({ slug: app.slug, connectionId: app.connectionId }));
}

/**
 * Start the My apps service.
 * @param {{
 *   dataDir?: string,
 *   dataFile?: string,
 *   mcpKeyFile?: string,
 *   serverDir?: string,
 *   port?: number,
 *   endpoint?: string,
 *   nodePath?: string,
 *   environment?: Record<string, string | undefined>,
 *   log?: (line: string) => void,
 *   spawnImpl?: typeof realSpawn,
 *   protectFile?: (file: string) => boolean,
 *   restartBaseMs?: number,
 *   restartMaxMs?: number,
 *   restartResetMs?: number,
 *   maxCrashes?: number,
 *   healthTimeoutMs?: number,
 *   healthPollMs?: number,
 *   registerRetryMs?: number,
 *   engineTimeoutMs?: number,
 *   engine?: () => ({ address?: string, key?: string, host?: string } | null),
 * }} [options]
 */
export async function startMyAppsService({
  dataDir,
  dataFile,
  mcpKeyFile,
  serverDir = DEFAULT_SERVER_DIR,
  port = 4320,
  endpoint,
  nodePath = process.execPath,
  environment = {},
  log = () => {},
  spawnImpl = realSpawn,
  protectFile = protectFileForCurrentUser,
  restartBaseMs = 1000,
  restartMaxMs = 60_000,
  restartResetMs = 60_000,
  maxCrashes = 10,
  healthTimeoutMs = 30_000,
  healthPollMs = 40,
  registerRetryMs = 5000,
  engineTimeoutMs = 10_000,
  engine = () => null,
} = {}) {
  if (typeof engine !== 'function') throw new Error('The engine callback must be a function.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    const err = new Error('The My apps port must be a whole number from 1 to 65535.');
    err.code = 'MY_APPS_BAD_PORT';
    throw err;
  }
  if (!dataFile && !dataDir) {
    const err = new Error('A data folder is required for My apps.');
    err.code = 'MY_APPS_NO_DATA';
    throw err;
  }
  const dir = dataDir ?? path.dirname(dataFile);
  fs.mkdirSync(dir, { recursive: true });
  const dbFile = path.resolve(dataFile ?? path.join(dir, 'my-apps.db'));
  const keyFile = path.resolve(mcpKeyFile ?? path.join(dir, 'my-apps.key'));
  const serverScript = path.resolve(serverDir, 'server.mjs');
  if (!fs.existsSync(serverScript)) {
    const err = new Error('The My apps server file was not found.');
    err.code = 'MY_APPS_NO_SERVER';
    throw err;
  }
  const assistantEndpoint = endpoint ?? `http://127.0.0.1:${port}/mcp`;

  const safeLog = (line) => {
    try { log(line); } catch { /* logging must not stop the service. */ }
  };

  const mcpKey = loadOrCreateMcpKey(keyFile, safeLog, protectFile);
  const phoneKey = randomBytes(32).toString('hex');
  const phoneKeySha256 = createHash('sha256').update(phoneKey, 'utf8').digest('hex');

  /** @type {Record<string, string>} */
  const childEnv = {};
  for (const [name, value] of Object.entries({ ...process.env, ...environment })) {
    if (typeof value === 'string') childEnv[name] = value;
  }
  if (typeof environment.PUBLIC_URL !== 'string') delete childEnv.PUBLIC_URL;
  childEnv.ELECTRON_RUN_AS_NODE = '1';
  childEnv.PHONE_KEY_SHA256 = phoneKeySha256;
  childEnv.MCP_KEY = mcpKey;
  childEnv.PORT = String(port);
  childEnv.HOST = '127.0.0.1';
  childEnv.DATA_FILE = dbFile;

  let child = null;
  let childPid = null;
  let stopping = false;
  let ready = false;
  let readyGen = 0;
  let generation = 0;
  let startCount = 0;
  let restartCount = 0;
  let consecutiveFailures = 0;
  let lastRestartDelayMs = 0;
  let failed = false;
  let failureReason = '';
  let restartTimer = null;
  let stableTimer = null;
  let registerTimer = null;
  let registered = false;
  let registerInFlight = null;
  let lastOutput = '';

  const capture = (chunk) => {
    lastOutput = `${lastOutput}${chunk.toString('utf8')}`;
    if (lastOutput.length > 4096) lastOutput = lastOutput.slice(-4096);
  };

  function clearTimers() {
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    if (stableTimer) { clearTimeout(stableTimer); stableTimer = null; }
    if (registerTimer) { clearTimeout(registerTimer); registerTimer = null; }
  }

  function scheduleRegisterRetry() {
    if (stopping || registered || registerTimer) return;
    registerTimer = setTimeout(() => {
      registerTimer = null;
      if (!stopping && !registered) void registerWithEngine().catch(() => {});
    }, registerRetryMs);
    if (typeof registerTimer.unref === 'function') registerTimer.unref();
  }

  async function registerWithEngine() {
    if (registered) return { ok: true, alreadyRegistered: true };
    if (stopping) return { ok: false, stopped: true };
    if (registerInFlight) return registerInFlight;
    let target;
    try {
      target = readEngineTarget(engine());
    } catch {
      target = null;
    }
    if (!target) {
      scheduleRegisterRetry();
      return { ok: false, notReady: true };
    }
    registerInFlight = (async () => {
      try {
        const list = await engineRequest(target, 'GET', '/api/apps', undefined, engineTimeoutMs);
        if (list.status !== 200) throw new Error('The engine did not list apps.');
        const apps = Array.isArray(list.json)
          ? list.json
          : list.json && Array.isArray(list.json.apps) ? list.json.apps : [];
        const stale = myAppsConnectionsToRemove(apps, assistantEndpoint);
        for (const extra of stale) {
          await engineRequest(
            target,
            'POST',
            `/api/apps/${encodeURIComponent(extra.slug)}/accounts/${encodeURIComponent(extra.connectionId)}/disconnect`,
            {},
            engineTimeoutMs,
          ).catch(() => {});
        }
        if (apps.some((app) => isKnownConnection(app, assistantEndpoint))) {
          registered = true;
          return { ok: true, known: true, removed: stale.length };
        }
        const created = await engineRequest(target, 'POST', '/api/apps/mcp', {
          name: 'My apps',
          endpoint: assistantEndpoint,
          auth: 'bearer',
        }, engineTimeoutMs);
        if (created.status < 200 || created.status >= 300) throw new Error('The engine did not make the connection.');
        const id = created.json && typeof created.json.id === 'string' ? created.json.id : '';
        if (!id) throw new Error('The engine sent no connection id.');
        const complete = await engineRequest(
          target,
          'POST',
          `/api/apps/discovery/${encodeURIComponent(id)}/complete`,
          { token: mcpKey, accountName: 'This PC' },
          engineTimeoutMs,
        );
        if (complete.status < 200 || complete.status >= 300) throw new Error('The engine did not complete the connection.');
        registered = true;
        safeLog('My apps is connected to the assistant.');
        return { ok: true, known: false, id };
      } catch {
        safeLog('My apps could not be connected to the assistant yet. Trying again later.');
        scheduleRegisterRetry();
        return { ok: false };
      } finally {
        registerInFlight = null;
      }
    })();
    return registerInFlight;
  }

  function checkHealth() {
    return new Promise((resolve) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1000 }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode === 200));
        res.on('error', () => resolve(false));
      });
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.on('error', () => resolve(false));
    });
  }

  function childAlive() {
    return Boolean(child && child.exitCode === null && child.signalCode === null);
  }

  function markReady(myGen) {
    if (myGen !== generation || stopping || readyGen === myGen) return;
    if (!childAlive()) return;
    readyGen = myGen;
    ready = true;
    safeLog(`My apps service is ready on 127.0.0.1:${port}.`);
    if (stableTimer) { clearTimeout(stableTimer); stableTimer = null; }
    stableTimer = setTimeout(() => {
      stableTimer = null;
      if (myGen === generation && !failed) consecutiveFailures = 0;
    }, restartResetMs);
    if (typeof stableTimer.unref === 'function') stableTimer.unref();
    void registerWithEngine().catch(() => {});
  }

  async function healthLoop(myGen) {
    while (myGen === generation && !stopping && readyGen !== myGen) {
      if (!childAlive()) return;
      const ok = await checkHealth();
      if (myGen !== generation || stopping) return;
      if (ok) {
        if (!childAlive()) return;
        markReady(myGen);
        return;
      }
      await delay(healthPollMs);
    }
  }

  function handleEnd(myGen) {
    if (myGen !== generation) return;
    generation += 1;
    ready = false;
    readyGen = 0;
    child = null;
    childPid = null;
    if (stableTimer) { clearTimeout(stableTimer); stableTimer = null; }
    if (stopping) return;
    restartCount += 1;
    consecutiveFailures += 1;
    if (consecutiveFailures >= maxCrashes) {
      failed = true;
      failureReason = `My apps stopped unexpectedly ${consecutiveFailures} times in a row and was not started again.`;
      safeLog(failureReason);
      return;
    }
    const delayMs = Math.min(restartMaxMs, restartBaseMs * 2 ** Math.min(consecutiveFailures - 1, 20));
    lastRestartDelayMs = delayMs;
    safeLog(`My apps service stopped unexpectedly. It will start again in ${delayMs} ms.`);
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (!stopping) void spawnChild();
    }, delayMs);
    if (typeof restartTimer.unref === 'function') restartTimer.unref();
  }

  async function spawnChild() {
    if (stopping) return;
    const myGen = ++generation;
    ready = false;
    const free = await portIsFree(port);
    if (myGen !== generation || stopping) return;
    if (!free) {
      handleEnd(myGen);
      return;
    }
    startCount += 1;
    let proc;
    try {
      proc = spawnImpl(nodePath, [serverScript], {
        cwd: serverDir,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
        shell: false,
      });
    } catch {
      handleEnd(myGen);
      return;
    }
    child = proc;
    childPid = typeof proc.pid === 'number' ? proc.pid : null;
    let ended = false;
    const onEnd = () => {
      if (ended) return;
      ended = true;
      handleEnd(myGen);
    };
    if (proc.stdout) proc.stdout.on('data', capture);
    if (proc.stderr) proc.stderr.on('data', capture);
    proc.on('error', onEnd);
    proc.on('exit', onEnd);
    proc.on('message', (message) => {
      if (message === 'ready' || (message && typeof message === 'object' && (message.type === 'ready' || message.ready === true))) {
        markReady(myGen);
      }
    });
    void healthLoop(myGen);
  }

  async function waitFor(predicate, timeoutMs) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (predicate()) return true;
      if (stopping) return false;
      await delay(20);
    }
    return predicate();
  }

  async function stop() {
    if (stopping) return;
    stopping = true;
    generation += 1;
    ready = false;
    readyGen = 0;
    clearTimers();
    const proc = child;
    if (proc && proc.pid && proc.exitCode === null && proc.signalCode === null) {
      const pid = proc.pid;
      const realExit = new Promise((resolve) => {
        if (proc.exitCode !== null || proc.signalCode !== null) {
          resolve(true);
          return;
        }
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve(true);
        };
        proc.once('exit', finish);
        proc.once('close', finish);
      });
      try {
        if (proc.connected) proc.send('stop');
        else proc.kill();
      } catch {
        try { proc.kill(); } catch { /* already gone */ }
      }
      const ended = await Promise.race([realExit, waitMs(4000).then(() => false)]);
      if (!ended) {
        killProcessTree(proc, pid);
        await Promise.race([realExit, waitMs(4000).then(() => true)]);
        let tries = 0;
        while (isPidAlive(pid) && tries < 20) {
          tries += 1;
          killProcessTree(proc, pid);
          await waitMs(100);
        }
      }
    }
    child = null;
    childPid = null;
  }

  async function start() {
    if (failed || stopping) {
      failed = false;
      failureReason = '';
      consecutiveFailures = 0;
      stopping = false;
      generation += 1;
      clearTimers();
    }
    if (!childAlive()) {
      await spawnChild();
    }
    const started = await waitFor(() => ready, healthTimeoutMs);
    if (!started) {
      await stop();
      const err = new Error('The My apps service did not start.');
      err.code = 'MY_APPS_NOT_STARTED';
      throw err;
    }
    await registerWithEngine().catch(() => {});
    return api.status();
  }

  const api = {
    port,
    endpoint: assistantEndpoint,
    /** The gateway and the window send this target, its key and its header name. */
    myApps() {
      if (!ready || !child || stopping) return null;
      return {
        address: `http://127.0.0.1:${port}`,
        key: phoneKey,
        authHeader: 'authorization',
        authPrefix: 'Bearer ',
      };
    },
    register: () => registerWithEngine(),
    start,
    async waitUntilRegistered(timeoutMs = 5000) {
      return waitFor(() => registered, timeoutMs);
    },
    status() {
      const running = Boolean(child && ready && !stopping);
      const state = failed ? 'failed' : stopping ? 'stopped' : running ? 'ready' : 'starting';
      return {
        state,
        running,
        ready,
        pid: childPid,
        port,
        startCount,
        restarts: restartCount,
        registered,
        lastRestartDelayMs,
        ...(failed ? { reason: failureReason } : {}),
      };
    },
    stop,
    lastOutput: () => lastOutput,
  };

  if (!(await portIsFree(port))) {
    const err = new Error('The My apps port is already used by another program, so My apps did not start.');
    err.code = 'MY_APPS_NOT_STARTED';
    throw err;
  }
  await start();
  return api;
}

export default startMyAppsService;
