import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  COMPUTER_CONTROL_PRIVACY_NOTE,
  COMPUTER_IDLE_LOCK_MS,
  MAX_ZOOM,
  MIN_ZOOM,
  clampPan,
  clampZoom,
  evaluateCommandPreview,
  formatComputerGesture,
  isHighRiskCommand,
  mapTouchToMonitor,
  normalizeSpecialKey,
  shouldLockComputerSession,
} from '../src/lib/computer-use-phone.ts';

const read = (...parts: string[]) => fs.readFileSync(path.join(process.cwd(), ...parts), 'utf8');

// ---------------------------------------------------------------------------
// 1. Constants and privacy note
// ---------------------------------------------------------------------------

test('computer control constants lock after 10 minutes and keep zoom from 1 to 4', () => {
  assert.equal(COMPUTER_IDLE_LOCK_MS, 10 * 60_000);
  assert.equal(COMPUTER_IDLE_LOCK_MS, 600_000);
  assert.equal(MIN_ZOOM, 1);
  assert.equal(MAX_ZOOM, 4);
  assert.equal(
    COMPUTER_CONTROL_PRIVACY_NOTE,
    'Opens only after fingerprint or screen lock and locks after 10 idle minutes. My Agent never controls itself, passwords, banks or admin prompts.',
  );
});

// ---------------------------------------------------------------------------
// 2. Idle auto-lock and sign-out lock
// ---------------------------------------------------------------------------

test('session locks after 10 idle minutes and on sign-out', () => {
  const start = 1_000_000;
  assert.equal(
    shouldLockComputerSession({
      unlockedAtMs: start,
      lastActivityMs: start,
      nowMs: start + COMPUTER_IDLE_LOCK_MS - 1,
      signedOut: false,
    }),
    false,
  );
  assert.equal(
    shouldLockComputerSession({
      unlockedAtMs: start,
      lastActivityMs: start,
      nowMs: start + COMPUTER_IDLE_LOCK_MS,
      signedOut: false,
    }),
    true,
  );

  // Activity resets the idle timer.
  const activeAt = start + 4 * 60_000;
  assert.equal(
    shouldLockComputerSession({
      unlockedAtMs: start,
      lastActivityMs: activeAt,
      nowMs: activeAt + COMPUTER_IDLE_LOCK_MS - 1,
      signedOut: false,
    }),
    false,
  );
  assert.equal(
    shouldLockComputerSession({
      unlockedAtMs: start,
      lastActivityMs: activeAt,
      nowMs: activeAt + COMPUTER_IDLE_LOCK_MS,
      signedOut: false,
    }),
    true,
  );

  // A stale last-activity time never extends the session past unlocked time.
  assert.equal(
    shouldLockComputerSession({
      unlockedAtMs: start,
      lastActivityMs: 0,
      nowMs: start + COMPUTER_IDLE_LOCK_MS,
    }),
    true,
  );

  // Sign-out locks at once, even at the first moment.
  assert.equal(
    shouldLockComputerSession({
      unlockedAtMs: start,
      lastActivityMs: start,
      nowMs: start,
      signedOut: true,
    }),
    true,
  );
});

// ---------------------------------------------------------------------------
// 3. Monitor coordinate mapper (ultrawide 3440x1440, zoom and pan)
// ---------------------------------------------------------------------------

