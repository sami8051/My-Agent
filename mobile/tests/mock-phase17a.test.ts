import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';

import { ApiClient, ApiError } from '../src/api/client.ts';
import type { AppState, Message } from '../src/api/types.ts';

const port = 34000 + Math.floor(Math.random() * 1000);
const token = 'mock-token-4311';
const baseUrl = `http://127.0.0.1:${port}`;
let server: ChildProcess | null = null;

async function waitForPort(p: number): Promise<void> {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${p}/my-apps/health`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.ok) return;
    } catch {
      // Not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The mock server did not start.');
}

function makeClient(): ApiClient {
  return new ApiClient(
    () => ({ baseUrl, token }),
    (url, init) => fetch(url, init),
  );
}

async function waitForState(
  client: ApiClient,
  pick: (state: AppState) => boolean,
  timeoutMs = 6000,
): Promise<AppState> {
  const deadline = Date.now() + timeoutMs;
  let last: AppState | null = null;
  while (Date.now() < deadline) {
    last = await client.getState();
    if (pick(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('The mock state did not reach the expected shape.');
}

function newClientId(): string {
  return crypto.randomUUID();
}

before(async () => {
  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000', MOCK_RESET: '1' },
    stdio: 'ignore',
  });
  await waitForPort(port);
});

after(() => {
  server?.kill();
});

test('search finds messages in the main chat and a chat, with snippets, and around returns the message', async () => {
  const client = makeClient();
  const state = await client.getState();
  const bot = await client.createBot('Search chat 17a');
  const word = 'zebrafish17a';
  await client.postMessage({
    text: `Plan a ${word} trip`,
    clientMessageId: newClientId(),
    threadId: state.threadId,
  });
  const botPage = await client.getBotMessages(bot.id);
  const greeting = botPage.messages[0];
  assert.ok(greeting, 'a new chat has a greeting');

  // Search in the main chat.
  const mainHits = await client.searchMessages(word);
  assert.equal(Array.isArray(mainHits), true);
  const hit = mainHits.find((message) => message.text.includes(word));
  assert.ok(hit, 'the main chat message is found');
  assert.ok(typeof (hit as Message & { snippet?: string }).snippet === 'string');

  // Search in one chat.
  const greetingWord = greeting.text.split(/\s+/)[0].replace(/[^\p{L}\p{N}]/gu, '');
  if (greetingWord.length >= 3) {
    const botHits = await client.searchMessages(greetingWord, bot.id);
    assert.ok(botHits.some((message) => message.id === greeting.id), 'the chat greeting is found in that chat');
  }

  // Around the hit returns the hit itself.
  const around = await client.getMessagesAround(hit.id);
  assert.ok(Array.isArray(around));
  assert.ok(around.some((message) => message.id === hit.id));

  await assert.rejects(
    () => client.getMessagesAround(crypto.randomUUID()),
    (error: unknown) => error instanceof ApiError && error.status === 404,
  );
  await assert.rejects(
    () => client.searchMessages('   '),
    (error: unknown) => error instanceof ApiError && error.status === 400,
  );
});

test('question card: interaction select, dismiss and message dismiss use the engine shapes', async () => {
  const client = makeClient();
  const state = await client.getState();
  await client.postMessage({ text: 'question multiple', clientMessageId: newClientId(), threadId: state.threadId });
  const withQuestion = await waitForState(client, (s) =>
    s.messages.some((m) => m.answerChoices && m.interaction && m.answerChoicesPending),
  );
  const question = withQuestion.messages.find((m) => m.answerChoices && m.interaction && m.answerChoicesPending)!;
  const interactionId = question.interaction!.id;
  const optionIds = question.answerChoices!.options.map((option) => option.id).slice(0, 2);

  const selected = await client.selectInteraction(interactionId, optionIds);
  assert.equal(selected.interactionId, interactionId);
  assert.equal(selected.status, 'selected');
  assert.deepEqual(selected.selectedOptionIds, optionIds);
  assert.equal(selected.alreadySelected, false);

  // Selecting again is not an error and does not send twice.
  const again = await client.selectInteraction(interactionId, optionIds);
  assert.equal(again.alreadySelected, true);

  // A closed interaction cannot be dismissed as open (409 interaction_closed).
  await assert.rejects(
    () => client.dismissInteraction(interactionId),
    (error: unknown) => error instanceof ApiError && error.status === 409 && error.code === 'interaction_closed',
  );

  // A second question is dismissed through its interaction.
  await client.postMessage({ text: 'question', clientMessageId: newClientId(), threadId: state.threadId });
  const second = await waitForState(client, (s) =>
    s.messages.some((m) => m.answerChoices && m.interaction?.status === 'open' && m.id !== question.id),
  );
  const openQuestion = [...second.messages].reverse().find((m) => m.answerChoices && m.interaction?.status === 'open')!;
  const dismissed = await client.dismissInteraction(openQuestion.interaction!.id);
  assert.equal(dismissed.status, 'cancelled');
  assert.equal(dismissed.alreadyCancelled, false);

  // A message with only answerChoices (no interaction) is dismissed through the message.
  const third = await client.postMessage({ text: 'question plain', clientMessageId: newClientId(), threadId: state.threadId });
  assert.ok(third.turnId);
  const plain = await waitForState(client, (s) =>
    s.messages.some((m) => m.answerChoices && !m.interaction && m.answerChoicesPending),
  );
  const plainQuestion = [...plain.messages].reverse().find((m) => m.answerChoices && !m.interaction && m.answerChoicesPending)!;
  const messageDismiss = await client.dismissQuestion(plainQuestion.id);
  assert.equal(messageDismiss.status, 'cancelled');
  assert.equal(messageDismiss.messageId, plainQuestion.id);

  // A question that is gone answers 404 with the engine's code.
  await assert.rejects(
    () => client.dismissQuestion(crypto.randomUUID()),
    (error: unknown) => error instanceof ApiError && error.status === 404 && error.code === 'question_not_found',
  );
});

test('reaction and pass use the engine shapes and errors', async () => {
  const client = makeClient();
  const state = await client.getState();
  const reply = await waitForState(client, (s) => s.messages.some((m) => m.role === 'assistant'));
  const assistant = [...reply.messages].reverse().find((m) => m.role === 'assistant' && !m.presentation)!;

  const added = await client.reactToMessage(assistant.id, '👍');
  assert.deepEqual(added, { ok: true, reaction: '👍' });
  const removed = await client.reactToMessage(assistant.id, null);
  assert.deepEqual(removed, { ok: true, reaction: null });
  await assert.rejects(
    () => client.reactToMessage(assistant.id, 5 as unknown as string),
    (error: unknown) => error instanceof ApiError && error.status === 400,
  );
  await assert.rejects(
    () => client.reactToMessage(crypto.randomUUID(), '👍'),
    (error: unknown) => error instanceof ApiError && error.status === 404,
  );

  // A pass card targets another chat.
  const bot = await client.createBot('Pass target 17a');
  await client.postMessage({ text: 'pass 17a', clientMessageId: newClientId(), threadId: state.threadId });
  const withPass = await waitForState(client, (s) =>
    s.messages.some((m) => m.presentation?.type === 'pass' && s.bots.some((b) => b.id === (m.presentation as { botId?: string }).botId)),
  );
  const passCard = [...withPass.messages].reverse().find((m) => m.presentation?.type === 'pass')!;
  const passed = await client.passMessage(passCard.id);
  assert.equal(passed.botId, (passCard.presentation as { botId: string }).botId);
  assert.equal(passed.alreadySent, false);
  assert.ok(passed.submitted.turnId);
  const again = await client.passMessage(passCard.id);
  assert.equal(again.alreadySent, true);
  await assert.rejects(
    () => client.passMessage(assistant.id),
    (error: unknown) => error instanceof ApiError && error.status === 404,
  );
  assert.ok(bot.id);
});

test('start fresh: restart-context and reset use the engine shapes', async () => {
  const client = makeClient();
  const state = await client.getState();
  const latestTurn = state.turns[state.turns.length - 1];
  assert.ok(latestTurn, 'the mock has a turn');
  const restarted = await client.restartContext(state.threadId, latestTurn.id);
  assert.deepEqual(restarted, { ok: true });
  await assert.rejects(
    () => client.restartContext(state.threadId, crypto.randomUUID()),
    (error: unknown) => error instanceof ApiError && error.status === 409,
  );

  const reset = await client.resetConversation(state.threadId);
  assert.equal(reset.ok, true);
  assert.equal(typeof reset.threadId, 'string');
  assert.notEqual(reset.threadId, state.threadId);
  assert.equal(reset.previousThreadId, state.threadId);
  const nextState = await client.getState();
  assert.equal(nextState.threadId, reset.threadId);
});

test('link preview opened answers 204 and validates the body', async () => {
  const client = makeClient();
  await client.linkPreviewOpened('https://example.com/page', 'text');
  await assert.rejects(
    () => client.linkPreviewOpened('https://example.com/page', 'bogus' as never),
    (error: unknown) => error instanceof ApiError && error.status === 400,
  );
});

test('files: metadata, versions, save a new version and delete through the real ApiClient', async () => {
  const client = makeClient();
  // Upload a text file with plain fetch (the mock accepts multipart "file").
  const form = new FormData();
  form.append('file', new Blob(['one\ntwo\n'], { type: 'text/plain' }), 'notes.txt');
  const upload = await fetch(`${baseUrl}/api/uploads`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  assert.equal(upload.status, 200);
  const artifact = (await upload.json()) as { id: string; name: string; mimeType: string; url: string };

  const meta = await client.getArtifactMetadata(artifact.id);
  assert.equal(meta.id, artifact.id);
  assert.equal(meta.name, 'notes.txt');

  const firstVersion = await client.saveArtifactVersion(artifact.id, {
    name: 'notes.txt',
    type: 'text/plain',
    bytes: new TextEncoder().encode('one\ntwo\nthree\n'),
  });
  assert.equal(firstVersion.version?.version, 1);

  const secondVersion = await client.saveArtifactVersion(artifact.id, {
    name: 'my-notes.txt',
    type: 'text/plain',
    bytes: new TextEncoder().encode('one\ntwo\nthree\nfour\n'),
  });
  assert.equal(secondVersion.version?.version, 2);
  assert.equal(secondVersion.name, 'my-notes.txt');

  const { versions } = await client.getArtifactVersions(artifact.id);
  assert.equal(versions.length, 2);
  // The newest version comes first; saving from an old version answers 409.
  assert.equal(versions[0].version, 2);
  await assert.rejects(
    () => client.saveArtifactVersion(versions[1].artifact.id, {
      name: 'notes.txt',
      type: 'text/plain',
      bytes: new TextEncoder().encode('stale'),
    }),
    (error: unknown) => error instanceof ApiError && error.status === 409,
  );

  await client.deleteArtifact(artifact.id);
  await assert.rejects(
    () => client.getArtifactMetadata(artifact.id),
    (error: unknown) => error instanceof ApiError && error.status === 404,
  );
  await assert.rejects(
    () => client.deleteArtifact(artifact.id),
    (error: unknown) => error instanceof ApiError && error.status === 404,
  );
});
