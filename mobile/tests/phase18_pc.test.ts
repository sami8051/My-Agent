import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ApiClient, ApiError, type FetchLike } from '../src/api/client.ts';
import {
  PC_OLDER_SERVER_MESSAGE,
  THIS_PC_SUBTITLE_DEFAULT,
  chromeConnectionSummary,
  computerUseSummary,
  isOlderServerError,
  isOlderServerStatus,
  normalizeAllowedHost,
  parseChromeBrowser,
  parseChromeConnectAnswer,
  parseComputerUse,
  parseLocalFilesKeepOut,
  pcErrorMessage,
  pendingPermissions,
  permissionStatusText,
  shownPermissions,
  thisPcSubtitle,
} from '../src/lib/this-pc.ts';
import type { ChromeBrowserState, ComputerUseState } from '../src/api/types.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

// ---------------------------------------------------------------------------
// 1. Pure parsers never crash on partial or older answers
// ---------------------------------------------------------------------------

test('parseComputerUse reads a full answer and fills safe defaults for partial answers', () => {
  const full = parseComputerUse({
    available: true,
    platform: 'darwin',
    enabled: true,
    keptOut: ['com.apple.MobileSMS', 7, '', 'slack.exe'],
    permissions: { accessibility: 'granted', screen: 'denied', ready: true, sandboxed: false },
  });
  assert.deepEqual(full, {
    available: true,
    platform: 'darwin',
    enabled: true,
    keptOut: ['com.apple.MobileSMS', 'slack.exe'],
    permissions: { accessibility: 'granted', screen: 'denied', ready: true, sandboxed: false },
  });

  const partial = parseComputerUse({ available: true, permissions: { accessibility: 'weird' } });
  assert.equal(partial.available, true);
  assert.equal(partial.enabled, false);
  assert.deepEqual(partial.keptOut, []);
  assert.equal(partial.platform, '');
  assert.equal(partial.permissions.accessibility, 'unknown');
  assert.equal(partial.permissions.screen, 'unknown');
  assert.equal(partial.permissions.ready, false);

  assert.deepEqual(parseComputerUse(null), {
    available: false,
    platform: '',
    enabled: false,
    keptOut: [],
    permissions: { accessibility: 'unknown', screen: 'unknown', ready: false, sandboxed: false },
  });
  assert.equal(parseComputerUse('bad').available, false);
  assert.equal(parseComputerUse({ keptOut: 'nope' }).keptOut.length, 0);
});

test('parseChromeBrowser keeps connection fields, active tab and host lists safe', () => {
  const full = parseChromeBrowser({
    available: true,
    enabled: true,
    allowAllSites: false,
    chromeInstalled: true,
    nativeHostRegistered: true,
    connected: true,
    extensionVersion: '1.2.0',
    profileName: 'Default',
    activeTab: { tabId: 7, url: 'https://vercel.com/x', host: 'vercel.com', title: 'Vercel' },
    bridgeError: null,
    extensionError: 'old',
    allowedHosts: ['vercel.com', 3, 'github.com'],
    onceHosts: [],
  });
  assert.deepEqual(full.allowedHosts, ['vercel.com', 'github.com']);
  assert.deepEqual(full.onceHosts, []);
  assert.deepEqual(full.activeTab, { tabId: 7, url: 'https://vercel.com/x', host: 'vercel.com', title: 'Vercel' });
  assert.equal(full.connected, true);
  assert.equal(full.extensionError, 'old');
  assert.equal(full.profileName, 'Default');

  const partial = parseChromeBrowser({ available: true, connected: false, activeTab: { url: 'https://x.test' } });
  assert.equal(partial.activeTab, null);
  assert.equal(partial.extensionVersion, null);
  assert.equal(partial.allowAllSites, false);
  assert.deepEqual(partial.allowedHosts, []);

  const empty = parseChromeBrowser(undefined);
  assert.equal(empty.available, false);
  assert.equal(empty.connected, false);
  assert.equal(empty.activeTab, null);
  assert.deepEqual(empty.allowedHosts, []);

  const connected = parseChromeConnectAnswer({ available: true, enabled: true, opened: true });
  assert.equal(connected.opened, true);
  assert.equal(connected.enabled, true);
  assert.equal(parseChromeConnectAnswer(null).opened, false);
});

test('parseLocalFilesKeepOut reads paths and ignores bad entries', () => {
  assert.deepEqual(parseLocalFilesKeepOut({ available: true, paths: ['C:\\Taxes', '', 4, '/home/a/Private'] }), {
    available: true,
    paths: ['C:\\Taxes', '/home/a/Private'],
  });
  assert.deepEqual(parseLocalFilesKeepOut({ available: true }), { available: true, paths: [] });
  assert.deepEqual(parseLocalFilesKeepOut(null), { available: false, paths: [] });
  assert.deepEqual(parseLocalFilesKeepOut([]), { available: false, paths: [] });
});

