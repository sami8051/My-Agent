import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  OFFLINE_SHARES_LIMIT,
  PENDING_SHARES_KEY,
  SHARE_FILES_LIMIT,
  SHARE_MAX_FILE_BYTES,
  SHARE_RECEIVED_EVENT,
  canSendShare,
  composeShareMessage,
  enqueueOfflineShare,
  getActiveShare,
  normalizeIncomingShare,
  parseQueuedShares,
  queuedShareFromIncoming,
  removeOfflineShare,
  setActiveShare,
  sharedFileUpload,
  type IncomingSharePayload,
  type QueuedShareItem,
  type SharedFileItem,
} from '../src/lib/share-target.ts';

const root = new URL('..', import.meta.url);
const read = (rel: string) => fs.readFileSync(new URL(rel, root), 'utf8');

function makeFile(index: number, overrides: Partial<SharedFileItem> = {}): SharedFileItem {
  return {
    uri: `file:///cache/shared-inbox/${index}_photo.jpg`,
    name: `photo-${index}.jpg`,
    mimeType: 'image/jpeg',
    size: 1200 + index,
    ...overrides,
  };
}

function makeQueued(id: string, overrides: Partial<QueuedShareItem> = {}): QueuedShareItem {
  return {
    id,
    targetBotId: null,
    targetName: 'My Agent',
    note: '',
    text: `shared ${id}`,
    files: [],
    createdAt: '2027-01-01T00:00:00.000Z',
    status: 'waiting',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Constants match the native limits
// ---------------------------------------------------------------------------

test('share constants: 20 files, 90 MB, pending key and event name', () => {
  assert.equal(SHARE_FILES_LIMIT, 20);
  assert.equal(SHARE_MAX_FILE_BYTES, 90 * 1024 * 1024);
  assert.equal(PENDING_SHARES_KEY, 'myagent.pendingShares.v1');
  assert.equal(SHARE_RECEIVED_EVENT, 'MyAgentShareReceived');
  assert.equal(OFFLINE_SHARES_LIMIT, 20);
});

// ---------------------------------------------------------------------------
// 2. normalizeIncomingShare
// ---------------------------------------------------------------------------

test('normalizeIncomingShare trims text and subject, keeps valid fields and files', () => {
  const share = normalizeIncomingShare({
    id: 'abc',
    subject: '  Hello  ',
    text: '  Read this link  ',
    receivedAt: '2027-01-01T10:00:00.000Z',
    files: [
      { uri: 'file:///cache/shared-inbox/a_photo.jpg', name: ' photo.jpg ', mimeType: 'image/jpeg', size: 4096 },
      { uri: '', name: 'empty', mimeType: 'text/plain', size: 1 },
      { name: 'no-uri', size: 10 },
      'not-an-object',
      null,
      { uri: 'file:///cache/shared-inbox/b.pdf', mimeType: '', size: -5 },
    ],
  });
  assert.ok(share);
  assert.equal(share.id, 'abc');
  assert.equal(share.subject, 'Hello');
  assert.equal(share.text, 'Read this link');
  assert.equal(share.receivedAt, '2027-01-01T10:00:00.000Z');
  assert.equal(share.files.length, 2);
  assert.deepEqual(share.files[0], {
    uri: 'file:///cache/shared-inbox/a_photo.jpg',
    name: 'photo.jpg',
    mimeType: 'image/jpeg',
    size: 4096,
  });
  assert.deepEqual(share.files[1], {
    uri: 'file:///cache/shared-inbox/b.pdf',
    name: 'File',
    mimeType: 'application/octet-stream',
    size: 0,
  });
});

test('normalizeIncomingShare returns null for an empty share', () => {
  assert.equal(normalizeIncomingShare(null), null);
  assert.equal(normalizeIncomingShare(undefined), null);
  assert.equal(normalizeIncomingShare('text'), null);
  assert.equal(normalizeIncomingShare({}), null);
  assert.equal(normalizeIncomingShare({ subject: 'only subject' }), null);
  assert.equal(normalizeIncomingShare({ text: '   ', files: [] }), null);
  assert.equal(normalizeIncomingShare({ files: [{ uri: '' }] }), null);
});

test('normalizeIncomingShare generates an id and receivedAt when missing and accepts files only', () => {
  const share = normalizeIncomingShare({ files: [makeFile(1)] });
  assert.ok(share);
  assert.ok(share.id.length > 0);
  assert.ok(!Number.isNaN(Date.parse(share.receivedAt)));
  assert.equal(share.text, undefined);
  assert.equal(share.subject, undefined);
  assert.equal(share.files.length, 1);
});

test('normalizeIncomingShare caps files at 20 and reports the extra ones as skipped', () => {
  const rawFiles = Array.from({ length: 25 }, (_, index) => makeFile(index));
  const share = normalizeIncomingShare({ text: 'many', files: rawFiles, skippedCount: 2 });
  assert.ok(share);
  assert.equal(share.files.length, 20);
  assert.equal(share.skippedCount, 2 + 5);
  assert.equal(share.files[0]?.name, 'photo-0.jpg');
  assert.equal(share.files[19]?.name, 'photo-19.jpg');
});

test('normalizeIncomingShare caps very long text at 100000 characters', () => {
  const share = normalizeIncomingShare({ text: 'a'.repeat(120_000) });
  assert.ok(share);
  assert.equal(share.text?.length, 100_000);
});

// ---------------------------------------------------------------------------
// 3. composeShareMessage
// ---------------------------------------------------------------------------

test('composeShareMessage combines note before subject and text without duplicates', () => {
  assert.equal(composeShareMessage({ text: '  See this  ', note: '  Look  ' }), 'Look\n\nSee this');
  assert.equal(composeShareMessage({ subject: 'Title', text: 'Body' }), 'Title\n\nBody');
  assert.equal(
    composeShareMessage({ subject: 'Title', text: 'Body', note: 'Note' }),
    'Note\n\nTitle\n\nBody',
  );
  assert.equal(composeShareMessage({ subject: 'Title', text: 'The Title appears here' }), 'The Title appears here');
  assert.equal(composeShareMessage({ subject: 'Title', text: 'title appears lower' }), 'title appears lower');
  assert.equal(composeShareMessage({ subject: 'Title only' }), 'Title only');
  assert.equal(composeShareMessage({ note: 'Only note' }), 'Only note');
  assert.equal(composeShareMessage({ note: '   ', text: '  ', subject: '' }), '');
  assert.equal(composeShareMessage({}), '');
});

// ---------------------------------------------------------------------------
// 4. canSendShare — nothing goes out without an explicit tap
// ---------------------------------------------------------------------------

test('canSendShare refuses without an explicit tap, even with content', () => {
  assert.equal(canSendShare({ text: 'hello', confirmedByTap: false }), false);
  assert.equal(canSendShare({ text: 'hello' }), false);
  assert.equal(canSendShare({ files: [makeFile(1)] }), false);
  assert.equal(canSendShare({ text: 'hello', note: 'n', confirmedByTap: undefined }), false);
  assert.equal(canSendShare(null), false);
  assert.equal(canSendShare({ text: 'hello', confirmedByTap: 'yes' as never }), false);
});

test('canSendShare requires content and a tap', () => {
  assert.equal(canSendShare({ text: 'hello', confirmedByTap: true }), true);
  assert.equal(canSendShare({ note: 'only a note', confirmedByTap: true }), true);
  assert.equal(canSendShare({ files: [makeFile(1)], confirmedByTap: true }), true);
  assert.equal(canSendShare({ text: 'hello', files: [makeFile(1)], confirmedByTap: true }), true);
  assert.equal(canSendShare({ text: '   ', note: '  ', files: [], confirmedByTap: true }), false);
  assert.equal(canSendShare({ confirmedByTap: true }), false);
  assert.equal(canSendShare({ subject: '   ', files: [], confirmedByTap: true }), false);
});

// ---------------------------------------------------------------------------
// 5. Offline queue helpers
// ---------------------------------------------------------------------------

test('enqueueOfflineShare deduplicates by id and keeps the newest copy', () => {
  const first = makeQueued('one', { text: 'first' });
  const second = makeQueued('two');
  let list = enqueueOfflineShare([], first);
  list = enqueueOfflineShare(list, second);
  assert.deepEqual(list.map((item) => item.id), ['one', 'two']);
  list = enqueueOfflineShare(list, makeQueued('one', { text: 'replaced' }));
  assert.deepEqual(list.map((item) => item.id), ['two', 'one']);
  assert.equal(list[1]?.text, 'replaced');
});

test('enqueueOfflineShare keeps at most 20 queued shares', () => {
  let list: QueuedShareItem[] = [];
  for (let index = 0; index < 25; index += 1) {
    list = enqueueOfflineShare(list, makeQueued(`id-${index}`));
  }
  assert.equal(list.length, OFFLINE_SHARES_LIMIT);
  assert.equal(list[0]?.id, 'id-5');
  assert.equal(list[19]?.id, 'id-24');
});

test('removeOfflineShare removes only the given id', () => {
  const list = [makeQueued('a'), makeQueued('b'), makeQueued('c')];
  assert.deepEqual(removeOfflineShare(list, 'b').map((item) => item.id), ['a', 'c']);
  assert.deepEqual(removeOfflineShare(list, 'missing').map((item) => item.id), ['a', 'b', 'c']);
});

test('queuedShareFromIncoming composes text and copies files', () => {
  const share: IncomingSharePayload = {
    id: 'share-1',
    subject: 'Title',
    text: 'Body',
    files: [makeFile(1)],
    receivedAt: '2027-01-01T10:00:00.000Z',
  };
  const item = queuedShareFromIncoming(share, {
    targetBotId: 'bot-7',
    targetName: 'Research',
    note: 'Read later',
    createdAt: '2027-01-01T11:00:00.000Z',
  });
  assert.equal(item.id, 'share-1');
  assert.equal(item.targetBotId, 'bot-7');
  assert.equal(item.targetName, 'Research');
  assert.equal(item.note, 'Read later');
  assert.equal(item.text, 'Read later\n\nTitle\n\nBody');
  assert.equal(item.status, 'waiting');
  assert.equal(item.files.length, 1);
  assert.notEqual(item.files[0], share.files[0]);
  assert.deepEqual(item.files[0], share.files[0]);
  assert.equal(item.createdAt, '2027-01-01T11:00:00.000Z');

  const failed = queuedShareFromIncoming(share, {
    targetBotId: null,
    targetName: '',
    status: 'failed',
    error: 'Upload failed',
  });
  assert.equal(failed.targetName, 'My Agent');
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error, 'Upload failed');
});

test('parseQueuedShares reads saved entries defensively', () => {
  assert.deepEqual(parseQueuedShares(null), []);
  assert.deepEqual(parseQueuedShares(''), []);
  assert.deepEqual(parseQueuedShares('not json'), []);
  assert.deepEqual(parseQueuedShares('{"a":1}'), []);
  const saved = JSON.stringify([
    makeQueued('keep', { files: [makeFile(1)], status: 'failed', error: 'Offline' }),
    { id: '' },
    { id: 'bad', status: 'other', files: 'nope', createdAt: 7 },
    'nope',
  ]);
  const parsed = parseQueuedShares(saved);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.id, 'keep');
  assert.equal(parsed[0]?.status, 'failed');
  assert.equal(parsed[0]?.error, 'Offline');
  assert.equal(parsed[0]?.files.length, 1);
  assert.equal(parsed[1]?.id, 'bad');
  assert.equal(parsed[1]?.status, 'waiting');
  assert.deepEqual(parsed[1]?.files, []);
  assert.ok(parsed[1]?.createdAt);
});

