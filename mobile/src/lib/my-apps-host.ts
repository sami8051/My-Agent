// Builds the host page for a My apps page and the scripts that talk to it.
// The page is untrusted: it lives in a sandboxed iframe (srcdoc), the host page
// owns the bridge to the app, and every injected value is JSON with <, U+2028
// and U+2029 escaped.

import { sha256Base64 } from './sha256.ts';
import { MAX_HTML_STORAGE_BYTES } from './html-storage.ts';

/** Replaces CRLF and CR with LF and NUL with U+FFFD, as the HTML parser does. */
export function normalizeScriptText(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\0/g, '\uFFFD');
}

/**
 * The guard placed as the first statement of every JavaScript page script.
 * It makes the WebRTC names permanently undefined in the window where the
 * script runs, also in a nested srcdoc frame that copied the script.
 */
export const WEBRTC_GUARD =
  "(function(){try{var w=window;var n=['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel','RTCIceTransport'];for(var i=0;i<n.length;i++){try{delete w[n[i]];}catch(e){}try{Object.defineProperty(w,n[i],{value:undefined,writable:false,configurable:false});}catch(e){}}}catch(e){}})();\n";

export const MAX_PAGE_SCRIPTS = 50;

/** Builds the CSP. Scripts are allowed by hash only; never with 'unsafe-inline'. */
export function buildCsp(scriptHashes: string[]): string {
  const unique = [...new Set(scriptHashes)];
  const scriptSrc = unique.length > 0 ? unique.map((hash) => `'${hash}'`).join(' ') : "'none'";
  return (
    `default-src 'none'; script-src ${scriptSrc}; style-src 'unsafe-inline'; img-src data: blob:; ` +
    "media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"
  );
}

/** CSP hash for a script text as the browser sees it (UTF-8, normalized newlines). */
export function scriptHash(text: string): string {
  return `sha256-${sha256Base64(normalizeScriptText(text))}`;
}

export interface PageThemeVars {
  bg: string;
  surface: string;
  ink: string;
  muted: string;
  line: string;
  accent: string;
  onAccent: string;
  danger: string;
  radius?: string;
  font?: string;
}

export interface PageTheme {
  light: PageThemeVars;
  dark: PageThemeVars;
}

/** Escapes text for a double-quoted HTML attribute (srcdoc). */
export function escapeAttribute(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/'/g, '&#39;');
}

