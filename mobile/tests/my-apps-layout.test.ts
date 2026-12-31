import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_LAYOUT,
  appearsLabel,
  isAppearing,
  migrateStoredTabs,
  resolveLayout,
  sanitizeLayout,
  type LayoutAppInfo,
  type LayoutEntry,
} from '../src/lib/my-apps-layout.ts';
import { bottomBarClearance, barBottomOffset, BAR_HEIGHT, BAR_EDGE } from '../src/lib/bottom-bar.ts';
import { planMessageMenu } from '../src/lib/message-menu.ts';

// 2026-12-30 is a Wednesday (ISO day 3).
const wednesdayNoon = new Date(2026, 11, 30, 12, 0, 0);
const appId = (i: number) => `app:${String(i).padStart(8, '0')}-2222-4333-8444-555555555555`;

test('sanitizeLayout removes bad entries, duplicates, feed, ideas and goals and apps in both lists', () => {
  const layout = sanitizeLayout({
    tabs: ['feed', 'app:11111111-2222-4333-8444-555555555555', 'feed', 'bogus', 'app:bad'],
    hidden: ['11111111-2222-4333-8444-555555555555', '22222222-2222-4333-8444-555555555555', '22222222-2222-4333-8444-555555555555'],
  });
  assert.deepEqual(layout.tabs, ['app:11111111-2222-4333-8444-555555555555', 'todo']);
  assert.deepEqual(layout.hidden, ['22222222-2222-4333-8444-555555555555']);
  const many = sanitizeLayout({ tabs: Array.from({ length: 20 }, (_, i) => (i % 2 ? 'feed' : 'ideas')) });
  assert.deepEqual(many.tabs, ['todo']);
  const twelve = sanitizeLayout({
    tabs: ['feed', 'ideas', 'goals', 'library', ...Array.from({ length: 9 }, (_, i) => appId(i))],
  });
  assert.equal(twelve.tabs.length, 11);
  assert.deepEqual(twelve.tabs.slice(0, 1), ['library']);
  assert.equal(twelve.tabs[twelve.tabs.length - 1], 'todo');
});

test('migration: old layout with goals, without goals, with apps, at the most entries and damaged', () => {
  // Old layout with goals loses goals once; a second pass changes nothing.
  const withGoals = sanitizeLayout({ tabs: ['todo', 'goals', 'library'], hidden: [] });
  assert.deepEqual(withGoals.tabs, ['todo', 'library']);
  assert.deepEqual(sanitizeLayout(withGoals).tabs, ['todo', 'library']);
  assert.deepEqual(migrateStoredTabs(withGoals.tabs), ['todo', 'library']);

  // A layout without goals stays as it is.
  assert.deepEqual(sanitizeLayout({ tabs: ['library', 'todo'], hidden: [] }).tabs, ['library', 'todo']);

  // With apps: goals goes, the apps keep their order, tasks stays where it was.
  const withApps = sanitizeLayout({ tabs: ['goals', appId(1), 'todo', appId(2), 'library'], hidden: [] });
  assert.deepEqual(withApps.tabs, [appId(1), 'todo', appId(2), 'library']);

  // At the most entries (12): goals is removed and nothing is added.
  const full = sanitizeLayout({
    tabs: ['goals', 'todo', 'library', ...Array.from({ length: 10 }, (_, i) => appId(i + 3))],
    hidden: [],
  });
  assert.equal(full.tabs.length, 12);
  assert.equal(full.tabs.includes('goals' as LayoutEntry), false);
  assert.deepEqual(full.tabs.slice(0, 2), ['todo', 'library']);
  assert.equal(full.tabs.length, 12);

  // Only goals (and legacy entries): Tasks is added.
  assert.deepEqual(sanitizeLayout({ tabs: ['goals', 'feed', 'ideas'], hidden: [] }).tabs, ['todo']);

  // Damaged input.
  assert.deepEqual(sanitizeLayout(null).tabs, ['todo', 'library']);
  assert.deepEqual(sanitizeLayout({ tabs: 'goals', hidden: 'x' }).tabs, ['todo', 'library']);
  assert.deepEqual(sanitizeLayout({ tabs: [1, null, 'goals', {}, 'todo'], hidden: [] }).tabs, ['todo']);
});

test('appearing: always, weekdays and a window that does not cross midnight', () => {
  assert.equal(isAppearing(null, wednesdayNoon), true);
  assert.equal(isAppearing({ days: [1, 2, 3, 4, 5] }, wednesdayNoon), true);
  assert.equal(isAppearing({ days: [6, 7] }, wednesdayNoon), false);
  assert.equal(isAppearing({ days: [3], from: '08:00', to: '16:00' }, wednesdayNoon), true);
  assert.equal(isAppearing({ days: [3], from: '08:00', to: '12:00' }, wednesdayNoon), false);
  assert.equal(isAppearing({ days: [3], from: '12:00', to: '16:00' }, wednesdayNoon), true);
  assert.equal(isAppearing({ days: [] }, wednesdayNoon), false);
});

test('appearing: a window that passes midnight belongs to the day it started', () => {
  const tuesdayLate = new Date(2026, 11, 29, 23, 0, 0);
  const wednesdayEarly = new Date(2026, 11, 30, 1, 30, 0);
  const wednesdayLate = new Date(2026, 11, 30, 23, 0, 0);
  const thursdayEarly = new Date(2026, 11, 31, 1, 30, 0);
  const appears = { days: [2], from: '22:00', to: '02:00' }; // Tuesdays only
  assert.equal(isAppearing(appears, tuesdayLate), true);
  assert.equal(isAppearing(appears, wednesdayEarly), true);
  assert.equal(isAppearing({ days: [2], from: '22:00', to: '02:00' }, wednesdayLate), false);
  assert.equal(isAppearing(appears, thursdayEarly), false);
});

