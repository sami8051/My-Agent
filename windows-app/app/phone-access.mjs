// Phone access for the desktop app: phones store, My apps service, phone
// gateway and Tailscale, created once after the engine is ready. The logic is
// here; the Electron main process only creates windows and passes callbacks.
// Keys and connection code text never leave this module (except the QR SVG
// that goes to the code window); they are never logged or sent to the window.
import { spawnSync as spawnSyncProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createPhones } from './phones.mjs';
import {
  DEFAULT_PROFILE_ID,
  isAllowedPhoneProfileId,
  isMemberProfileId,
  validateProfileId,
} from './shared-spaces-bridge.mjs';
import { startMyAppsService } from './my-apps-service.mjs';
import { startGateway } from './gateway.mjs';
import { createTailscale } from './tailscale.mjs';
import { makeConnectCode, pickHomeWifiAddress } from './connect-code.mjs';
import {
  parseBridgeMessage,
  answerBridgeCall,
  refusalReply,
  pictureIdFromReference,
  isUuid,
  withTimeout,
  BRIDGE_CALL_TIMEOUT_MS,
} from './my-apps-bridge.mjs';

export const DEFAULT_GATEWAY_PORT = 4310;
export const DEFAULT_APPS_PORT = 4320;
export const OLDER_SETUP_FOLDER_NAME = 'My Agent';
export const OLDER_SETUP_FILES = ['setup.ps1', 'nod.version'];
export const OLDER_SETUP_MESSAGE =
  'Your older My Agent on this computer still serves your phone. Phone access moves here together with your data.';
// The two compose projects of the older Docker setup. The my-agent project
// is never touched: it keeps running beside My Agent.
export const OLDER_SETUP_PROJECTS = ['my-agent-nod', 'my-agent-apps'];
export const FALLBACK_APPS_PORT_COUNT = 9;
export const TAILSCALE_DOWNLOAD_URL = 'https://tailscale.com/download/windows';
export const TAILSCALE_SIGN_IN_URL = 'https://login.tailscale.com/start';
const LOGIN_PREFIX = 'https://login.tailscale.com/';

/** Default My apps service folder when the app modules sit next to it. */
export function defaultServerDir() {
  const beside = path.resolve(import.meta.dirname, 'miniapps');
  if (fs.existsSync(path.join(beside, 'server.mjs'))) return beside;
  const up = path.resolve(import.meta.dirname, '..', '..', 'miniapps');
  return up;
}

/**
 * The folder of the older Docker-based My Agent on this PC. It is found by its
 * files only; nothing in it is ever read or changed. A test profile can name
 * the folder with MY_AGENT_TEST_OLDER_FOLDER; a normal build ignores that value.
 * @param {{ testProfile?: boolean, env?: NodeJS.ProcessEnv }} [options]
 */
export function olderMyAgentFolder({ testProfile = false, env = process.env } = {}) {
  if (testProfile === true) {
    const value =
      typeof env.MY_AGENT_TEST_OLDER_FOLDER === 'string' ? env.MY_AGENT_TEST_OLDER_FOLDER.trim() : '';
    return value === '' ? null : path.resolve(value);
  }
  const local =
    typeof env.LOCALAPPDATA === 'string' && env.LOCALAPPDATA.trim() !== ''
      ? env.LOCALAPPDATA.trim()
      : path.join(os.homedir(), 'AppData', 'Local');
  return path.join(local, 'Programs', OLDER_SETUP_FOLDER_NAME);
}

/**
 * True when both marker files of the older My Agent exist. Only their presence
 * is checked. A folder that cannot be read counts as there.
 * @param {{
 *   testProfile?: boolean,
 *   env?: NodeJS.ProcessEnv,
 *   statImpl?: (file: string) => unknown,
 * }} [options]
 */
export function olderMyAgentPresent({
  testProfile = false,
  env = process.env,
  statImpl = fs.statSync,
} = {}) {
  const folder = olderMyAgentFolder({ testProfile, env });
  if (!folder) return false;
  for (const name of OLDER_SETUP_FILES) {
    try {
      statImpl(path.join(folder, name));
    } catch (error) {
      if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false;
      return true;
    }
  }
  return true;
}

/**
 * Ports and the Tailscale command. Both environment values are read only in
 * a test profile; a normal build always uses 4310, 4320 and "tailscale".
 * @param {{ testProfile?: boolean, env?: NodeJS.ProcessEnv }} [options]
 */
export function resolveTestProfileConfig({ testProfile = false, env = process.env } = {}) {
  const config = {
    gatewayPort: DEFAULT_GATEWAY_PORT,
    appsPort: DEFAULT_APPS_PORT,
    tailscaleCommand: 'tailscale',
    tailscaleBaseArgs: [],
    dockerCommand: 'docker',
    dockerBaseArgs: [],
  };
  if (testProfile !== true) return config;
  const ports = typeof env.MY_AGENT_TEST_PORTS === 'string' ? env.MY_AGENT_TEST_PORTS.trim() : '';
  if (ports !== '') {
    const match = /^(\d{1,5})\s*,\s*(\d{1,5})$/.exec(ports);
    const gateway = match ? Number(match[1]) : NaN;
    const apps = match ? Number(match[2]) : NaN;
    if (
      !Number.isInteger(gateway) ||
      gateway < 1 ||
      gateway > 65535 ||
      !Number.isInteger(apps) ||
      apps < 1 ||
      apps > 65535 ||
      gateway === apps
    ) {
      throw new Error('MY_AGENT_TEST_PORTS must be <gateway>,<my apps> with two different ports.');
    }
    config.gatewayPort = gateway;
    config.appsPort = apps;
  }
  const command = typeof env.MY_AGENT_TEST_TAILSCALE === 'string' ? env.MY_AGENT_TEST_TAILSCALE.trim() : '';
  if (command !== '') {
    if (/\.(?:mjs|cjs|js)$/i.test(command)) {
      config.tailscaleCommand = process.execPath;
      config.tailscaleBaseArgs = [command];
    } else {
      config.tailscaleCommand = command;
      config.tailscaleBaseArgs = [];
    }
  }
  const docker = typeof env.MY_AGENT_TEST_DOCKER === 'string' ? env.MY_AGENT_TEST_DOCKER.trim() : '';
  if (docker !== '') {
    if (/\.(?:mjs|cjs|js)$/i.test(docker)) {
      config.dockerCommand = process.execPath;
      config.dockerBaseArgs = [docker];
    } else {
      config.dockerCommand = docker;
      config.dockerBaseArgs = [];
    }
  }
  return config;
}

function safeLog(log, line) {
  try {
    log(line);
  } catch {
    // A log callback must never stop phone access.
  }
}

const PHONE_ABOUT_BODY_LIMIT = 8 * 1024;

function sendPhoneJson(res, status, data) {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  try {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': body.length,
      'cache-control': 'no-store',
      connection: 'close',
    });
    res.end(body);
  } catch {
    try { res.destroy(); } catch { /* already gone */ }
  }
}

function readPhoneBody(req, limit = PHONE_ABOUT_BODY_LIMIT) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) finish({ ok: false, tooLarge: true, text: '' });
      else finish({ ok: true, tooLarge: false, text: Buffer.concat(chunks).toString('utf8') });
    });
    req.on('error', () => finish({ ok: false, tooLarge: false, text: '' }));
    req.on('aborted', () => finish({ ok: false, tooLarge: false, text: '' }));
  });
}

