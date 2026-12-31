import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';

import {
  initialMicSession,
  micReducer,
  type MicEvent,
  type MicSessionState,
} from '../src/lib/mic-session.ts';
import { MIC_MIN_SEND_MS, micEventAt, micHoldRelease } from '../src/lib/mic-gesture.ts';
import {
  CHAT_END_OFFSET,
  chatListEndPadding,
  distanceFromEndInverted,
  invertedIndex,
  invertedRows,
  offsetAfterGrowth,
  planChatOpen,
  planOwnerSend,
} from '../src/lib/chat-scroll.ts';
import {
  FILE_READ_ERROR_MESSAGE,
  FORM_PREPARE_ERROR_MESSAGE,
  buildAudioForm,
  buildUploadForm,
  hasInvalidFormPart,
  isFileReadError,
  makeFilePart,
} from '../src/lib/upload-part.ts';
import { ApiClient, ApiError } from '../src/api/client.ts';
import { audioClock, audioPosition, audioProgress, voiceToggleAction } from '../src/lib/voice-player.ts';
import { isAudioFile } from '../src/lib/files.ts';

// ---------------------------------------------------------------------------
// 1. Real installed expo/fetch FormData conversion
// ---------------------------------------------------------------------------

type ConvertFormData = (form: FormData, boundary?: string) => Promise<{ body: Uint8Array; boundary: string }>;

let convertFormDataAsync: ConvertFormData;
let createExpoForm: () => FormData;

function stripModule(relativePath: string): string {
  const file = path.join(process.cwd(), relativePath);
  return stripTypeScriptTypes(fs.readFileSync(file, 'utf8'), { mode: 'transform' });
}

