// Builds the host page for a My apps page on the PC and the scripts that talk
// to it. The page is untrusted: it lives in a sandboxed iframe (srcdoc), the
// host page owns the bridge to the main process, and every page script runs
// by hash only after a WebRTC guard. Ported from ../mobile/src/lib/my-apps-host.ts.
import { createHash } from 'node:crypto';

/** Replaces CRLF and CR with LF and NUL with U+FFFD, as the HTML parser does. */
export function normalizeScriptText(text) {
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
export function buildCsp(scriptHashes) {
  const unique = [...new Set(scriptHashes)];
  const scriptSrc = unique.length > 0 ? unique.map((hash) => `'${hash}'`).join(' ') : "'none'";
  return (
    `default-src 'none'; script-src ${scriptSrc}; style-src 'unsafe-inline'; img-src data: blob:; ` +
    "media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"
  );
}

/** CSP hash for a script text as the browser sees it (UTF-8, normalized newlines). */
export function scriptHash(text) {
  const digest = createHash('sha256').update(normalizeScriptText(text), 'utf8').digest('base64');
  return `sha256-${digest}`;
}

export const PAGE_THEME = {
  light: {
    bg: '#f7f6f1',
    surface: '#fdfcf8',
    ink: '#252821',
    muted: '#585c52',
    line: '#dedfd5',
    accent: '#4f613c',
    onAccent: '#ffffff',
    danger: '#9c3427',
  },
  dark: {
    bg: '#161713',
    surface: '#1e1f1a',
    ink: '#f4f3ee',
    muted: '#b8bcae',
    line: '#383b33',
    accent: '#a6c184',
    onAccent: '#1a1c17',
    danger: '#f0a79c',
  },
};

/** Escapes text for a double-quoted HTML attribute (srcdoc). */
export function escapeAttribute(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/'/g, '&#39;');
}

/** Escapes text for a double-quoted attribute where single quotes stay as typed (CSP). */
function escapeCspAttribute(text) {
  return String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** JSON with <, >, U+2028 and U+2029 escaped, safe inside an inline script. */
export function serializeForInject(value) {
  const text = JSON.stringify(value);
  if (text === undefined) return 'null';
  return text
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function cssVars(vars) {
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

export function buildThemeCss(theme) {
  const light = cssVars(theme.light);
  const dark = cssVars(theme.dark);
  return `:root,html[data-theme="light"]{${light}}html[data-theme="dark"]{${dark}}`;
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
  var MAX_MESSAGE = 131072;
  function byteLength(text) {
    try {
      if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
    } catch (e) {}
    return text.length * 2;
  }
  function replyToFrame(reply) {
    try { if (frame && frame.contentWindow) frame.contentWindow.postMessage(reply, '*'); } catch (e) {}
  }
  window.__myAppsHost = {
    receive: function(message) {
      var value = message;
      if (typeof value === 'string') {
        try { value = JSON.parse(value); } catch (e) { return false; }
      }
      if (!value || typeof value !== 'object') return false;
      if (value.__myAppEvent !== true) return false;
      replyToFrame(value);
      return true;
    }
  };
  if (window.myAgentApps && typeof window.myAgentApps.onEvent === 'function') {
    window.myAgentApps.onEvent(function(message) { window.__myAppsHost.receive(message); });
  }
  window.addEventListener('message', function(event) {
    if (!frame) return;
    if (event.source !== frame.contentWindow) return;
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.__myAppCall !== true) return;
    var text;
    try {
      text = JSON.stringify({ __myApp: true, id: data.id, method: data.method, args: data.args });
    } catch (e) {
      replyToFrame({ __myAppEvent: true, type: 'reply', id: data.id, ok: false, error: 'The call could not be sent.' });
      return;
    }
    if (typeof text !== 'string' || byteLength(text) > MAX_MESSAGE) {
      replyToFrame({ __myAppEvent: true, type: 'reply', id: data.id, ok: false, error: 'The message is too large.' });
      return;
    }
    if (!window.myAgentApps || typeof window.myAgentApps.call !== 'function') {
      replyToFrame({ __myAppEvent: true, type: 'reply', id: data.id, ok: false, error: 'The app could not be reached.' });
      return;
    }
    var pending;
    try { pending = window.myAgentApps.call(text); } catch (e) { pending = null; }
    if (!pending || typeof pending.then !== 'function') {
      replyToFrame({ __myAppEvent: true, type: 'reply', id: data.id, ok: false, error: 'The app could not be reached.' });
      return;
    }
    pending.then(function(reply) {
      if (reply) window.__myAppsHost.receive(reply);
    }, function() {
      replyToFrame({ __myAppEvent: true, type: 'reply', id: data.id, ok: false, error: 'The app could not be reached.' });
    });
  });
})();`;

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

function parseAttributes(attrs) {
  const result = [];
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

function findRawTextClose(html, tagName, from) {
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
 * One small tag walker for the whole host: skips comments, CDATA and raw-text
 * elements, reads tags with quoted attributes, records scripts and inline
 * handlers. Anything it cannot read safely sets `unreadable`, so no page
 * script runs.
 */
export function walkHtml(html) {
  const tags = [];
  const scripts = [];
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
    let quote = null;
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

function isJavaScriptType(type) {
  if (type === null) return true;
  const value = type.trim().toLowerCase();
  return value === '' || value === 'text/javascript' || value === 'application/javascript' || value === 'module';
}

function scriptType(attributes) {
  const found = attributes.find((attr) => attr.name === 'type');
  return found ? found.value : null;
}

function scriptHasSrc(attributes) {
  return attributes.some((attr) => attr.name === 'src');
}

/** Removes only the page's own leading BOM and leading doctype. */
function stripLeadingDoctype(html) {
  let source = html.replace(/^\uFEFF/, '');
  const match = /^\s*<!doctype\b[^>]*>/i.exec(source);
  if (match) source = source.slice(match[0].length);
  return source;
}

/**
 * Builds the page document: always `<!doctype html>`, then our prefix (CSP,
 * DNS meta, theme style, theme script, bridge script), then the page with only
 * its own leading doctype and BOM removed. Scripts are allowed by hash only:
 * each JavaScript script gets the WebRTC guard as its first statement and the
 * CSP lists the hash of guard plus script.
 */
export function buildPageDocument(html, theme, scheme = 'light') {
  const themeCss = buildThemeCss(theme);
  const themeScriptText = `document.documentElement.setAttribute('data-theme','${scheme === 'dark' ? 'dark' : 'light'}');`;
  const prefixHashes = [scriptHash(themeScriptText), scriptHash(PAGE_BRIDGE_SCRIPT)];

  const source = stripLeadingDoctype(html);
  const walk = walkHtml(source);
  const blocks = walk.unreadable ? [] : walk.scripts;
  const pageHashes = [];
  const replacements = [];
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
  const prefix = `${cspMeta}${dnsMeta}${themeStyle}${themeScript}${bridgeScript}`;
  const document = `<!doctype html>${prefix}${processed}`;
  return {
    document,
    cspMeta,
    bridgeScript,
    themeCss,
    scriptHashes,
    hasInlineHandler: walk.hasInlineHandler,
    unreadable: walk.unreadable,
  };
}

/** The host page and what the app needs to know about the page. */
export function buildHostPageDetails({ html, theme, background, scheme = 'light' }) {
  const page = buildPageDocument(html, theme, scheme);
  const hostHashes = [...page.scriptHashes, scriptHash(HOST_SCRIPT)];
  const hostCsp = buildCsp(hostHashes);
  const srcdoc = escapeAttribute(page.document);
  const hostHtml =
    `<!doctype html><html><head>` +
    `<meta http-equiv="Content-Security-Policy" content="${escapeCspAttribute(hostCsp)}">` +
    `<meta http-equiv="x-dns-prefetch-control" content="off">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:${background}}` +
    `iframe{display:block;width:100%;height:100%;border:0;background:transparent}</style>` +
    `</head><body>` +
    `<iframe id="page" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" src="about:blank" srcdoc="${srcdoc}"></iframe>` +
    `<script>${HOST_SCRIPT}</script>` +
    `</body></html>`;
  return { html: hostHtml, hasInlineHandler: page.hasInlineHandler, unreadable: page.unreadable };
}

/** JS for the view bridge that delivers a reply or event to the host page. */
export function injectReplyScript(reply) {
  return `window.__myAppsHost&&window.__myAppsHost.receive(${serializeForInject(reply)});true;`;
}

export function injectChangedScript() {
  return injectReplyScript({ __myAppEvent: true, type: 'changed' });
}

export function injectThemeScript(scheme, css) {
  return injectReplyScript({ __myAppEvent: true, type: 'theme', scheme, css });
}
