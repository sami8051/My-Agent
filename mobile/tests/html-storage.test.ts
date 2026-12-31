import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

import {
  MAX_HTML_STORAGE_BYTES,
  applyHtmlStorageChange,
  createHtmlStorageSession,
  createHtmlStorageWriter,
  htmlStorageByteLength,
  type HtmlStorageMap,
} from '../src/lib/html-storage.ts';
import {
  buildPageDocument,
  buildStorageScript,
  scriptHash,
  type PageTheme,
} from '../src/lib/my-apps-host.ts';
import {
  answerBridgeCall,
  parseBridgeMessage,
  type BridgeHandlers,
} from '../src/lib/my-apps-bridge.ts';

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

interface PageRun {
  calls: Array<{ id: number; method: string; args: unknown[] }>;
  result: Record<string, unknown>;
}

function runScript(script: string, extra: string): PageRun {
  const calls: Array<{ id: number; method: string; args: unknown[] }> = [];
  let seq = 0;
  const sandbox: Record<string, unknown> = {
    Promise,
    Object,
    Array,
    String,
    Number,
    isFinite,
    Math,
    JSON,
    Error,
    DOMException,
    __myAppInvoke(method: string, args: unknown[]) {
      seq += 1;
      calls.push({ id: seq, method, args });
      return Promise.resolve(null);
    },
    addEventListener() {},
    parent: { postMessage() {} },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox);
  vm.runInContext(extra, sandbox);
  return { calls, result: (sandbox.__result ?? {}) as Record<string, unknown> };
}

async function feedCalls(
  calls: Array<{ id: number; method: string; args: unknown[] }>,
  handlers: Partial<BridgeHandlers>,
): Promise<Array<{ ok: boolean; error?: string }>> {
  const full = handlers as BridgeHandlers;
  const answers: Array<{ ok: boolean; error?: string }> = [];
  for (const call of calls) {
    const parsed = parseBridgeMessage(
      JSON.stringify({ __myApp: true, id: call.id, method: call.method, args: call.args }),
    );
    assert.equal(parsed.ok, true, `${call.method} should pass the bridge check`);
    if (!parsed.ok) continue;
    const reply = await answerBridgeCall(parsed.call, full);
    answers.push({ ok: reply.ok, error: reply.error });
  }
  return answers;
}

