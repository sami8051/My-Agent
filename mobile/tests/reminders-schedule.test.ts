import test from 'node:test';
import assert from 'node:assert/strict';

// Fixed time zone so clock-change checks are the same on every machine.
process.env.TZ = 'Europe/Berlin';
import {
  MAX_PER_REMINDER,
  MAX_REPEATING_TOTAL,
  describeReminder,
  nextTimesForAll,
  nextTimesForReminder,
  parseReminderDateTime,
  reminderIdentifier,
  type ReminderInput,
} from '../src/lib/reminders-schedule.ts';

const base: ReminderInput = {
  id: 'r1',
  appId: null,
  text: 'Buy milk',
  date: '2026-12-30',
  time: '09:00',
  repeat: 'none',
};

const now = new Date(2026, 11, 30, 8, 0, 0);

test('date and time must exist on the calendar', () => {
  assert.ok(parseReminderDateTime('2028-02-29', '09:00'));
  assert.equal(parseReminderDateTime('2026-02-29', '09:00'), null);
  assert.equal(parseReminderDateTime('2026-04-31', '09:00'), null);
  assert.equal(parseReminderDateTime('2026-12-30', '24:00'), null);
  assert.equal(parseReminderDateTime('30-12-2026', '09:00'), null);
});

test('a one-time reminder rings once, and past times are not scheduled', () => {
  const future = nextTimesForReminder(base, now);
  assert.equal(future.length, 1);
  assert.equal(future[0]?.at.getFullYear(), 2026);
  assert.equal(future[0]?.at.getMonth(), 11);
  assert.equal(future[0]?.at.getDate(), 30);
  assert.equal(future[0]?.at.getHours(), 9);
  assert.equal(future[0]?.at.getMinutes(), 0);

  const past = nextTimesForReminder({ ...base, time: '07:00' }, now);
  assert.equal(past.length, 0);
  const invalid = nextTimesForReminder({ ...base, date: '2026-02-30' }, now);
  assert.equal(invalid.length, 0);
});

test('a daily reminder gives the next 32 days, soonest first', () => {
  const times = nextTimesForReminder({ ...base, date: '2026-01-01', repeat: 'daily' }, now);
  assert.equal(times.length, MAX_PER_REMINDER);
  for (let i = 0; i < times.length; i += 1) {
    const time = times[i];
    assert.ok(time);
    assert.equal(time.at.getHours(), 9);
    assert.equal(time.at.getMinutes(), 0);
    if (i > 0) assert.ok(time.at.getTime() > (times[i - 1]?.at.getTime() ?? 0));
  }
  assert.equal(times[0]?.at.getDate(), 30);
  assert.equal(times[1]?.at.getDate(), 31);
  assert.equal(times[1]?.at.getMonth(), 11);
  assert.equal(times[2]?.at.getMonth(), 0);
  assert.equal(times[2]?.at.getDate(), 1);
});

test('a weekly reminder rings only on its days, Monday is 1', () => {
  const times = nextTimesForReminder({ ...base, date: '2026-01-01', repeat: 'weekly', days: [1, 3] }, now);
  assert.equal(times.length, MAX_PER_REMINDER);
  for (const time of times) {
    const day = time.at.getDay();
    assert.ok(day === 1 || day === 3, `unexpected day ${day}`);
  }
  // 2026-12-30 is a Wednesday, so the first ring is today at 9:00.
  assert.equal(times[0]?.at.getDate(), 30);
  assert.equal(times[1]?.at.getDay(), 1);
  assert.equal(times[1]?.at.getMonth(), 0);
  assert.equal(times[1]?.at.getDate(), 4);
  assert.equal(nextTimesForReminder({ ...base, repeat: 'weekly', days: [] }, now).length, 0);
});

test('a monthly reminder on day 31 rings on the last day of shorter months', () => {
  const nowJan = new Date(2027, 0, 1, 0, 0, 0);
  const times = nextTimesForReminder({ ...base, date: '2027-01-31', repeat: 'monthly' }, nowJan);
  assert.equal(times.length, MAX_PER_REMINDER);
  const first = times.slice(0, 4).map((time) => `${time.at.getFullYear()}-${time.at.getMonth() + 1}-${time.at.getDate()}`);
  assert.deepEqual(first, ['2027-1-31', '2027-2-28', '2027-3-31', '2027-4-30']);
});

