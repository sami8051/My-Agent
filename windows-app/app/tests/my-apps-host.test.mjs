// Tests for the My apps page host: hash-only CSP, sandboxed frame, WebRTC
// guard, no network/navigation/forms, and the bridge message checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WEBRTC_GUARD,
  HOST_SCRIPT,
  PAGE_BRIDGE_SCRIPT,
  PAGE_THEME,
  buildCsp,
  buildHostPageDetails,
  buildPageDocument,
  escapeAttribute,
  injectChangedScript,
  injectReplyScript,
  injectThemeScript,
  normalizeScriptText,
  scriptHash,
  serializeForInject,
  walkHtml,
} from '../my-apps-host.mjs';
import {
  BRIDGE_CALL_TIMEOUT_MS,
  answerBridgeCall,
  checkFields,
  checkOpenUrl,
  isUuid,
  isValidBridgeId,
  isValidCollection,
  parseBridgeMessage,
  pictureIdFromReference,
  refusalReply,
  withTimeout,
} from '../my-apps-bridge.mjs';

const APP_ID = '11111111-2222-4333-8444-555555555555';
const ITEM_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

test('the CSP allows page scripts by hash only and blocks network and frames', () => {
  const hashes = [scriptHash('one'), scriptHash('one'), scriptHash('two')];
  const csp = buildCsp(hashes);
  assert.ok(csp.startsWith('default-src \'none\'; script-src '));
  const scriptSrc = csp.split('script-src ')[1].split(';')[0].trim();
  assert.equal(scriptSrc.includes('unsafe-inline'), false, 'no inline script exception');
  assert.equal(scriptSrc.includes('unsafe-eval'), false);
  assert.equal(scriptSrc.split(' ').length, 2, 'duplicate hashes are listed once');
  assert.ok(scriptSrc.startsWith("'sha256-"));
  assert.ok(csp.includes("connect-src 'none'"));
  assert.ok(csp.includes("frame-src 'none'"));
  assert.ok(csp.includes("form-action 'none'"));
  assert.ok(csp.includes("base-uri 'none'"));
  assert.ok(csp.includes('img-src data: blob:'));
  assert.ok(csp.includes('style-src \'unsafe-inline\''));
  assert.ok(buildCsp([]).includes("script-src 'none'"));
});

