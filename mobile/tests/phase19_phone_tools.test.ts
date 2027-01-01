import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  DEFAULT_PHONE_TOOLS_PREFS,
  HEALTH_PRIVACY_NOTE,
  MAX_PHONE_TOOL_LOG,
  appendPhoneToolLog,
  buildHealthResponse,
  evaluatePhoneToolRequest,
  normalizePhoneToolLog,
  normalizePhoneToolsPrefs,
  validateAlarmInput,
  validateCalendarEventInput,
  validateTimerInput,
  type PhoneToolLogEntry,
  type PhoneToolsPrefs,
} from '../src/lib/phone-tools.ts';

const root = new URL('..', import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, root), 'utf8');

function prefsWith(overrides: Partial<PhoneToolsPrefs>): PhoneToolsPrefs {
  return {
    calendar: { enabled: false, mode: 'ask' },
    alarms: { enabled: false, mode: 'ask' },
    health: { enabled: false, mode: 'ask' },
    ...overrides,
  };
}

function logEntry(index: number): PhoneToolLogEntry {
  return {
    id: `entry-${index}`,
    at: '2027-01-01T10:00:00.000Z',
    tool: 'calendar',
    action: 'read',
    summary: `Request ${index}`,
    outcome: 'allowed',
  };
}

// ---------------------------------------------------------------------------
// 1. Defaults and constants
// ---------------------------------------------------------------------------

test('phone tools default OFF with ask mode and exact privacy note and cap', () => {
  assert.deepEqual(DEFAULT_PHONE_TOOLS_PREFS, {
    calendar: { enabled: false, mode: 'ask' },
    alarms: { enabled: false, mode: 'ask' },
    health: { enabled: false, mode: 'ask' },
  });
  assert.equal(MAX_PHONE_TOOL_LOG, 100);
  assert.equal(
    HEALTH_PRIVACY_NOTE,
    'Off by default. Health data is read only when you allow it and is never stored on your PC.',
  );
});

// ---------------------------------------------------------------------------
// 2. normalizePhoneToolsPrefs
// ---------------------------------------------------------------------------

test('normalizePhoneToolsPrefs falls back to OFF and ask for broken input', () => {
  for (const raw of [null, undefined, 'text', 42, [], {}]) {
    assert.deepEqual(normalizePhoneToolsPrefs(raw), DEFAULT_PHONE_TOOLS_PREFS);
  }
});

test('normalizePhoneToolsPrefs keeps valid choices and drops weak or unknown values', () => {
  const parsed = normalizePhoneToolsPrefs({
    calendar: { enabled: true, mode: 'allow' },
    alarms: { enabled: 'yes', mode: 'always' },
    health: { enabled: true, mode: 'ask', extra: 'ignored' },
    other: { enabled: true, mode: 'allow' },
  });
  assert.deepEqual(parsed, {
    calendar: { enabled: true, mode: 'allow' },
    alarms: { enabled: false, mode: 'ask' },
    health: { enabled: true, mode: 'ask' },
  });
  assert.equal('other' in parsed, false);
});

// ---------------------------------------------------------------------------
// 3. evaluatePhoneToolRequest
// ---------------------------------------------------------------------------

test('evaluatePhoneToolRequest denies every tool when it is off', () => {
  for (const tool of ['calendar', 'alarms', 'health'] as const) {
    for (const action of ['read', 'write', 'set'] as const) {
      const result = evaluatePhoneToolRequest(DEFAULT_PHONE_TOOLS_PREFS, { tool, action });
      assert.equal(result.decision, 'deny', `${tool} ${action} is denied when off`);
      assert.ok(result.reason.length > 0);
    }
  }
});

test('evaluatePhoneToolRequest denies health writes and sets even in allow mode', () => {
  const prefs = prefsWith({ health: { enabled: true, mode: 'allow' } });
  assert.equal(evaluatePhoneToolRequest(prefs, { tool: 'health', action: 'write' }).decision, 'deny');
  assert.equal(evaluatePhoneToolRequest(prefs, { tool: 'health', action: 'set' }).decision, 'deny');
  assert.equal(evaluatePhoneToolRequest(prefs, { tool: 'health', action: 'read' }).decision, 'allow');
});

