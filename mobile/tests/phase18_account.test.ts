import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

import { ApiClient, ApiError, type FetchLike } from '../src/api/client.ts';
import {
  ACCOUNT_OLDER_SERVER_MESSAGE,
  EMPTY_PROFILE_DRAFT,
  NEW_KEY_NOT_SAVED_LINE,
  NEW_KEY_SAVED_LINE,
  accountErrorMessage,
  accountUpdateBody,
  changedSession,
  isAccountOlderServer,
  keyErrorMessage,
  newAccessKey,
  normalizeProfileDraft,
  onboardingProfileBody,
  onboardingStatusLine,
  parseSession,
  profileAsksWhoFor,
  profileNameBody,
  profileSummaryLine,
  toggleChoice,
  validateOnboardingProfile,
  validateProfileName,
} from '../src/lib/account.ts';
import {
  VOICE_OLDER_SERVER_MESSAGE,
  VOICE_PREVIEW_PLAYING_MESSAGE,
  isVoiceOlderServer,
  localAudioLine,
  parseSpeechPrepare,
  parseSpeechSettings,
  previewExtension,
  selectedVoiceId,
  speechPrepareBody,
  speechSubtitle,
  speechVoicePatch,
  voiceErrorMessage,
  voiceList,
  voiceMetaLine,
  voiceOptionLabel,
  voicePreviewBody,
} from '../src/lib/voice-settings.ts';

const root = new URL('..', import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, root), 'utf8');
const FSI = '\u2068';
const PDI = '\u2069';

// ---------------------------------------------------------------------------
// 1. Pure account logic
// ---------------------------------------------------------------------------

test('parseSession reads a full session and fills safe defaults for partial answers', () => {
  const full = parseSession({
    user: { id: 'u1', name: ' Ada Lovelace ', email: 'ada@example.com', avatarUrl: null },
    settings: {
      theme: 'dark',
      onboardingCompleted: true,
      usageData: false,
      traces: true,
      teamBotsNotified: false,
      teamBotsDismissed: false,
      botsIntroSeen: false,
      toolOutputRetentionDays: 30,
    },
    capabilities: { developer: false, turnTraces: true, traces: true, updatesEmail: false },
  });
  assert.ok(full);
  assert.equal(full.name, 'Ada Lovelace');
  assert.equal(full.email, 'ada@example.com');
  assert.equal(full.onboardingCompleted, true);
  assert.equal(full.theme, 'dark');
  assert.equal(full.traces, true);
  assert.equal(full.usageData, false);
  assert.equal(full.toolOutputRetentionDays, 30);
  assert.equal(full.capabilities.traces, true);
  assert.equal(full.user?.id, 'u1');

  const partial = parseSession({ user: { id: 'u1' }, settings: { theme: 'neon', toolOutputRetentionDays: 5 } });
  assert.ok(partial);
  assert.equal(partial.name, '');
  assert.equal(partial.theme, 'system');
  assert.equal(partial.onboardingCompleted, false);
  assert.equal(partial.traces, false);
  assert.equal(partial.usageData, true);
  assert.equal(partial.toolOutputRetentionDays, 0);
  assert.equal(partial.capabilities.traces, false);

  assert.equal(parseSession(null), null);
  assert.equal(parseSession({}), null);
  assert.equal(parseSession({ user: null, settings: null }), null);
});

test('profile summary and onboarding status use plain words and isolate user names', () => {
  const session = parseSession({
    user: { id: 'u1', name: 'Sara' },
    settings: { onboardingCompleted: false },
  });
  const line = profileSummaryLine(session);
  assert.ok(line.includes(`Signed in as ${FSI}Sara`));
  assert.ok(line.includes('Setup steps are not finished yet.'));
  assert.equal(profileSummaryLine(null), 'Your profile, setup steps and access key.');
  const done = parseSession({ user: { id: 'u1', name: '' }, settings: { onboardingCompleted: true } });
  assert.ok(profileSummaryLine(done).startsWith('Signed in.'));
  assert.match(onboardingStatusLine(done), /complete/);
  assert.match(onboardingStatusLine(session), /Finish these steps/);
});

test('profile name validation trims and limits the name', () => {
  assert.deepEqual(validateProfileName('  Ada   Lovelace '), { ok: true, value: 'Ada Lovelace' });
  assert.equal(validateProfileName('   ').ok, false);
  assert.equal(validateProfileName('x'.repeat(81)).ok, false);
  assert.deepEqual(profileNameBody(' Grace '), { ok: true, body: { name: 'Grace' } });
  assert.equal(profileNameBody('').ok, false);
});

