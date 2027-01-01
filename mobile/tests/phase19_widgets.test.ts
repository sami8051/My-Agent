import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  MAX_WIDGET_ITEMS,
  MAX_WIDGET_TEXT,
  buildMyAppWidgetPayload,
  buildTodayWidgetItems,
  parseWidgetDeepLink,
  truncateWidgetText,
} from '../src/lib/widgets.ts';

const root = new URL('..', import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, root), 'utf8');
const exists = (rel: string) => fs.existsSync(new URL(rel, root));

const NOW = new Date(2027, 0, 1, 10, 0, 0, 0);

// ---------------------------------------------------------------------------
// 1. Constants and text clean-up
// ---------------------------------------------------------------------------

test('widget constants are 5 items and 60 chars', () => {
  assert.equal(MAX_WIDGET_ITEMS, 5);
  assert.equal(MAX_WIDGET_TEXT, 60);
});

test('truncateWidgetText keeps short text and cuts long text cleanly at 60', () => {
  assert.equal(truncateWidgetText('  Buy   milk  '), 'Buy milk');
  assert.equal(truncateWidgetText('line one\nline two'), 'line one line two');
  const long = 'word '.repeat(30).trim();
  const cut = truncateWidgetText(long);
  assert.ok(cut.length <= MAX_WIDGET_TEXT);
  assert.ok(cut.endsWith('\u2026'));
  const solid = 'x'.repeat(100);
  const solidCut = truncateWidgetText(solid);
  assert.equal(solidCut.length, MAX_WIDGET_TEXT);
  assert.equal(solidCut, `${'x'.repeat(MAX_WIDGET_TEXT - 1)}\u2026`);
});

// ---------------------------------------------------------------------------
// 2. buildTodayWidgetItems
// ---------------------------------------------------------------------------

test('buildTodayWidgetItems sorts reminders and schedules soonest first', () => {
  const items = buildTodayWidgetItems({
    now: NOW,
    reminders: [
      { id: 'r2', text: 'Call the dentist', date: '2027-01-01', time: '14:30', kind: 'timed', state: 'open' },
      { id: 'r1', text: 'Take medicine', date: '2027-01-01', time: '11:00', kind: 'timed', state: 'open' },
    ],
    schedules: [
      { id: 's1', title: 'Morning brief', enabled: true, nextRun: new Date(2027, 0, 1, 12, 0).toISOString() },
      { id: 's2', title: 'Evening check', enabled: true, nextRun: new Date(2027, 0, 1, 18, 0).toISOString() },
    ],
  });
  assert.equal(items.length, 4);
  assert.deepEqual(items.map((item) => item.id), ['r1', 's1', 'r2', 's2']);
  assert.deepEqual(items[0], { id: 'r1', title: 'Take medicine', time: '11:00', kind: 'reminder' });
  assert.equal(items[1]?.kind, 'schedule');
  assert.equal(items[1]?.title, 'Morning brief');
  assert.equal(items[1]?.time, '12:00');
});

test('buildTodayWidgetItems caps at 5 and excludes completed, past and disabled items', () => {
  const reminders = Array.from({ length: 8 }, (_, index) => ({
    id: `r${index}`,
    text: `Reminder ${index}`,
    date: '2027-01-01',
    time: `${String(11 + index).padStart(2, '0')}:00`,
    kind: 'timed',
    state: 'open',
  }));
  reminders.push({
    id: 'done',
    text: 'Done item',
    date: '2027-01-01',
    time: '10:30',
    kind: 'timed',
    state: 'done',
  });
  const items = buildTodayWidgetItems({
    now: NOW,
    reminders: [
      ...reminders,
      { id: 'past', text: 'Past item', date: '2027-01-01', time: '09:00', kind: 'timed', state: 'open' },
    ],
    schedules: [{ id: 'off', title: 'Off schedule', enabled: false, nextRun: new Date(2027, 0, 1, 10, 30).toISOString() }],
  });
  assert.equal(items.length, 5);
  assert.deepEqual(items.map((item) => item.id), ['r0', 'r1', 'r2', 'r3', 'r4']);
  assert.equal(items.some((item) => item.id === 'done' || item.id === 'past' || item.id === 'off'), false);
});

