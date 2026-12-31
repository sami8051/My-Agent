import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ACTION_DONE,
  ACTION_HOUR,
  ACTION_TOMORROW,
  applyQueueToReminders,
  changeFromPress,
  clearQueueOnSignOut,
  completeReminder,
  createPressDeduper,
  decidePress,
  enqueueChange,
  pressKey,
  queueForServer,
  queuedReminderIds,
  removeChanges,
  type QueuedChange,
} from '../src/lib/reminder-actions.ts';
import type { FullReminder } from '../src/lib/reminders-plan.ts';

const SERVER = 'http://127.0.0.1:4311';

test('queuedReminderIds lists only reminders waiting for this server', () => {
  const queue: QueuedChange[] = [
    { clientId: 'a', at: '2026-12-30T09:00:00.000Z', server: SERVER, action: 'done', reminderId: 'r1' },
    { clientId: 'b', at: '2026-12-30T09:01:00.000Z', server: SERVER, action: 'snooze', reminderId: 'r2', snooze: { date: '2026-12-30', time: '10:00' } },
    { clientId: 'c', at: '2026-12-30T09:02:00.000Z', server: OTHER, action: 'done', reminderId: 'r3' },
  ];
  assert.deepEqual(queuedReminderIds(queue, SERVER).sort(), ['r1', 'r2']);
  assert.deepEqual(queuedReminderIds(queue, OTHER), ['r3']);
});
const OTHER = 'https://other.example.com';

function nowAt(hour: number, minute: number): Date {
  return new Date(2026, 11, 30, hour, minute, 0, 0);
}

test('Done finishes a one-time reminder, and a repeating one only for that day', () => {
  const now = nowAt(9, 0);
  assert.deepEqual(decidePress({ reminderId: 'r1', repeat: 'none' }, ACTION_DONE, now), { action: 'done', date: null });
  const repeating = decidePress({ reminderId: 'r2', repeat: 'daily' }, ACTION_DONE, now);
  assert.deepEqual(repeating, { action: 'done', date: '2026-12-30' });
});

test('In 1 hour snoozes one hour ahead, Tomorrow keeps the reminder time next day', () => {
  const late = decidePress({ reminderId: 'r1', repeat: 'none' }, ACTION_HOUR, new Date(2026, 11, 30, 23, 30, 0, 0));
  assert.deepEqual(late, { action: 'snooze', snooze: { date: '2026-12-31', time: '00:30' } });
  const tomorrow = decidePress({ reminderId: 'r1', repeat: 'none', time: '09:00' }, ACTION_TOMORROW, nowAt(9, 0));
  assert.deepEqual(tomorrow, { action: 'snooze', snooze: { date: '2026-12-31', time: '09:00' } });
});

test('a press that arrives twice is handled once by identifier and action', () => {
  const seen = createPressDeduper();
  const key = pressKey('rem:r1', ACTION_DONE);
  assert.equal(seen.accept(key), true);
  assert.equal(seen.accept(key), false, 'the second arrival of the same press is dropped');
  assert.equal(seen.accept(pressKey('rem:r1', ACTION_HOUR)), true);
  const again = createPressDeduper(['rem:r1|done']);
  assert.equal(again.accept(key), false, 'a stored handled press stays handled');
});

test('a press becomes a queued change with clientId, at and its server', () => {
  const now = nowAt(9, 0);
  const press = decidePress({ reminderId: 'r1', repeat: 'none' }, ACTION_DONE, now)!;
  const change = changeFromPress({
    clientId: '11111111-1111-4111-8111-111111111111',
    at: now,
    server: SERVER,
    press,
    target: { reminderId: 'r1', repeat: 'none' },
  });
  assert.equal(change.action, 'done');
  assert.equal(change.clientId, '11111111-1111-4111-8111-111111111111');
  assert.equal(change.at, now.toISOString());
  assert.equal(change.server, SERVER);
  assert.equal(change.reminderId, 'r1');
  const queue = enqueueChange(enqueueChange([], change), change);
  assert.equal(queue.length, 1, 'the same clientId is never queued twice');
});

test('another server never gets queued changes and sign-out empties the queue', () => {
  const queue: QueuedChange[] = [
    { clientId: 'a', at: new Date().toISOString(), server: SERVER, action: 'done', reminderId: 'r1' },
    { clientId: 'b', at: new Date().toISOString(), server: OTHER, action: 'done', reminderId: 'r2' },
  ];
  assert.deepEqual(queueForServer(queue, SERVER).map((entry) => entry.clientId), ['a']);
  assert.deepEqual(queueForServer(queue, OTHER).map((entry) => entry.clientId), ['b']);
  assert.deepEqual(queueForServer(queue, 'https://new.example.com'), []);
  const full: QueuedChange[] = Array.from({ length: 50 }, (_, index) => ({
    clientId: `id-${index}`,
    at: new Date().toISOString(),
    server: SERVER,
    action: 'done' as const,
  }));
  assert.deepEqual(clearQueueOnSignOut(), []);
  assert.equal(removeChanges(full, ['id-1', 'id-2']).length, 48);
});

