import test from 'node:test';
import assert from 'node:assert/strict';

import {
  KEY_REFUSED_BUTTON,
  KEY_REFUSED_MESSAGE,
  KEY_REFUSED_ROUTE,
  KEY_REFUSED_TITLE,
} from '../src/lib/session-refusal.ts';
import { NOT_SET_UP_MESSAGE } from '../src/lib/my-apps-api.ts';
import { composerPlaceholder } from '../src/lib/chat-avatar.ts';
import { FSI, PDI } from '../src/lib/bidi.ts';

test('a refused saved key gets plain words and one button to the connect page', () => {
  assert.equal(KEY_REFUSED_BUTTON, 'Scan a new code');
  assert.equal(KEY_REFUSED_ROUTE, '/connect');
  assert.ok(KEY_REFUSED_TITLE.length > 0);
  assert.ok(KEY_REFUSED_MESSAGE.length > 0);
  // Plain words: no path through Settings and Sign out.
  assert.doesNotMatch(KEY_REFUSED_TITLE, /settings|sign out/i);
  assert.doesNotMatch(KEY_REFUSED_MESSAGE, /settings|sign out/i);
  // The new PC menu entry, not the old one.
  assert.match(KEY_REFUSED_MESSAGE, /Phones and tap Add phone/);
});

test('old PC menu entries are gone from the help texts', () => {
  assert.doesNotMatch(NOT_SET_UP_MESSAGE, /Connect phone/i);
  assert.doesNotMatch(NOT_SET_UP_MESSAGE, /Copy access key/i);
  assert.match(NOT_SET_UP_MESSAGE, /Phones and tap Add phone/);
});

test('the composer placeholder keeps the full chat name for TalkBack', () => {
  assert.equal(composerPlaceholder('Save 10% of my pay'), `Message ${FSI}Save 10% of my pay${PDI}`);
});