test('mapTouchToMonitor maps touches on a 3440x1440 ultrawide at zoom 1 and zoom 2', () => {
  const base = {
    viewWidth: 1000,
    viewHeight: 500,
    monitorWidth: 3440,
    monitorHeight: 1440,
  };

  // Zoom 1, no pan.
  assert.deepEqual(mapTouchToMonitor({ ...base, viewX: 500, viewY: 250 }), { x: 1720, y: 720 });
  assert.deepEqual(mapTouchToMonitor({ ...base, viewX: 0, viewY: 0, zoom: 1, panX: 0, panY: 0 }), {
    x: 0,
    y: 0,
  });
  assert.deepEqual(
    mapTouchToMonitor({ ...base, viewX: 1000, viewY: 500, zoom: 1, panX: 0, panY: 0 }),
    { x: 3439, y: 1439 },
  );

  // Zoom 2, no pan: the visible area is the top-left quarter of the monitor.
  assert.deepEqual(mapTouchToMonitor({ ...base, viewX: 500, viewY: 250, zoom: 2, panX: 0, panY: 0 }), {
    x: 860,
    y: 360,
  });
  assert.deepEqual(mapTouchToMonitor({ ...base, viewX: 0, viewY: 0, zoom: 2, panX: 0, panY: 0 }), {
    x: 0,
    y: 0,
  });
  assert.deepEqual(
    mapTouchToMonitor({ ...base, viewX: 1000, viewY: 500, zoom: 2, panX: 0, panY: 0 }),
    { x: 1720, y: 720 },
  );

  // Zoom 4, no pan: the visible area is the top-left sixteenth of the monitor.
  assert.deepEqual(mapTouchToMonitor({ ...base, viewX: 500, viewY: 250, zoom: 4 }), {
    x: 430,
    y: 180,
  });

  // Zoom 2 with pan to the far bottom-right corner shows the bottom-right quarter.
  assert.deepEqual(
    mapTouchToMonitor({ ...base, viewX: 0, viewY: 0, zoom: 2, panX: -1000, panY: -500 }),
    { x: 1720, y: 720 },
  );
  assert.deepEqual(
    mapTouchToMonitor({ ...base, viewX: 1000, viewY: 500, zoom: 2, panX: -1000, panY: -500 }),
    { x: 3439, y: 1439 },
  );
});

test('mapTouchToMonitor clamps pan, zoom and out-of-view touches', () => {
  const base = {
    viewWidth: 1000,
    viewHeight: 500,
    monitorWidth: 3440,
    monitorHeight: 1440,
  };

  // Zoom stays within 1..4.
  assert.equal(clampZoom(0), MIN_ZOOM);
  assert.equal(clampZoom(-3), MIN_ZOOM);
  assert.equal(clampZoom(99), MAX_ZOOM);
  assert.equal(clampZoom(2), 2);

  // Pan stays between viewSize * (1 - zoom) and 0.
  assert.equal(clampPan(500, 1000, 2), 0);
  assert.equal(clampPan(-5000, 1000, 2), -1000);
  assert.equal(clampPan(-50, 1000, 1), 0);
  assert.equal(clampPan(50, 1000, 1), 0);

  // Too-positive pan behaves as no pan.
  assert.deepEqual(
    mapTouchToMonitor({ ...base, viewX: 0, viewY: 0, zoom: 2, panX: 500, panY: 500 }),
    { x: 0, y: 0 },
  );

  // Huge negative pan clamps to the far corner, never past the monitor.
  assert.deepEqual(
    mapTouchToMonitor({ ...base, viewX: 0, viewY: 0, zoom: 2, panX: -99999, panY: -99999 }),
    { x: 1720, y: 720 },
  );
  assert.deepEqual(
    mapTouchToMonitor({ ...base, viewX: 1000, viewY: 500, zoom: 2, panX: -99999, panY: -99999 }),
    { x: 3439, y: 1439 },
  );

  // Touches outside the preview surface clamp to the nearest edge.
  assert.deepEqual(mapTouchToMonitor({ ...base, viewX: -300, viewY: -200, zoom: 1 }), {
    x: 0,
    y: 0,
  });
  assert.deepEqual(mapTouchToMonitor({ ...base, viewX: 5000, viewY: 5000, zoom: 1 }), {
    x: 3439,
    y: 1439,
  });

  // Missing or zero sizes never produce NaN.
  assert.deepEqual(
    mapTouchToMonitor({
      viewX: 10,
      viewY: 10,
      viewWidth: 0,
      viewHeight: 0,
      monitorWidth: 3440,
      monitorHeight: 1440,
    }),
    { x: 0, y: 0 },
  );
});