test('every page script gets the WebRTC guard and its own hash in the host CSP', () => {
  const page =
    '<!doctype html><html><head><script>window.ok = 1;</script></head>' +
    '<body><script>const x = "RTCPeerConnection";</script>' +
    '<script type="application/json">{"a":1}</script><script src="./x.js"></script></body></html>';
  const details = buildHostPageDetails({ html: page, theme: PAGE_THEME, background: '#fff' });
  const document = details.html;
  assert.ok(document.startsWith('<!doctype html><html><head><meta http-equiv="Content-Security-Policy"'));
  const hostScriptSrc = /content="default-src 'none'; script-src ([^;]+);/.exec(document)[1];
  assert.equal(hostScriptSrc.includes('unsafe-inline'), false);
  assert.equal(document.includes('allow-same-origin'), false, 'the frame never shares the host origin');
  assert.ok(document.includes('sandbox="allow-scripts allow-forms"'));
  assert.ok(document.includes('referrerpolicy="no-referrer"'));
  assert.ok(document.includes('x-dns-prefetch-control'));
  assert.ok(document.includes('RTCPeerConnection'));
  assert.ok(HOST_SCRIPT.includes("event.source !== frame.contentWindow"));
  assert.ok(HOST_SCRIPT.includes('MAX_MESSAGE'));
  assert.ok(PAGE_BRIDGE_SCRIPT.includes("href.slice(0, 11).toLowerCase() === 'javascript:'"));
  assert.ok(PAGE_BRIDGE_SCRIPT.includes('window.addEventListener(\'submit\''));

  const pageDoc = buildPageDocument(page, PAGE_THEME, 'dark');
  assert.ok(pageDoc.document.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"'));
  assert.equal(pageDoc.document.includes('data-theme\',\'dark\''), true);
  const guarded = `${WEBRTC_GUARD}window.ok = 1;`;
  assert.ok(pageDoc.scriptHashes.includes(scriptHash(guarded)), 'page script hash includes the guard');
  assert.ok(pageDoc.scriptHashes.includes(scriptHash(PAGE_BRIDGE_SCRIPT)));
  assert.equal(pageDoc.document.includes(WEBRTC_GUARD), true);
  assert.equal(pageDoc.hasInlineHandler, false);
  assert.equal(pageDoc.unreadable, false);
  assert.ok(!pageDoc.scriptHashes.some((hash) => hash === scriptHash('window.ok = 1;')), 'raw script hash is not allowed');
});

test('a hostile page with inline handlers, unreadable markup and quotes stays contained', () => {
  const hostile =
    '<img src="x" onerror="alert(1)"><script>window.parent.postMessage({evil:1},\'*\')</script>' +
    '<script><!-- <script> --></script>';
  const walk = walkHtml(hostile);
  assert.equal(walk.hasInlineHandler, true);
  const details = buildHostPageDetails({ html: hostile, theme: PAGE_THEME, background: '#000' });
  assert.equal(details.hasInlineHandler, true);
  assert.ok(details.html.includes('srcdoc="'));
  assert.ok(!details.html.includes('srcdoc="<img'), 'the page is escaped inside srcdoc');
  assert.ok(details.html.includes('onerror=&quot;alert(1)&quot;'), 'quotes are escaped');
  assert.equal(escapeAttribute('"<&>\''), '&quot;&lt;&amp;&gt;&#39;');

  const broken = '<script>never closed';
  const brokenDetails = buildHostPageDetails({ html: broken, theme: PAGE_THEME, background: '#000' });
  assert.equal(brokenDetails.unreadable, true);
  const brokenDoc = buildPageDocument(broken, PAGE_THEME, 'light');
  assert.equal(brokenDoc.scriptHashes.includes(scriptHash(`${WEBRTC_GUARD}never closed`)), false, 'no unreadable script runs');
});

test('script hashes use normalized newlines and injected values cannot break the script', () => {
  assert.equal(normalizeScriptText('a\r\nb\rc\0d'), 'a\nb\nc\uFFFD' + 'd');
  assert.equal(scriptHash('a\r\nb'), scriptHash('a\nb'));
  assert.ok(scriptHash('a').startsWith('sha256-'));
  assert.equal(serializeForInject({ a: '</script><script>' }).includes('</script>'), false);
  assert.equal(serializeForInject(undefined), 'null');
  const reply = injectReplyScript({ __myAppEvent: true, type: 'reply', id: 1, ok: true, result: '<x>' });
  assert.ok(reply.startsWith('window.__myAppsHost&&window.__myAppsHost.receive('));
  assert.ok(reply.endsWith(');true;'));
  assert.ok(reply.includes('\\u003c'));
  assert.ok(injectChangedScript().includes('"changed"'));
  assert.ok(injectThemeScript('dark', 'body{}').includes('"dark"'));
});

test('bridge messages: only known methods, small plain fields and allowed links', () => {
  const valid = (method, args, id = 1) =>
    parseBridgeMessage(JSON.stringify({ __myApp: true, id, method, args }));
  assert.equal(valid('items', ['cards']).ok, true);
  assert.equal(valid('items', ['Cards']).ok, false);
  assert.equal(valid('items', ['cards', 'extra']).ok, false);
  assert.equal(valid('add', ['cards', { title: 'Hi' }]).ok, true);
  assert.equal(valid('add', ['cards', { id: 'x' }]).ok, false, 'reserved fields are refused');
  assert.equal(valid('add', ['cards', { collection: 'x' }]).ok, false);
  assert.equal(valid('add', ['cards', { big: 'x'.repeat(17000) }]).ok, false, 'fields are limited');
  assert.equal(valid('update', [ITEM_ID, { title: 'New' }]).ok, true);
  assert.equal(valid('update', ['not-a-uuid', { title: 'New' }]).ok, false);
  assert.equal(valid('remove', [ITEM_ID]).ok, true);
  assert.equal(valid('remove', ['../x']).ok, false);
  assert.equal(valid('info', []).ok, true);
  assert.equal(valid('info', [1]).ok, false);
  assert.equal(valid('run', ['refresh']).ok, true);
  assert.equal(valid('run', ['refresh', 'a note']).ok, true);
  assert.equal(valid('run', ['refresh', 'x'.repeat(301)]).ok, false);
  assert.equal(valid('run', ['Bad Action']).ok, false);
  assert.equal(valid('picture', ['picture:' + ITEM_ID]).ok, true);
  assert.equal(valid('picture', ['picture:../x']).ok, false);
  assert.equal(valid('open', ['https://example.com/page']).ok, true);
  assert.equal(valid('open', ['javascript:alert(1)']).ok, false);
  assert.equal(valid('open', ['file:///C:/secret']).ok, false);
  assert.equal(valid('open', ['tel:+1234']).ok, true);
  assert.equal(valid('unknown', []).ok, false);
  const unknown = valid('unknown', []);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.id, 1);
  assert.equal(unknown.drop, false, 'the page gets an answer for its own unknown method');
  assert.equal(parseBridgeMessage('not json').drop, true);
  assert.equal(parseBridgeMessage(JSON.stringify({ __myApp: true, method: 'info', args: [] })).drop, true);
  assert.equal(parseBridgeMessage(JSON.stringify({ hello: 1 })).drop, true);
  assert.equal(parseBridgeMessage('x'.repeat(131073)).drop, true);
  assert.equal(parseBridgeMessage(42).drop, true);
  assert.equal(valid('picture', ['picture:' + ITEM_ID]).call.args[0], `picture:${ITEM_ID}`);

  assert.equal(isUuid(APP_ID), true);
  assert.equal(isUuid('x'), false);
  assert.equal(isValidCollection('cards'), true);
  assert.equal(isValidCollection('a'.repeat(41)), false);
  assert.equal(isValidBridgeId(0), true);
  assert.equal(isValidBridgeId(1_000_001), false);
  assert.equal(pictureIdFromReference(`picture:${ITEM_ID}`), ITEM_ID);
  assert.equal(pictureIdFromReference('picture:nope'), null);
  assert.equal(checkOpenUrl('https://example.com').ok, true);
  assert.equal(checkOpenUrl('geo:1,2').ok, true);
  assert.equal(checkOpenUrl('mailto:a@b.c').ok, true);
  assert.equal(checkOpenUrl('data:text/html,x').ok, false);
  assert.equal(checkOpenUrl('').ok, false);
  assert.equal(checkFields({ ok: 1 }).ok, true);
  assert.equal(checkFields([]).ok, false);
  assert.equal(checkFields({ nested: { list: [1, 'a', null, true] } }).ok, true);
  assert.equal(checkFields({ bad: undefined }).ok, false);
  assert.equal(checkFields({ bad: NaN }).ok, false);
});

