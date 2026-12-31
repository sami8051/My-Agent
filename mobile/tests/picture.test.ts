import test from 'node:test';
import assert from 'node:assert/strict';
import type { ArtifactEntry, Message } from '../src/api/types.ts';
import {
  artifactForPicture,
  collectChatPictures,
  pictureFromLibraryEntry,
  picturesFromMessage,
  picturesFromPresentation,
  type PictureContext,
} from '../src/lib/picture.ts';

const base: PictureContext = {
  baseUrl: 'https://pc.example.com',
  origin: 'Chat',
  botId: null,
};

function message(partial: Partial<Message>): Message {
  return {
    id: 'm1',
    role: 'assistant',
    text: '',
    turnId: null,
    createdAt: '2026-12-30T10:00:00.000Z',
    attachments: [],
    ...partial,
  };
}

test('chat pictures are oldest first and only from our server', () => {
  const messages = [
    message({
      id: 'm2',
      createdAt: '2026-12-30T11:00:00.000Z',
      attachments: [
        { id: 'a2', name: 'later.png', mimeType: 'image/png', size: 20, url: '/api/artifacts/a2/content' },
        { id: 'doc', name: 'notes.txt', mimeType: 'text/plain', size: 3, url: '/api/artifacts/doc/content' },
      ],
    }),
    message({
      id: 'm1',
      createdAt: '2026-12-30T10:00:00.000Z',
      text: 'See ![First](/api/artifacts/a1/content) and ![Outside](https://other.example.com/x.png)',
      attachments: [
        { id: 'a1', name: 'first.jpg', mimeType: 'image/jpeg', size: 10, url: '/api/artifacts/a1/content' },
      ],
    }),
  ];
  const pictures = collectChatPictures(messages, base);
  // a1 appears as attachment and Markdown picture: kept once.
  assert.deepEqual(pictures.map((picture) => picture.id), ['art:a1', 'art:a2']);
  assert.equal(pictures[0]?.name, 'first.jpg');
  assert.equal(pictures[1]?.mimeType, 'image/png');
  assert.equal(pictures.every((picture) => picture.showInChat?.botId === null), true);
});

test('Markdown pictures without an artifact id stay on our server and get their alt text', () => {
  const picture = picturesFromMessage(
    message({ text: '![Cat](/media/cat.webp) ![Other](https://other.example.com/cat.png)' }),
    base,
  );
  assert.equal(picture.length, 1);
  assert.equal(picture[0]?.url, '/media/cat.webp');
  assert.equal(picture[0]?.alt, 'Cat');
  assert.equal(picture[0]?.mimeType, 'image/webp');
  assert.equal(picture[0]?.artifactId, null);

  // No server address yet: nothing is accepted.
  assert.equal(picturesFromMessage(message({ text: '![Cat](/media/cat.webp)' }), { ...base, baseUrl: null }).length, 0);
  // A protocol-relative or another host is refused.
  assert.equal(picturesFromMessage(message({ text: '![x](//other.example.com/a.png)' }), base).length, 0);
  assert.equal(picturesFromMessage(message({ text: '![x](https://other.example.com/a.png)' }), base).length, 0);
});

test('presentation pictures come from image cards, items, columns, map tiles and booking photos', () => {
  const pictures = picturesFromPresentation(
    {
      version: 1,
      type: 'items',
      title: 'Stays',
      sources: [],
      items: [
        { title: 'One', image: { artifactId: 'aaa', alt: 'One photo' } },
        { title: 'Two', image: 'https://other.example.com/two.jpg' },
        { title: 'Three', image: '/api/artifacts/bbb/content' },
      ],
      map: { zoom: 2, x: 0, y: 0, columns: 2, tiles: [{ artifactId: 'tile1', alt: 'Map tile' }] },
    },
    base,
  );
  assert.deepEqual(pictures.map((picture) => picture.id), ['art:aaa', 'art:bbb', 'art:tile1']);
  assert.equal(pictures[0]?.url, '/api/artifacts/aaa/content');
  assert.equal(pictures[0]?.alt, 'One photo');

  const imageCard = picturesFromPresentation(
    { version: 1, type: 'image', title: 'Photo', alt: 'A view', artifactId: 'ccc', sources: [] },
    base,
  );
  assert.equal(imageCard.length, 1);
  assert.equal(imageCard[0]?.name, 'A view');
  assert.equal(imageCard[0]?.url, '/api/artifacts/ccc/content');

  const compare = picturesFromPresentation(
    {
      version: 1,
      type: 'compare',
      title: 'Compare',
      sources: [],
      columns: [{ label: 'A', image: { artifactId: 'col1', alt: 'A' } }, 'B'],
      rows: [{ label: 'Price', values: ['1', '2'] }],
    },
    base,
  );
  assert.deepEqual(compare.map((picture) => picture.id), ['art:col1']);

  const booking = picturesFromPresentation(
    {
      version: 1,
      type: 'booking',
      title: 'Hotel',
      sources: [],
      name: 'Hotel',
      status: 'confirmed',
      facts: [{ label: 'When', value: 'May' }],
      photos: [{ artifactId: 'p1', alt: 'Room' }],
    },
    base,
  );
  assert.deepEqual(booking.map((picture) => picture.id), ['art:p1']);
});

test('a Library image entry becomes a picture with its title and date', () => {
  const entry: ArtifactEntry = {
    id: 'v1',
    title: 'Chart',
    type: 'images',
    createdAt: '2026-12-29T09:00:00.000Z',
    version: 1,
    artifact: { id: 'img1', name: 'chart.png', mimeType: 'image/png', size: 1200, url: '/api/artifacts/img1/content' },
  };
  const picture = pictureFromLibraryEntry(entry, { ...base, origin: 'Library' });
  assert.ok(picture);
  assert.equal(picture.id, 'art:img1');
  assert.equal(picture.name, 'Chart');
  assert.equal(picture.createdAt, '2026-12-29T09:00:00.000Z');
  assert.equal(picture.origin, 'Library');
  assert.deepEqual(artifactForPicture(picture), {
    id: 'img1',
    name: 'Chart',
    mimeType: 'image/png',
    size: 1200,
    url: '/api/artifacts/img1/content',
  });

  const notImage: ArtifactEntry = {
    ...entry,
    artifact: { ...entry.artifact, name: 'doc.txt', mimeType: 'text/plain' },
  };
  assert.equal(pictureFromLibraryEntry(notImage, base), null);
});

test('card media keeps a video type or name so it is treated as a video', () => {
  const typed = picturesFromPresentation(
    {
      version: 1,
      type: 'items',
      title: 'Clips',
      sources: [],
      items: [{ title: 'Harbor', image: { artifactId: 'vid1', alt: 'Harbor', type: 'video/mp4' } }],
    },
    base,
  );
  assert.equal(typed.length, 1);
  assert.equal(typed[0]?.mimeType, 'video/mp4');

  const named = picturesFromPresentation(
    {
      version: 1,
      type: 'items',
      title: 'Clips',
      sources: [],
      items: [{ title: 'Harbor clip', image: { artifactId: 'vid2', alt: 'harbor.mp4' } }],
    },
    base,
  );
  assert.equal(named[0]?.mimeType, 'video/mp4');

  const imageCard = picturesFromPresentation(
    { version: 1, type: 'image', title: 'Harbor', artifactId: 'vid3', mimeType: 'video/mp4', sources: [] },
    base,
  );
  assert.equal(imageCard.length, 1);
  assert.equal(imageCard[0]?.mimeType, 'video/mp4');
});
