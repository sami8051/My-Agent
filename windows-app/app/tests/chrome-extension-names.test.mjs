// TASK-2K items 5-9: the Chrome extension source matches the app bridge,
// has icons and our mark in the popup, reads lastError on disconnect, never
// writes the real registry in tests, and the app warns when Chrome runs an
// older extension version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nodDir } from './helpers.mjs';

const extension = join(nodDir(), 'extension', 'chrome');
const bridgePath = join(nodDir(), 'desktop', 'main', 'chrome-extension.mjs');
const manifest = JSON.parse(readFileSync(join(extension, 'manifest.json'), 'utf8'));

function extensionIdFromKey(key) {
  return createHash('sha256')
    .update(Buffer.from(key, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/./g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
}

function pngSize(file) {
  const bytes = readFileSync(file);
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${file} is not a PNG`);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test('extension host name and id match the app bridge', async () => {
  const { CHROME_NATIVE_HOST_NAME, DEFAULT_EXTENSION_ID } = await import(pathToFileURL(bridgePath).href);
  const background = readFileSync(join(extension, 'background.js'), 'utf8');
  const host = /const HOST_NAME = '([^']+)'/.exec(background)?.[1];
  assert.equal(host, CHROME_NATIVE_HOST_NAME, 'background.js host name differs from the app');
  assert.equal(host, 'app.myagent.chrome');
  assert.equal(
    extensionIdFromKey(manifest.key),
    DEFAULT_EXTENSION_ID,
    'manifest key gives a different extension id than the app expects',
  );
});

test('the extension has 16, 32, 48 and 128 px icons in icons and action.default_icon, and the popup shows the mark', () => {
  for (const size of ['16', '32', '48', '128']) {
    for (const place of [manifest.icons, manifest.action?.default_icon]) {
      assert.equal(place?.[size], `icons/icon${size}.png`, `manifest icon ${size}`);
      const file = join(extension, place[size]);
      assert.equal(existsSync(file), true, `missing ${file}`);
      const measured = pngSize(file);
      assert.equal(measured.width, Number(size), `icon${size} width`);
      assert.equal(measured.height, Number(size), `icon${size} height`);
    }
  }
  const html = readFileSync(join(extension, 'popup.html'), 'utf8');
  assert.match(html, /<img[^>]+src="icons\/icon(?:32|48)\.png"[^>]+alt="My Agent"/, 'popup shows the mark');
});

test('the extension reads runtime.lastError on disconnect and the popup speaks plainly', () => {
  const background = readFileSync(join(extension, 'background.js'), 'utf8');
  const listener = background.slice(background.indexOf('port.onDisconnect.addListener'));
  assert.match(listener.slice(0, 400), /chrome\.runtime\.lastError/, 'onDisconnect reads lastError');
  const popup = readFileSync(join(extension, 'popup.js'), 'utf8');
  assert.match(popup, /Open My Agent on this PC/);
});

test('tests never write the Chrome native messaging registry', async () => {
  const { shouldWriteWindowsRegistry } = await import(pathToFileURL(bridgePath).href);
  assert.equal(shouldWriteWindowsRegistry({ writeWindowsRegistry: false }, {}), false);
  assert.equal(shouldWriteWindowsRegistry({}, { MY_AGENT_TEST_NO_REGISTRY: '1' }), false);
  assert.equal(shouldWriteWindowsRegistry({ testProfile: true }, {}), false);
  assert.equal(shouldWriteWindowsRegistry({}, {}), true);
  const main = readFileSync(join(nodDir(), 'desktop', 'main', 'main.mjs'), 'utf8');
  assert.match(main, /writeWindowsRegistry: false/, 'main turns the registry write off for test profiles');
  assert.match(main, /testProfile: testInstall/, 'main tells the bridge about the test profile');
});

test('the extension version is raised and an older connected version asks for a reload', async () => {
  const { extensionNeedsReload, compareExtensionVersions } = await import(
    pathToFileURL(join(nodDir(), 'src', 'web', 'lib', 'extension-version.ts')).href
  );
  assert.ok(
    compareExtensionVersions(manifest.version, '0.1.1') >= 0,
    `manifest version ${manifest.version} is older than 0.1.1`,
  );
  assert.equal(compareExtensionVersions('0.1.0', '0.1.1') < 0, true);
  assert.equal(extensionNeedsReload('0.1.0', '0.1.1'), true);
  assert.equal(extensionNeedsReload('0.1.1', '0.1.1'), false);
  assert.equal(extensionNeedsReload('0.2.0', '0.1.1'), false);
  assert.equal(extensionNeedsReload(null, '0.1.1'), false);
  const ui = readFileSync(
    join(nodDir(), 'src', 'web', 'components', 'chrome-browser-settings.tsx'),
    'utf8',
  );
  assert.match(ui, /Reload the extension in Chrome/);
  const bridge = readFileSync(bridgePath, 'utf8');
  assert.match(bridge, /extensionLatestVersion/);
});
