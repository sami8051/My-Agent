// Tailscale: only the documented command line, arguments as a list, never a shell.
// Never reset, never another share, never funnel. Our own one root path only.
import { spawn, execFileSync } from 'node:child_process';

const LOGIN_PREFIX = 'https://login.tailscale.com/';
const OLD_APPS_TARGET = 'http://127.0.0.1:4320';

export class TailscaleError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'TailscaleError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeProxy(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\/+$/, '');
  return text === '' ? null : text.toLowerCase();
}

/**
 * Extract only a link that starts with https://login.tailscale.com/ from text.
 * @param {string} text
 * @returns {string | null}
 */
export function extractLoginLink(text) {
  if (typeof text !== 'string' || text.length === 0) return null;
  const matches = text.match(/(?<![A-Za-z0-9._/:-])https:\/\/login\.tailscale\.com\/[^\s<>"']*/g) ?? [];
  for (let raw of matches) {
    raw = raw.replace(/[.,;)\]}>]+$/, '');
    try {
      const url = new URL(raw);
      if (url.protocol !== 'https:' || url.hostname !== 'login.tailscale.com') continue;
      if (!raw.startsWith(LOGIN_PREFIX)) continue;
      return raw;
    } catch {
      // Not a usable link.
    }
  }
  return null;
}

/** @param {string} text */
function parseJson(text) {
  if (typeof text !== 'string' || text.trim() === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new TailscaleError('BAD_OUTPUT', 'Tailscale sent an answer that could not be read.');
  }
}

/** @param {any} status */
function hostNameOf(status) {
  const raw = status && status.Self && typeof status.Self.DNSName === 'string' ? status.Self.DNSName : '';
  const name = raw.replace(/\.$/, '').toLowerCase();
  if (!name) return null;
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net$/.test(name)) return null;
  return name;
}

/** @param {any} status @param {string} name */
function httpsAllowedByStatus(status, name) {
  const certDomains = status && status.CertDomains;
  if (!Array.isArray(certDomains)) return false;
  return certDomains.some((item) => typeof item === 'string' && item.replace(/\.$/, '').toLowerCase() === name);
}

/** @param {any} serve @param {string} name */
function inspectServe(serve, name) {
  const web = serve && typeof serve === 'object' && serve.Web && typeof serve.Web === 'object' ? serve.Web : {};
  const wanted = `${name}:443`;
  let webKey = null;
  for (const key of Object.keys(web)) {
    if (key.toLowerCase() === wanted) webKey = key;
  }
  const entry = webKey ? web[webKey] : null;
  const handlers = entry && typeof entry === 'object' && entry.Handlers && typeof entry.Handlers === 'object' ? entry.Handlers : {};
  let funnel = false;
  const allow = serve && typeof serve === 'object' && serve.AllowFunnel && typeof serve.AllowFunnel === 'object' ? serve.AllowFunnel : {};
  for (const [key, value] of Object.entries(allow)) {
    if (key.toLowerCase() === wanted && (value === true || value === 'true')) funnel = true;
  }
  return { webKey, handlers, funnel };
}

/**
 * Read the handlers that matter and say whether they are ours or somebody else's.
 * A /my-apps share that points at port 4320 is the old Docker leftover: it is
 * reported as old_apps_share so connect() can remove exactly that one.
 * @param {any} serve
 * @param {string} name
 * @param {string} rootTarget
 */
function analyzeServe(serve, name, rootTarget) {
  const info = inspectServe(serve, name);
  const rootProxy = info.handlers['/'] && info.handlers['/'].Proxy;
  const appsProxy = info.handlers['/my-apps'] && info.handlers['/my-apps'].Proxy;
  const rootMatches = normalizeProxy(rootProxy) === normalizeProxy(rootTarget);
  const oldAppsShare = normalizeProxy(appsProxy) === normalizeProxy(OLD_APPS_TARGET);
  const rootElsewhere = rootProxy !== undefined && !rootMatches;
  const appsElsewhere = appsProxy !== undefined && !oldAppsShare;
  const extraHandler = Object.keys(info.handlers).some((p) => p !== '/' && p !== '/my-apps');
  return {
    info,
    rootProxy,
    appsProxy,
    rootMatches,
    oldAppsShare,
    inUse: rootElsewhere || appsElsewhere || extraHandler,
    funnel: info.funnel,
  };
}

