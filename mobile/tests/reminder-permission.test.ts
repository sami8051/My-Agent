import test from 'node:test';
import assert from 'node:assert/strict';
import {
  askedAfterPermissionQuestion,
  blockedPermissionNotice,
  decideReminderPermission,
} from '../src/lib/reminder-permission.ts';
import {
  chooseReminderDiff,
  shouldRescheduleAllReminders,
} from '../src/lib/notifications-diff.ts';

const base = {
  hasUpcomingReminder: true,
  inFront: true,
  fromBackground: false,
  granted: false,
  canAskAgain: true,
  asked: false,
};

test('asks when not granted, canAskAgain is true and the app has not asked yet', () => {
  assert.equal(decideReminderPermission(base), 'ask');
});

test('Android denied with canAskAgain true before the first question is still asked', () => {
  // Android reports denied + canAskAgain before the first question.
  assert.equal(decideReminderPermission({ ...base, granted: false, canAskAgain: true, asked: false }), 'ask');
});

test('never asks twice, never when the phone says it cannot ask again', () => {
  assert.equal(decideReminderPermission({ ...base, asked: true }), 'none');
  assert.equal(decideReminderPermission({ ...base, canAskAgain: false }), 'none');
});

test('already granted marks asked, and does nothing when already asked', () => {
  assert.equal(decideReminderPermission({ ...base, granted: true, asked: false }), 'mark_asked');
  assert.equal(decideReminderPermission({ ...base, granted: true, asked: true }), 'none');
});

test('never asks from the background task, when the app is not in front, or with no upcoming reminder', () => {
  assert.equal(decideReminderPermission({ ...base, fromBackground: true }), 'none');
  assert.equal(decideReminderPermission({ ...base, inFront: false }), 'none');
  assert.equal(decideReminderPermission({ ...base, hasUpcomingReminder: false }), 'none');
});

test('asked is remembered only after the question was shown, wherever it was asked', () => {
  assert.equal(askedAfterPermissionQuestion(true, false), true);
  assert.equal(askedAfterPermissionQuestion(false, false), false);
  assert.equal(askedAfterPermissionQuestion(false, true), true);
  // After a denial from Settings the sync does not ask again.
  const asked = askedAfterPermissionQuestion(true, false);
  assert.equal(decideReminderPermission({ ...base, asked, canAskAgain: true }), 'none');
});

test('blocked permission gives one line only when it cannot ask again', () => {
  assert.equal(blockedPermissionNotice({ granted: true, canAskAgain: true }), null);
  assert.equal(blockedPermissionNotice({ granted: false, canAskAgain: true }), null);
  const line = blockedPermissionNotice({ granted: false, canAskAgain: false });
  assert.equal(typeof line, 'string');
  assert.equal(line.includes('\n'), false);
  assert.ok((line ?? '').length > 0);
});

test('the first foreground sync schedules every wanted reminder again, also the scheduled ones', () => {
  const wanted = ['rem:a:20261230T0900', 'rem:b:20261231T1000'];
  const scheduled = ['rem:a:20261230T0900', 'rem:old:20261229T0900', 'msg:main:1'];
  assert.deepEqual(chooseReminderDiff(wanted, scheduled, true), {
    cancel: ['rem:old:20261229T0900'],
    add: wanted,
  });
  // Later syncs keep using the difference.
  assert.deepEqual(chooseReminderDiff(wanted, scheduled, false), {
    cancel: ['rem:old:20261229T0900'],
    add: ['rem:b:20261231T1000'],
  });
});

test('only the first sync in a process with the app in front reschedules all', () => {
  assert.equal(
    shouldRescheduleAllReminders({ firstForegroundSyncDone: false, inFront: true, fromBackground: false }),
    true,
  );
  assert.equal(
    shouldRescheduleAllReminders({ firstForegroundSyncDone: true, inFront: true, fromBackground: false }),
    false,
  );
  assert.equal(
    shouldRescheduleAllReminders({ firstForegroundSyncDone: false, inFront: false, fromBackground: true }),
    false,
  );
  assert.equal(
    shouldRescheduleAllReminders({ firstForegroundSyncDone: false, inFront: true, fromBackground: true }),
    false,
  );
});