// ---------------------------------------------------------------------------
// 4. Gestures, Persian and English text, and special keys
// ---------------------------------------------------------------------------

test('formatComputerGesture keeps Persian and English typing intact', () => {
  const persian = 'می\u200cخواهم «سلام دنیا» را بنویسم';
  const english = 'Hello, World! 123';

  const typedFa = formatComputerGesture({ kind: 'type', text: persian });
  assert.equal(typedFa.allowed, true);
  assert.equal(typedFa.text, persian);
  assert.ok(typedFa.label.includes('سلام'));
  assert.equal(typedFa.reason, '');

  const typedEn = formatComputerGesture({ kind: 'type', text: `  ${english}  ` });
  assert.equal(typedEn.allowed, true);
  assert.equal(typedEn.text, english);
  assert.ok(typedEn.label.includes(english));
  assert.equal(typedEn.reason, '');

  const empty = formatComputerGesture({ kind: 'type', text: '   ' });
  assert.equal(empty.allowed, false);
  assert.ok(empty.reason.length > 0);

  assert.equal(formatComputerGesture({ kind: 'tap', x: 12.4, y: 7.6 }).label, 'Tap at 12, 8');
  assert.equal(formatComputerGesture({ kind: 'right_click' }).label, 'Right-click');
  assert.equal(formatComputerGesture({ kind: 'double_tap' }).label, 'Double-tap');
  assert.equal(formatComputerGesture({ kind: 'drag' }).label, 'Drag');
  assert.equal(formatComputerGesture({ kind: 'scroll', deltaY: -40 }).label, 'Scroll up');
  assert.equal(formatComputerGesture({ kind: 'scroll', deltaY: 40 }).label, 'Scroll down');
});

test('formatComputerGesture normalizes special keys and blocks them when locked', () => {
  assert.equal(normalizeSpecialKey('ctrl'), 'Ctrl');
  assert.equal(normalizeSpecialKey('Esc'), 'Esc');
  assert.equal(normalizeSpecialKey('windows'), 'Win');
  assert.equal(normalizeSpecialKey('a'), null);

  for (const raw of ['Ctrl', 'ctrl', 'Alt', 'Esc', 'Win', 'windows']) {
    const blocked = formatComputerGesture({ kind: 'key', key: raw, locked: true });
    assert.equal(blocked.allowed, false, `${raw} is blocked while locked`);
    assert.ok(blocked.reason.length > 0);
    assert.ok(blocked.label.includes('blocked'));
    const allowed = formatComputerGesture({ kind: 'key', key: raw, locked: false });
    assert.equal(allowed.allowed, true, `${raw} works when unlocked`);
    assert.ok(['Ctrl', 'Alt', 'Esc', 'Win'].includes(allowed.key));
    assert.equal(allowed.label, `Press ${allowed.key}`);
  }

  const unlockedLockedFlag = formatComputerGesture({ kind: 'key', key: 'Alt' });
  assert.equal(unlockedLockedFlag.allowed, true);
  assert.equal(unlockedLockedFlag.key, 'Alt');

  // An ordinary character key is not a special key.
  const ordinary = formatComputerGesture({ kind: 'key', key: 'a', locked: true });
  assert.equal(ordinary.allowed, true);
  assert.equal(ordinary.key, 'A');
});

test('M2: locked session rejects key combinations and function keys', () => {
  for (const raw of ['Ctrl+S', 'Alt+F4', 'Win+R', 'ctrl+alt+delete', 'F5']) {
    const locked = formatComputerGesture({ kind: 'key', key: raw, locked: true });
    assert.equal(locked.allowed, false, `${raw} is blocked while locked`);
    assert.ok(locked.reason.length > 0);
    assert.ok(locked.label.includes('blocked'));
  }
  // Tokens are trimmed and normalized when unlocked.
  const combo = formatComputerGesture({ kind: 'key', key: ' ctrl + s ', locked: false });
  assert.equal(combo.allowed, true);
  assert.equal(combo.key, 'Ctrl+S');
  assert.equal(combo.label, 'Press Ctrl+S');
  const f5 = formatComputerGesture({ kind: 'key', key: 'f5', locked: false });
  assert.equal(f5.allowed, true);
  assert.equal(f5.key, 'F5');
  // A multi-character non-combo string is rejected while locked.
  const longLocked = formatComputerGesture({ kind: 'key', key: 'hello', locked: true });
  assert.equal(longLocked.allowed, false);
  // An empty key is always rejected.
  assert.equal(formatComputerGesture({ kind: 'key', key: '  ', locked: false }).allowed, false);
});