test('evaluatePhoneToolRequest asks in ask mode and allows in allow mode', () => {
  const askPrefs = prefsWith({
    calendar: { enabled: true, mode: 'ask' },
    alarms: { enabled: true, mode: 'ask' },
    health: { enabled: true, mode: 'ask' },
  });
  for (const tool of ['calendar', 'alarms'] as const) {
    for (const action of ['read', 'write', 'set'] as const) {
      assert.equal(evaluatePhoneToolRequest(askPrefs, { tool, action }).decision, 'ask');
    }
  }
  assert.equal(evaluatePhoneToolRequest(askPrefs, { tool: 'health', action: 'read' }).decision, 'ask');

  const allowPrefs = prefsWith({
    calendar: { enabled: true, mode: 'allow' },
    alarms: { enabled: true, mode: 'allow' },
    health: { enabled: true, mode: 'allow' },
  });
  assert.equal(evaluatePhoneToolRequest(allowPrefs, { tool: 'calendar', action: 'write' }).decision, 'allow');
  assert.equal(evaluatePhoneToolRequest(allowPrefs, { tool: 'calendar', action: 'read' }).decision, 'allow');
  assert.equal(evaluatePhoneToolRequest(allowPrefs, { tool: 'alarms', action: 'set' }).decision, 'allow');
  assert.equal(evaluatePhoneToolRequest(allowPrefs, { tool: 'health', action: 'read' }).decision, 'allow');
});

// ---------------------------------------------------------------------------
// 4. appendPhoneToolLog and normalizePhoneToolLog
// ---------------------------------------------------------------------------

test('appendPhoneToolLog prepends newest first without changing the old list', () => {
  const original = [logEntry(1), logEntry(2)];
  const next = appendPhoneToolLog(original, logEntry(3));
  assert.deepEqual(next.map((entry) => entry.id), ['entry-3', 'entry-1', 'entry-2']);
  assert.deepEqual(original.map((entry) => entry.id), ['entry-1', 'entry-2']);
});

test('appendPhoneToolLog caps at 100 entries and keeps the newest', () => {
  let log: PhoneToolLogEntry[] = [];
  for (let index = 1; index <= 105; index += 1) {
    log = appendPhoneToolLog(log, logEntry(index));
  }
  assert.equal(log.length, MAX_PHONE_TOOL_LOG);
  assert.equal(log[0]?.id, 'entry-105');
  assert.equal(log[99]?.id, 'entry-6');
  assert.equal(log.some((entry) => entry.id === 'entry-5'), false);
});

test('normalizePhoneToolLog drops broken entries and keeps safe fields only', () => {
  const parsed = normalizePhoneToolLog([
    {
      id: 'ok',
      at: '2027-01-01T10:00:00.000Z',
      tool: 'health',
      action: 'read',
      summary: 'Checked availability',
      outcome: 'asked',
      detail: 'Read only',
      steps: 12345,
    },
    { id: '', at: 'now', tool: 'calendar', action: 'read', summary: 'x', outcome: 'allowed' },
    { id: 'bad-tool', at: 'now', tool: 'camera', action: 'read', summary: 'x', outcome: 'allowed' },
    { id: 'bad-outcome', at: 'now', tool: 'calendar', action: 'read', summary: 'x', outcome: 'maybe' },
    null,
    'text',
  ]);
  assert.equal(parsed.length, 1);
  const entry = parsed[0];
  assert.ok(entry);
  assert.equal(entry.id, 'ok');
  assert.equal(entry.tool, 'health');
  assert.equal(entry.outcome, 'asked');
  assert.equal(entry.detail, 'Read only');
  assert.equal('steps' in (entry as unknown as Record<string, unknown>), false);
  assert.deepEqual(normalizePhoneToolLog(null), []);
  assert.deepEqual(normalizePhoneToolLog('{}'), []);
});

// ---------------------------------------------------------------------------
// 5. buildHealthResponse
// ---------------------------------------------------------------------------

test('buildHealthResponse always keeps health data ephemeral and off the PC', () => {
  const response = buildHealthResponse({
    steps: 4321,
    sleepMinutes: 420,
    heartRateBpm: 68,
    windowHours: 12,
  });
  assert.deepEqual(response, {
    storeOnPc: false,
    ephemeral: true,
    steps: 4321,
    sleepMinutes: 420,
    heartRateBpm: 68,
    windowHours: 12,
  });
});