test('the storage script is in the page prefix before the page scripts and its hash is allowed', () => {
  const html = '<!doctype html><html><body><script>window.pageRan = true;</script></body></html>';
  const stored = { groceries: 'milk <&> "bread"' };
  const page = buildPageDocument(html, theme, 'light', { localStorage: stored });
  const storageAt = page.document.indexOf('__myHtmlStorage');
  const pageAt = page.document.indexOf('window.pageRan = true');
  assert.ok(storageAt > 0, 'the storage script is present');
  assert.ok(pageAt > 0 && storageAt < pageAt, 'storage comes before the page script');
  const src = scriptSrcOf(cspOf(page.document));
  assert.ok(src.includes(`'${scriptHash(page.storageScript ?? '')}'`), 'the storage script hash is in the CSP');
  assert.ok(page.document.includes('milk'), 'stored values are injected');
  assert.equal(page.document.includes('milk <&>'), false, 'injected values are escaped');
  assert.equal(src.includes('unsafe-inline'), false);
  const plain = buildPageDocument(html, theme);
  assert.equal(plain.storageScript, undefined, 'My apps pages get no storage script');
  assert.equal((scriptSrcOf(cspOf(plain.document)).match(/'sha256-/g) ?? []).length, 3);
  const noScript = buildPageDocument('<p>Hi</p>', theme);
  assert.equal((scriptSrcOf(cspOf(noScript.document)).match(/'sha256-/g) ?? []).length, 2);
});

test('a page stores values, the phone keeps them, and a reloaded page reads them back', async () => {
  const saved: HtmlStorageMap[] = [];
  const session = createHtmlStorageSession({
    artifactId: 'file-a',
    initial: {},
    save: (map) => {
      saved.push({ ...map });
    },
  });
  const pageOne = [
    "localStorage.setItem('groceries', 'milk, bread');",
    "localStorage.notes = 'call the shop';",
    "sessionStorage.setItem('temporary', 'only memory');",
    "localStorage.removeItem('remove-me');",
    "localStorage.setItem('remove-me', 'x');",
    "localStorage.removeItem('remove-me');",
    "window.__result = {",
    "  groceries: localStorage.getItem('groceries'),",
    "  notes: localStorage.notes,",
    "  length: localStorage.length,",
    "  key0: localStorage.key(0),",
    "  temporary: sessionStorage.getItem('temporary'),",
    "  missing: localStorage.getItem('remove-me'),",
    "};",
  ].join('\n');
  const runOne = runScript(buildStorageScript({}), pageOne);
  assert.equal(runOne.result.groceries, 'milk, bread');
  assert.equal(runOne.result.notes, 'call the shop');
  assert.equal(runOne.result.length, 2);
  assert.equal(runOne.result.temporary, 'only memory');
  assert.equal(runOne.result.missing, null);
  assert.ok(runOne.result.key0 === 'groceries' || runOne.result.key0 === 'notes');
  const answers = await feedCalls(runOne.calls, session.handlers as Partial<BridgeHandlers>);
  assert.equal(answers.every((answer) => answer.ok), true, JSON.stringify(answers));
  assert.deepEqual(session.current(), { groceries: 'milk, bread', notes: 'call the shop' });
  await session.flush();
  assert.deepEqual(saved.at(-1), { groceries: 'milk, bread', notes: 'call the shop' });

  // Reload: a new page document starts with what the phone saved.
  const reloaded = buildStorageScript(saved.at(-1) ?? {});
  const pageTwo = [
    "window.__result = {",
    "  groceries: localStorage.getItem('groceries'),",
    "  notes: localStorage.notes,",
    "  length: localStorage.length,",
    "  temporary: sessionStorage.getItem('temporary'),",
    "};",
  ].join('\n');
  const runTwo = runScript(reloaded, pageTwo);
  assert.equal(runTwo.result.groceries, 'milk, bread');
  assert.equal(runTwo.result.notes, 'call the shop');
  assert.equal(runTwo.result.length, 2);
  assert.equal(runTwo.result.temporary, null, 'sessionStorage lives in memory only');
});

test('a page that writes too much gets a quota error and keeps the old values', async () => {
  const session = createHtmlStorageSession({ artifactId: 'file-a', initial: {}, save: () => undefined });
  const page = [
    "var quota = null;",
    "try { localStorage.setItem('big', 'x'.repeat(1048576 + 10)); } catch (e) { quota = e; }",
    "var kept = localStorage.getItem('big');",
    "var small = localStorage.setItem('small', 'ok');",
    "window.__result = {",
    "  quotaName: quota && quota.name,",
    "  kept: kept,",
    "  small: localStorage.getItem('small'),",
    "  length: localStorage.length,",
    "};",
  ].join('\n');
  const run = runScript(buildStorageScript({ kept: 'value' }), page);
  assert.equal(run.result.quotaName, 'QuotaExceededError');
  assert.equal(run.result.kept, null);
  assert.equal(run.result.small, 'ok');
  assert.equal(run.result.length, 2);
  // The bridge also refuses a value over the limit when it arrives at the phone.
  const parsed = parseBridgeMessage(
    JSON.stringify({ __myApp: true, id: 1, method: 'storageSet', args: ['big', 'x'.repeat(140000)] }),
  );
  assert.equal(parsed.drop, true, 'a huge single bridge message is dropped as before');
  const chunks = createHtmlStorageSession({ artifactId: 'file-a', initial: {}, save: () => undefined });
  const tooBig = parseBridgeMessage(
    JSON.stringify({ __myApp: true, id: 2, method: 'storageBegin', args: ['big', 'tok-1'] }),
  );
  assert.equal(tooBig.ok, true);
  if (!tooBig.ok) return;
  assert.equal((await answerBridgeCall(tooBig.call, chunks.handlers as Partial<BridgeHandlers>)).ok, true);
  let lastReplyOk = true;
  for (let i = 0; i < 15; i += 1) {
    const chunk = parseBridgeMessage(
      JSON.stringify({ __myApp: true, id: 100 + i, method: 'storageChunk', args: ['tok-1', 'x'.repeat(90000)] }),
    );
    if (!chunk.ok) {
      lastReplyOk = false;
      break;
    }
    const reply = await answerBridgeCall(chunk.call, chunks.handlers as Partial<BridgeHandlers>);
    if (!reply.ok) {
      lastReplyOk = false;
      break;
    }
  }
  assert.equal(lastReplyOk, false, 'the phone refuses a chunked value over 1 MB');
  assert.deepEqual(chunks.current(), {});
  assert.equal(applyHtmlStorageChange({}, { op: 'set', key: 'big', value: 'x'.repeat(MAX_HTML_STORAGE_BYTES) }).ok, false);
  assert.equal(htmlStorageByteLength({ a: '1234' }), 5);
});

test('a page that sends a foreign id is refused, and values stay with the open file', async () => {
  const fileA = createHtmlStorageSession({
    artifactId: 'file-a',
    initial: { secret: 'A only' },
    save: () => undefined,
  });
  const fileB = createHtmlStorageSession({
    artifactId: 'file-b',
    initial: {},
    save: () => undefined,
  });
  // A forged call that puts another file's id in the arguments is refused.
  for (const raw of [
    JSON.stringify({ __myApp: true, id: 1, method: 'storageSet', args: ['file-b', 'k', 'v'] }),
    JSON.stringify({ __myApp: true, id: 2, method: 'storageRemove', args: ['file-b', 'k'] }),
    JSON.stringify({ __myApp: true, id: 3, method: 'storageClear', args: ['file-b'] }),
    JSON.stringify({ __myApp: true, id: 4, method: 'storageBegin', args: ['k', 'file-b', 'tok'] }),
    JSON.stringify({ __myApp: true, id: 5, method: 'storageChunk', args: ['tok', 'data', 'file-b'] }),
    JSON.stringify({ __myApp: true, id: 6, method: 'storageEnd', args: ['tok', 'file-b'] }),
  ]) {
    const parsed = parseBridgeMessage(raw);
    assert.equal(parsed.ok, false, raw);
  }
  // The same key set through file B does not touch file A, and file A starts with only its own values.
  const setForB = parseBridgeMessage(
    JSON.stringify({ __myApp: true, id: 7, method: 'storageSet', args: ['k', 'v'] }),
  );
  assert.equal(setForB.ok, true);
  if (!setForB.ok) return;
  assert.equal((await answerBridgeCall(setForB.call, fileB.handlers as Partial<BridgeHandlers>)).ok, true);
  assert.deepEqual(fileA.current(), { secret: 'A only' });
  assert.deepEqual(fileB.current(), { k: 'v' });
  // The page for file B never sees file A's stored value.
  const pageB = buildStorageScript(fileB.current());
  const run = runScript(
    pageB,
    "window.__result = { secret: localStorage.getItem('secret'), k: localStorage.k };",
  );
  assert.equal(run.result.secret, null);
  assert.equal(run.result.k, 'v');
  assert.equal(fileA.artifactId, 'file-a');
  assert.equal(fileB.artifactId, 'file-b');
});

test('a large value goes through the bridge in chunks and arrives whole', async () => {
  const session = createHtmlStorageSession({ artifactId: 'file-a', initial: {}, save: () => undefined });
  const value = 'سلام '.repeat(9000); // > 30 KB of UTF-8
  const page = [
    `localStorage.setItem('long', ${JSON.stringify(value)});`,
    'window.__result = { length: localStorage.getItem("long").length };',
  ].join('\n');
  const run = runScript(buildStorageScript({}), page);
  assert.ok(run.calls.length > 1, 'a large value uses the chunked bridge calls');
  assert.equal(run.calls[0]?.method, 'storageBegin');
  assert.equal(run.calls.at(-1)?.method, 'storageEnd');
  const answers = await feedCalls(run.calls, session.handlers as Partial<BridgeHandlers>);
  assert.equal(answers.every((answer) => answer.ok), true, JSON.stringify(answers));
  assert.equal(session.current().long, value);
  assert.equal(run.result.length, value.length);
});

test('the phone writes at most twice a second and writes at once when the page is left', async () => {
  let time = 0;
  const timers: Array<{ at: number; callback: () => void; cancelled: boolean }> = [];
  const saves: Array<{ at: number; map: HtmlStorageMap }> = [];
  const writer = createHtmlStorageWriter({
    save: (map) => {
      saves.push({ at: time, map: { ...map } });
    },
    now: () => time,
    setTimer: (callback, ms) => {
      const timer = { at: time + ms, callback, cancelled: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => {
      (handle as { cancelled: boolean }).cancelled = true;
    },
  });
  const advance = (ms: number) => {
    time += ms;
    for (const timer of timers) {
      if (!timer.cancelled && timer.at <= time) {
        timer.cancelled = true;
        timer.callback();
      }
    }
  };
  writer.update({ a: '1' });
  await writer.flush();
  assert.equal(saves.length, 1);
  advance(100);
  writer.update({ a: '2' });
  advance(100);
  writer.update({ a: '3' });
  advance(100);
  writer.update({ a: '4' });
  assert.ok(saves.length <= 2, 'never more than two writes in one second');
  advance(250);
  assert.equal(saves.length, 2, 'the throttled write went out');
  assert.deepEqual(saves.at(-1)?.map, { a: '4' });
  advance(50);
  writer.update({ a: '5' });
  advance(30);
  await writer.flush();
  assert.equal(saves.length, 3, 'leaving the page writes the latest values at once');
  assert.deepEqual(saves.at(-1)?.map, { a: '5' });
  assert.equal(saves.at(-1)?.at, 630);
});