/**
 * TASK-2P C6: the PC-side About routes reached through the phone gateway.
 * The gateway checks the paired phone key first. A version or command sent by
 * the phone is ignored: only the fixed action runs, and a restart choice must
 * be "now" or "tonight".
 */
export function createMyAgentPhoneRequest({ read, update, restart } = {}) {
  return function handleMyAgentRequest(req, res, options = {}) {
    const method = options.method || req.method || 'GET';
    const apiPath = options.path || '';
    const respond = (status, data) => {
      sendPhoneJson(res, status, data);
      return true;
    };
    const known =
      apiPath === '/api/myagent/about' ||
      apiPath === '/api/myagent/about/update' ||
      apiPath === '/api/myagent/about/restart';
    if (!known) {
      req.resume();
      return Promise.resolve(respond(404, { ok: false, error: 'Not found.' }));
    }
    if (apiPath === '/api/myagent/about') {
      req.resume();
      if (method !== 'GET') return Promise.resolve(respond(405, { ok: false, error: 'Use GET.' }));
      if (typeof read !== 'function') {
        return Promise.resolve(respond(503, { ok: false, error: 'About is not ready. Try again.' }));
      }
      return Promise.resolve()
        .then(() => read())
        .then((info) => respond(200, info && typeof info === 'object' && !Array.isArray(info) ? info : {}))
        .catch(() => respond(500, { ok: false, error: 'About could not be read.' }));
    }
    if (method !== 'POST') {
      req.resume();
      return Promise.resolve(respond(405, { ok: false, error: 'Use POST.' }));
    }
    return readPhoneBody(req).then((body) => {
      if (!body.ok) {
        return respond(
          body.tooLarge ? 413 : 400,
          body.tooLarge ? { ok: false, error: 'The request is too large.' } : { ok: false, error: 'The request could not be read.' },
        );
      }
      if (apiPath === '/api/myagent/about/update') {
        // The body is read and dropped; no version or command from the phone is used.
        if (typeof update !== 'function') {
          return respond(503, { ok: false, error: 'Updates are not ready. Try again.' });
        }
        return Promise.resolve()
          .then(() => update())
          .then((answer) => respond(200, answer && typeof answer === 'object' ? answer : { ok: true }))
          .catch(() => respond(500, { ok: false, error: 'The update could not be started.' }));
      }
      let parsed = null;
      try {
        parsed = body.text.trim() === '' ? {} : JSON.parse(body.text);
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return respond(400, { ok: false, message: 'Choose Now or Tonight.' });
      }
      const choice = parsed.choice;
      if (choice !== 'now' && choice !== 'tonight') {
        return respond(400, { ok: false, message: 'Choose Now or Tonight.' });
      }
      if (typeof restart !== 'function') {
        return respond(503, { ok: false, message: 'Updates are not ready. Try again.' });
      }
      return Promise.resolve()
        .then(() => restart(choice))
        .then((answer) => {
          const ok = !(answer && answer.ok === false);
          return respond(ok ? 200 : 400, answer && typeof answer === 'object' ? answer : { ok });
        })
        .catch(() => respond(500, { ok: false, message: 'The update could not be answered.' }));
    });
  };
}

function portMessage(service, port, older) {
  if (older) return 'The older My Agent on this PC still answers your phone.';
  return `Port ${port} is used by another program. Close it, then try again.`;
}

function portListening(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch { /* already gone */ }
      resolve(value);
    };
    const timer = setTimeout(() => finish(true), 500);
    if (typeof timer.unref === 'function') timer.unref();
    socket.once('connect', () => finish(true));
    socket.once('error', (err) => finish(Boolean(err && err.code !== 'ECONNREFUSED')));
  });
}

function httpProbe(port, requestPath) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: requestPath,
        method: 'GET',
        headers: { host: `127.0.0.1:${port}`, accept: 'application/json' },
        agent: false,
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
          if (text.length > 4096) res.destroy();
        });
        res.on('end', () => finish({ status: res.statusCode ?? 0, body: text }));
        res.on('error', () => finish({ status: res.statusCode ?? 0, body: text }));
      },
    );
    req.setTimeout(700, () => {
      req.destroy();
      finish({ status: 0, body: '' });
    });
    req.on('error', () => finish({ status: 0, body: '' }));
    req.end();
  });
}

async function identifyOlder(port) {
  // The older Docker setup uses 4310 for its engine and 4320 for My apps.
  // Both answer their health route with {"ok":true}.
  const paths = [...new Set([port === DEFAULT_APPS_PORT ? '/health' : '/api/health', '/health'])];
  for (const requestPath of paths) {
    const answer = await httpProbe(port, requestPath);
    if (answer.status === 200 && /"ok"\s*:\s*true/.test(answer.body)) return true;
  }
  return false;
}

function normalizeName(value) {
  if (typeof value !== 'string') throw new Error('The phone name must be text.');
  const name = value.trim();
  if (name.length === 0) throw new Error('The phone name must not be empty.');
  if (Array.from(name).length > 60) throw new Error('The phone name must be at most 60 characters.');
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new Error('The phone name has a character that cannot be used.');
  return name;
}

function isCheckedLoginLink(value) {
  if (typeof value !== 'string' || !value.startsWith(LOGIN_PREFIX)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'login.tailscale.com';
  } catch {
    return false;
  }
}

function summarizeApp(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id : '';
  if (!id) return null;
  const appears =
    raw.appears && typeof raw.appears === 'object' && Array.isArray(raw.appears.days)
      ? {
          days: raw.appears.days.filter((day) => Number.isInteger(day) && day >= 1 && day <= 7),
          ...(typeof raw.appears.from === 'string' && typeof raw.appears.to === 'string'
            ? { from: raw.appears.from, to: raw.appears.to }
            : {}),
        }
      : null;
  return {
    id,
    name: typeof raw.name === 'string' ? raw.name : 'App',
    icon: typeof raw.icon === 'string' ? raw.icon : '📱',
    description: typeof raw.description === 'string' ? raw.description : '',
    version: Number.isFinite(raw.version) ? raw.version : 1,
    itemCount: Number.isFinite(raw.itemCount) ? raw.itemCount : 0,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    lastChange: raw.lastChange === 'updated' ? 'updated' : 'created',
    appears: appears && appears.days.length > 0 ? appears : null,
    refreshedAt: typeof raw.refreshedAt === 'string' ? raw.refreshedAt : null,
  };
}

function summarizeActions(raw) {
  if (!Array.isArray(raw)) return [];
  const actions = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const id = typeof entry.id === 'string' ? entry.id : '';
    const label = typeof entry.label === 'string' ? entry.label : '';
    const prompt = typeof entry.prompt === 'string' ? entry.prompt : '';
    if (!id || !label || !prompt) continue;
    actions.push({ id, label, prompt });
  }
  return actions;
}

function raceTimeout(promise, ms) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      resolve(false);
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();
    promise.then(
      () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(true);
      },
    );
  });
}