test('buildHealthResponse strips extra fields and normalizes missing or bad numbers', () => {
  const input = {
    steps: 100,
    sleepMinutes: null,
    heartRateBpm: Number.NaN,
    notes: 'private note',
    name: 'Sam',
    location: 'home',
  } as never;
  const response = buildHealthResponse(input);
  assert.equal(response.storeOnPc, false);
  assert.equal(response.ephemeral, true);
  assert.equal(response.steps, 100);
  assert.equal(response.sleepMinutes, null);
  assert.equal(response.heartRateBpm, null);
  assert.equal(response.windowHours, 24);
  const keys = Object.keys(response).sort();
  assert.deepEqual(keys, [
    'ephemeral',
    'heartRateBpm',
    'sleepMinutes',
    'steps',
    'storeOnPc',
    'windowHours',
  ]);
  assert.equal(JSON.stringify(response).includes('private note'), false);

  const bad = buildHealthResponse({
    steps: -5,
    sleepMinutes: Number.POSITIVE_INFINITY,
    heartRateBpm: 0.5,
    windowHours: -1,
  });
  assert.equal(bad.steps, null);
  assert.equal(bad.sleepMinutes, null);
  assert.equal(bad.heartRateBpm, 0);
  assert.equal(bad.windowHours, 24);
  assert.equal(buildHealthResponse(null).storeOnPc, false);
  assert.equal(buildHealthResponse(undefined).ephemeral, true);
});

// ---------------------------------------------------------------------------
// 6. Input validators
// ---------------------------------------------------------------------------

test('validateAlarmInput enforces strict hour, minute and label limits', () => {
  assert.deepEqual(validateAlarmInput(0, 0), { ok: true, hour: 0, minute: 0, label: '' });
  assert.deepEqual(validateAlarmInput(23, 59, '  Wake up  '), {
    ok: true,
    hour: 23,
    minute: 59,
    label: 'Wake up',
  });
  assert.equal(validateAlarmInput(-1, 0).ok, false);
  assert.equal(validateAlarmInput(24, 0).ok, false);
  assert.equal(validateAlarmInput(12.5, 0).ok, false);
  assert.equal(validateAlarmInput(Number.NaN, 0).ok, false);
  assert.equal(validateAlarmInput(0, -1).ok, false);
  assert.equal(validateAlarmInput(0, 60).ok, false);
  assert.equal(validateAlarmInput(0, 30.5).ok, false);
  assert.equal(validateAlarmInput(7, 15, 'a'.repeat(80)).ok, true);
  assert.equal(validateAlarmInput(7, 15, 'a'.repeat(81)).ok, false);
  assert.equal(validateAlarmInput(7, 15, 42 as never).ok, false);
});

test('validateTimerInput enforces strict 1..86400 whole seconds and label limits', () => {
  assert.deepEqual(validateTimerInput(1), { ok: true, seconds: 1, label: '' });
  assert.deepEqual(validateTimerInput(86400, '  Pasta  '), {
    ok: true,
    seconds: 86400,
    label: 'Pasta',
  });
  assert.equal(validateTimerInput(0).ok, false);
  assert.equal(validateTimerInput(-10).ok, false);
  assert.equal(validateTimerInput(86401).ok, false);
  assert.equal(validateTimerInput(1.5).ok, false);
  assert.equal(validateTimerInput(Number.NaN).ok, false);
  assert.equal(validateTimerInput(60, 'b'.repeat(80)).ok, true);
  assert.equal(validateTimerInput(60, 'b'.repeat(81)).ok, false);
  assert.equal(validateTimerInput(60, null as never).ok, true);
});