test('bridge answers always carry the call id, and a slow handler ends with a refusal', async () => {
  const handlers = {
    items: async (collection) => ({ collection, list: [] }),
    add: async (collection, fields) => ({ id: ITEM_ID, collection, fields }),
    update: async () => { throw new Error('Nope.'); },
    remove: async () => null,
    info: async () => ({ name: 'App', theme: 'light' }),
    run: async (action, note) => ({ action, note: note ?? null }),
    picture: async () => ({ base64: 'AA==', type: 'image/png' }),
    addPicture: async () => null,
    open: async (url) => url,
  };
  const reply = await answerBridgeCall({ id: 7, method: 'items', args: ['cards'] }, handlers);
  assert.deepEqual(reply, {
    __myAppEvent: true,
    type: 'reply',
    id: 7,
    ok: true,
    result: { collection: 'cards', list: [] },
  });
  const failed = await answerBridgeCall({ id: 'a', method: 'update', args: [ITEM_ID, {}] }, handlers);
  assert.equal(failed.id, 'a');
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'Nope.');
  const missing = await answerBridgeCall({ id: 2, method: 'open', args: ['x'] }, { open: async () => undefined });
  assert.equal(missing.result, null);
  assert.deepEqual(refusalReply(3, 'No.'), { __myAppEvent: true, type: 'reply', id: 3, ok: false, error: 'No.' });
  await assert.rejects(
    () => withTimeout(new Promise(() => {}), 25, 'Too slow.'),
    /Too slow/,
  );
  assert.equal(await withTimeout(Promise.resolve(5), 100, 'Too slow.'), 5);
  assert.ok(BRIDGE_CALL_TIMEOUT_MS > 0);
});
