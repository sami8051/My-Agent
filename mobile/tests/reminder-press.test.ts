import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ACTION_DONE,
  ACTION_HOUR,
  ACTION_TOMORROW,
  createPressDeduper,
  pressKey,
} from '../src/lib/reminder-actions.ts';
import {
  notificationResponseToken,
  notificationServerMatches,
  planReminderPress,
  type PressScheduledEntry,
} from '../src/lib/reminder-press.ts';

const SERVER = 'http://127.0.0.1:4311';
const OTHER = 'https://other.example.com';

function nowAt(hour: number, minute: number): Date {
  return new Date(2026, 11, 30, hour, minute, 0, 0);
}

function dataFor(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'reminder',
    reminderId: 'r1',
    appId: null,
    ringKind: 'reminder',
    askKeep: false,
    at: nowAt(9, 0).toISOString(),
    repeat: 'none',
    time: '09:00',
    targetKind: 'timed',
    server: SERVER,
    ...overrides,
  };
}

test('Done removes the shown notification, cancels all rings of a one-time reminder and queues the change', () => {
  const scheduled: PressScheduledEntry[] = [
    { identifier: 'rem:r1:20261230T0900', reminderId: 'r1', at: nowAt(9, 0).toISOString() },
    { identifier: 'rem:r1:20261230T0930', reminderId: 'r1', at: nowAt(9, 30).toISOString() },
    { identifier: 'rem:r2:20261230T0900', reminderId: 'r2', at: nowAt(9, 0).toISOString() },
  ];
  const plan = planReminderPress({
    actionIdentifier: ACTION_DONE,
    identifier: 'rem:r1:20261230T0900',
    occurrence: '1767085200000',
    data: dataFor(),
    server: SERVER,
    now: nowAt(9, 0),
    clientId: 'c1',
    scheduled,
  });
  assert.ok(plan);
  assert.equal(plan!.change.action, 'done');
  assert.equal(plan!.change.reminderId, 'r1');
  assert.equal(plan!.change.server, SERVER);
  assert.equal(plan!.change.date, undefined, 'a one-time reminder has no done date');
  assert.deepEqual(plan!.dismiss, ['rem:r1:20261230T0900']);
  assert.deepEqual(plan!.cancel.sort(), ['rem:r1:20261230T0900', 'rem:r1:20261230T0930']);
  assert.equal(plan!.schedule.length, 0);
});

test('Done on a repeating reminder cancels only the rings of that day and keeps later days', () => {
  const scheduled: PressScheduledEntry[] = [
    { identifier: 'rem:d1:20261230T0900', reminderId: 'd1', at: nowAt(9, 0).toISOString() },
    { identifier: 'rem:d1:20261231T0900', reminderId: 'd1', at: new Date(2026, 11, 31, 9, 0).toISOString() },
  ];
  const plan = planReminderPress({
    actionIdentifier: ACTION_DONE,
    identifier: 'rem:d1:20261230T0900',
    occurrence: '1767085200000',
    data: dataFor({ reminderId: 'd1', repeat: 'daily' }),
    server: SERVER,
    now: nowAt(9, 0),
    clientId: 'c2',
    scheduled,
  });
  assert.ok(plan);
  assert.equal(plan!.change.date, '2026-12-30');
  assert.deepEqual(plan!.cancel, ['rem:d1:20261230T0900']);
  const kept = scheduled.filter((entry) => !plan!.cancel.includes(entry.identifier));
  assert.deepEqual(kept.map((entry) => entry.identifier), ['rem:d1:20261231T0900']);
});

