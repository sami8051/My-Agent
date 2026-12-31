#!/usr/bin/env node
// My apps service: start, settings and clean shutdown.

import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { Store } from './src/store.mjs';
import { createRoutes } from './src/routes.mjs';
import { MediaService } from './src/media.mjs';
import { validateOrigin } from './src/openrouter.mjs';
import { MAX_PICTURE_BYTES, MAX_VIDEO_BYTES, MAX_TOTAL_BYTES, MAX_UPLOAD_BYTES } from './src/media-files.mjs';

/**
 * Read settings from the environment. Missing or malformed values stop the start.
 * @param {NodeJS.ProcessEnv} env
 */
export function readSettings(env) {
  const phone = env.PHONE_KEY_SHA256;
  if (phone === undefined || phone === '') throw new Error('PHONE_KEY_SHA256 is missing.');
  if (!/^[0-9a-fA-F]{64}$/.test(phone)) throw new Error('PHONE_KEY_SHA256 must be 64 hex characters.');
  const mcpKey = env.MCP_KEY;
  if (mcpKey === undefined || mcpKey === '') throw new Error('MCP_KEY is missing.');
  if (mcpKey.length < 32) throw new Error('MCP_KEY must have at least 32 characters.');
  const port = intSetting(env, 'PORT', 4320, 1, 65535);
  const changesWaitMs = intSetting(env, 'CHANGES_WAIT_MS', 25000, 1, 600000);
  const dataFile = env.DATA_FILE === undefined || env.DATA_FILE === '' ? '/data/my-apps.db' : env.DATA_FILE;
  const host = hostSetting(env);
  const openrouterOrigin = validateOrigin(env.OPENROUTER_ORIGIN);
  const tz = timeZoneSetting(env);
  const mediaPollMs = intSetting(env, 'MEDIA_POLL_MS', 15000, 5, 600000);
  const mediaPollMaxMs = intSetting(env, 'MEDIA_POLL_MAX_MS', 30 * 60 * 1000, 100, 24 * 60 * 60 * 1000);
  const mediaDownloadRetryMs = intSetting(env, 'MEDIA_DOWNLOAD_RETRY_MS', 24 * 60 * 60 * 1000, 1, 7 * 24 * 60 * 60 * 1000);
  const mediaPictureMaxBytes = intSetting(env, 'MEDIA_PICTURE_MAX_BYTES', MAX_PICTURE_BYTES, 1, 1024 * 1024 * 1024);
  const mediaVideoMaxBytes = intSetting(env, 'MEDIA_VIDEO_MAX_BYTES', MAX_VIDEO_BYTES, 1, 4 * 1024 * 1024 * 1024);
  const mediaTotalMaxBytes = intSetting(env, 'MEDIA_TOTAL_MAX_BYTES', MAX_TOTAL_BYTES, 1, 50 * 1024 * 1024 * 1024);
  const mediaUploadMaxBytes = intSetting(env, 'MEDIA_UPLOAD_MAX_BYTES', MAX_UPLOAD_BYTES, 1, 1024 * 1024 * 1024);
  const mediaListTtlMs = intSetting(env, 'MEDIA_LIST_TTL_MS', 6 * 60 * 60 * 1000, 1, 7 * 24 * 60 * 60 * 1000);
  const publicUrl = publicUrlSetting(env);
  const mediaConnectTtlMs = intSetting(env, 'MEDIA_CONNECT_TTL_MS', 10 * 60 * 1000, 1, 24 * 60 * 60 * 1000);
  const mediaConnectTimeoutMs = intSetting(env, 'MEDIA_CONNECT_TIMEOUT_MS', 20000, 1, 120000);
  return {
    phoneKeySha256: phone.toLowerCase(), mcpKey, port, dataFile, changesWaitMs, host,
    openrouterOrigin, tz, mediaPollMs, mediaPollMaxMs, mediaDownloadRetryMs, mediaPictureMaxBytes, mediaVideoMaxBytes,
    mediaTotalMaxBytes, mediaUploadMaxBytes, mediaListTtlMs, publicUrl, mediaConnectTtlMs, mediaConnectTimeoutMs,
  };
}

