// TASK-3B: Meeting notes on Windows and two community fixes.
// Tests the pure meeting-notes module (English and Persian summaries and
// to-dos, ZWNJ kept, audio cleanup, atomic notes file), the backup-model rule
// for rate and quota errors, the download filename resolver, and the patch 48
// wiring in the prepared app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir } from './helpers.mjs';

const moduleUrl = pathToFileURL(path.join(appRoot, 'app', 'meeting-notes.mjs')).href;
const modulePath = path.join(appRoot, 'app', 'meeting-notes.mjs');
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');
const patchFile = path.join(
  appRoot,
  'rebrand',
  'patches',
  '48-task-3b-meeting-nod-fixes.patch',
);

async function tempDir() {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'task-3b-'));
  return {
    dir,
    async cleanup() {
      await fs.promises.rm(dir, { recursive: true, force: true });
    },
  };
}

test('meeting constants and extractMeetingSummaryAndTodos handle English and Persian transcripts', async () => {
  const {
    MEETING_NOTICE_TEXT,
    MAX_MEETING_NOTES,
    extractMeetingSummaryAndTodos,
    buildMeetingNote,
  } = await import(moduleUrl);
  assert.equal(
    MEETING_NOTICE_TEXT,
    'Before recording, let everyone in the meeting know you are taking notes. The audio is deleted right after the notes are made.',
  );
  assert.equal(MAX_MEETING_NOTES, 100);

  const english = extractMeetingSummaryAndTodos(
    [
      'Alice opened the meeting.',
      'We reviewed the budget for the new office.',
      'TODO: Send the invoice to the accounting team.',
      'Action: Book the meeting room for Friday.',
      '- Follow up with the vendor about the delivery.',
      '- The team agreed on the launch date.',
      'Next step: Share the notes with everyone.',
    ].join('\n'),
    'Monday planning',
  );
  assert.equal(english.language, 'en');
  assert.ok(english.wordCount > 20, `word count was ${english.wordCount}`);
  assert.deepEqual(english.summary, [
    'Alice opened the meeting.',
    'We reviewed the budget for the new office.',
    'The team agreed on the launch date.',
  ]);
  assert.deepEqual(english.todos, [
    'Send the invoice to the accounting team.',
    'Book the meeting room for Friday.',
    'Follow up with the vendor about the delivery.',
    'Share the notes with everyone.',
  ]);

  const persianText =
    'جلسه با بررسی بودجه شروع شد. باید گزارش را تا فردا آماده کنیم. کار: ارسال صورت\u200cحساب به تیم مالی. پیگیری با تامین\u200cکننده درباره\u200cی تحویل. انجام: تماس با مشتری.';
  const persian = extractMeetingSummaryAndTodos(persianText, 'جلسه هفتگی');
  assert.equal(persian.language, 'fa');
  assert.ok(persian.wordCount > 10, `word count was ${persian.wordCount}`);
  assert.deepEqual(persian.summary, ['جلسه با بررسی بودجه شروع شد.']);
  assert.equal(persian.todos.length, 4);
  assert.ok(
    persian.todos.some((item) => item === 'باید گزارش را تا فردا آماده کنیم.'),
    'the باید action item must be kept',
  );
  assert.ok(
    persian.todos.some((item) => item.includes('صورت\u200cحساب')),
    'Persian half-space in the کار item must be kept',
  );
  assert.ok(
    persian.todos.some((item) => item.includes('تامین\u200cکننده') && item.includes('درباره\u200cی')),
    'Persian half-spaces in the پیگیری item must be kept',
  );
  assert.ok(
    persian.todos.some((item) => item === 'تماس با مشتری.'),
    'the انجام: action item must be kept',
  );
  assert.equal(
    [...JSON.stringify(persian)].some((char) => char === '\u200c'),
    true,
    'U+200C must survive in the output',
  );

  // Bullet lists without an action marker become summary bullets.
  const bulletsOnly = extractMeetingSummaryAndTodos(
    '- First point about the plan.\n- Second point about the date.\n* Third point about the team.',
  );
  assert.deepEqual(bulletsOnly.summary, [
    'First point about the plan.',
    'Second point about the date.',
    'Third point about the team.',
  ]);
  assert.deepEqual(bulletsOnly.todos, []);

  // No action items and no text: a title still gives a summary line.
  const titleOnly = extractMeetingSummaryAndTodos('', 'Empty meeting');
  assert.deepEqual(titleOnly.summary, ['Empty meeting']);
  assert.deepEqual(titleOnly.todos, []);
  assert.equal(titleOnly.wordCount, 0);
  assert.equal(extractMeetingSummaryAndTodos(null).summary.length, 0);

  const note = buildMeetingNote(
    { title: '  Short sync  ', transcript: 'We met briefly. TODO: Call the client.' },
    new Date('2027-01-01T10:00:00.000Z'),
  );
  assert.equal(note.title, 'Short sync');
  assert.equal(note.createdAt, '2027-01-01T10:00:00.000Z');
  assert.deepEqual(note.todos, ['Call the client.']);
  assert.equal(note.language, 'en');
  assert.equal(typeof note.id, 'string');
  assert.ok(note.id.length >= 8);
});

