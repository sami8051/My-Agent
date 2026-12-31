import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buttonKey,
  canRunWithoutSheet,
  decideRun,
  forgetButton,
  isRemembered,
  pruneRemembered,
  recordRun,
  rememberButton,
} from '../src/lib/my-apps-actions.ts';

test('a remembered button is tied to its app, action and exact prompt', () => {
  let map = rememberButton({}, 'app-1', 'check', 'Check the prices now.');
  assert.equal(isRemembered(map, 'app-1', 'check', 'Check the prices now.'), true);
  assert.equal(isRemembered(map, 'app-1', 'check', 'Check the prices now!'), false);
  assert.equal(isRemembered(map, 'app-2', 'check', 'Check the prices now.'), false);
  map = rememberButton(map, 'app-1', 'check', 'A new prompt.');
  assert.equal(isRemembered(map, 'app-1', 'check', 'Check the prices now.'), false);
  assert.equal(isRemembered(map, 'app-1', 'check', 'A new prompt.'), true);
  assert.equal(buttonKey('app-1', 'check'), 'app-1:check');
});

test('forgetting and pruning remove old buttons', () => {
  let map = rememberButton({}, 'app-1', 'check', 'Prompt one');
  map = rememberButton(map, 'app-2', 'go', 'Prompt two');
  assert.equal(isRemembered(forgetButton(map, 'app-1', 'check'), 'app-1', 'check', 'Prompt one'), false);
  const pruned = pruneRemembered(map, 'app-1', [{ id: 'check', prompt: 'Changed' }]);
  assert.equal(isRemembered(pruned, 'app-1', 'check', 'Prompt one'), false);
  assert.equal(isRemembered(pruned, 'app-2', 'go', 'Prompt two'), true);
});

test('a remembered button runs at most once in 30 seconds and six times an hour', () => {
  const start = 1_000_000;
  assert.equal(canRunWithoutSheet([], start), true);
  assert.equal(canRunWithoutSheet([start], start + 10_000), false);
  assert.equal(canRunWithoutSheet([start], start + 30_000), true);

  let times: number[] = [];
  for (let i = 0; i < 6; i += 1) {
    const at = start + i * 60_000;
    assert.equal(canRunWithoutSheet(times, at), true, `run ${i}`);
    times = recordRun(times, at);
  }
  assert.equal(canRunWithoutSheet(times, start + 6 * 60_000), false);
  // After an hour the old runs are gone.
  assert.equal(canRunWithoutSheet(times, start + 61 * 60_000), true);
});

test('a remembered button never skips the sheet when the page sends a note', () => {
  const now = 1_000_000;
  const base = {
    sheetOpen: false,
    readOnly: false,
    remembered: true,
    times: [] as number[],
    now,
  };
  assert.equal(decideRun({ ...base, note: undefined }), 'fast');
  assert.equal(decideRun({ ...base, note: 'please do something else' }), 'sheet');
  assert.equal(decideRun({ ...base, note: '' }), 'fast');
});

test('one decision refuses a busy or offline screen and opens the sheet otherwise', () => {
  const now = 1_000_000;
  const base = {
    sheetOpen: false,
    readOnly: false,
    note: undefined as string | undefined,
    remembered: false,
    times: [] as number[],
    now,
  };
  assert.equal(decideRun({ ...base, sheetOpen: true }), 'refuse_sheet');
  assert.equal(decideRun({ ...base, readOnly: true }), 'refuse_offline');
  assert.equal(decideRun(base), 'sheet');
  // A remembered button over the rate limit asks the owner again.
  assert.equal(decideRun({ ...base, remembered: true, times: [now - 10_000] }), 'sheet');
  assert.equal(decideRun({ ...base, remembered: true, times: [now - 30_000] }), 'fast');
});
