// Probe installer test for the real installer script: the same
// windows-installer.nsi with its own probe names and a tiny payload, built
// with the NSIS build image (myagent-build-*). It checks that:
// - a running installed app is closed by CloseNod, the files are replaced,
//   and the app is started again;
// - a silent install starts the app by itself;
// - a failing --register-keeper does not fail the install.
// No real My Agent files, login entries, scheduled tasks or registry keys are
// used: the probe keeps its own names and the probe script has the shortcut
// and registry lines removed so it stays inside the test folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import nodeOs from 'node:os';
import path from 'node:path';
import { appRoot, nodDir, sleep, waitFor } from './helpers.mjs';

const installerScript = path.join(nodDir(), 'desktop', 'scripts', 'windows-installer.nsi');
const iconFile = path.join(appRoot, 'brand', 'my-agent.ico');
const NSIS_IMAGE = 'myagent-build-nsis';


const HOLD_SOURCE = `using System;
using System.IO;
using System.Threading;

public static class Program
{
    public static int Main(string[] args)
    {
        File.WriteAllText(args[2], "holding");
        using (FileStream stream = new FileStream(args[0], FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        {
            Thread.Sleep(int.Parse(args[1]));
        }
        return 0;
    }
}
`;

const PAYLOAD_SOURCE = `using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

public static class Program
{
    public static int Main(string[] args)
    {
        string found = string.Join(" ", args);
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        // Like the real app: --quit is handed to the running copy through a small signal.
        if (found.Contains("--quit"))
        {
            File.WriteAllText(Path.Combine(dir, "quit.signal"), "quit");
            return 0;
        }
        if (found.Contains("--register-keeper"))
        {
            File.WriteAllText(Path.Combine(dir, "register-call.txt"), found);
            return 1;
        }
        if (found.Contains("--unregister-keeper"))
        {
            File.WriteAllText(Path.Combine(dir, "unregister-call.txt"), found);
            return 0;
        }
        File.WriteAllText(Path.Combine(dir, "started.txt"), Process.GetCurrentProcess().Id + Environment.NewLine + found);
        while (!File.Exists(Path.Combine(dir, "quit.signal"))) Thread.Sleep(100);
        File.Delete(Path.Combine(dir, "quit.signal"));
        return 0;
    }
}
`;

function probeScript() {
  const source = fs.readFileSync(installerScript, 'utf8');
  const renamed = source
    .replaceAll('My-Agent-Runtime-win32-x64.tar.gz', 'MyAgentProbe-Runtime.tar.gz')
    .replace(/My Agent|MyAgent/g, 'MyAgentProbe')
    .replace(/myagent/g, 'myagentprobe');
  // Keep the probe away from the user's Desktop, Start Menu and registry.
  return renamed
    .split('\n')
    .filter(
      (line) =>
        !/^\s*(?:CreateShortcut|WriteRegStr|WriteRegDWORD|DeleteRegValue|DeleteRegKey)\b/.test(line),
    )
    .join('\n');
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 300_000, ...options });
  if (result.error) throw result.error;
  return result;
}

function isAlive(pid) {
  const result = run('tasklist.exe', ['/FI', `PID eq ${pid}`, '/NH', '/FO', 'CSV'], {
    windowsHide: true,
  });
  return new RegExp(`"${pid}"`).test(result.stdout || '');
}

function killTree(pid) {
  if (!pid) return;
  spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
    windowsHide: true,
    stdio: 'ignore',
  });
}

