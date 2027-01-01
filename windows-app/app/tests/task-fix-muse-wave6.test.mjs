// TASK-FIX-MUSE-WAVE6 regression tests for the Wave 6 review findings in windows-app:
// H2 strict owner origin, H3 kind-derived capability, H4 paused/taken-over state
// and controller wiring, M6 base-dir-safe meeting audio cleanup, M7 full process
// tree termination, L1 reserved device download names, L2 unsafe URL characters,
// and L6 bracket-aware IPv6 host extraction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot } from './helpers.mjs';

const hybridUrl = pathToFileURL(path.join(appRoot, 'app', 'computer-use-hybrid.mjs')).href;
const meetingUrl = pathToFileURL(path.join(appRoot, 'app', 'meeting-notes.mjs')).href;
const trustUrl = pathToFileURL(path.join(appRoot, 'app', 'trust-health.mjs')).href;
const connectCode = await import(
  pathToFileURL(path.join(appRoot, 'app', 'connect-code.mjs')).href
);
const patchFile = path.join(appRoot, 'rebrand', 'patches', '49-task-3c-computer-use.patch');

async function tempDir(prefix) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
  return {
    dir,
    async cleanup() {
      await fs.promises.rm(dir, { recursive: true, force: true });
    },
  };
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error && error.code === 'EPERM';
  }
}

async function waitFor(predicate, timeoutMs = 5000, pollMs = 100) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return Boolean(await predicate());
}

const ALL_ON = { apps: true, files: true, chrome: true, commands: true, liveScreen: true };

function ownerRead(extra = {}) {
  return {
    origin: 'owner',
    capability: 'apps',
    kind: 'read',
    processName: 'notepad.exe',
    windowTitle: 'Notes',
    ...extra,
  };
}

test('H2: only an exact owner origin is allowed for computer use', async () => {
  const { evaluateComputerActionPolicy } = await import(hybridUrl);
  for (const origin of [
    undefined,
    null,
    '',
    '   ',
    'chat_handoff',
    'proactive',
    'external',
    'trigger',
    'OWNER',
    'Owner',
    42,
    {},
  ]) {
    const action = ownerRead();
    if (origin === undefined) delete action.origin;
    else action.origin = origin;
    const answer = evaluateComputerActionPolicy(action, ALL_ON);
    assert.equal(answer.allowed, false, `origin ${JSON.stringify(origin)} must be blocked`);
    assert.equal(answer.reason, 'blocked_origin');
  }
  const owner = evaluateComputerActionPolicy(ownerRead(), ALL_ON);
  assert.equal(owner.allowed, true);
  assert.equal(owner.capability, 'apps');
});

test('H3: capability is derived strictly from kind and cannot be overridden', async () => {
  const { evaluateComputerActionPolicy } = await import(hybridUrl);
  const mismatches = [
    { kind: 'command', capability: 'apps', command: 'Get-Date' },
    { kind: 'file_write', capability: 'chrome', path: 'C:\\Temp\\note.txt' },
    { kind: 'read', capability: 'commands' },
    { kind: 'install', capability: 'files', package: 'Notepad++' },
  ];
  for (const extra of mismatches) {
    const answer = evaluateComputerActionPolicy(ownerRead(extra), ALL_ON);
    assert.equal(answer.allowed, false, `mismatch ${JSON.stringify(extra)} must be blocked`);
    assert.equal(answer.reason, 'capability_mismatch');
  }
  // Even when only the wrong capability switch is on, the action stays blocked.
  const wrongSwitchOnly = evaluateComputerActionPolicy(
    ownerRead({ kind: 'command', capability: 'apps', command: 'Get-Date' }),
    { apps: true },
  );
  assert.equal(wrongSwitchOnly.allowed, false);
  assert.equal(wrongSwitchOnly.reason, 'capability_mismatch');
  const matching = evaluateComputerActionPolicy(
    ownerRead({ kind: 'command', capability: 'commands', command: 'Get-Date' }),
    { commands: true },
  );
  assert.equal(matching.allowed, true);
  assert.equal(matching.capability, 'commands');
  assert.equal(matching.requiresApproval, true);
});

test('H4: paused and taken-over states block actions and commands', async () => {
  const { evaluateComputerActionPolicy, runPowerShellCommand } = await import(hybridUrl);
  const paused = evaluateComputerActionPolicy(ownerRead(), ALL_ON, { paused: true });
  assert.equal(paused.allowed, false);
  assert.equal(paused.reason, 'blocked_paused');
  const takenOver = evaluateComputerActionPolicy(ownerRead(), ALL_ON, { takenOver: true });
  assert.equal(takenOver.allowed, false);
  assert.equal(takenOver.reason, 'blocked_taken_over');
  const both = evaluateComputerActionPolicy(ownerRead(), ALL_ON, {
    paused: true,
    takenOver: true,
  });
  assert.equal(both.reason, 'blocked_taken_over');
  assert.equal(evaluateComputerActionPolicy(ownerRead(), ALL_ON, { paused: false }).allowed, true);

  const pausedRun = await runPowerShellCommand('Write-Output "must-not-run"', {
    approved: true,
    switches: { commands: true },
    paused: true,
  });
  assert.equal(pausedRun.ok, false);
  assert.equal(pausedRun.reason, 'blocked_paused');
  assert.equal(pausedRun.stdout, '');
  const takenOverRun = await runPowerShellCommand('Write-Output "must-not-run"', {
    approved: true,
    switches: { commands: true },
    takenOver: true,
  });
  assert.equal(takenOverRun.ok, false);
  assert.equal(takenOverRun.reason, 'blocked_taken_over');
  assert.equal(takenOverRun.stdout, '');
});

