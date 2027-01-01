// TASK-3C: Advanced Hybrid Computer Use.
// Tests the pure hybrid module (off-by-default switches with atomic save,
// snapshot-scoped refs and stale-state guard, hard safety blocks, mouse
// takeover guard, PowerShell validator and safe runner), and the patch 49
// wiring in the prepared app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir } from './helpers.mjs';

const moduleUrl = pathToFileURL(path.join(appRoot, 'app', 'computer-use-hybrid.mjs')).href;
const modulePath = path.join(appRoot, 'app', 'computer-use-hybrid.mjs');
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');
const patchFile = path.join(
  appRoot,
  'rebrand',
  'patches',
  '49-task-3c-computer-use.patch',
);

async function tempDir() {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'task-3c-'));
  return {
    dir,
    async cleanup() {
      await fs.promises.rm(dir, { recursive: true, force: true });
    },
  };
}

test('computer switches default to off and save atomically with strict validation', async () => {
  const {
    DEFAULT_COMPUTER_SWITCHES,
    COMPUTER_SWITCH_KEYS,
    loadComputerSwitches,
    saveComputerSwitches,
  } = await import(moduleUrl);
  assert.deepEqual(DEFAULT_COMPUTER_SWITCHES, {
    apps: false,
    files: false,
    chrome: false,
    commands: false,
    liveScreen: false,
  });
  assert.deepEqual([...COMPUTER_SWITCH_KEYS], ['apps', 'files', 'chrome', 'commands', 'liveScreen']);

  const temp = await tempDir();
  try {
    const file = path.join(temp.dir, 'nested', 'userData', 'computer-use-prefs.json');
    assert.deepEqual(await loadComputerSwitches(file), DEFAULT_COMPUTER_SWITCHES);
    assert.deepEqual(await loadComputerSwitches(''), DEFAULT_COMPUTER_SWITCHES);
    assert.deepEqual(await loadComputerSwitches(null), DEFAULT_COMPUTER_SWITCHES);

    const saved = await saveComputerSwitches(file, { apps: true, files: true });
    assert.deepEqual(saved, {
      apps: true,
      files: true,
      chrome: false,
      commands: false,
      liveScreen: false,
    });
    const files = await fs.promises.readdir(path.dirname(file));
    assert.deepEqual(files, ['computer-use-prefs.json'], 'no temp file may stay behind');
    assert.deepEqual(JSON.parse(await fs.promises.readFile(file, 'utf8')), saved);
    assert.deepEqual(await loadComputerSwitches(file), saved);

    // A partial save keeps the other switches.
    const patched = await saveComputerSwitches(file, { chrome: true });
    assert.deepEqual(patched, {
      apps: true,
      files: true,
      chrome: true,
      commands: false,
      liveScreen: false,
    });

    // Unknown or non-boolean values are refused and the file stays as it was.
    await assert.rejects(() => saveComputerSwitches(file, { games: true }), TypeError);
    await assert.rejects(() => saveComputerSwitches(file, { apps: 'yes' }), TypeError);
    await assert.rejects(() => saveComputerSwitches(file, { apps: 1 }), TypeError);
    await assert.rejects(() => saveComputerSwitches(file, null), TypeError);
    await assert.rejects(() => saveComputerSwitches(file, []), TypeError);
    await assert.rejects(() => saveComputerSwitches('', { apps: true }), TypeError);
    assert.deepEqual(await loadComputerSwitches(file), patched);

    // A broken file loads as all off instead of throwing.
    await fs.promises.writeFile(file, '{not json');
    assert.deepEqual(await loadComputerSwitches(file), DEFAULT_COMPUTER_SWITCHES);
  } finally {
    await temp.cleanup();
  }
});

