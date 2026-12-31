// TASK-2P B3/B5: the Windows side of "in step".
// Listens to /api/changes?since=<revision> (long poll), reads the one source of
// truth (/api/shared-settings for small shared settings; the media service for
// picture and video settings) and calls onChanged only when something changed.
// The server decides: a save with an older revision is refused, the newer value
// is loaded again and one plain line says so. Offline, a change waits in a
// small queue and is sent when the service is back; it is never lost silently.

import { SERVICE_OFF_MESSAGE } from './media.mjs';

export const STALE_MESSAGE =
  'These settings changed on another device. The newer change was kept; the settings were read again.';
export const QUEUED_MESSAGE = 'Not saved yet. It will be saved when My apps is back.';

function plainMessage(message, fallback) {
  const text = typeof message === 'string' ? message.trim() : '';
  return text && text.length <= 300 ? text : fallback;
}

function isOfflineError(message) {
  return /not reachable|not running|did not answer|ECONNREFUSED|socket|starting|closed/i.test(
    String(message || ''),
  );
}

function wait(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

/**
 * Create the shared-settings sync of the Windows app.
 * Transport: `call(method, path, { body?, timeoutMs? })` resolves `{ status, json }`
 * and rejects on connection problems. No key and no address is kept here.
 */
export function createSharedSync({
  call,
  onChanged = () => {},
  onNotice = () => {},
  retryBaseMs = 1000,
  retryMaxMs = 30_000,
  pollPauseMs = 100,
  changesTimeoutMs = 35_000,
} = {}) {
  let stopped = false;
  let revision = null;
  let values = null;
  let pending = null;
  let status = 'idle';
  let loopPromise = null;
  let wake = null;
  let changeListener = onChanged;

  function notice(line) {
    try {
      onNotice(line);
    } catch {
      // A notice listener must not stop the sync.
    }
  }

  function changed(nextValues, nextRevision) {
    try {
      changeListener(nextValues, nextRevision);
    } catch {
      // A change listener must not stop the sync.
    }
  }

  function setStatus(next, message = '') {
    status = next;
    notice(message);
  }

  async function request(method, path, options = {}) {
    if (typeof call !== 'function') {
      const error = new Error(SERVICE_OFF_MESSAGE);
      error.offline = true;
      throw error;
    }
    return call(method, path, options);
  }

  async function send(method, path, options = {}) {
    try {
      return await request(method, path, options);
    } catch (error) {
      const message = plainMessage(error && error.message, SERVICE_OFF_MESSAGE);
      const wrapped = new Error(isOfflineError(message) ? SERVICE_OFF_MESSAGE : message);
      wrapped.offline = isOfflineError(message);
      throw wrapped;
    }
  }

  async function load() {
    const answer = await send('GET', '/api/shared-settings');
    const body = answer && answer.json && typeof answer.json === 'object' ? answer.json : null;
    if (!body || !Number.isSafeInteger(body.revision)) throw new Error('The shared settings answer is not valid.');
    const nextRevision = body.revision;
    const nextValues = { ...body };
    delete nextValues.revision;
    const wasRevision = revision;
    revision = nextRevision;
    const didChange = wasRevision !== nextRevision || JSON.stringify(values) !== JSON.stringify(nextValues);
    values = nextValues;
    if (status !== 'online') setStatus('online', '');
    if (didChange) changed(values, revision);
    return didChange;
  }

  async function flush() {
    if (!pending) return { ok: true };
    const patch = pending;
    try {
      const answer = await send('PATCH', '/api/shared-settings', {
        body: { revision, ...patch },
      });
      if (answer && answer.status === 409) {
        pending = null;
        await load();
        return { ok: false, stale: true, message: STALE_MESSAGE };
      }
      if (!answer || Number(answer.status ?? 500) >= 400) {
        const body = answer && answer.json && typeof answer.json === 'object' ? answer.json : null;
        return { ok: false, message: plainMessage(body && body.error, 'The setting could not be saved.') };
      }
      pending = null;
      const body = answer.json && typeof answer.json === 'object' ? answer.json : {};
      if (Number.isSafeInteger(body.revision)) {
        revision = body.revision;
        const nextValues = { ...body };
        delete nextValues.revision;
        values = nextValues;
        changed(values, revision);
      } else {
        await load();
      }
      return { ok: true };
    } catch (error) {
      if (error && error.offline) {
        setStatus('offline', QUEUED_MESSAGE);
        return { ok: false, queued: true, message: QUEUED_MESSAGE };
      }
      return { ok: false, message: plainMessage(error && error.message, 'The setting could not be saved.') };
    }
  }

  /**
   * Save a patch of shared settings. Merges with a pending offline patch.
   * @returns {Promise<{ ok: boolean, queued?: boolean, stale?: boolean, message?: string }>}
   */
  async function save(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      return { ok: false, message: 'The setting is not valid.' };
    }
    pending = { ...(pending || {}), ...patch };
    if (revision === null) {
      try {
        await load();
      } catch (error) {
        if (error && error.offline) {
          setStatus('offline', QUEUED_MESSAGE);
          return { ok: false, queued: true, message: QUEUED_MESSAGE };
        }
        return { ok: false, message: plainMessage(error && error.message, 'The setting could not be saved.') };
      }
    }
    const result = await flush();
    if (wake) wake();
    return result;
  }

  async function runLoop() {
    let failures = 0;
    while (!stopped) {
      try {
        if (revision === null) {
          await load();
        } else {
          const answer = await send('GET', `/api/changes?since=${revision}`, {
            timeoutMs: changesTimeoutMs,
          });
          const body = answer && answer.json && typeof answer.json === 'object' ? answer.json : null;
          if (!body || !Number.isSafeInteger(body.revision)) throw new Error('The change answer is not valid.');
          if (body.revision !== revision) {
            await load();
          } else if (status !== 'online') {
            setStatus('online', '');
          }
        }
        if (pending) {
          const saved = await flush();
          if (saved && saved.stale) notice(saved.message);
        }
        failures = 0;
        await wait(pollPauseMs);
      } catch (error) {
        failures += 1;
        if (error && error.offline) setStatus('offline', SERVICE_OFF_MESSAGE);
        else setStatus('error', plainMessage(error && error.message, SERVICE_OFF_MESSAGE));
        const delayMs = Math.min(retryMaxMs, retryBaseMs * 2 ** Math.min(failures - 1, 10));
        await new Promise((resolve) => {
          const timer = setTimeout(() => {
            wake = null;
            resolve();
          }, delayMs);
          if (typeof timer.unref === 'function') timer.unref();
          wake = () => {
            clearTimeout(timer);
            wake = null;
            resolve();
          };
        });
      }
    }
  }

  return {
    setListener(listener) {
      changeListener = typeof listener === 'function' ? listener : () => {};
    },
    start() {
      if (loopPromise) return loopPromise;
      stopped = false;
      loopPromise = runLoop();
      return loopPromise;
    },
    stop() {
      stopped = true;
      if (wake) wake();
    },
    load,
    save,
    flush,
    status: () => ({ status, revision, values, pending }),
  };
}

export default { createSharedSync, STALE_MESSAGE, QUEUED_MESSAGE };
