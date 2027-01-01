import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { isPrivateLanHost, normalizeServerAddress } from '../src/lib/address.ts';
import { buildKeepAliveConfig, isAlwaysActiveHttpHostAllowed } from '../src/lib/always-active.ts';

const root = new URL('..', import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, root), 'utf8');

test('isPrivateLanHost accepts RFC1918 private IPv4 addresses only', () => {
  for (const host of [
    '10.0.0.0',
    '10.0.0.5',
    '10.255.255.255',
    '172.16.0.0',
    '172.16.0.1',
    '172.20.10.2',
    '172.31.255.254',
    '192.168.0.0',
    '192.168.1.223',
    '192.168.255.255',
  ]) {
    assert.equal(isPrivateLanHost(host), true, `${host} is a private home LAN host`);
  }
  for (const host of [
    '',
    'localhost',
    '127.0.0.1',
    '8.8.8.8',
    '172.15.0.1',
    '172.32.0.1',
    '192.169.1.1',
    '169.254.1.2',
    '100.64.0.1',
    'example.com',
    '010.0.0.1',
    '192.168.01.1',
    '192.168.1.256',
    '192.168.1',
    '192.168.1.2.3',
    '192.168.1.1:4310',
    '::1',
    '[::1]',
    'fd00::1',
    '192.168.1.1 ',
  ]) {
    assert.equal(isPrivateLanHost(host), false, `${JSON.stringify(host)} is not a private home LAN host`);
  }
});

test('normalizeServerAddress accepts home Wi-Fi LAN addresses over http and defaults their scheme to http', () => {
  assert.deepEqual(normalizeServerAddress('192.168.1.223:4310'), {
    ok: true,
    url: 'http://192.168.1.223:4310',
  });
  assert.deepEqual(normalizeServerAddress('http://192.168.1.223:4310'), {
    ok: true,
    url: 'http://192.168.1.223:4310',
  });
  assert.deepEqual(normalizeServerAddress('10.0.0.5:4310'), {
    ok: true,
    url: 'http://10.0.0.5:4310',
  });
  assert.deepEqual(normalizeServerAddress('172.16.0.1:4310'), {
    ok: true,
    url: 'http://172.16.0.1:4310',
  });
  assert.deepEqual(normalizeServerAddress('172.31.255.254:4310'), {
    ok: true,
    url: 'http://172.31.255.254:4310',
  });
  assert.deepEqual(normalizeServerAddress('http://10.0.0.5:4310/'), {
    ok: true,
    url: 'http://10.0.0.5:4310',
  });
  assert.deepEqual(normalizeServerAddress('https://192.168.1.223:4310'), {
    ok: true,
    url: 'https://192.168.1.223:4310',
  });
});

test('normalizeServerAddress rejects http for every public or non-RFC1918 host', () => {
  for (const input of [
    'http://8.8.8.8:4310',
    'http://172.32.0.1:4310',
    'http://172.15.0.1:4310',
    'http://192.169.1.1:4310',
    'http://example.com:4310',
    'http://my-pc.example.com',
  ]) {
    const result = normalizeServerAddress(input);
    assert.equal(result.ok, false, `${input} must be refused`);
    if (!result.ok) assert.match(result.error, /Only localhost and your home Wi-Fi network can use http\./);
  }
  // A public host typed without a scheme still defaults to https.
  assert.deepEqual(normalizeServerAddress('8.8.8.8:4310'), {
    ok: true,
    url: 'https://8.8.8.8:4310',
  });
  assert.deepEqual(normalizeServerAddress('172.32.0.1:4310'), {
    ok: true,
    url: 'https://172.32.0.1:4310',
  });
});

test('AndroidManifest allows cleartext traffic for the home LAN connection', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  const application = /<application\b[^>]*>/.exec(manifest)?.[0] ?? '';
  assert.ok(application.length > 0, 'the manifest has an application tag');
  assert.ok(application.includes('android:usesCleartextTraffic="true"'));
  // The network security config must not block LAN cleartext on Android 7+.
  const config = read('android/app/src/main/res/xml/network_security_config.xml');
  assert.ok(config.includes('<base-config cleartextTrafficPermitted="true" />'));
  const plugin = read('plugins/withLocalhostCleartext.js');
  assert.ok(plugin.includes("application.$['android:usesCleartextTraffic'] = 'true'"));
});

test('KeepAliveService and always-active allow private http hosts and reject public http hosts', () => {
  const service = read('android/app/src/main/java/app/myagent/mobile/KeepAliveService.kt');
  assert.ok(service.includes('fun isValidBaseUrl(value: String): Boolean'));
  assert.ok(service.includes('private fun isPrivateOrLoopbackHost'));
  assert.ok(service.includes('if (a == 10 || a == 127) return true'));
  assert.ok(service.includes('if (a == 172 && b in 16..31) return true'));
  assert.ok(service.includes('if (a == 192 && b == 168) return true'));
  assert.ok(service.includes('return isPrivateOrLoopbackHost(host)'));

  for (const host of ['192.168.1.223', '10.0.0.5', '172.16.0.1', '172.31.255.254']) {
    assert.equal(isAlwaysActiveHttpHostAllowed(host), true, `${host} may use http in the background service`);
    assert.ok(
      buildKeepAliveConfig({ baseUrl: `http://${host}:4310`, token: 'key' }),
      `http://${host}:4310 is accepted by the keep-alive config`,
    );
  }
  for (const host of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.1.1', 'example.com']) {
    assert.equal(isAlwaysActiveHttpHostAllowed(host), false, `${host} must not use http`);
    assert.equal(
      buildKeepAliveConfig({ baseUrl: `http://${host}:4310`, token: 'key' }),
      null,
      `http://${host}:4310 is rejected by the keep-alive config`,
    );
  }
});

test('account.tsx gates the Conversation traces switch on profile.capabilities.traces', () => {
  const account = read('src/app/account.tsx');
  assert.ok(account.includes('{profile.capabilities.traces ? ('));
  const gated = account.slice(
    account.indexOf('{profile.capabilities.traces ? ('),
    account.indexOf('{profile.capabilities.traces ? (') + 1400,
  );
  assert.ok(gated.includes('Conversation traces'));
  assert.ok(gated.includes('accessibilityLabel="Conversation traces"'));
  assert.ok(gated.includes('savePreference(\'traces\', { traces: value })'));
  assert.ok(gated.includes(') : null}'));
});

test('version is 1.9.6 (versionCode 46) in package.json, app.json and build.gradle', () => {
  const pkg = JSON.parse(read('package.json')) as { version: string };
  assert.equal(pkg.version, '1.9.6');
  const appJson = JSON.parse(read('app.json')) as {
    expo: { version: string; android: { versionCode: number } };
  };
  assert.equal(appJson.expo.version, '1.9.6');
  assert.equal(appJson.expo.android.versionCode, 46);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 46'));
  assert.ok(gradle.includes('versionName "1.9.6"'));
});
