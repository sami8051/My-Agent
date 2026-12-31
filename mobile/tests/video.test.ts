import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildVideoSource,
  contentTypeForVideo,
  formatDuration,
  formatMilliseconds,
  isVideoFile,
  jobFileInMessages,
  looksLikeVideoBytes,
  nextPlaybackSpeed,
  ownServerUrl,
  preflightVideoSource,
  resolveVideoRedirect,
  saveProgressText,
  seekBy,
  urlHasKeyInAddress,
  videoErrorKind,
  videoErrorSentence,
  videoFromArtifact,
  videoMimeFromName,
  videosFromMessage,
} from '../src/lib/video.ts';
import type { Artifact, Message } from '../src/api/types.ts';

const BASE = 'http://127.0.0.1:4311';
const TOKEN = 'secret-phone-key';

function artifact(overrides: Partial<Artifact> = {}): Artifact {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'clip.mp4',
    mimeType: 'video/mp4',
    size: 1200,
    url: '/api/artifacts/11111111-1111-4111-8111-111111111111/content',
    ...overrides,
  };
}

test('a video is found by type, or by name when the type is missing or octet-stream', () => {
  assert.equal(isVideoFile('video/mp4', 'file.bin'), true);
  assert.equal(isVideoFile('video/webm', 'x'), true);
  assert.equal(isVideoFile('application/octet-stream', 'holiday.MP4'), true);
  assert.equal(isVideoFile('', 'holiday.mov'), true);
  assert.equal(isVideoFile(undefined, 'demo.webm'), true);
  assert.equal(isVideoFile('application/octet-stream', 'demo.mkv'), true);
  assert.equal(isVideoFile('application/octet-stream', 'notes.txt'), false);
  assert.equal(isVideoFile('image/png', 'fake.mp4'), false, 'an image type stays an image');
  assert.equal(isVideoFile('text/plain', 'clip.mp4'), false);
  assert.equal(videoMimeFromName('clip.MOV'), 'video/quicktime');
  assert.equal(contentTypeForVideo('video/webm', 'x'), 'webm');
  assert.equal(contentTypeForVideo('application/octet-stream', 'clip.mov'), 'mov');
});

test('the access key goes in the header only, and only to the owner server', () => {
  const source = buildVideoSource({
    baseUrl: BASE,
    token: TOKEN,
    pathOrUrl: '/api/artifacts/abc/content',
    mimeType: 'video/mp4',
    name: 'clip.mp4',
  });
  assert.ok(source);
  assert.equal(source.uri, `${BASE}/api/artifacts/abc/content`);
  assert.equal(source.headers.Authorization, `Bearer ${TOKEN}`);
  assert.equal(source.contentType, 'mp4');
  assert.equal(source.uri.includes(TOKEN), false, 'the key is never in the address');
  assert.equal(urlHasKeyInAddress(source.uri), false);
  // Another host never gets the header.
  assert.equal(ownServerUrl(BASE, 'https://evil.example.com/video.mp4'), null);
  assert.equal(buildVideoSource({ baseUrl: BASE, token: TOKEN, pathOrUrl: 'https://evil.example.com/video.mp4' }), null);
  // A redirect target on another host is blocked by the same address check.
  assert.equal(ownServerUrl(BASE, '//evil.example.com/video.mp4'), null);
  // Same host with an explicit URL is allowed.
  assert.equal(ownServerUrl(BASE, `${BASE}/api/media/x/file`), `${BASE}/api/media/x/file`);
  assert.equal(buildVideoSource({ baseUrl: BASE, token: null, pathOrUrl: '/api/artifacts/a/content' }), null);
  // A file on another server is not added to the chat row.
  const other = artifact({ url: 'https://evil.example.com/clip.mp4' });
  assert.equal(videoFromArtifact(other, { baseUrl: BASE, origin: 'Chat', botId: null }), null);
});

