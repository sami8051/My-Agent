import test from 'node:test';
import assert from 'node:assert/strict';

import type { ArtifactEntry } from '../src/api/types.ts';
import type { MediaJob, MediaJobFile } from '../src/lib/make.ts';
import {
  DELETE_FILE_BODY,
  artifactDeleteId,
  deleteArtifactQuestion,
  deleteMediaQuestion,
  removeArtifactEntry,
  removeMediaFileFromJobs,
  removePinnedId,
} from '../src/lib/library.ts';

function entry(id: string, artifactId: string, title: string): ArtifactEntry {
  return {
    id,
    title,
    type: 'docs',
    version: 1,
    createdAt: '2026-12-01T10:00:00Z',
    artifact: {
      id: artifactId,
      name: `${title.toLowerCase().replace(/\s+/g, '-')}.txt`,
      mimeType: 'text/plain',
      size: 12,
      url: `/api/artifacts/${artifactId}/content`,
    },
  };
}

function file(id: string, kind: 'picture' | 'video'): MediaJobFile {
  return {
    id,
    kind,
    type: kind === 'picture' ? 'image/png' : 'video/mp4',
    size: 100,
    name: `${id}.${kind === 'picture' ? 'png' : 'mp4'}`,
  };
}

function job(id: string, files: MediaJobFile[], status: MediaJob['status'] = 'done'): MediaJob {
  return {
    id,
    kind: files[0]?.kind ?? 'picture',
    status,
    model: 'meta/muse-image-2',
    prompt: `Prompt ${id}`,
    choices: {},
    inputs: [],
    firstFrame: null,
    estimateUsd: null,
    estimateKnown: false,
    priceText: '',
    realCostUsd: null,
    mayHaveCost: false,
    failure: null,
    note: null,
    progress: null,
    waitReason: null,
    files,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    confirmedAt: null,
    startedAt: null,
    finishedAt: null,
    canStop: false,
    canConfirm: false,
  };
}

test('delete questions name the item and say the file is gone from the PC for good', () => {
  const doc = deleteArtifactQuestion('Trip plan');
  assert.equal(doc.title, 'Delete Trip plan?');
  assert.equal(doc.body, 'This removes the file from your PC. This cannot be undone.');
  assert.equal(doc.body, DELETE_FILE_BODY);
  assert.equal(doc.cancelLabel, 'Cancel');
  assert.equal(doc.deleteLabel, 'Delete');

  assert.equal(deleteArtifactQuestion('   ').title, 'Delete this file?');

  const picture = deleteMediaQuestion('picture');
  assert.equal(picture.title, 'Delete this picture?');
  assert.equal(picture.body, DELETE_FILE_BODY);
  assert.equal(picture.cancelLabel, 'Cancel');
  assert.equal(picture.deleteLabel, 'Delete');

  const video = deleteMediaQuestion('video');
  assert.equal(video.title, 'Delete this video?');
  assert.equal(video.body, DELETE_FILE_BODY);
});

test('artifact delete uses the artifact id, not the list entry id', () => {
  const item = entry('entry-1', 'artifact-1', 'Notes');
  assert.notEqual(item.id, item.artifact.id);
  assert.equal(artifactDeleteId(item), 'artifact-1');
});

test('removeArtifactEntry drops the deleted entry and keeps the others in order', () => {
  const list = [entry('e1', 'a1', 'One'), entry('e2', 'a2', 'Two'), entry('e3', 'a3', 'Three')];

  const byEntry = removeArtifactEntry(list, 'e2');
  assert.deepEqual(byEntry.map((item) => item.id), ['e1', 'e3']);

  const byArtifact = removeArtifactEntry(list, 'a3');
  assert.deepEqual(byArtifact.map((item) => item.id), ['e1', 'e2']);

  assert.deepEqual(removeArtifactEntry(list, 'missing').map((item) => item.id), ['e1', 'e2', 'e3']);
  assert.equal(list.length, 3);
});

test('removePinnedId removes only the deleted pin and keeps the rest in order', () => {
  assert.deepEqual(removePinnedId(['a', 'b', 'c'], 'b'), ['a', 'c']);
  assert.deepEqual(removePinnedId(['a', 'b', 'c'], 'z'), ['a', 'b', 'c']);
  const pinned = ['a'];
  const next = removePinnedId(pinned, 'a');
  assert.deepEqual(next, []);
  assert.deepEqual(pinned, ['a']);
});

test('removeMediaFileFromJobs removes one file and drops a job that loses its last file', () => {
  const first = file('f1', 'picture');
  const second = file('f2', 'picture');
  const video = file('v1', 'video');
  const jobs = [
    job('j1', [first, second]),
    job('j2', [video], 'done'),
    job('j3', [file('f3', 'picture')]),
  ];

  const next = removeMediaFileFromJobs(jobs, 'f1');
  assert.equal(next.length, 3);
  assert.deepEqual(next[0]?.files.map((item) => item.id), ['f2']);
  assert.equal(next[1]?.id, 'j2');
  assert.equal(next[2]?.id, 'j3');
  // The input list and its job stay unchanged.
  assert.deepEqual(jobs[0]?.files.map((item) => item.id), ['f1', 'f2']);

  const withoutVideo = removeMediaFileFromJobs(next, 'v1');
  assert.deepEqual(withoutVideo.map((item) => item.id), ['j1', 'j3']);
});

test('removeMediaFileFromJobs keeps a job that never held the file, even with no files', () => {
  const active = job('running', [], 'running');
  const done = job('done', [file('f1', 'picture')]);
  const jobs = [active, done];

  const next = removeMediaFileFromJobs(jobs, 'missing');
  assert.equal(next.length, 2);
  assert.equal(next[0], active);
  assert.equal(next[1], done);

  const afterDelete = removeMediaFileFromJobs(jobs, 'f1');
  assert.deepEqual(afterDelete.map((item) => item.id), ['running']);
});
