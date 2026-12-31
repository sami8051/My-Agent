// Media files: type from bytes, safe names, size limits, Range answers and streaming from disk.

import fs from 'node:fs';

export const MAX_PICTURE_BYTES = 30 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 300 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 5 * 1024 * 1024 * 1024;
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export const MP4_BRANDS = ['isom', 'iso2', 'iso3', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'mp71', 'avc1', 'hvc1', 'hev1', 'dash', 'MSNV', 'av01'];

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
export const VIDEO_TYPES = ['video/mp4', 'video/webm'];
export const UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

/**
 * True for bytes that look like an SVG document (SVG is always refused).
 * @param {Uint8Array} bytes
 */
export function looksLikeSvg(bytes) {
  let text = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 2048))).toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const head = text.trimStart().toLowerCase();
  if (head.startsWith('<svg')) return true;
  if (head.startsWith('<?xml') || head.startsWith('<!doctype svg')) {
    return text.toLowerCase().slice(0, 2048).includes('<svg');
  }
  return false;
}

/**
 * Detect the type from the first bytes, never from a header.
 * @param {Uint8Array} input
 * @returns {string | null}
 */
export function detectMediaType(input) {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (bytes.length >= 6) {
    const gif = bytes.toString('latin1', 0, 6);
    if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif';
  }
  if (bytes.length >= 12 && bytes.toString('latin1', 4, 8) === 'ftyp') {
    const brand = bytes.toString('latin1', 8, 12);
    return MP4_BRANDS.includes(brand) ? 'video/mp4' : null;
  }
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    const head = bytes.subarray(0, Math.min(bytes.length, 64)).toString('latin1').toLowerCase();
    if (head.includes('webm')) return 'video/webm';
  }
  return null;
}

/**
 * Read only the first bytes of a file.
 * @param {string} filePath
 * @param {number} [maxBytes]
 */
export function readFilePrefix(filePath, maxBytes = 64) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(maxBytes);
    const read = fs.readSync(fd, buffer, 0, maxBytes, 0);
    return buffer.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Detect the media type from the first 64 bytes of a file, never from a header.
 * @param {string} filePath
 * @returns {string | null}
 */
export function detectMediaTypeFromFile(filePath) {
  return detectMediaType(readFilePrefix(filePath, 64));
}

/**
 * Pixel size of a JPEG, PNG, WebP or GIF picture from its first bytes, or null.
 * @param {Uint8Array} input
 * @returns {{ width: number, height: number } | null}
 */
export function picturePixels(input) {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  // PNG: signature, then IHDR with width and height.
  if (bytes.length >= 24
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
    && bytes.toString('latin1', 12, 16) === 'IHDR') {
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    if (width > 0 && height > 0) return { width, height };
    return null;
  }
  // GIF: logical screen width and height.
  if (bytes.length >= 10) {
    const head = bytes.toString('latin1', 0, 6);
    if (head === 'GIF87a' || head === 'GIF89a') {
      const width = bytes.readUInt16LE(6);
      const height = bytes.readUInt16LE(8);
      if (width > 0 && height > 0) return { width, height };
      return null;
    }
  }
  // WebP: VP8X, VP8 or VP8L.
  if (bytes.length >= 25 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = bytes.toString('latin1', 12, 16);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      if (width > 0 && height > 0) return { width, height };
      return null;
    }
    if (chunk === 'VP8 ' && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = bytes.readUInt16LE(26) & 0x3fff;
      const height = bytes.readUInt16LE(28) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
      return null;
    }
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      if (width > 0 && height > 0) return { width, height };
      return null;
    }
    return null;
  }
  // JPEG: look for a start-of-frame marker.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 3 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i += 1;
        continue;
      }
      while (i < bytes.length && bytes[i] === 0xff) i += 1;
      if (i >= bytes.length) break;
      const marker = bytes[i];
      i += 1;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (marker === 0xd9 || marker === 0xda) break;
      if (i + 2 > bytes.length) break;
      const length = bytes.readUInt16BE(i);
      if (length < 2) break;
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrame) {
        if (i + 7 > bytes.length) return null;
        const height = bytes.readUInt16BE(i + 3);
        const width = bytes.readUInt16BE(i + 5);
        if (width > 0 && height > 0) return { width, height };
        return null;
      }
      i += length;
    }
    return null;
  }
  return null;
}

