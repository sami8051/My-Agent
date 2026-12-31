import test from 'node:test';
import assert from 'node:assert/strict';
import { createAlerter, type AlertRequest } from '../src/lib/alert-queue.ts';

function setup(initialActive: boolean) {
  let active = initialActive;
  let listeners: Array<(active: boolean) => void> = [];
  const shown: AlertRequest[] = [];
  const calls = { subscribe: 0, unsubscribe: 0 };

  const alert = createAlerter({
    isActive: () => active,
    subscribe: (listener) => {
      calls.subscribe += 1;
      listeners.push(listener);
      return () => {
        calls.unsubscribe += 1;
        listeners = listeners.filter((item) => item !== listener);
      };
    },
    show: (request) => {
      shown.push(request);
    },
  });

  return {
    alert,
    shown,
    calls,
    listenerCount: () => listeners.length,
    setActive: (next: boolean) => {
      active = next;
      for (const listener of [...listeners]) listener(next);
    },
  };
}

test('an alert shows at once when the app is active', () => {
  const env = setup(true);
  env.alert('Title', 'Body');
  assert.equal(env.shown.length, 1);
  assert.equal(env.shown[0]?.title, 'Title');
  assert.equal(env.shown[0]?.message, 'Body');
  assert.equal(env.calls.subscribe, 0);
});

test('an alert waits when the app is not active and shows exactly once when it becomes active', () => {
  const env = setup(false);
  env.alert('Waiting', 'Body');
  assert.equal(env.shown.length, 0);
  assert.equal(env.calls.subscribe, 1);

  env.setActive(false);
  assert.equal(env.shown.length, 0);

  env.setActive(true);
  assert.equal(env.shown.length, 1);
  assert.equal(env.shown[0]?.title, 'Waiting');

  env.setActive(false);
  env.setActive(true);
  assert.equal(env.shown.length, 1);
});

test('the active listener is removed after the alert shows', () => {
  const env = setup(false);
  env.alert('One');
  assert.equal(env.listenerCount(), 1);
  assert.equal(env.calls.unsubscribe, 0);

  env.setActive(true);
  assert.equal(env.calls.unsubscribe, 1);
  assert.equal(env.listenerCount(), 0);
});

test('two waiting alerts both appear, in order, one after the other closes', () => {
  const env = setup(false);
  env.alert('First');
  env.alert('Second');
  assert.equal(env.shown.length, 0);
  assert.equal(env.calls.subscribe, 1);

  env.setActive(true);
  assert.equal(env.shown.length, 1);
  assert.equal(env.shown[0]?.title, 'First');

  env.shown[0]?.buttons?.[0]?.onPress?.();
  assert.equal(env.shown.length, 2);
  assert.equal(env.shown[1]?.title, 'Second');

  env.shown[1]?.options?.onDismiss?.();
  assert.equal(env.shown.length, 2);
});

test('button handlers still run once and a dismiss also moves the queue on', () => {
  const env = setup(true);
  let presses = 0;
  let dismisses = 0;
  env.alert('Confirm', 'Body', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Connect',
      onPress: () => {
        presses += 1;
      },
    },
  ], { onDismiss: () => { dismisses += 1; } });
  env.alert('Next');

  assert.equal(env.shown.length, 1);
  assert.deepEqual(env.shown[0]?.buttons?.map((button) => button.text), ['Cancel', 'Connect']);

  env.shown[0]?.buttons?.[1]?.onPress?.();
  assert.equal(presses, 1);
  assert.equal(dismisses, 0);
  assert.equal(env.shown.length, 2);
  assert.equal(env.shown[1]?.title, 'Next');

  env.shown[0]?.options?.onDismiss?.();
  assert.equal(dismisses, 1);
  assert.equal(env.shown.length, 2);
});

test('a waiting alert appears after the active one is closed', () => {
  const env = setup(true);
  env.alert('First', 'Body', [{ text: 'OK' }]);
  env.alert('Second', 'Body');
  assert.equal(env.shown.length, 1);

  env.setActive(false);
  env.shown[0]?.buttons?.[0]?.onPress?.();
  assert.equal(env.shown.length, 1);

  env.setActive(true);
  assert.equal(env.shown.length, 2);
  assert.equal(env.shown[1]?.title, 'Second');
});