test('finalizeMeetingAudioCleanup deletes a real temp file and confirms it is gone', async () => {
  const { finalizeMeetingAudioCleanup, cleanupMeetingAudioDirectory } = await import(moduleUrl);
  const temp = await tempDir();
  try {
    const audioPath = path.join(temp.dir, 'meeting-audio.webm');
    await fs.promises.writeFile(audioPath, 'temporary audio bytes');
    assert.equal(fs.existsSync(audioPath), true);

    const result = await finalizeMeetingAudioCleanup(audioPath);
    assert.equal(result.deleted, true);
    assert.equal(fs.existsSync(audioPath), false, 'the audio file must be gone');

    // A file that is already gone is clean too.
    const again = await finalizeMeetingAudioCleanup(audioPath);
    assert.equal(again.deleted, true);

    // Bad input never throws and reports that nothing was deleted.
    for (const bad of [null, undefined, '', '   ', 42, {}]) {
      const answer = await finalizeMeetingAudioCleanup(bad);
      assert.equal(answer.deleted, false, `expected false for ${JSON.stringify(bad)}`);
      assert.equal(typeof answer.message, 'string');
    }

    // The folder cleanup deletes every temp audio file that is there.
    const folder = path.join(temp.dir, 'meeting-audio');
    await fs.promises.mkdir(folder, { recursive: true });
    await fs.promises.writeFile(path.join(folder, 'one.webm'), 'a');
    await fs.promises.writeFile(path.join(folder, 'two.webm'), 'b');
    const cleanup = await cleanupMeetingAudioDirectory(folder);
    assert.equal(cleanup.deleted, 2);
    assert.deepEqual(await fs.promises.readdir(folder), []);
  } finally {
    await temp.cleanup();
  }
});

test('loadMeetingNotes and saveMeetingNotes are atomic, capped and never store audio', async () => {
  const { loadMeetingNotes, saveMeetingNotes, buildMeetingNote, MAX_MEETING_NOTES } = await import(
    moduleUrl
  );
  const temp = await tempDir();
  try {
    const file = path.join(temp.dir, 'nested', 'meeting-notes.json');
    assert.deepEqual(await loadMeetingNotes(file), [], 'a missing file loads as an empty list');
    assert.deepEqual(await loadMeetingNotes(''), []);

    const note = buildMeetingNote(
      { title: 'Budget talk', transcript: 'We talked about the budget. TODO: Send the numbers.' },
      new Date('2027-01-01T11:00:00.000Z'),
    );
    const saved = await saveMeetingNotes(file, [
      {
        ...note,
        audioPath: 'C:\\Users\\owner\\temp\\meeting.webm',
        audioBytes: Buffer.from('audio bytes here'),
        audioFile: 'meeting.webm',
        secret: 'should not be stored',
      },
    ]);
    assert.equal(saved.length, 1);
    assert.deepEqual(Object.keys(saved[0]).sort(), [
      'createdAt',
      'id',
      'language',
      'summary',
      'title',
      'todos',
      'transcript',
      'wordCount',
    ]);

    const raw = await fs.promises.readFile(file, 'utf8');
    assert.equal(raw.includes('audio'), false, 'no audio field or path may be saved');
    assert.equal(raw.includes('should not be stored'), false);
    assert.equal(
      raw.includes(note.transcript),
      true,
      'the transcript must be kept',
    );

    const loaded = await loadMeetingNotes(file);
    assert.deepEqual(loaded, saved);

    // No temp file stays behind after the atomic rename.
    const files = await fs.promises.readdir(path.dirname(file));
    assert.deepEqual(files, ['meeting-notes.json']);

    // A broken file loads as an empty list instead of throwing.
    await fs.promises.writeFile(file, '{not json');
    assert.deepEqual(await loadMeetingNotes(file), []);

    // The store is capped at MAX_MEETING_NOTES.
    const many = Array.from({ length: MAX_MEETING_NOTES + 30 }, (_, index) =>
      buildMeetingNote({
        title: `Note ${index}`,
        transcript: `Meeting number ${index}. TODO: Follow up ${index}.`,
      }),
    );
    const capped = await saveMeetingNotes(file, many);
    assert.equal(capped.length, MAX_MEETING_NOTES);
    assert.equal(capped[0].title, 'Note 0');
    assert.equal(capped.at(-1).title, `Note ${MAX_MEETING_NOTES - 1}`);
    const reloaded = await loadMeetingNotes(file);
    assert.equal(reloaded.length, MAX_MEETING_NOTES);
    assert.equal(reloaded[0].id, many[0].id);

    await assert.rejects(() => saveMeetingNotes('', []));
  } finally {
    await temp.cleanup();
  }
});