/** Escapes text for a double-quoted attribute where single quotes stay as typed (CSP). */
function escapeCspAttribute(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** JSON with <, >, U+2028 and U+2029 escaped, safe inside an inline script. */
export function serializeForInject(value: unknown): string {
  const text = JSON.stringify(value);
  if (text === undefined) return 'null';
  return text
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function cssVars(vars: PageThemeVars): string {
  const radius = vars.radius ?? '12px';
  const font = vars.font ?? 'Inter, system-ui, -apple-system, sans-serif';
  return [
    `--bg:${vars.bg}`,
    `--surface:${vars.surface}`,
    `--ink:${vars.ink}`,
    `--muted:${vars.muted}`,
    `--line:${vars.line}`,
    `--accent:${vars.accent}`,
    `--on-accent:${vars.onAccent}`,
    `--danger:${vars.danger}`,
    `--radius:${radius}`,
    `--font:${font}`,
  ].join(';');
}

export function buildThemeCss(theme: PageTheme): string {
  const light = cssVars(theme.light);
  const dark = cssVars(theme.dark);
  return `:root,html[data-theme="light"]{${light}}html[data-theme="dark"]{${dark}}`;
}

export interface ThemeEventPayload {
  scheme: 'light' | 'dark';
  css: string;
}

/** The bridge that runs inside the page before the page's own code. */
export const PAGE_BRIDGE_SCRIPT = `(function(){
  try {
    var names = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceTransport'];
    for (var i = 0; i < names.length; i++) {
      try { delete window[names[i]]; } catch (e) {}
      try { Object.defineProperty(window, names[i], { value: undefined, writable: false, configurable: false }); } catch (e) {}
    }
  } catch (e) {}
  if (window.__myAppBridgeReady) return;
  window.__myAppBridgeReady = true;
  window.addEventListener('error', function(e) {
    try {
      window.parent.postMessage({ __myAppError: true, message: String((e && e.message) || 'Script error'), line: (e && e.lineno) || 0, col: (e && e.colno) || 0 }, '*');
    } catch (err) {}
  });
  window.addEventListener('unhandledrejection', function(e) {
    try {
      var reason = e && e.reason;
      var text = reason && reason.message ? reason.message : String(reason || 'Script error');
      window.parent.postMessage({ __myAppError: true, message: text, line: 0, col: 0 }, '*');
    } catch (err) {}
  });
  var pending = {};
  var seq = 0;
  var listeners = [];
  function call(method, args) {
    return new Promise(function(resolve, reject) {
      seq += 1;
      var id = seq;
      pending[id] = { resolve: resolve, reject: reject };
      try {
        window.parent.postMessage({ __myAppCall: true, id: id, method: method, args: args || [] }, '*');
      } catch (e) {
        delete pending[id];
        reject(new Error('The app could not be reached.'));
      }
    });
  }
  try { Object.defineProperty(window, '__myAppInvoke', { value: call, writable: false, configurable: false }); } catch (e) {}
  function toBlobUrl(res) {
    if (!res || typeof res.base64 !== 'string') throw new Error('The picture is not available.');
    var bin = atob(res.base64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: typeof res.type === 'string' ? res.type : 'image/jpeg' }));
  }
  window.addEventListener('message', function(event) {
    if (event.source !== window.parent) return;
    var msg = event.data;
    if (!msg || msg.__myAppEvent !== true) return;
    if (msg.type === 'reply' && Object.prototype.hasOwnProperty.call(pending, msg.id)) {
      var entry = pending[msg.id];
      delete pending[msg.id];
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(typeof msg.error === 'string' ? msg.error : 'Something went wrong.'));
      return;
    }
    if (msg.type === 'changed') {
      var copy = listeners.slice();
      for (var i = 0; i < copy.length; i++) {
        try { copy[i](); } catch (e) {}
      }
      return;
    }
    if (msg.type === 'theme') {
      document.documentElement.setAttribute('data-theme', msg.scheme === 'dark' ? 'dark' : 'light');
      var style = document.getElementById('__myAppTheme');
      if (style && typeof msg.css === 'string') style.textContent = msg.css;
    }
  });
  window.myApp = Object.freeze({
    items: function(collection) { return call('items', [collection]); },
    add: function(collection, fields) { return call('add', [collection, fields]); },
    update: function(id, fields) { return call('update', [id, fields]); },
    remove: function(id) { return call('remove', [id]); },
    info: function() { return call('info', []); },
    run: function(actionId, note) { return call('run', typeof note === 'undefined' ? [actionId] : [actionId, note]); },
    picture: function(reference) {
      return call('picture', [reference]).then(function(res) { return toBlobUrl(res); });
    },
    addPicture: function() { return call('addPicture', []); },
    open: function(url) { return call('open', [url]); },
    onChange: function(callback) {
      if (typeof callback !== 'function') return function() {};
      listeners.push(callback);
      return function() {
        var index = listeners.indexOf(callback);
        if (index >= 0) listeners.splice(index, 1);
      };
    }
  });
  function anchorOf(node) {
    var current = node;
    while (current && current.nodeType !== 1) current = current.parentNode;
    while (current) {
      if (current.tagName && String(current.tagName).toLowerCase() === 'a') return current;
      current = current.parentNode;
    }
    return null;
  }
  function hrefOf(anchor) {
    var raw = anchor.getAttribute ? anchor.getAttribute('href') : null;
    if (raw === null || typeof raw === 'undefined') return '';
    return String(raw).trim();
  }
  function leavesPage(anchor) {
    var href = hrefOf(anchor);
    if (!href) return Boolean(anchor.hasAttribute && anchor.hasAttribute('href'));
    if (href.charAt(0) === '#') return false;
    if (href.slice(0, 11).toLowerCase() === 'javascript:') return false;
    return true;
  }
  try {
    window.addEventListener('submit', function(event) {
      try { event.preventDefault(); } catch (e) {}
    }, false);
    window.addEventListener('click', function(event) {
      try {
        if (event.defaultPrevented) return;
        var anchor = anchorOf(event.target);
        if (!anchor) return;
        if (anchor.hasAttribute && anchor.hasAttribute('download')) return;
        if (!leavesPage(anchor)) return;
        event.preventDefault();
        var rawHref = hrefOf(anchor);
        var targetHref = rawHref || anchor.href || '';
        if (targetHref && window.myApp && typeof window.myApp.open === 'function') {
          var promise = window.myApp.open(targetHref);
          if (promise && typeof promise.catch === 'function') promise.catch(function() {});
        }
      } catch (e) {}
    }, false);
  } catch (e) {}
})();`;

/** The host script: receives calls from the frame and forwards replies back. */
export const HOST_SCRIPT = `(function(){
  var frame = document.getElementById('page');
  var initialLoadSeen = false;
  var MAX_MESSAGE = 131072;
  window.__myAppsHost = {
    receive: function(message) {
      var value = message;
      if (typeof value === 'string') {
        try { value = JSON.parse(value); } catch (e) { return false; }
      }
      if (!value || typeof value !== 'object') return false;
      if (value.__myAppEvent !== true) return false;
      try { if (frame && frame.contentWindow) frame.contentWindow.postMessage(value, '*'); } catch (e) {}
      return true;
    }
  };
  function byteLength(text) {
    try {
      if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
    } catch (e) {}
    return text.length * 2;
  }
  function postToNative(text) {
    if (typeof text !== 'string' || byteLength(text) > MAX_MESSAGE) return 'large';
    if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
      window.ReactNativeWebView.postMessage(text);
      return 'sent';
    }
    return 'missing';
  }
  function replyToFrame(reply) {
    try { if (frame && frame.contentWindow) frame.contentWindow.postMessage(reply, '*'); } catch (e) {}
  }
  window.addEventListener('message', function(event) {
    if (!frame) return;
    if (event.source !== frame.contentWindow) return;
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.__myAppCall === true) {
      var text;
      try {
        text = JSON.stringify({ __myApp: true, id: data.id, method: data.method, args: data.args });
      } catch (e) {
        replyToFrame({ __myAppEvent: true, type: 'reply', id: data.id, ok: false, error: 'The call could not be sent.' });
        return;
      }
      var sent = postToNative(text);
      if (sent === 'large') {
        replyToFrame({ __myAppEvent: true, type: 'reply', id: data.id, ok: false, error: 'The message is too large.' });
      } else if (sent === 'missing') {
        replyToFrame({ __myAppEvent: true, type: 'reply', id: data.id, ok: false, error: 'The app could not be reached.' });
      }
      return;
    }
    if (data.__myAppError === true) {
      postToNative(JSON.stringify({ __myAppError: true, message: String(data.message || 'Script error'), line: Number(data.line) || 0, col: Number(data.col) || 0 }));
    }
  });
  window.addEventListener('blur', function() {
    try {
      if (document.activeElement === frame) postToNative(JSON.stringify({ __myAppFocus: true, focused: true }));
    } catch (e) {}
  });
  window.addEventListener('focus', function() {
    postToNative(JSON.stringify({ __myAppFocus: true, focused: false }));
  });
  if (frame && typeof frame.addEventListener === 'function') {
    frame.addEventListener('load', function() {
      if (!initialLoadSeen) { initialLoadSeen = true; return; }
      postToNative(JSON.stringify({ __myAppEscape: true }));
    });
  }
})();`;

interface ScriptBlock {
  contentStart: number;
  contentEnd: number;
  attributes: Array<{ name: string; value: string }>;
}

interface Attribute {
  name: string;
  value: string;
}

interface HtmlTag {
  name: string;
  attributes: Attribute[];
}

export interface HtmlWalk {
  tags: HtmlTag[];
  scripts: ScriptBlock[];
  hasInlineHandler: boolean;
  /** True when a comment, tag or raw-text block cannot be read safely. */
  unreadable: boolean;
}

// Elements whose content the HTML parser reads as raw text, never as tags.
const RAW_TEXT_ELEMENTS = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
]);

