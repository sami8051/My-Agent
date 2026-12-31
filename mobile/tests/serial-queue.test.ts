import test from 'node:test';
import assert from 'node:assert/strict';
import { createSerialQueue, createValueGuard } from '../src/lib/serial-queue.ts';

test('two overlapping read-modify-write updates both apply, in call order', async () => {
  const queue = createSerialQueue();
  let value = 0;
  const update = (add: number, delay: number) =>
    queue.run(async () => {
      const current = value;
      await new Promise((resolve) => setTimeout(resolve, delay));
      value = current + add;
    });
  // Both would read 0 without the queue; with it the second reads 1.
  await Promise.all([update(1, 20), update(2, 1)]);
  assert.equal(value, 3);
});

test('a failing task does not stop the tasks after it', async () => {
  const queue = createSerialQueue();
  const order: string[] = [];
  const failed = queue.run(async () => {
    order.push('first');
    throw new Error('boom');
  });
  const next = queue.run(async () => {
    order.push('second');
    return 'ok';
  });
  await assert.rejects(() => failed, /boom/);
  assert.equal(await next, 'ok');
  assert.deepEqual(order, ['first', 'second']);
});

test('a value guard accepts a new value once and refuses the same value until reset', () => {
  const guard = createValueGuard();
  assert.equal(guard.accept('Trip'), true);
  assert.equal(guard.accept('Trip'), false);
  assert.equal(guard.accept('Trips'), true);
  guard.reset();
  assert.equal(guard.accept('Trips'), true);
});