test('snapshot refs accept the current look and reject stale or malformed refs', async () => {
  const { createSnapshotRegistry, validateSnapshotRef } = await import(moduleUrl);

  assert.equal(validateSnapshotRef('snap-1', 'snap-1:a1').ok, true);
  assert.equal(validateSnapshotRef('snap-1', 'snap-1:a12').ok, true);
  assert.equal(validateSnapshotRef('snap-1', { snapshotId: 'snap-1', ref: 'a1' }).ok, true);

  const staleString = validateSnapshotRef('snap-2', 'snap-1:a1');
  assert.equal(staleString.ok, false);
  assert.equal(staleString.reason, 'stale_snapshot');
  const staleObject = validateSnapshotRef('snap-2', { snapshotId: 'snap-1', ref: 'a1' });
  assert.equal(staleObject.ok, false);
  assert.equal(staleObject.reason, 'stale_snapshot');

  for (const bad of [
    '',
    'a1',
    'snap-1:',
    ':a1',
    'snap-1:a:1',
    'snap-1:1',
    'snap-1:a b',
    null,
    undefined,
    42,
    {},
    { snapshotId: 'snap-1' },
    { snapshotId: 'snap-1', ref: 5 },
  ]) {
    const answer = validateSnapshotRef('snap-1', bad);
    assert.equal(answer.ok, false, `expected a refusal for ${JSON.stringify(bad)}`);
    assert.equal(answer.reason, 'invalid_ref');
  }
  assert.equal(validateSnapshotRef('', 'snap-1:a1').reason, 'invalid_snapshot');

  const registry = createSnapshotRegistry('snap-1');
  assert.equal(registry.snapshotId, 'snap-1');
  assert.equal(registry.nextRef(), 'a1');
  assert.equal(registry.nextRef(), 'a2');
  assert.equal(registry.ref('a1'), 'snap-1:a1');
  assert.equal(registry.validate('snap-1:a2').ok, true);
  assert.equal(registry.validate({ snapshotId: 'snap-1', ref: 'a2' }).ok, true);

  const next = registry.newSnapshot('snap-2');
  assert.equal(next, 'snap-2');
  assert.equal(registry.snapshotId, 'snap-2');
  assert.equal(registry.nextRef(), 'a1');
  const oldAfterNew = registry.validate('snap-1:a1');
  assert.equal(oldAfterNew.ok, false);
  assert.equal(oldAfterNew.reason, 'stale_snapshot');
  assert.equal(registry.validate(registry.ref('a1')).ok, true);

  // A fresh registry without an id still produces a usable snapshot id.
  const auto = createSnapshotRegistry();
  assert.ok(auto.snapshotId.length > 4);
  assert.equal(auto.validate(auto.ref('a1')).ok, true);
  const second = auto.newSnapshot();
  assert.notEqual(second, auto.snapshotId === second ? 'never' : auto.snapshotId);
});

test('policy hard-blocks My Agent itself, sensitive apps, password fields and non-owner origins', async () => {
  const { evaluateComputerActionPolicy } = await import(moduleUrl);
  const allOn = { apps: true, files: true, chrome: true, commands: true, liveScreen: true };
  const readAction = (extra = {}) => ({
    origin: 'owner',
    capability: 'apps',
    kind: 'read',
    processName: 'notepad.exe',
    windowTitle: 'Notes',
    ...extra,
  });

  for (const extra of [
    { processName: 'My Agent.exe' },
    { processName: 'myagent' },
    { windowTitle: 'My Agent' },
    { windowTitle: 'app.myagent - settings' },
    { windowTitle: 'My Agent approval dialog' },
    { windowTitle: 'Approve action' },
    { windowTitle: 'Stop everything' },
    { windowTitle: 'Stop button' },
  ]) {
    const answer = evaluateComputerActionPolicy(readAction(extra), allOn);
    assert.equal(answer.allowed, false, `expected self block for ${JSON.stringify(extra)}`);
    assert.equal(answer.reason, 'blocked_self');
  }

  for (const extra of [
    { processName: '1Password.exe' },
    { windowTitle: 'Bitwarden' },
    { windowTitle: 'KeePass' },
    { processName: 'LastPass' },
    { windowTitle: 'Dashlane vault' },
    { windowTitle: 'User Account Control' },
    { processName: 'consent.exe' },
    { windowTitle: 'Windows Security' },
    { windowTitle: 'Windows Defender' },
    { windowTitle: 'Chase Online Banking' },
    { windowTitle: 'My Bank' },
    { windowTitle: 'MetaMask wallet' },
    { isPasswordField: true },
    { windowTitle: 'Sign in', isPasswordField: true },
  ]) {
    const answer = evaluateComputerActionPolicy(readAction(extra), allOn);
    assert.equal(answer.allowed, false, `expected sensitive block for ${JSON.stringify(extra)}`);
    assert.equal(answer.reason, 'blocked_sensitive');
  }

  for (const origin of ['proactive', 'external', 'trigger', 'PROACTIVE']) {
    const answer = evaluateComputerActionPolicy(readAction({ origin }), allOn);
    assert.equal(answer.allowed, false, `expected origin block for ${origin}`);
    assert.equal(answer.reason, 'blocked_origin');
  }

  // Hard blocks win even when the action and switch look harmless.
  const selfBlocked = evaluateComputerActionPolicy(
    { origin: 'owner', capability: 'apps', kind: 'click', processName: 'My Agent.exe' },
    allOn,
  );
  assert.equal(selfBlocked.reason, 'blocked_self');
  assert.equal(selfBlocked.allowed, false);
  assert.equal(selfBlocked.requiresApproval, false);
  assert.equal(selfBlocked.countsAsOwnerWord, false);
});

