import test from 'node:test';
import assert from 'node:assert/strict';
import {
  diffScheduled,
  messageIdentifiers,
  reminderIdentifiers,
  syncStillCurrent,
} from '../src/lib/notifications-diff.ts';

test('nothing changes when the wanted list equals the scheduled list', () => {
  const ids = ['rem:a:20261230T0900', 'rem:b:20261231T1000'];
  assert.deepEqual(diffScheduled(ids, [...ids], 'rem:'), { cancel: [], add: [] });
});

test('removed reminders are cancelled and new ones are added', () => {
  const wanted = ['rem:a:20261230T0900', 'rem:c:20270101T0800'];
  const scheduled = ['rem:a:20261230T0900', 'rem:b:20261231T1000'];
  assert.deepEqual(diffScheduled(wanted, scheduled, 'rem:'), {
    cancel: ['rem:b:20261231T1000'],
    add: ['rem:c:20270101T0800'],
  });
});

test('message notifications are not touched by a reminder sync', () => {
  const wanted = ['rem:a:20261230T0900'];
  const scheduled = ['msg:main:1', 'msg:bot:2', 'rem:old:20261229T0900'];
  const diff = diffScheduled(wanted, scheduled, 'rem:');
  assert.deepEqual(diff.cancel, ['rem:old:20261229T0900']);
  assert.deepEqual(diff.add, ['rem:a:20261230T0900']);
  assert.deepEqual(messageIdentifiers(scheduled), ['msg:main:1', 'msg:bot:2']);
  assert.deepEqual(reminderIdentifiers(scheduled), ['rem:old:20261229T0900']);
});

test('duplicate identifiers are handled once', () => {
  const diff = diffScheduled(['rem:a', 'rem:a', 'rem:b'], ['rem:a', 'rem:a'], 'rem:');
  assert.deepEqual(diff, { cancel: [], add: ['rem:b'] });
});

test('a sync stops after sign-out, after a new sign-in and when its session changed', () => {
  const session = { baseUrl: 'https://pc.example.com', token: 't1' };
  const start = { generation: 4, session };
  assert.equal(syncStillCurrent(start, { generation: 4, session: { ...session } }), true);
  // Signed out: no session, generation bumped.
  assert.equal(syncStillCurrent(start, { generation: 5, session: null }), false);
  // Signed out but generation not seen yet: still false.
  assert.equal(syncStillCurrent(start, { generation: 4, session: null }), false);
  // Signed in again before the old sync resumed: new generation or new session.
  assert.equal(syncStillCurrent(start, { generation: 5, session: { ...session } }), false);
  assert.equal(syncStillCurrent(start, { generation: 4, session: { baseUrl: 'https://other.example.com', token: 't1' } }), false);
  assert.equal(syncStillCurrent(start, { generation: 4, session: { baseUrl: 'https://pc.example.com', token: 't2' } }), false);
  // A sync that never had a session does nothing either.
  assert.equal(syncStillCurrent({ generation: 1, session: null }, { generation: 1, session }), false);
});