test('buildTodayWidgetItems truncates titles, handles repeats and to-dos, and formats other days', () => {
  const longTitle = 'A very long reminder title that goes past the sixty character limit for widgets';
  const items = buildTodayWidgetItems({
    now: NOW,
    reminders: [
      {
        id: 'repeat',
        text: longTitle,
        date: '2026-12-01',
        time: '15:00',
        kind: 'timed',
        state: 'open',
        repeat: 'daily',
      },
      { id: 'tomorrow', text: 'Tomorrow task', date: '2027-01-02', time: '09:15', kind: 'timed', state: 'open' },
      { id: 'todo', text: 'Pay bill', kind: 'todo', state: 'open', due: '2027-01-01' },
    ],
    schedules: [],
  });
  assert.ok(items.length >= 3);
  const repeat = items.find((item) => item.id === 'repeat');
  assert.ok(repeat);
  assert.ok(repeat.title.length <= MAX_WIDGET_TEXT);
  assert.ok(repeat.title.endsWith('\u2026'));
  assert.equal(repeat.time, '15:00');
  const tomorrow = items.find((item) => item.id === 'tomorrow');
  assert.equal(tomorrow?.time, '2027-01-02 09:15');
  const todo = items.find((item) => item.id === 'todo');
  assert.deepEqual(todo, { id: 'todo', title: 'Pay bill', time: '2027-01-01', kind: 'todo' });
});

test('buildTodayWidgetItems returns an empty list for empty input', () => {
  assert.deepEqual(buildTodayWidgetItems({ reminders: [], schedules: [], now: NOW }), []);
  assert.deepEqual(buildTodayWidgetItems({ now: NOW }), []);
});

// ---------------------------------------------------------------------------
// 3. buildMyAppWidgetPayload
// ---------------------------------------------------------------------------

test('buildMyAppWidgetPayload returns null without an app', () => {
  assert.equal(buildMyAppWidgetPayload(null, [{ id: '1', text: 'One' }]), null);
  assert.equal(buildMyAppWidgetPayload(undefined, []), null);
  assert.equal(buildMyAppWidgetPayload({ id: '', name: 'App' }, []), null);
});

test('buildMyAppWidgetPayload takes up to 5 items, truncates text and keeps done', () => {
  const items = Array.from({ length: 7 }, (_, index) => ({
    id: `i${index}`,
    text: `Item number ${index} ${'with a long description '.repeat(4)}`,
    done: index === 1,
  }));
  const payload = buildMyAppWidgetPayload({ id: 'app-1', name: 'Shopping checklist' }, items);
  assert.ok(payload);
  assert.equal(payload.appId, 'app-1');
  assert.equal(payload.appName, 'Shopping checklist');
  assert.equal(payload.items.length, 5);
  assert.equal(payload.items[0]?.id, 'i0');
  assert.equal(payload.items[1]?.done, true);
  for (const item of payload.items) {
    assert.ok(item.text.length <= MAX_WIDGET_TEXT);
    assert.ok(item.text.endsWith('\u2026'));
  }
  assert.equal(payload.items.some((item) => item.id === 'i5' || item.id === 'i6'), false);
});

test('buildMyAppWidgetPayload skips items with no id or text and falls back to title', () => {
  const payload = buildMyAppWidgetPayload(
    { id: 'app-2', name: '  ' },
    [
      { id: 'ok', title: '  From title  ', done: false },
      { id: 'empty', text: '   ' },
      { text: 'No id' },
      null as never,
      { id: 'two', name: 'From name' },
    ],
  );
  assert.ok(payload);
  assert.equal(payload.appName, 'My App');
  assert.deepEqual(payload.items, [
    { id: 'ok', text: 'From title', done: false },
    { id: 'two', text: 'From name', done: false },
  ]);
});

// ---------------------------------------------------------------------------
// 4. parseWidgetDeepLink
// ---------------------------------------------------------------------------

test('parseWidgetDeepLink reads all widget links', () => {
  assert.deepEqual(parseWidgetDeepLink('myagent://chat?focus=1'), {
    route: '/',
    focusComposer: true,
  });
  assert.deepEqual(parseWidgetDeepLink('myagent://chat?mic=1'), {
    route: '/',
    focusComposer: true,
    startMic: true,
  });
  assert.deepEqual(parseWidgetDeepLink('myagent://todo'), { route: '/todo' });
  assert.deepEqual(parseWidgetDeepLink('myagent://my-app/app-42'), {
    route: '/my-app/[id]',
    id: 'app-42',
  });
  assert.deepEqual(parseWidgetDeepLink('myagent://my-app/a%20b'), {
    route: '/my-app/[id]',
    id: 'a b',
  });
});

