// Bulk chat deletion wording: one question with the names, Delete (n), and a
// result that says what failed. Runs against the web source module in work/nod.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nodDir } from './helpers.mjs';

const { bulkDeleteQuestion, bulkDeleteSummary, deleteChatQuestion } = await import(
  pathToFileURL(join(nodDir(), 'src', 'web', 'lib', 'chat-delete.ts')).href
);

test('deleting several chats asks once with the names and Delete (n)', () => {
  const two = bulkDeleteQuestion(['Trip plan', 'Reading list']);
  assert.equal(two.title, 'Delete 2 chats?');
  assert.match(two.body, /Trip plan, Reading list\./);
  assert.match(two.body, /work stops/);
  assert.match(two.body, /schedules are switched off/);
  assert.match(two.body, /Files, apps and notes they saved stay\./);
  assert.equal(two.deleteLabel, 'Delete (2)');
  assert.equal(two.cancelLabel, 'Cancel');

  const many = bulkDeleteQuestion(['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven']);
  assert.match(many.body, /^One, Two, Three, Four, Five and 2 more\./);
  assert.equal(many.deleteLabel, 'Delete (7)');

  const one = bulkDeleteQuestion(['Only chat']);
  assert.equal(one.title, 'Delete “Only chat”?');
  assert.equal(one.deleteLabel, 'Delete');
  const working = deleteChatQuestion('Working chat', true);
  assert.equal(working.body.includes('Now its work stops.'), true);
  assert.equal(working.body.match(/work stops/gi)?.length, 1, 'work stops is said once');
  const idle = deleteChatQuestion('Idle chat', false);
  assert.equal(idle.body.includes('Its work stops.'), true);
  assert.equal(idle.body.match(/work stops/gi)?.length, 1, 'work stops is said once');
  assert.equal(idle.body.startsWith('It disappears from My Agent and its schedules are switched off.'), true);
});

test('the result names each chat that failed and gives the reason', () => {
  assert.equal(bulkDeleteSummary(['A', 'B'], []), 'Deleted 2 chats.');
  assert.equal(bulkDeleteSummary(['A'], []), 'Deleted 1 chat.');
  assert.equal(
    bulkDeleteSummary(['A', 'B'], [{ name: 'C', reason: 'Network error.' }]),
    'Deleted 2 chats. Failed: C: Network error.',
  );
  assert.equal(
    bulkDeleteSummary([], [
      { name: 'A', reason: 'Not allowed.' },
      { name: 'B', reason: 'Still working.' },
    ]),
    'Deleted 0 chats. Failed: A: Not allowed. B: Still working.',
  );
});