test('In 1 hour queues a snooze and sets the new ring on the phone without the PC', () => {
  const scheduled: PressScheduledEntry[] = [
    { identifier: 'rem:r1:20261230T0900', reminderId: 'r1', at: nowAt(9, 0).toISOString() },
    { identifier: 'rem:r1:20261230T0930', reminderId: 'r1', at: nowAt(9, 30).toISOString() },
    { identifier: 'rem:r1:20261230T1100', reminderId: 'r1', at: nowAt(11, 0).toISOString() },
  ];
  const plan = planReminderPress({
    actionIdentifier: ACTION_HOUR,
    identifier: 'rem:r1:20261230T0900',
    occurrence: '1767085200000',
    data: dataFor(),
    server: SERVER,
    now: nowAt(9, 0),
    clientId: 'c3',
    scheduled,
    title: 'Reminder',
    body: 'Call Sara',
  });
  assert.ok(plan);
  assert.equal(plan!.change.action, 'snooze');
  assert.deepEqual(plan!.change.snooze, { date: '2026-12-30', time: '10:00' });
  assert.deepEqual(plan!.dismiss, ['rem:r1:20261230T0900']);
  assert.deepEqual(plan!.cancel.sort(), ['rem:r1:20261230T0900', 'rem:r1:20261230T0930']);
  assert.equal(plan!.schedule.length, 1);
  const ring = plan!.schedule[0]!;
  assert.equal(ring.identifier, 'rem:r1:20261230T1000');
  assert.equal(ring.at.toISOString(), nowAt(10, 0).toISOString());
  assert.equal(ring.title, 'Reminder');
  assert.equal(ring.body, 'Call Sara');
  assert.equal(ring.data.server, SERVER);
  assert.equal(ring.data.at, nowAt(10, 0).toISOString());
  assert.equal(ring.data.reminderId, 'r1');
  assert.equal(ring.data.targetKind, 'timed');
});

test('Tomorrow sets a ring for the same time next day and works with the PC off', () => {
  const plan = planReminderPress({
    actionIdentifier: ACTION_TOMORROW,
    identifier: 'rem:r1:20261230T0900',
    occurrence: '1767085200000',
    data: dataFor({ time: '08:15' }),
    server: SERVER,
    now: nowAt(9, 0),
    clientId: 'c4',
    scheduled: [],
    title: 'Reminder',
    body: 'Call back',
  });
  assert.ok(plan);
  assert.deepEqual(plan!.change.snooze, { date: '2026-12-31', time: '08:15' });
  assert.equal(plan!.schedule[0]!.identifier, 'rem:r1:20261231T0815');
  assert.equal(plan!.schedule[0]!.at.toISOString(), new Date(2026, 11, 31, 8, 15, 0, 0).toISOString());
});

test('a button response for another server or without a server is ignored', () => {
  const base = {
    actionIdentifier: ACTION_DONE,
    identifier: 'rem:r1:20261230T0900',
    occurrence: '1767085200000',
    server: SERVER,
    now: nowAt(9, 0),
    clientId: 'c5',
    scheduled: [],
  };
  assert.equal(planReminderPress({ ...base, data: dataFor({ server: OTHER }) }), null);
  const noServer = dataFor();
  delete (noServer as Record<string, unknown>).server;
  assert.equal(planReminderPress({ ...base, data: noServer }), null);
  assert.equal(notificationServerMatches(dataFor({ server: OTHER }), SERVER), false);
  assert.equal(notificationServerMatches(noServer, SERVER), false);
  assert.equal(notificationServerMatches(dataFor(), SERVER), true);
});

test('the same button on a later ring is accepted and only the duplicate of the same occurrence is dropped', () => {
  const first = pressKey('rem:r1:20261230T0900', ACTION_DONE, '1767085200000');
  const second = pressKey('rem:r1:20261230T0900', ACTION_DONE, '1767171600000');
  assert.notEqual(first, second);
  const deduper = createPressDeduper();
  assert.equal(deduper.accept(first), true);
  assert.equal(deduper.accept(first), false, 'the same ring pressed twice is dropped once');
  assert.equal(deduper.accept(second), true, 'the same identifier + action on a later ring is accepted');
  assert.equal(deduper.accept(pressKey('rem:r1:20261230T0900', ACTION_HOUR, '1767171600000')), true);
});

test('the stored response token is stable for one response and different for a later date', () => {
  const first = notificationResponseToken('rem:r1:20261230T0900', ACTION_DONE, 1767085200000);
  const duplicate = notificationResponseToken('rem:r1:20261230T0900', ACTION_DONE, 1767085200000);
  const later = notificationResponseToken('rem:r1:20261230T0900', ACTION_DONE, 1767171600000);
  assert.equal(first, duplicate);
  assert.notEqual(first, later);
  const deduper = createPressDeduper();
  assert.equal(deduper.accept(first), true);
  assert.equal(deduper.accept(duplicate), false);
  assert.equal(deduper.accept(later), true);
});
