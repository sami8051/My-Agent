import test from 'node:test';
import assert from 'node:assert/strict';

import { backButtonIndex, dialogButtons, focusButtonIndex } from '../src/lib/dialog-model.ts';

test('the dialog shows Cancel and the action side by side, with danger colour for deleting', () => {
  const buttons = dialogButtons([
    { text: 'Cancel', style: 'cancel' },
    { text: 'Delete', style: 'destructive' },
  ]);
  assert.deepEqual(
    buttons.map((button) => [button.label, button.danger, button.isCancel]),
    [
      ['Cancel', false, true],
      ['Delete', true, false],
    ],
  );
  assert.equal(focusButtonIndex(buttons), 0, 'focus starts on Cancel');
  assert.equal(backButtonIndex(buttons), 0, 'Back is Cancel');
});

test('an alert without buttons gets one OK button, focused, and Back dismisses it', () => {
  const buttons = dialogButtons(undefined);
  assert.deepEqual(
    buttons.map((button) => button.label),
    ['OK'],
  );
  assert.equal(focusButtonIndex(buttons), 0);
  assert.equal(backButtonIndex(buttons), -1, 'no Cancel button: Back dismisses the dialog');
});

test('a question with an action but no Cancel still focuses a safe button', () => {
  const buttons = dialogButtons([{ text: 'Open' }, { text: 'Cancel', style: 'cancel' }]);
  assert.equal(focusButtonIndex(buttons), 1);
  assert.equal(backButtonIndex(buttons), 1);
  assert.equal(dialogButtons([{ text: 'OK', style: 'default' }])[0]?.danger, false);
});
