import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initialStreamState,
  persistedStreams,
  streamReducer,
  streamsForChat,
  type StreamState,
} from '../src/lib/streams.ts';

function start(threadId = 't1'): StreamState {
  return streamReducer(initialStreamState, { type: 'thread', threadId });
}

test('delta appends text fragments in order', () => {
  let state = start();
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turn1', text: 'Hel' });
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turn1', text: 'lo' });
  assert.equal(state.active['turn:turn1']?.text, 'Hello');
  assert.equal(state.active['turn:turn1']?.turnId, 'turn1');
});

test('streamId is used as the key when given', () => {
  let state = start();
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turn1', streamId: 's-1', text: 'A' });
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turn1', streamId: 's-1', text: 'B' });
  assert.equal(state.active['s-1']?.text, 'AB');
  assert.equal(state.active['turn:turn1'], undefined);
});

test('done closes the stream and later text is ignored', () => {
  let state = start();
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turn1', text: 'Hi' });
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turn1', done: true });
  assert.deepEqual(state.active, {});
  assert.ok(state.completed.includes('turn:turn1'));
  const after = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turn1', text: 'Late' });
  assert.equal(after, state);
});

test('botId is kept from the first delta and carried when omitted', () => {
  let state = start();
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turn1', botId: 'b1', text: 'x' });
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turn1', text: 'y' });
  assert.equal(state.active['turn:turn1']?.botId, 'b1');
  assert.deepEqual(streamsForChat(state.active, 'b1'), { 'turn:turn1': 'xy' });
  assert.deepEqual(streamsForChat(state.active, null), {});
});

test('a delta for another thread is ignored once a thread is known', () => {
  const state = start('t1');
  const next = streamReducer(state, { type: 'delta', threadId: 't2', turnId: 'turn2', text: 'x' });
  assert.equal(next, state);
});

test('deltas action applies a batch in order', () => {
  let state = start('t1');
  state = streamReducer(state, {
    type: 'deltas',
    items: [
      { threadId: 't1', turnId: 'turn1', text: 'one ' },
      { threadId: 't1', turnId: 'turn1', text: 'two' },
    ],
  });
  assert.equal(state.active['turn:turn1']?.text, 'one two');
});

test('the same streamId from another turn does not overwrite the open stream', () => {
  let state = start('t1');
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turn1', streamId: 's1', text: 'first' });
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turn2', streamId: 's1', text: 'second' });
  assert.equal(state.active['s1']?.text, 'first');
  assert.equal(state.active['s1']?.turnId, 'turn1');
});

test('persisted closes saved streams, failed turns and removed bots', () => {
  let state = start('t1');
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turnA', streamId: 'saved', text: 'a' });
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turnB', text: 'b' });
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turnC', botId: 'bot9', text: 'c' });
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turnD', text: 'd' });
  const action = persistedStreams({
    threadId: 't1',
    messages: [{ streamId: 'saved' }],
    turns: [
      { id: 'turnB', status: 'failed' },
      { id: 'turnD', status: 'succeeded' },
    ],
    bots: [],
  });
  assert.equal(action.type, 'persisted');
  const next = streamReducer(state, action);
  // turnD is not saved yet, so its stream stays open until the message arrives.
  assert.deepEqual(Object.keys(next.active), ['turn:turnD']);
  // When the chat is cleared, the finished turn's stream closes too.
  const cleared = streamReducer(
    streamReducer(next, { type: 'persisted', threadId: 't1', streamIds: [], clearedAt: '2026-01-01T00:00:00.000Z' }),
    { type: 'persisted', threadId: 't1', streamIds: [], clearedAt: '2026-01-02T00:00:00.000Z', finishedTurnIds: ['turnD'] },
  );
  assert.deepEqual(cleared.active, {});
});

test('persisted keeps a stream for a turn that is still running', () => {
  let state = start('t1');
  state = streamReducer(state, { type: 'delta', threadId: 't1', turnId: 'turnLive', text: 'still here' });
  const next = streamReducer(
    state,
    persistedStreams({
      threadId: 't1',
      messages: [],
      turns: [{ id: 'turnLive', status: 'running' }],
      bots: [],
    }),
  );
  assert.equal(next.active['turn:turnLive']?.text, 'still here');
});

test('initialStreamState adopts the thread of the first delta', () => {
  const next = streamReducer(initialStreamState, { type: 'delta', threadId: 't9', turnId: 'x', text: 'yo' });
  assert.equal(next.threadId, 't9');
  assert.equal(next.active['turn:x']?.text, 'yo');
});