/**
 * Pixel size of a picture file from its first bytes, or null.
 * @param {string} filePath
 * @param {number} [maxBytes]
 */
export function picturePixelsFromFile(filePath, maxBytes = 512 * 1024) {
  try {
    return picturePixels(readFilePrefix(filePath, maxBytes));
  } catch {
    return null;
  }
}

/**
 * Pixel size from the first bytes of an MP4 box tree (tkhd width and height).
 * @param {Buffer} bytes
 * @returns {{ width: number, height: number } | null}
 */
function mp4Pixels(bytes) {
  /**
   * @param {number} start
   * @param {number} end
   * @returns {{ width: number, height: number } | null}
   */
  function walk(start, end) {
    let pos = start;
    while (pos + 8 <= end) {
      let size = bytes.readUInt32BE(pos);
      const type = bytes.toString('latin1', pos + 4, pos + 8);
      let header = 8;
      if (size === 1) {
        if (pos + 16 > end) return null;
        const large = Number(bytes.readBigUInt64BE(pos + 8));
        if (!Number.isFinite(large) || large < 16) return null;
        size = large;
        header = 16;
      } else if (size === 0) {
        size = end - pos;
      }
      if (size < header || pos + size > end) return null;
      const bodyStart = pos + header;
      const boxEnd = pos + size;
      if (type === 'tkhd') {
        const version = bytes[bodyStart];
        const widthAt = bodyStart + (version === 1 ? 88 : 76);
        if (widthAt + 8 <= boxEnd) {
          const width = bytes.readUInt32BE(widthAt) / 65536;
          const height = bytes.readUInt32BE(widthAt + 4) / 65536;
          if (width > 0 && height > 0) {
            const w = Math.round(width);
            const h = Math.round(height);
            if (w > 0 && h > 0) return { width: w, height: h };
          }
        }
      } else if (type === 'moov' || type === 'trak' || type === 'mdia' || type === 'minf' || type === 'stbl') {
        const found = walk(bodyStart, boxEnd);
        if (found) return found;
      }
      pos = boxEnd;
    }
    return null;
  }
  return walk(0, bytes.length);
}

/**
 * Read one EBML element id.
 * @param {Buffer} bytes
 * @param {number} pos
 * @param {number} end
 */
function readEbmlId(bytes, pos, end) {
  if (pos >= end) return null;
  const first = bytes[pos];
  if (first === 0) return null;
  let length = 1;
  let mask = 0x80;
  while (length <= 4 && !(first & mask)) {
    length += 1;
    mask >>= 1;
  }
  if (length > 4 || pos + length > end) return null;
  let id = 0;
  for (let i = 0; i < length; i += 1) id = id * 256 + bytes[pos + i];
  return { id, next: pos + length };
}

/**
 * Read one EBML element size; null means unknown size.
 * @param {Buffer} bytes
 * @param {number} pos
 * @param {number} end
 */
function readEbmlSize(bytes, pos, end) {
  if (pos >= end) return null;
  const first = bytes[pos];
  let length = 1;
  let mask = 0x80;
  while (length <= 8 && !(first & mask)) {
    length += 1;
    mask >>= 1;
  }
  if (length > 8 || pos + length > end) return null;
  let value = first & (mask - 1);
  let allOnes = value === mask - 1;
  for (let i = 1; i < length; i += 1) {
    const byte = bytes[pos + i];
    if (byte !== 0xff) allOnes = false;
    value = value * 256 + byte;
  }
  return { size: allOnes ? null : value, next: pos + length };
}

const EBML_MASTERS = new Set([0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0xe0]);

/**
 * Pixel size from the first bytes of a WebM file (PixelWidth and PixelHeight).
 * @param {Buffer} bytes
 * @returns {{ width: number, height: number } | null}
 */
