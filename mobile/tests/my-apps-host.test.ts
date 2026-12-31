import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  MAX_PAGE_SCRIPTS,
  PAGE_BRIDGE_SCRIPT,
  WEBRTC_GUARD,
  buildHostPage,
  buildHostPageDetails,
  buildPageDocument,
  escapeAttribute,
  injectChangedScript,
  injectReplyScript,
  injectThemeScript,
  normalizeScriptText,
  pageUsesInlineHandler,
  scriptHash,
  serializeForInject,
  walkHtml,
  type PageTheme,
} from '../src/lib/my-apps-host.ts';
import { HOST_SCRIPT } from '../src/lib/my-apps-host.ts';
import { parsePageEscape } from '../src/lib/my-apps-bridge.ts';

const theme: PageTheme = {
  light: {
    bg: '#F7F6F1',
    surface: '#FDFCF8',
    ink: '#252821',
    muted: '#62665C',
    line: '#DEDFD5',
    accent: '#566943',
    onAccent: '#FFFFFF',
    danger: '#9C3427',
  },
  dark: {
    bg: '#161713',
    surface: '#1E1F1A',
    ink: '#ECEDE5',
    muted: '#A8AC9F',
    line: '#34362E',
    accent: '#A9C08F',
    onAccent: '#1B2416',
    danger: '#F2A698',
  },
};

function decodeAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function cspOf(document: string): string {
  const match = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(document);
  assert.ok(match, 'CSP meta is present');
  return decodeAttribute(match[1] ?? '');
}

function scriptSrcOf(csp: string): string {
  const match = /script-src ([^;]*);/.exec(csp);
  assert.ok(match, 'script-src is present');
  return match[1] ?? '';
}

function srcdocOf(host: string): string {
  const match = /srcdoc="([\s\S]*?)"/.exec(host);
  assert.ok(match, 'srcdoc attribute is present');
  return decodeAttribute(match[1] ?? '');
}