test('a sync that comes before the queue is empty does not bring a finished reminder back', () => {
  const serverAnswer: FullReminder[] = [
    { id: 'r1', text: 'Pay the bill', kind: 'timed', date: '2026-12-30', time: '09:00', repeat: 'none', state: 'open' },
    { id: 'r2', text: 'Bins', kind: 'timed', date: '2026-12-30', time: '09:00', repeat: 'daily', state: 'open', doneDates: [] },
    { id: 'r3', text: 'Call', kind: 'timed', date: '2026-12-30', time: '12:00', repeat: 'none', state: 'open' },
  ];
  const queue: QueuedChange[] = [
    { clientId: 'c1', at: '2026-12-30T09:01:00.000Z', server: SERVER, action: 'done', reminderId: 'r1' },
    { clientId: 'c2', at: '2026-12-30T09:01:00.000Z', server: SERVER, action: 'done', reminderId: 'r2', date: '2026-12-30' },
    { clientId: 'c3', at: '2026-12-30T09:02:00.000Z', server: SERVER, action: 'snooze', reminderId: 'r3', snooze: { date: '2026-12-30', time: '10:00' } },
  ];
  const applied = applyQueueToReminders(serverAnswer, queue, SERVER);
  const r1 = applied.find((reminder) => reminder.id === 'r1')!;
  assert.equal(r1.state, 'done');
  const r2 = applied.find((reminder) => reminder.id === 'r2')!;
  assert.equal(r2.state, 'open');
  assert.deepEqual(r2.doneDates, ['2026-12-30']);
  const r3 = applied.find((reminder) => reminder.id === 'r3')!;
  assert.deepEqual(r3.snoozedTo, { date: '2026-12-30', time: '10:00' });
  // A change for another server is not applied over this server's answer.
  const otherApplied = applyQueueToReminders(serverAnswer, queue, OTHER);
  assert.equal(otherApplied.find((reminder) => reminder.id === 'r1')!.state, 'open');
});

test('queued create, update and delete are visible over the server answer', () => {
  const serverAnswer: FullReminder[] = [
    { id: 'r1', text: 'Old text', kind: 'timed', date: '2026-12-30', time: '09:00', repeat: 'none', state: 'open' },
  ];
  const queue: QueuedChange[] = [
    { clientId: 'c1', at: '2026-12-30T09:00:00.000Z', server: SERVER, action: 'update', reminderId: 'r1', body: { text: 'New text' } },
    { clientId: 'c2', at: '2026-12-30T09:01:00.000Z', server: SERVER, action: 'create', body: { text: 'Buy milk', kind: 'todo' } },
  ];
  const applied = applyQueueToReminders(serverAnswer, queue, SERVER);
  assert.equal(applied.find((reminder) => reminder.id === 'r1')!.text, 'New text');
  assert.ok(applied.some((reminder) => reminder.text === 'Buy milk' && reminder.kind === 'todo'));
  assert.equal(applyQueueToReminders(serverAnswer, queue.slice(0, 1), SERVER).length, 1);
  const deleted = applyQueueToReminders(serverAnswer, [
    { clientId: 'c3', at: '2026-12-30T09:02:00.000Z', server: SERVER, action: 'delete', reminderId: 'r1' },
  ], SERVER);
  assert.equal(deleted.length, 0);
});

test('Done on a repeating reminder keeps it open for today only and gives the phone local date (H6)', () => {
  const now = nowAt(9, 0);
  const repeating: FullReminder = {
    id: 'r2',
    text: 'Bins',
    kind: 'timed',
    date: '2026-12-30',
    time: '09:00',
    repeat: 'daily',
    state: 'open',
    doneDates: [],
  };
  const result = completeReminder(repeating, now);
  assert.equal(result.repeating, true);
  assert.equal(result.doneDate, '2026-12-30');
  assert.equal(result.next.state, 'open', 'the row stays on the list until the next reload');
  assert.deepEqual(result.next.doneDates, ['2026-12-30']);
  const oneTime: FullReminder = { ...repeating, repeat: 'none', doneDates: undefined };
  const done = completeReminder(oneTime, now);
  assert.equal(done.repeating, false);
  assert.equal(done.doneDate, null);
  assert.equal(done.next.state, 'done');
  const todo: FullReminder = { id: 't1', text: 'Send form', kind: 'todo', due: '2026-12-30', state: 'open' };
  const doneTodo = completeReminder(todo, now);
  assert.equal(doneTodo.repeating, false);
  assert.equal(doneTodo.next.state, 'done');
});