test('installer closes a running probe app, replaces it, and a silent install starts it again', { timeout: 240_000 }, async () => {
  const base = fs.mkdtempSync(path.join(nodeOs.tmpdir(), 'myagent-probe-'));
  const installDir = path.join(base, 'install');
  let oldPid;
  let newPid;
  let holderPid;
  try {
    assert.equal(
      fs.existsSync(path.join(nodDir(), 'dist', 'windows')),
      true,
      'Run "node build.mjs" first; the build folder is missing.',
    );
    // Build the tiny probe payload with the .NET Framework compiler.
    const payloadDir = path.join(base, 'payload');
    fs.mkdirSync(path.join(payloadDir, 'resources', 'engine', 'src', 'shared'), {
      recursive: true,
    });
    const sourcePath = path.join(base, 'Probe.cs');
    fs.writeFileSync(sourcePath, PAYLOAD_SOURCE);
    const csc = path.join(
      process.env.SystemRoot || 'C:\\Windows',
      'Microsoft.NET',
      'Framework64',
      'v4.0.30319',
      'csc.exe',
    );
    const compiled = run(csc, [
      '/nologo',
      '/target:exe',
      `/out:${path.join(payloadDir, 'MyAgentProbe.exe')}`,
      sourcePath,
    ]);
    assert.equal(compiled.status, 0, `csc failed: ${compiled.stdout}\n${compiled.stderr}`);
    fs.writeFileSync(
      path.join(payloadDir, 'resources', 'engine', 'src', 'shared', 'app-pages.json'),
      '{}\n',
    );
    fs.mkdirSync(path.join(payloadDir, 'resources', 'engine', 'windows-runtime'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(payloadDir, 'resources', 'engine', 'windows-runtime', 'manifest.json'),
      '{}\n',
    );
    fs.writeFileSync(path.join(base, 'probe-runtime.tar.gz'), 'probe-runtime\n');
    fs.copyFileSync(iconFile, path.join(base, 'icon.ico'));
    fs.writeFileSync(path.join(base, 'probe.nsi'), probeScript());
    const scriptText = fs.readFileSync(path.join(base, 'probe.nsi'), 'utf8');
    assert.ok(scriptText.includes('/TIMEOUT=45000'), 'the probe script has the keeper timeout');
    assert.ok(!scriptText.includes('My Agent'), 'the probe script has no My Agent names');

    const image = run('docker', ['image', 'inspect', NSIS_IMAGE], { windowsHide: true });
    assert.equal(
      image.status,
      0,
      `the ${NSIS_IMAGE} image is missing; run "node build.mjs" first.`,
    );
    const built = run('docker', [
      'run',
      '--rm',
      '--name',
      `myagent-build-probe-${process.pid}`,
      '-v',
      `${base}:/work`,
      '-w',
      '/work',
      NSIS_IMAGE,
      'makensis',
      '-DOUTPUT=/work/MyAgentProbe-Setup.exe',
      '-DVERSION=0.0.1',
      '-DICON=/work/icon.ico',
      '-DAPP_DIR=/work/payload',
      '-DRUNTIME_ARCHIVE=/work/probe-runtime.tar.gz',
      '/work/probe.nsi',
    ]);
    assert.equal(built.status, 0, `makensis failed: ${built.stdout}\n${built.stderr}`);
    const installer = path.join(base, 'MyAgentProbe-Setup.exe');
    assert.ok(fs.existsSync(installer), 'the probe installer was not built');

    // An older probe install with the app running.
    fs.mkdirSync(installDir, { recursive: true });
    fs.writeFileSync(path.join(installDir, '.myagentprobe-installation'), 'myagentprobe-win32-x64');
    fs.copyFileSync(path.join(payloadDir, 'MyAgentProbe.exe'), path.join(installDir, 'MyAgentProbe.exe'));
    const oldApp = spawn(path.join(installDir, 'MyAgentProbe.exe'), [], {
      cwd: installDir,
      stdio: 'ignore',
      windowsHide: true,
    });
    oldPid = oldApp.pid;
    const startedFile = path.join(installDir, 'started.txt');
    assert.equal(await waitFor(() => fs.existsSync(startedFile), 10_000, 100), true, 'the old probe app did not start');
    assert.equal(Number(fs.readFileSync(startedFile, 'utf8').split(/\r?\n/)[0]), oldPid);
    fs.rmSync(startedFile, { force: true });

    // A fake process from the install folder holds a file in the old resources
    // for a few seconds. The installer must wait for it and retry before it
    // replaces the files, not fail and leave the app closed.
    const holdDir = path.join(base, 'hold-payload');
    fs.mkdirSync(holdDir, { recursive: true });
    const holdSource = path.join(base, 'Hold.cs');
    fs.writeFileSync(holdSource, HOLD_SOURCE);
    const heldFile = path.join(installDir, 'resources', 'engine', 'held.txt');
    fs.mkdirSync(path.dirname(heldFile), { recursive: true });
    fs.writeFileSync(heldFile, 'old data\n');
    const holderExe = path.join(installDir, 'MyAgentProbeHold.exe');
    const holdCompiled = run(csc, ['/nologo', '/target:exe', `/out:${holderExe}`, holdSource]);
    assert.equal(holdCompiled.status, 0, `csc hold failed: ${holdCompiled.stdout}\n${holdCompiled.stderr}`);
    const holdMarker = path.join(base, 'holding.txt');
    const holderPidFile = path.join(base, 'holder.pid');
    const holder = spawn(holderExe, [heldFile, '4000', holdMarker], {
      cwd: base,
      stdio: 'ignore',
      windowsHide: true,
    });
    holderPid = holder.pid;
    fs.writeFileSync(holderPidFile, String(holder.pid));
    assert.equal(await waitFor(() => fs.existsSync(holdMarker), 10_000, 100), true, 'the file holder did not start');
    const holdStarted = Date.now();

    // The installer starts the app and exits; use no pipes so the wait ends
    // when the installer ends, not when the started app closes them.
    const install = run(installer, ['/S', `/D=${installDir}`], {
      cwd: base,
      windowsHide: true,
      timeout: 120_000,
      stdio: 'ignore',
    });
    assert.equal(install.status, 0, 'the silent install failed');
    const heldMs = Date.now() - holdStarted;
    assert.ok(heldMs >= 2500, `the installer did not wait for the file holder (${heldMs} ms)`);
    assert.equal(fs.existsSync(heldFile), false, 'the old held file was left behind');
    assert.equal(fs.existsSync(path.join(installDir, 'resources', 'engine', 'src', 'shared', 'app-pages.json')), true, 'the new resources were not extracted after the wait');

    assert.equal(await waitFor(() => !isAlive(oldPid), 10_000, 200), true, 'the running probe app was not closed');
    assert.equal(
      await waitFor(() => fs.existsSync(startedFile), 15_000, 200),
      true,
      'the silent install did not start the app again',
    );
    newPid = Number(fs.readFileSync(startedFile, 'utf8').split(/\r?\n/)[0]);
    assert.notEqual(newPid, oldPid, 'the started app is still the old process');
    assert.equal(isAlive(newPid), true, 'the started app is not running');
    assert.ok(
      fs.existsSync(path.join(installDir, 'resources', 'engine', 'src', 'shared', 'app-pages.json')),
      'the payload files were not installed',
    );
    const registerCall = path.join(installDir, 'register-call.txt');
    assert.equal(
      fs.existsSync(registerCall),
      true,
      'the installer did not run the keeper registration',
    );
    assert.ok(
      fs.readFileSync(registerCall, 'utf8').includes('--register-keeper'),
      'the keeper registration flag was not passed',
    );
  } finally {
    try { if (typeof holderPid === 'number') killTree(holderPid); } catch {}
    killTree(oldPid);
    killTree(newPid);
    await sleep(400);
    try {
      fs.rmSync(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    } catch {
      // A locked file can stay in the temporary folder for a moment.
    }
  }
});