test('shouldSwitchToBackupModel accepts 429, rate limit, 5-hour, usage and quota errors and refuses auth and 400', async () => {
  const { shouldSwitchToBackupModel } = await import(moduleUrl);
  const allowed = [
    'HTTP 429 Too Many Requests',
    'Request failed: 429',
    'rate limit exceeded',
    'Rate limited by the provider',
    'You have reached your 5-hour limit',
    '5 hour window used up',
    'usage limit reached',
    'quota exceeded',
    'Quota exhausted for this model',
    'Too Many Requests',
    'RESOURCE_EXHAUSTED: try again later',
    'insufficient_quota',
    new Error('HTTP 429 Too Many Requests'),
    { status: 429, message: 'slow down' },
    { statusCode: 402, message: 'Payment Required' },
  ];
  for (const error of allowed) {
    assert.equal(
      shouldSwitchToBackupModel(error),
      true,
      `expected backup model for ${JSON.stringify(error)}`,
    );
  }

  const refused = [
    'HTTP 401 Unauthorized',
    'authentication_error: invalid x-api-key',
    'invalid_api_key',
    'HTTP 400 Bad Request',
    'Bad request: missing field',
    'HTTP 403 Forbidden',
    'context length exceeded',
    'This request is too large for the context window',
    'request too large',
    'The request was aborted',
    'aborted',
    '',
    '   ',
    null,
    undefined,
    400,
    { status: 401, message: 'Unauthorized' },
    new Error('HTTP 401 Unauthorized'),
  ];
  for (const error of refused) {
    assert.equal(
      shouldSwitchToBackupModel(error),
      false,
      `expected no backup model for ${JSON.stringify(error)}`,
    );
  }
});