function parseAttributes(attrs: string): Attribute[] {
  const result: Attribute[] = [];
  let i = 0;
  while (i < attrs.length) {
    while (i < attrs.length && /[\s/]/.test(attrs[i] ?? '')) i += 1;
    if (i >= attrs.length) break;
    const start = i;
    while (i < attrs.length && !/[\s=/>]/.test(attrs[i] ?? '')) i += 1;
    const name = attrs.slice(start, i).toLowerCase();
    while (i < attrs.length && /\s/.test(attrs[i] ?? '')) i += 1;
    let value = '';
    if (attrs[i] === '=') {
      i += 1;
      while (i < attrs.length && /\s/.test(attrs[i] ?? '')) i += 1;
      const quote = attrs[i] === '"' || attrs[i] === "'" ? attrs[i] : null;
      if (quote) {
        i += 1;
        const valueStart = i;
        while (i < attrs.length && attrs[i] !== quote) i += 1;
        value = attrs.slice(valueStart, i);
        if (i < attrs.length) i += 1;
      } else {
        const valueStart = i;
        while (i < attrs.length && !/[\s>]/.test(attrs[i] ?? '')) i += 1;
        value = attrs.slice(valueStart, i);
      }
    }
    if (name) result.push({ name, value });
  }
  return result;
}