test('accountUpdateBody sends only engine accountUpdate fields with valid values', () => {
  assert.deepEqual(
    accountUpdateBody({ theme: 'light', traces: true, usageData: false, toolOutputRetentionDays: 7 }),
    { theme: 'light', traces: true, usageData: false, toolOutputRetentionDays: 7 },
  );
  assert.deepEqual(accountUpdateBody({ onboardingCompleted: true, botsIntroSeen: true }), {
    onboardingCompleted: true,
    botsIntroSeen: true,
  });
  // Invalid values and false for the literal-true flags are left out.
  assert.deepEqual(
    accountUpdateBody({
      theme: 'neon' as never,
      onboardingCompleted: false,
      toolOutputRetentionDays: 5,
      teamBotsNotified: false,
    }),
    {},
  );
  // Unknown keys never pass through.
  const withExtra = accountUpdateBody({ theme: 'dark', extra: true } as never);
  assert.deepEqual(withExtra, { theme: 'dark' });
});

test('account error text turns 404 into the update notice and keeps key errors calm', () => {
  assert.equal(isAccountOlderServer(new ApiError('http', 'Not found.', 404)), true);
  assert.equal(isAccountOlderServer(new ApiError('http', 'No.', 405)), true);
  assert.equal(isAccountOlderServer(new ApiError('http', 'Bad.', 400)), false);
  assert.equal(isAccountOlderServer(null), false);
  assert.equal(accountErrorMessage(new ApiError('http', 'Not found.', 404)), ACCOUNT_OLDER_SERVER_MESSAGE);
  assert.match(accountErrorMessage(new ApiError('http', 'Boom.', 500)), /Boom/);
  assert.match(accountErrorMessage(null, 'fallback'), /fallback/);
  assert.match(
    keyErrorMessage(new ApiError('auth', 'Wrong.', 401)),
    /not correct/,
  );
  assert.ok(keyErrorMessage(new ApiError('auth', 'Wrong.', 401)).includes(NEW_KEY_NOT_SAVED_LINE));
  assert.match(
    keyErrorMessage(new ApiError('auth', 'Too many wrong keys.', 429)),
    /Too many wrong keys/,
  );
  assert.ok(keyErrorMessage(new ApiError('auth', 'Too many wrong keys.', 429)).includes(NEW_KEY_NOT_SAVED_LINE));
});

test('new access key check trims and rejects spaces and empty input', () => {
  assert.deepEqual(newAccessKey('  abc_DEF-123  '), { ok: true, value: 'abc_DEF-123' });
  assert.equal(newAccessKey('').ok, false);
  assert.equal(newAccessKey('has space').ok, false);
  assert.equal(newAccessKey('x'.repeat(257)).ok, false);
  assert.deepEqual(changedSession('http://pc:4311', 'key'), {
    baseUrl: 'http://pc:4311',
    token: 'key',
  });
  assert.equal(NEW_KEY_SAVED_LINE, 'Your access key was changed on this phone.');
});