test('H4: patch 49 assigns and clears the command AbortController and aborts on safety controls', async () => {
  const patchText = await fs.promises.readFile(patchFile, 'utf8');
  for (const needed of [
    'const controller = new AbortController();',
    'computerCommandController = controller;',
    'signal: controller.signal,',
    'if (computerCommandController === controller) computerCommandController = null;',
    'runPowerShellCommand(command, {',
    "ipcMain.handle('myagent:computer:runCommand'",
    'if (patch.commands === false) abortComputerUseCommand();',
    'abortComputerUseCommand();',
  ]) {
    assert.ok(patchText.includes(needed), `patch 49 is missing: ${needed}`);
  }
  assert.match(
    patchText,
    /\+\s+computerUseTakenOver = payload\.takenOver;\n\+\s+computerUsePaused = payload\.takenOver;\n\+\s+abortComputerUseCommand\(\);/,
  );
  assert.match(
    patchText,
    /\+\s+computerUsePaused = true;\n\+\s+abortComputerUseCommand\(\);/,
  );
});

test('M6: audio cleanup refuses paths outside the base folder and non-regular files', async () => {
  const { finalizeMeetingAudioCleanup, cleanupMeetingAudioDirectory } = await import(meetingUrl);
  const temp = await tempDir('wave6-audio-');
  try {
    const base = path.join(temp.dir, 'meeting-audio');
    const outsideDir = path.join(temp.dir, 'outside');
    await fs.promises.mkdir(base, { recursive: true });
    await fs.promises.mkdir(outsideDir, { recursive: true });
    const insideFile = path.join(base, 'inside.webm');
    const outsideFile = path.join(outsideDir, 'outside.webm');
    await fs.promises.writeFile(insideFile, 'audio');
    await fs.promises.writeFile(outsideFile, 'keep me');

    const outside = await finalizeMeetingAudioCleanup(outsideFile, base);
    assert.equal(outside.deleted, false);
    assert.equal(outside.reason, 'outside_base_dir');
    assert.equal(fs.existsSync(outsideFile), true, 'a file outside the base folder must stay');

    const sibling = await finalizeMeetingAudioCleanup(`${base}-other.webm`, base);
    assert.equal(sibling.deleted, false);
    assert.equal(sibling.reason, 'outside_base_dir');

    const folder = path.join(base, 'folder');
    await fs.promises.mkdir(folder);
    const nonRegular = await finalizeMeetingAudioCleanup(folder, base);
    assert.equal(nonRegular.deleted, false);
    assert.equal(nonRegular.reason, 'not_regular_file');
    assert.equal(fs.existsSync(folder), true);

    let linkPath = '';
    try {
      linkPath = path.join(base, 'link.webm');
      await fs.promises.symlink(outsideFile, linkPath);
    } catch (error) {
      if (error && (error.code === 'EPERM' || error.code === 'EACCES' || error.code === 'EINVAL')) {
        try {
          linkPath = path.join(base, 'link-dir');
          await fs.promises.symlink(outsideDir, linkPath, 'junction');
        } catch {
          linkPath = '';
        }
      } else {
        throw error;
      }
    }
    if (linkPath) {
      const symlink = await finalizeMeetingAudioCleanup(linkPath, base);
      assert.equal(symlink.deleted, false);
      assert.equal(symlink.reason, 'not_regular_file');
      assert.equal(fs.existsSync(outsideFile), true, 'a link target must stay');
    }

    const inside = await finalizeMeetingAudioCleanup(insideFile, base);
    assert.equal(inside.deleted, true);
    assert.equal(fs.existsSync(insideFile), false);

    await fs.promises.writeFile(path.join(base, 'one.webm'), 'a');
    await fs.promises.writeFile(path.join(base, 'two.webm'), 'b');
    const cleaned = await cleanupMeetingAudioDirectory(base);
    assert.equal(cleaned.deleted, 2);
    const remaining = (await fs.promises.readdir(base)).sort();
    const expectedRemaining = ['folder', ...(linkPath ? [path.basename(linkPath)] : [])].sort();
    assert.deepEqual(remaining, expectedRemaining);
  } finally {
    await temp.cleanup();
  }
});

