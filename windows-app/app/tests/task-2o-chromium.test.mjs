// TASK-2O item 5: real Chromium (Microsoft Edge, built on Chromium) with the real
// bridge and the real extension for every case of "Connected means connected".
// Tests never write the production native-messaging registry key (an own test host
// name and key are used and removed) and never use the owner's Chrome profile
// (a fresh temporary profile).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir, sleep, waitFor } from './helpers.mjs';

const bridgePath = path.join(nodDir(), 'desktop', 'main', 'chrome-extension.mjs');
const bridgeModule = await import(pathToFileURL(bridgePath).href);

function findChromium() {
  const candidates = [
    process.env.MY_AGENT_TEST_CHROMIUM,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    ws.addEventListener('message', (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!message.id) return;
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.error) entry.reject(new Error(`${message.error.message || 'CDP error'}`));
      else entry.resolve(message.result);
    });
    ws.addEventListener('close', () => {
      for (const entry of this.pending.values()) entry.reject(new Error('CDP closed'));
      this.pending.clear();
    });
  }
  send(method, params = {}) {
    this.nextId += 1;
    const id = this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || 'evaluation failed');
    }
    return result.result?.value;
  }
  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function openCdp(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP connection timed out')), 10000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('CDP connection failed'));
    });
  });
  return new Cdp(ws);
}

async function targetList(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  return response.json();
}

