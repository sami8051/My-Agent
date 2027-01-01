// TASK-2R: Quick bar on Windows (global shortcut + "Look at my screen" with
// crop and explicit Send). Tests the pure config/validation module, the local
// HTML page CSP, and the main/preload/Settings wiring in the prepared app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import nodeOs from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir } from './helpers.mjs';

const quickBarModule = pathToFileURL(path.join(appRoot, 'app', 'quick-bar.mjs')).href;
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(nodeOs.tmpdir(), prefix));
}

function cleanup(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {
    // A Windows handle can stay open for a moment.
  }
}

test('validateShortcut accepts valid accelerators and rejects bare or dangerous keys', async () => {
  const { validateShortcut, DEFAULT_SHORTCUT, DEFAULT_SHORTCUT_LABEL } = await import(
    quickBarModule
  );
  assert.equal(DEFAULT_SHORTCUT, 'CommandOrControl+Alt+Space');
  assert.equal(DEFAULT_SHORTCUT_LABEL, 'Ctrl+Alt+Space');

  const standard = validateShortcut('CommandOrControl+Alt+Space');
  assert.equal(standard.ok, true, JSON.stringify(standard));
  assert.equal(standard.shortcut, 'CommandOrControl+Alt+Space');
  assert.equal(standard.label, 'Ctrl+Alt+Space');

  const shifted = validateShortcut('CommandOrControl+Shift+K');
  assert.equal(shifted.ok, true, JSON.stringify(shifted));
  assert.equal(shifted.shortcut, 'CommandOrControl+Shift+K');
  assert.equal(shifted.label, 'Ctrl+Shift+K');

  const lower = validateShortcut('  ctrl+alt+space  ');
  assert.equal(lower.ok, true, JSON.stringify(lower));
  assert.equal(lower.shortcut, 'Ctrl+Alt+Space');
  assert.equal(lower.label, 'Ctrl+Alt+Space');

  const digit = validateShortcut('Alt+Shift+7');
  assert.equal(digit.ok, true, JSON.stringify(digit));
  assert.equal(digit.label, 'Alt+Shift+7');

  const functionKey = validateShortcut('Ctrl+F12');
  assert.equal(functionKey.ok, true, JSON.stringify(functionKey));
  assert.equal(functionKey.shortcut, 'Ctrl+F12');

  const superKey = validateShortcut('Super+Space');
  assert.equal(superKey.ok, true, JSON.stringify(superKey));
  assert.equal(superKey.label, 'Win+Space');

  for (const bad of [
    '',
    '   ',
    'Space',
    'Enter',
    'Escape',
    'Esc',
    'Tab',
    'Backspace',
    'Delete',
    'K',
    'Ctrl',
    'Ctrl+Alt',
    'Ctrl+Alt+',
    'Ctrl++Space',
    '+Space',
    'Ctrl+Alt+Shift',
    'Ctrl+Ctrl+Space',
    'Ctrl+Alt+Enter',
    'Ctrl+Alt+Escape',
    'Ctrl+Alt+Tab',
    'Ctrl+Alt+Backspace',
    'Ctrl+Alt+Shift+NotAKey',
    'Space+Ctrl',
    'Ctrl+Alt+Space+Extra',
    'Ctrl + Alt + Space',
    'Ctrl+Alt+\u0000',
    'Ctrl+Alt+A\u007f',
    null,
    42,
    { shortcut: 'Ctrl+Alt+Space' },
  ]) {
    const answer = validateShortcut(bad);
    assert.equal(answer.ok, false, `expected rejection for ${JSON.stringify(bad)}`);
    assert.equal(typeof answer.message, 'string');
    assert.ok(answer.message.length > 0);
  }
});