function findRawTextClose(
  html: string,
  tagName: string,
  from: number,
): { contentEnd: number; tagEnd: number } | null {
  const pattern = new RegExp(`</${tagName}(?=[\\s/>])`, 'gi');
  pattern.lastIndex = from;
  const match = pattern.exec(html);
  if (!match || match.index === undefined) return null;
  const contentEnd = match.index;
  const gt = html.indexOf('>', contentEnd);
  if (gt < 0) return null;
  return { contentEnd, tagEnd: gt + 1 };
}

/**
 * Replacement for localStorage and sessionStorage inside an HTML file page.
 * The locked sandbox has an opaque origin where the real ones throw. Values
 * are strings only, at most 1 MB a file; localStorage changes go through the
 * existing bridge to the phone under the file's artifact id (bound on the
 * phone side, never sent by the page). sessionStorage stays in memory.
 */
export function buildStorageScript(initialLocal: Record<string, string> = {}): string {
  const initial: Record<string, string> = {};
  for (const key of Object.keys(initialLocal)) {
    const value = initialLocal[key];
    if (typeof value === 'string') initial[key] = value;
  }
  const injected = serializeForInject(initial);
  return `(function(){
  try { window.__myHtmlStorage = true; } catch (e) {}
  var LIMIT = ${MAX_HTML_STORAGE_BYTES};
  var INITIAL = ${injected};
  function utf8Bytes(text) {
    var bytes = 0;
    for (var i = 0; i < text.length; i += 1) {
      var code = text.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length) {
        var next = text.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) { bytes += 4; i += 1; } else bytes += 3;
      } else bytes += 3;
    }
    return bytes;
  }
  function quotaError() {
    try { return new DOMException('The storage is full.', 'QuotaExceededError'); }
    catch (e) {
      var err = new Error('The storage is full.');
      err.name = 'QuotaExceededError';
      err.code = 22;
      return err;
    }
  }
  function invoke(method, args) {
    try {
      if (typeof window.__myAppInvoke === 'function') {
        var promise = window.__myAppInvoke(method, args);
        if (promise && typeof promise.then === 'function') promise.then(function () {}, function () {});
      }
    } catch (e) {}
  }
  var chunkSeq = 0;
  function persistLocal(change) {
    if (change.op === 'set') {
      var size = utf8Bytes(change.value) + utf8Bytes(change.key);
      if (size <= 30000) { invoke('storageSet', [change.key, change.value]); return; }
      chunkSeq += 1;
      var token = 'html-' + chunkSeq;
      invoke('storageBegin', [change.key, token]);
      var value = change.value;
      var index = 0;
      while (index < value.length) {
        var end = Math.min(index + 20000, value.length);
        if (end < value.length) {
          var code = value.charCodeAt(end - 1);
          if (code >= 0xD800 && code <= 0xDBFF) end -= 1;
          if (end <= index) end = index + 1;
        }
        invoke('storageChunk', [token, value.slice(index, end)]);
        index = end;
      }
      invoke('storageEnd', [token]);
      return;
    }
    if (change.op === 'remove') { invoke('storageRemove', [change.key]); return; }
    if (change.op === 'clear') { invoke('storageClear', []); }
  }
  function makeStorage(initial, persist) {
    var data = Object.create(null);
    for (var key in initial) {
      if (Object.prototype.hasOwnProperty.call(initial, key) && typeof initial[key] === 'string') data[key] = initial[key];
    }
    function has(name) { return Object.prototype.hasOwnProperty.call(data, name); }
    function totalSize() {
      var total = 0;
      for (var k in data) if (Object.prototype.hasOwnProperty.call(data, k)) total += utf8Bytes(k) + utf8Bytes(data[k]);
      return total;
    }
    var methods = {
      getItem: function (name) { var k = String(name); return has(k) ? data[k] : null; },
      setItem: function (name, value) {
        var k = String(name);
        var v = String(value);
        var existed = has(k);
        var old = existed ? data[k] : '';
        var nextSize = totalSize() - (existed ? utf8Bytes(k) + utf8Bytes(old) : 0) + utf8Bytes(k) + utf8Bytes(v);
        if (nextSize > LIMIT) throw quotaError();
        data[k] = v;
        if (persist) persist({ op: 'set', key: k, value: v });
      },
      removeItem: function (name) {
        var k = String(name);
        if (!has(k)) return;
        delete data[k];
        if (persist) persist({ op: 'remove', key: k });
      },
      clear: function () {
        data = Object.create(null);
        if (persist) persist({ op: 'clear' });
      },
      key: function (index) {
        var n = Number(index);
        if (!isFinite(n) || n < 0) return null;
        var list = Object.keys(data);
        var i = Math.floor(n);
        return i >= 0 && i < list.length ? list[i] : null;
      }
    };
    var target = {
      getItem: methods.getItem,
      setItem: methods.setItem,
      removeItem: methods.removeItem,
      clear: methods.clear,
      key: methods.key
    };
    try {
      Object.defineProperty(target, 'length', { get: function () { return Object.keys(data).length; }, enumerable: false, configurable: true });
    } catch (e) {}
    var api = {
      length: function () { return Object.keys(data).length; },
      keys: function () { return Object.keys(data); }
    };
    if (typeof Proxy !== 'function') return target;
    return new Proxy(target, {
      get: function (t, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (prop === 'length') return api.length();
        if (prop in methods) return methods[prop];
        var value = methods.getItem(prop);
        return value === null ? undefined : value;
      },
      set: function (t, prop, value) {
        if (typeof prop === 'symbol' || prop === 'length' || prop in methods) return true;
        methods.setItem(prop, String(value));
        return true;
      },
      deleteProperty: function (t, prop) {
        if (typeof prop !== 'symbol' && !(prop in methods)) methods.removeItem(prop);
        return true;
      },
      has: function (t, prop) {
        if (typeof prop === 'symbol') return false;
        return prop in methods || prop === 'length' || methods.getItem(prop) !== null;
      },
      ownKeys: function () { return api.keys(); },
      getOwnPropertyDescriptor: function (t, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (prop in methods || prop === 'length') return undefined;
        var value = methods.getItem(prop);
        if (value === null) return undefined;
        return { value: value, writable: true, enumerable: true, configurable: true };
      }
    });
  }
  var local = makeStorage(INITIAL, persistLocal);
  var session = makeStorage({}, null);
  function defineStorage(name, value) {
    try { Object.defineProperty(window, name, { value: value, configurable: true, enumerable: true }); return; } catch (e) {}
    try { delete window[name]; } catch (e) {}
    try { window[name] = value; } catch (e) {}
  }
  defineStorage('localStorage', local);
  defineStorage('sessionStorage', session);
})();`;
}

