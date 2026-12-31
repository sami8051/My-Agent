import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { sha256Base64, sha256Bytes, sha256Hex, utf8Bytes } from '../src/lib/sha256.ts';

function nodeHex(input: string | Uint8Array): string {
  return createHash('sha256').update(typeof input === 'string' ? Buffer.from(input, 'utf8') : input).digest('hex');
}

function nodeBase64(input: string | Uint8Array): string {
  return createHash('sha256').update(typeof input === 'string' ? Buffer.from(input, 'utf8') : input).digest('base64');
}

test('known SHA-256 vectors', () => {
  assert.equal(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(
    sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  );
  assert.equal(sha256Hex('hello'), nodeHex('hello'));
  assert.equal(sha256Hex('hello'), '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
});

test('matches Node crypto for lengths 0 to 130', () => {
  for (let length = 0; length <= 130; length += 1) {
    const text = 'a'.repeat(length);
    assert.equal(sha256Hex(text), nodeHex(text), `length ${length}`);
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i += 1) bytes[i] = (i * 37) & 0xff;
    assert.equal(sha256Hex(bytes), nodeHex(bytes), `bytes length ${length}`);
  }
});

test('matches Node crypto for Persian and emoji text', () => {
  const samples = [
    'سلام دنیا',
    'می‌خواهم شیر بخرم',
    '👩‍👩‍👧‍👦🎉🚀',
    'متن فارسی با emoji 😀 و 숫자 ۱۲۳',
    'mixed فارسی\nwith CRLF\r\nand NUL \u0000 inside',
    'lone surrogate \ud800 here',
  ];
  for (const sample of samples) {
    assert.equal(sha256Hex(sample), nodeHex(sample), sample);
    assert.equal(sha256Base64(sample), nodeBase64(sample), sample);
    assert.deepEqual([...utf8Bytes(sample)], [...Buffer.from(sample, 'utf8')], sample);
  }
});

test('bytes input gives a 32 byte digest', () => {
  const digest = sha256Bytes(new Uint8Array([1, 2, 3]));
  assert.equal(digest.length, 32);
  assert.equal(sha256Base64(new Uint8Array([1, 2, 3])), nodeBase64(new Uint8Array([1, 2, 3])));
});
