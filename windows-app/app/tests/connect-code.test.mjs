import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildConnectText, makeConnectCode, makeQrSvg, normalizeConnectAddress } from '../connect-code.mjs';

test('the code text is the format the phone app reads', () => {
  const text = buildConnectText({ address: 'https://pc.tail1234.ts.net/', token: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ' });
  assert.equal(text, '{"app":"my-agent","v":1,"address":"https://pc.tail1234.ts.net","token":"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ"}');
  assert.ok(!text.includes(' '), 'compact JSON');
  const parsed = JSON.parse(text);
  assert.equal(parsed.app, 'my-agent');
  assert.equal(parsed.v, 1);
  assert.equal(parsed.address, 'https://pc.tail1234.ts.net');
  assert.equal(parsed.token.length, 43);
});

test('address rules match the phone app', () => {
  assert.deepEqual(normalizeConnectAddress('https://pc.tail1234.ts.net'), { ok: true, url: 'https://pc.tail1234.ts.net' });
  assert.deepEqual(normalizeConnectAddress('pc.tail1234.ts.net'), { ok: true, url: 'https://pc.tail1234.ts.net' });
  assert.deepEqual(normalizeConnectAddress('http://localhost:4310/'), { ok: true, url: 'http://localhost:4310' });
  assert.deepEqual(normalizeConnectAddress('127.0.0.1:4310'), { ok: true, url: 'http://127.0.0.1:4310' });
  assert.equal(normalizeConnectAddress('http://pc.tail1234.ts.net').ok, false);
  assert.equal(normalizeConnectAddress('ftp://pc.tail1234.ts.net').ok, false);
  assert.equal(normalizeConnectAddress('https://user:pass@pc.tail1234.ts.net').ok, false);
  assert.equal(normalizeConnectAddress('https://pc.tail1234.ts.net/?x=1').ok, false);
  assert.equal(normalizeConnectAddress('https://pc.tail1234.ts.net#x').ok, false);
  assert.equal(normalizeConnectAddress('https://pc example.ts.net').ok, false);
  assert.equal(normalizeConnectAddress('').ok, false);
  assert.throws(() => buildConnectText({ address: 'http://pc.example.com', token: 'token' }));
  assert.throws(() => buildConnectText({ address: 'https://pc.tail1234.ts.net', token: '  ' }));
});

test('the picture is SVG text made on this PC and does not show the key as text', () => {
  const token = 'key-that-must-not-appear-in-svg-0123456789';
  const code = makeConnectCode({ address: 'https://pc.tail1234.ts.net', token });
  assert.ok(code.svg.startsWith('<svg'));
  assert.ok(code.svg.includes('xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(code.svg.includes('viewBox="0 0 '));
  assert.ok(code.svg.includes('<path d="M'));
  assert.ok(!code.svg.includes(token), 'the key is only in the QR modules');
  const other = makeConnectCode({ address: 'https://pc.tail1234.ts.net', token: 'a-different-key-0123456789-abcdefghijklmnopqrstuv' });
  assert.notEqual(code.svg, other.svg);
  assert.notEqual(code.text, other.text);
});

test('the copied QR maker keeps its licence and header', () => {
  const here = import.meta.dirname;
  const source = fs.readFileSync(path.join(here, '..', 'qr', 'qrcode.mjs'), 'utf8');
  assert.ok(source.includes('Copyright (c) 2009 Kazuhiko Arase'));
  assert.ok(source.includes('MIT license'));
  const licence = fs.readFileSync(path.join(here, '..', 'qr', 'LICENCE.txt'), 'utf8');
  assert.ok(licence.includes('MIT License'));
  assert.ok(licence.includes('Kazuhiko Arase'));
  const svg = makeQrSvg('{"app":"my-agent"}', { cellSize: 4, margin: 2 });
  assert.ok(svg.includes('width="'));
});