test('resolveLayout shows Tasks and Library before apps, at most four beside Chat', () => {
  const apps: LayoutAppInfo[] = [
    { id: '11111111-2222-4333-8444-555555555555', name: 'Planner', icon: '📅', appears: { days: [3], from: '08:00', to: '16:00' } },
    { id: '22222222-2222-4333-8444-555555555555', name: 'Weekend', icon: '🎉', appears: { days: [6, 7] } },
    { id: '33333333-2222-4333-8444-555555555555', name: 'List', icon: '🛒', appears: null },
    { id: '44444444-2222-4333-8444-555555555555', name: 'Notes', icon: '📝', appears: null },
  ];
  const layout = sanitizeLayout({
    tabs: ['feed', 'app:11111111-2222-4333-8444-555555555555', 'ideas', 'goals', 'library', 'app:33333333-2222-4333-8444-555555555555', 'app:44444444-2222-4333-8444-555555555555'],
    hidden: ['22222222-2222-4333-8444-555555555555'],
  });
  const resolved = resolveLayout(layout, apps, wednesdayNoon);
  // Chat + Tasks, Library, Planner, List = five together; Notes waits in the menu.
  assert.deepEqual(resolved.visibleTabs, ['todo', 'library', 'app:11111111-2222-4333-8444-555555555555', 'app:33333333-2222-4333-8444-555555555555']);
  assert.deepEqual(resolved.menuBuiltins, []);
  assert.deepEqual(resolved.menuApps.map((app) => app.name), ['Notes']);

  // On Sunday the planner is outside its time and the weekend app is hidden anyway.
  const sunday = new Date(2026, 11, 27, 12, 0, 0);
  const sundayLayout = resolveLayout(layout, apps, sunday);
  assert.deepEqual(sundayLayout.visibleTabs, ['todo', 'library', 'app:33333333-2222-4333-8444-555555555555', 'app:44444444-2222-4333-8444-555555555555']);
  assert.deepEqual(sundayLayout.menuApps, []);
  assert.deepEqual(sundayLayout.menuBuiltins, []);
});

test('an app shown in a tab is not in the menu, even outside its time', () => {
  const apps: LayoutAppInfo[] = [
    { id: '11111111-2222-4333-8444-555555555555', name: 'Planner', icon: '📅', appears: { days: [1] } },
  ];
  const layout = sanitizeLayout({ tabs: ['feed', 'app:11111111-2222-4333-8444-555555555555'], hidden: [] });
  const resolved = resolveLayout(layout, apps, wednesdayNoon);
  assert.deepEqual(resolved.visibleTabs, ['todo']);
  assert.deepEqual(resolved.menuApps, []);
  assert.deepEqual(resolved.menuBuiltins, ['library']);
});

test('default layout has Tasks and Library; goals is gone from every stored layout', () => {
  assert.deepEqual(DEFAULT_LAYOUT.tabs, ['todo', 'library']);
  assert.deepEqual(DEFAULT_LAYOUT.hidden, []);
  assert.deepEqual(sanitizeLayout({ tabs: ['feed', 'ideas', 'goals', 'library'], hidden: [] }).tabs, ['library', 'todo']);
  assert.deepEqual(sanitizeLayout({ tabs: ['todo', 'goals', 'library'], hidden: [] }).tabs, ['todo', 'library']);
});

test('appearsLabel describes days and times', () => {
  assert.equal(appearsLabel(null), 'Always');
  assert.equal(appearsLabel({ days: [1, 2, 3, 4, 5] }), 'Mon–Fri');
  assert.equal(appearsLabel({ days: [6, 7], from: '09:00', to: '17:00' }), 'Sat–Sun, 09:00–17:00');
  assert.equal(appearsLabel({ days: [1, 2, 3, 4, 5, 6, 7] }), 'Every day');
  assert.equal(appearsLabel({ days: [1, 3, 5], from: '22:00', to: '02:00' }), 'Mon, Wed, Fri, 22:00–02:00');
});

test('page end padding clears the floating bar and the system bar', () => {
  assert.equal(barBottomOffset(0), BAR_EDGE);
  assert.equal(barBottomOffset(24), BAR_EDGE + 24);
  const clearance = bottomBarClearance(24);
  assert.ok(clearance >= barBottomOffset(24) + BAR_HEIGHT);
  assert.equal(clearance, BAR_EDGE + 24 + BAR_HEIGHT + 16);
  assert.equal(bottomBarClearance(0), 12 + 64 + 16);
});

test('long press menu stays below the safe area and the camera hole', () => {
  const plan = planMessageMenu({
    messageTop: 10,
    messageHeight: 60,
    windowHeight: 800,
    reactionsHeight: 56,
    menuHeight: 8 + 48 * 5,
    safeTop: 40,
  });
  assert.ok(plan.reactionsTop >= 40);
  assert.ok(plan.menuTop > plan.reactionsTop);
  // A long message near the top also starts below the safe area.
  const long = planMessageMenu({
    messageTop: 6,
    messageHeight: 700,
    windowHeight: 800,
    reactionsHeight: 56,
    menuHeight: 8 + 48 * 5,
    safeTop: 44,
  });
  assert.ok(long.reactionsTop >= 44);
});
