// Pure helpers for the in-app image viewer: zoom and drag limits, the point
// under the fingers, the row of pictures and its neighbours, cache clean-up,
// image kinds, dimensions and the SVG safety check. No React Native imports.

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 6;
export const DOUBLE_TAP_ZOOM = 2.5;
export const MAX_MEGAPIXELS = 40;
export const MAX_IMAGE_CACHE_BYTES = 200 * 1024 * 1024;
export const SOFT_DRAG_RESISTANCE = 0.35;
/** A tap may move at most this many dp; a swipe moves further and is not a tap. */
export const TAP_MAX_DISTANCE = 12;
/** After a double tap, a delayed single tap must not toggle the bars. */
export const SINGLE_TAP_AFTER_DOUBLE_TAP_MS = 400;

export interface ImageTransform {
  scale: number;
  x: number;
  y: number;
}

export interface Point {
  x: number;
  y: number;
}

export function clampZoom(scale: number, min = MIN_ZOOM, max = MAX_ZOOM): number {
  'worklet';
  if (!Number.isFinite(scale)) return min;
  return Math.min(max, Math.max(min, scale));
}

/** Scale that fits the whole picture inside the viewport. */
export function fitScale(viewportWidth: number, viewportHeight: number, imageWidth: number, imageHeight: number): number {
  if (!(viewportWidth > 0) || !(viewportHeight > 0) || !(imageWidth > 0) || !(imageHeight > 0)) return 1;
  return Math.min(viewportWidth / imageWidth, viewportHeight / imageHeight);
}

export interface DragLimits {
  maxX: number;
  maxY: number;
}

/** How far the picture may move from the centre at this zoom. Never negative. */
export function dragLimits(
  viewportWidth: number,
  viewportHeight: number,
  fittedWidth: number,
  fittedHeight: number,
  zoom: number,
): DragLimits {
  'worklet';
  const scale = clampZoom(zoom);
  const overX = fittedWidth * scale - viewportWidth;
  const overY = fittedHeight * scale - viewportHeight;
  return {
    maxX: Math.max(0, overX / 2),
    maxY: Math.max(0, overY / 2),
  };
}

/** Limits a value to its bounds. */
export function clampTranslation(x: number, y: number, limits: DragLimits): Point {
  'worklet';
  const limitX = Math.max(0, limits.maxX);
  const limitY = Math.max(0, limits.maxY);
  const safeX = Number.isFinite(x) ? x : 0;
  const safeY = Number.isFinite(y) ? y : 0;
  const clampedX = Math.min(limitX, Math.max(-limitX, safeX));
  const clampedY = Math.min(limitY, Math.max(-limitY, safeY));
  return { x: clampedX === 0 ? 0 : clampedX, y: clampedY === 0 ? 0 : clampedY };
}

/**
 * Soft limit for a drag: inside the bounds the value follows the finger, past
 * the bounds it moves with resistance, so the picture never runs away.
 */
export function softClamp(value: number, limit: number, resistance = SOFT_DRAG_RESISTANCE): number {
  'worklet';
  const safeValue = Number.isFinite(value) ? value : 0;
  const safeLimit = Math.max(0, Number.isFinite(limit) ? limit : 0);
  const r = Math.min(0.95, Math.max(0, resistance));
  if (safeValue > safeLimit) return safeLimit + (safeValue - safeLimit) * r;
  if (safeValue < -safeLimit) return -safeLimit + (safeValue + safeLimit) * r;
  return safeValue;
}

export interface ViewportBox {
  viewportWidth: number;
  viewportHeight: number;
  fittedWidth: number;
  fittedHeight: number;
}

/**
 * Zooms to newScale around the point under the fingers (relative to the
 * viewport centre). The picture point under that point stays under it,
 * as far as the drag limits allow.
 */