/**
 * One small tag walker for the whole host: it skips comments, CDATA and the
 * raw-text elements (script, style, textarea and so on), reads tags with
 * quoted attributes, and records scripts and inline handler attributes.
 * Anything it cannot read safely sets `unreadable`, so no page script runs.
 */
export function walkHtml(html: string): HtmlWalk {
  const tags: HtmlTag[] = [];
  const scripts: ScriptBlock[] = [];
  let hasInlineHandler = false;
  let unreadable = false;
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end < 0) {
        unreadable = true;
        break;
      }
      i = end + 3;
      continue;
    }
    if (html.startsWith('<![CDATA[', lt)) {
      const end = html.indexOf(']]>', lt + 9);
      if (end < 0) {
        unreadable = true;
        break;
      }
      i = end + 3;
      continue;
    }
    const next = html[lt + 1] ?? '';
    if (next === '!' || next === '?') {
      const end = html.indexOf('>', lt + 2);
      if (end < 0) {
        unreadable = true;
        break;
      }
      i = end + 1;
      continue;
    }
    if (next === '/') {
      const end = html.indexOf('>', lt + 2);
      if (end < 0) {
        unreadable = true;
        break;
      }
      i = end + 1;
      continue;
    }
    if (!/[a-zA-Z]/.test(next)) {
      i = lt + 1;
      continue;
    }
    let j = lt + 1;
    let quote: string | null = null;
    while (j < html.length) {
      const ch = html[j] ?? '';
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j += 1;
    }
    if (j >= html.length) {
      unreadable = true;
      break;
    }
    const tagText = html.slice(lt + 1, j);
    const spaceAt = tagText.search(/[\s/]/);
    const tagName = (spaceAt < 0 ? tagText : tagText.slice(0, spaceAt)).toLowerCase();
    const attrs = spaceAt < 0 ? '' : tagText.slice(spaceAt);
    const attributes = parseAttributes(attrs);
    for (const attr of attributes) {
      if (/^on[a-z]+$/i.test(attr.name)) hasInlineHandler = true;
    }
    tags.push({ name: tagName, attributes });
    const contentStart = j + 1;
    if (RAW_TEXT_ELEMENTS.has(tagName)) {
      const close = findRawTextClose(html, tagName, contentStart);
      if (!close) {
        unreadable = true;
        break;
      }
      if (tagName === 'script') scripts.push({ contentStart, contentEnd: close.contentEnd, attributes });
      i = close.tagEnd;
      continue;
    }
    i = contentStart;
  }
  return { tags, scripts, hasInlineHandler, unreadable };
}

