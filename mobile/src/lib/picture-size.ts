// Sizing rules for pictures the phone uploads to My apps.

export const PICTURE_MAX_SIDE = 1600;
export const PICTURE_MAX_BYTES = 1_572_864; // 1.5 MB
export const PICTURE_QUALITY_STEPS = [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2] as const;

export interface PictureResize {
  width?: number;
  height?: number;
}

/**
 * Resize instructions that keep the longest side at most 1600 px.
 * Returns null when the picture is already small enough.
 */
export function resizeForPicture(width: number, height: number, maxSide = PICTURE_MAX_SIDE): PictureResize | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const longest = Math.max(width, height);
  if (longest <= maxSide) return null;
  if (width >= height) {
    return { width: maxSide, height: Math.max(1, Math.round((height / width) * maxSide)) };
  }
  return { height: maxSide, width: Math.max(1, Math.round((width / height) * maxSide)) };
}

/** Byte length of a base64 string, without allocating the bytes. */
export function base64ByteLength(base64: string): number {
  const clean = base64.replace(/\s+/g, '');
  if (clean.length === 0) return 0;
  let padding = 0;
  if (clean.endsWith('==')) padding = 2;
  else if (clean.endsWith('=')) padding = 1;
  return Math.floor((clean.length * 3) / 4) - padding;
}

/** The next quality to try while the picture is too large, or null when done. */
export function nextPictureQuality(tried: number): number | null {
  return PICTURE_QUALITY_STEPS[tried] ?? null;
}