test('readQuickBarConfig and saveQuickBarConfig round-trip with defaults', async () => {
  const { readQuickBarConfig, saveQuickBarConfig, DEFAULT_SHORTCUT } = await import(
    quickBarModule
  );
  const base = tempDir('myagent-qb-config-');
  try {
    const configPath = path.join(base, 'profile', 'quick-bar-config.json');
    assert.deepEqual(readQuickBarConfig(configPath), {
      enabled: true,
      shortcut: DEFAULT_SHORTCUT,
    });
    assert.deepEqual(readQuickBarConfig(''), { enabled: true, shortcut: DEFAULT_SHORTCUT });

    const saved = saveQuickBarConfig(configPath, {
      enabled: false,
      shortcut: 'CommandOrControl+Shift+K',
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(saved.config, {
      enabled: false,
      shortcut: 'CommandOrControl+Shift+K',
    });
    assert.deepEqual(readQuickBarConfig(configPath), {
      enabled: false,
      shortcut: 'CommandOrControl+Shift+K',
    });
    assert.equal(
      fs.readdirSync(path.dirname(configPath)).filter((name) => name.endsWith('.tmp')).length,
      0,
      'no temporary file may stay after saving',
    );

    const partial = saveQuickBarConfig(configPath, { enabled: true });
    assert.equal(partial.ok, true);
    assert.deepEqual(partial.config, {
      enabled: true,
      shortcut: 'CommandOrControl+Shift+K',
    });
    const normalized = saveQuickBarConfig(configPath, { shortcut: ' ctrl+shift+j ' });
    assert.equal(normalized.ok, true);
    assert.equal(normalized.config.shortcut, 'Ctrl+Shift+J');

    assert.equal(saveQuickBarConfig(configPath, { shortcut: 'Space' }).ok, false);
    assert.equal(saveQuickBarConfig(configPath, { enabled: 'yes' }).ok, false);
    assert.equal(saveQuickBarConfig(configPath, { extra: true }).ok, false);
    assert.equal(saveQuickBarConfig(configPath, null).ok, false);
    assert.equal(saveQuickBarConfig('', { enabled: true }).ok, false);
    // A refused patch must not change the file.
    assert.deepEqual(readQuickBarConfig(configPath), {
      enabled: true,
      shortcut: 'Ctrl+Shift+J',
    });

    // A broken file falls back to defaults instead of throwing.
    fs.writeFileSync(configPath, '{not json');
    assert.deepEqual(readQuickBarConfig(configPath), {
      enabled: true,
      shortcut: DEFAULT_SHORTCUT,
    });
    fs.writeFileSync(
      configPath,
      JSON.stringify({ enabled: false, shortcut: 'Enter', extra: 'ignored' }),
    );
    assert.deepEqual(readQuickBarConfig(configPath), {
      enabled: false,
      shortcut: DEFAULT_SHORTCUT,
    });
  } finally {
    cleanup(base);
  }
});

test('validateCropRect clamps inside the image and rejects invalid or tiny rects', async () => {
  const { validateCropRect, MIN_CROP_SIZE } = await import(quickBarModule);
  assert.equal(MIN_CROP_SIZE, 16);

  const whole = validateCropRect({ x: 0, y: 0, width: 800, height: 600 }, 800, 600);
  assert.deepEqual(whole, { ok: true, rect: { x: 0, y: 0, width: 800, height: 600 } });

  const clamped = validateCropRect({ x: 700, y: 500, width: 400, height: 400 }, 800, 600);
  assert.deepEqual(clamped, {
    ok: true,
    rect: { x: 700, y: 500, width: 100, height: 100 },
  });

  const negative = validateCropRect({ x: -20, y: -10, width: 200, height: 150 }, 800, 600);
  assert.deepEqual(negative, {
    ok: true,
    rect: { x: 0, y: 0, width: 180, height: 140 },
  });

  const exact = validateCropRect({ x: 10, y: 20, width: 16, height: 16 }, 800, 600);
  assert.deepEqual(exact, { ok: true, rect: { x: 10, y: 20, width: 16, height: 16 } });

  for (const [rect, width, height] of [
    [null, 800, 600],
    [[0, 0, 100, 100], 800, 600],
    [{ x: 0, y: 0, width: 15, height: 100 }, 800, 600],
    [{ x: 0, y: 0, width: 100, height: 15 }, 800, 600],
    [{ x: 0, y: 0, width: Number.NaN, height: 100 }, 800, 600],
    [{ x: Number.NaN, y: 0, width: 100, height: 100 }, 800, 600],
    [{ x: 0, y: 0, width: Number.POSITIVE_INFINITY, height: 100 }, 800, 600],
    [{ x: 0.5, y: 0, width: 100, height: 100 }, 800, 600],
    [{ x: 0, y: 0, width: 100.5, height: 100 }, 800, 600],
    [{ x: 0, y: 0, width: '100', height: 100 }, 800, 600],
    [{ x: 0, y: 0, width: 100 }, 800, 600],
    [{ x: 800, y: 0, width: 100, height: 100 }, 800, 600],
    [{ x: 0, y: 600, width: 100, height: 100 }, 800, 600],
    [{ x: -100, y: 0, width: 100, height: 100 }, 800, 600],
    [{ x: 0, y: 0, width: 100, height: 100 }, 0, 600],
    [{ x: 0, y: 0, width: 100, height: 100 }, 800, -1],
    [{ x: 0, y: 0, width: 100, height: 100 }, 800.5, 600],
    [{ x: 0, y: 0, width: 100, height: 100 }, Number.NaN, 600],
  ]) {
    const answer = validateCropRect(rect, width, height);
    assert.equal(answer.ok, false, `expected rejection for ${JSON.stringify(rect)}`);
    assert.equal(typeof answer.message, 'string');
  }
});

test('buildQuickBarHtml has a strict CSP, preview-first crop flow and no old names', async () => {
  const { buildQuickBarHtml } = await import(quickBarModule);
  const html = buildQuickBarHtml();
  assert.equal(typeof html, 'string');
  assert.match(html, /^<!doctype html>/i);

  const cspMatch = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html);
  assert.ok(cspMatch, 'the page needs a Content-Security-Policy meta tag');
  const csp = cspMatch[1];
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /img-src data:/);
  assert.match(csp, /style-src 'unsafe-inline'/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /form-action 'none'/);
  const scriptSrc = /script-src ([^;]+)/.exec(csp)?.[1] ?? '';
  assert.equal(/unsafe-inline|unsafe-eval|\*|https?:/i.test(scriptSrc), false, scriptSrc);
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch, 'the page needs one inline script');
  const expectedHash = `sha256-${createHash('sha256').update(scriptMatch[1], 'utf8').digest('base64')}`;
  assert.ok(scriptSrc.includes(`'${expectedHash}'`), 'script-src must pin the inline script hash');

  const script = scriptMatch[1];
  assert.match(script, /previewImg\.src = answer\.imageDataUrl/, 'the picture must appear first');
  assert.match(script, /previewCard\.hidden = false/);
  assert.match(script, /if \(state\.busy\) return;/, 'Send must wait for the current action');
  assert.match(script, /payload\.imageDataUrl = state\.image/, 'Send builds the picture payload');
  assert.match(script, /payload\.crop = state\.crop/, 'Send includes the chosen crop');
  assert.match(script, /clearPicture\(\);/, 'closing clears the picture');
  assert.match(script, /previewImg\.removeAttribute\('src'\)/, 'the image data is removed');
  assert.match(script, /event\.key === 'Escape'/);
  assert.equal(/api\.send\(/.test(script.slice(0, script.indexOf('async function look'))), false);
  // Inside look(), there must be no send call: capture only shows the preview.
  const lookStart = script.indexOf('async function look()');
  const lookEnd = script.indexOf('async function sendMessage()');
  assert.ok(lookStart > 0 && lookEnd > lookStart);
  assert.equal(/api\.send|\.send\(/.test(script.slice(lookStart, lookEnd)), false);

  for (const needed of [
    'Look at my screen',
    'Use whole screen',
    'Discard picture',
    'Open My Agent',
    'Close',
    'Send',
    'id="preview-card"',
    'id="crop-box"',
    'pointerdown',
    'pointermove',
    'pointerup',
    'preview-card" class="preview-card" aria-label="Screen preview" hidden',
  ]) {
    assert.ok(html.includes(needed), `quick bar page is missing: ${needed}`);
  }
  assert.ok((html.match(/dir="auto"/g) || []).length >= 2, 'input and reply need dir="auto"');
  assert.match(html, /<textarea id="message" dir="auto"/);
  assert.match(html, /<div id="reply" dir="auto"/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
  assert.equal(/<script[^>]*\bsrc=/i.test(html), false, 'no external script');
  assert.equal(/<link\b/i.test(html), false, 'no external stylesheet or font');
  assert.equal(/\son[a-z]+\s*=\s*["']/i.test(html), false, 'no inline event handler');
  assert.equal(/https?:\/\//i.test(html), false, 'no network address in the page');
  assert.equal(/\bNod\b/.test(html), false, 'the page must not say Nod');
  const quickBarEngine = fs.readFileSync(path.join(appRoot, 'app', 'quick-bar.mjs'), 'utf8');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(quickBarEngine), false, 'the module must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(quickBarEngine), false, 'the module must not carry old names');
});

test('Quick bar IPC, preload, shortcut cleanup and Settings wiring are in place', () => {
  const main = read('desktop/main/main.mjs');
  assert.match(main, /  globalShortcut,\n  ipcMain,/);
  assert.match(main, /from '\.\/myagent\/quick-bar\.mjs';/);
  assert.match(
    main,
    /function isQuickBar\(event\) \{\n  return Boolean\(\n    quickBarWindow &&\n      !quickBarWindow\.isDestroyed\(\) &&\n      event\.sender === quickBarWindow\.webContents &&\n      event\.senderFrame === event\.sender\.mainFrame,\n  \);\n\}/,
  );

  for (const channel of ['status', 'save-config', 'open']) {
    assert.match(
      main,
      new RegExp(
        `ipcMain\\.handle\\('myagent:quickbar:${channel}', async \\(event(?:, [^)]+)?\\) => \\{\\n\\s+if \\(!isEngine\\(event\\)\\) throw new Error\\('This action is unavailable\\.'\\);`,
      ),
      `missing engine sender check for ${channel}`,
    );
  }
  for (const channel of ['capture', 'send', 'close', 'open-main']) {
    assert.match(
      main,
      new RegExp(
        `ipcMain\\.handle\\('myagent:quickbar:${channel}', async \\(event(?:, [^)]+)?\\) => \\{\\n\\s+if \\(!isQuickBar\\(event\\)\\) throw new Error\\('This action is unavailable\\.'\\);`,
      ),
      `missing quick bar sender check for ${channel}`,
    );
  }

  assert.match(main, /app\.on\('will-quit', \(\) => \{\n    quickBarShortcut = '';\n    try \{\n      globalShortcut\.unregisterAll\(\);/);
  assert.match(main, /globalShortcut\.register\(config\.shortcut, \(\) => \{\n      toggleQuickBar\(\);/);
  assert.match(main, /globalShortcut\.unregister\(previous\)/);
  assert.match(main, /That shortcut is used by another app/);
  assert.match(main, /refreshQuickBarShortcut\(\);/);

  const windowMatch = /quickBarWindow = window;/.exec(main);
  assert.ok(windowMatch, 'the Quick bar window must be created');
  const before = main.slice(Math.max(0, windowMatch.index - 1600), windowMatch.index);
  for (const needed of [
    'frame: false',
    'alwaysOnTop: true',
    'skipTaskbar: true',
    'resizable: false',
    'show: false',
    "preload', 'quick-bar.cjs'",
    'codeWindowWebPreferences(',
  ]) {
    assert.ok(before.includes(needed), `the Quick bar window is missing: ${needed}`);
  }
  assert.match(main, /const rendererSecurity = \{\n  contextIsolation: true,\n  nodeIntegration: false,\n  sandbox: true,/);
  const guards = read('desktop/main/myagent/my-apps-guards.mjs');
  assert.match(guards, /export function codeWindowWebPreferences\(preloadPath\) \{\n  return \{\n    preload: preloadPath,\n    partition: CODE_PARTITION,\n    contextIsolation: true,\n    nodeIntegration: false,\n    sandbox: true,/);

  assert.match(main, /desktopCapturer\.getSources\(\{\n      types: \['screen'\],/);
  assert.match(main, /window\.hide\(\);\n  await new Promise\(\(resolve\) => setTimeout\(resolve, 180\)\);/);
  assert.match(main, /nativeImage\.createFromDataURL\(payload\.imageDataUrl\)/);
  assert.match(main, /image = image\.crop\(checked\.rect\)/);
  assert.match(main, /const png = image\.toPNG\(\)/);
  assert.match(main, /await engineRequest\('\/api\/uploads'/);
  assert.match(main, /await engineRequest\('\/api\/messages'/);
  assert.match(main, /await engineRequest\('\/api\/state'/);
  // The renderer never receives the engine address or its local token.
  const quickBarSection = main.slice(
    main.indexOf('function quickBarStatus()'),
    main.indexOf('async function myAgentAboutInfo()'),
  );
  assert.equal(/authToken|engineOrigin|Bearer/.test(quickBarSection), false);
  const preloadQuick = read('desktop/preload/quick-bar.cjs');
  assert.equal(/authToken|x-nod-desktop-token|engineOrigin|127\.0\.0\.1/.test(preloadQuick), false);
  assert.match(preloadQuick, /contextBridge\.exposeInMainWorld\('myAgentQuickBar', \{/);
  for (const name of ['capture', 'send', 'close', 'openMain']) {
    assert.ok(preloadQuick.includes(`${name}:`), `quick bar preload is missing ${name}`);
  }

  const preload = read('desktop/preload/engine.cjs');
  assert.match(
    preload,
    /quickBar: \{\n    status: \(\) => invoke\('myagent:quickbar:status'\),\n    saveConfig: \(patch\) => invoke\('myagent:quickbar:save-config', patch\),\n    open: \(\) => invoke\('myagent:quickbar:open'\),\n  \},/,
  );

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'quickBar?: {',
    'export async function myAgentQuickBarStatus',
    'export async function myAgentQuickBarSaveConfig',
    'export async function myAgentQuickBarOpen',
    'shortcut?: string',
  ]) {
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }

  const page = read('src/web/pages/quick-bar.tsx');
  for (const needed of [
    'Quick bar',
    'Reset to Ctrl+Alt+Space',
    'Open Quick bar now',
    'Look at my screen always shows a preview first',
    'sends the picture only when you click Send',
    'Save shortcut',
    'myAgentQuickBarStatus',
    'myAgentQuickBarSaveConfig',
    'myAgentQuickBarOpen',
    'aria-label="Quick bar shortcut"',
    'dir="auto"',
  ]) {
    assert.ok(page.includes(needed), `quick bar settings page is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(page), false, 'the quick bar page must have no TODO');
  assert.equal(/\bNod\b/.test(page), false, 'the quick bar page must not say Nod');
  const css = read('src/web/pages/quick-bar.css');
  assert.match(css, /\.quick-bar-settings/);
  assert.match(css, /--color-bg-raised/);
  assert.match(css, /--color-text-secondary/);

  const appPages = JSON.parse(read('src/shared/app-pages.json'));
  const groups = JSON.parse(read('src/shared/app-route-groups.json'));
  assert.equal(appPages['/settings/quick-bar'], 'Settings > Quick bar');
  assert.ok(groups.settings.includes('/settings/quick-bar'), 'settings group must include it');
  assert.ok(groups.workspace.includes('/settings/quick-bar'), 'workspace routes must include it');
  assert.match(read('src/web/lib/settings-sections.ts'), /'\/settings\/quick-bar': 'quick-bar'/);
  assert.match(read('src/web/components/settings-nav.tsx'), /'quick-bar': Workflow/);
  assert.match(read('src/web/components/account-menu.tsx'), /\| 'Quick bar'/);
  const accountSettings = read('src/web/components/account-settings.tsx');
  assert.match(accountSettings, /import \{ QuickBarSettings \} from '\.\.\/pages\/quick-bar';/);
  assert.match(accountSettings, /hidden=\{section !== 'quick-bar'\}/);
  assert.match(accountSettings, /<QuickBarSettings \/>/);
  assert.match(read('src/web/components/page-title.tsx'), /'\/settings\/quick-bar':/);
  assert.match(read('src/web/lib/navigation.ts'), /'\/settings\/quick-bar': '0'/);
  const workspace = read('src/web/workspace.tsx');
  assert.match(workspace, /import\('\.\/pages\/quick-bar'\)/);
  assert.match(workspace, /path === '\/settings\/quick-bar' && <QuickBarSettings \/>/);
  assert.equal(fs.existsSync(path.join(nodDir(), 'src', 'web', 'pages', 'quick-bar.css')), true);

  const check = fs.readFileSync(path.join(appRoot, 'check.mjs'), 'utf8');
  const partsBlock = check.slice(
    check.indexOf('const myagentParts = ['),
    check.indexOf('for (const part of myagentParts)'),
  );
  assert.match(partsBlock, /'quick-bar\.mjs'/, 'check.mjs must require quick-bar.mjs');
  assert.equal(
    fs.existsSync(path.join(nodDir(), 'desktop', 'main', 'myagent', 'quick-bar.mjs')),
    true,
    'quick-bar.mjs must be copied into the prepared main process',
  );
});
