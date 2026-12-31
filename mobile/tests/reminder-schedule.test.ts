import test from 'node:test';
import assert from 'node:assert/strict';

import {
  planAllRings,
  planReminderRings,
  localDateKey,
  type FullReminder,
} from '../src/lib/reminders-plan.ts';
import {
  MESSAGE_CHANNEL,
  REMINDER_CHANNEL,
  isTimeChangeTaskPayload,
  parseReminderSnapshot,
  planRingSchedule,
  planSnapshotReschedule,
  serializeReminderSnapshot,
  type ReminderSnapshot,
  type ScheduledReminderEntry,
} from '../src/lib/reminder-sync.ts';
import {
  isReminderNotificationId,
  reminderNotificationIds,
  shouldFallBackToLegacyReminders,
  shouldSyncOnRevision,
} from '../src/lib/notifications-diff.ts';

function at(year: number, month: number, day: number, hour: number, minute: number): Date {
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

const SERVER = 'http://127.0.0.1:4311';
const NOW = at(2026, 12, 30, 10, 0);

function keepReminder(): FullReminder {
  return {
    id: 'k1',
    text: 'Pay the bill',
    kind: 'timed',
    date: '2026-12-30',
    time: '11:00',
    repeat: 'none',
    againEvery: 30,
    againUntil: '21:00',
    state: 'open',
    createdAt: '2026-12-30T08:00:00.000Z',
  };
}

test('every planned ring is scheduled with its own identifier, not only the nearest one', () => {
  const rings = planReminderRings(keepReminder(), NOW, { horizonDays: 1 });
  const todayRings = rings.filter((ring) => localDateKey(ring.at) === '2026-12-30');
  assert.ok(todayRings.length > 1, 'keep reminding has several rings today');
  const unique = new Set(rings.map((ring) => ring.identifier));
  assert.equal(unique.size, rings.length, 'every occurrence has its own identifier');
  for (const ring of rings) {
    assert.match(ring.identifier, /^rem:k1:\d{8}T\d{4}$/);
  }

  const plan = planRingSchedule({
    rings,
    scheduled: [],
    enabled: true,
    rescheduleAll: false,
    server: SERVER,
  });
  assert.equal(plan.cancel.length, 0);
  assert.equal(plan.schedule.length, rings.length, 'all rings are passed to the notification library');
  assert.deepEqual(
    plan.schedule.map((op) => op.identifier).sort(),
    rings.map((ring) => ring.identifier).sort(),
  );
  for (const op of plan.schedule) {
    assert.equal(op.data.server, SERVER, 'the server is written in every scheduled notification');
    assert.equal(op.categoryIdentifier, 'reminder-buttons');
    assert.equal(op.channelId, REMINDER_CHANNEL);
    assert.equal(op.sound, 'default');
  }
});

test('a second identical sync keeps existing rings and a changed time reschedules them', () => {
  const rings = planReminderRings(keepReminder(), NOW, { horizonDays: 1 });
  const existing: ScheduledReminderEntry[] = rings.map((ring) => ({
    identifier: ring.identifier,
    at: ring.at.toISOString(),
  }));

  const same = planRingSchedule({
    rings,
    scheduled: existing,
    enabled: true,
    rescheduleAll: false,
    server: SERVER,
  });
  assert.deepEqual(same.cancel, []);
  assert.equal(same.schedule.length, 0);

  const moved = rings.map((ring, index) =>
    index === 0 ? { ...ring, at: new Date(ring.at.getTime() + 600_000) } : ring,
  );
  const movedPlan = planRingSchedule({
    rings: moved,
    scheduled: existing,
    enabled: true,
    rescheduleAll: false,
    server: SERVER,
  });
  assert.deepEqual(movedPlan.cancel, [rings[0]!.identifier]);
  assert.deepEqual(movedPlan.schedule.map((op) => op.identifier), [rings[0]!.identifier]);
  assert.equal(movedPlan.schedule[0]!.at, moved[0]!.at.toISOString());
});

test('removed rings are cancelled by identifier and todo daily line uses the silent channel', () => {
  const todos: FullReminder[] = [
    { id: 't1', text: 'Send the form', kind: 'todo', state: 'open' },
  ];
  const rings = planAllRings(
    { reminders: [keepReminder()], todos, dailyAt: '18:00' },
    NOW,
    { horizonDays: 0, maxTotal: 30 },
  );
  const daily = rings.find((ring) => ring.kind === 'todo_daily');
  assert.ok(daily);
  assert.match(daily.identifier, /^todo:daily:\d{8}T1800$/);

  const removed = rings.filter((ring) => ring.identifier !== daily.identifier);
  const scheduled: ScheduledReminderEntry[] = rings.map((ring) => ({
    identifier: ring.identifier,
    at: ring.at.toISOString(),
  }));
  const plan = planRingSchedule({
    rings: removed,
    scheduled,
    enabled: true,
    rescheduleAll: false,
    server: SERVER,
  });
  assert.deepEqual(plan.cancel, [daily.identifier]);
  const todoOps = plan.schedule.filter((op) => op.identifier === daily.identifier);
  assert.equal(todoOps.length, 0);
});

test('with reminders off, both rem: and todo: alarms are cancelled and nothing is scheduled', () => {
  const scheduled: ScheduledReminderEntry[] = [
    { identifier: 'rem:r1:20261230T1100', at: at(2026, 12, 30, 11, 0).toISOString() },
    { identifier: 'todo:daily:20261230T1800', at: at(2026, 12, 30, 18, 0).toISOString() },
    { identifier: 'msg:main:1', at: null },
  ];
  const plan = planRingSchedule({
    rings: planReminderRings(keepReminder(), NOW, { horizonDays: 1 }),
    scheduled,
    enabled: false,
    rescheduleAll: false,
    server: SERVER,
  });
  assert.equal(plan.schedule.length, 0);
  assert.deepEqual(plan.cancel.sort(), ['rem:r1:20261230T1100', 'todo:daily:20261230T1800']);
  assert.equal(isReminderNotificationId('rem:r1:20261230T1100'), true);
  assert.equal(isReminderNotificationId('todo:daily:20261230T1800'), true);
  assert.equal(isReminderNotificationId('todo:t1:20261230T0900'), true);
  assert.equal(isReminderNotificationId('msg:main:1'), false);
  assert.deepEqual(
    reminderNotificationIds(['rem:a', 'todo:b', 'msg:c', 'job:1']),
    ['rem:a', 'todo:b'],
  );
});

test('a snapshot re-plans every ring after a clock change without the server', () => {
  const reminder: FullReminder = {
    id: 'd1',
    text: 'Take the bins out',
    kind: 'timed',
    date: '2026-12-01',
    time: '09:00',
    repeat: 'daily',
    state: 'open',
  };
  const snapshot: ReminderSnapshot = {
    server: SERVER,
    reminders: [reminder],
    todos: [],
    dailyAt: null,
    savedAt: at(2026, 12, 30, 8, 0).toISOString(),
  };
  const roundTrip = parseReminderSnapshot(serializeReminderSnapshot(snapshot));
  assert.ok(roundTrip);
  assert.equal(roundTrip!.server, SERVER);
  assert.equal(roundTrip!.reminders[0]!.id, 'd1');

  const oldRing = `rem:d1:${localDateKey(at(2026, 12, 30, 9, 0)).replace(/-/g, '')}T0900`;
  const scheduled: ScheduledReminderEntry[] = [
    { identifier: oldRing, at: at(2026, 12, 30, 9, 0).toISOString() },
    { identifier: 'msg:main:1', at: null },
  ];
  // The phone clock jumped to the next day at 08:00 local time.
  const plan = planSnapshotReschedule({
    snapshot,
    queue: [],
    scheduled,
    enabled: true,
    now: at(2026, 12, 31, 8, 0),
  });
  assert.deepEqual(plan.cancel, [oldRing]);
  const op = plan.schedule.find((entry) => entry.data.reminderId === 'd1');
  assert.ok(op, 'the daily reminder is scheduled again');
  assert.equal(op!.data.server, SERVER);
  assert.equal(op!.at, at(2026, 12, 31, 9, 0).toISOString());
  assert.equal(new Date(op!.at).getHours(), 9, 'the ring stays at the chosen wall-clock hour');
  assert.equal(op!.channelId, REMINDER_CHANNEL);

  const dailyLinePlan = planSnapshotReschedule({
    snapshot: { ...snapshot, dailyAt: '18:00', todos: [{ id: 't1', text: 'Ship it', kind: 'todo', state: 'open' }] },
    queue: [],
    scheduled: [],
    enabled: true,
    now: at(2026, 12, 31, 8, 0),
  });
  const line = dailyLinePlan.schedule.find((entry) => entry.identifier.startsWith('todo:daily:'));
  assert.ok(line);
  assert.equal(line!.channelId, MESSAGE_CHANNEL);
  assert.equal(line!.sound, false);
});

test('a queued Done is applied to the snapshot so today is not scheduled again', () => {
  const reminder: FullReminder = {
    id: 'd2',
    text: 'Water plants',
    kind: 'timed',
    date: '2026-12-01',
    time: '09:00',
    repeat: 'daily',
    state: 'open',
    doneDates: [],
  };
  const snapshot: ReminderSnapshot = {
    server: SERVER,
    reminders: [reminder],
    todos: [],
    dailyAt: null,
    savedAt: at(2026, 12, 30, 8, 0).toISOString(),
  };
  const plan = planSnapshotReschedule({
    snapshot,
    queue: [
      {
        clientId: 'c1',
        at: at(2026, 12, 31, 8, 0).toISOString(),
        server: SERVER,
        action: 'done',
        reminderId: 'd2',
        date: '2026-12-31',
      },
    ],
    scheduled: [],
    enabled: true,
    now: at(2026, 12, 31, 8, 0),
    options: { horizonDays: 1, maxTotal: 10 },
  });
  assert.equal(plan.schedule.length, 1);
  assert.equal(new Date(plan.schedule[0]!.at).getDate(), 1, 'next ring is 1 January, not today');
});

test('the time-change task payload is recognised and old shapes are ignored', () => {
  assert.equal(isTimeChangeTaskPayload({ kind: 'time-change', action: 'TIME_SET' }), true);
  assert.equal(isTimeChangeTaskPayload({ notification: {}, actionIdentifier: 'done' }), false);
  assert.equal(isTimeChangeTaskPayload(null), false);
  assert.equal(isTimeChangeTaskPayload('time-change'), false);
});

test('a missing full reminders route falls back to the legacy reminder list', () => {
  assert.equal(shouldFallBackToLegacyReminders({ kind: 'not_set_up', status: 404 }), true);
  assert.equal(shouldFallBackToLegacyReminders({ kind: 'not_set_up', status: null }), true);
  assert.equal(shouldFallBackToLegacyReminders({ kind: 'not_reachable' }), false);
  assert.equal(shouldFallBackToLegacyReminders({ kind: 'http', status: 500 }), false);
  assert.equal(shouldFallBackToLegacyReminders({ kind: 'wrong_key', status: 401 }), false);
  assert.equal(shouldFallBackToLegacyReminders(null), false);
});

test('a revision change asks for one more sync; the same or lower revision does not', () => {
  assert.equal(shouldSyncOnRevision(0, 1), true);
  assert.equal(shouldSyncOnRevision(2, 5), true);
  assert.equal(shouldSyncOnRevision(2, 2), false);
  assert.equal(shouldSyncOnRevision(2, 1), false);
});