function isJavaScriptType(type: string | null): boolean {
  if (type === null) return true;
  const value = type.trim().toLowerCase();
  return value === '' || value === 'text/javascript' || value === 'application/javascript' || value === 'module';
}

function scriptType(attributes: Attribute[]): string | null {
  const found = attributes.find((attr) => attr.name === 'type');
  return found ? found.value : null;
}

function scriptHasSrc(attributes: Attribute[]): boolean {
  return attributes.some((attr) => attr.name === 'src');
}

/** True when an element in the page has an inline handler attribute (onclick and so on). */
export function pageUsesInlineHandler(html: string): boolean {
  return walkHtml(html).hasInlineHandler;
}

/** Removes only the page's own leading BOM and leading doctype. */
function stripLeadingDoctype(html: string): string {
  let source = html.replace(/^\uFEFF/, '');
  const match = /^\s*<!doctype\b[^>]*>/i.exec(source);
  if (match) source = source.slice(match[0].length);
  return source;
}

export interface PageStorageOptions {
  /** Stored values for this file's localStorage (only this file's map). */
  localStorage?: Record<string, string>;
}

export interface BuiltPage {
  document: string;
  cspMeta: string;
  bridgeScript: string;
  /** The storage script, only for HTML file pages. */
  storageScript?: string;
  themeCss: string;
  /** Every hash in the page CSP: our theme, bridge and storage scripts and the page scripts. */
  scriptHashes: string[];
  hasInlineHandler: boolean;
  /** True when the page could not be read safely; then its scripts get no hash. */
  unreadable: boolean;
}

/**
 * Builds the page document: always `<!doctype html>`, then our prefix (CSP,
 * DNS meta, theme style, theme script, bridge script), then the page with only
 * its own leading doctype and BOM removed. The HTML parser puts the rest where
 * it belongs. Scripts are allowed by hash only: each JavaScript script gets
 * the WebRTC guard as its first statement and the CSP lists the hash of guard
 * plus script.
 */