// ---------------------------------------------------------------------------
// 2. Host normalization and validation
// ---------------------------------------------------------------------------

test('normalizeAllowedHost lowercases and strips a trailing dot or port', () => {
  assert.deepEqual(normalizeAllowedHost('Vercel.COM.'), { ok: true, host: 'vercel.com' });
  assert.deepEqual(normalizeAllowedHost('  GitHub.com:443  '), { ok: true, host: 'github.com' });
  assert.deepEqual(normalizeAllowedHost('8.8.8.8'), { ok: true, host: '8.8.8.8' });
});

test('normalizeAllowedHost rejects empty, schemes, paths, spaces, credentials, local and private hosts', () => {
  const bad = (input: string, pattern: RegExp) => {
    const result = normalizeAllowedHost(input);
    assert.equal(result.ok, false, `${input} must be rejected`);
    if (!result.ok) assert.match(result.error, pattern);
  };
  bad('', /Type the website address/);
  bad('   ', /Type the website address/);
  bad('https://vercel.com', /Type only the website address/);
  bad('http://vercel.com', /Type only the website address/);
  bad('javascript:alert(1)', /Type only the website address/);
  bad('vercel.com/dashboard', /no path or sign-in/);
  bad('vercel.com?q=1', /no path or sign-in/);
  bad('user@vercel.com', /no path or sign-in/);
  bad('ver cel.com', /cannot have spaces/);
  bad('localhost', /Local and private/);
  bad('app.localhost', /Local and private/);
  bad('printer.local', /Local and private/);
  bad('intranet', /full public website address/);
  bad('127.0.0.1', /Private or loopback/);
  bad('192.168.1.10', /Private or loopback/);
  bad('10.0.0.5', /Private or loopback/);
  bad('172.16.4.2', /Private or loopback/);
  bad('169.254.1.2', /Private or loopback/);
  bad('[::1]', /Private or loopback IPv6/);
  bad('bad host!', /cannot have spaces|valid website address/);
  bad('-bad.com', /valid website address/);
});

// ---------------------------------------------------------------------------
// 3. Plain-English summaries and older-server fallback
// ---------------------------------------------------------------------------

test('status summaries explain Computer use, permissions, Chrome and the Settings subtitle', () => {
  const off: ComputerUseState = {
    available: true,
    platform: 'win32',
    enabled: false,
    keptOut: [],
    permissions: { accessibility: 'granted', screen: 'not_required', ready: true, sandboxed: false },
  };
  assert.match(computerUseSummary(off), /off/);
  assert.deepEqual(shownPermissions(off), ['accessibility']);
  assert.deepEqual(pendingPermissions(off), []);

  const onMac: ComputerUseState = {
    available: true,
    platform: 'darwin',
    enabled: true,
    keptOut: [],
    permissions: { accessibility: 'granted', screen: 'denied', ready: true, sandboxed: false },
  };
  assert.deepEqual(shownPermissions(onMac), ['accessibility', 'screen']);
  assert.deepEqual(pendingPermissions(onMac), ['screen']);
  assert.match(computerUseSummary(onMac), /Screen Recording/);
  assert.equal(permissionStatusText('granted'), 'Allowed');
  assert.equal(permissionStatusText('denied'), 'Not allowed');
  assert.equal(permissionStatusText('not_required'), 'Not needed on this computer');
  assert.equal(permissionStatusText('unknown'), 'Not checked yet');
  assert.match(computerUseSummary({ ...off, available: false }), /works in My Agent on your PC/);

  const chrome: ChromeBrowserState = parseChromeBrowser({
    available: true,
    enabled: true,
    chromeInstalled: true,
    connected: true,
    profileName: 'Main',
    extensionVersion: '2.0',
  });
  assert.equal(chromeConnectionSummary(chrome), 'Connected (Main, v2.0)');
  assert.equal(chromeConnectionSummary({ ...chrome, profileName: null, extensionVersion: null }), 'Connected (Chrome)');
  assert.equal(chromeConnectionSummary({ ...chrome, connected: false, bridgeError: 'boost broken' }), 'Chrome bridge error: boost broken');
  assert.equal(chromeConnectionSummary({ ...chrome, connected: false, bridgeError: null }), 'Not connected');
  assert.equal(
    chromeConnectionSummary({ ...chrome, connected: false, bridgeError: null, chromeInstalled: false }),
    'Google Chrome not detected',
  );
  assert.equal(thisPcSubtitle(null, null), THIS_PC_SUBTITLE_DEFAULT);
  assert.equal(thisPcSubtitle(onMac, chrome), 'Computer use on · Chrome connected');
  assert.equal(thisPcSubtitle(off, { ...chrome, connected: false, enabled: false }), 'Computer use off · Chrome off');
});

