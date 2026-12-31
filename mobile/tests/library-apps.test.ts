import test from 'node:test';
import assert from 'node:assert/strict';

import { APP_TILE_LIMIT, filterLibraryApps, tilesForAll } from '../src/lib/library-apps.ts';

function app(id: string, name: string, description: string, updatedAt: string) {
  return {
    id,
    name,
    icon: '📱',
    description,
    version: 1,
    createdAt: updatedAt,
    updatedAt,
    itemCount: 0,
    appears: null,
    refreshedAt: null,
  };
}

const APPS = [
  app('a', 'Shopping list', 'Buy groceries', '2026-12-03T00:00:00Z'),
  app('b', 'Trip planner', 'Plan the summer holiday', '2026-12-01T00:00:00Z'),
  app('c', 'Recipes', 'Cooking ideas from the pantry', '2026-12-02T00:00:00Z'),
];

test('library search finds apps by name and description', () => {
  assert.deepEqual(filterLibraryApps(APPS, 'shop', 'newest').map((entry) => entry.id), ['a']);
  assert.deepEqual(filterLibraryApps(APPS, 'COOKING', 'newest').map((entry) => entry.id), ['c']);
  assert.deepEqual(filterLibraryApps(APPS, '  ', 'title').map((entry) => entry.id), ['c', 'a', 'b']);
  assert.deepEqual(filterLibraryApps(APPS, 'zzz', 'newest'), []);
});

test('library sorting works newest, oldest and title', () => {
  assert.deepEqual(filterLibraryApps(APPS, '', 'newest').map((entry) => entry.id), ['a', 'c', 'b']);
  assert.deepEqual(filterLibraryApps(APPS, '', 'oldest').map((entry) => entry.id), ['b', 'c', 'a']);
});

test('All shows at most eight app tiles, newest first, and says when there are more', () => {
  const many = Array.from({ length: 10 }, (_, index) =>
    app(`id-${index}`, `App ${index}`, '', `2026-12-${String(20 - index).padStart(2, '0')}T00:00:00Z`),
  );
  const tiles = tilesForAll(many);
  assert.equal(APP_TILE_LIMIT, 8);
  assert.equal(tiles.apps.length, 8);
  assert.equal(tiles.apps[0]!.id, 'id-0');
  assert.equal(tiles.hasMore, true);
  const few = tilesForAll(APPS);
  assert.equal(few.apps.length, 3);
  assert.equal(few.hasMore, false);
});

import {
  APPS_EMPTY_TEXT,
  FILES_HEADING,
  filesHeadingForSegment,
  typeFilterOptionsForSegment,
} from '../src/lib/library-apps.ts';

test('Apps segment has no file type filters and its own empty text', () => {
  assert.deepEqual(typeFilterOptionsForSegment('apps'), []);
  assert.equal(filesHeadingForSegment('apps'), null);
  assert.equal(APPS_EMPTY_TEXT, 'Apps My Agent makes for you appear here. Ask for one in the chat.');
});

test('Only the Files segment shows the file type filters (TASK-18B 10)', () => {
  assert.deepEqual(
    typeFilterOptionsForSegment('files').map((option) => option.label),
    ['All', 'Docs', 'Slides', 'Data', 'Files'],
  );
  assert.deepEqual(typeFilterOptionsForSegment('media'), []);
  assert.deepEqual(typeFilterOptionsForSegment('all'), []);
});

test('The Files heading is never shown now the filter row sits under Files only', () => {
  assert.equal(filesHeadingForSegment('all'), null);
  assert.equal(filesHeadingForSegment('files'), null);
  assert.equal(filesHeadingForSegment('media'), null);
  assert.equal(FILES_HEADING, 'Files');
});
