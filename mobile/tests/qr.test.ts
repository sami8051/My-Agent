import test from 'node:test';
import assert from 'node:assert/strict';
import { NOT_MY_AGENT_CODE, parseConnectQr } from '../src/lib/qr.ts';

test('parses a connection QR code and normalizes the address', () => {
  assert.deepEqual(
    parseConnectQr(JSON.stringify({ app: 'my-agent', v: 1, address: 'https://PC.example.com/', token: ' secret-token ' })),
    { ok: true, address: 'https://pc.example.com', token: 'secret-token' },
  );
  assert.deepEqual(
    parseConnectQr(JSON.stringify({ app: 'my-agent', v: 1, address: 'http://localhost:4311', token: 't' })),
    { ok: true, address: 'http://localhost:4311', token: 't' },
  );
});

test('rejects codes from other apps or with missing fields', () => {
  for (const raw of [
    'not json',
    '[]',
    JSON.stringify({ app: 'other', v: 1, address: 'https://pc.example.com', token: 't' }),
    JSON.stringify({ app: 'my-agent', v: 2, address: 'https://pc.example.com', token: 't' }),
    JSON.stringify({ app: 'my-agent', v: 1, address: '', token: 't' }),
    JSON.stringify({ app: 'my-agent', v: 1, address: 'https://pc.example.com', token: '' }),
  ]) {
    const result = parseConnectQr(raw);
    assert.equal(result.ok, false, `expected ${raw} to be refused`);
    if (!result.ok) assert.equal(result.error, NOT_MY_AGENT_CODE);
  }
});

test('a connection QR code uses the same address rules as typed input', () => {
  const result = parseConnectQr(
    JSON.stringify({ app: 'my-agent', v: 1, address: 'http://pc.example.com:4311', token: 't' }),
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.error, /https/i);
});
