import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BRIDGE_CALL_TIMEOUT_MS,
  OPEN_QUESTION_MESSAGE,
  answerBridgeCall,
  bridgeCallWaitsForOwner,
  createBridgeGate,
  parseBridgeMessage,
  parseFocusMessage,
  parsePageError,
  refusalReply,
  withTimeout,
  type BridgeCall,
  type BridgeHandlers,
} from '../src/lib/my-apps-bridge.ts';

function callText(id: number, method: string, args: unknown[]): string {
  return JSON.stringify({ __myApp: true, id, method, args });
}

function handlers(overrides: Partial<BridgeHandlers> = {}): BridgeHandlers {
  return {
    items: async () => [],
    add: async (_collection, fields) => ({ id: 'item-1', ...fields }),
    update: async (itemId, fields) => ({ id: itemId, ...fields }),
    remove: async () => null,
    info: async () => ({ name: 'List', refreshedAt: null, theme: 'light' }),
    run: async () => ({ sent: true }),
    picture: async () => ({ base64: 'AAAA', type: 'image/jpeg' }),
    addPicture: async () => null,
    open: async () => true,
    ...overrides,
  };
}

const ITEM_ID = '11111111-2222-4333-8444-555555555555';

test('valid calls for every known method pass', () => {
  const cases: Array<[string, unknown[]]> = [
    ['items', ['shopping']],
    ['add', ['shopping', { name: 'Milk', done: false }]],
    ['update', [ITEM_ID, { done: true, note: null }]],
    ['remove', [ITEM_ID]],
    ['info', []],
    ['run', ['check-now']],
    ['run', ['check-now', 'a short note']],
    ['picture', ['picture:11111111-2222-4333-8444-555555555555']],
    ['addPicture', []],
    ['open', ['https://example.com/page']],
    ['open', ['tel:+123456']],
    ['open', ['mailto:a@example.com']],
    ['open', ['geo:1,2']],
  ];
  for (const [method, args] of cases) {
    const result = parseBridgeMessage(callText(1, method, args));
    assert.equal(result.ok, true, `${method} should pass`);
  }
});

test('unknown methods, bad arguments and reserved fields are refused with the same id', () => {
  const bad = [
    callText(7, 'eval', []),
    callText(8, 'items', []),
    callText(9, 'items', ['Bad Name']),
    callText(10, 'add', ['list', { id: 'x' }]),
    callText(11, 'add', ['list', { collection: 'x' }]),
    callText(12, 'add', ['list', { createdAt: 'x' }]),
    callText(13, 'add', ['list', { updatedAt: 'x' }]),
    callText(14, 'add', ['list', { big: 'x'.repeat(17000) }]),
    callText(15, 'update', ['', {}]),
    callText(16, 'remove', []),
    callText(17, 'run', ['Bad Action']),
    callText(18, 'run', ['ok', 'x'.repeat(301)]),
    callText(19, 'open', ['javascript:alert(1)']),
    callText(20, 'open', ['http://example.com']),
    callText(21, 'picture', ['not-a-picture']),
    callText(22, 'info', ['extra']),
  ];
  for (const raw of bad) {
    const result = parseBridgeMessage(raw);
    assert.equal(result.ok, false, raw.slice(0, 40));
    assert.equal(result.drop, false);
    assert.ok(result.id !== null);
  }
});

test('item ids must be UUIDs and action ids follow the SPEC-2 pattern', () => {
  const bad = [
    ['update', ['../../other-app/items/x', { done: true }]],
    ['update', ['item-1', { done: true }]],
    ['remove', ['../../other-app/items/x']],
    ['remove', ['x']],
    ['run', ['../../other-app/items/x']],
    ['run', ['Check-Now']],
  ];
  for (const [method, args] of bad) {
    const result = parseBridgeMessage(callText(30, method as string, args as unknown[]));
    assert.equal(result.ok, false, `${method} ${String((args as unknown[])[0])}`);
    assert.equal(result.drop, false);
    assert.equal(result.id, 30);
  }
  const ok = parseBridgeMessage(callText(31, 'run', ['check-now_2']));
  assert.equal(ok.ok, true);
});

test('malformed data, another sender and oversized messages are dropped', () => {
  assert.deepEqual(parseBridgeMessage('not json'), {
    ok: false,
    id: null,
    error: 'The message is not valid JSON.',
    drop: true,
  });
  const other = parseBridgeMessage(JSON.stringify({ hello: 'world' }));
  assert.equal(other.ok, false);
  assert.equal(other.drop, true);
  assert.equal(other.id, null);
  const big = parseBridgeMessage(
    JSON.stringify({ __myApp: true, id: 1, method: 'items', args: ['a'.repeat(140000)] }),
  );
  assert.equal(big.ok, false);
  assert.equal(big.drop, true);
});

