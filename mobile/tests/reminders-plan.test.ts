import test from 'node:test';
import assert from 'node:assert/strict';

import {
  planAllRings,
  planReminderRings,
  planTodoDailyLine,
  nextRingByIdentifier,
  shouldAskKeep,
  describeReminder,
  todoDailyText,
  groupTodos,
  joinReminderLists,
  buildTodoSections,
  localDateKey,
  type FullReminder,
} from '../src/lib/reminders-plan.ts';

function at(year: number, month: number, day: number, hour: number, minute: number): Date {
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

const NOW = at(2026, 12, 30, 10, 0);

test('a one-time reminder rings once at its chosen time', () => {
  const reminder: FullReminder = {
    id: 'r1',
    text: 'Call Sara',
    kind: 'timed',
    date: '2026-12-30',
    time: '17:00',
    repeat: 'none',
    state: 'open',
  };
  const rings = planReminderRings(reminder, NOW);
  assert.equal(rings.length, 1);
  assert.equal(rings[0]!.kind, 'reminder');
  assert.equal(rings[0]!.at.getTime(), at(2026, 12, 30, 17, 0).getTime());
  assert.equal(rings[0]!.identifier, 'rem:r1:20261230T1700');
  assert.equal(rings[0]!.body, 'Call Sara');
});

test('a repeating reminder rings on its days and skips doneDates', () => {
  const daily: FullReminder = {
    id: 'd1',
    text: 'Take the bins out',
    date: '2026-12-30',
    time: '09:00',
    repeat: 'daily',
    doneDates: ['2026-12-31'],
  };
  const rings = planReminderRings(daily, at(2026, 12, 30, 8, 0), { horizonDays: 2 });
  assert.deepEqual(
    rings.map((ring) => localDateKey(ring.at)),
    ['2026-12-30', '2027-01-01'],
  );
  const weekly: FullReminder = {
    id: 'w1',
    text: 'Bins',
    date: '2026-12-30',
    time: '09:00',
    repeat: 'weekly',
    days: [5],
  };
  const weeklyRings = planReminderRings(weekly, NOW, { horizonDays: 10 });
  assert.ok(weeklyRings.length >= 1);
  assert.equal(weeklyRings[0]!.at.getDay(), 5);
});

test('keep reminding rings again after againEvery until againUntil, unique identifier per ring, at most 12 a day', () => {
  const reminder: FullReminder = {
    id: 'k1',
    text: 'Pay the bill',
    date: '2026-12-30',
    time: '09:00',
    repeat: 'none',
    againEvery: 30,
    againUntil: '21:00',
    state: 'open',
    createdAt: '2026-12-30T08:00:00.000Z',
  };
  const rings = planReminderRings(reminder, at(2026, 12, 30, 8, 59), { horizonDays: 1 });
  const todayRings = rings.filter((ring) => localDateKey(ring.at) === '2026-12-30');
  assert.equal(todayRings.length, 12, 'one ring a day is capped at 12');
  assert.equal(new Set(rings.map((ring) => ring.identifier)).size, rings.length, 'every ring has its own identifier');
  assert.equal(new Set(rings.map((ring) => ring.key)).size, rings.length, 'every ring has its own key');
  assert.equal(todayRings[0]!.kind, 'reminder');
  assert.equal(todayRings[1]!.kind, 'again');
  assert.equal(todayRings[todayRings.length - 1]!.at.getHours(), 14);
  assert.equal(todayRings[todayRings.length - 1]!.at.getMinutes(), 30);
  // Next day from the first time again.
  const nextDay = rings.filter((ring) => localDateKey(ring.at) === '2026-12-31');
  assert.equal(nextDay.length, 12);
  assert.equal(nextDay[0]!.at.getHours(), 9);
  assert.equal(nextDay[0]!.at.getMinutes(), 0);
  const terse: FullReminder = { ...reminder, againEvery: 60 };
  const terseRings = planReminderRings(terse, at(2026, 12, 30, 8, 59), { horizonDays: 1 });
  assert.equal(terseRings.length, 24);
  const tomorrow = terseRings.find((ring) => localDateKey(ring.at) === '2026-12-31');
  assert.equal(tomorrow!.at.getHours(), 9);
  assert.equal(tomorrow!.at.getMinutes(), 0);
});

test('no ring between 22:00 and 08:00 except at the time the owner chose', () => {
  const late: FullReminder = {
    id: 'q1',
    text: 'Late one',
    date: '2026-12-30',
    time: '23:00',
    repeat: 'daily',
  };
  const rings = planReminderRings(late, at(2026, 12, 30, 22, 0));
  assert.equal(rings[0]!.at.getHours(), 23, 'the chosen time still rings');
  const early: FullReminder = {
    id: 'q2',
    text: 'Early again',
    date: '2026-12-30',
    time: '06:00',
    repeat: 'none',
    againEvery: 30,
    againUntil: '23:00',
  };
  const earlyRings = planReminderRings(early, at(2026, 12, 30, 5, 0));
  assert.equal(earlyRings[0]!.at.getHours(), 6, 'the chosen time rings');
  for (const ring of earlyRings.filter((entry) => entry.kind === 'again')) {
    const minute = ring.at.getHours() * 60 + ring.at.getMinutes();
    assert.ok(minute >= 8 * 60 && minute < 22 * 60, `again ring at ${ring.at.toString()} is outside quiet hours`);
  }
});

test('after 7 days without Done it rings once a day and asks Keep reminding', () => {
  const reminder: FullReminder = {
    id: 'old1',
    text: 'Renew passport',
    date: '2026-12-20',
    time: '09:00',
    repeat: 'daily',
    againEvery: 60,
    createdAt: '2026-12-20T09:00:00.000Z',
  };
  assert.equal(shouldAskKeep(reminder, at(2026, 12, 27, 9, 0)), true);
  const rings = planReminderRings(reminder, at(2026, 12, 30, 8, 0), { horizonDays: 3 });
  assert.equal(rings.length, 4);
  for (const ring of rings) {
    assert.equal(ring.kind, 'keep_check');
    assert.equal(ring.data.askKeep, true);
    assert.equal(ring.at.getHours(), 9);
  }
});

test('summer time keeps rings at the wall clock time', () => {
  // 29 March 2026 is a summer-time change day in Europe.
  const reminder: FullReminder = {
    id: 'dst1',
    text: 'Water the plants',
    date: '2026-03-28',
    time: '09:00',
    repeat: 'daily',
  };
  const rings = planReminderRings(reminder, at(2026, 3, 27, 12, 0), { horizonDays: 3 });
  assert.equal(rings.length, 4);
  for (const ring of rings) {
    assert.equal(ring.at.getHours(), 9);
    assert.equal(ring.at.getMinutes(), 0);
  }
});

test('to-do deadline rings the day before and on the day at 09:00', () => {
  const todo: FullReminder = {
    id: 't1',
    text: 'Send the form',
    kind: 'todo',
    due: '2027-01-02',
    state: 'open',
  };
  const rings = planReminderRings(todo, NOW);
  assert.deepEqual(
    rings.map((ring) => `${ring.at.getMonth() + 1}-${ring.at.getDate()} ${ring.at.getHours()}:${String(ring.at.getMinutes()).padStart(2, '0')}`),
    ['1-1 9:00', '1-2 9:00'],
  );
  assert.equal(rings[0]!.kind, 'todo_deadline');
  const done: FullReminder = { ...todo, state: 'done', doneAt: NOW.toISOString() };
  assert.equal(planReminderRings(done, NOW).length, 0);
});

test('the daily to-do line is silent, once a day, only while something is open', () => {
  const todos: FullReminder[] = [
    { id: 'a', text: 'Renew passport', kind: 'todo', state: 'open' },
    { id: 'b', text: 'Send form', kind: 'todo', state: 'open' },
    { id: 'c', text: 'Pay bill', kind: 'todo', state: 'open' },
  ];
  const text = todoDailyText(todos);
  assert.match(text, /^3 things are open/);
  assert.ok(text.includes('Renew passport'));
  assert.ok(text.includes('Send form'));
  const rings = planTodoDailyLine(todos, '18:30', NOW, { horizonDays: 2 });
  assert.equal(rings.length, 3);
  assert.equal(rings[0]!.silent, true);
  assert.equal(rings[0]!.identifier, 'todo:daily:20261230T1830');
  assert.equal(rings[0]!.at.getHours(), 18);
  assert.equal(planTodoDailyLine(todos, null, NOW).length, 0);
  assert.equal(planTodoDailyLine([{ id: 'a', text: 'X', kind: 'todo', state: 'done' }], '18:00', NOW).length, 0);
});

test('snooze moves the next ring to the chosen time', () => {
  const reminder: FullReminder = {
    id: 's1',
    text: 'Call back',
    date: '2026-12-30',
    time: '17:00',
    repeat: 'none',
    snoozedTo: { date: '2026-12-30', time: '18:00' },
  };
  const rings = planReminderRings(reminder, NOW);
  assert.equal(rings.length, 1);
  assert.equal(rings[0]!.at.getHours(), 18);
});

test('all rings together stay under the limit, nearest first, next ring per identifier', () => {
  const reminders: FullReminder[] = [];
  for (let i = 0; i < 30; i += 1) {
    reminders.push({
      id: `m${i}`,
      text: `Keep ${i}`,
      date: '2026-12-30',
      time: '11:00',
      repeat: 'none',
      againEvery: 15,
      againUntil: '21:00',
    });
  }
  const all = planAllRings({ reminders, todos: [], dailyAt: null }, at(2026, 12, 30, 10, 0), { maxTotal: 50 });
  assert.equal(all.length, 50);
  for (let i = 1; i < all.length; i += 1) {
    assert.ok(all[i]!.at.getTime() >= all[i - 1]!.at.getTime());
  }
  const next = nextRingByIdentifier(all);
  assert.equal(next.length, 30);
  assert.ok(next.every((ring) => ring.at.getHours() === 11));
});

test('the To do row text describes repeats and keep reminding; groups put late first and keep 30 days done', () => {
  const reminder: FullReminder = {
    id: 'x',
    text: 'Bins',
    date: '2026-12-30',
    time: '09:00',
    repeat: 'daily',
    againEvery: 60,
  };
  assert.match(describeReminder(reminder), /Every day at 09:00/);
  assert.match(describeReminder(reminder), /Every hour until 21:00/);
  const groups = groupTodos(
    [
      { id: '1', text: 'Late one', kind: 'todo', due: '2026-12-28', state: 'open' },
      { id: '2', text: 'Today one', kind: 'todo', due: '2026-12-30', state: 'open' },
      { id: '3', text: 'Later one', kind: 'todo', due: '2027-01-05', state: 'open' },
      { id: '4', text: 'No date', kind: 'todo', state: 'open' },
      { id: '5', text: 'Done old', kind: 'todo', state: 'done', doneAt: '2026-11-01T10:00:00.000Z' },
      { id: '6', text: 'Done new', kind: 'todo', state: 'done', doneAt: '2026-12-29T10:00:00.000Z' },
    ],
    NOW,
  );
  assert.equal(groups.today[0]!.id, '1');
  assert.equal(groups.today[1]!.id, '2');
  assert.deepEqual(groups.later.map((todo) => todo.id), ['3']);
  assert.deepEqual(groups.noDate.map((todo) => todo.id), ['4']);
  assert.deepEqual(groups.done.map((todo) => todo.id), ['6']);
});

test('the /todos list and the full reminders list join by id, so a timed reminder is listed once', () => {
  const timed: FullReminder = {
    id: 'r1',
    text: 'Call Sara',
    kind: 'timed',
    date: '2026-12-30',
    time: '17:00',
    repeat: 'daily',
    state: 'open',
  };
  const todo: FullReminder = { id: 't1', text: 'Send form', kind: 'todo', due: '2026-12-31', state: 'open' };
  const joined = joinReminderLists([timed, todo], [timed]);
  assert.equal(joined.filter((item) => item.id === 'r1').length, 1);
  assert.equal(joined.length, 2);
  assert.equal(joined.find((item) => item.id === 'r1')!.repeat, 'daily');
});

test('the Done section stays closed at first and its rows appear only when it is open', () => {
  const todos: FullReminder[] = [
    { id: 't1', text: 'Today', kind: 'todo', due: '2026-12-30', state: 'open' },
  ];
  const reminders: FullReminder[] = [
    { id: 'd1', text: 'Old done', kind: 'todo', state: 'done', doneAt: '2026-12-29T10:00:00.000Z' },
    { id: 'd2', text: 'Very old done', kind: 'todo', state: 'done', doneAt: '2026-11-01T10:00:00.000Z' },
  ];
  const closed = buildTodoSections({ todos, reminders, now: NOW, doneOpen: false });
  assert.equal(closed.doneCount, 1);
  const closedDone = closed.sections.find((section) => section.key === 'done');
  assert.ok(closedDone, 'the Done header is shown when there are done rows');
  assert.equal(closedDone!.data.length, 0, 'done rows are hidden while closed');
  const open = buildTodoSections({ todos, reminders, now: NOW, doneOpen: true });
  const openDone = open.sections.find((section) => section.key === 'done');
  assert.deepEqual(openDone!.data.map((item) => item.id), ['d1']);
  assert.deepEqual(
    open.sections.map((section) => section.key),
    ['today', 'done'],
  );
});