test('onboarding profile answers mirror the engine rules', () => {
  assert.equal(profileAsksWhoFor('work', ['owner']), true);
  assert.equal(profileAsksWhoFor('personal', ['owner']), false);
  assert.equal(profileAsksWhoFor('work', ['engineering']), false);
  assert.equal(profileAsksWhoFor(undefined, ['agency']), true);

  assert.deepEqual(toggleChoice(['a', 'b'] as const, 'a' as const, true), ['b']);
  assert.deepEqual(toggleChoice(['a'] as const, 'b' as const, true), ['a', 'b']);
  assert.deepEqual(toggleChoice(['a'] as const, 'b' as const, false), ['b']);
  assert.deepEqual(toggleChoice(['a'] as const, 'a' as const, false), []);

  const draft = normalizeProfileDraft({
    ...EMPTY_PROFILE_DRAFT,
    scope: 'work',
    roles: ['student', 'engineering'],
    whoFor: 'clients',
    companySize: 'solo',
    jobs: ['email'],
  });
  assert.deepEqual(draft.roles, ['engineering']);
  assert.equal(draft.whoFor, undefined, 'whoFor is dropped when no business role is chosen');
  assert.equal(draft.companySize, 'solo');

  const personal = normalizeProfileDraft({
    ...EMPTY_PROFILE_DRAFT,
    scope: 'personal',
    roles: ['student'],
    companySize: 'solo',
    jobs: ['routines'],
  });
  assert.deepEqual(personal.roles, ['student']);
  assert.equal(personal.companySize, undefined, 'company size is dropped for personal scope');

  assert.ok(validateOnboardingProfile(EMPTY_PROFILE_DRAFT));
  assert.ok(
    validateOnboardingProfile({ ...EMPTY_PROFILE_DRAFT, roles: ['owner'], jobs: ['email'] }) === null,
  );

  const body = onboardingProfileBody({
    ...EMPTY_PROFILE_DRAFT,
    scope: 'work',
    roles: ['owner', 'owner'],
    roleText: '  Founder  ',
    whoFor: 'me',
    companySize: '2_10',
    jobs: ['email'],
    jobsText: '  ',
  });
  assert.deepEqual(body, {
    scope: 'work',
    roles: ['owner'],
    roleText: 'Founder',
    whoFor: 'me',
    companySize: '2_10',
    jobs: ['email'],
  });
  const dropped = onboardingProfileBody({
    ...EMPTY_PROFILE_DRAFT,
    scope: 'work',
    roles: ['engineering'],
    whoFor: 'clients',
    jobs: ['research'],
  });
  assert.equal(dropped.whoFor, undefined);
});

// ---------------------------------------------------------------------------
// 2. Pure voice settings logic
// ---------------------------------------------------------------------------

test('parseSpeechSettings reads voices, local state and partial answers safely', () => {
  const full = parseSpeechSettings({
    transcription: true,
    synthesis: true,
    voices: [
      { id: 'elevenlabs:sarah', name: 'Sarah', description: 'Warm', engine: 'ElevenLabs' },
      { id: 'local:af_heart', name: 'Heart', description: 'US', engine: 'Local', language: 'en-US' },
      { id: '', name: 'Bad' },
    ],
    speechVoice: 'elevenlabs:sarah',
    defaultVoice: 'elevenlabs:sarah',
    speechReply: 'voice',
    local: { state: 'downloading', progress: 0.4 },
    localInput: { state: 'ready' },
    transcriptionFormat: 'wav',
    voicesError: 'Nod voices could not be loaded.',
  });
  assert.ok(full);
  assert.equal(full.voices.length, 2);
  assert.equal(full.speechVoice, 'elevenlabs:sarah');
  assert.equal(full.local?.state, 'downloading');
  assert.equal(full.localInput?.state, 'ready');
  assert.equal(full.transcriptionFormat, 'wav');
  assert.equal(full.voicesError, 'My Agent voices could not be loaded.');

  const partial = parseSpeechSettings({ voices: 'nope', local: { state: 'weird' } });
  assert.ok(partial);
  assert.deepEqual(partial.voices, []);
  assert.equal(partial.speechVoice, null);
  assert.equal(partial.speechReply, 'auto');
  assert.equal(partial.local, undefined);
  assert.equal(parseSpeechSettings(null), null);

  const ready = parseSpeechSettings({
    synthesis: true,
    voices: [
      { id: 'local:af_heart', name: 'Heart', description: 'US', engine: 'Local' },
      { id: 'openai:coral', name: 'Coral', description: 'Warm', engine: 'OpenAI' },
    ],
    defaultVoice: 'openai:coral',
    local: { state: 'ready' },
  });
  assert.ok(ready);
  assert.equal(selectedVoiceId(ready), 'openai:coral');
  assert.equal(voiceList(ready).length, 2);
  assert.ok(voiceList(full).some((voice) => voice.id === 'elevenlabs:sarah'));
  assert.equal(voiceList(full).some((voice) => voice.engine === 'Local'), false, 'local voices need ready audio');
  assert.equal(selectedVoiceId(null), null);

  const coral = ready.voices[1]!;
  assert.equal(voiceOptionLabel(coral), `${FSI}Coral${PDI} · OpenAI`);
  assert.equal(voiceMetaLine(coral), 'Warm');
  assert.equal(voiceMetaLine(full.voices[1]!), 'US · en-US');
});

