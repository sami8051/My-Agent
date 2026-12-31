import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  createOrderedOutbox,
  createOutboxWriter,
  createOutgoingText,
  currentSessionStamp,
  deliverOutgoing,
  mergeSavedOutbox,
  savedOutgoing,
  savedOutgoingEntries,
  sessionIsCurrent,
  splitSavedOutbox,
  type OutgoingText,
  type PostMessage,
  type SessionStamp,
} from '../src/lib/outbox.ts';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function item(id: string, text = 'Hello'): OutgoingText {
  return { ...createOutgoingText({ text, threadId: 't1' }, { id }), chat: 'main' };
}

// ---------------------------------------------------------------------------
// 1: session stamp before every post, order chain generation
// ---------------------------------------------------------------------------

test('session stamp matches only the same counter and the same PC', () => {
  const a: SessionStamp = currentSessionStamp({ baseUrl: 'http://pc-a' }, 1)!;
  assert.deepEqual(a, { epoch: 1, serverUrl: 'http://pc-a' });
  assert.equal(sessionIsCurrent(a, { epoch: 1, serverUrl: 'http://pc-a' }), true);
  assert.equal(sessionIsCurrent(a, { epoch: 2, serverUrl: 'http://pc-a' }), false, 'a new session');
  assert.equal(sessionIsCurrent(a, { epoch: 1, serverUrl: 'http://pc-b' }), false, 'another PC');
  assert.equal(sessionIsCurrent(a, null), false, 'no session');
  assert.equal(sessionIsCurrent(null, a), false, 'no stamp');
  assert.equal(currentSessionStamp(null, 3), null);
});

test('sign-out between putting in and posting: a message waiting in the order chain never posts to the new PC', async () => {
  const outbox = createOrderedOutbox();
  let epoch = 1;
  let session: { baseUrl: string } | null = { baseUrl: 'http://pc-a' };
  const current = () => (session ? currentSessionStamp(session, epoch) : null);
  const posted: string[] = [];
  let releaseSlow!: () => void;
  const slow = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });

  // First message of PC A: its fake post is slow and already under way.
  let firstStarted!: () => void;
  const startedFirst = new Promise<void>((resolve) => {
    firstStarted = resolve;
  });
  const first = outbox.enqueue('main', async () => {
    posted.push('first');
    firstStarted();
    await slow;
  });
  await startedFirst;
  // Second message put in while PC A is connected: it waits in the chain.
  const secondStamp = current();
  const second = outbox.enqueue('main', async () => {
    await sleep(10); // waits for its picture
    if (!sessionIsCurrent(secondStamp, current())) return;
    posted.push('second');
  });

  // The owner signs out of PC A and connects to PC B while the second waits.
  epoch += 1;
  session = { baseUrl: 'http://pc-b' };
  outbox.clear();
  releaseSlow();
  await Promise.all([first, second]);
  assert.deepEqual(posted, ['first'], 'the waiting message is not posted to PC B');

  // Without clear(), the stamp check after the wait still stops the post.
  let releaseAgain!: () => void;
  const again = new Promise<void>((resolve) => {
    releaseAgain = resolve;
  });
  let waitingStarted!: () => void;
  const waitStarted = new Promise<void>((resolve) => {
    waitingStarted = resolve;
  });
  const blocked = outbox.enqueue('main', async () => {
    const stamp = current();
    waitingStarted();
    await again; // the slow post or picture wait
    if (!sessionIsCurrent(stamp, current())) return;
    posted.push('after-wait');
  });
  await waitStarted;
  epoch += 1;
  session = { baseUrl: 'http://pc-c' };
  releaseAgain();
  await blocked;
  assert.deepEqual(posted, ['first'], 'a changed session after the wait means no post');
});

test('the order chain generation: clear() skips work of an older generation, new work runs', async () => {
  const outbox = createOrderedOutbox();
  const ran: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const generationBefore = outbox.generation;
  let firstStarted!: () => void;
  const startedFirst = new Promise<void>((resolve) => {
    firstStarted = resolve;
  });
  const oldFirst = outbox.enqueue('main', async () => {
    ran.push('old-first-start');
    firstStarted();
    await gate;
    ran.push('old-first-end');
  });
  const oldSecond = outbox.enqueue('main', async () => {
    ran.push('old-second');
  });
  await startedFirst;
  outbox.clear();
  assert.equal(outbox.generation, generationBefore + 1, 'clear raises the generation');
  const fresh = outbox.enqueue('main', async () => {
    ran.push('fresh');
  });
  release();
  await Promise.all([oldFirst, oldSecond, fresh]);
  assert.deepEqual(ran, ['old-first-start', 'fresh', 'old-first-end'], 'the waiting old work never started');
  assert.equal(ran.includes('old-second'), false);
});

// ---------------------------------------------------------------------------
// 2: saved list writes at sign-out
// ---------------------------------------------------------------------------