test('policy requires the matching on switch and asks for approval on every mutating kind', async () => {
  const { evaluateComputerActionPolicy, DEFAULT_COMPUTER_SWITCHES } = await import(moduleUrl);
  const action = (extra = {}) => ({
    origin: 'owner',
    capability: 'apps',
    kind: 'read',
    processName: 'notepad.exe',
    windowTitle: 'Notes',
    ...extra,
  });

  // Default switches are all off.
  assert.equal(evaluateComputerActionPolicy(action(), DEFAULT_COMPUTER_SWITCHES).reason, 'switch_off');
  assert.equal(evaluateComputerActionPolicy(action(), {}).reason, 'switch_off');

  const appsOn = { apps: true };
  const read = evaluateComputerActionPolicy(action(), appsOn);
  assert.equal(read.allowed, true);
  assert.equal(read.requiresApproval, false);
  assert.equal(read.countsAsOwnerWord, false);

  const click = evaluateComputerActionPolicy(action({ kind: 'click', target: 'Save button' }), appsOn);
  assert.equal(click.allowed, true);
  assert.equal(click.requiresApproval, true);
  assert.equal(click.countsAsOwnerWord, false);
  assert.match(click.preview, /Click/);
  assert.match(click.preview, /Save button/);

  const typed = evaluateComputerActionPolicy(
    action({ kind: 'type', text: 'hello', target: 'Body' }),
    appsOn,
  );
  assert.equal(typed.allowed, true);
  assert.equal(typed.requiresApproval, true);
  assert.match(typed.preview, /Type "hello"/);

  const key = evaluateComputerActionPolicy(action({ kind: 'key', key: 'Ctrl+S' }), appsOn);
  assert.equal(key.allowed, true);
  assert.equal(key.requiresApproval, true);
  assert.match(key.preview, /Ctrl\+S/);

  // Screenshot needs Live screen, not Apps.
  assert.equal(
    evaluateComputerActionPolicy(action({ kind: 'screenshot', capability: 'liveScreen' }), appsOn)
      .reason,
    'switch_off',
  );
  const screenshot = evaluateComputerActionPolicy(
    action({ kind: 'screenshot', capability: 'liveScreen' }),
    {
      liveScreen: true,
    },
  );
  assert.equal(screenshot.allowed, true);
  assert.equal(screenshot.requiresApproval, false);
  assert.equal(screenshot.capability, 'liveScreen');

  // Commands, files and chrome each need their own switch.
  assert.equal(
    evaluateComputerActionPolicy(action({ capability: 'commands', kind: 'command', command: 'Get-Date' }), appsOn).reason,
    'switch_off',
  );
  const command = evaluateComputerActionPolicy(
    action({ capability: 'commands', kind: 'command', command: 'Get-Date' }),
    { commands: true },
  );
  assert.equal(command.allowed, true);
  assert.equal(command.requiresApproval, true);
  assert.equal(command.countsAsOwnerWord, false);
  assert.match(command.preview, /Get-Date/);

  assert.equal(
    evaluateComputerActionPolicy(
      action({ capability: 'files', kind: 'file_write', path: 'C:\\Temp\\note.txt' }),
      appsOn,
    ).reason,
    'switch_off',
  );
  const fileWrite = evaluateComputerActionPolicy(
    action({ capability: 'files', kind: 'file_write', path: 'C:\\Temp\\note.txt' }),
    { files: true },
  );
  assert.equal(fileWrite.allowed, true);
  assert.equal(fileWrite.requiresApproval, true);
  assert.match(fileWrite.preview, /Write file/);

  // A capability that does not match the kind is refused, never used as an override.
  assert.equal(
    evaluateComputerActionPolicy(action({ capability: 'chrome', kind: 'click', target: 'Tab' }), appsOn)
      .reason,
    'capability_mismatch',
  );
  assert.equal(
    evaluateComputerActionPolicy(
      action({ capability: 'chrome', kind: 'click', target: 'Tab' }),
      { chrome: true },
    ).allowed,
    false,
  );

  const install = evaluateComputerActionPolicy(
    action({ capability: 'commands', kind: 'install', package: 'Notepad++' }),
    { commands: true },
  );
  assert.equal(install.allowed, true);
  assert.equal(install.requiresApproval, true);
  assert.match(install.preview, /Install Notepad\+\+/);

  assert.equal(evaluateComputerActionPolicy(null, appsOn).allowed, false);
  assert.equal(evaluateComputerActionPolicy(action({ kind: 'unknown' }), appsOn).reason, 'invalid_kind');
  assert.equal(
    evaluateComputerActionPolicy(action({ capability: 'games', kind: 'read' }), appsOn).reason,
    'unknown_capability',
  );
});