// ---------------------------------------------------------------------------
// 5. Command preview, high-risk detection and bounds
// ---------------------------------------------------------------------------

test('evaluateCommandPreview flags high-risk PowerShell commands', () => {
  const risky = [
    'Remove-Item -Recurse C:\\Temp\\cache',
    'Remove-Item C:\\Temp\\cache -Recurse -Force',
    'remove-item -recurse C:\\Users\\me\\Projects',
    'Format-Volume -DriveLetter D',
    'reg delete HKCU\\Software\\Test /f',
    'reg.exe delete HKLM\\Software\\Test /v Value',
    'Set-MpPreference -DisableRealtimeMonitoring $true',
  ];
  for (const command of risky) {
    assert.equal(isHighRiskCommand(command), true, `${command} is high risk`);
    const preview = evaluateCommandPreview(command);
    assert.equal(preview.command, command);
    assert.equal(preview.highRisk, true, `${command} is flagged`);
    assert.ok(preview.warning.length > 0, `${command} has a warning`);
    assert.equal(preview.timeoutSec, 120);
  }

  const safe = evaluateCommandPreview('  Get-ChildItem C:\\Users  ');
  assert.equal(safe.command, 'Get-ChildItem C:\\Users');
  assert.equal(safe.highRisk, false);
  assert.equal(safe.warning, '');
  assert.equal(safe.timeoutSec, 120);
});

test('evaluateCommandPreview enforces non-empty commands, 2000 character bound and timeout range', () => {
  const empty = evaluateCommandPreview('   ');
  assert.equal(empty.command, '');
  assert.equal(empty.highRisk, false);
  assert.ok(empty.warning.length > 0);

  const tooLong = evaluateCommandPreview('x'.repeat(2001));
  assert.equal(tooLong.command.length, 2001);
  assert.equal(tooLong.highRisk, false);
  assert.ok(tooLong.warning.includes('2000'));

  const atLimit = evaluateCommandPreview('x'.repeat(2000));
  assert.equal(atLimit.command.length, 2000);
  assert.equal(atLimit.highRisk, false);
  assert.equal(atLimit.warning, '');

  assert.equal(evaluateCommandPreview({ command: 'Get-Date', timeoutSec: 45 }).timeoutSec, 45);
  assert.equal(evaluateCommandPreview({ command: 'Get-Date', timeoutSec: '30' }).timeoutSec, 30);
  assert.equal(evaluateCommandPreview({ command: 'Get-Date', timeoutSec: 0 }).timeoutSec, 1);
  assert.equal(evaluateCommandPreview({ command: 'Get-Date', timeoutSec: 99999 }).timeoutSec, 120);
});

test('L3: phone high-risk rules match the desktop list and timeout cap is 120s', () => {
  const risky = [
    'bcdedit /set testsigning on',
    'bcdedit.exe /enum {current}',
    'Set-MpPreference -DisableRealtimeMonitoring $true',
  ];
  for (const command of risky) {
    assert.equal(isHighRiskCommand(command), true, `${command} is high risk`);
    const preview = evaluateCommandPreview(command);
    assert.equal(preview.highRisk, true, `${command} is flagged`);
    assert.ok(preview.warning.length > 0);
  }
  const standalone = evaluateCommandPreview('DisableRealtimeMonitoring $true');
  assert.equal(standalone.highRisk, true);
  assert.equal(evaluateCommandPreview({ command: 'bcdedit /enum', timeoutSec: 500 }).timeoutSec, 120);
  assert.equal(evaluateCommandPreview({ command: 'Get-Date', timeoutSec: 120 }).timeoutSec, 120);
  assert.equal(evaluateCommandPreview({ command: 'Get-Date', timeoutSec: 121 }).timeoutSec, 120);
});