test('M7: timeout and abort stop the whole PowerShell process tree', async () => {
  const { runPowerShellCommand } = await import(hybridUrl);
  const temp = await tempDir('wave6-tree-');
  try {
    const pidFile = path.join(temp.dir, 'child.pid');
    const escaped = pidFile.replace(/'/g, "''");
    const command = [
      "$p = Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 60' -PassThru -WindowStyle Hidden",
      `Set-Content -Path '${escaped}' -Value $p.Id`,
      'Wait-Process -Id $p.Id',
    ].join('; ');

    const timedOut = await runPowerShellCommand(command, {
      approved: true,
      switches: { commands: true },
      timeoutMs: 3500,
    });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.timedOut, true);
    assert.equal(timedOut.reason, 'timeout');
    assert.ok(
      await waitFor(() => fs.existsSync(pidFile), 2000, 50),
      'the child process must have started',
    );
    const timedOutPid = Number((await fs.promises.readFile(pidFile, 'utf8')).trim());
    assert.ok(Number.isInteger(timedOutPid) && timedOutPid > 0, 'child PID must be valid');
    assert.equal(
      await waitFor(() => !processAlive(timedOutPid), 5000),
      true,
      'the child of a timed-out command must not keep running',
    );

    const abortPidFile = path.join(temp.dir, 'abort-child.pid');
    const abortEscaped = abortPidFile.replace(/'/g, "''");
    const abortCommand = [
      `$p = Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 60' -PassThru -WindowStyle Hidden`,
      `Set-Content -Path '${abortEscaped}' -Value $p.Id`,
      'Wait-Process -Id $p.Id',
    ].join('; ');
    const controller = new AbortController();
    const pending = runPowerShellCommand(abortCommand, {
      approved: true,
      switches: { commands: true },
      timeoutMs: 30000,
      signal: controller.signal,
    });
    assert.ok(
      await waitFor(() => fs.existsSync(abortPidFile), 5000, 50),
      'the child process must start before abort',
    );
    controller.abort();
    const aborted = await pending;
    assert.equal(aborted.ok, false);
    assert.equal(aborted.aborted, true);
    assert.equal(aborted.reason, 'aborted');
    const abortPid = Number((await fs.promises.readFile(abortPidFile, 'utf8')).trim());
    assert.ok(Number.isInteger(abortPid) && abortPid > 0, 'aborted child PID must be valid');
    assert.equal(
      await waitFor(() => !processAlive(abortPid), 5000),
      true,
      'the child of an aborted command must not keep running',
    );
  } finally {
    await temp.cleanup();
  }
});

test('L1: Windows reserved device names never leave the download filename resolver', async () => {
  const { resolveDownloadFilename } = await import(meetingUrl);
  const cases = [
    [{ suggestedFilename: 'CON' }, '_CON'],
    [{ suggestedFilename: 'con' }, '_con'],
    [{ suggestedFilename: 'PRN' }, '_PRN'],
    [{ suggestedFilename: 'AUX' }, '_AUX'],
    [{ suggestedFilename: 'NUL.txt' }, '_NUL.txt'],
    [{ suggestedFilename: 'COM1' }, '_COM1'],
    [{ suggestedFilename: 'com1', mimeType: 'text/plain' }, '_com1.txt'],
    [{ suggestedFilename: 'LPT9.pdf' }, '_LPT9.pdf'],
    [{ url: 'https://example.test/files/prn', mimeType: 'image/png' }, '_prn.png'],
    [{ suggestedFilename: 'CONSOLE.txt' }, 'CONSOLE.txt'],
    [{ suggestedFilename: 'console' }, 'console'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(resolveDownloadFilename(input), expected, JSON.stringify(input));
  }
});

test('L2: proof URLs with quotes, angle brackets or backticks are rejected', async () => {
  const { evaluateCompletionProof } = await import(trustUrl);
  const badUrls = [
    'https://example.test/a"b',
    "https://example.test/a'b",
    'https://example.test/a<b',
    'https://example.test/a>b',
    'https://example.test/a`b',
    'https://example.test/end"',
    "https://example.test/end'",
  ];
  for (const url of badUrls) {
    const proof = evaluateCompletionProof({ receiptUrl: url });
    assert.equal(proof.status, 'unconfirmed', `${url} must be rejected`);
    assert.deepEqual(proof.proofs, []);
    const inText = evaluateCompletionProof({ summary: `Receipt: ${url}` });
    assert.equal(
      inText.proofs.some((item) => item.value === url),
      false,
      `${url} must not become a proof link`,
    );
  }
  const good = evaluateCompletionProof({ receiptUrl: 'https://example.test/receipt/42' });
  assert.equal(good.status, 'confirmed');
});

test('L6: bracketed IPv6 loopback address defaults to plain http like the phone app', () => {
  assert.deepEqual(connectCode.normalizeConnectAddress('[::1]:4310'), {
    ok: true,
    url: 'http://[::1]:4310',
  });
  assert.deepEqual(connectCode.normalizeConnectAddress('http://[::1]:4310'), {
    ok: true,
    url: 'http://[::1]:4310',
  });
  assert.deepEqual(connectCode.normalizeConnectAddress('localhost:4310'), {
    ok: true,
    url: 'http://localhost:4310',
  });
  assert.equal(connectCode.normalizeConnectAddress('::1').ok, false);
  assert.equal(connectCode.normalizeConnectAddress('example.com:4310').ok, true);
  assert.deepEqual(connectCode.normalizeConnectAddress('example.com:4310'), {
    ok: true,
    url: 'https://example.com:4310',
  });
});