test('mouse takeover guard triggers at 20 pixels and on larger jumps', async () => {
  const { evaluateMouseTakeover } = await import(moduleUrl);

  const exact = evaluateMouseTakeover({
    lastAgentPos: { x: 100, y: 100 },
    currentMousePos: { x: 120, y: 100 },
  });
  assert.equal(exact.ownerTookOver, true);
  assert.equal(exact.distancePx, 20);

  const slightlyUnder = evaluateMouseTakeover({
    lastAgentPos: { x: 100, y: 100 },
    currentMousePos: { x: 119.9, y: 100 },
  });
  assert.equal(slightlyUnder.ownerTookOver, false);

  const diagonal = evaluateMouseTakeover({
    lastAgentPos: { x: 0, y: 0 },
    currentMousePos: { x: 12, y: 16 },
  });
  assert.equal(diagonal.ownerTookOver, true);
  assert.equal(diagonal.distancePx, 20);

  const custom = evaluateMouseTakeover({
    lastAgentPos: { x: 0, y: 0 },
    currentMousePos: { x: 5, y: 0 },
    thresholdPx: 5,
  });
  assert.equal(custom.ownerTookOver, true);
  assert.equal(custom.thresholdPx, 5);

  const still = evaluateMouseTakeover({
    lastAgentPos: { x: 10, y: 10 },
    currentMousePos: { x: 10, y: 10 },
  });
  assert.equal(still.ownerTookOver, false);
  assert.equal(still.distancePx, 0);

  assert.equal(evaluateMouseTakeover({}).ownerTookOver, false);
  assert.equal(evaluateMouseTakeover().ownerTookOver, false);
});

