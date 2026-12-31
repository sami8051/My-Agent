import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ApiClient,
  ApiError,
  MyAppsError,
  isPausedWrongKeyAnswer,
  mapStatusError,
  type FetchLike,
} from '../src/api/client.ts';

const BASE = 'https://pc.example.com';
const PAUSED_TEXT = 'Too many wrong keys. Wait a moment and try again.';
const OTHER_429_TEXT = 'Too many open connections from this phone.';

function errorResponse(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('429 with "Too many wrong keys" is auth, like 401', () => {
  const paused = mapStatusError(429, PAUSED_TEXT);
  assert.ok(paused instanceof ApiError);
  assert.equal(paused.kind, 'auth');
  assert.equal(paused.status, 429);
  assert.match(paused.message, /Too many wrong keys/);

  const unauthorized = mapStatusError(401, 'Wrong access token.');
  assert.equal(unauthorized.kind, 'auth');
  assert.equal(unauthorized.status, 401);
});

test('any other 429 stays as it is and does not count as a refused key', () => {
  const other = mapStatusError(429, OTHER_429_TEXT);
  assert.equal(other.kind, 'http');
  assert.equal(other.status, 429);
  assert.match(other.message, /Too many open connections/);

  assert.equal(mapStatusError(429, undefined).kind, 'http');
  assert.equal(isPausedWrongKeyAnswer(429, PAUSED_TEXT), true);
  assert.equal(isPausedWrongKeyAnswer(429, OTHER_429_TEXT), false);
  assert.equal(isPausedWrongKeyAnswer(401, PAUSED_TEXT), false);
});

test('a page call that meets the paused 429 reports a refused key once', async () => {
  let refusals = 0;
  const fetchImpl: FetchLike = async () => errorResponse(429, PAUSED_TEXT);
  const client = new ApiClient(() => ({ baseUrl: BASE, token: 'old-key' }), fetchImpl, () => {
    refusals += 1;
  });

  await assert.rejects(
    () => client.getScheduleIdeas(),
    (error: unknown) =>
      error instanceof ApiError &&
      error.kind === 'auth' &&
      error.status === 429 &&
      /Too many wrong keys/.test(error.message),
  );
  assert.equal(refusals, 1);
});

test('the event stream alone reports the paused 429 as a refused key', async () => {
  let refusals = 0;
  const fetchImpl: FetchLike = async () => errorResponse(429, PAUSED_TEXT);
  const client = new ApiClient(() => ({ baseUrl: BASE, token: 'old-key' }), fetchImpl, () => {
    refusals += 1;
  });

  const controller = new AbortController();
  await assert.rejects(
    () => client.openEvents(controller.signal),
    (error: unknown) => error instanceof ApiError && error.kind === 'auth' && error.status === 429,
  );
  assert.equal(refusals, 1);
});

test('another 429 and My apps errors do not report a refused key of My Agent', async () => {
  let refusals = 0;
  let next: Response = errorResponse(429, OTHER_429_TEXT);
  const fetchImpl: FetchLike = async () => next;
  const client = new ApiClient(() => ({ baseUrl: BASE, token: 'saved-key' }), fetchImpl, () => {
    refusals += 1;
  });

  await assert.rejects(
    () => client.getScheduleIdeas(),
    (error: unknown) => error instanceof ApiError && error.kind === 'http' && error.status === 429,
  );
  assert.equal(refusals, 0);

  // My apps keeps its own rule: 401 and the paused 429 are a wrong My apps key, not a My Agent sign-out.
  for (const response of [
    errorResponse(401, 'Wrong access token.'),
    errorResponse(429, PAUSED_TEXT),
  ]) {
    next = response;
    await assert.rejects(
      () => client.getMyAppsTodos(),
      (error: unknown) => error instanceof MyAppsError && error.kind === 'wrong_key',
    );
  }
  assert.equal(refusals, 0);
});

test('when the refusal clears the session, later background calls send nothing with the old key', async () => {
  let session: { baseUrl: string; token: string } | null = { baseUrl: BASE, token: 'old-key' };
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    calls.push(url);
    return errorResponse(429, PAUSED_TEXT);
  };
  const client = new ApiClient(
    () => session,
    fetchImpl,
    () => {
      // What AppProvider does: forget the saved session at once.
      session = null;
    },
  );

  await assert.rejects(
    () => client.getState(),
    (error: unknown) => error instanceof ApiError && error.kind === 'auth' && error.status === 429,
  );
  assert.equal(calls.length, 1);

  // Every later call fails locally with auth and never reaches the PC with the old key.
  await assert.rejects(
    () => client.getState(),
    (error: unknown) => error instanceof ApiError && error.kind === 'auth',
  );
  await assert.rejects(
    () => client.getScheduleIdeas(),
    (error: unknown) => error instanceof ApiError && error.kind === 'auth',
  );
  assert.equal(calls.length, 1);
});