test('a monthly reminder on leap day rings on 28 February in other years and 29 in leap years', () => {
  const start = new Date(2027, 2, 1, 0, 0, 0);
  const times = nextTimesForReminder({ ...base, date: '2028-02-29', repeat: 'monthly' }, start);
  const february = times
    .filter((time) => time.at.getMonth() === 1)
    .slice(0, 2)
    .map((time) => `${time.at.getFullYear()}-${time.at.getMonth() + 1}-${time.at.getDate()}`);
  assert.deepEqual(february, ['2028-2-29', '2029-2-28']);
  assert.equal(february.includes('2028-2-28'), false);
});

test('clock changes keep the local clock time at the right instant', () => {
  // Europe/Berlin springs forward on 29 March 2026 (02:00 -> 03:00)
  // and falls back on 25 October 2026 (03:00 -> 02:00).
  const pastFirst = { ...base, date: '2026-01-01' };
  const springStart = new Date(2026, 2, 27, 0, 0, 0);
  const times = nextTimesForReminder({ ...pastFirst, repeat: 'daily' }, springStart);
  assert.equal(times.length, MAX_PER_REMINDER);
  for (const time of times) {
    assert.equal(time.at.getHours(), 9);
    assert.equal(time.at.getMinutes(), 0);
  }
  assert.deepEqual(
    times.slice(0, 4).map((time) => [time.at.getDate(), time.at.getHours(), time.at.getMinutes()]),
    [[27, 9, 0], [28, 9, 0], [29, 9, 0], [30, 9, 0]],
  );
  // 09:00 on 29 March (CEST) is 23 hours after 09:00 on 28 March (CET), and the instant has the right offset.
  const mar28 = times[1]?.at;
  const mar29 = times[2]?.at;
  assert.ok(mar28 && mar29);
  assert.equal((mar29.getTime() - mar28.getTime()) / 3_600_000, 23);
  assert.equal(mar28.getTimezoneOffset(), -60);
  assert.equal(mar29.getTimezoneOffset(), -120);

  const autumnStart = new Date(2026, 9, 23, 0, 0, 0);
  const autumn = nextTimesForReminder({ ...pastFirst, repeat: 'daily' }, autumnStart);
  assert.deepEqual(
    autumn.slice(0, 3).map((time) => [time.at.getDate(), time.at.getHours(), time.at.getMinutes()]),
    [[23, 9, 0], [24, 9, 0], [25, 9, 0]],
  );
  const oct24 = autumn[1]?.at;
  const oct25 = autumn[2]?.at;
  assert.ok(oct24 && oct25);
  // 09:00 on 25 October (CET) is 25 hours after 09:00 on 24 October (CEST).
  assert.equal((oct25.getTime() - oct24.getTime()) / 3_600_000, 25);
  assert.equal(oct24.getTimezoneOffset(), -120);
  assert.equal(oct25.getTimezoneOffset(), -60);

  // 02:30 does not exist on 29 March; the phone rings at 03:30 CEST that day and 02:30 on other days.
  const springEve = new Date(2026, 2, 28, 0, 0, 0);
  const odd = nextTimesForReminder({ ...pastFirst, time: '02:30', repeat: 'daily' }, springEve);
  const dstEntry = odd.find((time) => time.at.getDate() === 29);
  assert.ok(dstEntry);
  assert.equal(dstEntry.at.getHours(), 3);
  assert.equal(dstEntry.at.getMinutes(), 30);
  const nextDay = odd.find((time) => time.at.getDate() === 30);
  assert.ok(nextDay);
  assert.equal(nextDay.at.getHours(), 2);
  assert.equal(nextDay.at.getMinutes(), 30);
});

test('a repeating reminder never rings before its first date', () => {
  const today = new Date(2026, 11, 30, 8, 0, 0);
  const daily = nextTimesForReminder({ ...base, date: '2027-01-10', time: '09:00', repeat: 'daily' }, today);
  assert.equal(daily.length, MAX_PER_REMINDER);
  assert.deepEqual([daily[0]?.at.getFullYear(), daily[0]?.at.getMonth(), daily[0]?.at.getDate()], [2027, 0, 10]);
  const firstDaily = new Date(2027, 0, 10, 9, 0, 0).getTime();
  assert.ok(daily.every((time) => time.at.getTime() >= firstDaily));

  // 10 January 2027 is a Sunday (ISO day 7).
  const weekly = nextTimesForReminder(
    { ...base, date: '2027-01-10', time: '09:00', repeat: 'weekly', days: [1, 3, 7] },
    today,
  );
  assert.equal(weekly.length, MAX_PER_REMINDER);
  assert.deepEqual([weekly[0]?.at.getFullYear(), weekly[0]?.at.getMonth(), weekly[0]?.at.getDate()], [2027, 0, 10]);
  const firstWeekly = new Date(2027, 0, 10, 9, 0, 0).getTime();
  assert.ok(weekly.every((time) => time.at.getTime() >= firstWeekly));

  // The weekday of the first date is not in the list: the first ring is the next matching day after it.
  const later = nextTimesForReminder(
    { ...base, date: '2027-02-02', time: '09:00', repeat: 'weekly', days: [1] },
    today,
  );
  // 2 February 2027 is a Tuesday, so the first Monday is 8 February.
  assert.deepEqual([later[0]?.at.getMonth(), later[0]?.at.getDate()], [1, 8]);

  const monthly = nextTimesForReminder({ ...base, date: '2027-03-31', time: '09:00', repeat: 'monthly' }, today);
  assert.equal(monthly.length, MAX_PER_REMINDER);
  assert.deepEqual(
    monthly.slice(0, 3).map((time) => `${time.at.getFullYear()}-${time.at.getMonth() + 1}-${time.at.getDate()}`),
    ['2027-3-31', '2027-4-30', '2027-5-31'],
  );
  const firstMonthly = new Date(2027, 2, 31, 9, 0, 0).getTime();
  assert.ok(monthly.every((time) => time.at.getTime() >= firstMonthly));
});