test('sign-out during a write: the list is emptied, the running write finishes, then the delete runs last', async () => {
  const events: string[] = [];
  let epoch = 3;
  let hasSession = true;
  let stored = '';
  let releaseWrite!: () => void;
  let writeStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    writeStarted = resolve;
  });
  const writer = createOutboxWriter({
    currentEpoch: () => epoch,
    hasSession: () => hasSession,
    write: async (snapshot) => {
      events.push('write-start');
      writeStarted();
      await new Promise<void>((resolve) => {
        releaseWrite = resolve;
      });
      stored = snapshot;
      events.push('write-end');
    },
    remove: async () => {
      events.push('remove');
      stored = '';
    },
  });
  const onA = savedOutgoing(item('w-1'), 'http://pc-a');
  const running = writer.save([onA]);
  await started;
  // A second write of the same old session waits in the queue.
  const queued = writer.save([onA, savedOutgoing(item('w-2'), 'http://pc-a')]);
  // Sign-out: list emptied, counter raised, session gone.
  epoch += 1;
  hasSession = false;
  const clearing = writer.clear();
  releaseWrite();
  await Promise.all([running, queued, clearing]);
  assert.equal(stored, '', 'the delete runs after the slow write');
  assert.deepEqual(events, ['write-start', 'write-end', 'remove']);
  assert.equal(events.filter((event) => event === 'write-start').length, 1, 'the queued old write never reached the store');

  // A write queued with the new counter but no session also never stores.
  await writer.save([savedOutgoing(item('w-3'), 'http://pc-b')]);
  assert.equal(events.filter((event) => event === 'write-start').length, 1);
});

// ---------------------------------------------------------------------------
// 2: saved entries hold the server address
// ---------------------------------------------------------------------------

test('restart with entries of another address: only entries of the connected PC are sent, others are deleted', () => {
  const onA = savedOutgoing(item('a-1', 'For PC A'), 'http://pc-a');
  const onB = savedOutgoing(item('b-1', 'For PC B'), 'http://pc-b');
  assert.equal(onA.serverUrl, 'http://pc-a');
  assert.equal(onB.serverUrl, 'http://pc-b');

  // Entries keep their address through JSON.
  const roundTripped = savedOutgoingEntries(JSON.stringify([onA, onB]));
  assert.deepEqual(roundTripped.map((entry) => [entry.clientMessageId, entry.serverUrl]), [
    ['a-1', 'http://pc-a'],
    ['b-1', 'http://pc-b'],
  ]);

  const onBConnected = splitSavedOutbox(roundTripped, 'http://pc-b', 'http://pc-b');
  assert.deepEqual(onBConnected.keep.map((entry) => entry.clientMessageId), ['b-1']);
  assert.deepEqual(onBConnected.drop.map((entry) => entry.clientMessageId), ['a-1']);

  const onAConnected = splitSavedOutbox(roundTripped, 'http://pc-a', null);
  assert.deepEqual(onAConnected.keep.map((entry) => entry.clientMessageId), ['a-1']);
  assert.deepEqual(onAConnected.drop.map((entry) => entry.clientMessageId), ['b-1']);

  // Nothing connected: nothing is kept.
  const nothing = splitSavedOutbox(roundTripped, null, null);
  assert.equal(nothing.keep.length, 0);
  assert.equal(nothing.drop.length, 2);
});

test('old entries without an address are sent only on the saved session the app starts with, never after a new connection', () => {
  const legacy = JSON.stringify([
    {
      clientMessageId: 'old-1',
      kind: 'text',
      status: 'queued',
      payload: { text: 'Old message', threadId: 't1', clientMessageId: 'old-1' },
      displayText: 'Old message',
      createdAt: 10,
    },
  ]);
  const merged = mergeSavedOutbox(legacy, []);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.serverUrl, undefined, 'old entries carry no address');

  // The app started on the saved session pc-a and is still on pc-a: sent.
  const sameSession = splitSavedOutbox(merged, 'http://pc-a', 'http://pc-a');
  assert.deepEqual(sameSession.keep.map((entry) => entry.clientMessageId), ['old-1']);
  assert.equal(sameSession.drop.length, 0);

  // The app started signed out; the owner connects to pc-a later: never sent.
  const afterNewConnection = splitSavedOutbox(merged, 'http://pc-a', null);
  assert.equal(afterNewConnection.keep.length, 0);
  assert.deepEqual(afterNewConnection.drop.map((entry) => entry.clientMessageId), ['old-1']);

  // The saved session is pc-a, but the owner connected to pc-b: dropped.
  const anotherPc = splitSavedOutbox(merged, 'http://pc-b', 'http://pc-a');
  assert.equal(anotherPc.keep.length, 0);
  assert.deepEqual(anotherPc.drop.map((entry) => entry.clientMessageId), ['old-1']);

  // Address-less entries mix with addressed ones: each follows its own rule.
  const mixed = [...merged, savedOutgoing(item('a-1'), 'http://pc-a')];
  const result = splitSavedOutbox(mixed, 'http://pc-a', 'http://pc-a');
  assert.deepEqual(result.keep.map((entry) => entry.clientMessageId), ['old-1', 'a-1']);
});