export function zoomAroundPoint(
  transform: ImageTransform,
  newScale: number,
  focal: Point,
  box: ViewportBox,
  min = MIN_ZOOM,
  max = MAX_ZOOM,
): ImageTransform {
  'worklet';
  const scale = clampZoom(newScale, min, max);
  const previous = clampZoom(transform.scale, min, max);
  const ratio = scale / previous;
  const x = focal.x - (focal.x - transform.x) * ratio;
  const y = focal.y - (focal.y - transform.y) * ratio;
  const limits = dragLimits(box.viewportWidth, box.viewportHeight, box.fittedWidth, box.fittedHeight, scale);
  const clamped = clampTranslation(x, y, limits);
  return { scale, x: clamped.x, y: clamped.y };
}

/** Double tap toggles between fit (1x) and 2.5x at the tapped place. */
export function doubleTapTransform(transform: ImageTransform, focal: Point, box: ViewportBox): ImageTransform {
  'worklet';
  if (transform.scale > MIN_ZOOM + 0.01) return { scale: MIN_ZOOM, x: 0, y: 0 };
  return zoomAroundPoint({ scale: MIN_ZOOM, x: 0, y: 0 }, DOUBLE_TAP_ZOOM, focal, box);
}

/** One zoom button step for accessibility (0.5x at a time). */
export function stepZoom(scale: number, direction: 1 | -1): number {
  'worklet';
  const current = clampZoom(scale);
  const next = direction > 0 ? Math.ceil(current * 2 + 1) / 2 : Math.floor(current * 2 - 1) / 2;
  return clampZoom(next);
}

/** Indices of the current picture and its neighbours, current included. */
export function rowNeighbours(index: number, total: number, radius = 1): number[] {
  if (!Number.isInteger(index) || total <= 0 || index < 0 || index >= total) return [];
  const r = Math.max(0, Math.floor(radius));
  const result: number[] = [];
  for (let i = Math.max(0, index - r); i <= Math.min(total - 1, index + r); i += 1) result.push(i);
  return result;
}

/** The row starts at the tapped picture. */
export function buildPictureRow<T extends { id: string }>(
  items: T[],
  tappedId: string,
): { items: T[]; index: number } {
  const index = items.findIndex((item) => item.id === tappedId);
  if (index < 0) return { items: [], index: -1 };
  return { items: items.slice(), index };
}

export interface CacheFileEntry {
  key: string;
  size: number;
  /** Last use or write time in milliseconds; smaller is older. */
  modified: number;
}

export interface CachePlan {
  keep: string[];
  remove: string[];
  keptBytes: number;
  removedBytes: number;
}

/**
 * Keeps at most maxBytes in the cache. Oldest files go out first.
 * remove lists the keys in the order they must be deleted.
 */
export function planCacheEviction(files: CacheFileEntry[], maxBytes = MAX_IMAGE_CACHE_BYTES): CachePlan {
  const limit = Math.max(0, Number.isFinite(maxBytes) ? maxBytes : MAX_IMAGE_CACHE_BYTES);
  const entries = files.map((file) => ({
    key: file.key,
    size: Math.max(0, Number.isFinite(file.size) ? file.size : 0),
    modified: Number.isFinite(file.modified) ? file.modified : 0,
  }));
  let total = entries.reduce((sum, entry) => sum + entry.size, 0);
  const oldestFirst = [...entries].sort((a, b) => a.modified - b.modified || a.key.localeCompare(b.key));
  const remove: string[] = [];
  let removedBytes = 0;
  for (const entry of oldestFirst) {
    if (total <= limit) break;
    remove.push(entry.key);
    total -= entry.size;
    removedBytes += entry.size;
  }
  const removed = new Set(remove);
  const keep = entries.filter((entry) => !removed.has(entry.key)).map((entry) => entry.key);
  return { keep, remove, keptBytes: total, removedBytes };
}

/** Cache file name for a picture id and extension. Never holds an access key. */
export function imageCacheFileName(id: string, extension: string): string {
  const safeId = id.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 80) || 'picture';
  const safeExt = extension.replace(/[^A-Za-z0-9]+/g, '').toLowerCase().slice(0, 8) || 'img';
  return `img-${safeId}.${safeExt}`;
}