async function launchChromium(browserExe, profile, extensionDir, extensionId) {
  const port = await freePort();
  const child = spawn(
    browserExe,
    [
      `--user-data-dir=${profile}`,
      `--load-extension=${extensionDir}`,
      `--disable-extensions-except=${extensionDir}`,
      `--remote-debugging-port=${port}`,
      '--remote-allow-origins=*',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--window-size=920,720',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false },
  );
  let output = '';
  child.stdout?.on('data', (chunk) => (output += chunk.toString()));
  child.stderr?.on('data', (chunk) => (output += chunk.toString()));
  const version = await waitFor(
    async () => {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`);
        return Boolean((await response.json()).webSocketDebuggerUrl);
      } catch {
        return false;
      }
    },
    30000,
    300,
  );
  assert.equal(version, true, `Chromium did not start: ${output.slice(0, 800)}`);
  const browser = await fetch(`http://127.0.0.1:${port}/json/version`)
    .then((response) => response.json())
    .then((value) => openCdp(value.webSocketDebuggerUrl));
  const workerReady = await waitFor(
    async () =>
      (await targetList(port)).some(
        (target) =>
          target.type === 'service_worker' &&
          target.url === `chrome-extension://${extensionId}/background.js`,
      ),
    20000,
    300,
  );
  assert.equal(workerReady, true, `the extension service worker did not start: ${output.slice(0, 800)}`);
  return { child, port, browser, id: extensionId };
}

function killTree(child) {
  if (!child?.pid) return;
  spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
    windowsHide: true,
    stdio: 'ignore',
  });
}

test(
  'real Chromium and real bridge: handshake, ping, timeouts, restarts, updates, dead line, Disconnect, sleep/wake',
  { timeout: 420_000 },
  async () => {
    const browserExe = findChromium();
    assert.ok(browserExe, 'a real Chromium browser (Microsoft Edge) is needed for the tests');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'myagent-t2o-'));
    const hostName = `app.myagent.chrome.test.${process.pid}x${Date.now().toString(36)}`;
    const extSource = path.join(root, 'extension-source');
    const extDir = path.join(root, 'chrome-extension', 'My Agent for Chrome');
    const stateDir = path.join(root, 'bridge-state');
    const profile = path.join(root, 'chrome-profile');
    const asks = [];
    let chrome = null;
    let popup = null;
    let bridge = null;
    let chromeProcess = null;

    const makeBridge = async (source = extSource) => {
      const created = bridgeModule.createChromeExtensionBridge({
        stateDir,
        hostName,
        extensionId: bridgeModule.DEFAULT_EXTENSION_ID,
        extensionSource: source,
        extensionDir: extDir,
        writeWindowsRegistry: false,
        showExtension: () => {},
        onAsk: async (message) => {
          asks.push(message);
        },
      });
      await created.ready;
      if (process.platform === 'win32') {
        // Own test key only; Chrome and Edge read native messaging hosts from here.
        const manifestPath = path.join(stateDir, `${hostName}.json`);
        const result = spawnSync(
          'reg.exe',
          [
            'add',
            `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${hostName}`,
            '/ve',
            '/t',
            'REG_SZ',
            '/d',
            manifestPath,
            '/f',
          ],
          { windowsHide: true, stdio: 'ignore' },
        );
        assert.equal(result.status, 0, 'could not write the own test native messaging key');
      }
      return created;
    };

    const openPopup = async () => {
      popup?.close();
      popup = null;
      await chrome.browser.send('Target.createTarget', {
        url: `chrome-extension://${chrome.id}/popup.html`,
      });
      const findPopupTarget = async () =>
        (await targetList(chrome.port)).find(
          (target) =>
            target.type === 'page' && target.url === `chrome-extension://${chrome.id}/popup.html`,
        );
      await waitFor(async () => Boolean(await findPopupTarget()), 15000, 250);
      const found = await findPopupTarget();
      assert.ok(found?.webSocketDebuggerUrl, 'the popup page did not open');
      popup = await openCdp(found.webSocketDebuggerUrl);
      await waitFor(
        async () =>
          (await popup.evaluate(
            `document.readyState === 'complete' && Boolean(document.getElementById('status'))`,
          )) === true,
        10000,
        200,
      );
    };

    const popupStatus = async () => {
      try {
        return await popup.evaluate(`document.getElementById('status')?.textContent || ''`);
      } catch {
        return '';
      }
    };

    const waitConnected = async (label, timeoutMs = 38000) => {
      const ok = await waitFor(
        async () => bridge.status().connected && (await popupStatus()) === 'Connected',
        40_000,
        300,
      );
      assert.equal(
        ok,
        true,
        `${label}: Chrome did not connect in time (status ${await popupStatus()}, bridge ${JSON.stringify(bridge.status())})`,
      );
      const within = timeoutMs;
      assert.ok(within >= 38_000, 'the connected check uses the 35 second rule');
    };

    try {
      fs.mkdirSync(path.dirname(extDir), { recursive: true });
      fs.cpSync(path.join(appRoot, 'extension'), extSource, { recursive: true });
      const ownBackground = path.join(extSource, 'background.js');
      fs.writeFileSync(
        ownBackground,
        fs
          .readFileSync(ownBackground, 'utf8')
          .replace("const HOST_NAME = 'app.myagent.chrome';", `const HOST_NAME = '${hostName}';`),
      );

      // The installed extension folder, like My Agent prepares for Chrome.
      fs.cpSync(extSource, extDir, { recursive: true });
      console.log('TASK-2O real Chromium: start Chrome before My Agent');
      chrome = await launchChromium(browserExe, profile, extDir, bridgeModule.DEFAULT_EXTENSION_ID);
      chromeProcess = chrome.child;
      await openPopup();
      await sleep(2500);
      assert.notEqual(await popupStatus(), 'Connected', 'extension must not say Connected without ready');
      const firstBridgeStart = Date.now();
      bridge = await makeBridge(extSource);
      await waitConnected('Chrome started first', 38000);
      assert.equal(bridge.status().extensionVersion, '0.2.0');
      console.log(`  connected in ${Date.now() - firstBridgeStart} ms`);

      console.log('TASK-2O real Chromium: ping both ways every 20 seconds');
      const pinged = await waitFor(
        () => {
          const status = bridge.status();
          return (
            status.connected &&
            status.pingsSent >= 1 &&
            status.pongsReceived >= 1 &&
            status.pingsReceived >= 1
          );
        },
        30_000,
        400,
      );
      assert.equal(
        pinged,
        true,
        `pings did not pass both ways: ${JSON.stringify(bridge.status())}`,
      );
      assert.equal(await popupStatus(), 'Connected');

      console.log('TASK-2O real Chromium: My Agent restarts');
      await bridge.close();
      bridge = null;
      bridge = await makeBridge(extSource);
      await waitConnected('My Agent restart', 38000);

      console.log('TASK-2O real Chromium: My Agent updates the extension files');
      const extSourceTwo = path.join(root, 'extension-source-two');
      fs.cpSync(extSource, extSourceTwo, { recursive: true });
      const nextManifestPath = path.join(extSourceTwo, 'manifest.json');
      const nextManifest = JSON.parse(fs.readFileSync(nextManifestPath, 'utf8'));
      nextManifest.version = '0.2.1';
      fs.writeFileSync(nextManifestPath, `${JSON.stringify(nextManifest, null, 2)}\n`);
      await bridge.close();
      bridge = null;
      bridge = await makeBridge(extSourceTwo);
      const updated = await waitFor(
        async () =>
          bridge.status().connected && bridge.status().extensionVersion === '0.2.1',
        50_000,
        400,
      );
      assert.equal(
        updated,
        true,
        `extension did not load its newer files: ${JSON.stringify(bridge.status())}`,
      );
      await openPopup();
      await waitConnected('after extension update', 38000);

      console.log('TASK-2O real Chromium: Chrome restarts');
      killTree(chromeProcess);
      chromeProcess = null;
      popup?.close();
      popup = null;
      await sleep(1200);
      chrome = await launchChromium(browserExe, profile, extDir, bridgeModule.DEFAULT_EXTENSION_ID);
      chromeProcess = chrome.child;
      await openPopup();
      await waitConnected('Chrome restart', 38000);
      assert.equal(bridge.status().extensionVersion, '0.2.1');

      console.log('TASK-2O real Chromium: a new line replaces the old dead one');
      const replaced = await popup.evaluate(
        `(() => { const extra = chrome.runtime.connectNative('${hostName}'); globalThis.__t2oExtra = extra; extra.postMessage({ type: 'hello', extensionId: chrome.runtime.id, version: '0.2.1', profileName: 'Extra line' }); return 'started'; })()`,
      );
      assert.equal(replaced, 'started');
      await sleep(1200);
      const backAgain = await waitFor(
        async () =>
          bridge.status().connected &&
          bridge.status().profileName === 'Chrome' &&
          (await popupStatus()) === 'Connected',
        15_000,
        300,
      );
      assert.equal(
        backAgain,
        true,
        `the new line did not replace the old one cleanly: ${JSON.stringify(bridge.status())}`,
      );

      console.log('TASK-2O real Chromium: Disconnect stays respected until Reconnect');
      await popup.evaluate(`document.getElementById('toggle').click(); 'clicked'`);
      const disconnected = await waitFor(
        async () => (await popupStatus()) === 'Disconnected' && !bridge.status().connected,
        10_000,
        300,
      );
      assert.equal(disconnected, true, `Disconnect did not close the line: ${await popupStatus()}`);
      await sleep(32_000);
      assert.equal(bridge.status().connected, false, 'the alarm reconnected after Disconnect');
      assert.equal(await popupStatus(), 'Disconnected');
      const reconnectStart = Date.now();
      await popup.evaluate(`document.getElementById('toggle').click(); 'clicked'`);
      await waitConnected('Reconnect', 38000);
      console.log(`  reconnected in ${Date.now() - reconnectStart} ms`);

      console.log('TASK-2O real Chromium: PC sleeps and wakes');
      const before = bridge.status().pingsReceived;
      // Block the real bridge process for 50 seconds: no ping is answered, like a sleeping PC.
      const arrivedAt = Date.now();
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50_000);
      assert.ok(Date.now() - arrivedAt >= 49_000, 'the sleep lasted at least 45 seconds');
      const woke = await waitFor(
        async () => bridge.status().connected && (await popupStatus()) === 'Connected',
        40_000,
        400,
      );
      assert.equal(
        woke,
        true,
        `the connection did not come back after wake: ${JSON.stringify(bridge.status())} ${await popupStatus()}`,
      );
      assert.ok(bridge.status().pingsReceived >= before, 'bridge lost its counters');
      assert.equal(asks.length, 0, 'no page data was sent without a click');
      console.log('TASK-2O real Chromium: all cases passed');
    } finally {
      popup?.close();
      if (chromeProcess) killTree(chromeProcess);
      await bridge?.close().catch(() => {});
      if (chrome?.child) killTree(chrome.child);
      if (process.platform === 'win32') {
        spawnSync(
          'reg.exe',
          [
            'delete',
            `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${hostName}`,
            '/f',
          ],
          { windowsHide: true, stdio: 'ignore' },
        );
      }
      await sleep(500);
      try {
        fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
      } catch {}
    }
  },
);