// ---------------------------------------------------------------------------
// 3: normal order and retry keep working with a slow fake post
// ---------------------------------------------------------------------------

test('slow fake post: messages post one after another in typed order and a retry keeps the same clientMessageId', async () => {
  const outbox = createOrderedOutbox();
  const posted: string[] = [];
  const slowPost: PostMessage = async (payload) => {
    await sleep(payload.text === 'one' ? 20 : 5);
    posted.push(`${payload.text}:${payload.clientMessageId}`);
    return { ok: true, response: { threadId: 't1', turnId: 'turn1', messageId: `m-${payload.text}` } };
  };
  const one = item('id-one', 'one');
  const two = item('id-two', 'two');
  const running = [one, two].map((entry) =>
    outbox.enqueue('main', async () => {
      const result = await deliverOutgoing(entry, slowPost);
      assert.equal(result.status, 'accepted');
    }),
  );
  await Promise.all(running);
  assert.deepEqual(posted, ['one:id-one', 'two:id-two']);

  // A failed post and its retry send the same clientMessageId and payload.
  const calls: string[] = [];
  const failed = await deliverOutgoing(two, async (payload) => {
    calls.push(payload.clientMessageId);
    await sleep(5);
    return { ok: false, kind: 'not_reachable', message: 'Offline.' };
  });
  assert.equal(failed.status, 'failed');
  const retried = await deliverOutgoing(failed, async (payload) => {
    calls.push(payload.clientMessageId);
    return { ok: true, response: { threadId: 't1', turnId: 'turn1', messageId: 'm-two' } };
  });
  assert.equal(retried.status, 'accepted');
  assert.deepEqual(calls, ['id-two', 'id-two']);
});

// ---------------------------------------------------------------------------
// Source checks: the app uses the guards around every wait and every post
// ---------------------------------------------------------------------------

test('AppProvider checks the session stamp around waits and directly before posts, uses the abort signal and the guarded writer', () => {
  const provider = read('src/state/AppProvider.tsx');
  assert.match(provider, /createOrderedOutbox/);
  assert.match(provider, /createOutboxWriter/);
  assert.match(provider, /sessionIsCurrent\(stamp, session \? currentSessionStamp/);
  assert.match(provider, /const stamp = stampNow\(\)/);
  // Text, audio, attachments and retry deliveries carry the stamp.
  assert.match(provider, /await deliver\(item, chat, stamp\)/);
  assert.match(provider, /await deliver\(item, chat, input\.stamp\)/);
  assert.match(provider, /await deliver\(sending, owner, stamp\)/);
  assert.match(provider, /void deliver\(item, chat, stamp\)/);
  // Checks after the wait in the order chain and after the wait for pictures.
  assert.match(provider, /if \(!sessionStillCurrent\(stamp\)\) \{\s*dropDelivery/);
  assert.match(provider, /await waitForAttachedPictures\(attachments\);\s*\/\/ After the wait for the pictures: check both again before the post\.\s*if \(!sessionStillCurrent\(stamp\)\)/);
  // The direct check before every post.
  assert.match(provider, /Directly before every post \(text, audio, attachments, retry\)/);
  // Posts carry the session's abort signal.
  assert.match(provider, /const signal = ensureAbort\(\)\.signal/);
  assert.match(provider, /api\.postMessage\(payload, signal\)/);
  assert.match(provider, /api\.postAudio\(payload, audioFile, signal\)/);
  // Sign-out: empty list, wait for the write, then delete.
  assert.match(provider, /outboxRef\.current = \[\];\s*deliveryChainsRef\.current\.clear\(\);\s*\/\/ Empty the list, wait for the running write, then delete/);
  assert.match(provider, /await outboxWriter\.clear\(\)/);
  // Saved entries hold the server address; start filters by address.
  assert.match(provider, /savedOutgoing\(item, stamp\.serverUrl\)/);
  assert.match(provider, /startedServerRef\.current = remembered \? remembered\.baseUrl : null/);
  assert.match(provider, /splitSavedOutbox\(merged, connected\.baseUrl, startedServerRef\.current\)/);
  assert.doesNotMatch(provider, /retryOutgoing/);

  const client = read('src/api/client.ts');
  assert.match(client, /postMessage\(payload: SubmitMessageRequest, signal\?: AbortSignal\)/);
  assert.match(client, /postAudio\([\s\S]*?signal\?: AbortSignal,[\s\S]*?form, signal \}\);/);

  const lib = read('src/lib/outbox.ts');
  assert.match(lib, /if \(epoch !== options\.currentEpoch\(\) \|\| !options\.hasSession\(\)\) return;/);
  assert.match(lib, /gen === generation \? work\(\) : undefined/);
  assert.match(lib, /generation \+= 1/);
});