test('older server 404/405 answers turn into the update notice, other errors keep their text', () => {
  assert.equal(isOlderServerStatus(404), true);
  assert.equal(isOlderServerStatus(405), true);
  assert.equal(isOlderServerStatus(400), false);
  assert.equal(isOlderServerStatus(null), false);
  assert.equal(isOlderServerError(new ApiError('http', 'Not found.', 404)), true);
  assert.equal(isOlderServerError(new ApiError('http', 'No.', 405)), true);
  assert.equal(isOlderServerError(new ApiError('http', 'Bad.', 400)), false);
  assert.equal(isOlderServerError(null), false);
  assert.equal(pcErrorMessage(new ApiError('http', 'Not found.', 404), 'fallback'), PC_OLDER_SERVER_MESSAGE);
  assert.equal(pcErrorMessage(new ApiError('http', 'Not allowed.', 405), 'fallback'), PC_OLDER_SERVER_MESSAGE);
  assert.equal(pcErrorMessage(new ApiError('http', 'Server broke.', 500), 'fallback'), 'Server broke.');
  assert.equal(pcErrorMessage(new Error(''), 'fallback'), 'fallback');
  assert.equal(pcErrorMessage(null, 'fallback'), 'fallback');
  assert.match(PC_OLDER_SERVER_MESSAGE, /Update My Agent on your PC/);
});

// ---------------------------------------------------------------------------
// 4. ApiClient: every one of the 13 method/path pairs
// ---------------------------------------------------------------------------