// ---------------------------------------------------------------------------
// 6. Screen, settings link and version source checks
// ---------------------------------------------------------------------------

test('computer-control screen gates with biometrics, locks after 10 minutes and has control buttons', () => {
  const screen = read('src', 'app', 'computer-control.tsx');
  assert.ok(screen.includes('<RequireSession>'));
  assert.ok(screen.includes('<SafeAreaView'));
  assert.ok(screen.includes('<ScreenHeader'));

  // Biometric or screen-lock gate before Live screen or Commands.
  assert.ok(screen.includes('authenticateVault('));
  assert.ok(screen.includes('COMPUTER_IDLE_LOCK_MS'));
  assert.ok(screen.includes('shouldLockComputerSession('));
  assert.ok(screen.includes('AppState.addEventListener'));
  assert.ok(screen.includes('COMPUTER_CONTROL_PRIVACY_NOTE'));

  // Capabilities, Take over / Give back and Stop everything.
  for (const label of ['Apps', 'Files', 'Chrome', 'Commands', 'Live screen']) {
    assert.ok(screen.includes(label), `capability ${label} is shown`);
  }
  assert.ok(screen.includes('Take over'));
  assert.ok(screen.includes('Give back'));
  assert.ok(screen.includes('Stop everything'));
  assert.ok(screen.includes('accessibilityLabel="Stop everything"'));

  // Live screen mapper, zoom/pan, Persian/English quick type and approval card.
  assert.ok(screen.includes('mapTouchToMonitor('));
  assert.ok(screen.includes('formatComputerGesture('));
  assert.ok(screen.includes('evaluateCommandPreview('));
  assert.ok(screen.includes('3440'));
  assert.ok(screen.includes('1440'));
  assert.ok(screen.includes('سلام'));
  assert.ok(screen.includes('Hello'));
  assert.ok(screen.includes('High risk'));
  assert.ok(screen.includes('Approve and run'));

  // No KeyboardAvoider inside a Sheet, no placeholders, no logging.
  assert.equal(screen.includes('KeyboardAvoider'), false);
  assert.equal(screen.includes('<Sheet'), false);
  assert.equal(/<Sheet[\s\S]*?KeyboardAvoider/.test(screen), false);
  assert.equal(/TODO|FIXME/.test(screen), false);
  assert.equal(/console\.(log|warn|error|debug)/.test(screen), false);

  const lib = read('src', 'lib', 'computer-use-phone.ts');
  assert.equal(/TODO|FIXME/.test(lib), false);
  assert.equal(/console\.(log|warn|error|debug)/.test(lib), false);
});

test('settings links to the live control screen with the exact row text', () => {
  const settings = read('src', 'app', 'settings.tsx');
  assert.ok(settings.includes('This PC — live control'));
  assert.ok(settings.includes('Live screen, Take over and commands (requires screen lock)'));
  assert.ok(settings.includes("router.push('/computer-control')"));
});

test('version is 1.9.9 (versionCode 49) in package.json, app.json and build.gradle', () => {
  const pkg = JSON.parse(read('package.json')) as { version: string };
  assert.equal(pkg.version, '1.9.9');
  const appJson = JSON.parse(read('app.json')) as {
    expo: { version: string; android: { versionCode: number } };
  };
  assert.equal(appJson.expo.version, '1.9.9');
  assert.equal(appJson.expo.android.versionCode, 49);
  const gradle = read('android', 'app', 'build.gradle');
  assert.ok(gradle.includes('versionCode 49'));
  assert.ok(gradle.includes('versionName "1.9.9"'));
});