test('sharedFileUpload maps a shared file to the upload shape', () => {
  assert.deepEqual(sharedFileUpload(makeFile(3, { name: 'a b.pdf', mimeType: 'application/pdf' })), {
    uri: 'file:///cache/shared-inbox/3_photo.jpg',
    name: 'a b.pdf',
    type: 'application/pdf',
  });
  assert.deepEqual(sharedFileUpload({ uri: 'file:///x', name: '', mimeType: '', size: 0 }), {
    uri: 'file:///x',
    name: 'file',
    type: 'application/octet-stream',
  });
});

test('active share slot holds and clears one payload', () => {
  const payload: IncomingSharePayload = {
    id: 'slot-1',
    text: 'hi',
    files: [],
    receivedAt: '2027-01-01T00:00:00.000Z',
  };
  setActiveShare(payload);
  assert.deepEqual(getActiveShare(), payload);
  setActiveShare(null);
  assert.equal(getActiveShare(), null);
});

// ---------------------------------------------------------------------------
// 6. Native Android share target — manifest and Kotlin sources
// ---------------------------------------------------------------------------

test('AndroidManifest adds SEND and SEND_MULTIPLE filters to MainActivity and keeps security removals', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  const start = manifest.indexOf('<activity android:name=".MainActivity"');
  assert.ok(start >= 0, 'MainActivity is declared');
  const end = manifest.indexOf('</activity>', start);
  assert.ok(end > start);
  const activity = manifest.slice(start, end);

  assert.ok(activity.includes('<action android:name="android.intent.action.SEND"/>'));
  assert.ok(activity.includes('<action android:name="android.intent.action.SEND_MULTIPLE"/>'));
  assert.equal((activity.match(/<intent-filter>/g) ?? []).length >= 4, true);
  assert.equal((activity.match(/<action android:name="android.intent.action.SEND"\/>/g) ?? []).length, 1);
  assert.equal((activity.match(/<action android:name="android.intent.action.SEND_MULTIPLE"\/>/g) ?? []).length, 1);

  for (const filter of activity.split('<intent-filter>').slice(1)) {
    const block = filter.slice(0, filter.indexOf('</intent-filter>'));
    if (block.includes('android.intent.action.SEND') || block.includes('android.intent.action.SEND_MULTIPLE')) {
      assert.ok(block.includes('android.intent.category.DEFAULT'), 'share filter keeps CATEGORY_DEFAULT');
    }
  }
  const sendMultipleStart = activity.indexOf('android.intent.action.SEND_MULTIPLE');
  const sendMultipleBlock = activity.slice(sendMultipleStart, activity.indexOf('</intent-filter>', sendMultipleStart));
  for (const mime of ['image/*', 'video/*', 'audio/*', 'application/pdf', '*/*']) {
    assert.ok(sendMultipleBlock.includes(`android:mimeType="${mime}"`), `SEND_MULTIPLE accepts ${mime}`);
  }
  const sendSingleStart = activity.indexOf('android.intent.action.SEND"');
  const sendSingleBlock = activity.slice(sendSingleStart, activity.indexOf('</intent-filter>', sendSingleStart));
  for (const mime of ['text/*', 'image/*', 'video/*', 'audio/*', 'application/pdf', '*/*']) {
    assert.ok(sendSingleBlock.includes(`android:mimeType="${mime}"`), `SEND accepts ${mime}`);
  }

  // Existing security removals and launcher filter stay intact.
  assert.equal((manifest.match(/tools:node="remove"/g) ?? []).length >= 10, true);
  assert.ok(manifest.includes('android.intent.action.MAIN'));
  assert.ok(manifest.includes('android.intent.action.VIEW'));
});