/** @param {{ code?: string } | null | undefined} err */
function isUnknownServeError(err) {
  return Boolean(err && err.code === 'SERVE_UNKNOWN');
}

/**
 * @param {{ child: import('node:child_process').ChildProcess }} input
 */
function killChildTree(child) {
  if (!child || typeof child.pid !== 'number') return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 5000,
      });
    } catch {
      // The taskkill command may fail if the process is already gone.
    }
  }
  try { child.kill('SIGKILL'); } catch { /* already gone */ }
}

/**
 * @param {import('node:child_process').ChildProcess} child
 */
function destroyStreams(child) {
  try { if (child.stdout) child.stdout.destroy(); } catch { /* already gone */ }
  try { if (child.stderr) child.stderr.destroy(); } catch { /* already gone */ }
}

/**
 * @param {{
 *   command?: string,
 *   baseArgs?: string[],
 *   gatewayPort?: number,
 *   timeLimitMs?: number,
 *   maxOutputBytes?: number,
 *   spawnImpl?: typeof spawn,
 *   env?: NodeJS.ProcessEnv,
 *   log?: (line: string) => void,
 * }} [options]
 */
export function createTailscale({
  command = 'tailscale',
  baseArgs = [],
  gatewayPort = 4310,
  timeLimitMs = 15_000,
  maxOutputBytes = 512 * 1024,
  spawnImpl = spawn,
  env = process.env,
  log = () => {},
} = {}) {
  const rootTarget = `http://127.0.0.1:${gatewayPort}`;
  const funnelDanger = {
    code: 'funnel',
    message: 'Tailscale Funnel is on for this address. Anyone on the internet can reach it. Turn it off in Tailscale.',
  };

  /**
   * Run one command with a time limit. Arguments are always a list, no shell.
   * On a time limit or too much output, reject at once and kill the process tree.
   * @param {string[]} args
   */
  function run(args) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawnImpl(command, [...baseArgs, ...args], {
          shell: false,
          windowsHide: true,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          reject(new TailscaleError('MISSING', 'Tailscale is not installed.'));
        } else {
          reject(new TailscaleError('SPAWN_FAILED', 'Tailscale could not be started.'));
        }
        return;
      }
      let stdout = '';
      let stderr = '';
      let bytes = 0;
      let settled = false;
      let timer = null;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        fn(value);
      };
      timer = setTimeout(() => {
        if (settled) return;
        killChildTree(child);
        destroyStreams(child);
        finish(reject, new TailscaleError('TIMEOUT', 'Tailscale did not answer in time.'));
      }, timeLimitMs);
      if (typeof timer.unref === 'function') timer.unref();
      const collect = (chunk, toError) => {
        if (settled) return;
        bytes += chunk.length;
        if (bytes > maxOutputBytes) {
          killChildTree(child);
          destroyStreams(child);
          finish(reject, new TailscaleError('OUTPUT_TOO_LARGE', 'Tailscale sent too much text.'));
          return;
        }
        if (toError) stderr += chunk.toString('utf8');
        else stdout += chunk.toString('utf8');
      };
      if (child.stdout) child.stdout.on('data', (chunk) => collect(chunk, false));
      if (child.stderr) child.stderr.on('data', (chunk) => collect(chunk, true));
      child.on('error', (err) => {
        if (err && err.code === 'ENOENT') {
          finish(reject, new TailscaleError('MISSING', 'Tailscale is not installed.'));
        } else {
          finish(reject, new TailscaleError('SPAWN_FAILED', 'Tailscale could not be started.'));
        }
      });
      child.on('close', (code, signal) => {
        finish(resolve, { code, signal, stdout, stderr });
      });
    });
  }

  async function readStatusJson() {
    const result = await run(['status', '--json']);
    if (result.code !== 0) {
      throw new TailscaleError('BAD_OUTPUT', 'Tailscale did not answer with its status.');
    }
    const parsed = parseJson(result.stdout);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new TailscaleError('BAD_OUTPUT', 'Tailscale sent an answer that could not be read.');
    }
    return parsed;
  }

  async function readServeJson() {
    const result = await run(['serve', 'status', '--json']);
    if (result.code !== 0) {
      throw new TailscaleError('SERVE_UNKNOWN', 'Tailscale did not say which address shares are on.');
    }
    const text = typeof result.stdout === 'string' ? result.stdout.trim() : '';
    if (text === '') return {};
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new TailscaleError('SERVE_UNKNOWN', 'Tailscale sent an answer that could not be read.');
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new TailscaleError('SERVE_UNKNOWN', 'Tailscale sent an answer that could not be read.');
    }
    return parsed;
  }

  async function baseState() {
    let status;
    try {
      status = await readStatusJson();
    } catch (err) {
      if (err instanceof TailscaleError && err.code === 'MISSING') {
        return { state: 'missing', message: 'Tailscale is not installed on this PC.' };
      }
      throw err;
    }
    if (status.BackendState !== 'Running') {
      return { state: 'signed_out', backendState: typeof status.BackendState === 'string' ? status.BackendState : null, message: 'Sign in to Tailscale on this PC.' };
    }
    const name = hostNameOf(status);
    if (!name) {
      return { state: 'no_name', message: 'Turn on MagicDNS in the Tailscale settings so this PC has a name.' };
    }
    return { status, name, address: `https://${name}` };
  }

  function blockedFunnelResult(name, address, info, changed) {
    return {
      state: 'blocked_funnel',
      name,
      address,
      rootShared: info.rootMatches,
      old_apps_share: info.oldAppsShare,
      danger: { ...funnelDanger },
      changed,
      message: 'Tailscale Funnel is on for this address. Nothing was changed.',
    };
  }

  function inUseResult(name, address, info, changed) {
    return {
      state: 'address_in_use',
      name,
      address,
      rootShared: info.rootMatches,
      old_apps_share: info.oldAppsShare,
      ...(info.funnel ? { danger: { ...funnelDanger } } : {}),
      changed,
      message: 'Something else already uses this Tailscale address. Nothing was changed.',
    };
  }

  function unknownResult(name, address) {
    return {
      state: 'unknown',
      name,
      address,
      message: 'Tailscale did not say which address shares are on. Nothing was changed.',
    };
  }

  /**
   * Read the present state without changing anything.
   */
  async function status() {
    const base = await baseState();
    if (base.state) return base;
    const { status: rawStatus, name, address } = base;
    if (!httpsAllowedByStatus(rawStatus, name)) {
      return { state: 'https_not_allowed', name, address, link: null, message: 'Allow HTTPS for this tailnet in Tailscale, then try again.' };
    }
    let serve;
    try {
      serve = await readServeJson();
    } catch (err) {
      if (isUnknownServeError(err)) return unknownResult(name, address);
      throw err;
    }
    const info = analyzeServe(serve, name, rootTarget);
    if (info.funnel) return blockedFunnelResult(name, address, info, false);
    if (info.inUse) return inUseResult(name, address, info, false);
    return {
      state: 'ready',
      name,
      address,
      rootShared: info.rootMatches,
      old_apps_share: info.oldAppsShare,
      ...(info.funnel ? { danger: { ...funnelDanger } } : {}),
    };
  }

  /**
   * Open only the root path to the gateway when the address is free. Remove the
   * old Docker /my-apps share to port 4320 if it is there. Change nothing when
   * the address is used by something else, when Funnel is on, or when serve
   * status is unknown.
   */
  async function connect() {
    const base = await baseState();
    if (base.state) return base;
    const { status: rawStatus, name, address } = base;
    const httpsAllowed = httpsAllowedByStatus(rawStatus, name);

    let serve;
    try {
      serve = await readServeJson();
    } catch (err) {
      if (isUnknownServeError(err)) return { ...unknownResult(name, address), changed: false };
      throw err;
    }
    let info = analyzeServe(serve, name, rootTarget);
    if (info.funnel) return blockedFunnelResult(name, address, info, false);
    if (info.inUse) return inUseResult(name, address, info, false);

    let changed = false;
    if (!httpsAllowed) {
      const result = await run(['serve', '--bg', String(gatewayPort)]);
      const link = extractLoginLink(`${result.stdout}\n${result.stderr}`);
      if (link) {
        return { state: 'https_not_allowed', name, address, link, message: 'Open the link from Tailscale and allow HTTPS, then try again.' };
      }
      if (result.code !== 0) {
        throw new TailscaleError('SERVE_FAILED', 'Tailscale could not open the private address.');
      }
      changed = true;
      serve = await readServeJson();
      info = analyzeServe(serve, name, rootTarget);
      if (info.funnel) return blockedFunnelResult(name, address, info, changed);
      if (info.inUse) return inUseResult(name, address, info, changed);
    } else if (!info.rootMatches) {
      const result = await run(['serve', '--bg', String(gatewayPort)]);
      const link = extractLoginLink(`${result.stdout}\n${result.stderr}`);
      if (link) {
        return { state: 'https_not_allowed', name, address, link, message: 'Open the link from Tailscale and allow HTTPS, then try again.' };
      }
      if (result.code !== 0) {
        throw new TailscaleError('SERVE_FAILED', 'Tailscale could not open the private address.');
      }
      changed = true;
      serve = await readServeJson();
      info = analyzeServe(serve, name, rootTarget);
      if (info.funnel) return blockedFunnelResult(name, address, info, changed);
      if (info.inUse) return inUseResult(name, address, info, changed);
    }

    if (info.oldAppsShare) {
      const result = await run(['serve', '--set-path', '/my-apps', 'off']);
      if (result.code !== 0) {
        throw new TailscaleError('SERVE_FAILED', 'Tailscale could not remove the old My apps share.');
      }
      changed = true;
      serve = await readServeJson();
      info = analyzeServe(serve, name, rootTarget);
    }

    if (info.funnel) return blockedFunnelResult(name, address, info, changed);
    if (info.inUse) return inUseResult(name, address, info, changed);
    return {
      state: 'ready',
      name,
      address,
      rootShared: info.rootMatches,
      old_apps_share: info.oldAppsShare,
      changed,
      ...(info.funnel ? { danger: { ...funnelDanger } } : {}),
    };
  }

  /**
   * Remove only our own root path, and the old /my-apps share when it points to
   * the old port 4320. Other handlers are never changed.
   */
  async function turnOff() {
    const base = await baseState();
    if (base.state) return { state: base.state, removed: [], ...(base.message ? { message: base.message } : {}) };
    const { name, address } = base;
    let serve;
    try {
      serve = await readServeJson();
    } catch (err) {
      if (isUnknownServeError(err)) {
        return { state: 'unknown', name, address, removed: [], message: 'Tailscale did not say which address shares are on. Nothing was changed.' };
      }
      throw err;
    }
    const info = analyzeServe(serve, name, rootTarget);
    const removed = [];
    if (info.rootMatches) {
      const result = await run(['serve', '--set-path', '/', 'off']);
      if (result.code !== 0) throw new TailscaleError('SERVE_FAILED', 'Tailscale could not turn off the private address.');
      removed.push('/');
    }
    if (info.oldAppsShare) {
      const result = await run(['serve', '--set-path', '/my-apps', 'off']);
      if (result.code !== 0) throw new TailscaleError('SERVE_FAILED', 'Tailscale could not turn off the old My apps share.');
      removed.push('/my-apps');
    }
    return {
      state: 'ready',
      name,
      address,
      removed,
      ...(info.funnel ? { danger: { ...funnelDanger } } : {}),
    };
  }

  const safeLog = (line) => {
    try { log(line); } catch { /* logging must not stop Tailscale work. */ }
  };

  return { status, connect, turnOff, run, rootTarget, log: safeLog };
}

export default createTailscale;