test('ApiClient sends the exact method, URL and body for all This PC engine calls', async () => {
  const calls: Array<{ url: string; method: string; body: unknown; auth: string | undefined }> = [];
  const fakeFetch: FetchLike = async (url, init) => {
    const headers = init.headers as Record<string, string> | undefined;
    calls.push({
      url,
      method: init.method ?? 'GET',
      body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
      auth: headers?.Authorization,
    });
    return new Response(
      JSON.stringify({
        available: true,
        enabled: true,
        keptOut: [],
        paths: [],
        allowedHosts: [],
        onceHosts: [],
        opened: false,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const client = new ApiClient(() => ({ baseUrl: 'http://pc:4310', token: 'tok' }), fakeFetch);
  const base = 'http://pc:4310';

  await client.getComputerUse();
  await client.setComputerUse(true);
  await client.requestComputerPermission('screen');
  await client.removeComputerKeepOut('slack.exe');
  await client.getChromeBrowser();
  await client.setChromeBrowser({ allowAllSites: true });
  await client.connectChromeBrowser();
  await client.disconnectChromeBrowser();
  await client.stopChromeBrowser();
  await client.allowChromeHost('vercel.com');
  await client.removeChromeHost('vercel.com');
  await client.getLocalFilesKeepOut();
  await client.removeLocalFilesKeepOut('/home/a/Taxes');

  assert.deepEqual(
    calls.map((call) => [call.method, call.url.replace(base, ''), call.body]),
    [
      ['GET', '/api/computer-use', null],
      ['PATCH', '/api/computer-use', { enabled: true }],
      ['POST', '/api/computer-use/permission', { which: 'screen' }],
      ['DELETE', '/api/computer-use/keep-out', { bundle: 'slack.exe' }],
      ['GET', '/api/chrome-browser', null],
      ['PATCH', '/api/chrome-browser', { allowAllSites: true }],
      ['POST', '/api/chrome-browser/connect', {}],
      ['POST', '/api/chrome-browser/disconnect', {}],
      ['POST', '/api/chrome-browser/stop', {}],
      ['POST', '/api/chrome-browser/allow-host', { host: 'vercel.com', mode: 'always' }],
      ['DELETE', '/api/chrome-browser/allow-host', { host: 'vercel.com' }],
      ['GET', '/api/local-files/keep-out', null],
      ['DELETE', '/api/local-files/keep-out', { path: '/home/a/Taxes' }],
    ],
  );
  assert.ok(calls.every((call) => call.auth === 'Bearer tok'));

  // A specific PATCH body and a one-time allow mode keep their exact shape.
  calls.length = 0;
  await client.setChromeBrowser({ enabled: false });
  await client.allowChromeHost('github.com', 'once');
  await client.setComputerUse(false);
  assert.deepEqual(calls[0]?.body, { enabled: false });
  assert.equal(calls[0]?.method, 'PATCH');
  assert.deepEqual(calls[1]?.body, { host: 'github.com', mode: 'once' });
  assert.deepEqual(calls[2]?.body, { enabled: false });

  // A 404 from an older PC stays an ApiError with status 404 so the screen shows the notice.
  const older = new ApiClient(
    () => ({ baseUrl: 'http://pc:4310', token: 'tok' }),
    async () => new Response(JSON.stringify({ error: 'Not found.' }), { status: 404 }),
  );
  await assert.rejects(
    () => older.getComputerUse(),
    (error: unknown) => isOlderServerError(error) && (error as ApiError).status === 404,
  );
  await assert.rejects(
    () => older.getChromeBrowser(),
    (error: unknown) => isOlderServerError(error) && (error as ApiError).status === 404,
  );
  await assert.rejects(
    () => older.getLocalFilesKeepOut(),
    (error: unknown) => isOlderServerError(error) && (error as ApiError).status === 404,
  );
});

// ---------------------------------------------------------------------------
// 5. Screen and Settings source checks
// ---------------------------------------------------------------------------

test('This PC screen keeps safety rules: Alert confirmations, Stop buttons, validation, no KeyboardAvoider in Sheet', () => {
  const screen = read('../src/app/this-pc.tsx');
  const settings = read('../src/app/settings.tsx');

  assert.match(screen, /RequireSession/);
  assert.match(screen, /SafeAreaView/);
  assert.match(screen, /<ScreenHeader title="This PC"/);
  assert.match(screen, /RefreshControl/);
  assert.match(screen, /SkeletonRows/);
  assert.match(screen, /ErrorState/);

  // Confirmations before removing a kept-out app or folder.
  assert.match(screen, /confirmRemoveKeptOutApp/);
  assert.match(screen, /confirmRemoveFolder/);
  assert.match(screen, /alert\(\s*'Let My Agent use this app again\?'/);
  assert.match(screen, /alert\(\s*'Let My Agent into this folder again\?'/);
  assert.match(screen, /style: 'cancel'/);
  assert.match(screen, /style: 'destructive'/);
  assert.ok(screen.includes('api.removeComputerKeepOut(bundle)'));
  assert.ok(screen.includes('removeLocalFilesKeepOut(folder)'));

  // Stop controls and Chrome connect/disconnect.
  assert.match(screen, /label="Stop now"/);
  assert.match(screen, /api\.setComputerUse\(false\)/);
  assert.match(screen, /label="Stop"/);
  assert.ok(screen.includes('api.stopChromeBrowser()'));
  assert.ok(screen.includes('api.connectChromeBrowser()'));
  assert.ok(screen.includes('api.disconnectChromeBrowser()'));
  assert.ok(screen.includes('api.requestComputerPermission(which)'));

  // Allowed-host input is validated before the call.
  assert.match(screen, /normalizeAllowedHost\(hostInput\)/);
  assert.ok(screen.includes('api.allowChromeHost(checked.host'));
  assert.ok(screen.indexOf('normalizeAllowedHost(hostInput)') < screen.indexOf('api.allowChromeHost(checked.host'));

  // KeyboardAvoider is never inside a Sheet.
  const sheetBlocks = screen.match(/<Sheet[\s\S]*?<\/Sheet>/g) ?? [];
  for (const block of sheetBlocks) assert.equal(block.includes('KeyboardAvoider'), false);
  assert.equal(thisPcNoKeyboardAvoiderInSheet(screen), true);
  assert.equal(settings.includes('KeyboardAvoider'), false, 'Settings has no KeyboardAvoider');

  // Settings has the This PC link and subtitle.
  assert.match(settings, /router\.push\('\/this-pc'\)/);
  assert.match(settings, /<Heading>This PC<\/Heading>/);
  assert.match(settings, /thisPcLine/);
  assert.match(read('../src/lib/this-pc.ts'), /Control Computer use, Chrome and kept-out folders on your PC/);
});

function thisPcNoKeyboardAvoiderInSheet(source: string): boolean {
  const open = source.indexOf('<Sheet');
  if (open < 0) return true;
  const close = source.indexOf('</Sheet>', open);
  return !source.slice(open, close).includes('KeyboardAvoider');
}

test('mock server answers all This PC endpoints for the emulator visual test', () => {
  const mock = read('../dev/mock-server.mjs');
  for (const route of [
    '/api/computer-use',
    '/api/computer-use/permission',
    '/api/computer-use/keep-out',
    '/api/chrome-browser',
    '/api/chrome-browser/connect',
    '/api/chrome-browser/disconnect',
    '/api/chrome-browser/stop',
    '/api/chrome-browser/allow-host',
    '/api/local-files/keep-out',
  ]) {
    assert.ok(mock.includes(route), `mock server handles ${route}`);
  }
});