const KNOWN_IMAGE_EXTENSION = /\.(?:jpe?g|png|webp|gif|avif|bmp|svg|heic|heif|tiff?|mp4|m4v|webm|mov|mkv|3gp|mpe?g|ts)$/i;

/**
 * The name the saved picture gets in the gallery: the picture's own name,
 * cleaned, with the extension of the detected kind, and "(2)", "(3)" and so on
 * while a name is already taken in the album.
 */
export function galleryFileName(
  name: string,
  extension: string,
  taken: (candidate: string) => boolean = () => false,
): string {
  const ext = extension.replace(/[^A-Za-z0-9]+/g, '').toLowerCase().slice(0, 8) || 'img';
  const withoutPath = String(name ?? '').replace(/^.*[\\/]/, '').trim();
  const withoutOldExtension = withoutPath.replace(KNOWN_IMAGE_EXTENSION, '');
  let base = withoutOldExtension
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (base.length > 80) base = base.slice(0, 80).trim().replace(/[.\s]+$/g, '');
  if (!base) base = 'picture';
  const first = `${base}.${ext}`;
  if (!taken(first)) return first;
  for (let number = 2; number <= 999; number += 1) {
    const candidate = `${base} (${number}).${ext}`;
    if (!taken(candidate)) return candidate;
  }
  return `${base} (1000).${ext}`;
}

// Unified picture/video frame rules for chat (TASK-19U 13).
export const MEDIA_PORTRAIT_WIDTH = 0.62;
export const MEDIA_SQUARE_WIDTH = 0.72;
export const MEDIA_LANDSCAPE_WIDTH = 1;
export const MEDIA_MAX_HEIGHT = 0.55;
export const MEDIA_MAX_RATIO = 3;
export const MEDIA_RADIUS = 20;
export const MEDIA_GRID_GAP = 8;

export interface MediaFrameSize {
  width: number;
  height: number;
  /** True when the media is wider or taller than 1:3 and is cut to 1:3. */
  clamped: boolean;
  ratio: number;
}

/** Ratio from a size or from an aspect text such as "16:9". */
export function mediaRatio(input: unknown): number | null {
  if (typeof input === 'string') {
    const match = /^\s*(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)\s*$/.exec(input);
    if (!match) return null;
    const width = Number(match[1]);
    const height = Number(match[2]);
    return width > 0 && height > 0 ? width / height : null;
  }
  if (input && typeof input === 'object') {
    const value = input as { width?: unknown; height?: unknown; ratio?: unknown };
    if (typeof value.ratio === 'number' && Number.isFinite(value.ratio) && value.ratio > 0) return value.ratio;
    if (
      typeof value.width === 'number' &&
      typeof value.height === 'number' &&
      value.width > 0 &&
      value.height > 0
    ) {
      return value.width / value.height;
    }
  }
  if (typeof input === 'number' && Number.isFinite(input) && input > 0) return input;
  return null;
}

/**
 * Frame for one picture or video in chat: portrait 62% of the chat width,
 * square 72%, landscape 100%. Height is at most 55% of the window; when it is
 * taller the width shrinks with it. Ratios beyond 1:3 are cut to 1:3.
 */
export function mediaFrameSize(input: {
  ratio?: number | null;
  chatWidth: number;
  windowHeight: number;
}): MediaFrameSize {
  const chatWidth = Number.isFinite(input.chatWidth) && input.chatWidth > 0 ? input.chatWidth : 0;
  const windowHeight = Number.isFinite(input.windowHeight) && input.windowHeight > 0 ? input.windowHeight : 0;
  const raw = typeof input.ratio === 'number' && Number.isFinite(input.ratio) && input.ratio > 0 ? input.ratio : 4 / 3;
  const clamped = raw > MEDIA_MAX_RATIO || raw < 1 / MEDIA_MAX_RATIO;
  const ratio = Math.min(MEDIA_MAX_RATIO, Math.max(1 / MEDIA_MAX_RATIO, raw));
  const square = ratio > 0.9 && ratio < 1.1;
  const fraction = square ? MEDIA_SQUARE_WIDTH : ratio < 1 ? MEDIA_PORTRAIT_WIDTH : MEDIA_LANDSCAPE_WIDTH;
  let width = chatWidth * fraction;
  let height = width / ratio;
  const maxHeight = windowHeight * MEDIA_MAX_HEIGHT;
  if (maxHeight > 0 && height > maxHeight) {
    height = maxHeight;
    width = height * ratio;
  }
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    clamped,
    ratio,
  };
}

