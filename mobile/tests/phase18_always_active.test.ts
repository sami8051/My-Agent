import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  ALWAYS_ACTIVE_STORAGE_KEY,
  DEFAULT_ALWAYS_ACTIVE,
  buildKeepAliveConfig,
  classifyAlwaysActiveStatus,
  isAlwaysActiveHttpHostAllowed,
  parseAlwaysActiveStatus,
} from '../src/lib/always-active.ts';

const root = new URL('..', import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, root), 'utf8');

// ---------------------------------------------------------------------------
// 1. classifyAlwaysActiveStatus
// ---------------------------------------------------------------------------

test('classifyAlwaysActiveStatus: off, notifications blocked, battery restricted, running, starting', () => {
  const off = classifyAlwaysActiveStatus({
    running: false,
    enabled: false,
    batteryUnrestricted: true,
    notificationsEnabled: true,
  });
  assert.equal(off.tone, 'off');
  assert.equal(off.headline, 'Background connection is off');
  assert.equal(off.needsBatteryAction, false);
  assert.equal(off.needsNotificationAction, false);

  const blocked = classifyAlwaysActiveStatus({
    running: true,
    enabled: true,
    batteryUnrestricted: true,
    notificationsEnabled: false,
  });
  assert.equal(blocked.tone, 'attention');
  assert.equal(blocked.headline, 'Notifications are turned off on this phone');
  assert.equal(blocked.needsNotificationAction, true);
  assert.equal(blocked.needsBatteryAction, false);

  const restricted = classifyAlwaysActiveStatus({
    running: true,
    enabled: true,
    batteryUnrestricted: false,
    notificationsEnabled: true,
  });
  assert.equal(restricted.tone, 'attention');
  assert.equal(restricted.headline, 'Battery saving may pause My Agent');
  assert.equal(restricted.needsBatteryAction, true);
  assert.equal(restricted.needsNotificationAction, false);

  const ok = classifyAlwaysActiveStatus({
    running: true,
    enabled: true,
    batteryUnrestricted: true,
    notificationsEnabled: true,
  });
  assert.equal(ok.tone, 'ok');
  assert.equal(ok.headline, 'Always active in the background');
  assert.equal(ok.needsBatteryAction, false);
  assert.equal(ok.needsNotificationAction, false);

  const starting = classifyAlwaysActiveStatus({
    running: false,
    enabled: true,
    batteryUnrestricted: true,
    notificationsEnabled: true,
  });
  assert.equal(starting.tone, 'attention');
  assert.equal(starting.headline, 'Starting background connection…');
  assert.equal(starting.needsBatteryAction, false);
  assert.equal(starting.needsNotificationAction, false);
});

test('parseAlwaysActiveStatus is defensive and defaults to false', () => {
  assert.deepEqual(parseAlwaysActiveStatus(null), {
    running: false,
    enabled: false,
    batteryUnrestricted: false,
    notificationsEnabled: false,
  });
  assert.deepEqual(
    parseAlwaysActiveStatus({
      running: true,
      enabled: true,
      batteryUnrestricted: true,
      notificationsEnabled: true,
    }),
    { running: true, enabled: true, batteryUnrestricted: true, notificationsEnabled: true },
  );
  assert.deepEqual(parseAlwaysActiveStatus({ running: 'yes' } as never), {
    running: false,
    enabled: false,
    batteryUnrestricted: false,
    notificationsEnabled: false,
  });
});

// ---------------------------------------------------------------------------
// 2. buildKeepAliveConfig
// ---------------------------------------------------------------------------