test('resolveDownloadFilename keeps Content-Disposition, suggested names, URL names and right extensions', async () => {
  const { resolveDownloadFilename } = await import(moduleUrl);

  assert.equal(
    resolveDownloadFilename({
      contentDisposition: 'attachment; filename="quarter report.csv"',
    }),
    'quarter report.csv',
  );
  assert.equal(
    resolveDownloadFilename({
      contentDisposition:
        "attachment; filename*=UTF-8''%D9%81%D8%A7%DA%A9%D8%AA%D9%88%D8%B1%20%D8%AF%DB%8C.pdf",
      suggestedFilename: 'ignored.pdf',
      url: 'https://example.test/ignored',
    }),
    'فاکتور دی.pdf',
  );
  assert.equal(
    resolveDownloadFilename({ contentDisposition: 'inline; filename=notes', mimeType: 'text/plain' }),
    'notes.txt',
  );
  assert.equal(
    resolveDownloadFilename({ suggestedFilename: 'download', mimeType: 'application/pdf' }),
    'download.pdf',
  );
  assert.equal(
    resolveDownloadFilename({ suggestedFilename: 'budget', mimeType: 'application/pdf' }),
    'budget.pdf',
  );
  assert.equal(
    resolveDownloadFilename({ suggestedFilename: 'report.pdf', mimeType: 'application/pdf' }),
    'report.pdf',
    'an existing extension must not be doubled',
  );
  assert.equal(
    resolveDownloadFilename({
      suggestedFilename: 'download',
      url: 'https://example.test/files/q4%20report?download=1#top',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    'q4 report.xlsx',
  );
  assert.equal(
    resolveDownloadFilename({ url: 'https://example.test/files/photo', mimeType: 'image/png' }),
    'photo.png',
  );
  assert.equal(
    resolveDownloadFilename({ url: 'https://example.test/files/clip', mimeType: 'video/mp4' }),
    'clip.mp4',
  );
  assert.equal(
    resolveDownloadFilename({ url: 'https://example.test/files/data', mimeType: 'application/zip' }),
    'data.zip',
  );
  assert.equal(
    resolveDownloadFilename({ url: 'https://example.test/files/photo', mimeType: 'image/jpeg' }),
    'photo.jpg',
  );
  assert.equal(
    resolveDownloadFilename({
      url: 'https://example.test/files/letter',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    }),
    'letter.docx',
  );
  assert.equal(
    resolveDownloadFilename({ mimeType: 'application/pdf' }),
    'download.pdf',
    'with no name at all the type still gives an extension',
  );

  // Path traversal and unsafe characters are removed or replaced.
  assert.equal(
    resolveDownloadFilename({ suggestedFilename: '..\\..\\evil.exe' }),
    'evil.exe',
  );
  assert.equal(
    resolveDownloadFilename({ suggestedFilename: '../../etc/passwd' }),
    'passwd',
  );
  assert.equal(
    resolveDownloadFilename({ suggestedFilename: 'C:\\temp\\file:name.pdf' }),
    'file-name.pdf',
  );
  assert.equal(
    resolveDownloadFilename({ suggestedFilename: 'bad\u0000name\u001f.txt', mimeType: 'text/plain' }),
    'badname.txt',
  );
  for (const unsafe of [
    resolveDownloadFilename({ suggestedFilename: '../../evil.exe' }),
    resolveDownloadFilename({ suggestedFilename: 'a/b\\c:d.png', mimeType: 'image/png' }),
  ]) {
    assert.equal(unsafe.includes('..'), false, `${unsafe} must not contain ..`);
    assert.equal(/[/\\:\u0000-\u001f\u007f]/.test(unsafe), false, `${unsafe} must be a plain name`);
  }
});

test('patch 48 wires meeting notes IPC, preload, bridge and Library panel with isEngine guards', () => {
  assert.equal(fs.existsSync(patchFile), true, 'patch 48 must exist');
  const patchText = fs.readFileSync(patchFile, 'utf8');
  for (const needed of [
    'desktop/main/main.mjs',
    'desktop/preload/engine.cjs',
    'src/web/lib/myagent-desktop.ts',
    'src/web/pages/library.tsx',
    'src/web/components/meeting-notes.tsx',
    'src/web/components/meeting-notes.css',
    'src/providers/pi/fallback.ts',
    'src/providers/pi/traces.ts',
    'src/providers/agent-browser/downloads.ts',
    'src/providers/agent-browser/index.ts',
    'myagent:meetings:list',
    'myagent:meetings:save',
    'myagent:meetings:delete',
    'isEngine(event)',
    'buildMeetingNote',
    'saveMeetingNotes',
    'loadMeetingNotes',
    'cleanupMeetingAudioDirectory',
    'shouldSwitchToBackupModel',
    'resolveDownloadFilename',
    'I told the others',
    'Meeting notes',
  ]) {
    assert.ok(patchText.includes(needed), `patch 48 is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(patchText), false, 'patch 48 must have no TODO');
  const addedGuard = patchText.split('\n').filter((line) => line.startsWith('+'));
  assert.ok(
    addedGuard.filter((line) =>
      line.includes("if (!isEngine(event)) throw new Error('This action is unavailable.');"),
    ).length >= 3,
    'all three meetings handlers must check isEngine(event)',
  );
  assert.match(patchText, /new file mode 100644[\s\S]*src\/web\/components\/meeting-notes\.tsx/);
  assert.match(patchText, /new file mode 100644[\s\S]*src\/web\/components\/meeting-notes\.css/);

  const main = read('desktop/main/main.mjs');
  assert.match(
    main,
    /import \{\n  buildMeetingNote,\n  cleanupMeetingAudioDirectory,\n  loadMeetingNotes,\n  MAX_MEETING_NOTES,\n  MEETING_NOTICE_TEXT,\n  saveMeetingNotes,\n\} from '\.\/myagent\/meeting-notes\.mjs';/,
  );
  assert.match(main, /function meetingNotesPath\(\) \{\n  return join\(app\.getPath\('userData'\), 'meeting-notes\.json'\);\n\}/);
  assert.match(main, /async function cleanupMeetingAudioFilesNow\(\) \{/);
  for (const channel of ['list', 'save', 'delete']) {
    assert.match(
      main,
      new RegExp(
        `ipcMain\\.handle\\('myagent:meetings:${channel}', async \\(event(?:, payload|, id)?\\) => \\{\\n\\s+if \\(!isEngine\\(event\\)\\) throw new Error\\('This action is unavailable\\.'\\);`,
      ),
    );
  }
  const start = main.indexOf("ipcMain.handle('myagent:meetings:list'");
  const end = main.indexOf("ipcMain.handle('myagent:quickbar:status'");
  assert.ok(start > 0 && end > start, 'meetings handlers must exist before the quick bar');
  const handlers = main.slice(start, end);
  assert.match(handlers, /loadMeetingNotes\(meetingNotesPath\(\)\)/);
  assert.match(handlers, /payload\.acknowledgedNotice !== true/);
  assert.match(handlers, /buildMeetingNote\(/);
  assert.match(handlers, /saveMeetingNotes\(meetingNotesPath\(\), \[note, \.\.\.existing\]\)/);
  assert.match(handlers, /cleanupMeetingAudioFilesNow\(\)/);
  assert.match(handlers, /existing\.filter\(\(note\) => note\.id !== id\.trim\(\)\)/);
  assert.equal(handlers.includes('audioPath'), false, 'no audio path crosses IPC');

  const preload = read('desktop/preload/engine.cjs');
  assert.match(
    preload,
    /meetings: \{\n    list: \(\) => invoke\('myagent:meetings:list'\),\n    save: \(payload\) => invoke\('myagent:meetings:save', payload\),\n    deleteNote: \(id\) => invoke\('myagent:meetings:delete', id\),\n  \},/,
  );

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'meetings?: {',
    'list(): Promise<MyAgentMeetingsAnswer>;',
    'save(payload: {',
    'acknowledgedNotice: boolean;',
    'deleteNote(id: string): Promise<MyAgentMeetingsAnswer>;',
    'export type MyAgentMeetingNote',
    'export type MyAgentMeetingsAnswer',
    'export async function myAgentMeetingsList',
    'export async function myAgentMeetingsSave',
    'export async function myAgentMeetingsDelete',
  ]) {
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }
  assert.equal(bridge.includes('myagent:meetings:'), false, 'the renderer bridge must not name IPC channels');

  const library = read('src/web/pages/library.tsx');
  assert.match(library, /import \{ MeetingNotes \} from '\.\.\/components\/meeting-notes';/);
  assert.ok(library.includes('<MeetingNotes />'), 'Library must mount the Meeting notes panel');
  assert.ok(
    library.split('<MeetingNotes />').length >= 3,
    'the panel must show in every Library segment',
  );

  const component = read('src/web/components/meeting-notes.tsx');
  for (const needed of [
    'Meeting notes',
    'Before recording, let everyone in the meeting know you are taking notes. The audio is deleted right after the notes are made.',
    'I told the others',
    'Start recording',
    'Stop recording',
    'Recording…',
    'role="status"',
    'aria-live="polite"',
    'aria-expanded',
    'dir="auto"',
    'Transcript',
    'Make notes',
    'Summary',
    'To-dos',
    'Delete',
    'myAgentMeetingsList',
    'myAgentMeetingsSave',
    'myAgentMeetingsDelete',
    'acknowledgedNotice: true',
    'maxLength',
  ]) {
    assert.ok(component.includes(needed), `meeting notes component is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(component), false, 'the component must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(component), false, 'the component must not say old names');
  assert.equal(component.includes('myagent:meetings:'), false, 'the component must not name IPC channels');
  assert.equal(component.includes('authToken') || component.includes('engineOrigin'), false);

  const css = read('src/web/components/meeting-notes.css');
  assert.match(css, /\.mt-panel/);
  assert.match(css, /--color-bg-raised/);
  assert.match(css, /--color-text-secondary/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /@media \(max-width: 640px\)/);
  assert.match(css, /prefers-reduced-motion/);

  const moduleText = fs.readFileSync(modulePath, 'utf8');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(moduleText), false, 'the module must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(moduleText), false, 'the module must not carry old names');
  assert.equal(moduleText.includes('authToken') || moduleText.includes('engineOrigin'), false);
  assert.equal(
    /from ['"]electron['"]/.test(moduleText),
    false,
    'the meeting notes module must not import Electron',
  );
  for (const exported of [
    "export const MEETING_NOTICE_TEXT =",
    'export const MAX_MEETING_NOTES = 100;',
    'export function extractMeetingSummaryAndTodos',
    'export async function finalizeMeetingAudioCleanup',
    'export async function cleanupMeetingAudioDirectory',
    'export function buildMeetingNote',
    'export async function loadMeetingNotes',
    'export async function saveMeetingNotes',
    'export function shouldSwitchToBackupModel',
    'export function resolveDownloadFilename',
  ]) {
    assert.ok(moduleText.includes(exported), `meeting notes module is missing: ${exported}`);
  }

  const check = fs.readFileSync(path.join(appRoot, 'check.mjs'), 'utf8');
  const partsBlock = check.slice(
    check.indexOf('const myagentParts = ['),
    check.indexOf('for (const part of myagentParts)'),
  );
  assert.match(partsBlock, /'meeting-notes\.mjs'/, 'check.mjs must require meeting-notes.mjs');
  const prepared = path.join(nodDir(), 'desktop', 'main', 'myagent', 'meeting-notes.mjs');
  assert.equal(fs.existsSync(prepared), true, 'meeting-notes.mjs must be copied into the prepared main process');
  assert.equal(/\\bTODO\\b|\\bFIXME\\b/.test(fs.readFileSync(prepared, 'utf8')), false);
});

test('patch 48 fixes backup model fallback (#2557) and browser download names (#2594) in the prepared tree', () => {
  const fallback = read('src/providers/pi/fallback.ts');
  assert.match(fallback, /export function shouldSwitchToBackupModel\(error: string \| undefined\): boolean \{/);
  for (const needed of [
    'HTTP\\s*429',
    'rate[\\s_-]?limit',
    'too many requests',
    '5[\\s-]?hour',
    'usage[\\s_-]?limit',
    'quota[\\s_-]?',
    'insufficient[_\\s-]?quota',
  ]) {
    assert.ok(fallback.includes(needed), `backup model pattern is missing: ${needed}`);
  }
  assert.match(
    fallback,
    /export function failedBeforeAnswer\(message: AssistantMessage, phase: string \| undefined\) \{\n  return \(\n    message\.stopReason === 'error' &&\n    \(shouldSwitchToBackupModel\(message\.errorMessage\) \|\|/,
  );
  assert.match(
    fallback,
    /\(shouldSwitchToBackupModel\(message\.errorMessage\) \|\|\n      !isRetryableAssistantError\(message\) \|\|\n      !options\.retrying\(\)\)/,
  );
  assert.match(fallback, /backupNeverPattern[\s\S]*invalid\[_\\s-\]\?api/);
  const traces = read('src/providers/pi/traces.ts');
  assert.ok(traces.includes('|5[\\s-]?hour/i.test(error))'));

  const downloads = read('src/providers/agent-browser/downloads.ts');
  assert.match(
    downloads,
    /export function resolveDownloadFilename\(\n  input: \{\n    suggestedFilename\?: string;\n    contentDisposition\?: string;\n    url\?: string;\n    mimeType\?: string;\n  \} = \{\},\n\): string \{/,
  );
  for (const extension of [
    'application/pdf',
    'image/png',
    'image/jpeg',
    '.xlsx',
    '.docx',
    'text/csv',
    '.zip',
    'video/mp4',
    'text/plain',
  ]) {
    assert.ok(downloads.includes(extension), `download extension map is missing: ${extension}`);
  }
  assert.match(downloads, /source: \{ contentDisposition\?: string; url\?: string \} = \{\},/);
  assert.match(downloads, /resolveDownloadFilename\(\{\n        contentDisposition: source\.contentDisposition,\n        url: source\.url,\n        mimeType: type,\n      \}\)/);
  assert.match(downloads, /return downloadFile\(bytes, name \?\? file\);/);
  assert.ok(downloads.includes("contentDisposition: response.headers.get('content-disposition') || ''"));

  const browser = read('src/providers/agent-browser/index.ts');
  assert.match(
    browser,
    /contentDisposition: z\.string\(\)\.optional\(\),/,
  );
  assert.match(
    browser,
    /return downloadFile\(bytes, input\.name, fetched\.mimeType, \{\n            contentDisposition: fetched\.contentDisposition,\n            url,\n          \}\);/,
  );
});