test('many repeating reminders do not starve another reminder under the 200 cap', () => {
  const reminders: ReminderInput[] = [];
  for (let i = 0; i < 99; i += 1) {
    reminders.push({ ...base, id: `daily-${i}`, text: `Daily ${i}`, date: '2026-01-01', time: '01:00', repeat: 'daily' });
  }
  reminders.push({ ...base, id: 'weekly-1', text: 'Weekly', date: '2026-01-04', time: '09:00', repeat: 'weekly', days: [7] });
  const times = nextTimesForAll(reminders, new Date(2026, 11, 30, 8, 0, 0));
  const repeating = times.filter((time) => time.repeat !== 'none');
  assert.equal(repeating.length, MAX_REPEATING_TOTAL);
  const weekly = times.filter((time) => time.reminderId === 'weekly-1');
  assert.ok(weekly.length >= 1, 'the weekly reminder has its next time');
  assert.equal(weekly[0]?.at.getDay(), 0);
  for (const reminder of reminders) {
    assert.ok(times.some((time) => time.reminderId === reminder.id), reminder.id);
  }
});

test('identifiers hold the reminder id and time, so a second sync changes nothing', () => {
  const first = nextTimesForReminder({ ...base, repeat: 'weekly', days: [1, 3] }, now);
  const second = nextTimesForReminder({ ...base, repeat: 'weekly', days: [1, 3] }, now);
  assert.deepEqual(
    first.map((time) => time.identifier),
    second.map((time) => time.identifier),
  );
  for (const time of first) {
    assert.equal(time.identifier.startsWith(`rem:r1:`), true);
    assert.equal(time.identifier, reminderIdentifier('r1', time.at));
  }
  assert.ok(first[0]?.identifier.includes('2026'));
  assert.ok(first[first.length - 1]?.identifier.includes('2027'));
  const unique = new Set(first.map((time) => time.identifier));
  assert.equal(unique.size, first.length);
});

test('repeating reminders have at most 200 times in all; one-time reminders are included', () => {
  const reminders: ReminderInput[] = [];
  for (let i = 0; i < 10; i += 1) {
    reminders.push({ ...base, id: `daily-${i}`, repeat: 'daily' });
  }
  reminders.push({ ...base, id: 'once-1', date: '2026-12-30', time: '10:00', repeat: 'none' });
  reminders.push({ ...base, id: 'once-2', date: '2026-12-31', time: '10:00', repeat: 'none' });
  const times = nextTimesForAll(reminders, now);
  const repeating = times.filter((time) => time.repeat !== 'none');
  const once = times.filter((time) => time.repeat === 'none');
  assert.equal(repeating.length, MAX_REPEATING_TOTAL);
  assert.equal(once.length, 2);
  for (let i = 1; i < times.length; i += 1) {
    assert.ok((times[i]?.at.getTime() ?? 0) >= (times[i - 1]?.at.getTime() ?? 0));
  }
});

test('describeReminder gives short text for the list', () => {
  assert.equal(describeReminder(base), '30 Dec 2026 at 09:00');
  assert.equal(describeReminder({ ...base, repeat: 'daily' }), 'Every day at 09:00');
  assert.equal(describeReminder({ ...base, repeat: 'weekly', days: [3, 1, 3] }), 'Mon, Wed at 09:00');
  assert.equal(describeReminder({ ...base, repeat: 'monthly', date: '2026-12-31' }), 'Day 31 of each month at 09:00');
});