function webmPixels(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0x1a || bytes[1] !== 0x45 || bytes[2] !== 0xdf || bytes[3] !== 0xa3) return null;
  let width = null;
  let height = null;
  /**
   * @param {number} start
   * @param {number} end
   */
  function parse(start, end) {
    let pos = start;
    while (pos < end && (width === null || height === null)) {
      const idInfo = readEbmlId(bytes, pos, end);
      if (!idInfo) break;
      const sizeInfo = readEbmlSize(bytes, idInfo.next, end);
      if (!sizeInfo) break;
      const dataStart = sizeInfo.next;
      const size = sizeInfo.size === null ? end - dataStart : sizeInfo.size;
      const dataEnd = Math.min(end, dataStart + size);
      if (dataEnd < dataStart) break;
      if (idInfo.id === 0xb0 || idInfo.id === 0xba) {
        const len = dataEnd - dataStart;
        if (len >= 1 && len <= 8) {
          let value = 0;
          for (let i = 0; i < len; i += 1) value = value * 256 + bytes[dataStart + i];
          if (value > 0) {
            if (idInfo.id === 0xb0 && width === null) width = value;
            if (idInfo.id === 0xba && height === null) height = value;
          }
        }
      } else if (EBML_MASTERS.has(idInfo.id)) {
        parse(dataStart, dataEnd);
      }
      if (dataEnd <= pos) break;
      pos = dataEnd;
    }
  }
  parse(0, bytes.length);
  return width !== null && height !== null ? { width, height } : null;
}

/**
 * Pixel size of an MP4 or WebM video from its first bytes, or null.
 * @param {Uint8Array} input
 * @returns {{ width: number, height: number } | null}
 */
export function videoPixels(input) {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const mp4 = mp4Pixels(bytes);
  if (mp4) return mp4;
  return webmPixels(bytes);
}

/**
 * Pixel size of a video file from its first bytes, or null.
 * @param {string} filePath
 * @param {number} [maxBytes]
 */
export function videoPixelsFromFile(filePath, maxBytes = 2 * 1024 * 1024) {
  try {
    return videoPixels(readFilePrefix(filePath, maxBytes));
  } catch {
    return null;
  }
}

/**
 * Pixel size of a finished picture or video from its bytes, or null.
 * @param {'picture' | 'video' | string} kind
 * @param {Uint8Array} bytes
 */
export function mediaPixels(kind, bytes) {
  return kind === 'video' ? videoPixels(bytes) : picturePixels(bytes);
}

/**
 * Pixel size of a finished picture or video file from its header, or null.
 * @param {'picture' | 'video' | string} kind
 * @param {string} filePath
 */
export function mediaPixelsFromFile(kind, filePath) {
  return kind === 'video' ? videoPixelsFromFile(filePath) : picturePixelsFromFile(filePath);
}

/**
 * @param {string} type
 */
export function isPictureType(type) {
  return IMAGE_TYPES.includes(type);
}

/**
 * @param {string} type
 */
export function isVideoType(type) {
  return VIDEO_TYPES.includes(type);
}

/**
 * A good file name from the prompt: letters of any language, at most 40 characters, safe on Windows.
 * @param {string} prompt
 * @param {string} type
 */
export function safeFileName(prompt, type) {
  const ext = EXTENSIONS[type] ?? 'bin';
  const maxBase = Math.max(1, 40 - ext.length - 1);
  let text = String(prompt ?? '');
  try {
    text = text.normalize('NFKC');
  } catch {
    // Keep the text as it is.
  }
  text = text.replace(/[^\p{L}\p{N}\p{M}]+/gu, '-').replace(/^-+|-+$/g, '');
  if (text.length > maxBase) {
    const chars = Array.from(text);
    text = chars.slice(0, maxBase).join('');
  }
  text = text.replace(/^-+|-+$/g, '');
  if (text === '') text = type.startsWith('video/') ? 'video' : 'picture';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(text)) text = `${text}-file`;
  if (text.length > maxBase) {
    const chars = Array.from(text);
    text = chars.slice(0, maxBase).join('').replace(/-+$/g, '');
  }
  if (text === '') text = type.startsWith('video/') ? 'video' : 'picture';
  return `${text}.${ext}`;
}