/** Frame size that has the picture's shape and fits inside maxWidth × maxHeight. */
export function fitPictureFrame(input: {
  imageWidth: number;
  imageHeight: number;
  maxWidth: number;
  maxHeight: number;
}): { width: number; height: number } {
  const maxW = Number.isFinite(input.maxWidth) && input.maxWidth > 0 ? input.maxWidth : 0;
  const maxH = Number.isFinite(input.maxHeight) && input.maxHeight > 0 ? input.maxHeight : 0;
  if (maxW <= 0 || maxH <= 0) return { width: 0, height: 0 };
  if (!(input.imageWidth > 0) || !(input.imageHeight > 0)) return { width: maxW, height: maxH };
  const scale = Math.min(maxW / input.imageWidth, maxH / input.imageHeight);
  return {
    width: Math.max(1, Math.round(input.imageWidth * scale)),
    height: Math.max(1, Math.round(input.imageHeight * scale)),
  };
}

/** True when a single tap should toggle the bars (not part of a double tap). */
export function singleTapTogglesBars(
  lastDoubleTapAt: number,
  now: number,
  quietMs = SINGLE_TAP_AFTER_DOUBLE_TAP_MS,
): boolean {
  'worklet';
  if (!Number.isFinite(lastDoubleTapAt) || lastDoubleTapAt <= 0) return true;
  if (!Number.isFinite(now)) return true;
  return now - lastDoubleTapAt >= quietMs;
}

export interface TapHitInput {
  x: number;
  y: number;
  viewportWidth: number;
  viewportHeight: number;
  fittedWidth: number;
  fittedHeight: number;
  scale: number;
  translateX: number;
  translateY: number;
  barsVisible: boolean;
  topBarHeight: number;
  bottomBarHeight: number;
}

/**
 * True only when a tap lands on the visible picture and not on a bar. A tap
 * on a bar button, on the black background or in a sheet must not toggle the
 * bars. Coordinates are in the stage (viewport) space.
 */
export function tapHitsPicture(input: TapHitInput): boolean {
  'worklet';
  const scale = clampZoom(input.scale);
  const width = Math.max(0, input.fittedWidth) * scale;
  const height = Math.max(0, input.fittedHeight) * scale;
  if (!(width > 0) || !(height > 0)) return false;
  if (!(input.viewportWidth > 0) || !(input.viewportHeight > 0)) return false;
  if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) return false;
  const left = (input.viewportWidth - width) / 2 + input.translateX;
  const top = (input.viewportHeight - height) / 2 + input.translateY;
  if (input.x < left || input.x > left + width) return false;
  if (input.y < top || input.y > top + height) return false;
  if (input.barsVisible) {
    const topLimit = Math.max(0, input.topBarHeight);
    const bottomLimit = Math.max(0, input.bottomBarHeight);
    if (input.y < topLimit) return false;
    if (input.y > input.viewportHeight - bottomLimit) return false;
  }
  return true;
}

export type ImageKind = 'jpeg' | 'png' | 'webp' | 'gif' | 'avif' | 'bmp' | 'svg' | 'unknown';

export interface ImageKindInfo {
  kind: ImageKind;
  supported: boolean;
  mimeType: string;
  extension: string;
  label: string;
  animated: boolean;
}