test('videos from a message include video attachments and own-server video links only', () => {
  const message = {
    role: 'assistant',
    text: 'Here: [clip](http://127.0.0.1:4311/files/clip.mp4). And [outside](https://evil.example.com/x.mp4)',
    attachments: [artifact()],
    createdAt: '2026-12-30T10:00:00.000Z',
  } as unknown as Message;
  const videos = videosFromMessage(message, { baseUrl: BASE, origin: 'Chat', botId: null });
  assert.equal(videos.length, 2);
  assert.equal(videos[0]!.name, 'clip.mp4');
  assert.ok(videos.every((video) => !video.url.includes('evil.example.com')));
});

test('time, seek and speed helpers', () => {
  assert.equal(formatDuration(0), '0:00');
  assert.equal(formatDuration(65), '1:05');
  assert.equal(formatDuration(3661), '1:01:01');
  assert.equal(formatMilliseconds(83000), '1:23');
  assert.equal(formatMilliseconds(null), '');
  assert.equal(seekBy(5, 10, 60), 15);
  assert.equal(seekBy(5, -10, 60), 0);
  assert.equal(seekBy(55, 10, 60), 60);
  assert.equal(seekBy(10, 10, 0), 20);
  assert.equal(nextPlaybackSpeed(1), 1.5);
  assert.equal(nextPlaybackSpeed(2), 2);
  assert.equal(nextPlaybackSpeed(1, -1), 0.5);
});

test('a file is in a message when its media URL or id is there', () => {
  const file = { id: 'f1', name: 'clip.mp4' };
  const messages: Array<Pick<Message, 'attachments' | 'text' | 'displayText'>> = [
    { attachments: [{ id: 'a1', name: 'clip.mp4', mimeType: 'video/mp4', size: 1, url: '/my-apps/api/media/f1/file' }] },
  ];
  assert.equal(jobFileInMessages(file, messages), true);
  assert.equal(jobFileInMessages({ id: 'f2' }, messages), false);
});

test('a redirect chain stays on the owner server or is refused', () => {
  assert.equal(
    resolveVideoRedirect(BASE, `${BASE}/api/artifacts/a/content`, '/api/artifacts/b/content'),
    `${BASE}/api/artifacts/b/content`,
  );
  assert.equal(
    resolveVideoRedirect(BASE, `${BASE}/api/artifacts/a/content`, `${BASE}/api/x`),
    `${BASE}/api/x`,
  );
  assert.equal(resolveVideoRedirect(BASE, `${BASE}/api/artifacts/a/content`, 'https://evil.example.com/v.mp4'), null);
  assert.equal(resolveVideoRedirect(BASE, `${BASE}/api/artifacts/a/content`, '//evil.example.com/v.mp4'), null);
});

function fakeResponse(status: number, location?: string, contentType?: string) {
  return {
    status,
    headers: {
      get: (name: string) => {
        const lower = name.toLowerCase();
        if (lower === 'location') return location ?? null;
        if (lower === 'content-type') return contentType ?? null;
        return null;
      },
    },
  };
}