test('validateCalendarEventInput checks title, timestamps and end after start', () => {
  assert.deepEqual(
    validateCalendarEventInput({
      title: '  Dentist  ',
      startMs: 1_800_000_000_000,
      endMs: 1_800_003_600_000,
      notes: '  Bring card  ',
    }),
    {
      ok: true,
      title: 'Dentist',
      startMs: 1_800_000_000_000,
      endMs: 1_800_003_600_000,
      notes: 'Bring card',
    },
  );
  const start = 1_800_000_000_000;
  const end = 1_800_003_600_000;
  assert.equal(validateCalendarEventInput({ title: 'a'.repeat(160), startMs: start, endMs: end }).ok, true);
  assert.equal(validateCalendarEventInput({ title: 'a'.repeat(161), startMs: start, endMs: end }).ok, false);
  assert.equal(validateCalendarEventInput({ title: '   ', startMs: start, endMs: end }).ok, false);
  assert.equal(validateCalendarEventInput({ title: '', startMs: start, endMs: end }).ok, false);
  assert.equal(validateCalendarEventInput({ title: 'Same', startMs: start, endMs: start }).ok, false);
  assert.equal(validateCalendarEventInput({ title: 'Backwards', startMs: end, endMs: start }).ok, false);
  assert.equal(validateCalendarEventInput({ title: 'NaN', startMs: Number.NaN, endMs: end }).ok, false);
  assert.equal(
    validateCalendarEventInput({ title: 'Infinite', startMs: start, endMs: Number.POSITIVE_INFINITY }).ok,
    false,
  );
  assert.equal(
    validateCalendarEventInput({ title: 'Bad notes', startMs: start, endMs: end, notes: 7 as never }).ok,
    false,
  );
  assert.equal(validateCalendarEventInput(null).ok, false);
  assert.equal(validateCalendarEventInput(undefined).ok, false);
});

test('L4: validateCalendarEventInput caps notes, timestamp range and duration', () => {
  const start = 1_800_000_000_000;
  const end = 1_800_003_600_000;
  // Notes are capped at 2000 characters.
  const notesLimit = validateCalendarEventInput({
    title: 'Long notes',
    startMs: start,
    endMs: end,
    notes: 'n'.repeat(2000),
  });
  assert.equal(notesLimit.ok, true);
  const notesTooLong = validateCalendarEventInput({
    title: 'Long notes',
    startMs: start,
    endMs: end,
    notes: 'n'.repeat(2001),
  });
  assert.equal(notesTooLong.ok, false);

  // Dates must be between the years 2000 and 2100.
  const before2000 = Date.UTC(1999, 11, 31, 23, 59, 59);
  const year2000 = Date.UTC(2000, 0, 1);
  const year2100 = Date.UTC(2100, 11, 31, 23, 59, 59);
  const after2100 = Date.UTC(2101, 0, 1);
  assert.equal(
    validateCalendarEventInput({ title: 'Old', startMs: before2000, endMs: year2000 }).ok,
    false,
  );
  assert.equal(
    validateCalendarEventInput({ title: 'Start 2000', startMs: year2000, endMs: year2000 + 3_600_000 }).ok,
    true,
  );
  assert.equal(
    validateCalendarEventInput({ title: 'End 2100', startMs: year2100 - 3_600_000, endMs: year2100 }).ok,
    true,
  );
  assert.equal(
    validateCalendarEventInput({ title: 'Future', startMs: year2100, endMs: after2100 }).ok,
    false,
  );

  // Duration is capped at 366 days.
  const day = 24 * 60 * 60 * 1000;
  assert.equal(
    validateCalendarEventInput({ title: 'Year', startMs: start, endMs: start + 366 * day }).ok,
    true,
  );
  assert.equal(
    validateCalendarEventInput({ title: 'Too long', startMs: start, endMs: start + 366 * day + 1 }).ok,
    false,
  );
});

// ---------------------------------------------------------------------------
// 7. Native module, manifest, bridge, storage and screen sources
// ---------------------------------------------------------------------------