test('parseWidgetDeepLink rejects bad input and unknown links', () => {
  assert.equal(parseWidgetDeepLink(null), null);
  assert.equal(parseWidgetDeepLink(undefined), null);
  assert.equal(parseWidgetDeepLink(''), null);
  assert.equal(parseWidgetDeepLink('https://example.com/chat?focus=1'), null);
  assert.equal(parseWidgetDeepLink('myagent://unknown'), null);
  assert.equal(parseWidgetDeepLink('myagent://my-app/'), null);
});

// ---------------------------------------------------------------------------
// 5. Native sources and manifest (home_screen only, no lock screen text)
// ---------------------------------------------------------------------------

const INFO_FILES = [
  'android/app/src/main/res/xml/widget_quick_ask_info.xml',
  'android/app/src/main/res/xml/widget_today_info.xml',
  'android/app/src/main/res/xml/widget_myapp_list_info.xml',
];

test('all 3 widget info files declare home_screen and never keyguard', () => {
  for (const file of INFO_FILES) {
    assert.ok(exists(file), `${file} exists`);
    const info = read(file);
    assert.ok(info.includes('android:widgetCategory="home_screen"'), `${file} uses home_screen`);
    assert.equal(/keyguard/i.test(info), false, `${file} has no keyguard`);
  }
});

test('AndroidManifest registers all 3 widget providers and no keyguard widget', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  for (const provider of ['QuickAskWidgetProvider', 'TodayWidgetProvider', 'MyAppListWidgetProvider']) {
    const start = manifest.indexOf(`android:name=".${provider}"`);
    assert.ok(start >= 0, `${provider} receiver exists`);
    const block = manifest.slice(start, manifest.indexOf('</receiver>', start));
    assert.ok(block.includes('android:exported="true"'), `${provider} is exported`);
    assert.ok(block.includes('android.appwidget.action.APPWIDGET_UPDATE'), `${provider} listens for updates`);
    const info = provider === 'QuickAskWidgetProvider'
      ? 'widget_quick_ask_info'
      : provider === 'TodayWidgetProvider'
        ? 'widget_today_info'
        : 'widget_myapp_list_info';
    assert.ok(block.includes(`android.appwidget.provider`), `${provider} has provider meta-data`);
    assert.ok(block.includes(`@xml/${info}`), `${provider} points at its info file`);
  }
  assert.equal(/keyguard/i.test(manifest), false);
});

test('provider Kotlin uses immutable pending intents and the right deep links', () => {
  const quick = read('android/app/src/main/java/app/myagent/mobile/QuickAskWidgetProvider.kt');
  assert.ok(quick.includes('FLAG_IMMUTABLE'));
  assert.ok(quick.includes('FLAG_UPDATE_CURRENT'));
  assert.ok(quick.includes('myagent://chat?focus=1'));
  assert.ok(quick.includes('myagent://chat?mic=1'));
  const today = read('android/app/src/main/java/app/myagent/mobile/TodayWidgetProvider.kt');
  assert.ok(today.includes('FLAG_IMMUTABLE'));
  assert.ok(today.includes('myagent://todo'));
  assert.ok(today.includes('Nothing due today'));
  assert.ok(today.includes('Open My Agent to connect'));
  const myApp = read('android/app/src/main/java/app/myagent/mobile/MyAppListWidgetProvider.kt');
  assert.ok(myApp.includes('FLAG_IMMUTABLE'));
  assert.ok(myApp.includes('ACTION_TOGGLE_TICK'));
  assert.ok(myApp.includes('PendingIntent.getBroadcast'));
  assert.ok(myApp.includes('myagent://my-app/'));
});

test('WidgetStore commits its clear synchronously and never logs text', () => {
  const store = read('android/app/src/main/java/app/myagent/mobile/WidgetStore.kt');
  const start = store.indexOf('fun clearAll');
  assert.ok(start >= 0, 'clearAll exists');
  const end = store.indexOf('fun isSignedIn', start);
  const clearAll = store.slice(start, end > start ? end : undefined);
  assert.ok(clearAll.includes('.clear().commit()') || clearAll.includes('.commit()'));
  assert.equal(/\bLog\.|\bprintln\b|printStackTrace/.test(store), false, 'never logs private text');
});

