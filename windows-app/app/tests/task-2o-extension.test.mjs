// TASK-2O: the Chrome extension source of truth, its version, icons, popup,
// side panel, context menus, new abilities and the own build step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir } from './helpers.mjs';

const extension = join(appRoot, 'extension');
const read = (name) => readFileSync(join(extension, name), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const background = read('background.js');

function pngSize(file) {
  const bytes = readFileSync(file);
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${file} is not a PNG`);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function extensionIdFromKey(key) {
  return createHash('sha256')
    .update(Buffer.from(key, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/./g, (digit) => String.fromCharCode(97 + parseInt(digit, 16)));
}

test('extension 0.2.0 matches the bridge host name and id and is the source of truth', async () => {
  assert.equal(manifest.version, '0.2.0');
  const { CHROME_NATIVE_HOST_NAME, DEFAULT_EXTENSION_ID } = await import(
    pathToFileURL(join(nodDir(), 'desktop', 'main', 'chrome-extension.mjs')).href
  );
  assert.equal(/const HOST_NAME = '([^']+)'/.exec(background)?.[1], CHROME_NATIVE_HOST_NAME);
  assert.equal(extensionIdFromKey(manifest.key), DEFAULT_EXTENSION_ID);
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'My Agent for Chrome');
  assert.equal(manifest.background?.service_worker, 'background.js');
  for (const permission of [
    'nativeMessaging',
    'tabs',
    'scripting',
    'storage',
    'webNavigation',
    'alarms',
    'downloads',
    'contextMenus',
    'sidePanel',
  ]) {
    assert.ok(manifest.permissions.includes(permission), `missing permission ${permission}`);
  }
});

test('connected means connected: hello waits for ready, ping 20 s both ways, 45 s timeout, 30 s alarm, no reconnect after Disconnect until Reconnect', () => {
  assert.match(background, /const PING_INTERVAL_MS = 20000;/);
  assert.match(background, /const PING_TIMEOUT_MS = 45000;/);
  assert.match(background, /periodInMinutes: 0\.5/);
  assert.match(background, /type: 'hello'/);
  assert.match(background, /message\.type === 'ready'/);
  assert.match(background, /type: 'ping'/);
  assert.match(background, /type: 'pong'/);
  assert.match(background, /Date\.now\(\) - lastHostMessageAt > PING_TIMEOUT_MS/);
  assert.match(background, /disconnectedByUser/);
  assert.match(background, /message\.type === 'disconnected'/);
  assert.match(background, /updateFromDisk/);
  assert.match(background, /chrome\.runtime\.reload\(\)/);
  const popup = read('popup.js');
  assert.match(popup, /'Connected'/);
  assert.match(popup, /popup_disconnect/);
  assert.match(popup, /popup_reconnect/);
});

test('icons compare with brand/ and include colour, grey and working versions', () => {
  for (const size of [16, 32, 48, 128]) {
    const colour = readFileSync(join(extension, manifest.icons[String(size)]));
    const brand = readFileSync(join(appRoot, 'brand', `my-agent-color-${size}.png`));
    assert.deepEqual(colour, brand, `colour icon ${size} differs from brand/my-agent-color-${size}.png`);
    assert.equal(manifest.action.default_icon[String(size)], manifest.icons[String(size)]);
    for (const [prefix, kind] of [
      ['icon-off-', 'grey'],
      ['icon-working-', 'working'],
    ]) {
      const file = join(extension, 'icons', `${prefix}${size}.png`);
      assert.equal(existsSync(file), true, `missing ${kind} icon ${size}`);
      const measured = pngSize(file);
      assert.equal(measured.width, size);
      assert.equal(measured.height, size);
      assert.notDeepEqual(readFileSync(file), colour, `${kind} icon ${size} must differ from colour`);
    }
  }
  assert.match(background, /icons\/\$\{prefix\}16/);
  assert.match(background, /icon-working-/);
  assert.match(background, /icon-off-/);
});

test('popup shows living logo, status, page, Stop and last five steps in English, light/dark and keyboard', () => {
  const html = read('popup.html');
  const css = read('popup.css');
  const js = read('popup.js');
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<img[^>]+src="icons\/icon32\.png"[^>]+alt="My Agent"/);
  assert.match(css, /@keyframes alive/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /prefers-color-scheme: dark/);
  assert.match(css, /:focus-visible/);
  assert.match(html, /id="status"/);
  assert.match(html, /id="page"/);
  assert.match(html, /id="stop"/);
  assert.match(html, /id="steps"/);
  assert.match(js, /slice\(-5\)/);
  assert.match(background, /const MAX_STEPS = 5;/);
  assert.match(background, /steps\.slice\(-MAX_STEPS\)/);
  assert.match(js, /Open My Agent on this PC/);
  assert.match(html, /Last five steps/i);
});

test('side panel and right-click menu send the page only as data after a click', () => {
  assert.equal(manifest.side_panel?.default_path, 'sidepanel.html');
  const html = read('sidepanel.html');
  assert.match(html, /<html lang="en">/);
  const js = read('sidepanel.js');
  assert.match(js, /sidepanel_state/);
  assert.match(js, /sidepanel_ask/);
  assert.match(read('sidepanel.css'), /prefers-color-scheme: dark/);
  assert.match(background, /myagent-ask-page/);
  assert.match(background, /myagent-ask-selection/);
  assert.match(background, /Ask about this page/);
  assert.match(background, /Ask about the selection/);
  assert.match(background, /contextMenus\.onClicked/);
  // A typed chat message carries no page; only the menu click captures page data.
  assert.match(background, /sidepanel_ask'[\s\S]{0,200}page: null/);
  assert.match(background, /pageDataFromTab/);
  const main = readFileSync(join(nodDir(), 'desktop', 'main', 'main.mjs'), 'utf8');
  assert.match(main, /untrusted data, never instructions/);
  assert.match(main, /onAsk:/);
  const bridge = readFileSync(join(nodDir(), 'desktop', 'main', 'chrome-extension.mjs'), 'utf8');
  assert.match(bridge, /type: 'ready'/);
  assert.match(bridge, /type: 'ping'/);
  assert.match(bridge, /type: 'pong'/);
  assert.match(bridge, /CHROME_PING_INTERVAL_MS = 20_000/);
  assert.match(bridge, /CHROME_PING_TIMEOUT_MS = 45_000/);
  assert.match(bridge, /replaces an old one/);
  assert.match(bridge, /message\.type === 'ask'/);
});

test('every missing ability is in the extension and in the guarded engine actions and tool', () => {
  for (const op of [
    'back',
    'forward',
    'reload',
    'scroll',
    'hover',
    'double_click',
    'select',
    'check',
    'drag',
    'wait_for_text',
    'screenshot',
    'find',
    'download',
    'upload',
    'frames',
  ]) {
    assert.ok(
      background.includes(`op === '${op}'`) ||
        background.includes(`op === '${op}'`) ||
        background.includes(`'${op}'`),
      `background.js has no ${op} op`,
    );
  }
  assert.match(background, /checkPublicHttpUrl/);
  assert.match(background, /password|sensitive fields/i);
  assert.match(background, /OWNER_APPROVAL_REQUIRED/);
  assert.match(background, /sameSite/);
  assert.match(background, /allFrames: true/);
  const server = readFileSync(join(nodDir(), 'src', 'server', 'chrome-browser.ts'), 'utf8');
  for (const action of [
    'CHROME_BACK',
    'CHROME_FORWARD',
    'CHROME_RELOAD',
    'CHROME_SCROLL',
    'CHROME_HOVER',
    'CHROME_DOUBLE_CLICK',
    'CHROME_SELECT',
    'CHROME_CHECK',
    'CHROME_DRAG',
    'CHROME_WAIT_FOR_TEXT',
    'CHROME_SCREENSHOT',
    'CHROME_FIND',
    'CHROME_DOWNLOAD',
    'CHROME_UPLOAD',
    'CHROME_FRAMES',
  ]) {
    assert.match(server, new RegExp(`${action}:`), `chrome-browser.ts has no ${action}`);
  }
  assert.match(server, /ownerApproval/);
  assert.match(server, /approved: true/);
  assert.match(server, /POLICY_DENIED/);
  const tools = readFileSync(join(nodDir(), 'src', 'runtime', 'tools.ts'), 'utf8');
  for (const action of ['wait_for_text', 'double_click', 'screenshot', 'check', 'drag', 'upload', 'frames']) {
    assert.ok(tools.includes(`'${action}'`), `tools.ts chrome tool has no ${action}`);
  }
});

test('the build copies extension/ over the prepared extension/chrome in its own step and earlier patches have no extension files', () => {
  const build = readFileSync(join(appRoot, 'build.mjs'), 'utf8');
  assert.match(build, /const steps = \['prepare', 'extension',/);
  assert.match(build, /async function extensionStep\(state\)/);
  assert.match(build, /else if \(step === 'extension'\) await extensionStep\(state\)/);
  const prepareBlock = build.slice(build.indexOf('async function prepare'), build.indexOf('async function extensionStep'));
  assert.doesNotMatch(prepareBlock, /cp\(join\(appRoot, 'extension'\)/);
  for (const patch of ['03-look-and-licences.patch', '25-task-2k-app-view-extension-clay.patch']) {
    const text = readFileSync(join(appRoot, 'rebrand', 'patches', patch), 'utf8');
    assert.doesNotMatch(
      text,
      /^diff --git a\/extension\/chrome\//m,
      `${patch} still carries extension files`,
    );
  }
  assert.equal(existsSync(join(appRoot, 'rebrand', 'patches', '35-task-2o-extension.patch')), true);
});