const KIND_INFO: Record<ImageKind, { mimeType: string; extension: string; label: string }> = {
  jpeg: { mimeType: 'image/jpeg', extension: 'jpg', label: 'JPEG' },
  png: { mimeType: 'image/png', extension: 'png', label: 'PNG' },
  webp: { mimeType: 'image/webp', extension: 'webp', label: 'WebP' },
  gif: { mimeType: 'image/gif', extension: 'gif', label: 'GIF' },
  avif: { mimeType: 'image/avif', extension: 'avif', label: 'AVIF' },
  bmp: { mimeType: 'image/bmp', extension: 'bmp', label: 'BMP' },
  svg: { mimeType: 'image/svg+xml', extension: 'svg', label: 'SVG' },
  unknown: { mimeType: 'application/octet-stream', extension: 'img', label: 'File' },
};

function asciiAt(bytes: Uint8Array, offset: number, text: string): boolean {
  if (offset < 0 || offset + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (bytes[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function bytesStartWith(bytes: Uint8Array, values: number[]): boolean {
  if (bytes.length < values.length) return false;
  return values.every((value, index) => bytes[index] === value);
}

function webpAnimated(bytes: Uint8Array): boolean {
  if (asciiAt(bytes, 12, 'VP8X') && bytes.length > 20) {
    return ((bytes[20] ?? 0) & 0x02) !== 0;
  }
  for (let i = 0; i + 4 <= Math.min(bytes.length, 64); i += 1) {
    if (asciiAt(bytes, i, 'ANIM')) return true;
  }
  return false;
}

function kindFromBytes(bytes: Uint8Array): ImageKind | null {
  if (bytesStartWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (bytesStartWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (asciiAt(bytes, 0, 'GIF87a') || asciiAt(bytes, 0, 'GIF89a')) return 'gif';
  if (asciiAt(bytes, 0, 'BM')) return 'bmp';
  if (asciiAt(bytes, 0, 'RIFF') && asciiAt(bytes, 8, 'WEBP')) return 'webp';
  if (asciiAt(bytes, 4, 'ftyp')) {
    const brand = String.fromCharCode(...bytes.slice(8, 12)).toLowerCase();
    if (brand.startsWith('avif') || brand.startsWith('avis') || brand === 'mif1') {
      // mif1 also holds HEIF; AVIF files carry the avif brand in the compatible list.
      let isAvif = brand.startsWith('avif') || brand.startsWith('avis');
      const head = bytes.slice(0, Math.min(bytes.length, 64));
      for (let i = 0; i + 4 <= head.length; i += 1) {
        if (asciiAt(head, i, 'avif') || asciiAt(head, i, 'avis')) {
          isAvif = true;
          break;
        }
      }
      if (isAvif) return 'avif';
    }
  }
  const head = new TextDecoder().decode(bytes.slice(0, 256)).replace(/^\uFEFF/, '').trimStart();
  if (/^<\?xml\b/i.test(head) && /<svg\b/i.test(head)) return 'svg';
  if (/^<svg\b/i.test(head)) return 'svg';
  return null;
}

function kindFromMime(mimeType: string | null | undefined): ImageKind | null {
  const mime = (mimeType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (mime === 'image/jpeg' || mime === 'image/jpg' || mime === 'image/pjpeg') return 'jpeg';
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/gif') return 'gif';
  if (mime === 'image/avif') return 'avif';
  if (mime === 'image/bmp' || mime === 'image/x-ms-bmp') return 'bmp';
  if (mime === 'image/svg+xml') return 'svg';
  return null;
}

function kindFromName(name: string | null | undefined): ImageKind | null {
  const lower = (name ?? '').toLowerCase();
  if (/\.jpe?g$/.test(lower)) return 'jpeg';
  if (/\.png$/.test(lower)) return 'png';
  if (/\.webp$/.test(lower)) return 'webp';
  if (/\.gif$/.test(lower)) return 'gif';
  if (/\.avif$/.test(lower)) return 'avif';
  if (/\.bmp$/.test(lower)) return 'bmp';
  if (/\.svg$/.test(lower)) return 'svg';
  return null;
}

/**
 * Which image kind this is. When bytes are present they alone decide: a
 * non-empty file whose bytes match no picture is unknown, even when its type
 * name or file name claims otherwise.
 */
export function detectImageKind(input: {
  mimeType?: string | null;
  name?: string | null;
  bytes?: Uint8Array | null;
}): ImageKindInfo {
  const hasBytes = Boolean(input.bytes && input.bytes.length > 0);
  const kind = hasBytes
    ? (kindFromBytes(input.bytes as Uint8Array) ?? 'unknown')
    : (kindFromMime(input.mimeType) ?? kindFromName(input.name) ?? 'unknown');
  const info = KIND_INFO[kind];
  const animated = kind === 'gif' || (kind === 'webp' && input.bytes ? webpAnimated(input.bytes) : false);
  return {
    kind,
    supported: kind !== 'unknown',
    mimeType: info.mimeType,
    extension: info.extension,
    label: info.label,
    animated,
  };
}

/**
 * True when an SVG can be drawn from its text without loading anything from
 * outside: no scripts, no external entities, no foreign HTML, and every link,
 * source, url() and @import stays inside the file (#id) or in a data: value.
 */
export function svgIsSelfContained(svg: string): boolean {
  if (typeof svg !== 'string') return false;
  const text = svg.replace(/^\uFEFF/, '');
  if (!/<svg\b/i.test(text)) return false;
  if (/<script\b/i.test(text)) return false;
  if (/<foreignObject\b/i.test(text)) return false;
  if (/<!(?:doctype|entity)\b[^>]*\b(?:system|public)\b/i.test(text)) return false;
  if (/<!entity\b/i.test(text)) return false;
  // Inline event handlers could run script; treat them as unsafe.
  if (/<[^>]*\son[a-z]+\s*=/i.test(text)) return false;
  if (/@import\b/i.test(text)) return false;
  const urlPatterns = [
    /(?:xlink:href|href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi,
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi,
  ];
  for (const pattern of urlPatterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      const value = (match[1] ?? match[2] ?? match[3] ?? '').trim();
      if (!value) continue;
      if (value.startsWith('#')) continue;
      if (/^data:/i.test(value)) continue;
      return false;
    }
  }
  return true;
}

function readU16BE(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 2 > bytes.length) return null;
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readU32BE(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 4 > bytes.length) return null;
  return (
    (((bytes[offset] ?? 0) << 24) | ((bytes[offset + 1] ?? 0) << 16) | ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0)) >>> 0
  );
}

function readU16LE(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 2 > bytes.length) return null;
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readI32LE(bytes: Uint8Array, offset: number): number | null {
  const value = readU32LE(bytes, offset);
  if (value === null) return null;
  return value > 0x7fffffff ? value - 0x100000000 : value;
}

function readU32LE(bytes: Uint8Array, offset: number): number | null {
  if (offset < 0 || offset + 4 > bytes.length) return null;
  return ((bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16) | ((bytes[offset + 3] ?? 0) << 24)) >>> 0;
}

function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (!bytesStartWith(bytes, [0xff, 0xd8])) return null;
  let offset = 2;
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
    const marker = bytes[offset];
    if (marker === undefined) return null;
    offset += 1;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
    if (marker === 0xda) return null;
    const length = readU16BE(bytes, offset);
    if (length === null || length < 2) return null;
    const isFrame =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isFrame) {
      const height = readU16BE(bytes, offset + 3);
      const width = readU16BE(bytes, offset + 5);
      if (width && height) return { width, height };
      return null;
    }
    offset += length;
  }
  return null;
}

function webpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (!asciiAt(bytes, 12, 'VP8')) return null;
  if (asciiAt(bytes, 12, 'VP8X')) {
    if (bytes.length < 30) return null;
    const width = ((bytes[24] ?? 0) | ((bytes[25] ?? 0) << 8) | ((bytes[26] ?? 0) << 16)) + 1;
    const height = ((bytes[27] ?? 0) | ((bytes[28] ?? 0) << 8) | ((bytes[29] ?? 0) << 16)) + 1;
    if (width > 0 && height > 0) return { width, height };
    return null;
  }
  if (asciiAt(bytes, 12, 'VP8L')) {
    if (bytes.length < 25) return null;
    const bits = readU32LE(bytes, 21);
    if (bits === null) return null;
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    if (width > 0 && height > 0) return { width, height };
    return null;
  }
  if (asciiAt(bytes, 12, 'VP8 ')) {
    if (bytes.length < 30) return null;
    const width = (readU16LE(bytes, 26) ?? 0) & 0x3fff;
    const height = (readU16LE(bytes, 28) ?? 0) & 0x3fff;
    if (width > 0 && height > 0) return { width, height };
  }
  return null;
}

function avifDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  for (let i = 4; i + 16 <= bytes.length; i += 1) {
    if (asciiAt(bytes, i, 'ispe')) {
      const width = readU32BE(bytes, i + 8);
      const height = readU32BE(bytes, i + 12);
      if (width && height) return { width, height };
    }
  }
  return null;
}