export function createPhoneAccess({
  dataDir,
  log = () => {},
  testProfile = false,
  env = process.env,
  nodePath = process.execPath,
  serverDir,
  protectFile,
  codeWindow = null,
  openExternal = async () => {},
  confirmRun = async () => false,
  confirmOpen = async () => false,
  pickPicture = async () => null,
  sendMessage = async () => {
    throw new Error('My Agent is not ready.');
  },
  getEngine = () => null,
  getTheme = () => 'light',
  aboutActions = null,
  gatewayCloseTimeoutMs = 3000,
  appsStopTimeoutMs = 9000,
  createPhonesImpl = createPhones,
  startMyAppsServiceImpl = startMyAppsService,
  startGatewayImpl = startGateway,
  createTailscaleImpl = createTailscale,
  makeConnectCodeImpl = makeConnectCode,
  getNetworkInterfaces = os.networkInterfaces,
  spawnImpl,
  spawnSyncImpl = spawnSyncProcess,
  phonesOptions = {},
} = {}) {
  if (typeof dataDir !== 'string' || dataDir.length === 0) throw new Error('A data folder is required.');

  const emitter = new EventEmitter();
  const stateFile = path.join(dataDir, 'phone-access.json');
  const activeCalls = new Map();
  const detailCache = new Map();

  let config = resolveTestProfileConfig({ testProfile: false, env: {} });
  let phones = null;
  let myAppsService = null;
  let gateway = null;
  let tailscale = null;
  let listenersAttached = false;
  const loadedState = loadState();
  let enabled = loadedState.enabled;
  let homeWifiEnabled = loadedState.homeWifiEnabled;
  let homeWifiQueue = Promise.resolve();
  let started = false;
  let startPromise = null;
  let stopping = false;
  let stopped = false;
  let stopPromise = null;
  let portProblem = null;
  let lastError = null;
  let olderSetup = false;
  let appsPortInUse = DEFAULT_APPS_PORT;
  let tailscaleInfo = null;
  let tailscaleChecked = false;
  let pendingCode = null;
  let recentConnected = null;
  let publicHostName = null;
  let appsPublicUrl = null;
  let appsEnvSync = null;
  let storedCheckedLink = null;
  let stateRefresh = null;

  function safe(line) {
    safeLog(log, line);
  }

  function emitChanged() {
    try {
      emitter.emit('changed');
    } catch {
      // A listener must never stop phone access.
    }
  }

  function loadState() {
    try {
      const text = fs.readFileSync(stateFile, 'utf8');
      const parsed = JSON.parse(text);
      const on = parsed && parsed.version === 1 && parsed.enabled === true;
      return {
        enabled: on,
        homeWifiEnabled: on && parsed.homeWifiEnabled === true,
      };
    } catch {
      return { enabled: false, homeWifiEnabled: false };
    }
  }

  function persistEnabled() {
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = `${stateFile}.tmp-${randomUUID()}`;
      const saved = { version: 1, enabled: true, ...(homeWifiEnabled ? { homeWifiEnabled: true } : {}) };
      fs.writeFileSync(tmp, `${JSON.stringify(saved, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      fs.renameSync(tmp, stateFile);
    } catch {
      safe('The phone access setting could not be saved.');
    }
  }

  /** The Home Wi-Fi address for a phone on this LAN, or null when it is off. */
  function homeWifiAddress() {
    if (!homeWifiEnabled) return null;
    let interfaces = null;
    try {
      interfaces = getNetworkInterfaces();
    } catch {
      interfaces = null;
    }
    const address = pickHomeWifiAddress(interfaces);
    return address ? `http://${address}:${config.gatewayPort}` : null;
  }

  /** The Home Wi-Fi QR SVG while a pairing code is active. The key stays out of the snapshot. */
  function homeWifiQrSvg() {
    if (!homeWifiEnabled || !pendingCode || !pendingCode.token) return null;
    const address = homeWifiAddress();
    if (!address) return null;
    try {
      return makeConnectCodeImpl({
        address,
        token: pendingCode.token,
        title: 'My Agent Home Wi-Fi connection code',
        alt: `Home Wi-Fi connection code for ${pendingCode.name}`,
      }).svg;
    } catch {
      return null;
    }
  }

  function engineInfo() {
    let engine;
    try {
      engine = getEngine();
    } catch {
      engine = null;
    }
    if (!engine || typeof engine !== 'object') return null;
    if (typeof engine.address !== 'string' || typeof engine.key !== 'string') return null;
    if (!engine.address || !engine.key) return null;
    return {
      address: engine.address,
      key: engine.key,
      // The desktop engine reads its key only from this header.
      authHeader: 'x-nod-desktop-token',
      authPrefix: '',
      ...(typeof engine.host === 'string' && engine.host ? { host: engine.host } : {}),
    };
  }

  function snapshot() {
    let appsStatus = null;
    try {
      appsStatus = myAppsService ? myAppsService.status() : null;
    } catch {
      appsStatus = null;
    }
    const currentAppsPort =
      myAppsService && Number.isInteger(myAppsService.port) ? myAppsService.port : appsPortInUse;
    return {
      started,
      enabled,
      olderSetup,
      appsPort: currentAppsPort,
      phones: phones ? phones.list() : [],
      notices: phones ? phones.notices() : [],
      pending: pendingCode
        ? {
            id: pendingCode.id,
            name: pendingCode.name,
            expiresAt: pendingCode.expiresAt,
            profileId: pendingCode.profileId ?? DEFAULT_PROFILE_ID,
          }
        : null,
      connected: recentConnected,
      damaged: phones?.damaged ?? null,
      portProblem: portProblem ? { ...portProblem } : null,
      lastError,
      tailscale: tailscaleInfo ? { ...tailscaleInfo } : null,
      tailscaleChecked,
      appsState: portProblem?.service === 'apps' ? 'blocked' : appsStatus ? appsStatus.state : myAppsService ? 'starting' : 'off',
      gatewayRunning: Boolean(gateway),
      homeWifiEnabled,
      homeWifiAddress: homeWifiAddress(),
      homeWifiQrSvg: homeWifiQrSvg(),
    };
  }

  function applyTailscale(result) {
    const value = result && typeof result === 'object' ? result : {};
    const state = typeof value.state === 'string' ? value.state : 'unknown';
    const name = typeof value.name === 'string' && value.name ? value.name.toLowerCase() : null;
    const address = typeof value.address === 'string' && value.address ? value.address : null;
    const rootShared = value.rootShared === true;
    if (state === 'https_not_allowed') {
      if (isCheckedLoginLink(value.link)) storedCheckedLink = value.link;
    } else {
      storedCheckedLink = null;
    }
    const danger =
      value.danger && value.danger.code === 'funnel'
        ? {
            code: 'funnel',
            message:
              typeof value.danger.message === 'string' && value.danger.message
                ? value.danger.message
                : 'Tailscale Funnel is on for this address. Anyone on the internet can reach it. Turn it off in Tailscale.',
          }
        : null;
    tailscaleInfo = {
      state,
      ...(name ? { name } : {}),
      ...(address ? { address } : {}),
      rootShared,
      old_apps_share: value.old_apps_share === true,
      ...(danger ? { danger } : {}),
      canOpenLink: Boolean(storedCheckedLink),
      ...(typeof value.message === 'string' && value.message ? { message: value.message } : {}),
    };
    tailscaleChecked = true;
    publicHostName = state === 'ready' && rootShared && name ? name : null;
    if (started && !stopping && !stopped && myAppsService) {
      void syncAppsPublicUrl().catch(() => {});
    }
  }

  /** The public address My apps needs for its callback links, when Tailscale serves us. */
  function desiredAppsPublicUrl() {
    if (olderSetup) return null;
    const info = tailscaleInfo;
    if (!info || info.state !== 'ready' || info.rootShared !== true) return null;
    const name = typeof info.name === 'string' && info.name ? info.name.toLowerCase() : null;
    return name ? `https://${name}` : null;
  }

  async function startAppsService(port = config.appsPort) {
    const publicUrl = olderSetup ? null : desiredAppsPublicUrl();
    const service = await startMyAppsServiceImpl({
      dataDir: path.join(dataDir, 'my-apps'),
      port,
      nodePath,
      serverDir: serverDir ?? defaultServerDir(),
      environment: publicUrl ? { PUBLIC_URL: publicUrl } : {},
      log: safe,
      engine: () => engineInfo(),
      ...(spawnImpl ? { spawnImpl } : {}),
      ...(protectFile ? { protectFile } : {}),
    });
    appsPortInUse = service && Number.isInteger(service.port) ? service.port : port;
    appsPublicUrl = publicUrl;
    return service;
  }

  /**
   * While the older Docker setup is there, My apps stays inside the window on
   * the next free port after the usual one (4321 to 4329). Nothing is offered
   * to a phone.
   */
  async function startAppsBesideOlderSetup() {
    const last = Math.min(65535, config.appsPort + FALLBACK_APPS_PORT_COUNT);
    let failure = null;
    for (let port = config.appsPort + 1; port <= last; port += 1) {
      try {
        return await startAppsService(port);
      } catch (error) {
        failure = error;
        if (error && error.code === 'MY_APPS_NO_SERVER') break;
        if (!(error && /port is already used/i.test(error.message || ''))) break;
      }
    }
    if (failure && failure.code === 'MY_APPS_NO_SERVER') {
      lastError = 'The My apps files are missing. Install My Agent again.';
    } else {
      lastError = 'My apps did not start. Try again.';
    }
    safe(lastError);
    return null;
  }

  /**
   * Give the running My apps service the right PUBLIC_URL. It starts before
   * Tailscale is known, and phone access can be switched on later; the service
   * reads PUBLIC_URL only at start, so it starts again when the address changes.
   */
  function syncAppsPublicUrl() {
    if (olderSetup) return Promise.resolve();
    if (appsEnvSync) return appsEnvSync;
    appsEnvSync = (async () => {
      for (let round = 0; round < 4; round += 1) {
        if (stopping || stopped || !myAppsService || portProblem?.service === 'apps') return;
        const wanted = desiredAppsPublicUrl();
        if (wanted === appsPublicUrl) return;
        const previous = myAppsService;
        myAppsService = null;
        const stoppedOld = await raceTimeout(
          Promise.resolve().then(() => previous.stop()).catch(() => safe('My apps did not stop cleanly.')),
          appsStopTimeoutMs,
        );
        if (!stoppedOld) safe('My apps did not stop in time.');
        if (stopping || stopped) return;
        let next;
        try {
          next = await startAppsService();
        } catch (error) {
          myAppsService = null;
          await handleAppsFailure(error);
          emitChanged();
          return;
        }
        if (stopping || stopped) {
          await raceTimeout(
            Promise.resolve().then(() => next.stop()).catch(() => {}),
            appsStopTimeoutMs,
          );
          return;
        }
        myAppsService = next;
        lastError = null;
        emitChanged();
      }
    })().finally(() => {
      appsEnvSync = null;
    });
    return appsEnvSync;
  }

  /** True when phone access was switched on or a phone was saved before. */
  function shouldRunGateway() {
    if (!phones) return false;
    if (enabled) return true;
    try {
      const list = phones.list();
      return Array.isArray(list) && list.length > 0;
    } catch {
      return false;
    }
  }

  function startGatewayService() {
    if (!phones) throw new Error('The phone list is not ready.');
    return startGatewayImpl({
      port: config.gatewayPort,
      host: homeWifiEnabled ? '0.0.0.0' : '127.0.0.1',
      engine: () => engineInfo(),
      myApps: () => (myAppsService ? myAppsService.myApps() : null),
      phones,
      log: safe,
      publicHost: () => publicHostName,
      localRequest: createMyAgentPhoneRequest(aboutActions || {}),
    });
  }

  async function handleAppsFailure(error) {
    const occupied = await portListening(config.appsPort);
    if (occupied) {
      const older = await identifyOlder(config.appsPort);
      portProblem = {
        service: 'apps',
        port: config.appsPort,
        older,
        message: portMessage('apps', config.appsPort, older),
      };
      safe(portProblem.message);
      return;
    }
    lastError =
      error && error.code === 'MY_APPS_NO_SERVER'
        ? 'The My apps files are missing. Install My Agent again.'
        : 'My apps did not start. Try again.';
    safe(lastError);
  }

  async function handleGatewayFailure(error) {
    if (error && error.code === 'PORT_IN_USE') {
      const port = Number.isInteger(error.port) ? error.port : config.gatewayPort;
      const older = await identifyOlder(port);
      portProblem = {
        service: 'gateway',
        port,
        older,
        message: portMessage('gateway', port, older),
      };
      safe(portProblem.message);
      return;
    }
    lastError = 'The phone gateway did not start. Try again.';
    safe(lastError);
  }

  function attachPhoneEvents() {
    if (!phones || listenersAttached) return;
    listenersAttached = true;
    phones.on('confirmed', (id) => {
      if (pendingCode && pendingCode.id === id) {
        const phone = phones.get(id);
        recentConnected = phone ? { id: phone.id, name: phone.name } : null;
        pendingCode = null;
        try { codeWindow?.close(); } catch { /* window already gone */ }
      }
      emitChanged();
    });
    phones.on('expired', (id) => {
      if (pendingCode && pendingCode.id === id) {
        pendingCode = null;
        try { codeWindow?.close(); } catch { /* window already gone */ }
      }
      emitChanged();
    });
    phones.on('cancelled', (id) => {
      if (pendingCode && pendingCode.id === id) {
        pendingCode = null;
        try { codeWindow?.close(); } catch { /* window already gone */ }
      }
      emitChanged();
    });
    for (const event of ['added', 'renamed', 'removed', 'notice']) phones.on(event, emitChanged);
  }

  async function refreshTailscaleStatus() {
    if (!tailscale) {
      tailscaleInfo = {
        state: 'unknown',
        rootShared: false,
        old_apps_share: false,
        canOpenLink: false,
        message: 'Tailscale is not available.',
      };
      tailscaleChecked = true;
      return snapshot();
    }
    let result;
    try {
      result = await tailscale.status();
    } catch (error) {
      safe(`Tailscale status failed: ${error && error.code ? error.code : 'error'}`);
      result = {
        state: 'unknown',
        message: 'Tailscale did not answer. Try again.',
      };
    }
    applyTailscale(result);
    return snapshot();
  }

  /**
   * Read the Tailscale state; when the old Docker /my-apps share is still
   * there (it bypasses the gateway and refuses new phones), call connect()
   * once to remove exactly that share while keeping the root path.
   */
  async function refreshTailscaleAndClearOldShare() {
    await refreshTailscaleStatus();
    if (!tailscale || olderSetup || portProblem || stopping || stopped) return;
    if (!tailscaleInfo || tailscaleInfo.old_apps_share !== true) return;
    try {
      applyTailscale(await tailscale.connect());
      safe('The old My apps share was removed.');
    } catch (error) {
      safe(`Tailscale connect failed: ${error && error.code ? error.code : 'error'}`);
    }
  }

  function dockerRun(args) {
    let result;
    try {
      result = spawnSyncImpl(config.dockerCommand, [...config.dockerBaseArgs, ...args], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 120_000,
        env,
      });
    } catch (error) {
      return { ok: false, stdout: '', stderr: String(error && error.message ? error.message : error) };
    }
    if (!result || result.error) {
      return {
        ok: false,
        stdout: '',
        stderr: String(result && result.error ? result.error.message : 'docker did not start'),
      };
    }
    return {
      ok: result.status === 0,
      stdout: String(result.stdout || '').trim(),
      stderr: String(result.stderr || '').trim(),
    };
  }

  /**
   * Move phone access here from the older Docker setup: stop its containers
   * (projects my-agent-nod and my-agent-apps only), set its setup.ps1 aside as
   * setup.ps1.set-aside, then go on with the normal start in this app. Nothing
   * is deleted and the my-agent project is never touched.
   */
  async function useThisApp() {
    if (stopping || stopped) throw new Error('My Agent is closing.');
    if (!olderSetup) return snapshot();
    const folder = olderMyAgentFolder({ testProfile, env });
    if (!folder || !olderMyAgentPresent({ testProfile, env })) {
      olderSetup = false;
      return snapshot();
    }
    for (const project of OLDER_SETUP_PROJECTS) {
      const listed = dockerRun([
        'ps',
        '--quiet',
        '--filter',
        `label=com.docker.compose.project=${project}`,
      ]);
      if (!listed.ok) {
        throw new Error(
          'The older My Agent could not be stopped. Start Docker on this PC, then try again.',
        );
      }
      const ids = listed.stdout.split(/\r?\n/).map((id) => id.trim()).filter(Boolean);
      if (!ids.length) continue;
      const stoppedResult = dockerRun(['stop', ...ids]);
      if (!stoppedResult.ok) {
        throw new Error(
          'The older My Agent could not be stopped. Start Docker on this PC, then try again.',
        );
      }
    }
    const setupFile = path.join(folder, 'setup.ps1');
    const aside = path.join(folder, 'setup.ps1.set-aside');
    try {
      if (fs.existsSync(setupFile)) {
        if (fs.existsSync(aside)) {
          let index = 2;
          while (fs.existsSync(`${aside}-${index}`)) index += 1;
          fs.renameSync(aside, `${aside}-${index}`);
        }
        fs.renameSync(setupFile, aside);
      }
    } catch {
      throw new Error('The older My Agent could not be set aside. Close any program that uses its folder, then try again.');
    }
    olderSetup = false;
    portProblem = null;
    lastError = null;
    if (myAppsService) {
      const previous = myAppsService;
      myAppsService = null;
      await raceTimeout(
        Promise.resolve()
          .then(() => previous.stop())
          .catch(() => safe('My apps did not stop cleanly.')),
        appsStopTimeoutMs,
      );
    }
    safe('Phone access moved to this app. The older My Agent was stopped and set aside.');
    return startNormalServices();
  }

  function api() {
    return access;
  }

  const access = {
    on(event, listener) {
      emitter.on(event, listener);
      return () => emitter.off(event, listener);
    },
    get config() {
      return { ...config, gatewayPort: config.gatewayPort, appsPort: config.appsPort };
    },
    publicHost() {
      return publicHostName;
    },
    snapshot,
    start,
    state,
    addPhone,
    cancelCode,
    codeWindowClosed,
    renamePhone,
    removePhone,
    setPhoneProfile,
    listPhones,
    myAppsTarget,
    checkAgain,
    retryPorts,
    installTailscale,
    signInTailscale,
    openCheckedLink,
    useThisApp,
    listMyApps,
    setHomeWifi,
    serviceCall: (method, apiPath, options) => serviceRequest(method, apiPath, options),
    fetchMyApp,
    pinMyApp,
    callMyAppBridge,
    stop,
  };

  function state() {
    if (stateRefresh) return stateRefresh;
    stateRefresh = (async () => {
      if (!olderSetup && !portProblem && !stopping && started) await refreshTailscaleAndClearOldShare();
      return snapshot();
    })().finally(() => {
      stateRefresh = null;
    });
    return stateRefresh;
  }

  function start() {
    if (startPromise) return startPromise;
    startPromise = (async () => {
      if (stopping || stopped) return snapshot();
      config = resolveTestProfileConfig({ testProfile, env });
      olderSetup = olderMyAgentPresent({ testProfile, env });
      appsPortInUse = config.appsPort;
      started = true;
      try {
        phones = createPhonesImpl({
          file: path.join(dataDir, 'phones.json'),
          log: safe,
          ...(protectFile ? { protectFile } : {}),
          ...phonesOptions,
        });
      } catch {
        phones = null;
        lastError = 'The phone list could not be opened.';
        safe(lastError);
      }
      attachPhoneEvents();

      if (olderSetup) {
        // Never listen on 4310 or 4320, never call Tailscale. My apps still
        // works in the window on the next free port.
        myAppsService = await startAppsBesideOlderSetup();
        tailscaleChecked = true;
        emitChanged();
        return snapshot();
      }
      return startNormalServices();
    })();
    return startPromise;
  }

  async function startNormalServices() {
    try {
      myAppsService = await startAppsService();
    } catch (error) {
      myAppsService = null;
      await handleAppsFailure(error);
    }

    if (!portProblem && shouldRunGateway()) {
      try {
        gateway = await startGatewayService();
      } catch (error) {
        gateway = null;
        await handleGatewayFailure(error);
      }
    }

    try {
      tailscale = createTailscaleImpl({
        command: config.tailscaleCommand,
        baseArgs: config.tailscaleBaseArgs,
        gatewayPort: config.gatewayPort,
        env,
        log: safe,
      });
    } catch {
      tailscale = null;
      lastError = lastError || 'Tailscale could not be set up.';
      safe(lastError);
    }

    if (enabled && tailscale && !portProblem) {
      void refreshTailscaleAndClearOldShare().catch(() => {});
    }
    emitChanged();
    return snapshot();
  }

  async function retryPorts() {
    if (stopping || stopped) return snapshot();
    if (olderSetup) {
      emitChanged();
      return snapshot();
    }
    if (!portProblem) {
      if (tailscale) await refreshTailscaleStatus();
      emitChanged();
      return snapshot();
    }
    const problem = portProblem;
    if (problem.service === 'apps') {
      if (await portListening(config.appsPort)) {
        const older = await identifyOlder(config.appsPort);
        portProblem = {
          service: 'apps',
          port: config.appsPort,
          older,
          message: portMessage('apps', config.appsPort, older),
        };
        emitChanged();
        return snapshot();
      }
      portProblem = null;
      lastError = null;
      try {
        myAppsService = await startAppsService();
      } catch (error) {
        myAppsService = null;
        await handleAppsFailure(error);
        emitChanged();
        return snapshot();
      }
    } else {
      if (await portListening(problem.port)) {
        const older = await identifyOlder(problem.port);
        portProblem = {
          service: 'gateway',
          port: problem.port,
          older,
          message: portMessage('gateway', problem.port, older),
        };
        emitChanged();
        return snapshot();
      }
      portProblem = null;
      lastError = null;
    }
    if (!gateway && phones && !portProblem && shouldRunGateway()) {
      try {
        gateway = await startGatewayService();
        lastError = null;
      } catch (error) {
        gateway = null;
        await handleGatewayFailure(error);
      }
    }
    if (enabled && tailscale && !portProblem) await refreshTailscaleStatus();
    emitChanged();
    return snapshot();
  }

  async function checkAgain() {
    if (olderSetup) {
      emitChanged();
      return snapshot();
    }
    if (portProblem) return retryPorts();
    if (!tailscale) {
      emitChanged();
      return snapshot();
    }
    let result;
    try {
      result = await tailscale.connect();
    } catch (error) {
      safe(`Tailscale check failed: ${error && error.code ? error.code : 'error'}`);
      result = { state: 'unknown', message: 'Tailscale did not answer. Try again.' };
    }
    applyTailscale(result);
    if (result.state === 'unknown' || result.state === 'signed_out' || result.state === 'missing') {
      lastError = null;
    }
    emitChanged();
    return snapshot();
  }

  async function installTailscale() {
    await openExternal(TAILSCALE_DOWNLOAD_URL);
    return snapshot();
  }

  async function signInTailscale() {
    await openExternal(TAILSCALE_SIGN_IN_URL);
    return snapshot();
  }

  async function openCheckedLink() {
    if (!storedCheckedLink || !isCheckedLoginLink(storedCheckedLink)) {
      return snapshot();
    }
    await openExternal(storedCheckedLink);
    return snapshot();
  }

  function cancelPendingInternal(closeWindow) {
    if (!pendingCode) return false;
    const id = pendingCode.id;
    pendingCode = null;
    if (closeWindow) {
      try { codeWindow?.close(); } catch { /* window already gone */ }
    }
    if (phones) {
      try {
        phones.cancelPending(id);
      } catch (error) {
        safe(error && error.message ? error.message : 'The connection code could not be cancelled.');
      }
    }
    return true;
  }

  async function addPhone(nameInput, options = {}) {
    if (stopping || stopped) throw new Error('My Agent is closing.');
    const name = normalizeName(nameInput);
    if (olderSetup) throw new Error(OLDER_SETUP_MESSAGE);
    if (!phones) throw new Error('The phone list is not ready. Try again.');
    if (portProblem) throw new Error(portProblem.message);
    const optionObject = options && typeof options === 'object' ? options : {};
    const requestedAudience = optionObject.audience;
    const requestedProfile = optionObject.profileId;
    const audience =
      requestedAudience === undefined || requestedAudience === null ? null : requestedAudience;
    if (audience !== null && audience !== 'owner' && audience !== 'member') {
      throw new Error('Choose a valid profile.');
    }
    let profileId;
    if (audience === 'member') {
      if (requestedProfile !== undefined && requestedProfile !== null) {
        throw new Error('Choose a valid profile.');
      }
      // The main process allocates an opaque, unique member profile id. It is
      // never derived from the display name.
      profileId = phones.allocateMemberProfileId();
      if (!isMemberProfileId(profileId)) throw new Error('Choose a valid profile.');
    } else if (audience === 'owner') {
      if (
        requestedProfile !== undefined &&
        requestedProfile !== null &&
        requestedProfile !== DEFAULT_PROFILE_ID
      ) {
        throw new Error('Choose a valid profile.');
      }
      profileId = DEFAULT_PROFILE_ID;
    } else if (requestedProfile !== undefined && requestedProfile !== null) {
      if (!isAllowedPhoneProfileId(requestedProfile)) {
        throw new Error('Choose a valid profile.');
      }
      if (requestedProfile !== DEFAULT_PROFILE_ID && phones.isProfileInUse(requestedProfile)) {
        throw new Error('This profile is already used by another phone.');
      }
      profileId = requestedProfile;
    } else {
      profileId = DEFAULT_PROFILE_ID;
    }
    const mode = options && options.mode === 'home-wifi' ? 'home-wifi' : 'tailscale';
    if (mode === 'home-wifi') {
      if (!homeWifiEnabled) throw new Error('Turn on Home Wi-Fi first.');
      if (!homeWifiAddress()) throw new Error('This PC is not on a home Wi-Fi network.');
    } else {
      if (!tailscale) throw new Error('Tailscale is not available.');
      if (
        !tailscaleInfo ||
        tailscaleInfo.state !== 'ready' ||
        !tailscaleInfo.rootShared ||
        tailscaleInfo.old_apps_share === true
      ) {
        let result;
        try {
          result = await tailscale.connect();
        } catch (error) {
          safe(`Tailscale connect failed: ${error && error.code ? error.code : 'error'}`);
          result = { state: 'unknown', message: 'Tailscale did not answer. Try again.' };
        }
        applyTailscale(result);
        if (tailscaleInfo.state !== 'ready' || !tailscaleInfo.rootShared) {
          emitChanged();
          return snapshot();
        }
      }
    }
    if (!enabled) {
      enabled = true;
      persistEnabled();
    }
    if (!gateway) {
      try {
        gateway = await startGatewayService();
        lastError = null;
      } catch (error) {
        gateway = null;
        await handleGatewayFailure(error);
        emitChanged();
        throw new Error(portProblem ? portProblem.message : lastError || 'The phone gateway did not start. Try again.');
      }
    }
    if (pendingCode) cancelPendingInternal(true);
    recentConnected = null;
    const added = phones.add(name, { profileId });
    let code;
    const codeAddress = mode === 'home-wifi' ? homeWifiAddress() : tailscaleInfo.address;
    try {
      code = makeConnectCodeImpl({
        address: codeAddress,
        token: added.token,
        title: mode === 'home-wifi' ? 'My Agent Home Wi-Fi connection code' : 'My Agent connection code',
        alt: `${mode === 'home-wifi' ? 'Home Wi-Fi connection code' : 'Connection code'} for ${added.name}`,
      });
    } catch {
      try { phones.cancelPending(added.id); } catch { /* ignored */ }
      throw new Error('The connection code could not be made. Try again.');
    }
    pendingCode = {
      id: added.id,
      name: added.name,
      expiresAt: added.expiresAt,
      token: added.token,
      mode,
      profileId: added.profileId ?? profileId,
    };
    try {
      codeWindow?.show({
        svg: code.svg,
        phoneName: added.name,
        expiresAt: added.expiresAt,
      });
    } catch {
      pendingCode = null;
      try { phones.cancelPending(added.id); } catch { /* ignored */ }
      throw new Error('The connection code window could not open.');
    }
    emitChanged();
    return snapshot();
  }

  function cancelCode() {
    if (cancelPendingInternal(true)) emitChanged();
    return snapshot();
  }

  /** Close and reopen the gateway on the new bind address. Tailscale Serve is not changed. */
  async function applyHomeWifi(next) {
    if (stopping || stopped) throw new Error('My Agent is closing.');
    if (olderSetup) throw new Error(OLDER_SETUP_MESSAGE);
    const changed = homeWifiEnabled !== next;
    homeWifiEnabled = next;
    if (next && !enabled) enabled = true;
    persistEnabled();
    if (changed) {
      if (gateway && phones && !portProblem) {
        const current = gateway;
        gateway = null;
        const closed = await raceTimeout(
          Promise.resolve().then(() => current.close()).catch(() => safe('The phone gateway did not close cleanly.')),
          gatewayCloseTimeoutMs,
        );
        if (!closed) safe('The phone gateway did not close in time.');
        if (!stopping && !stopped && phones && !portProblem) {
          try {
            gateway = await startGatewayService();
            lastError = null;
          } catch (error) {
            gateway = null;
            await handleGatewayFailure(error);
          }
        }
      } else if (next && !gateway && phones && !portProblem && shouldRunGateway()) {
        try {
          gateway = await startGatewayService();
          lastError = null;
        } catch (error) {
          gateway = null;
          await handleGatewayFailure(error);
        }
      }
    }
    emitChanged();
    return snapshot();
  }

  function setHomeWifi(enabledInput) {
    if (typeof enabledInput !== 'boolean') {
      return Promise.reject(new Error('Choose on or off.'));
    }
    const run = homeWifiQueue.then(() => applyHomeWifi(enabledInput));
    homeWifiQueue = run.catch(() => {});
    return run;
  }

  function codeWindowClosed() {
    if (cancelPendingInternal(false)) emitChanged();
  }

  function renamePhone(idInput, nameInput) {
    if (typeof idInput !== 'string' || !isUuid(idInput)) throw new Error('Phone not found.');
    const name = normalizeName(nameInput);
    if (!phones) throw new Error('The phone list is not ready.');
    const phone = phones.rename(idInput, name);
    if (recentConnected && recentConnected.id === phone.id) recentConnected = { id: phone.id, name: phone.name };
    emitChanged();
    return snapshot();
  }

  function removePhone(idInput) {
    if (typeof idInput !== 'string' || !isUuid(idInput)) throw new Error('Phone not found.');
    if (!phones) throw new Error('The phone list is not ready.');
    phones.remove(idInput);
    if (recentConnected && recentConnected.id === idInput) recentConnected = null;
    emitChanged();
    return snapshot();
  }

  function listPhones() {
    if (!phones) return [];
    try {
      return phones.list().map((phone) => ({
        id: phone.id,
        name: phone.name,
        profileId: isAllowedPhoneProfileId(phone.profileId) ? phone.profileId : '',
      }));
    } catch {
      return [];
    }
  }

  function myAppsTarget() {
    try {
      return myAppsService ? myAppsService.myApps() : null;
    } catch {
      return null;
    }
  }

  function setPhoneProfile(idInput, profileInput) {
    if (typeof idInput !== 'string' || !isUuid(idInput)) throw new Error('Phone not found.');
    if (!isAllowedPhoneProfileId(profileInput)) throw new Error('Choose a valid profile.');
    if (!phones) throw new Error('The phone list is not ready.');
    const phone = phones.setProfile(idInput, profileInput);
    emitChanged();
    return snapshot();
  }

  function stop() {
    if (stopPromise) return stopPromise;
    stopping = true;
    stopPromise = (async () => {
      cancelPendingInternal(true);
      if (gateway) {
        const current = gateway;
        gateway = null;
        const closed = await raceTimeout(
          Promise.resolve().then(() => current.close()).catch(() => safe('The phone gateway did not close cleanly.')),
          gatewayCloseTimeoutMs,
        );
        if (!closed) safe('The phone gateway did not close in time.');
      }
      if (appsEnvSync) {
        const synced = await raceTimeout(appsEnvSync.catch(() => {}), appsStopTimeoutMs);
        if (!synced) safe('My apps did not stop in time.');
      }
      if (myAppsService) {
        const current = myAppsService;
        myAppsService = null;
        const stoppedApps = await raceTimeout(
          Promise.resolve().then(() => current.stop()).catch(() => safe('My apps did not stop cleanly.')),
          appsStopTimeoutMs,
        );
        if (!stoppedApps) safe('My apps did not stop in time.');
      }
      if (phones) {
        try { phones.close(); } catch { /* ignored */ }
      }
      stopped = true;
      emitChanged();
      return snapshot();
    })();
    return stopPromise;
  }

  async function serviceRequest(method, apiPath, { body, rawBody, contentType, timeoutMs } = {}) {
    if (!myAppsService && appsEnvSync) {
      await raceTimeout(appsEnvSync.catch(() => {}), 5000);
    }
    if (!myAppsService) {
      throw new Error(portProblem?.service === 'apps' ? portProblem.message : 'My apps is starting. Try again in a moment.');
    }
    const target = myAppsService.myApps();
    if (!target || typeof target.key !== 'string' || !target.key) {
      throw new Error('My apps is starting. Try again in a moment.');
    }
    if (typeof apiPath !== 'string' || !apiPath.startsWith('/')) throw new Error('The My apps path is not valid.');
    const port = myAppsService.port || appsPortInUse;
    const authHeader =
      typeof target.authHeader === 'string' && /^[a-z0-9-]{1,64}$/i.test(target.authHeader)
        ? target.authHeader.toLowerCase()
        : 'authorization';
    const authPrefix = typeof target.authPrefix === 'string' ? target.authPrefix : 'Bearer ';
    return new Promise((resolve, reject) => {
      const headers = {
        host: `127.0.0.1:${port}`,
        accept: 'application/json',
      };
      headers[authHeader] = `${authPrefix}${target.key}`;
      let payload = null;
      if (rawBody !== undefined) {
        payload = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody);
        headers['content-type'] = contentType || 'application/octet-stream';
        headers['content-length'] = payload.length;
      } else if (body !== undefined) {
        payload = Buffer.from(JSON.stringify(body), 'utf8');
        headers['content-type'] = 'application/json';
        headers['content-length'] = payload.length;
      }
      const req = http.request(
        {
          host: '127.0.0.1',
          port,
          path: apiPath,
          method,
          headers,
          agent: false,
        },
        (res) => {
          const chunks = [];
          let size = 0;
          res.on('data', (chunk) => {
            size += chunk.length;
            if (size > 3 * 1024 * 1024) {
              req.destroy(new Error('The My apps answer is too large.'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => {
            const buffer = Buffer.concat(chunks);
            const status = res.statusCode ?? 0;
            const responseType = typeof res.headers['content-type'] === 'string' ? res.headers['content-type'] : '';
            let json = null;
            if (!responseType.startsWith('image/') && buffer.length > 0) {
              try { json = JSON.parse(buffer.toString('utf8')); } catch { json = null; }
            }
            if (status >= 400) {
              const message =
                json && typeof json.error === 'string' && json.error.trim()
                  ? json.error
                  : `My apps did not answer (HTTP ${status}).`;
              reject(new Error(message));
              return;
            }
            resolve({ status, headers: res.headers, buffer, json, contentType: responseType });
          });
          res.on('error', () => reject(new Error('The My apps answer could not be read.')));
        },
      );
      const waitLimit = Number.isInteger(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 60000 ? timeoutMs : 15000;
      req.setTimeout(waitLimit, () => req.destroy(new Error('My apps did not answer in time.')));
      req.on('error', (error) => {
        const message = error && error.message && !/ECONNREFUSED/.test(error.message)
          ? error.message
          : 'My apps is not reachable.';
        reject(new Error(message));
      });
      if (payload !== null) req.end(payload);
      else req.end();
    });
  }

  async function listMyApps() {
    try {
      const [list, layout] = await Promise.all([
        serviceRequest('GET', '/api/apps'),
        serviceRequest('GET', '/api/layout'),
      ]);
      const apps = [];
      if (list.json && Array.isArray(list.json.apps)) {
        for (const entry of list.json.apps) {
          const app = summarizeApp(entry);
          if (app) apps.push(app);
        }
      }
      const tabs = layout.json?.layout && Array.isArray(layout.json.layout.tabs) ? layout.json.layout.tabs : [];
      const hidden = layout.json?.layout && Array.isArray(layout.json.layout.hidden) ? layout.json.layout.hidden : [];
      const pinned = apps.filter((app) => tabs.includes(`app:${app.id}`)).map((app) => app.id);
      return { ok: true, apps, pinned, hidden, revision: Number.isFinite(layout.json?.revision) ? layout.json.revision : 0 };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'My apps is not available.' };
    }
  }

  async function fetchMyApp(id) {
    if (!isUuid(id)) throw new Error('App not found.');
    const response = await serviceRequest('GET', `/api/apps/${encodeURIComponent(id)}`);
    const raw = response.json && response.json.app && typeof response.json.app === 'object' ? response.json.app : response.json;
    const summary = summarizeApp(raw);
    if (!summary || typeof raw.html !== 'string' || raw.html.length === 0) throw new Error('App not found.');
    const detail = {
      ...summary,
      html: raw.html,
      actions: summarizeActions(raw.actions),
    };
    detailCache.set(id, detail);
    return { app: detail, revision: Number.isFinite(response.json?.revision) ? response.json.revision : 0 };
  }

  async function pinMyApp(id, pinned) {
    if (!isUuid(id)) throw new Error('App not found.');
    if (typeof pinned !== 'boolean') throw new Error('Choose pin or unpin.');
    const response = await serviceRequest('GET', '/api/layout');
    const layout = response.json?.layout && typeof response.json.layout === 'object' ? response.json.layout : { tabs: [], hidden: [] };
    const tabs = Array.isArray(layout.tabs) ? [...layout.tabs] : [];
    const hidden = Array.isArray(layout.hidden) ? layout.hidden.filter((entry) => entry !== id) : [];
    const entry = `app:${id}`;
    let nextTabs;
    if (pinned) {
      nextTabs = tabs.includes(entry) ? tabs : [...tabs, entry];
    } else {
      nextTabs = tabs.filter((item) => item !== entry);
    }
    await serviceRequest('PUT', '/api/layout', {
      body: { layout: { tabs: nextTabs, hidden }, revision: response.json?.revision },
    });
    return listMyApps();
  }

  function bridgeHandlers(appId, options = {}) {
    const detailFor = async () => {
      const cached = detailCache.get(appId);
      if (cached) return cached;
      const loaded = await fetchMyApp(appId);
      return loaded.app;
    };
    return {
      items: async (collection) => {
        const response = await serviceRequest('GET', `/api/apps/${encodeURIComponent(appId)}/items`);
        const items = Array.isArray(response.json?.items) ? response.json.items : [];
        return items.filter((item) => item && item.collection === collection);
      },
      add: async (collection, fields) => {
        const response = await serviceRequest('POST', `/api/apps/${encodeURIComponent(appId)}/items`, {
          body: { collection, fields },
        });
        return response.json?.item ?? null;
      },
      update: async (itemId, fields) => {
        const response = await serviceRequest('PATCH', `/api/apps/${encodeURIComponent(appId)}/items/${encodeURIComponent(itemId)}`, {
          body: { fields },
        });
        return response.json?.item ?? null;
      },
      remove: async (itemId) => {
        await serviceRequest('DELETE', `/api/apps/${encodeURIComponent(appId)}/items/${encodeURIComponent(itemId)}`);
        return null;
      },
      info: async () => {
        const detail = await detailFor();
        return {
          name: detail.name,
          refreshedAt: detail.refreshedAt ?? null,
          theme: options.theme === 'dark' || getTheme() === 'dark' ? 'dark' : 'light',
        };
      },
      run: async (actionId, note) => {
        const detail = await detailFor();
        const action = detail.actions.find((entry) => entry.id === actionId);
        if (!action) throw new Error('This button is no longer in the app.');
        const allowed = await confirmRun({ appId, appName: detail.name, action: { ...action }, note });
        if (!allowed) return { sent: false };
        const text = `[${detail.name}] ${action.prompt}${note ? `\nNote from the app: ${note}` : ''}`;
        await sendMessage(text);
        return { sent: true };
      },
      picture: async (reference) => {
        const pictureId = pictureIdFromReference(reference);
        if (!pictureId) throw new Error('The picture is not available.');
        const response = await serviceRequest(
          'GET',
          `/api/apps/${encodeURIComponent(appId)}/pictures/${encodeURIComponent(pictureId)}`,
        );
        const type = response.contentType.startsWith('image/') ? response.contentType : 'image/jpeg';
        return { base64: response.buffer.toString('base64'), type };
      },
      addPicture: async () => {
        const picked = await pickPicture();
        if (!picked || !picked.bytes) return null;
        const bytes = Buffer.isBuffer(picked.bytes) ? picked.bytes : Buffer.from(picked.bytes);
        if (bytes.length === 0 || bytes.length > 1.5 * 1024 * 1024) {
          throw new Error('The picture must be at most 1.5 MB.');
        }
        const type = typeof picked.type === 'string' && picked.type ? picked.type : 'image/jpeg';
        const response = await serviceRequest('POST', `/api/apps/${encodeURIComponent(appId)}/pictures`, {
          rawBody: bytes,
          contentType: type,
        });
        if (typeof response.json?.reference === 'string') return response.json.reference;
        const pictureId = response.json?.picture && typeof response.json.picture.id === 'string' ? response.json.picture.id : '';
        if (!pictureId) throw new Error('The picture could not be saved.');
        return `picture:${pictureId}`;
      },
      open: async (url) => {
        const allowed = await confirmOpen(url);
        if (!allowed) return false;
        await openExternal(url);
        return true;
      },
    };
  }

  async function callMyAppBridge(appId, raw, options = {}) {
    if (!isUuid(appId)) return null;
    const parsed = parseBridgeMessage(raw);
    if (!parsed.ok) {
      if (parsed.drop || parsed.id === null) return null;
      return refusalReply(parsed.id, parsed.error);
    }
    const count = activeCalls.get(appId) ?? 0;
    if (count >= 20) return refusalReply(parsed.call.id, 'The app made too many calls at once. Try again.');
    activeCalls.set(appId, count + 1);
    const waitsForOwner = ['run', 'open', 'addPicture'].includes(parsed.call.method);
    try {
      const reply = await withTimeout(
        answerBridgeCall(parsed.call, bridgeHandlers(appId, options)),
        waitsForOwner ? 10 * 60 * 1000 : BRIDGE_CALL_TIMEOUT_MS,
        'The app took too long to answer. Try again.',
      );
      return reply;
    } catch (error) {
      return refusalReply(parsed.call.id, error instanceof Error ? error.message : 'The app took too long to answer. Try again.');
    } finally {
      const current = (activeCalls.get(appId) ?? 1) - 1;
      if (current <= 0) activeCalls.delete(appId);
      else activeCalls.set(appId, current);
    }
  }

  return api();
}

export default createPhoneAccess;