test('PowerShell validator clamps timeout, flags high-risk commands and the runner refuses unapproved runs', async () => {
  const {
    validatePowerShellCommand,
    runPowerShellCommand,
    MAX_COMMAND_LENGTH,
    DEFAULT_COMMAND_TIMEOUT_MS,
  } = await import(moduleUrl);

  assert.equal(validatePowerShellCommand('').ok, false);
  assert.equal(validatePowerShellCommand('').reason, 'empty_command');
  assert.equal(validatePowerShellCommand('   ').reason, 'empty_command');
  assert.equal(validatePowerShellCommand(null).ok, false);
  assert.equal(validatePowerShellCommand(42).ok, false);
  assert.equal(validatePowerShellCommand('Get-Date\0').reason, 'null_byte');
  assert.equal(validatePowerShellCommand('a'.repeat(MAX_COMMAND_LENGTH + 1)).reason, 'too_long');
  assert.equal(validatePowerShellCommand('a'.repeat(MAX_COMMAND_LENGTH)).ok, true);

  const defaults = validatePowerShellCommand('Get-Date');
  assert.equal(defaults.ok, true);
  assert.equal(defaults.timeoutMs, DEFAULT_COMMAND_TIMEOUT_MS);
  assert.equal(defaults.highRisk, false);
  assert.deepEqual(defaults.risks, []);
  assert.equal(validatePowerShellCommand('Get-Date', { timeoutMs: 5 }).timeoutMs, 1000);
  assert.equal(validatePowerShellCommand('Get-Date', { timeoutMs: 999999 }).timeoutMs, 120000);
  assert.equal(validatePowerShellCommand('Get-Date', { timeoutMs: 45000 }).timeoutMs, 45000);
  assert.equal(validatePowerShellCommand('Get-Date', { timeoutMs: 'bad' }).timeoutMs, 30000);

  const risky = [
    'Remove-Item -Recurse -Path C:\\Temp\\*',
    'Remove-Item C:\\Temp\\* -Recurse',
    'Format-Volume -DriveLetter D',
    'Set-MpPreference -DisableRealtimeMonitoring $true',
    'Set-MpPreference -DisableRealtimeMonitoring 1',
    'reg delete HKCU\\Software\\Test /f',
    'bcdedit /set testsigning on',
  ];
  for (const command of risky) {
    const checked = validatePowerShellCommand(command);
    assert.equal(checked.ok, true, `expected a valid result for ${command}`);
    assert.equal(checked.highRisk, true, `expected highRisk for ${command}`);
    assert.ok(checked.risks.length > 0, `expected a risk label for ${command}`);
  }
  assert.equal(validatePowerShellCommand('Write-Output "hello"').highRisk, false);

  const unapproved = await runPowerShellCommand('Write-Output "should-not-run"', {
    approved: false,
    switches: { commands: true },
  });
  assert.equal(unapproved.ok, false);
  assert.equal(unapproved.reason, 'not_approved');
  assert.equal(unapproved.stdout, '');

  const switchOff = await runPowerShellCommand('Write-Output "should-not-run"', {
    approved: true,
    switches: { commands: false },
  });
  assert.equal(switchOff.ok, false);
  assert.equal(switchOff.reason, 'switch_off');

  const noSwitches = await runPowerShellCommand('Write-Output "should-not-run"', {
    approved: true,
  });
  assert.equal(noSwitches.reason, 'switch_off');

  const empty = await runPowerShellCommand('   ', {
    approved: true,
    switches: { commands: true },
  });
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'empty_command');

  const controller = new AbortController();
  controller.abort();
  const preAborted = await runPowerShellCommand('Write-Output "should-not-run"', {
    approved: true,
    switches: { commands: true },
    signal: controller.signal,
  });
  assert.equal(preAborted.ok, false);
  assert.equal(preAborted.aborted, true);
});

test('PowerShell runner runs a safe echo only with approval and the Commands switch on', async () => {
  const { runPowerShellCommand } = await import(moduleUrl);
  const result = await runPowerShellCommand('Write-Output "hybrid-echo-ok"', {
    approved: true,
    switches: { apps: false, files: false, chrome: false, commands: true, liveScreen: false },
    timeoutMs: 15000,
  });
  assert.equal(result.ok, true, `runner failed: ${result.reason} ${result.message} ${result.stderr}`);
  assert.equal(result.code, 0);
  assert.equal(result.stdout.includes('hybrid-echo-ok'), true, `stdout was ${result.stdout}`);
  assert.equal(result.timedOut, false);
  assert.equal(result.aborted, false);
  assert.equal(result.truncated, false);
  assert.equal(result.highRisk, false);
});