test('ShareIntentModule enforces caps, API-safe parcelables, canonical inbox guard and no logging', () => {
  const module = read('android/app/src/main/java/app/myagent/mobile/ShareIntentModule.kt');
  assert.ok(module.includes('private const val MAX_FILES = 20'));
  assert.ok(module.includes('private const val MAX_FILE_BYTES = 90L * 1024L * 1024L'));
  assert.ok(module.includes('private const val MAX_TEXT_CHARS = 100_000'));
  assert.ok(module.includes('"shared-inbox"'));
  assert.ok(module.includes('"MyAgentShareReceived"'));
  assert.ok(module.includes('DeviceEventManagerModule.RCTDeviceEventEmitter'));

  // Bounded copy: stops at the byte cap and deletes the partial file.
  assert.ok(module.includes('total > MAX_FILE_BYTES'));
  assert.ok(module.includes('oversized = true'));
  assert.ok(module.includes('destination.delete()'));

  // 20-file cap and skipped count.
  assert.ok(module.includes('uris.take(MAX_FILES)'));
  assert.ok(module.includes('extraSkipped'));

  // API 33+ and pre-33 safe parsing, no deprecated-only crash path.
  assert.ok(module.includes('Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU'));
  assert.ok(module.includes('getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)'));
  assert.ok(module.includes('getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)'));
  assert.ok(module.includes('@Suppress("DEPRECATION")'));

  // Canonical path guard on clearSharedFiles.
  assert.ok(module.includes('@ReactMethod\n  fun clearSharedFiles'));
  assert.ok(module.includes('.canonicalFile'));
  assert.ok(module.includes('canonical.path.startsWith(prefix)'));
  assert.ok(module.includes('INBOX_DIR'));
  assert.ok(module.includes('fileFromUri'));
  assert.ok(module.includes('startsWith("file://"'));

  // Subject and text are read and capped, never logged.
  assert.ok(module.includes('Intent.EXTRA_SUBJECT'));
  assert.ok(module.includes('Intent.EXTRA_TEXT'));
  assert.ok(module.includes('capText'));
  assert.equal(/android\.util\.Log/.test(module), false, 'no android Log import');
  assert.equal(/\bLog\.[dveiw]\(/.test(module), false, 'no Log call');
  assert.equal(/println\s*\(/.test(module), false, 'no println');
  assert.equal(/printStackTrace/.test(module), false, 'no stack trace print');
});

test('ShareIntentPackage, MainApplication and MainActivity wire the share module', () => {
  const pkg = read('android/app/src/main/java/app/myagent/mobile/ShareIntentPackage.kt');
  assert.ok(pkg.includes('class ShareIntentPackage : ReactPackage'));
  assert.ok(pkg.includes('listOf(ShareIntentModule(reactContext))'));

  const app = read('android/app/src/main/java/app/myagent/mobile/MainApplication.kt');
  assert.ok(app.includes('add(ShareIntentPackage())'));

  const activity = read('android/app/src/main/java/app/myagent/mobile/MainActivity.kt');
  assert.ok(activity.includes('override fun onCreate'));
  assert.ok(activity.includes('ShareIntentModule.handleIntent(applicationContext, intent)'));
  assert.ok(activity.includes('override fun onNewIntent(intent: Intent)'));
  assert.ok(activity.includes('setIntent(intent)'));
  assert.equal((activity.match(/ShareIntentModule\.handleIntent\(applicationContext, intent\)/g) ?? []).length, 2);
});

// ---------------------------------------------------------------------------
// 7. Share screen and wiring
// ---------------------------------------------------------------------------

function effectBodies(source: string): string[] {
  const bodies: string[] = [];
  let index = source.indexOf('useEffect(');
  while (index !== -1) {
    let depth = 0;
    const start = index + 'useEffect'.length;
    for (let i = start; i < source.length; i += 1) {
      const char = source[i];
      if (char === '(') depth += 1;
      else if (char === ')') {
        depth -= 1;
        if (depth === 0) {
          bodies.push(source.slice(start, i + 1));
          break;
        }
      }
    }
    index = source.indexOf('useEffect(', index + 1);
  }
  return bodies;
}

test('share screen never auto-sends in useEffect and keeps KeyboardAvoider out of Sheet', () => {
  const screen = read('src/app/share.tsx');
  assert.ok(screen.includes("Share to My Agent"));
  const bodies = effectBodies(screen);
  assert.ok(bodies.length >= 1, 'has useEffect');
  for (const body of bodies) {
    assert.equal(body.includes('sendText('), false, 'no sendText in useEffect');
    assert.equal(body.includes('uploadAttachment('), false, 'no uploadAttachment in useEffect');
    assert.equal(body.includes('openChat('), false, 'no openChat in useEffect');
    assert.equal(body.includes('sendQueued('), false, 'no queued send in useEffect');
  }
  assert.equal(screen.includes('autoSend'), false);
  assert.equal(screen.includes('<Sheet'), false, 'share screen has no Sheet');
  assert.equal(
    /<Sheet[\s\S]*?KeyboardAvoider[\s\S]*?<\/Sheet>/.test(screen),
    false,
    'KeyboardAvoider is never inside Sheet',
  );
});

test('share screen exposes Send, Open in chat, preview, note, chat picker and waiting shares', () => {
  const screen = read('src/app/share.tsx');
  assert.ok(screen.includes('label="Send"'));
  assert.ok(screen.includes('label="Open in chat"'));
  assert.ok(screen.includes('label="Send now"'));
  assert.ok(screen.includes('label="Discard"'));
  assert.ok(screen.includes('placeholder="Add a note (optional)"'));
  assert.ok(screen.includes('My Agent'));
  assert.ok(screen.includes('Connect to your PC first'));
  assert.ok(screen.includes('Saved on this phone. Send it when your PC is reachable.'));
  assert.ok(screen.includes('Choose a chat'));
  assert.ok(screen.includes('Waiting shares'));
  assert.ok(screen.includes('skippedCount'));
  assert.ok(screen.includes('selectable'));
  assert.ok(screen.includes('directionStyle'));
  assert.ok(screen.includes('writingDirection'));
  assert.ok(screen.includes('canSendShare'));
  assert.ok(screen.includes('composeShareMessage'));
  assert.ok(screen.includes('uploadAttachment'));
  assert.ok(screen.includes('fillComposer'));
  assert.ok(screen.includes('openChat'));
  assert.ok(screen.includes('clearSharedFiles'));
  assert.ok(screen.includes('loadOfflineShares'));
  assert.ok(screen.includes('saveOfflineShares'));
  assert.ok(screen.includes('Image'));
});

test('_layout takes shares on boot and on events and routes to /share', () => {
  const layout = read('src/app/_layout.tsx');
  assert.ok(layout.includes('consumePendingShare'));
  assert.ok(layout.includes('subscribeShareEvents'));
  assert.ok(layout.includes('normalizeIncomingShare'));
  assert.ok(layout.includes('setActiveShare'));
  assert.ok(layout.includes('router.push(\'/share\')'));
  assert.ok(layout.includes('<ShareIntake />'));
});

// ---------------------------------------------------------------------------
// 8. Version 1.9.3 (versionCode 43)
// ---------------------------------------------------------------------------

test('version is 1.9.3 (versionCode 43) in package.json, app.json and build.gradle', () => {
  const pkg = JSON.parse(read('package.json')) as { version: string; dependencies: Record<string, string> };
  assert.equal(pkg.version, '1.9.3');
  // No new npm dependency was added for the share target.
  assert.equal('expo-intent-launcher' in pkg.dependencies, false);
  assert.equal('react-native-share' in pkg.dependencies, false);
  const appJson = JSON.parse(read('app.json')) as { expo: { version: string; android: { versionCode: number } } };
  assert.equal(appJson.expo.version, '1.9.3');
  assert.equal(appJson.expo.android.versionCode, 43);
  const gradle = read('android/app/build.gradle');
  assert.ok(gradle.includes('versionCode 43'));
  assert.ok(gradle.includes('versionName "1.9.3"'));
  for (const file of [
    'tests/phase19t.test.ts',
    'tests/phase19w.test.ts',
    'tests/phase18_trust.test.ts',
    'tests/phase18_account.test.ts',
    'tests/phase18_channels.test.ts',
    'tests/phase18_memory.test.ts',
    'tests/phase18_models.test.ts',
  ]) {
    const source = read(file);
    assert.ok(source.includes('1.9.3'), `${file} pins version 1.9.3`);
    assert.ok(source.includes('43'), `${file} pins versionCode 43`);
  }
});