test('buildKeepAliveConfig accepts https and allowed http hosts, fills defaults and rejects bad input', () => {
  assert.equal(DEFAULT_ALWAYS_ACTIVE, true);
  assert.equal(ALWAYS_ACTIVE_STORAGE_KEY, 'myagent.alwaysActive.enabled');

  assert.deepEqual(buildKeepAliveConfig({ baseUrl: ' http://192.168.1.5:4311 ', token: ' key ' }), {
    baseUrl: 'http://192.168.1.5:4311',
    token: 'key',
    messagesEnabled: true,
    remindersEnabled: true,
  });
  assert.deepEqual(
    buildKeepAliveConfig({
      baseUrl: 'https://agent.example.com',
      token: 'secret',
      messagesEnabled: false,
      remindersEnabled: false,
    }),
    {
      baseUrl: 'https://agent.example.com',
      token: 'secret',
      messagesEnabled: false,
      remindersEnabled: false,
    },
  );
  assert.equal(buildKeepAliveConfig({ baseUrl: '', token: 'key' }), null);
  assert.equal(buildKeepAliveConfig({ baseUrl: 'http://pc:4311', token: '' }), null);
  assert.equal(buildKeepAliveConfig({ baseUrl: 'http://pc:4311', token: '   ' }), null);
  assert.equal(buildKeepAliveConfig({ baseUrl: 'ws://pc:4311', token: 'key' }), null);
  assert.equal(buildKeepAliveConfig({ baseUrl: 'pc:4311', token: 'key' }), null);
  assert.equal(buildKeepAliveConfig({ baseUrl: 'http://', token: 'key' }), null);
  assert.equal(buildKeepAliveConfig(null), null);
  assert.equal(buildKeepAliveConfig(undefined), null);
});

// ---------------------------------------------------------------------------
// 3. Manifest and native source assertions
// ---------------------------------------------------------------------------

test('AndroidManifest declares the Always Active permissions, service and boot receiver, and keeps Firebase removed', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  for (const permission of [
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.RECEIVE_BOOT_COMPLETED',
    'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
  ]) {
    assert.ok(
      manifest.includes(`<uses-permission android:name="${permission}"/>`),
      `${permission} is declared without tools:node="remove"`,
    );
  }
  assert.equal(manifest.includes('android.permission.FOREGROUND_SERVICE" tools:node="remove"'), false);
  assert.ok(
    /<service android:name="\.KeepAliveService" android:exported="false" android:foregroundServiceType="specialUse">/.test(
      manifest,
    ),
  );
  assert.ok(manifest.includes('android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE'));
  assert.ok(manifest.includes(".KeepAliveService"));
  assert.ok(manifest.includes('<receiver android:name=".BootReceiver" android:exported="true">'));
  assert.ok(manifest.includes('android.intent.action.BOOT_COMPLETED'));
  assert.ok(manifest.includes('android.intent.action.MY_PACKAGE_REPLACED'));

  // Existing security removals stay.
  assert.ok(manifest.includes('android.permission.ACCESS_MEDIA_LOCATION" tools:node="remove"'));
  assert.ok(manifest.includes('android.permission.CAMERA" tools:node="remove"'));
  assert.ok(
    manifest.includes('expo.modules.notifications.service.ExpoFirebaseMessagingService" tools:node="remove"'),
  );
  assert.ok(manifest.includes('com.google.firebase.messaging.FirebaseMessagingService" tools:node="remove"'));
  assert.ok(manifest.includes('com.google.firebase.iid.FirebaseInstanceIdReceiver" tools:node="remove"'));
});