test('WidgetData module and package expose the 4 methods and are registered', () => {
  const module = read('android/app/src/main/java/app/myagent/mobile/WidgetDataModule.kt');
  assert.ok(module.includes('override fun getName(): String = "WidgetData"'));
  assert.ok(module.includes('fun updateTodayWidget'));
  assert.ok(module.includes('fun updateMyAppWidget'));
  assert.ok(module.includes('fun consumePendingTicks'));
  assert.ok(module.includes('fun clearAllWidgets'));
  const pkg = read('android/app/src/main/java/app/myagent/mobile/WidgetDataPackage.kt');
  assert.ok(pkg.includes('WidgetDataModule(reactContext)'));
  const app = read('android/app/src/main/java/app/myagent/mobile/MainApplication.kt');
  assert.ok(app.includes('add(WidgetDataPackage())'));
});

test('widget layouts and drawables match the calm card design', () => {
  assert.ok(read('android/app/src/main/res/drawable/widget_bg.xml').includes('#1E1F1A'));
  assert.ok(read('android/app/src/main/res/drawable/widget_bg.xml').includes('#34362E'));
  assert.ok(read('android/app/src/main/res/drawable/widget_bg.xml').includes('16dp'));
  assert.ok(read('android/app/src/main/res/drawable/widget_pill.xml').includes('#2A2D24'));
  const quick = read('android/app/src/main/res/layout/widget_quick_ask.xml');
  assert.ok(quick.includes('Message My Agent'));
  assert.ok(quick.includes('@+id/quick_ask_mic'));
  const today = read('android/app/src/main/res/layout/widget_today.xml');
  for (let slot = 1; slot <= 5; slot += 1) {
    assert.ok(today.includes(`@+id/today_row_${slot}`));
    assert.ok(today.includes(`@+id/today_title_${slot}`));
    assert.ok(today.includes(`@+id/today_time_${slot}`));
  }
  const myApp = read('android/app/src/main/res/layout/widget_myapp_list.xml');
  for (let slot = 1; slot <= 5; slot += 1) {
    assert.ok(myApp.includes(`@+id/myapp_row_${slot}`));
    assert.ok(myApp.includes(`@+id/myapp_item_${slot}`));
    assert.ok(myApp.includes(`@+id/myapp_tick_${slot}`));
  }
});

test('sign-out clears all widgets and the app wires widget sync and links', () => {
  const notifications = read('src/notifications/index.ts');
  const start = notifications.indexOf('export async function clearAllNotificationState');
  assert.ok(start >= 0, 'clearAllNotificationState exists');
  const clearAll = notifications.slice(start);
  assert.ok(clearAll.includes('clearAllWidgets()'), 'sign-out clears widgets');
  assert.ok(notifications.includes('syncTodayWidget'));

  const provider = read('src/state/AppProvider.tsx');
  assert.ok(provider.includes('syncTodayWidget'));
  assert.ok(provider.includes('syncMyAppWidget'));
  assert.ok(provider.includes('consumePendingWidgetTicks'));
  assert.ok(provider.includes('updateMyAppItem'));
  assert.ok(provider.includes('composerFocusNonce'));

  const layout = read('src/app/_layout.tsx');
  assert.ok(layout.includes('parseWidgetDeepLink'));
  assert.ok(layout.includes('focusComposer'));
  assert.ok(layout.includes('requestComposerMic'));

  const composer = read('src/components/Composer.tsx');
  assert.ok(composer.includes('composerFocusNonce'));
  assert.ok(composer.includes('composerMicNonce'));

  const myApp = read('src/components/MyAppPage.tsx');
  assert.ok(myApp.includes('chooseWidgetApp'));
  assert.ok(myApp.includes('syncMyAppWidget'));
});

test('new widget files have no TODO or FIXME markers', () => {
  const files = [
    'src/lib/widgets.ts',
    'android/app/src/main/java/app/myagent/mobile/WidgetStore.kt',
    'android/app/src/main/java/app/myagent/mobile/QuickAskWidgetProvider.kt',
    'android/app/src/main/java/app/myagent/mobile/TodayWidgetProvider.kt',
    'android/app/src/main/java/app/myagent/mobile/MyAppListWidgetProvider.kt',
    'android/app/src/main/java/app/myagent/mobile/WidgetDataModule.kt',
    'android/app/src/main/java/app/myagent/mobile/WidgetDataPackage.kt',
  ];
  for (const file of files) {
    assert.equal(/TODO|FIXME/.test(read(file)), false, `${file} has no TODO`);
  }
});