function dataModuleUrl(code: string): string {
  return `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
}

class PartsFormData {
  _parts: Array<[string, unknown]> = [];
}

function textOfBytes(bytes: Uint8Array): string {
  return new TextDecoder('latin1').decode(bytes);
}

function findBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

test('today\'s part { uri, name, type } fails in the real installed convertFormDataAsync', async () => {
  const form = createExpoForm();
  form.append('file', { uri: 'file:///cache/voice.m4a', name: 'voice.m4a', type: 'audio/mp4' } as unknown as Blob);
  await assert.rejects(
    () => convertFormDataAsync(form, 'BOUND'),
    /Unsupported FormDataPart implementation/,
    'the old React Native part is what breaks every upload',
  );
});

test('audio form with the shared helper: message first, then file with our header, bytes and a Persian file name', async () => {
  const bytes = new Uint8Array([0, 1, 2, 65, 66, 67, 250, 255, 82, 73, 70, 70]);
  const persianName = 'پیام صوتی.m4a';
  const part = makeFilePart({ bytes: async () => bytes }, { name: persianName, type: 'audio/mp4' });
  const form = buildAudioForm({ threadId: 't-1', text: '', clientMessageId: 'c-1' }, part, createExpoForm);
  const { body, boundary } = await convertFormDataAsync(form, 'BOUND19D');
  const text = textOfBytes(body);

  const messageHeader = `--${boundary}\r\ncontent-disposition: form-data; name="message"\r\n\r\n`;
  const fileHeader = `--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="${encodeURIComponent(persianName)}"\r\ncontent-type: audio/mp4\r\n\r\n`;
  assert.ok(text.startsWith(messageHeader), 'the message part comes first, as the server requires');
  assert.ok(text.includes('{"threadId":"t-1","text":"","clientMessageId":"c-1"}\r\n'));
  assert.ok(text.includes(fileHeader), 'the part header carries our file name and type');
  assert.ok(text.indexOf('name="message"') < text.indexOf('name="file"'), 'message before file');
  assert.ok(text.endsWith(`\r\n--${boundary}--\r\n`));
  assert.equal(findBytes(body, bytes) >= 0, true, 'the exact file bytes are in the body');
  assert.equal(text.includes('Unsupported'), false);
});

test('upload form with the shared helper: one file part, Persian name, type and bytes', async () => {
  const bytes = new TextEncoder().encode('گزارش test 123');
  const persianName = 'گزارش سال.pdf';
  const part = makeFilePart({ bytes: async () => bytes }, { name: persianName, type: 'application/pdf' });
  const form = buildUploadForm(part, createExpoForm);
  const { body, boundary } = await convertFormDataAsync(form, 'UPLOAD19D');
  const text = textOfBytes(body);
  assert.ok(
    text.startsWith(
      `--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="${encodeURIComponent(persianName)}"\r\ncontent-type: application/pdf\r\n\r\n`,
    ),
  );
  assert.equal(findBytes(body, bytes) >= 0, true);
  assert.equal(text.split(`--${boundary}\r\n`).length - 1, 1, 'exactly one part');
});

test('a file that cannot be read says "This file could not be read", never "PC is not reachable"', async () => {
  const part = makeFilePart(
    { bytes: async () => Promise.reject(new Error('EACCES')) },
    { name: 'voice.m4a', type: 'audio/mp4' },
  );
  await assert.rejects(
    () => part.bytes(),
    (error: unknown) => isFileReadError(error) && (error as Error).message === FILE_READ_ERROR_MESSAGE,
  );

  // The read fails inside the real FormData conversion, before any request goes out.
  const form = buildUploadForm(part, createExpoForm);
  const client = new ApiClient(
    () => ({ baseUrl: 'https://pc.example.com', token: 'tok' }),
    async (_url, init) => {
      await convertFormDataAsync(init.body as FormData);
      throw new Error('the request must never go out');
    },
  );
  await assert.rejects(
    () => client.request('/api/uploads', { method: 'POST', form }),
    (error: unknown) =>
      error instanceof ApiError &&
      error.kind === 'file' &&
      error.kind !== 'not_reachable' &&
      error.message === FILE_READ_ERROR_MESSAGE,
  );

  // A file that cannot be opened at all (missing URI on the phone) fails the same way.
  await assert.rejects(
    () => client.uploadFile({ uri: 'file:///does/not/exist.bin', name: 'x.bin', type: 'application/octet-stream' }),
    (error: unknown) =>
      error instanceof ApiError &&
      error.kind === 'file' &&
      error.kind !== 'not_reachable' &&
      error.message === FILE_READ_ERROR_MESSAGE,
  );
});

test('an error thrown before the request goes out is not an unreachable PC', async () => {
  const oldForm = createExpoForm();
  oldForm.append('file', { uri: 'file:///cache/a.jpg', name: 'a.jpg', type: 'image/jpeg' } as unknown as Blob);
  assert.equal(hasInvalidFormPart(oldForm), true, 'a uri-only part is refused before sending');

  let sent = 0;
  const client = new ApiClient(
    () => ({ baseUrl: 'https://pc.example.com', token: 'tok' }),
    async () => {
      sent += 1;
      throw new Error('fetch failed');
    },
  );
  await assert.rejects(
    () => client.request('/api/uploads', { method: 'POST', form: oldForm }),
    (error: unknown) =>
      error instanceof ApiError &&
      error.kind !== 'not_reachable' &&
      error.kind === 'http' &&
      error.message === FORM_PREPARE_ERROR_MESSAGE,
  );
  assert.equal(sent, 0, 'the request never went out');

  // A real network failure still says the PC is not reachable.
  const validPart = makeFilePart({ bytes: async () => new Uint8Array([1, 2, 3]) }, { name: 'a.bin', type: 'application/octet-stream' });
  assert.equal(hasInvalidFormPart(buildUploadForm(validPart, createExpoForm)), false);
  const offline = new ApiClient(
    () => ({ baseUrl: 'https://pc.example.com', token: 'tok' }),
    async () => {
      throw new Error('fetch failed: network');
    },
  );
  await assert.rejects(
    () => offline.request('/api/uploads', { method: 'POST', form: buildUploadForm(validPart, createExpoForm) }),
    (error: unknown) => error instanceof ApiError && error.kind === 'not_reachable',
  );
});

// ---------------------------------------------------------------------------
// 1. Contract test of both routes against the mock server's multipart reader
// ---------------------------------------------------------------------------

const port = 39800 + Math.floor(Math.random() * 800);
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

before(async () => {
  // Load the real installed expo/fetch modules, not copies.
  const blobUtilsUrl = dataModuleUrl(stripModule('node_modules/expo/src/utils/blobUtils.ts'));
  const convertSource = stripModule('node_modules/expo/src/winter/fetch/convertFormData.ts').replace(
    '../../utils/blobUtils',
    blobUtilsUrl,
  );
  const convert = (await import(dataModuleUrl(convertSource))) as { convertFormDataAsync: ConvertFormData };
  convertFormDataAsync = convert.convertFormDataAsync;

  const formDataModule = (await import(dataModuleUrl(stripModule('node_modules/expo/src/winter/FormData.ts')))) as {
    installFormDataPatch: (target: unknown) => new () => FormData;
  };
  const ExpoFormData = formDataModule.installFormDataPatch(PartsFormData);
  createExpoForm = () => new ExpoFormData();

  server = spawn(process.execPath, ['dev/mock-server.mjs'], {
    env: { ...process.env, PORT: String(port), MOCK_KEEPALIVE_MS: '60000', MOCK_RESET: '1' },
    stdio: 'ignore',
  });
  await waitForPort(port);
});

after(() => {
  server?.kill();
});

test('contract: POST /api/messages/audio takes the converted form (message then audio file)', async () => {
  const state = (await fetch(`${baseUrl}/api/state`, { headers: { Authorization: `Bearer ${token}` } }).then((r) =>
    r.json(),
  )) as { threadId: string };
  const audioBytes = new Uint8Array([82, 73, 70, 70, 0, 1, 2, 3, 250, 251, 252]);
  const part = makeFilePart({ bytes: async () => audioBytes }, { name: 'voice-msg.m4a', type: 'audio/mp4' });
  const form = buildAudioForm(
    { threadId: state.threadId, text: '', clientMessageId: 'phase19d-audio-1' },
    part,
    createExpoForm,
  );
  const { body, boundary } = await convertFormDataAsync(form);
  const response = await fetch(`${baseUrl}/api/messages/audio`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
    },
    body: Buffer.from(body),
  });
  const answer = (await response.json()) as { audioCaption?: string; messageId?: string; error?: string };
  assert.equal(response.status, 200, answer.error ?? 'audio route must accept the form');
  assert.equal(answer.audioCaption, 'Voice message');
  assert.ok(answer.messageId);

  const after = (await fetch(`${baseUrl}/api/state`, { headers: { Authorization: `Bearer ${token}` } }).then((r) =>
    r.json(),
  )) as { messages: Array<{ id: string; attachments?: Array<{ name: string; mimeType: string; size: number }> }> };
  const saved = after.messages.find((message) => message.id === answer.messageId);
  assert.ok(saved, 'the voice message is saved');
  assert.equal(saved!.attachments?.[0]?.name, 'voice-msg.m4a');
  assert.equal(saved!.attachments?.[0]?.mimeType, 'audio/mp4');
  assert.equal(saved!.attachments?.[0]?.size, audioBytes.length);
});

test('contract: POST /api/uploads takes the converted form (one file part with a Persian name)', async () => {
  const fileBytes = new TextEncoder().encode('گزارش test 123');
  const persianName = 'گزارش سال.txt';
  const part = makeFilePart({ bytes: async () => fileBytes }, { name: persianName, type: 'text/plain' });
  const form = buildUploadForm(part, createExpoForm);
  const { body, boundary } = await convertFormDataAsync(form);
  const response = await fetch(`${baseUrl}/api/uploads`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
    },
    body: Buffer.from(body),
  });
  const answer = (await response.json()) as { name?: string; mimeType?: string; size?: number; error?: string };
  assert.equal(response.status, 200, answer.error ?? 'upload route must accept the form');
  assert.equal(answer.name, encodeURIComponent(persianName), 'the reader got the header file name');
  assert.equal(answer.mimeType, 'text/plain');
  assert.equal(answer.size, fileBytes.length);
});

test('Composer uploads one file at a time and the client has no uri object form part', () => {
  const composer = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'Composer.tsx'), 'utf8');
  assert.ok(!composer.includes('void uploadOne'), 'no parallel file uploads in memory');
  assert.ok(composer.includes('One photo at a time'));
  assert.ok(composer.includes('One file at a time'));
  const client = fs.readFileSync(path.join(process.cwd(), 'src', 'api', 'client.ts'), 'utf8');
  assert.ok(!client.includes('{ uri: file.uri'), 'no { uri } object goes into a form');
  assert.ok(client.includes('buildAudioForm') && client.includes('buildUploadForm'));
  assert.ok(client.includes("await import('expo-file-system')"));
});

// ---------------------------------------------------------------------------
// 2. Microphone: short tap starts hands-free, late processing does not change it
// ---------------------------------------------------------------------------

function replay(events: MicEvent[], start: MicSessionState = initialMicSession) {
  let state = start;
  const effects: string[] = [];
  for (const event of events) {
    const result = micReducer(state, event);
    state = result.state;
    effects.push(...result.effects);
  }
  return { state, effects };
}

test('microphone: nothing shorter than 0.7 s is ever sent from a hold; it becomes hands-free', () => {
  assert.equal(MIC_MIN_SEND_MS, 700);
  for (const elapsedMs of [0, 50, 120, 280, 500, 699.9]) {
    assert.equal(
      micHoldRelease({ dx: 0, dy: 0, elapsedMs, mode: 'holding' }),
      'handsfree',
      `${elapsedMs} ms is not a send`,
    );
  }
  assert.equal(micHoldRelease({ dx: 0, dy: 0, elapsedMs: 700, mode: 'holding' }), 'send');
  assert.equal(micHoldRelease({ dx: 0, dy: 0, elapsedMs: 2600, mode: 'holding' }), 'send');
  // Cancel and slide up keep their meaning for short and long holds.
  assert.equal(micHoldRelease({ dx: 0, dy: -48, elapsedMs: 100, mode: 'holding' }), 'handsfree');
  assert.equal(micHoldRelease({ dx: -64, dy: 0, elapsedMs: 100, mode: 'holding' }), 'cancel');
});

test('microphone: a 50 ms tap processed 9 s late starts hands-free, not a send', () => {
  // Touch event times: press at 1000, release at 1050. JS handles the release at 10 000.
  const pressAt = micEventAt(1000, 10_000);
  const releaseAt = micEventAt(1050, 10_000);
  const session = replay([
    { type: 'pressIn', at: pressAt },
    { type: 'started' },
    { type: 'release', at: releaseAt },
  ]);
  assert.equal(session.state.phase, 'handsfree');
  assert.deepEqual(session.effects, ['start', 'none']);
  // With the old processing time the same tap looked like a 9 s hold and was sent.
  assert.equal(Math.max(0, 10_000 - 10_000), 0, 'processing times say nothing about the touch');

  // A real 2.6 s hold, also handled late by JS, still sends.
  const held = replay([
    { type: 'pressIn', at: micEventAt(1000, 20_000) },
    { type: 'started' },
    { type: 'release', at: micEventAt(3600, 20_000) },
  ]);
  assert.equal(held.state.phase, 'idle');
  assert.deepEqual(held.effects, ['start', 'none', 'send']);
});

test('microphone: micEventAt uses the touch event time and falls back only when it is missing', () => {
  assert.equal(micEventAt(1234, 9999), 1234);
  assert.equal(micEventAt(undefined, 9999), 9999);
  assert.equal(micEventAt(0, 9999), 9999);
  assert.equal(micEventAt(Number.NaN, 9999), 9999);
  assert.equal(micEventAt('1234', 9999), 9999);

  const composer = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'Composer.tsx'), 'utf8');
  assert.ok(composer.includes("type: 'pressIn', at: micEventAt(event?.nativeEvent?.timestamp"), 'press uses the event time');
  assert.ok(composer.includes("type: 'release', at: micEventAt(event?.nativeEvent?.timestamp"), 'release uses the event time');
  assert.ok(composer.includes('onPanResponderRelease: (event) =>'), 'pan release uses the event time');
  assert.ok(!composer.includes("type: 'pressIn', at: Date.now()"));
  assert.ok(!composer.includes("type: 'release', at: Date.now()"));
});

// ---------------------------------------------------------------------------
// 3. Inverted chat list: offset 0 is the last line, no retries, no timers
// ---------------------------------------------------------------------------

test('inverted list: newest row first, offset 0 is the last line, older rows load at the other end', () => {
  const oldestFirst = ['m:1', 'm:2', 't:m:3', 'm:3'];
  const display = invertedRows(oldestFirst);
  assert.deepEqual(display, ['m:3', 't:m:3', 'm:2', 'm:1']);
  assert.equal(display[0], 'm:3', 'the newest row is at offset 0');
  assert.equal(oldestFirst[0], 'm:1', 'the input is not changed');
  // Loading older messages only appends to the oldest-first rows, which is the
  // far end of the inverted data: the visible rows keep their index and offset.
  const withOlder = invertedRows(['m:0', ...oldestFirst]);
  assert.deepEqual(withOlder.slice(0, display.length), display);

  assert.equal(invertedIndex(4, 0), 3, 'first oldest row is at the end of the inverted data');
  assert.equal(invertedIndex(4, 3), 0, 'newest row is at index 0');
  assert.equal(invertedIndex(4, -1), -1);
  assert.equal(invertedIndex(4, 4), -1);
});

test('inverted list: distance from the last line is the offset; growth keeps the reader\'s place', () => {
  assert.equal(CHAT_END_OFFSET, 0);
  assert.equal(distanceFromEndInverted(0), 0);
  assert.equal(distanceFromEndInverted(240), 240);
  assert.equal(distanceFromEndInverted(-12), 0, 'overscroll at the end is still the end');

  // Following: offset stays at the last line.
  assert.equal(offsetAfterGrowth(0, 120, true), 0);
  // Reading above: the growing answer lifts the offset by its growth so the same lines stay in view.
  assert.equal(offsetAfterGrowth(300, 40, false), 340);
  assert.equal(offsetAfterGrowth(300, -40, false), 260);
  assert.equal(offsetAfterGrowth(10, -40, false), 0, 'never below the last line');
  assert.equal(offsetAfterGrowth(300, 0, false), 300);

  // Opening and sending go to offset 0 with no retries.
  const open = planChatOpen();
  assert.equal(open.offset, 0);
  assert.equal(open.animated, false);
  assert.equal('retryMs' in open, false);
  const send = planOwnerSend(false);
  assert.equal(send.offset, 0);
  assert.equal(send.animated, true);
  assert.equal('retryMs' in send, false);
  assert.equal(planOwnerSend(true).animated, false);

  // The bottom padding of the inverted list is still the measured field area plus the gap.
  assert.equal(chatListEndPadding(120), 128);
});

const OLD_TIMER_LIST_SNIPPET = `
  <FlatList
    data={rows}
    onScrollToIndexFailed={(info) => { setTimeout(() => listRef.current?.scrollToIndex({ index: info.index }), 250); }}
    ListHeaderComponent={loadEarlier}
    ListFooterComponent={<AnswerArea />}
    contentContainerStyle={{ paddingTop: CHAT_HEADER_CONTENT_PADDING, paddingBottom: chatListEndPadding(bottomHeight) }}
  />
  listRef.current?.scrollToEnd({ animated: plan.animated });
  const retries = OWNER_SEND_SCROLL_RETRIES_MS; setTimeout(jump, 60);
`;

function invertedListProblems(source: string): string[] {
  const problems: string[] = [];
  if (!/<FlatList[\s\S]*?\binverted\b/.test(source)) problems.push('the list is not inverted');
  if (!source.includes('data={displayRows}')) problems.push('data is not the reversed rows');
  if (!source.includes('invertedRows(rows)')) problems.push('rows are not reversed');
  if (/\.scrollToEnd\s*\(/.test(source)) problems.push('scrollToEnd is still used');
  if (/scrollToOffset[\s\S]{0,120}setTimeout|setTimeout[\s\S]{0,120}scrollToOffset/.test(source)) {
    problems.push('a timer moves the list');
  }
  if (source.includes('OWNER_SEND_SCROLL_RETRIES_MS') || source.includes('OPEN_SCROLL_RETRIES_MS')) {
    problems.push('retry lists are still used');
  }
  if (source.includes('ownerSendTimers')) problems.push('owner send timers are still used');
  return problems;
}

test('chat list: the real list is inverted with no retries or timers (old shape fails the check)', () => {
  const oldProblems = invertedListProblems(OLD_TIMER_LIST_SNIPPET);
  assert.ok(oldProblems.includes('the list is not inverted'), 'the check finds the old shape');
  assert.ok(oldProblems.includes('scrollToEnd is still used'));
  assert.ok(oldProblems.includes('retry lists are still used'));

  const source = fs.readFileSync(path.join(process.cwd(), 'src', 'app', '(tabs)', 'index.tsx'), 'utf8');
  assert.deepEqual(invertedListProblems(source), []);

  // The answer area is at the visual bottom (inverted header), earlier messages at the visual top (footer).
  const header = source.slice(source.indexOf('ListHeaderComponent='), source.indexOf('ListFooterComponent='));
  const footer = source.slice(source.indexOf('ListFooterComponent='), source.indexOf('ListFooterComponent=') + 800);
  assert.ok(header.includes('<AnswerArea'), 'the streaming answer sits at the last line');
  assert.ok(footer.includes('Load earlier messages'), 'older messages load at the other end');
  // Inverted: the end padding is the top padding of the content; the header space is the bottom padding.
  assert.ok(source.includes('paddingTop: chatListEndPadding(bottomHeight)'));
  assert.ok(source.includes('paddingBottom: CHAT_HEADER_CONTENT_PADDING'));
  // A growing answer keeps the reader's place.
  assert.ok(source.includes('onLayout={onAnswerLayout}'));
  assert.ok(source.includes('onAnswerLayout'));
  // Empty chat and skeleton stay outside the inverted list (right way up).
  assert.ok(source.includes('<SkeletonRows rows={6} />'));
  assert.ok(source.includes('<NewChatEmpty'));
});

// ---------------------------------------------------------------------------
// 4. Voice message player
// ---------------------------------------------------------------------------

test('voice message: audio files are found and the player time texts are right', () => {
  assert.equal(isAudioFile('audio/mp4', 'voice.m4a'), true);
  assert.equal(isAudioFile('application/octet-stream', 'voice.m4a'), true);
  assert.equal(isAudioFile('image/png', 'photo.png'), false);
  assert.equal(isAudioFile('', 'report.pdf'), false);

  assert.equal(audioClock(0), '0:00');
  assert.equal(audioClock(7.9), '0:07');
  assert.equal(audioClock(62), '1:02');
  assert.equal(audioClock(Number.NaN), '0:00');
  assert.equal(audioPosition(70, 60), 60);
  assert.equal(audioPosition(-3, 60), 0);
  assert.equal(audioProgress(15, 60), 0.25);
  assert.equal(audioProgress(90, 60), 1);
  assert.equal(audioProgress(5, 0), 0);

  assert.equal(voiceToggleAction({ playing: true, currentTime: 3, duration: 10 }), 'pause');
  assert.equal(voiceToggleAction({ playing: false, currentTime: 3, duration: 10 }), 'play');
  assert.equal(voiceToggleAction({ playing: false, currentTime: 10, duration: 10 }), 'restart');
  assert.equal(voiceToggleAction({ playing: false, currentTime: 0, duration: 0, didJustFinish: true }), 'restart');
});

test('voice message in the chat is a small player, with the text under it', () => {
  const source = fs.readFileSync(path.join(process.cwd(), 'src', 'components', 'MessageView.tsx'), 'utf8');
  assert.ok(source.includes('useAudioPlayer(source'));
  assert.ok(source.includes('useAudioPlayerStatus(player)'));
  assert.ok(source.includes('function VoicePlayer('));
  assert.ok(source.includes('Play voice message') && source.includes('Pause voice message'));
  assert.ok(source.includes('<Pause ') && source.includes('<Play '));
  assert.ok(source.includes('audioClock(position)') && source.includes('audioClock(duration)'));
  assert.ok(source.includes("width: `${percent}%`"), 'position bar');
  assert.ok(source.includes("if (isAudioFile(artifact.mimeType, artifact.name))"), 'audio attachments use the player');

  // The player comes before the caption and the text in the message content.
  const player = source.indexOf('audioAttachments.length');
  const caption = source.indexOf('message.audioCaption ?');
  const text = source.indexOf('{text ? (');
  assert.ok(player > 0 && caption > player, 'caption sits under the player');
  assert.ok(text > player, 'the text sits under the player');
  // Audio does not go through the page/share file row any more.
  const attachment = source.slice(source.indexOf('function AttachmentView('), source.indexOf('function AttachmentView(') + 1800);
  assert.ok(attachment.includes('return <VoicePlayer artifact={artifact} />'));
});
