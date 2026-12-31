import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSignInLink } from '../src/lib/signin.ts';

test('recognises a sign-in card with an angle-bracket markdown link', () => {
  assert.deepEqual(
    parseSignInLink('Sign in to Gmail so I can read your inbox:\n[Sign in to Gmail](<http://localhost:4311/mock-signin/gmail>)'),
    { label: 'Sign in to Gmail so I can read your inbox:', url: 'http://localhost:4311/mock-signin/gmail' },
  );
});

test('recognises a sign-in card with a persian label', () => {
  assert.deepEqual(
    parseSignInLink('برای خواندن ایمیل‌ها وارد شوید:\n[ورود به جیمیل](<https://pc.example.com/api/apps/connect/abc>)'),
    { label: 'برای خواندن ایمیل‌ها وارد شوید:', url: 'https://pc.example.com/api/apps/connect/abc' },
  );
});

test('recognises a bare sign-in link and a plain markdown link', () => {
  assert.deepEqual(parseSignInLink('http://localhost:4311/mock-signin/gmail'), {
    label: 'Sign in',
    url: 'http://localhost:4311/mock-signin/gmail',
  });
  assert.deepEqual(parseSignInLink('[Open](https://pc.example.com/oauth/start?x=1)'), {
    label: 'Open',
    url: 'https://pc.example.com/oauth/start?x=1',
  });
});

test('unrelated messages are not sign-in cards', () => {
  assert.equal(parseSignInLink(''), null);
  assert.equal(parseSignInLink('Hello [world](https://example.com) and more text'), null);
  assert.equal(parseSignInLink('Sign in here:\n[Sign in](https://example.com)\nExtra line'), null);
  assert.equal(parseSignInLink('Two links:\n[a](https://a.example)\n[b](https://b.example)'), null);
  assert.equal(parseSignInLink('[Bad](javascript:alert(1))'), null);
  assert.equal(parseSignInLink('[Bad](<ftp://example.com/file>)'), null);
});