test('the player checks every redirect hop and refuses a hop to another server', async () => {
  const calls: string[] = [];
  const same = await preflightVideoSource({
    baseUrl: BASE,
    token: TOKEN,
    pathOrUrl: '/api/artifacts/a/content',
    mimeType: 'video/mp4',
    name: 'clip.mp4',
    fetchImpl: async (url) => {
      calls.push(url);
      return url.endsWith('/a/content') ? fakeResponse(302, '/api/artifacts/b/content') : fakeResponse(206, undefined, 'video/mp4');
    },
  });
  assert.equal(same.ok, true);
  if (same.ok) {
    assert.equal(same.source.uri, `${BASE}/api/artifacts/b/content`);
    assert.equal(same.source.headers.Authorization, `Bearer ${TOKEN}`);
  }
  assert.equal(calls[0], `${BASE}/api/artifacts/a/content`);
  assert.equal(calls.every((url) => url.startsWith(BASE)), true);

  const cross = await preflightVideoSource({
    baseUrl: BASE,
    token: TOKEN,
    pathOrUrl: '/api/artifacts/a/content',
    fetchImpl: async () => fakeResponse(302, 'https://evil.example.com/v.mp4'),
  });
  assert.deepEqual(cross, { ok: false, reason: 'redirect' });

  const failed = await preflightVideoSource({
    baseUrl: BASE,
    token: TOKEN,
    pathOrUrl: '/api/artifacts/a/content',
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  assert.deepEqual(failed, { ok: false, reason: 'network' });

  const notFound = await preflightVideoSource({
    baseUrl: BASE,
    token: TOKEN,
    pathOrUrl: '/api/artifacts/a/content',
    fetchImpl: async () => fakeResponse(404),
  });
  assert.deepEqual(notFound, { ok: false, reason: 'not_found' });

  const outside = await preflightVideoSource({
    baseUrl: BASE,
    token: TOKEN,
    pathOrUrl: 'https://evil.example.com/v.mp4',
    fetchImpl: async () => {
      throw new Error('must not be called');
    },
  });
  assert.deepEqual(outside, { ok: false, reason: 'address' });
});

test('player errors become one plain sentence without raw details', () => {
  assert.equal(videoErrorKind('Unsupported codec: av01'), 'format');
  assert.equal(videoErrorKind('Response code: 404'), 'not_found');
  assert.equal(videoErrorKind('HTTP 403 Forbidden'), 'refused');
  assert.equal(videoErrorKind('network timeout'), 'network');
  assert.equal(videoErrorKind('something odd at https://pc/secret?token=x'), 'unknown');
  assert.equal(videoErrorSentence('format'), 'This video uses a format this phone cannot play.');
  assert.equal(videoErrorSentence('not_found'), 'The video was not found on your server.');
  assert.equal(videoErrorSentence('refused'), 'Your server refused access to this video.');
  assert.equal(videoErrorSentence('redirect'), 'This video was redirected to another server, so it was not played.');
  assert.equal(videoErrorSentence('unknown'), 'This video cannot be played on this phone.');
});

test('save progress shows a percentage only when the size is known', () => {
  assert.equal(saveProgressText(512, 1024), '50%');
  assert.equal(saveProgressText(2048, 1024), '100%');
  assert.equal(saveProgressText(0, 1024), '0%');
  assert.equal(saveProgressText(512, null), null);
  assert.equal(saveProgressText(512, 0), null);
});

test('first bytes tell a video container from a picture without a type', () => {
  assert.equal(looksLikeVideoBytes(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70])), true);
  assert.equal(looksLikeVideoBytes(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0])), true);
  assert.equal(looksLikeVideoBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), false);
  assert.equal(looksLikeVideoBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), false);
  assert.equal(looksLikeVideoBytes(new Uint8Array([])), false);
});

test('videos in rich cards are found by type or name', () => {
  const message = {
    role: 'assistant',
    text: 'Here is a clip.',
    attachments: [],
    createdAt: '2026-12-30T10:00:00.000Z',
    presentation: {
      version: 1,
      type: 'items',
      title: 'Clips',
      sources: [],
      items: [
        { title: 'Harbor', image: { artifactId: 'cardvid', alt: 'Harbor', type: 'video/mp4' } },
        { title: 'Named', image: { artifactId: 'cardvid2', alt: 'holiday.mp4' } },
        { title: 'Photo', image: { artifactId: 'img1', alt: 'photo.png' } },
      ],
    },
  } as unknown as Message;
  const videos = videosFromMessage(message, { baseUrl: BASE, origin: 'Chat', botId: null });
  assert.deepEqual(videos.map((video) => video.id), ['art:cardvid', 'art:cardvid2']);
  assert.ok(videos.every((video) => isVideoFile(video.mimeType, video.name)));
});