test('speech subtitle, local audio lines and request bodies match the engine', () => {
  const settings = parseSpeechSettings({
    synthesis: true,
    voices: [
      { id: 'openai:coral', name: 'Coral', description: 'Warm', engine: 'OpenAI' },
      { id: 'openai:marin', name: 'Marin', description: 'Clear', engine: 'OpenAI' },
    ],
    speechVoice: 'openai:coral',
    local: { state: 'not_downloaded' },
  });
  assert.ok(settings);
  const line = speechSubtitle(settings);
  assert.ok(line.includes('2 voices ready to try.'));
  assert.ok(line.includes(`Selected: ${FSI}Coral`));
  assert.ok(line.includes('On-device audio is not on this PC yet.'));
  assert.equal(speechSubtitle(null), 'Voices, try-out preview and on-device audio.');

  assert.equal(localAudioLine({ state: 'ready' }, 'On-device audio'), 'On-device audio is ready.');
  assert.equal(localAudioLine({ state: 'downloading', progress: 0.5 }, 'Audio'), 'Audio is downloading 50%.');
  assert.equal(localAudioLine({ state: 'failed' }, 'Audio'), 'Audio could not be prepared. Try again.');
  assert.equal(localAudioLine(undefined, 'Audio'), '');

  assert.deepEqual(voicePreviewBody('openai:coral', 'en-US'), { voice: 'openai:coral', locale: 'en-US' });
  assert.deepEqual(voicePreviewBody(null), { voice: null });
  assert.deepEqual(voicePreviewBody('x', 'y'.repeat(40)), { voice: 'x' });
  assert.deepEqual(speechPrepareBody({ locale: 'fa-IR', inputOnly: true }), {
    locale: 'fa-IR',
    inputOnly: true,
  });
  assert.deepEqual(speechPrepareBody(), {});
  assert.deepEqual(speechVoicePatch('openai:coral'), { speechVoice: 'openai:coral' });

  assert.equal(previewExtension('audio/wav'), 'wav');
  assert.equal(previewExtension('audio/mpeg; charset=utf-8'), 'mp3');
  assert.deepEqual(parseSpeechPrepare({ local: { state: 'ready' }, transcription: true }), {
    local: { state: 'ready' },
    transcription: true,
  });
  assert.equal(parseSpeechPrepare(null), null);
});

test('voice errors: 409 preview, 404 on-device audio, older server and 401', () => {
  assert.equal(isVoiceOlderServer(new ApiError('http', 'Not found.', 404)), true);
  assert.equal(isVoiceOlderServer(new ApiError('http', 'No.', 405)), true);
  assert.equal(isVoiceOlderServer(new ApiError('http', 'Bad.', 400)), false);
  assert.equal(voiceErrorMessage(new ApiError('http', 'Not found.', 404)), VOICE_OLDER_SERVER_MESSAGE);
  assert.equal(
    voiceErrorMessage(new ApiError('http', 'A voice preview is already playing.', 409)),
    'A voice preview is already playing.',
  );
  assert.ok(VOICE_PREVIEW_PLAYING_MESSAGE.includes('already playing'));
  assert.match(voiceErrorMessage(new ApiError('http', 'On-device audio is unavailable.', 404)), /On-device audio/);
  assert.equal(voiceErrorMessage(new Error(''), 'fallback'), 'fallback');
  assert.equal(voiceErrorMessage(null, 'fallback'), 'fallback');
});

// ---------------------------------------------------------------------------
// 3. Source checks: safety, naming and version
// ---------------------------------------------------------------------------