/**
 * Time zone for days and months, from TZ. Default Europe/London.
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
function timeZoneSetting(env) {
  const raw = env.TZ;
  const tz = raw === undefined || raw === '' ? 'Europe/London' : String(raw).trim();
  if (tz === '' || tz.length > 100 || !/^[A-Za-z0-9_+\-/]+$/.test(tz)) {
    throw new Error('TZ must be a time zone name, for example Europe/London.');
  }
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
  } catch {
    throw new Error('TZ must be a time zone name, for example Europe/London.');
  }
  return tz;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
function hostSetting(env) {
  const raw = env.HOST;
  if (raw === undefined || raw === '') return '127.0.0.1';
  if (typeof raw !== 'string' || raw.length > 255 || !/^[0-9A-Za-z.:_-]+$/.test(raw)) {
    throw new Error('HOST must be an address or a host name, for example 127.0.0.1.');
  }
  return raw;
}

/**
 * PUBLIC_URL: the origin the phone uses for one-tap OpenRouter connection.
 * An unusable value does not stop the start; it turns only that feature off (returns null).
 * @param {NodeJS.ProcessEnv} env
 * @returns {string | null}
 */
function publicUrlSetting(env) {
  const raw = env.PUBLIC_URL;
  if (raw === undefined || raw === '') return null;
  const text = String(raw).trim();
  if (text === '' || text.length > 500) return null;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  const httpsOk = url.protocol === 'https:' && url.hostname !== '';
  const httpLocal = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (!httpsOk && !httpLocal) return null;
  return url.origin;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {string} name
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 */
function intSetting(env, name, fallback, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

/**
 * Start the store, the HTTP server and the signal handlers.
 * @param {{ phoneKeySha256: string, mcpKey: string, port: number, dataFile: string, changesWaitMs: number, host: string }} settings
 */
export function startServer(settings) {
  const store = new Store(settings.dataFile);
  const stopping = new AbortController();
  const media = new MediaService({ store, settings, dataFile: settings.dataFile, signal: stopping.signal });
  media.start().catch((err) => {
    console.error(`My apps media could not start: ${err && err.message ? err.message : 'error'}`);
  });
  const { handler, closeWaiters } = createRoutes({ store, settings, signal: stopping.signal, media });
  const server = http.createServer(handler);
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  let closing = false;

  function cleanupPictures() {
    try {
      store.cleanupUnusedPictures();
    } catch {
      // A cleanup error must not stop the service.
    }
  }
  cleanupPictures();
  const pictureTimer = setInterval(cleanupPictures, 24 * 60 * 60 * 1000);
  pictureTimer.unref();

  function purgeDone() {
    try {
      store.purgeDone();
    } catch {
      // A cleanup error must not stop the service.
    }
  }
  const doneTimer = setInterval(purgeDone, 24 * 60 * 60 * 1000);
  doneTimer.unref();

  function sweepMedia() {
    try {
      media.expireWaiting();
      media.cleanupUploads();
      media.cleanupTempFiles();
    } catch {
      // A cleanup error must not stop the service.
    }
  }
  const mediaTimer = setInterval(sweepMedia, 60 * 60 * 1000);
  mediaTimer.unref();

  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  server.on('error', (err) => {
    console.error(`My apps cannot listen: ${err.code ?? 'error'}`);
    try {
      store.close();
    } catch {
      // The store is already unusable.
    }
    process.exit(1);
  });
  server.listen(settings.port, settings.host, () => {
    console.log(`My apps is listening on port ${settings.port}.`);
  });

  function shutdown() {
    if (closing) return;
    closing = true;
    stopping.abort();
    clearInterval(pictureTimer);
    clearInterval(doneTimer);
    clearInterval(mediaTimer);
    closeWaiters();
    try {
      media.close();
    } catch {
      // The media service is already closed.
    }
    server.close(() => {
      try {
        store.close();
      } catch {
        // The store is already closed.
      }
      console.log('My apps stopped.');
      process.exitCode = 0;
      if (process.connected) process.disconnect();
    });
    server.closeIdleConnections();
    const timer = setTimeout(() => server.closeAllConnections(), 2000);
    timer.unref();
  }

  return { server, store, shutdown };
}

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  let settings;
  try {
    settings = readSettings(process.env);
  } catch (err) {
    console.error(`My apps cannot start: ${err.message}`);
    process.exit(1);
  }
  let instance;
  try {
    instance = startServer(settings);
  } catch (err) {
    console.error(`My apps cannot open its data file: ${err.message}`);
    process.exit(1);
  }
  process.on('SIGTERM', () => instance.shutdown());
  process.on('SIGINT', () => instance.shutdown());
  process.on('message', (message) => {
    if (message === 'stop') instance.shutdown();
  });
  process.on('disconnect', () => instance.shutdown());
}