test('patch 49, IPC guards, preload/bridge helpers and This PC control center are wired', async () => {
  assert.equal(fs.existsSync(patchFile), true, 'patch 49 must exist');
  const patchText = await fs.promises.readFile(patchFile, 'utf8');
  for (const channel of [
    'myagent:computer:status',
    'myagent:computer:setSwitches',
    'myagent:computer:takeover',
    'myagent:computer:stopAll',
  ]) {
    assert.ok(patchText.includes(channel), `patch 49 must add ${channel}`);
  }
  assert.match(patchText, /new file mode 100644[\s\S]*src\/web\/components\/computer-use-control\.tsx/);
  assert.match(patchText, /new file mode 100644[\s\S]*src\/web\/components\/computer-use-control\.css/);
  assert.match(patchText, /desktop\/main\/main\.mjs/);
  assert.match(patchText, /desktop\/preload\/engine\.cjs/);
  assert.match(patchText, /src\/web\/lib\/myagent-desktop\.ts/);
  assert.match(patchText, /src\/web\/components\/account-settings\.tsx/);

  const main = read('desktop/main/main.mjs');
  assert.match(
    main,
    /import \{\n  loadComputerSwitches,\n  normalizeComputerSwitches,\n  runPowerShellCommand,\n  saveComputerSwitches,\n\} from '\.\/myagent\/computer-use-hybrid\.mjs';/,
  );
  assert.match(
    main,
    /function computerSwitchesPath\(\) \{\n  return join\(app\.getPath\('userData'\), 'computer-use-prefs\.json'\);\n\}/,
  );
  assert.match(main, /function activeMonitorInfo\(\) \{/);
  assert.match(main, /screen\.getPrimaryDisplay\(\)/);
  assert.match(main, /function abortComputerUseCommand\(\) \{/);
  assert.match(main, /controller\.abort\(\)/);
  assert.match(main, /async function computerUseStatus\(explicitSwitches\) \{/);

  for (const channel of ['status', 'setSwitches', 'takeover', 'stopAll']) {
    assert.match(
      main,
      new RegExp(
        `ipcMain\\.handle\\('myagent:computer:${channel}', async \\(event(?:, patch|, payload)?\\) => \\{\\n\\s+if \\(!isEngine\\(event\\)\\) throw new Error\\('This action is unavailable\\.'\\);`,
      ),
      `handler ${channel} must check isEngine(event)`,
    );
  }
  const start = main.indexOf("ipcMain.handle('myagent:computer:status'");
  const end = main.indexOf("ipcMain.handle('myagent:quickbar:status'");
  assert.ok(start > 0 && end > start, 'computer handlers must exist before the quick bar');
  const handlers = main.slice(start, end);
  assert.match(handlers, /saveComputerSwitches\(computerSwitchesPath\(\), patch\)/);
  assert.match(
    handlers,
    /\['apps', 'files', 'chrome', 'commands', 'liveScreen'\]\.includes\(key\)/,
  );
  assert.match(handlers, /typeof patch\[key\] !== 'boolean'/);
  assert.match(handlers, /typeof payload\.takenOver !== 'boolean'/);
  assert.match(handlers, /computerUsePaused = true/);
  assert.match(handlers, /abortComputerUseCommand\(\)/);
  assert.equal(handlers.includes('myagent:meetings'), false);

  const preload = read('desktop/preload/engine.cjs');
  assert.match(
    preload,
    /computerUse: \{\n    status: \(\) => invoke\('myagent:computer:status'\),\n    setSwitches: \(patch\) => invoke\('myagent:computer:setSwitches', patch\),\n    takeover: \(payload\) => invoke\('myagent:computer:takeover', payload\),\n    stopAll: \(\) => invoke\('myagent:computer:stopAll'\),\n  \},/,
  );

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'computerUse?: {',
    'status(): Promise<MyAgentComputerStatus>;',
    'setSwitches(patch: Partial<MyAgentComputerSwitches>): Promise<MyAgentComputerStatus>;',
    'takeover(payload: { takenOver: boolean }): Promise<MyAgentComputerStatus>;',
    'stopAll(): Promise<MyAgentComputerStatus>;',
    'export type MyAgentComputerSwitchKey',
    'export type MyAgentComputerSwitches',
    'export type MyAgentComputerMonitor',
    'export type MyAgentComputerStatus',
    'export async function myAgentComputerStatus',
    'export async function myAgentComputerSetSwitches',
    'export async function myAgentComputerTakeover',
    'export async function myAgentComputerStopAll',
  ]) {
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }
  assert.equal(bridge.includes('myagent:computer:'), false, 'the renderer bridge must not name IPC channels');

  const settings = read('src/web/components/account-settings.tsx');
  assert.match(
    settings,
    /import \{ ComputerUseControl \} from '\.\/computer-use-control';/,
  );
  assert.match(
    settings,
    /<ComputerUseSettings \/>\n\s+<ComputerUseControl \/>\n\s+<ChromeBrowserSettings \/>/,
  );

  const component = read('src/web/components/computer-use-control.tsx');
  for (const needed of [
    'This PC',
    'My Agent never controls itself, passwords, banks, or UAC.',
    'Apps',
    'Files',
    'Chrome',
    'Commands',
    'Live screen',
    'Take over',
    'Give back',
    'Stop everything',
    'myAgentComputerStatus',
    'myAgentComputerSetSwitches',
    'myAgentComputerTakeover',
    'myAgentComputerStopAll',
    'variant="destructive"',
    'aria-live="polite"',
    'role="status"',
  ]) {
    assert.ok(component.includes(needed), `computer use control is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(component), false, 'the component must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(component), false, 'the component must not say old names');
  assert.equal(component.includes('myagent:computer:'), false, 'the component must not name IPC channels');
  assert.equal(component.includes('authToken') || component.includes('engineOrigin'), false);

  const css = read('src/web/components/computer-use-control.css');
  assert.match(css, /\.cu-panel/);
  assert.match(css, /--color-bg-raised/);
  assert.match(css, /--color-text-secondary/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /prefers-reduced-motion/);

  const moduleText = fs.readFileSync(modulePath, 'utf8');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(moduleText), false, 'the module must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(moduleText), false, 'the module must not carry old names');
  assert.equal(moduleText.includes('authToken') || moduleText.includes('engineOrigin'), false);
  assert.equal(
    /from ['"]electron['"]/.test(moduleText),
    false,
    'the hybrid module must not import Electron',
  );
  for (const exported of [
    'export const DEFAULT_COMPUTER_SWITCHES = Object.freeze({',
    'export async function loadComputerSwitches',
    'export async function saveComputerSwitches',
    'export function createSnapshotRegistry',
    'export function validateSnapshotRef',
    'export function evaluateComputerActionPolicy',
    'export function evaluateMouseTakeover',
    'export function validatePowerShellCommand',
    'export async function runPowerShellCommand',
  ]) {
    assert.ok(moduleText.includes(exported), `hybrid module is missing: ${exported}`);
  }

  const check = fs.readFileSync(path.join(appRoot, 'check.mjs'), 'utf8');
  const partsBlock = check.slice(
    check.indexOf('const myagentParts = ['),
    check.indexOf('for (const part of myagentParts)'),
  );
  assert.match(partsBlock, /'computer-use-hybrid\.mjs'/, 'check.mjs must require computer-use-hybrid.mjs');
  const prepared = path.join(nodDir(), 'desktop', 'main', 'myagent', 'computer-use-hybrid.mjs');
  assert.equal(fs.existsSync(prepared), true, 'the module must be copied into the prepared main process');
  assert.equal(
    fs.readFileSync(prepared, 'utf8'),
    moduleText,
    'the prepared module must match app/computer-use-hybrid.mjs',
  );
});
