// Server-sent events frame parser for GET /api/events.
// Frames are `data: <json>\n\n`. Lines that start with `:` are keep-alives.
// Bytes can split a multi-byte character, and frames can split across chunks,
// so the parser decodes with a streaming TextDecoder and buffers text.

export type SseFrame =
  | { kind: 'data'; data: unknown }
  | { kind: 'keepalive' }
  | { kind: 'invalid'; raw: string };

export const KEEPALIVE_INTERVAL_MS = 15_000;
export const STREAM_STALE_MS = 45_000;

export class SseParser {
  private decoder = new TextDecoder('utf-8');
  private buffer = '';
  private block: string[] = [];

  /** Feeds one chunk of bytes. Returns the complete frames found so far. */
  push(chunk: Uint8Array): SseFrame[] {
    this.buffer += this.decoder.decode(chunk, { stream: true });
    return this.drain(false);
  }

  /** Call at end of stream to flush a trailing frame. */
  end(): SseFrame[] {
    this.buffer += this.decoder.decode();
    return this.drain(true);
  }

  private drain(flush: boolean): SseFrame[] {
    const frames: SseFrame[] = [];
    let newline = this.buffer.indexOf('\n');
    while (newline !== -1) {
      let line = this.buffer.slice(0, newline);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      this.buffer = this.buffer.slice(newline + 1);
      this.line(line, frames);
      newline = this.buffer.indexOf('\n');
    }
    if (flush) {
      let rest = this.buffer.replace(/\r$/, '');
      this.buffer = '';
      if (rest) {
        this.line(rest, frames);
        rest = '';
      }
      this.line('', frames);
    }
    return frames;
  }

  private line(line: string, frames: SseFrame[]): void {
    if (line === '') {
      if (this.block.length) {
        const frame = parseBlock(this.block.join('\n'));
        this.block = [];
        if (frame) frames.push(frame);
      }
      return;
    }
    this.block.push(line);
  }
}

function parseBlock(block: string): SseFrame | null {
  if (!block.trim()) return null;
  const lines = block.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  const dataLines: string[] = [];
  let keepAlive = false;
  for (const line of lines) {
    if (line.startsWith(':')) {
      keepAlive = true;
      continue;
    }
    if (line.startsWith('data:')) {
      let value = line.slice(5);
      if (value.startsWith(' ')) value = value.slice(1);
      dataLines.push(value);
    }
    // Other fields (event:, id:, retry:) are not used by Nod.
  }
  if (dataLines.length) {
    const raw = dataLines.join('\n');
    try {
      return { kind: 'data', data: JSON.parse(raw) };
    } catch {
      return { kind: 'invalid', raw };
    }
  }
  if (keepAlive) return { kind: 'keepalive' };
  return null;
}

/** Reconnect delays: 1 s, doubling each time, up to 30 s. */
export function reconnectDelay(attempt: number): number {
  const base = 1000;
  if (attempt <= 0) return base;
  return Math.min(30_000, base * 2 ** Math.min(attempt, 10));
}