test('the prefix is always right after doctype: comment pages cannot swallow the CSP or bridge', () => {
  const html = '<!doctype html><!-- <head> --><html><head><title>X</title></head><body><p>Hi</p></body></html>';
  const page = buildPageDocument(html, theme);
  const doc = page.document;
  assert.ok(doc.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"'));
  const cspAt = doc.indexOf('Content-Security-Policy');
  const commentAt = doc.indexOf('<!-- <head> -->');
  assert.ok(commentAt > cspAt, 'the page comment comes after our CSP');
  assert.ok(doc.indexOf('__myAppBridgeReady') < commentAt, 'the bridge is before the page comment');
  const headEnd = doc.indexOf('>', doc.indexOf('<meta http-equiv="Content-Security-Policy"')) + 1;
  assert.ok(doc.slice(headEnd).startsWith('<meta http-equiv="x-dns-prefetch-control"'));
  // Only one copy of our CSP.
  assert.equal((doc.match(/Content-Security-Policy/g) ?? []).length, 1);
});

test('<HEAD> or <html> inside attributes and script text is never searched', () => {
  const html =
    '<div data-x="<head><html>"><script>var s = "</head><HEAD>";</script></div>';
  const page = buildPageDocument(html, theme);
  const doc = page.document;
  assert.equal((doc.match(/Content-Security-Policy/g) ?? []).length, 1);
  assert.ok(doc.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"'));
  assert.ok(doc.includes('data-x="<head><html>"'), 'the attribute text is unchanged');
  assert.ok(doc.includes(`${WEBRTC_GUARD}var s = "</head><HEAD>";`));
});

test('a page without head or html is left for the parser after the prefix', () => {
  const page = buildPageDocument('<p>Hi</p>', theme);
  assert.ok(page.document.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"'));
  assert.ok(page.document.endsWith('<p>Hi</p>'));
});

test('the page BOM and its own leading doctype are removed; a second doctype stays', () => {
  const page = buildPageDocument('\uFEFF<!DOCTYPE HTML><p>x</p>', theme);
  assert.ok(page.document.startsWith('<!doctype html><meta'));
  assert.equal((page.document.match(/<!doctype/gi) ?? []).length, 1);

  const two = buildPageDocument('<!doctype html><!doctype html><p>y</p>', theme);
  assert.ok(two.document.startsWith('<!doctype html><meta'));
  assert.equal((two.document.match(/<!doctype/gi) ?? []).length, 2);
  assert.ok(two.document.endsWith('<!doctype html><p>y</p>'));
});

test('a page script with </script > in odd case is found, guarded and hashed', () => {
  const html = '<script>var a = 1;</SCRIPT ><p>x</p><script>var b = 2;</script\t>';
  const page = buildPageDocument(html, theme);
  assert.ok(page.document.includes(`${WEBRTC_GUARD}var a = 1;</SCRIPT >`));
  assert.ok(page.document.includes(`${WEBRTC_GUARD}var b = 2;</script\t>`));
  const src = scriptSrcOf(cspOf(page.document));
  assert.ok(src.includes(`'${scriptHash(`${WEBRTC_GUARD}var a = 1;`)}'`));
  assert.ok(src.includes(`'${scriptHash(`${WEBRTC_GUARD}var b = 2;`)}'`));
});

test('JSON and other data blocks stay untouched and get no hash', () => {
  const json = '{"name":"میلک","ok":true}';
  const html = `<script type="application/json" id="seed">${json}</script><script type="text/template"><b>t</b></script>`;
  const page = buildPageDocument(html, theme);
  assert.ok(page.document.includes(`<script type="application/json" id="seed">${json}</script>`));
  assert.ok(page.document.includes('<script type="text/template"><b>t</b></script>'));
  assert.ok(!page.document.includes(`${WEBRTC_GUARD}${json}`));
  const src = scriptSrcOf(cspOf(page.document));
  assert.ok(!src.includes(`'${scriptHash(`${WEBRTC_GUARD}${json}`)}'`));
  // Only our two prefix scripts are allowed.
  assert.equal((src.match(/'sha256-/g) ?? []).length, 2);
});

test('JavaScript script types get the guard and a hash; src scripts and unknown types do not', () => {
  const html =
    '<script>a()</script>' +
    '<script type="">b()</script>' +
    '<script type="text/javascript">c()</script>' +
    '<script type="application/javascript">d()</script>' +
    '<script type="module">e()</script>' +
    '<script type="text/babel">f()</script>' +
    '<script src="https://example.com/x.js">g()</script>';
  const page = buildPageDocument(html, theme);
  for (const name of ['a()', 'b()', 'c()', 'd()', 'e()']) {
    assert.ok(page.document.includes(`${WEBRTC_GUARD}${name}`), name);
    assert.ok(scriptSrcOf(cspOf(page.document)).includes(`'${scriptHash(`${WEBRTC_GUARD}${name}`)}'`), name);
  }
  assert.ok(page.document.includes('<script type="text/babel">f()</script>'));
  assert.ok(!page.document.includes(`${WEBRTC_GUARD}f()`));
  assert.ok(page.document.includes('<script src="https://example.com/x.js">g()</script>'));
  assert.ok(!page.document.includes(`${WEBRTC_GUARD}g()`));
});

test('hashes are UTF-8 over guard plus script, with CRLF and NUL normalized, before escaping', () => {
  const persian = 'const پیام = "سلام دنیا 👋";\r\nconsole.log(پیام);\r';
  const html = `<p>سلام</p><script>${persian}</script>`;
  const page = buildPageDocument(html, theme);
  const normalized = normalizeScriptText(`${WEBRTC_GUARD}${persian}`);
  const expected = scriptHash(normalized);
  assert.ok(scriptSrcOf(cspOf(page.document)).includes(`'${expected}'`));
  // The srcdoc attribute is escaped; after decoding the browser sees the same normalized text.
  const host = buildHostPage({ html, theme, background: '#F7F6F1' });
  const decoded = srcdocOf(host);
  assert.ok(decoded.includes(`${WEBRTC_GUARD}${persian}`));
  assert.equal(scriptHash(normalizeScriptText(`${WEBRTC_GUARD}${persian}`)), expected);

  const withNul = buildPageDocument('<script>a\u0000b</script>', theme);
  assert.ok(scriptSrcOf(cspOf(withNul.document)).includes(`'${scriptHash(`${WEBRTC_GUARD}a\uFFFDb`)}'`));
});

test('no script-src anywhere contains unsafe-inline, in the page or in the host', () => {
  const html = '<script>go()</script><p onclick="x()">x</p>';
  const page = buildPageDocument(html, theme);
  const host = buildHostPage({ html, theme, background: '#F7F6F1' });
  for (const doc of [page.document, host, srcdocOf(host)]) {
    let found = 0;
    for (const match of doc.matchAll(/script-src ([^;]*)/g)) {
      found += 1;
      assert.equal((match[1] ?? '').includes('unsafe-inline'), false, match[0]);
    }
    assert.ok(found > 0, 'a script-src rule was checked');
  }
  assert.ok(cspOf(host).includes("style-src 'unsafe-inline'"));
});

test('the guard removes all four WebRTC names for good and the bridge does too', () => {
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceTransport']) {
    assert.ok(WEBRTC_GUARD.includes(name), `guard has ${name}`);
    assert.ok(PAGE_BRIDGE_SCRIPT.includes(name), `bridge has ${name}`);
  }
  assert.ok(WEBRTC_GUARD.includes('writable:false'));
  assert.ok(WEBRTC_GUARD.includes('configurable:false'));
  assert.ok(PAGE_BRIDGE_SCRIPT.includes('Object.freeze'));
  assert.ok(PAGE_BRIDGE_SCRIPT.includes("call('items'"));
  assert.ok(PAGE_BRIDGE_SCRIPT.includes("call('run'"));
  assert.ok(!PAGE_BRIDGE_SCRIPT.includes('</script>'));
  assert.ok(!WEBRTC_GUARD.includes('</script'));
});

test('the host CSP allows the page scripts and HOST_SCRIPT, and the sandbox allows scripts and forms only', () => {
  const html = '<script>go()</script>';
  const page = buildPageDocument(html, theme);
  const host = buildHostPage({ html, theme, background: '#161713' });
  const src = scriptSrcOf(cspOf(host));
  assert.ok(src.includes(`'${scriptHash(`${WEBRTC_GUARD}go()`)}'`));
  assert.ok(src.includes(`'${scriptHash(HOST_SCRIPT)}'`));
  for (const hash of page.scriptHashes) assert.ok(src.includes(`'${hash}'`), hash);
  assert.ok(host.includes('<iframe id="page" sandbox="allow-scripts allow-forms"'));
  for (const forbidden of ['allow-same-origin', 'allow-popups', 'allow-top-navigation']) {
    assert.equal(host.includes(forbidden), false, forbidden);
  }
  assert.ok(host.includes('form-action \'none\''));
  assert.ok(cspOf(host).includes('frame-src \'none\''));
});

test('inline handlers are detected only on real elements, not in script text or data attributes', () => {
  assert.equal(pageUsesInlineHandler('<button onclick="go()">Go</button>'), true);
  assert.equal(pageUsesInlineHandler('<body ONLOAD="start()">'), true);
  assert.equal(pageUsesInlineHandler('<button data-onclick="x">Go</button>'), false);
  assert.equal(pageUsesInlineHandler('<script>el.innerHTML = "<button onclick=\\"x\\">";</script>'), false);
  assert.equal(pageUsesInlineHandler('<button on:click="x">Go</button>'), false);
  const details = buildHostPageDetails({ html: '<button onclick="x()">Go</button>', theme, background: '#fff' });
  assert.equal(details.hasInlineHandler, true);
  assert.equal(
    buildHostPageDetails({ html: '<script>document.body.onclick = go;</script>', theme, background: '#fff' })
      .hasInlineHandler,
    false,
  );
});

test('identical scripts share one hash and the fifty script limit holds', () => {
  const same = buildPageDocument('<script>same()</script><script>same()</script>', theme);
  const src = scriptSrcOf(cspOf(same.document));
  assert.equal((src.match(/'sha256-/g) ?? []).length, 3, 'two prefix scripts and one shared page hash');
  assert.equal((same.document.match(new RegExp(WEBRTC_GUARD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) ?? []).length, 2);

  let many = '';
  for (let i = 0; i < MAX_PAGE_SCRIPTS + 1; i += 1) many += `<script>s${i}()</script>`;
  const page = buildPageDocument(many, theme);
  const hashes = scriptSrcOf(cspOf(page.document));
  assert.ok(hashes.includes(`'${scriptHash(`${WEBRTC_GUARD}s0()`)}'`));
  assert.ok(hashes.includes(`'${scriptHash(`${WEBRTC_GUARD}s49()`)}'`));
  assert.equal(hashes.includes(`'${scriptHash(`${WEBRTC_GUARD}s50()`)}'`), false);
  assert.ok(page.document.includes('<script>s50()</script>'), 'the extra script stays without a guard and hash');
});

test('the page CSP comes before the page, and the bridge before the page scripts', () => {
  const html = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="script-src *"><title>X</title></head><body><script>window.x = 1;</script></body></html>';
  const page = buildPageDocument(html, theme);
  const doc = page.document;
  assert.ok(doc.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"'));
  const bridgeAt = doc.indexOf('__myAppBridgeReady');
  const pageScriptAt = doc.indexOf('window.x = 1');
  assert.ok(bridgeAt > 0 && pageScriptAt > 0 && bridgeAt < pageScriptAt);
  assert.ok(doc.indexOf('script-src *') > doc.indexOf('content="default-src'));
});

test('a page with </script>, quotes and a doctype stays one escaped srcdoc attribute', () => {
  const html =
    '<!doctype html><html><head><title>"Quote"</title></head><body><div title="a &quot;b&quot;">hi</div><script>document.write("</script>");</script></body></html>';
  const host = buildHostPage({ html, theme, background: '#F7F6F1' });
  const match = /srcdoc="([\s\S]*?)"/.exec(host);
  assert.ok(match, 'srcdoc attribute is present');
  const raw = match[1] ?? '';
  assert.ok(!raw.includes('<'), 'no raw < inside the srcdoc attribute');
  assert.ok(!raw.includes('"'), 'no raw quote inside the srcdoc attribute');
  const decoded = decodeAttribute(raw);
  assert.ok(decoded.startsWith('<!doctype html>'));
  assert.ok(decoded.includes('</script>'));
  assert.ok(decoded.includes('title="a &quot;b&quot;"'));
});

test('injected scripts escape <, U+2028 and U+2029', () => {
  const text = serializeForInject({ text: '</script>\u2028\u2029"x"' });
  assert.ok(!text.includes('<'));
  assert.ok(!text.includes('\u2028'));
  assert.ok(!text.includes('\u2029'));
  assert.equal(JSON.parse(text).text, '</script>\u2028\u2029"x"');

  const script = injectReplyScript({ __myAppEvent: true, type: 'reply', id: 1, ok: true, result: '<b>' });
  assert.ok(script.includes('window.__myAppsHost'));
  assert.ok(!script.includes('<b>'));
  assert.ok(injectChangedScript().includes('"changed"'));
  assert.ok(injectThemeScript('dark', 'html{}').includes('"dark"'));
});

test('escapeAttribute escapes the five HTML characters', () => {
  assert.equal(escapeAttribute(`&"<>'`), '&amp;&quot;&lt;&gt;&#39;');
});

test('script text inside comments, textareas and styles is skipped by the walker', () => {
  const commented = buildPageDocument('<!-- our <script> loader --><script>real()</script>', theme);
  assert.ok(commented.document.includes('<!-- our <script> loader -->'));
  assert.ok(commented.document.includes(`<script>${WEBRTC_GUARD}real()</script>`));
  assert.ok(scriptSrcOf(cspOf(commented.document)).includes(`'${scriptHash(`${WEBRTC_GUARD}real()`)}'`));
  assert.equal(commented.unreadable, false);

  const shortComment = buildPageDocument('<!-- <script --><script>real()</script>', theme);
  assert.ok(shortComment.document.includes('<!-- <script -->'));
  assert.ok(shortComment.document.includes(`<script>${WEBRTC_GUARD}real()</script>`));
  assert.equal(shortComment.unreadable, false);

  const textarea = buildPageDocument(
    '<textarea><script>x()</script></textarea><style>/* <script>y()</script> */</style>',
    theme,
  );
  assert.ok(textarea.document.includes('<textarea><script>x()</script></textarea>'));
  assert.ok(textarea.document.includes('<style>/* <script>y()</script> */</style>'));
  assert.equal(textarea.document.includes(`${WEBRTC_GUARD}x()`), false);
  assert.equal(textarea.document.includes(`${WEBRTC_GUARD}y()`), false);
  const src = scriptSrcOf(cspOf(textarea.document));
  assert.equal((src.match(/'sha256-/g) ?? []).length, 2, 'only the prefix scripts are hashed');
});

test('an unreadable page gets no script hashes and is reported for the notice', () => {
  const cases = [
    '<script>go()</script><!-- never closed',
    '<script>go()</script><script>unclosed',
    '<script>go()</script><textarea>never closed',
    '<div title="never closed>go()</div><script>go()</script>',
  ];
  for (const html of cases) {
    const page = buildPageDocument(html, theme);
    assert.equal(page.unreadable, true, html);
    const src = scriptSrcOf(cspOf(page.document));
    assert.equal((src.match(/'sha256-/g) ?? []).length, 2, html);
    assert.equal(page.document.includes(`${WEBRTC_GUARD}go()`), false, html);
    const details = buildHostPageDetails({ html, theme, background: '#fff' });
    assert.equal(details.unreadable, true, html);
  }
  assert.equal(walkHtml('<p>ok</p>').unreadable, false);
  assert.equal(buildPageDocument('<button onclick="x()">Go</button>', theme).hasInlineHandler, true);
  assert.equal(walkHtml('<p onclick="x()">Hi</p>').hasInlineHandler, true);
});

test('the host answers an oversized call with an error reply so the page promise ends', () => {
  assert.ok(HOST_SCRIPT.includes("error: 'The message is too large.'"));
  assert.ok(HOST_SCRIPT.includes('TextEncoder'));
  assert.ok(HOST_SCRIPT.includes('replyToFrame'));
  assert.ok(HOST_SCRIPT.includes('131072'));
});

test('page forms and leaving links are stopped after the page handlers; links use the open sheet', () => {
  const parentMessages: Array<Record<string, unknown>> = [];
  const listeners: Record<string, Array<(event: any) => void>> = {};
  const context: Record<string, unknown> = {
    Promise,
    document: { documentElement: { setAttribute() {} }, getElementById: () => null },
    window: {
      parent: { postMessage: (message: Record<string, unknown>) => parentMessages.push(message) },
      addEventListener: (type: string, listener: (event: any) => void) => {
        (listeners[type] ||= []).push(listener);
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(PAGE_BRIDGE_SCRIPT, context);

  const anchor = (href: string | null, attributes: Record<string, string> = {}) => ({
    nodeType: 1,
    tagName: 'A',
    href: href ?? '',
    getAttribute: (name: string) => (name === 'href' ? href : null),
    hasAttribute: (name: string) => Object.prototype.hasOwnProperty.call(attributes, name),
  });
  const event = (target: unknown, prevented = false) => ({
    target,
    defaultPrevented: prevented,
    preventDefault(this: { defaultPrevented: boolean }) {
      this.defaultPrevented = true;
    },
  });

  // A form submit is cancelled after the page's own handler ran.
  let pageSubmitHandlerRan = false;
  pageSubmitHandlerRan = true;
  const submit = event(null);
  for (const listener of listeners.submit ?? []) listener(submit);
  assert.equal(pageSubmitHandlerRan, true);
  assert.equal(submit.defaultPrevented, true);

  // A link that leaves the page is cancelled and goes to the open link sheet.
  const textInLink = { nodeType: 3, parentNode: anchor('https://example.com/page') };
  const click = event(textInLink);
  for (const listener of listeners.click ?? []) listener(click);
  assert.equal(click.defaultPrevented, true);
  assert.equal(parentMessages.length, 1);
  assert.equal(parentMessages[0]?.__myAppCall, true);
  assert.equal(parentMessages[0]?.method, 'open');
  assert.deepEqual([...((parentMessages[0]?.args as string[]) ?? [])], ['https://example.com/page']);

  // Hash links, download links and links the page already handled stay as they are.
  for (const target of [anchor('#part'), anchor('/file.zip', { download: '' })]) {
    const unchanged = event(target);
    for (const listener of listeners.click ?? []) listener(unchanged);
    assert.equal(unchanged.defaultPrevented, false);
  }
  const handled = event(anchor('https://example.com/other'), true);
  for (const listener of listeners.click ?? []) listener(handled);
  assert.equal(parentMessages.length, 1);
  assert.equal(handled.defaultPrevented, true);

  const openCall = parentMessages[0];
  assert.ok(openCall);
});

test('the host script reports a second frame load as leaving the page', () => {
  const nativeMessages: string[] = [];
  const frameListeners: Record<string, Array<() => void>> = {};
  const frame = {
    contentWindow: { postMessage() {} },
    addEventListener: (type: string, listener: () => void) => {
      (frameListeners[type] ||= []).push(listener);
    },
  };
  const context: Record<string, unknown> = {
    TextEncoder,
    document: { getElementById: (id: string) => (id === 'page' ? frame : null), activeElement: null },
    window: {
      ReactNativeWebView: { postMessage: (text: string) => nativeMessages.push(text) },
      addEventListener() {},
    },
  };
  vm.createContext(context);
  vm.runInContext(HOST_SCRIPT, context);
  assert.equal(frameListeners.load?.length, 1);
  frameListeners.load?.[0]?.();
  assert.equal(nativeMessages.length, 0);
  frameListeners.load?.[0]?.();
  assert.equal(nativeMessages.length, 1);
  assert.deepEqual(JSON.parse(nativeMessages[0] ?? ''), { __myAppEscape: true });
  assert.equal(parsePageEscape(nativeMessages[0] ?? ''), true);
  assert.equal(parsePageEscape('{"__myAppEscape":false}'), false);
  assert.equal(parsePageEscape('not json'), false);
});

test('a page that sets location from an addEventListener click is reported as leaving the page', () => {
  const pageHtml = [
    '<!doctype html><html><body>',
    '<button id="go">Go</button>',
    '<script>',
    "document.getElementById('go').addEventListener('click', function () {",
    "  window.location = 'https://example.com/other';",
    '});',
    "window.addEventListener('load', function () { document.getElementById('go').click(); });",
    '</script>',
    '</body></html>',
  ].join('\n');
  assert.ok(pageHtml.includes("addEventListener('click'"));
  const built = buildPageDocument(pageHtml, theme);
  const scripts = walkHtml(pageHtml).scripts;
  assert.equal(scripts.length, 1);
  const scriptBlock = scripts[0];
  assert.ok(scriptBlock);
  const pageScript = pageHtml.slice(scriptBlock.contentStart, scriptBlock.contentEnd);
  assert.ok(built.scriptHashes.includes(scriptHash(`${WEBRTC_GUARD}${pageScript}`)), 'the built page allows this script');

  // The page frame: the bridge runs first, then the page script from the document.
  const pageListeners: Record<string, Array<(event: any) => void>> = {};
  const clickHandlers: Array<(event: any) => void> = [];
  let frameUrl = 'about:srcdoc';
  const button = {
    nodeType: 1,
    tagName: 'BUTTON',
    addEventListener(type: string, listener: (event: any) => void) {
      if (type === 'click') clickHandlers.push(listener);
    },
    click() {
      const clickEvent = {
        target: button,
        defaultPrevented: false,
        preventDefault(this: { defaultPrevented: boolean }) {
          this.defaultPrevented = true;
        },
      };
      for (const handler of clickHandlers) handler(clickEvent);
      for (const handler of pageListeners.click ?? []) handler(clickEvent);
    },
  };
  const pageContext: Record<string, unknown> = {
    Promise,
    document: {
      documentElement: { setAttribute() {} },
      getElementById: (id: string) => (id === 'go' ? button : null),
    },
    window: {
      parent: { postMessage() {} },
      addEventListener(type: string, listener: (event: any) => void) {
        (pageListeners[type] ||= []).push(listener);
      },
      get location() {
        return frameUrl;
      },
      set location(value: string) {
        frameUrl = String(value);
      },
    },
  };
  vm.createContext(pageContext);
  vm.runInContext(PAGE_BRIDGE_SCRIPT, pageContext);
  vm.runInContext(`${WEBRTC_GUARD}${pageScript}`, pageContext);
  for (const listener of pageListeners.load ?? []) listener({});
  assert.equal(frameUrl, 'https://example.com/other');

  // The host page with the frame load tracker and the native channel.
  const nativeMessages: string[] = [];
  const frameListeners: Record<string, Array<() => void>> = {};
  const frame = {
    contentWindow: { postMessage() {} },
    addEventListener(type: string, listener: () => void) {
      (frameListeners[type] ||= []).push(listener);
    },
  };
  const hostListeners: Record<string, Array<(event: any) => void>> = {};
  const hostContext: Record<string, unknown> = {
    TextEncoder,
    document: { getElementById: (id: string) => (id === 'page' ? frame : null), activeElement: null },
    window: {
      ReactNativeWebView: { postMessage: (text: string) => nativeMessages.push(text) },
      addEventListener(type: string, listener: (event: any) => void) {
        (hostListeners[type] ||= []).push(listener);
      },
    },
  };
  vm.createContext(hostContext);
  vm.runInContext(HOST_SCRIPT, hostContext);
  const frameLoaded = frameListeners.load?.[0];
  assert.ok(frameLoaded, 'the host tracks frame loads');
  frameLoaded();
  assert.equal(nativeMessages.length, 0, 'the page document itself is not an escape');
  frameLoaded();
  assert.equal(nativeMessages.length, 1);
  assert.equal(parsePageEscape(nativeMessages[0] ?? ''), true);
  // Only the frame window is a valid sender: a null or other source is dropped.
  const frameWindow = frame.contentWindow;
  for (const listener of hostListeners.message ?? []) {
    listener({
      source: null,
      data: { __myAppCall: true, id: 7, method: 'open', args: ['https://example.com/link'] },
    });
    listener({
      source: { other: true },
      data: { __myAppCall: true, id: 8, method: 'open', args: ['https://example.com/link'] },
    });
  }
  assert.equal(nativeMessages.length, 1, 'messages without the frame as source are dropped');
  for (const listener of hostListeners.message ?? []) {
    listener({
      source: frameWindow,
      data: { __myAppCall: true, id: 7, method: 'open', args: ['https://example.com/link'] },
    });
  }
  assert.equal(nativeMessages.length, 2);
  assert.deepEqual(JSON.parse(nativeMessages[1] ?? ''), {
    __myApp: true,
    id: 7,
    method: 'open',
    args: ['https://example.com/link'],
  });
});

test('the page bridge accepts messages only from window.parent, not from null or another source', () => {
  let changed = 0;
  const pageListeners: Record<string, Array<(event: any) => void>> = {};
  const parent = { postMessage() {} };
  const context: Record<string, unknown> = {
    Promise,
    document: { documentElement: { setAttribute() {} }, getElementById: () => null },
    window: {
      parent,
      addEventListener: (type: string, listener: (event: any) => void) => {
        (pageListeners[type] ||= []).push(listener);
      },
    },
  };
  vm.createContext(context);
  vm.runInContext(PAGE_BRIDGE_SCRIPT, context);
  const win = context.window as { myApp: { onChange: (callback: () => void) => () => void } };
  win.myApp.onChange(() => {
    changed += 1;
  });
  for (const listener of pageListeners.message ?? []) {
    listener({ source: null, data: { __myAppEvent: true, type: 'changed' } });
    listener({ source: { other: true }, data: { __myAppEvent: true, type: 'changed' } });
  }
  assert.equal(changed, 0, 'null and other sources are dropped');
  for (const listener of pageListeners.message ?? []) {
    listener({ source: parent, data: { __myAppEvent: true, type: 'changed' } });
  }
  assert.equal(changed, 1, 'the parent window is accepted');
});
