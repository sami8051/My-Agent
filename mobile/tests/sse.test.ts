import test from 'node:test';
import assert from 'node:assert/strict';
import { SseParser, reconnectDelay, STREAM_STALE_MS, type SseFrame } from '../src/lib/sse.ts';

const encoder = new TextEncoder();
const bytes = (value: string) => encoder.encode(value);
const dataFrames = (frames: SseFrame[]) => frames.filter((frame) => frame.kind === 'data').map((frame) => frame.data);

test('parses complete frames', () => {
  const parser = new SseParser();
  const frames = parser.push(bytes('data: {"type":"refresh"}\n\ndata: {"type":"activity","items":[]}\n\n'));
  assert.deepEqual(dataFrames(frames), [{ type: 'refresh' }, { type: 'activity', items: [] }]);
});

test('joins a frame split across chunks', () => {
  const parser = new SseParser();
  assert.deepEqual(parser.push(bytes('data: {"type":"del')), []);
  assert.deepEqual(parser.push(bytes('ta","text":"hi"}')), []);
  const frames = parser.push(bytes('\n\ndata: {"type":"done"}\n\n'));
  assert.deepEqual(dataFrames(frames), [{ type: 'delta', text: 'hi' }, { type: 'done' }]);
});

test('handles windows line endings split between chunks', () => {
  const parser = new SseParser();
  parser.push(bytes('data: {"type":"refresh"}\r'));
  const frames = parser.push(bytes('\n\r\n'));
  assert.deepEqual(dataFrames(frames), [{ type: 'refresh' }]);
});

test('decodes a multi-byte character split across chunks', () => {
  // "سلام" and an emoji, split in the middle of a UTF-8 sequence.
  const text = 'سلام دنیا 😀';
  const payload = JSON.stringify({ type: 'delta', text });
  const whole = encoder.encode(`data: ${payload}\n\n`);
  const parser = new SseParser();
  const collected: unknown[] = [];
  // Push byte by byte: every multi-byte character is split across chunks.
  for (let i = 0; i < whole.length; i++) {
    for (const frame of parser.push(whole.slice(i, i + 1))) {
      if (frame.kind === 'data') collected.push(frame.data);
    }
  }
  assert.deepEqual(collected, [{ type: 'delta', text }]);
});

test('keep-alives are reported and do not break the next frame', () => {
  const parser = new SseParser();
  const frames = parser.push(bytes(': keep-alive\n\ndata: {"type":"refresh"}\n\n: ping\n\n'));
  assert.deepEqual(
    frames.map((frame) => frame.kind),
    ['keepalive', 'data', 'keepalive'],
  );
  assert.deepEqual(dataFrames(frames), [{ type: 'refresh' }]);
});

test('a keep-alive between two data events keeps state', () => {
  const parser = new SseParser();
  const frames = parser.push(bytes('data: {"type":"delta","text":"a"}\n\n: keep-alive\n\ndata: {"type":"delta","text":"b"}\n\n'));
  assert.deepEqual(dataFrames(frames), [
    { type: 'delta', text: 'a' },
    { type: 'delta', text: 'b' },
  ]);
});

test('end() flushes a trailing frame without a blank line', () => {
  const parser = new SseParser();
  assert.deepEqual(parser.push(bytes('data: {"type":"refresh"}')), []);
  const frames = parser.end();
  assert.deepEqual(dataFrames(frames), [{ type: 'refresh' }]);
});

test('invalid json is reported, not thrown', () => {
  const parser = new SseParser();
  const frames = parser.push(bytes('data: not-json\n\n'));
  assert.equal(frames.length, 1);
  assert.equal(frames[0]?.kind, 'invalid');
});

test('reconnect delay starts at 1 s, doubles, and stops at 30 s', () => {
  assert.equal(reconnectDelay(0), 1000);
  assert.equal(reconnectDelay(1), 2000);
  assert.equal(reconnectDelay(2), 4000);
  assert.equal(reconnectDelay(4), 16000);
  assert.equal(reconnectDelay(5), 30000);
  assert.equal(reconnectDelay(20), 30000);
  assert.equal(STREAM_STALE_MS, 45000);
});