export function buildPageDocument(
  html: string,
  theme: PageTheme,
  scheme: 'light' | 'dark' = 'light',
  storage?: PageStorageOptions,
): BuiltPage {
  const themeCss = buildThemeCss(theme);
  const themeScriptText = `document.documentElement.setAttribute('data-theme','${scheme === 'dark' ? 'dark' : 'light'}');`;
  const storageScript = storage ? buildStorageScript(storage.localStorage ?? {}) : undefined;
  const prefixHashes = [
    scriptHash(themeScriptText),
    scriptHash(PAGE_BRIDGE_SCRIPT),
    ...(storageScript ? [scriptHash(storageScript)] : []),
  ];

  const source = stripLeadingDoctype(html);
  const walk = walkHtml(source);
  // If the page cannot be read safely, no page script gets a guard or hash,
  // so under the hash-only CSP none of them run.
  const blocks = walk.unreadable ? [] : walk.scripts;
  const pageHashes: string[] = [];
  const replacements: Array<{ start: number; end: number; text: string }> = [];
  let prepared = 0;
  for (const block of blocks) {
    if (prepared >= MAX_PAGE_SCRIPTS) break;
    if (scriptHasSrc(block.attributes)) continue;
    if (!isJavaScriptType(scriptType(block.attributes))) continue;
    const original = source.slice(block.contentStart, block.contentEnd);
    const guarded = `${WEBRTC_GUARD}${original}`;
    pageHashes.push(scriptHash(guarded));
    replacements.push({ start: block.contentStart, end: block.contentEnd, text: guarded });
    prepared += 1;
  }
  let processed = source;
  for (let index = replacements.length - 1; index >= 0; index -= 1) {
    const change = replacements[index];
    if (!change) continue;
    processed = `${processed.slice(0, change.start)}${change.text}${processed.slice(change.end)}`;
  }

  const scriptHashes = [...new Set([...prefixHashes, ...pageHashes])];
  const csp = buildCsp(scriptHashes);
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${escapeCspAttribute(csp)}">`;
  const dnsMeta = `<meta http-equiv="x-dns-prefetch-control" content="off">`;
  const themeStyle = `<style id="__myAppTheme">${themeCss}</style>`;
  const themeScript = `<script>${themeScriptText}</script>`;
  const bridgeScript = `<script>${PAGE_BRIDGE_SCRIPT}</script>`;
  const storageBlock = storageScript ? `<script>${storageScript}</script>` : '';
  const prefix = `${cspMeta}${dnsMeta}${themeStyle}${themeScript}${bridgeScript}${storageBlock}`;
  const document = `<!doctype html>${prefix}${processed}`;
  return {
    document,
    cspMeta,
    bridgeScript,
    ...(storageScript ? { storageScript } : {}),
    themeCss,
    scriptHashes,
    hasInlineHandler: walk.hasInlineHandler,
    unreadable: walk.unreadable,
  };
}

export interface HostPageOptions {
  html: string;
  theme: PageTheme;
  background: string;
  scheme?: 'light' | 'dark';
  /** Only for HTML file pages: this file's stored localStorage values. */
  storage?: PageStorageOptions;
}

export interface BuiltHostPage {
  html: string;
  hasInlineHandler: boolean;
  unreadable: boolean;
}

/** The host page and what the app needs to know about the page. */
export function buildHostPageDetails(options: HostPageOptions): BuiltHostPage {
  const page = buildPageDocument(options.html, options.theme, options.scheme ?? 'light', options.storage);
  const hostHashes = [...page.scriptHashes, scriptHash(HOST_SCRIPT)];
  const hostCsp = buildCsp(hostHashes);
  const srcdoc = escapeAttribute(page.document);
  const html =
    `<!doctype html><html><head>` +
    `<meta http-equiv="Content-Security-Policy" content="${escapeCspAttribute(hostCsp)}">` +
    `<meta http-equiv="x-dns-prefetch-control" content="off">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">` +
    `<style>html,body{margin:0;padding:0;width:100%;max-width:100vw;height:100%;overflow:hidden;background:${options.background}}` +
    `iframe{display:block;width:100%;max-width:100%;height:100%;border:0;background:transparent}</style>` +
    `</head><body>` +
    `<iframe id="page" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" src="about:blank" srcdoc="${srcdoc}"></iframe>` +
    `<script>${HOST_SCRIPT}</script>` +
    `</body></html>`;
  return { html, hasInlineHandler: page.hasInlineHandler, unreadable: page.unreadable };
}

/** The one HTML text that react-native-webview loads for an app. */
export function buildHostPage(options: HostPageOptions): string {
  return buildHostPageDetails(options).html;
}

/** JS for injectJavaScript that delivers a reply to the host page. */
export function injectReplyScript(reply: unknown): string {
  return `window.__myAppsHost&&window.__myAppsHost.receive(${serializeForInject(reply)});true;`;
}

/** JS for injectJavaScript that tells the open page that its data changed. */
export function injectChangedScript(): string {
  return injectReplyScript({ __myAppEvent: true, type: 'changed' });
}

/** JS for injectJavaScript that updates the page's theme. */
export function injectThemeScript(scheme: 'light' | 'dark', css: string): string {
  return injectReplyScript({ __myAppEvent: true, type: 'theme', scheme, css });
}