/**
 * Parse one HTTP Range header.
 * @param {string} header
 * @param {number} size
 * @returns {{ start: number, end: number } | 'unsatisfiable' | null}
 */
export function parseRange(header, size) {
  if (typeof header !== 'string') return null;
  const text = header.trim();
  if (!text.startsWith('bytes=')) return 'unsatisfiable';
  const spec = text.slice('bytes='.length).trim();
  if (spec === '' || spec.includes(',')) return 'unsatisfiable';
  const match = /^(\d*)-(\d*)$/.exec(spec);
  if (!match) return 'unsatisfiable';
  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return 'unsatisfiable';
  if (size === 0) return 'unsatisfiable';
  if (rawStart === '') {
    if (rawEnd.length > 100) return { start: 0, end: size - 1 };
    const suffix = Number(rawEnd);
    if (Number.isNaN(suffix) || suffix <= 0) return 'unsatisfiable';
    if (!Number.isFinite(suffix) || suffix >= size) return { start: 0, end: size - 1 };
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }
  if (rawStart.length > 100) return 'unsatisfiable';
  const start = Number(rawStart);
  if (!Number.isFinite(start) || start < 0 || start >= size) return 'unsatisfiable';
  if (rawEnd === '') return { start, end: size - 1 };
  if (rawEnd.length > 100) return { start, end: size - 1 };
  const end = Number(rawEnd);
  if (Number.isNaN(end) || end < start) return 'unsatisfiable';
  return { start, end: Math.min(end, size - 1) };
}

/**
 * Stream one media file with one HTTP Range, ETag / If-Range, 206 and 416.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{ id: string, type: string, size: number }} meta
 * @param {string} filePath
 */
export function serveMediaFile(req, res, meta, filePath) {
  if (res.writableEnded) return;
  const etag = `"${meta.id}-${meta.size}"`;
  const baseHeaders = {
    'content-type': meta.type,
    'cache-control': 'private, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff',
    'accept-ranges': 'bytes',
    etag,
  };
  const rangeHeader = req.headers.range;
  const ifRange = req.headers['if-range'];
  let range = null;
  if (typeof rangeHeader === 'string' && rangeHeader.trim() !== '') {
    if (typeof ifRange === 'string' && ifRange.trim() !== '' && ifRange.trim() !== etag) {
      range = null;
    } else {
      range = parseRange(rangeHeader, meta.size);
    }
  }
  if (range === 'unsatisfiable' || range === null && typeof rangeHeader === 'string' && rangeHeader.trim() !== ''
    && !(typeof ifRange === 'string' && ifRange.trim() !== '' && ifRange.trim() !== etag)) {
    if (range === 'unsatisfiable') {
      res.writeHead(416, {
        ...baseHeaders,
        'content-range': `bytes */${meta.size}`,
        'content-length': 0,
      });
      res.end();
      return;
    }
  }
  let status = 200;
  let start = 0;
  let end = meta.size - 1;
  if (range && range !== 'unsatisfiable') {
    status = 206;
    start = range.start;
    end = range.end;
  }
  const length = meta.size === 0 ? 0 : end - start + 1;
  /** @type {Record<string, string | number>} */
  const headers = { ...baseHeaders, 'content-length': length };
  if (status === 206) headers['content-range'] = `bytes ${start}-${end}/${meta.size}`;
  res.writeHead(status, headers);
  if ((req.method ?? 'GET') === 'HEAD' || meta.size === 0) {
    res.end();
    return;
  }
  let stream;
  try {
    stream = fs.createReadStream(filePath, { start, end });
  } catch {
    res.destroy();
    return;
  }
  let finished = false;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    try {
      stream.destroy();
    } catch {
      // The stream is already gone.
    }
  };
  res.on('close', cleanup);
  res.on('error', cleanup);
  stream.on('error', () => {
    cleanup();
    res.destroy();
  });
  stream.on('end', () => {
    finished = true;
  });
  stream.pipe(res);
}
