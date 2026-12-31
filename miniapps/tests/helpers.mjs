// Helpers for tests: start the real server on a free port with a temporary database.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const PHONE_KEY = 'phone-key-for-tests-0123456789';
export const MCP_KEY = 'mcp-key-for-tests-0123456789-abcdef';
export const PHONE_KEY_SHA256 = createHash('sha256').update(PHONE_KEY, 'utf8').digest('hex');
export const X_MCP_KEY = 'another-mcp-key-for-tests-0123456789';

export const VALID_HTML = '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">'
  + '<style>body{background:var(--bg);color:var(--ink);font-family:var(--font)}</style></head><body>'
  + '<button id="b" type="button">Add</button>'
  + '<script>window.myApp.items("items").then(function(){});</script></body></html>';

/**
 * @returns {Promise<number>}
 */
export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * @param {Record<string, string | undefined>} overrides
 */
export function baseEnv(overrides = {}) {
  const env = { ...process.env };
  for (const name of [
    'PHONE_KEY_SHA256', 'MCP_KEY', 'PORT', 'HOST', 'DATA_FILE', 'CHANGES_WAIT_MS',
    'OPENROUTER_ORIGIN', 'TZ', 'MEDIA_POLL_MS', 'MEDIA_POLL_MAX_MS', 'MEDIA_DOWNLOAD_RETRY_MS', 'MEDIA_PICTURE_MAX_BYTES',
    'MEDIA_VIDEO_MAX_BYTES', 'MEDIA_TOTAL_MAX_BYTES', 'MEDIA_UPLOAD_MAX_BYTES', 'MEDIA_LIST_TTL_MS',
    'PUBLIC_URL', 'MEDIA_CONNECT_TTL_MS', 'MEDIA_CONNECT_TIMEOUT_MS',
  ]) delete env[name];
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
  return env;
}

/**
 * @param {{ env?: Record<string, string | undefined>, port?: number, dir?: string, host?: string }} [options]
 */
export async function startServer({ env: envOverrides = {}, port, dir, host = '127.0.0.1' } = {}) {
  const usePort = port ?? await freePort();
  const dataDir = dir ?? mkdtempSync(path.join(os.tmpdir(), 'my-apps-test-'));
  const dataFile = path.join(dataDir, 'my-apps.db');
  const env = baseEnv({
    PORT: String(usePort),
    DATA_FILE: dataFile,
    PHONE_KEY_SHA256,
    MCP_KEY,
    CHANGES_WAIT_MS: '400',
    ...envOverrides,
  });
  const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk.toString(); });
  child.stderr.on('data', (chunk) => { output += chunk.toString(); });
  const exited = new Promise((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  const base = `http://${host}:${usePort}`;
  const startedAt = Date.now();
  let up = false;
  while (Date.now() - startedAt < 10000) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`${base}/health`);
      if (res.status === 200) {
        up = true;
        break;
      }
    } catch {
      // The server is not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  if (!up) {
    child.kill();
    throw new Error(`The server did not start. Output: ${output}`);
  }

  let rpcId = 0;

  /**
   * @param {string} urlPath
   * @param {{ method?: string, key?: string | null, body?: unknown, raw?: string, headers?: Record<string, string> }} [options]
   */
  async function request(urlPath, { method = 'GET', key = PHONE_KEY, body, raw, headers = {} } = {}) {
    const finalHeaders = { ...headers };
    if (key !== null && key !== undefined) finalHeaders.authorization = `Bearer ${key}`;
    let payload;
    if (raw !== undefined) payload = raw;
    else if (body !== undefined) {
      payload = JSON.stringify(body);
      if (!finalHeaders['content-type']) finalHeaders['content-type'] = 'application/json';
    }
    const res = await fetch(base + urlPath, { method, headers: finalHeaders, body: payload });
    const text = await res.text();
    let json = null;
    if (text !== '') {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { status: res.status, headers: res.headers, text, body: json };
  }

  /**
   * @param {unknown} message
   * @param {{ key?: string | null }} [options]
   */
  async function mcp(message, { key = MCP_KEY } = {}) {
    return request('/mcp', { method: 'POST', key, body: message });
  }

  /**
   * @param {string} name
   * @param {Record<string, unknown>} args
   * @param {{ key?: string | null }} [options]
   */
  async function tool(name, args, options = {}) {
    const res = await mcp({
      jsonrpc: '2.0',
      id: ++rpcId,
      method: 'tools/call',
      params: { name, arguments: args },
    }, options);
    const result = res.body && res.body.result;
    const text = result && result.content && result.content[0] ? result.content[0].text : '';
    let data = null;
    if (result && !result.isError && typeof text === 'string' && text !== '') {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return {
      status: res.status,
      isError: Boolean(result && result.isError),
      text: typeof text === 'string' ? text : '',
      data,
      body: res.body,
    };
  }

  async function stop() {
    if (child.exitCode !== null) return { code: child.exitCode, signal: null };
    if (child.connected) {
      try {
        child.send('stop');
      } catch {
        child.kill('SIGTERM');
      }
    } else {
      child.kill('SIGTERM');
    }
    const result = await Promise.race([
      exited,
      new Promise((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);
    if (result === null) {
      child.kill('SIGKILL');
      await exited;
      return { code: null, signal: 'SIGKILL' };
    }
    return result;
  }

  async function cleanup() {
    await stop();
    if (!dir) rmSync(dataDir, { recursive: true, force: true });
  }

  return {
    base,
    port: usePort,
    dir: dataDir,
    dataFile,
    request,
    mcp,
    tool,
    stop,
    cleanup,
    output: () => output,
  };
}
