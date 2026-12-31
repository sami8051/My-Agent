// Guards for the untrusted My apps view and the phone code window on the PC.
// The host page already blocks network, frames and forms by CSP; these guards
// are the second wall in the Electron session and web contents: no network,
// no navigation, no new windows, no downloads and no permissions.
// The functions take small objects (session, webContents) so a test can use
// fakes without Electron.

export const APP_PARTITION = 'my-agent-apps';
export const CODE_PARTITION = 'my-agent-code';

const ALLOWED_SCHEMES = new Set(['data:', 'blob:', 'about:']);

/** True for a local-only URL: data:, blob: or about:. Invalid URLs are refused. */
export function isAllowedAppUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 8 * 1024 * 1024) return false;
  if (/^about:(?:blank|srcdoc)$/i.test(value)) return true;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return ALLOWED_SCHEMES.has(parsed.protocol);
}

/** True when a request must be cancelled before it leaves the app. */
export function shouldCancelAppRequest(details) {
  const url = details && typeof details.url === 'string' ? details.url : '';
  return !isAllowedAppUrl(url);
}

/** Any navigation away from the host page is refused; the host page never moves. */
export function shouldBlockAppNavigation(currentUrl, targetUrl) {
  if (!isAllowedAppUrl(targetUrl)) return true;
  if (typeof currentUrl !== 'string' || currentUrl.length === 0) return true;
  return targetUrl !== currentUrl;
}

/**
 * Applies the session policy: network requests are cancelled, permission
 * requests and checks are denied, screen capture gets no source and every
 * download is cancelled.
 * @param {any} ses Electron session (or a fake with the same methods).
 * @param {{ onDownload?: (item: any) => void }} [options]
 */
export function applyAppSessionGuards(ses, options = {}) {
  if (!ses) throw new Error('A session is required.');
  if (ses.webRequest && typeof ses.webRequest.onBeforeRequest === 'function') {
    ses.webRequest.onBeforeRequest((details, callback) => {
      if (shouldCancelAppRequest(details)) callback({ cancel: true });
      else callback({});
    });
  }
  if (typeof ses.setPermissionRequestHandler === 'function') {
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  }
  if (typeof ses.setPermissionCheckHandler === 'function') {
    ses.setPermissionCheckHandler(() => false);
  }
  if (typeof ses.setDevicePermissionHandler === 'function') {
    ses.setDevicePermissionHandler(() => false);
  }
  if (typeof ses.setDisplayMediaRequestHandler === 'function') {
    ses.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  }
  if (typeof ses.on === 'function') {
    ses.on('will-download', (event, item) => {
      try {
        item?.cancel?.();
      } catch {
        // The download is already gone.
      }
      try {
        event?.preventDefault?.();
      } catch {
        // Nothing else to stop.
      }
      try {
        options.onDownload?.(item);
      } catch {
        // A listener must never stop the guard.
      }
    });
  }
}

/**
 * Applies the web contents policy: no new windows, no navigation, no
 * redirects, no webviews; Escape closes the view.
 * @param {any} contents Electron webContents (or a fake).
 * @param {{ onClose?: (reason: string) => void, currentUrl?: () => string }} [options]
 */
export function applyAppViewGuards(contents, options = {}) {
  if (!contents) throw new Error('Web contents are required.');
  if (typeof contents.setWindowOpenHandler === 'function') {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  }
  if (typeof contents.on === 'function') {
    contents.on('will-navigate', (event, url) => {
      const current = options.currentUrl ? options.currentUrl() : '';
      if (shouldBlockAppNavigation(current, url)) event?.preventDefault?.();
    });
    contents.on('will-redirect', (event) => {
      event?.preventDefault?.();
    });
    contents.on('will-attach-webview', (event) => {
      event?.preventDefault?.();
    });
    contents.on('before-input-event', (event, input) => {
      if (!input || input.type !== 'keyDown') return;
      const escape = input.key === 'Escape' || input.key === 'Esc';
      const back = input.alt === true && input.key === 'ArrowLeft';
      if (!escape && !back) return;
      event?.preventDefault?.();
      try {
        options.onClose?.(escape ? 'escape' : 'back');
      } catch {
        // Closing must not depend on the listener.
      }
    });
  }
}

/** Web preferences for the untrusted app view: own memory session, sandbox, no Node. */
export function appViewWebPreferences(preloadPath) {
  return {
    preload: preloadPath,
    partition: APP_PARTITION,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    devTools: false,
    spellcheck: false,
  };
}

/** Web preferences for the phone code window: own memory session, sandbox, no Node. */
export function codeWindowWebPreferences(preloadPath) {
  return {
    preload: preloadPath,
    partition: CODE_PARTITION,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    devTools: false,
    spellcheck: false,
  };
}

/** Data URL for an HTML text loaded into a guarded window (no file, no server). */
export function htmlDataUrl(html) {
  if (typeof html !== 'string' || html.length === 0) throw new Error('There is no page to show.');
  return `data:text/html;charset=utf-8;base64,${Buffer.from(html, 'utf8').toString('base64')}`;
}

export default {
  APP_PARTITION,
  CODE_PARTITION,
  isAllowedAppUrl,
  shouldCancelAppRequest,
  shouldBlockAppNavigation,
  applyAppSessionGuards,
  applyAppViewGuards,
  appViewWebPreferences,
  codeWindowWebPreferences,
  htmlDataUrl,
};