test('PhoneToolsModule exposes all methods and follows privacy rules', () => {
  const module = read('android/app/src/main/java/app/myagent/mobile/PhoneToolsModule.kt');
  assert.ok(module.includes('override fun getName(): String = "PhoneToolsModule"'));
  assert.ok(module.includes('fun getPermissionStatus(promise: Promise)'));
  assert.ok(module.includes('fun readCalendarEvents(startMs: Double, endMs: Double, limit: Int, promise: Promise)'));
  assert.ok(module.includes('fun addCalendarEvent('));
  assert.ok(module.includes('fun setAlarm(hour: Int, minute: Int, label: String?, promise: Promise)'));
  assert.ok(module.includes('fun setTimer(seconds: Int, label: String?, promise: Promise)'));
  assert.ok(module.includes('fun checkHealthConnect(promise: Promise)'));

  // Calendar permissions and Instances query with clamped limit.
  assert.ok(module.includes('Manifest.permission.READ_CALENDAR'));
  assert.ok(module.includes('Manifest.permission.WRITE_CALENDAR'));
  assert.ok(module.includes('CalendarContract.Instances.CONTENT_URI'));
  assert.ok(module.includes('CalendarContract.Instances.EVENT_ID'));
  assert.ok(module.includes('limit.coerceIn(1, 50)'));
  assert.ok(module.includes('CalendarContract.Calendars.IS_PRIMARY'));
  assert.ok(module.includes('CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR'));
  assert.ok(module.includes('CalendarContract.Events.CONTENT_URI'));

  // Alarms and timers launch the clock app with a new task.
  assert.ok(module.includes('AlarmClock.ACTION_SET_ALARM'));
  assert.ok(module.includes('AlarmClock.ACTION_SET_TIMER'));
  assert.ok(module.includes('Intent.FLAG_ACTIVITY_NEW_TASK'));
  assert.ok(module.includes('hour !in 0..23 || minute !in 0..59'));
  assert.ok(module.includes('seconds !in 1..86400'));

  // L4: calendar event notes cap and timestamp range checks.
  assert.ok(module.includes('MAX_CALENDAR_NOTES_LENGTH = 2000'));
  assert.ok(module.includes('cleanNotes.length > MAX_CALENDAR_NOTES_LENGTH'));
  assert.ok(module.includes('MIN_CALENDAR_TIME_MS'));
  assert.ok(module.includes('MAX_CALENDAR_TIME_MS'));
  assert.ok(module.includes('MAX_CALENDAR_DURATION_MS'));
  assert.ok(module.includes('startMs < MIN_CALENDAR_TIME_MS || endMs > MAX_CALENDAR_TIME_MS'));
  assert.ok(module.includes('endMs - startMs > MAX_CALENDAR_DURATION_MS'));

  // Health Connect check is API safe and read-only.
  assert.ok(module.includes('com.google.android.apps.healthdata'));
  assert.ok(module.includes('Build.VERSION.SDK_INT >= 34'));
  assert.ok(module.includes('HEALTH_CONNECT_SETTINGS_ACTION'));

  // Never logs private data and has no unfinished markers.
  assert.equal(/android\.util\.Log/.test(module), false, 'no android Log import');
  assert.equal(/\bLog\.[dveiw]\(/.test(module), false, 'no Log call');
  assert.equal(/println\s*\(/.test(module), false, 'no println');
  assert.equal(/printStackTrace/.test(module), false, 'no stack trace print');
  assert.equal(/TODO|FIXME/.test(module), false, 'no TODO or FIXME');
});

test('PhoneToolsPackage, MainApplication and AndroidManifest wire phone tools', () => {
  const pkg = read('android/app/src/main/java/app/myagent/mobile/PhoneToolsPackage.kt');
  assert.ok(pkg.includes('class PhoneToolsPackage : ReactPackage'));
  assert.ok(pkg.includes('listOf(PhoneToolsModule(reactContext))'));

  const app = read('android/app/src/main/java/app/myagent/mobile/MainApplication.kt');
  assert.ok(app.includes('add(PhoneToolsPackage())'));

  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.ok(manifest.includes('<uses-permission android:name="android.permission.READ_CALENDAR"/>'));
  assert.ok(manifest.includes('<uses-permission android:name="android.permission.WRITE_CALENDAR"/>'));
  assert.ok(manifest.includes('<uses-permission android:name="com.android.alarm.permission.SET_ALARM"/>'));
});

test('phone-tools-native and phone-tools-storage are safe and never store health metrics', () => {
  const native = read('src/lib/phone-tools-native.ts');
  assert.ok(native.includes('NativeModules?.PhoneToolsModule'));
  assert.ok(native.includes('getPhoneToolPermissionStatus'));
  assert.ok(native.includes('readCalendarEvents'));
  assert.ok(native.includes('addCalendarEvent'));
  assert.ok(native.includes('setAlarm'));
  assert.ok(native.includes('setTimer'));
  assert.ok(native.includes('checkHealthConnect'));
  assert.equal(/TODO|FIXME/.test(native), false);

  const storage = read('src/lib/phone-tools-storage.ts');
  assert.ok(storage.includes('AsyncStorage'));
  assert.ok(storage.includes('PHONE_TOOLS_PREFS_KEY'));
  assert.ok(storage.includes('PHONE_TOOLS_LOG_KEY'));
  assert.ok(storage.includes('loadPhoneToolsPrefs'));
  assert.ok(storage.includes('savePhoneToolsPrefs'));
  assert.ok(storage.includes('loadPhoneToolLog'));
  assert.ok(storage.includes('clearPhoneToolLog'));
  for (const metric of ['steps', 'sleepMinutes', 'heartRateBpm']) {
    assert.equal(storage.includes(metric), false, `storage never stores ${metric}`);
  }
  assert.equal(/TODO|FIXME/.test(storage), false);
});

test('phone-tools screen has the privacy card, three cards, modes, status, log and clear button', () => {
  const screen = read('src/app/phone-tools.tsx');
  assert.ok(screen.includes('title="Phone tools"'));
  assert.ok(screen.includes('ScreenHeader'));
  assert.ok(screen.includes('SafeAreaView'));
  assert.ok(screen.includes('HEALTH_PRIVACY_NOTE'));
  assert.ok(screen.includes("title: 'Calendar'"));
  assert.ok(screen.includes("title: 'Alarms & timers'"));
  assert.ok(screen.includes("title: 'Health Connect'"));
  assert.ok(screen.includes('Switch'));
  assert.ok(screen.includes('ChoiceChip'));
  assert.ok(screen.includes('label="Ask every time"'));
  assert.ok(screen.includes('label="Allow"'));
  assert.ok(screen.includes('PermissionsAndroid.requestMultiple'));
  assert.ok(screen.includes('PermissionsAndroid.PERMISSIONS.READ_CALENDAR'));
  assert.ok(screen.includes('PermissionsAndroid.PERMISSIONS.WRITE_CALENDAR'));
  assert.ok(screen.includes('label="Open settings"'));
  assert.ok(screen.includes('Linking.openSettings()'));
  assert.ok(screen.includes('Recent activity'));
  assert.ok(screen.includes('No phone tool requests yet.'));
  assert.ok(screen.includes('label="Clear log"'));
  assert.ok(screen.includes('clearPhoneToolLog'));
  assert.ok(screen.includes('loadPhoneToolsPrefs'));
  assert.ok(screen.includes('savePhoneToolsPrefs'));
  assert.ok(screen.includes('ScreenHeader') && screen.includes('onBack={goBackSafe}'));
  assert.equal(screen.includes('<Sheet'), false, 'screen has no Sheet');
  assert.equal(/TODO|FIXME/.test(screen), false);
});

test('settings links to Phone tools with the off-by-default row text', () => {
  const settings = read('src/app/settings.tsx');
  assert.ok(settings.includes("router.push('/phone-tools')"));
  assert.ok(settings.includes('Phone tools'));
  assert.ok(settings.includes('Calendar, alarms and Health Connect (off by default)'));
});

// ---------------------------------------------------------------------------
// 8. Version 1.9.9 (versionCode 49)
// ---------------------------------------------------------------------------

test('version is 1.9.9 (versionCode 49) in package.json, app.json and build.gradle', () => {
  const pkg = JSON.parse(read('package.json')) as {
    version: string;
    dependencies: Record<string, string>;
  };
  assert.equal(pkg.version, '1.9.9');
  assert.ok('@react-native-async-storage/async-storage' in pkg.dependencies);
  const appJson = JSON.parse(read('app.json')) as {
    expo: { version: string; android: { versionCode: number } };
  };
  assert.equal(appJson.expo.version, '1.9.9');
  assert.equal(appJson.expo.android.versionCode, 49);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 49'));
  assert.ok(gradle.includes('versionName "1.9.9"'));
});