test('KeepAliveService: sticky foreground service, quiet poller, private credentials and clean shutdown', () => {
  const service = read('android/app/src/main/java/app/myagent/mobile/KeepAliveService.kt');
  assert.ok(service.includes('START_STICKY'));
  assert.ok(service.includes('stopForeground(STOP_FOREGROUND_REMOVE)'));
  assert.ok(service.includes('stopSelf()'));
  assert.ok(service.includes('my-agent-connection'));
  assert.ok(service.includes('IMPORTANCE_MIN'));
  assert.ok(service.includes('IMPORTANCE_HIGH'));
  assert.ok(service.includes('setShowBadge(false)'));
  assert.ok(service.includes('ConnectivityManager.NetworkCallback'));
  assert.ok(service.includes('unregisterNetworkCallback'));
  assert.ok(service.includes('isAppInForeground'));
  assert.ok(service.includes('clearCredentials'));
  assert.ok(service.includes('remove(KEY_BASE_URL)'));
  assert.ok(service.includes('remove(KEY_TOKEN)'));
  assert.ok(service.includes('CONNECT_TIMEOUT_MS = 8_000'));
  assert.ok(service.includes('READ_TIMEOUT_MS = 12_000'));
  assert.ok(service.includes('POLL_CONNECTED_MS = 20_000L'));
  assert.ok(service.includes('30_000L, 60_000L, 120_000L, 300_000L'));
  assert.ok(service.includes('MAX_IDS = 200'));
  assert.ok(service.includes('MAX_BODY = 180'));
  assert.ok(service.includes('Needs your approval'));
  assert.ok(service.includes('/api/state'));
  assert.ok(service.includes('Authorization'));
  assert.ok(service.includes('Bearer $token'));
  assert.ok(service.includes('"org.json.JSONObject"') || service.includes('import org.json.JSONObject'));
  assert.ok(service.includes('myagent_keepalive_prefs'));
  assert.equal(/\bLog\.[a-z]\(/.test(service), false, 'the service never logs credentials');
  assert.equal(/TODO|FIXME/.test(service), false);
});

test('BootReceiver and AlwaysActiveModule follow the API 24+ safety rules and clean up their listeners', () => {
  const boot = read('android/app/src/main/java/app/myagent/mobile/BootReceiver.kt');
  assert.ok(boot.includes('BOOT_COMPLETED'));
  assert.ok(boot.includes('MY_PACKAGE_REPLACED'));
  assert.ok(boot.includes('startForegroundService'));
  assert.ok(boot.includes('catch (_: Throwable)'));
  assert.equal(/TODO|FIXME/.test(boot), false);

  const module = read('android/app/src/main/java/app/myagent/mobile/AlwaysActiveModule.kt');
  assert.ok(module.includes('getName(): String = "AlwaysActive"'));
  for (const method of [
    'fun startService(',
    'fun stopService(',
    'fun updateConfig(',
    'fun setAppForeground(',
    'fun markSeen(',
    'fun getStatus(',
    'fun requestIgnoreBatteryOptimizations(',
  ]) {
    assert.ok(module.includes(method), `${method} exists`);
  }
  assert.ok(module.includes('Handler(Looper.getMainLooper())'));
  assert.ok(module.includes('addActivityEventListener(activityListener)'));
  assert.ok(module.includes('removeActivityEventListener(activityListener)'));
  assert.ok(module.includes('ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS'));
  assert.ok(module.includes('ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS'));
  assert.ok(module.includes('isIgnoringBatteryOptimizations'));
  assert.ok(module.includes('areNotificationsEnabled'));
  assert.ok(module.includes('ContextCompat.startForegroundService'));
  assert.equal(/\bLog\.[a-z]\(/.test(module), false, 'the module never logs credentials');
  assert.equal(/TODO|FIXME/.test(module), false);

  const pkg = read('android/app/src/main/java/app/myagent/mobile/AlwaysActivePackage.kt');
  assert.ok(pkg.includes('AlwaysActiveModule'));
  const application = read('android/app/src/main/java/app/myagent/mobile/MainApplication.kt');
  assert.ok(application.includes('add(AlwaysActivePackage())'));
});

// ---------------------------------------------------------------------------
// 4. TypeScript wiring and settings
// ---------------------------------------------------------------------------

test('always-active helpers, notifications, AppProvider and settings are wired', () => {
  const lib = read('src/lib/always-active.ts');
  assert.equal(/TODO|FIXME/.test(lib), false);
  for (const name of [
    'startAlwaysActive',
    'stopAlwaysActive',
    'updateAlwaysActiveConfig',
    'setAlwaysActiveForeground',
    'markAlwaysActiveSeen',
    'getAlwaysActiveStatus',
    'requestBatteryUnrestricted',
  ]) {
    assert.ok(lib.includes(name), `${name} is exported`);
  }

  const notifications = read('src/notifications/index.ts');
  const messagesChannel = notifications.slice(
    notifications.indexOf('setNotificationChannelAsync(CHANNEL_MESSAGES'),
    notifications.indexOf('setNotificationChannelAsync(CHANNEL_MESSAGES') + 200,
  );
  assert.ok(messagesChannel.includes('AndroidImportance.HIGH'), 'message channel uses HIGH importance');
  const seen = notifications.slice(notifications.indexOf('export function markChatSeenInApp'));
  assert.ok(seen.slice(0, 700).includes('markAlwaysActiveSeen(chat, messageId)'));
  assert.ok(notifications.includes('stopAlwaysActive(true)'));

  const provider = read('src/state/AppProvider.tsx');
  assert.ok(provider.includes('setAlwaysActiveForeground(RNAppState.currentState'));
  assert.ok(provider.includes('setAlwaysActiveForeground(active)'));
  assert.ok(provider.includes('loadAlwaysActivePreference'));
  assert.ok(provider.includes('startAlwaysActive'));
  assert.ok(provider.includes('buildKeepAliveConfig'));
  assert.ok(provider.includes('updateAlwaysActiveConfig'));
  assert.equal(/TODO|FIXME/.test(provider), false);

  const settings = read('src/app/settings.tsx');
  assert.ok(settings.includes('Always active in background'));
  assert.ok(settings.includes('Allow unrestricted battery'));
  assert.ok(settings.includes('classifyAlwaysActiveStatus'));
  assert.ok(settings.includes('requestBatteryUnrestricted'));
  assert.ok(settings.includes('getAlwaysActiveStatus'));
  assert.ok(
    settings.includes('Keeps a quiet connection to your PC so replies, approvals and reminders arrive right'),
  );
  // Turning Always Active off wipes credentials.
  assert.ok(settings.includes('stopAlwaysActive(true)'));
  assert.equal(settings.includes('stopAlwaysActive(false)'), false);
});

// ---------------------------------------------------------------------------
// 5. Version 1.9.5 (versionCode 45)
// ---------------------------------------------------------------------------

test('version is 1.9.5 (versionCode 45) in package.json, app.json and build.gradle', () => {
  const pkg = JSON.parse(read('package.json')) as { version: string };
  assert.equal(pkg.version, '1.9.5');
  const appJson = JSON.parse(read('app.json')) as { expo: { version: string; android: { versionCode: number } } };
  assert.equal(appJson.expo.version, '1.9.5');
  assert.equal(appJson.expo.android.versionCode, 45);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 45'));
  assert.ok(gradle.includes('versionName "1.9.5"'));
});

// ---------------------------------------------------------------------------
// 6. Regression tests for review 18 HIGH / MEDIUM findings
// ---------------------------------------------------------------------------

test('KeepAliveService blocks redirects, wipes credentials with commit(), clears seen state and guards polls', () => {
  const service = read('android/app/src/main/java/app/myagent/mobile/KeepAliveService.kt');

  // H1: the bearer token never follows a redirect.
  assert.ok(service.includes('instanceFollowRedirects = false'));
  assert.ok(service.includes('code in 300..399'));

  // H2: server key and seen-state reset on sign-out or server change.
  assert.ok(service.includes('KEY_SERVER_KEY = "serverKey"'));
  assert.ok(service.includes('remove(KEY_LAST_SEEN)'));
  assert.ok(service.includes('remove(KEY_SEEN_IN_APP)'));
  assert.ok(service.includes('remove(KEY_SERVER_KEY)'));
  assert.ok(service.includes('serverFingerprint'));
  assert.ok(service.includes('storedServer != currentServer'));
  assert.ok(service.includes('MessageDigest.getInstance("SHA-256")'));

  // M1: synchronous commit() on credential wipe, no apply() in clearCredentials.
  const clear = service.slice(
    service.indexOf('fun clearCredentials('),
    service.indexOf('fun stopService(context: Context)'),
  );
  assert.ok(clear.includes('.commit()'));
  assert.equal(clear.includes('.apply()'), false, 'clearCredentials must use commit()');
  assert.ok(clear.includes('remove(KEY_BASE_URL)'));
  assert.ok(clear.includes('remove(KEY_TOKEN)'));
  assert.ok(clear.includes('remove(KEY_LAST_SEEN)'));
  assert.ok(clear.includes('remove(KEY_SEEN_IN_APP)'));
  assert.ok(clear.includes('remove(KEY_SERVER_KEY)'));

  // M5: monotonic generation counter invalidates an in-flight poll.
  assert.ok(service.includes('AtomicLong'));
  assert.ok(service.includes('generationCounter'));
  assert.ok(service.includes('generationCounter.incrementAndGet()'));
  assert.ok(service.includes('postMessageNotification(entry, generation)'));
  assert.ok(service.includes('if (generation != generationCounter.get() || stopFlag.get()) return'));
  assert.ok(service.includes('handleState(body, generation, baseUrl)'));
  assert.ok(service.includes('disconnectActiveConnection()'));

  // M3: startForeground failure stops the service cleanly instead of crashing.
  const onStart = service.slice(
    service.indexOf('override fun onStartCommand'),
    service.indexOf('override fun onDestroy'),
  );
  assert.ok(onStart.includes('stopSelf()'));
  assert.ok(onStart.includes('return START_NOT_STICKY'));
  assert.ok(onStart.includes('running.set(false)'));
  assert.ok(service.includes('return START_STICKY'));

  // M4: network wakeups are debounced on connectivity change only.
  assert.ok(service.includes('onNetworkChanged'));
  assert.ok(service.includes('NETWORK_WAKE_DEBOUNCE_MS'));
  assert.ok(service.includes('lastNetworkConnected'));
  assert.ok(service.includes('if (previous == connected) return'));
});

test('URL policy allows https and loopback/private/Tailscale http only in TS and Kotlin', () => {
  for (const host of [
    'localhost',
    '127.0.0.1',
    '::1',
    '192.168.1.5',
    '10.0.0.8',
    '172.16.4.9',
    '169.254.1.2',
    '100.100.100.100',
    'pc.tail1234.ts.net',
  ]) {
    assert.equal(isAlwaysActiveHttpHostAllowed(host), true, `${host} may use http`);
  }
  for (const host of ['pc', 'example.com', '8.8.8.8', '172.32.0.1', '100.128.0.1', '']) {
    assert.equal(isAlwaysActiveHttpHostAllowed(host), false, `${host} must not use http`);
  }

  for (const baseUrl of [
    'https://agent.example.com',
    'https://agent.example.com/sub',
    'http://localhost:4311',
    'http://127.0.0.1:4311',
    'http://[::1]:4311',
    'http://192.168.1.5:4311',
    'http://10.0.0.5:4311',
    'http://172.20.10.2:4311',
    'http://100.64.0.1:4311',
    'http://pc.tail1234.ts.net:4311',
  ]) {
    assert.ok(buildKeepAliveConfig({ baseUrl, token: 'key' }), `${baseUrl} is accepted`);
  }
  for (const baseUrl of [
    'http://pc:4311',
    'http://example.com:4311',
    'http://8.8.8.8:4311',
    'http://172.32.0.1:4311',
    'http://100.128.0.1:4311',
    'https://user:pass@agent.example.com',
    'https://agent.example.com?x=1',
    'https://agent.example.com/#frag',
    'https://agent.example.com/a b',
    'ftp://agent.example.com',
    'ws://127.0.0.1:4311',
  ]) {
    assert.equal(buildKeepAliveConfig({ baseUrl, token: 'key' }), null, `${baseUrl} is rejected`);
  }

  // Kotlin mirrors the same policy and the bridge validates on both entry points.
  const service = read('android/app/src/main/java/app/myagent/mobile/KeepAliveService.kt');
  assert.ok(service.includes('fun isValidBaseUrl(value: String): Boolean'));
  assert.ok(service.includes('private fun isPrivateOrLoopbackHost'));
  assert.ok(service.includes('host.endsWith(".ts.net")'));
  assert.ok(service.includes('a == 100 && b in 64..127'));
  assert.ok(service.includes('isValidBaseUrl(baseUrl)'));

  const module = read('android/app/src/main/java/app/myagent/mobile/AlwaysActiveModule.kt');
  const startSlice = module.slice(module.indexOf('fun startService('), module.indexOf('fun stopService('));
  assert.ok(startSlice.includes('KeepAliveService.isValidBaseUrl(baseUrl)'));
  assert.ok(startSlice.includes('result(false'));
  const updateSlice = module.slice(module.indexOf('fun updateConfig('), module.indexOf('fun setAppForeground('));
  assert.ok(updateSlice.includes('KeepAliveService.isValidBaseUrl(baseUrl)'));
  assert.ok(updateSlice.includes('!store.getBoolean(KeepAliveService.KEY_ENABLED, false)'));
  assert.ok(updateSlice.includes('result(false'));

  // M1: stop and start paths commit() credential writes and clear seen state on server change.
  assert.ok(module.includes('.commit()'));
  assert.ok(module.includes('remove(KeepAliveService.KEY_LAST_SEEN)'));
  assert.ok(module.includes('remove(KeepAliveService.KEY_SEEN_IN_APP)'));
  assert.ok(module.includes('remove(KeepAliveService.KEY_SERVER_KEY)'));
  assert.equal(/edit\(\)[\s\S]{0,400}\.apply\(\)/.test(module), false, 'module commits credentials');
});

test('duplicate message notifications are suppressed while the native service runs, and seen state stays synced', () => {
  const notifications = read('src/notifications/index.ts');
  assert.ok(notifications.includes('getAlwaysActiveStatus'));
  const syncSlice = notifications.slice(
    notifications.indexOf('async function syncMessages('),
    notifications.indexOf('export interface SyncOptions'),
  );
  assert.ok(syncSlice.includes('getAlwaysActiveStatus()'));
  assert.ok(syncSlice.includes('.running'));
  assert.ok(syncSlice.includes('!nativeRunning'));
  assert.ok(syncSlice.includes('markChatSeenInApp(announcement.chat, announcement.messageId)'));

  const provider = read('src/state/AppProvider.tsx');
  const updateEffect = provider.slice(
    provider.indexOf('Keep the native service switches in step'),
    provider.indexOf('Shared settings: read the server copy'),
  );
  assert.ok(updateEffect.includes('loadAlwaysActivePreference()'));
  assert.ok(updateEffect.includes('if (cancelled || !enabled) return'));
  assert.ok(updateEffect.includes('updateAlwaysActiveConfig(config)'));
  assert.ok(provider.includes('await stopAlwaysActive(true)'));

  const settings = read('src/app/settings.tsx');
  assert.ok(settings.includes('await stopAlwaysActive(true)'));
  assert.equal(settings.includes('stopAlwaysActive(false)'), false);

  // Channel IDs agree between Kotlin and JS.
  const service = read('android/app/src/main/java/app/myagent/mobile/KeepAliveService.kt');
  const reminderSync = read('src/lib/reminder-sync.ts');
  assert.ok(service.includes('CHANNEL_MESSAGES = "Messages"'));
  assert.ok(reminderSync.includes("MESSAGE_CHANNEL = 'Messages'"));
});

test('AndroidManifest declares ACCESS_NETWORK_STATE explicitly for ConnectivityManager', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.ok(manifest.includes('<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/>'));
  assert.equal(manifest.includes('android.permission.ACCESS_NETWORK_STATE" tools:node="remove"'), false);
});