test('answers carry the same id and handler errors become readable text', async () => {
  const parsed = parseBridgeMessage(callText(42, 'add', ['list', { name: 'Milk' }]));
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  const reply = await answerBridgeCall(parsed.call, handlers());
  assert.equal(reply.id, 42);
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.result, { id: 'item-1', name: 'Milk' });

  const failed = await answerBridgeCall(parsed.call, handlers({ add: async () => Promise.reject(new Error('No connection.')) }));
  assert.equal(failed.id, 42);
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'No connection.');

  const refusal = refusalReply(3, 'Unknown method.');
  assert.equal(refusal.id, 3);
  assert.equal(refusal.ok, false);
});

test('the gate drops data for an app that is closed and allows at most 20 calls at once', () => {
  const gate = createBridgeGate();
  const call = (id: number): BridgeCall => ({ id, method: 'items', args: ['list'] });
  assert.equal(gate.begin(call(1)), false);
  gate.open('app-a');
  assert.equal(gate.appId, 'app-a');
  for (let i = 0; i < 20; i += 1) assert.equal(gate.begin(call(i)), true, `call ${i}`);
  assert.equal(gate.inFlight, 20);
  assert.equal(gate.begin(call(99)), false);
  gate.end(call(0));
  assert.equal(gate.begin(call(99)), true);
  assert.equal(gate.begin(call(99)), false, 'same id twice is refused');
  gate.close();
  assert.equal(gate.begin(call(100)), false);
  assert.equal(gate.inFlight, 0);
});

test('an old reply after a reload does not end the new page call with the same id', () => {
  const gate = createBridgeGate();
  const call: BridgeCall = { id: 1, method: 'items', args: ['list'] };
  gate.open('app-a');
  const firstGeneration = gate.generation;
  assert.equal(gate.begin(call), true);
  // Reload: open the same app again with a fresh page document (its seq starts at 1).
  gate.open('app-a');
  const secondGeneration = gate.generation;
  assert.ok(secondGeneration > firstGeneration);
  assert.equal(gate.begin(call), true);
  // The old call finishes late: end must not remove the new call's active slot.
  gate.end(call, firstGeneration);
  assert.equal(gate.inFlight, 1);
  assert.equal(gate.begin(call), false, 'the new call is still active');
  gate.end(call, secondGeneration);
  assert.equal(gate.inFlight, 0);
  gate.close();
  assert.ok(gate.generation > secondGeneration);
});

test('page errors and focus messages are read separately from calls', () => {
  assert.deepEqual(parsePageError(JSON.stringify({ __myAppError: true, message: 'Boom', line: 3 })), {
    message: 'Boom',
  });
  assert.equal(parsePageError(JSON.stringify({ __myAppFocus: true, focused: true })), null);
  assert.equal(parsePageError('nonsense'), null);
  assert.equal(parseFocusMessage(JSON.stringify({ __myAppFocus: true, focused: true })), true);
  assert.equal(parseFocusMessage(JSON.stringify({ __myAppFocus: true, focused: false })), false);
  assert.equal(parseFocusMessage(JSON.stringify({ __myApp: true, id: 1 })), null);
});

test('run, open and addPicture wait for the owner without the 20 second limit', () => {
  assert.equal(bridgeCallWaitsForOwner('run'), true);
  assert.equal(bridgeCallWaitsForOwner('open'), true);
  assert.equal(bridgeCallWaitsForOwner('addPicture'), true);
  for (const method of ['items', 'add', 'update', 'remove', 'info', 'picture'] as const) {
    assert.equal(bridgeCallWaitsForOwner(method), false, method);
  }
  assert.equal(OPEN_QUESTION_MESSAGE, 'Finish the open question first.');
});

test('a call ends within its time limit', async () => {
  assert.equal(BRIDGE_CALL_TIMEOUT_MS > 0, true);
  const slow = new Promise<string>((resolve) => setTimeout(() => resolve('late'), 100));
  await assert.rejects(() => withTimeout(slow, 5, 'The app took too long. Try again.'), /too long/);
  const fast = await withTimeout(Promise.resolve('ok'), 50, 'too long');
  assert.equal(fast, 'ok');
  await assert.rejects(() => withTimeout(Promise.reject(new Error('boom')), 50, 'too long'), /boom/);
});