/** Pixel dimensions read from the image header, or null when they are not known. */
export function imageDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const kind = kindFromBytes(bytes);
  if (kind === 'png') {
    const width = readU32BE(bytes, 16);
    const height = readU32BE(bytes, 20);
    return width && height ? { width, height } : null;
  }
  if (kind === 'gif') {
    const width = readU16LE(bytes, 6);
    const height = readU16LE(bytes, 8);
    return width && height ? { width, height } : null;
  }
  if (kind === 'bmp') {
    const width = readI32LE(bytes, 18);
    const height = readI32LE(bytes, 22);
    if (width === null || height === null) return null;
    const absWidth = Math.abs(width);
    const absHeight = Math.abs(height);
    return absWidth && absHeight ? { width: absWidth, height: absHeight } : null;
  }
  if (kind === 'jpeg') return jpegDimensions(bytes);
  if (kind === 'webp') return webpDimensions(bytes);
  if (kind === 'avif') return avifDimensions(bytes);
  return null;
}

/** Pixel size named by an SVG's width/height or viewBox, when both numbers are plain. */
export function svgDimensions(svg: string): { width: number; height: number } | null {
  const open = /<svg\b[^>]*>/i.exec(svg);
  if (!open) return null;
  const tag = open[0];
  const width = /\bwidth\s*=\s*["']\s*(\d+(?:\.\d+)?)(?:px)?\s*["']/i.exec(tag);
  const height = /\bheight\s*=\s*["']\s*(\d+(?:\.\d+)?)(?:px)?\s*["']/i.exec(tag);
  if (width && height) {
    const w = Number(width[1]);
    const h = Number(height[1]);
    if (w > 0 && h > 0) return { width: Math.round(w), height: Math.round(h) };
  }
  const viewBox = /\bviewBox\s*=\s*["']\s*-?[\d.]+\s+[-.\d]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(tag);
  if (viewBox) {
    const w = Number(viewBox[1]);
    const h = Number(viewBox[2]);
    if (w > 0 && h > 0) return { width: Math.round(w), height: Math.round(h) };
  }
  return null;
}

/** True when the phone is held sideways, from the accelerometer. */
export function deviceIsLandscape(accel: { x: number; y: number }): boolean {
  if (!Number.isFinite(accel.x) || !Number.isFinite(accel.y)) return false;
  return Math.abs(accel.x) > Math.abs(accel.y) * 1.25 && Math.abs(accel.x) > 2.5;
}

/** Shrinks a picture over the megapixel cap, keeping its shape. */
export function limitDisplaySize(
  width: number,
  height: number,
  maxMegapixels = MAX_MEGAPIXELS,
): { width: number; height: number; scaled: boolean } {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0, scaled: false };
  const cap = Math.max(0.01, maxMegapixels * 1_000_000);
  const pixels = width * height;
  if (pixels <= cap) return { width: Math.round(width), height: Math.round(height), scaled: false };
  const factor = Math.sqrt(cap / pixels);
  return {
    width: Math.max(1, Math.floor(width * factor)),
    height: Math.max(1, Math.floor(height * factor)),
    scaled: true,
  };
}