test('new screens keep KeyboardAvoider out of Sheets and never put the access key in a URL', () => {
  const account = read('src/app/account.tsx');
  const voice = read('src/app/voice.tsx');
  const settings = read('src/app/settings.tsx');
  assert.ok(account.includes('<KeyboardAvoider>'));
  assert.ok(account.includes('<RequireSession>'));
  assert.ok(account.includes('<SafeAreaView'));
  assert.equal(account.includes('Sheet'), false, 'account has no Sheet');
  assert.equal(voice.includes('KeyboardAvoider'), false);
  assert.equal(voice.includes('Sheet'), false);
  // The key goes only in the request body/header, never in a URL or a link.
  for (const source of [account, voice, read('src/api/client.ts')]) {
    assert.equal(/\/api\/access\?/.test(source), false);
    assert.equal(/\?[^'"`\s]*\bkey=/.test(source), false);
    assert.equal(/token=\$\{/.test(source), false);
  }
  // Account & profile, Voices & audio and Change access key entries exist in Settings.
  assert.ok(settings.includes('<Heading>Account & profile</Heading>'));
  assert.ok(settings.includes("router.push('/account')"));
  assert.ok(settings.includes("router.push('/voice')"));
  assert.ok(settings.includes("router.push('/account?tab=key')"));
  assert.ok(settings.includes('speechSubtitle'));
  assert.ok(settings.includes('SPEECH_LANGUAGE_OPTIONS.map'));
  assert.ok(settings.includes('SPOKEN_REPLY_OPTIONS.map'));
});

test('user-facing text says My Agent and isolates typed names', () => {
  const account = read('src/app/account.tsx');
  const voice = read('src/app/voice.tsx');
  const libAccount = read('src/lib/account.ts');
  const libVoice = read('src/lib/voice-settings.ts');
  assert.ok(libAccount.includes('isolateBidi'));
  assert.ok(libVoice.includes('isolateBidi'));
  assert.ok(libVoice.includes('renameEngineText'));
  assert.ok(voice.includes('renameEngineText'));
  assert.ok(account.includes('My Agent'));
  assert.ok(voice.includes('My Agent'));
  // No standalone engine name in the new screen text.
  assert.equal(/(?<![A-Za-z])Nod(?![A-Za-z])/.test(account), false);
  assert.equal(/(?<![A-Za-z])Nod(?![A-Za-z])/.test(voice), false);
});

test('version is 1.9.4 (versionCode 44) in package.json, app.json, build.gradle and the tests', () => {
  const pkg = JSON.parse(read('package.json')) as { version: string };
  assert.equal(pkg.version, '1.9.4');
  const appJson = JSON.parse(read('app.json')) as { expo: { version: string; android: { versionCode: number } } };
  assert.equal(appJson.expo.version, '1.9.4');
  assert.equal(appJson.expo.android.versionCode, 44);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 44'));
  assert.ok(gradle.includes('versionName "1.9.4"'));
  const phase19t = read('tests/phase19t.test.ts');
  assert.ok(phase19t.includes("appJson.expo.version, '1.9.4'"));
  assert.ok(phase19t.includes('appJson.expo.android.versionCode, 44'));
  const phase19w = read('tests/phase19w.test.ts');
  assert.ok(phase19w.includes("pkg.version, '1.9.4'"));
  assert.ok(phase19w.includes('appJson.expo.android.versionCode, 44'));
});

// ---------------------------------------------------------------------------
// 4. Real HTTP contract tests against dev/mock-server.mjs
// ---------------------------------------------------------------------------

const port = 39500 + Math.floor(Math.random() * 400);
const oldPort = port + 500;
const token = 'mock-token-4311';
const baseUrl = `http://127.0.0.1:${port}`;
const oldBaseUrl = `http://127.0.0.1:${oldPort}`;
let server: ChildProcess | null = null;
let oldServer: ChildProcess | null = null;

async function waitForPort(p: number): Promise<void> {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${p}/api/state`, {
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

function makeClient(
  base = baseUrl,
  givenToken = token,
  fetchImpl?: FetchLike,
  onAuthRefused: (() => void) | null = null,
): ApiClient {
  return new ApiClient(
    () => ({ baseUrl: base, token: givenToken }),
    fetchImpl ?? ((target, init) => fetch(target, init)),
    onAuthRefused,
  );
}

async function statusOf(run: () => Promise<unknown>): Promise<number | 'throw'> {
  try {
    await run();
    return 'throw';
  } catch (caught) {
    return caught instanceof ApiError && caught.status !== null ? caught.status : 'throw';
  }
}

before(async () => {
  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000', MOCK_RESET: '1' },
    stdio: 'ignore',
  });
  oldServer = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(oldPort), MOCK_KEEPALIVE_MS: '60000', MOCK_OLD: '1' },
    stdio: 'ignore',
  });
  await Promise.all([waitForPort(port), waitForPort(oldPort)]);
});

after(() => {
  server?.kill();
  oldServer?.kill();
});

test('all 11 TASK-18-ACCOUNT endpoints answer with realistic engine shapes through ApiClient', async () => {
  const client = makeClient();

  // 1. POST /api/access: right key answers 204 (true), wrong key is 401 and never signs out.
  let refused = 0;
  const guarded = makeClient(baseUrl, token, undefined, () => {
    refused += 1;
  });
  assert.equal(await guarded.checkAccessKey(token), true);
  assert.equal(refused, 0);
  const wrongKey = await statusOf(() => guarded.checkAccessKey('wrong-key'));
  assert.equal(wrongKey, 401);
  assert.equal(refused, 0, 'a wrong candidate key never signs the owner out');
  assert.equal(await statusOf(() => guarded.testSessionKey('wrong-key')), 401);

  // 2. GET /api/session
  const session = await client.getSession();
  assert.equal(session.user?.name, 'Alex');
  assert.equal(session.settings?.onboardingCompleted, false);
  assert.equal(session.settings?.theme, 'system');
  assert.equal(session.settings?.usageData, true);
  assert.equal(session.settings?.traces, false);
  assert.equal(session.capabilities?.traces, true);
  const fallbackSession = await client.testSessionKey(token);
  assert.equal(fallbackSession.user?.id, 'owner-1');

  // 3. PATCH /api/account (name, preferences, strict validation)
  const named = await client.patchAccount({ name: 'Ada Lovelace' });
  assert.equal(named.user?.name, 'Ada Lovelace');
  const dark = await client.patchAccount(accountUpdateBody({ theme: 'dark', traces: true }));
  assert.equal(dark.settings?.theme, 'dark');
  assert.equal(dark.settings?.traces, true);
  assert.equal(await statusOf(() => client.patchAccount({ theme: 'neon' as never })), 400);
  assert.equal(
    await statusOf(() => client.request('/api/account', { method: 'PATCH', body: { unknown: 1 } })),
    400,
  );
  assert.equal(await statusOf(() => client.patchAccount({ name: '   ' })), 400);

  // 6. POST /api/onboarding/profile
  assert.deepEqual(
    await client.saveOnboardingProfile(onboardingProfileBody({
      ...EMPTY_PROFILE_DRAFT,
      scope: 'work',
      roles: ['owner'],
      whoFor: 'me',
      companySize: 'solo',
      jobs: ['email'],
    })),
    { ok: true, shared: false },
  );
  assert.equal(
    await statusOf(() => client.saveOnboardingProfile({ roles: ['student'], scope: 'work', jobs: ['email'] })),
    400,
  );
  assert.equal(
    await statusOf(() => client.saveOnboardingProfile({ roles: ['owner', 'owner'], jobs: ['email'] })),
    400,
  );
  assert.equal(
    await statusOf(() => client.saveOnboardingProfile({ roles: ['engineering'], whoFor: 'me', jobs: ['email'] })),
    400,
  );

  // 7. POST /api/onboarding/suggestions (202)
  assert.deepEqual(await client.requestOnboardingSuggestions(), { ok: true });
  assert.equal(
    await statusOf(() => client.request('/api/onboarding/suggestions', { method: 'POST', body: { x: 1 } })),
    400,
  );

  // 4. POST /api/account/model-setup
  assert.deepEqual(await client.completeModelSetup(), { ok: true });
  assert.equal(
    await statusOf(() => client.request('/api/account/model-setup', { method: 'POST', body: { x: 1 } })),
    400,
  );

  // 5. POST /api/account/welcome: 409 before setup is complete, then ok
  const welcomeEarly = await statusOf(() => client.sendWelcome());
  assert.equal(welcomeEarly, 409);
  const finished = await client.patchAccount(accountUpdateBody({ onboardingCompleted: true }));
  assert.equal(finished.settings?.onboardingCompleted, true);
  assert.deepEqual(await client.sendWelcome(), { ok: true });
  assert.equal(await statusOf(() => client.completeModelSetup()), 409);

  // 8. GET /api/speech
  const speech = await client.getSpeech();
  assert.equal(speech.synthesis, true);
  assert.equal(speech.transcription, true);
  assert.equal(speech.defaultVoice, 'elevenlabs:sarah');
  assert.equal(speech.speechVoice, null);
  assert.ok(speech.voices.length >= 3);
  assert.equal(speech.local?.state, 'not_downloaded');

  // Chosen voice saves through PATCH /api/preferences.
  await client.patchPreferences(speechVoicePatch('openai:coral'));
  const afterChoice = await client.getSpeech();
  assert.equal(afterChoice.speechVoice, 'openai:coral');
  assert.equal(await statusOf(() => client.patchPreferences(speechVoicePatch('nope'))), 400);

  // 9. POST /api/speech/voices/refresh
  const refreshed = await client.refreshSpeechVoices();
  assert.equal(refreshed.voices.length, speech.voices.length);
  assert.equal(await statusOf(() => client.refreshSpeechVoices()), 'throw');

  // 10. POST /api/speech/prepare
  const prepared = await client.prepareSpeech(speechPrepareBody({ locale: 'en-US' }));
  assert.equal(prepared.local?.state, 'ready');
  assert.equal(prepared.transcription, true);
  assert.equal((await client.getSpeech()).local?.state, 'ready');
  assert.equal(
    await statusOf(() => client.prepareSpeech({ locale: 5 } as never)),
    400,
  );
  assert.equal(
    await statusOf(() => client.prepareSpeech({ unknown: true } as never)),
    400,
  );

  // 11. POST /api/speech/preview: binary WAV with Cache-Control: no-store
  const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const recordingFetch: FetchLike = async (target, init) => {
    seen.push({
      url: String(target),
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof init.body === 'string' ? init.body : '',
    });
    return fetch(target, init);
  };
  const recorder = makeClient(baseUrl, token, recordingFetch);
  const preview = await recorder.previewSpeech({ voice: 'elevenlabs:sarah', locale: 'en-US' });
  assert.ok(preview.mimeType.toLowerCase().startsWith('audio/wav'));
  const bytes = Buffer.from(preview.base64, 'base64');
  assert.equal(bytes.subarray(0, 4).toString('latin1'), 'RIFF');
  assert.equal(bytes.subarray(8, 12).toString('latin1'), 'WAVE');
  assert.ok(bytes.length > 44);
  assert.equal(seen[0]?.url, `${baseUrl}/api/speech/preview`);
  assert.equal(seen[0]?.url.includes(token), false, 'the key is never in the URL');
  assert.equal(seen[0]?.headers.Authorization, `Bearer ${token}`);
  assert.deepEqual(JSON.parse(seen[0]?.body ?? '{}'), { voice: 'elevenlabs:sarah', locale: 'en-US' });
  const cacheHeaders: string[] = [];
  await makeClient(baseUrl, token, async (target, init) => {
    const response = await fetch(target, init);
    cacheHeaders.push(response.headers.get('cache-control') ?? '');
    return response;
  }).previewSpeech({ voice: null });
  assert.equal(cacheHeaders[0], 'no-store');
  assert.equal(await statusOf(() => client.previewSpeech({ voice: 'not-a-voice' })), 400);

  // 409 while another preview is playing.
  const first = client.previewSpeech({ voice: 'openai:coral' });
  await new Promise((resolve) => setTimeout(resolve, 60));
  const busy = await statusOf(() => client.previewSpeech({ voice: 'openai:coral' }));
  assert.equal(busy, 409);
  const firstPreview = await first;
  assert.ok(firstPreview.base64.length > 0);

  // A wrong saved key answers 401 auth on a normal call.
  const wrongBearer = makeClient(baseUrl, 'wrong-token');
  assert.equal(await statusOf(() => wrongBearer.getSpeech()), 401);
});

test('an older server answers 404 for all 11 endpoints (POST /api/access reports unavailable)', async () => {
  const older = makeClient(oldBaseUrl);
  assert.equal(await older.checkAccessKey(token), 'unavailable');
  assert.equal(await statusOf(() => older.testSessionKey(token)), 404);
  assert.equal(await statusOf(() => older.getSession()), 404);
  assert.equal(await statusOf(() => older.patchAccount({ theme: 'dark' })), 404);
  assert.equal(await statusOf(() => older.completeModelSetup()), 404);
  assert.equal(await statusOf(() => older.sendWelcome()), 404);
  assert.equal(await statusOf(() => older.saveOnboardingProfile({ roles: ['owner'], jobs: ['email'] })), 404);
  assert.equal(await statusOf(() => older.requestOnboardingSuggestions()), 404);
  assert.equal(await statusOf(() => older.getSpeech()), 404);
  assert.equal(await statusOf(() => older.refreshSpeechVoices()), 404);
  assert.equal(await statusOf(() => older.prepareSpeech({ locale: 'en' })), 404);
  assert.equal(await statusOf(() => older.previewSpeech({ voice: null })), 404);
  // Screens turn those 404s into calm notices.
  assert.equal(accountErrorMessage(new ApiError('http', 'Not found.', 404)), ACCOUNT_OLDER_SERVER_MESSAGE);
  assert.equal(voiceErrorMessage(new ApiError('http', 'Not found.', 404)), VOICE_OLDER_SERVER_MESSAGE);
});
