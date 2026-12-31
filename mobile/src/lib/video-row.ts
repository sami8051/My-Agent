// In-memory rows of videos opened in the player, and the session-only place
// where each video stopped (TASK-15 B3). No React Native imports.

import type { VideoDescriptor } from './video.ts';
import type { PictureDescriptor } from './picture.ts';
import { isVideoFile } from './video.ts';
import { uuidv4 } from './ids.ts';

export interface VideoRow {
  id: string;
  videos: VideoDescriptor[];
  source: 'chat' | 'library' | 'card' | 'composer' | 'job';
}

const rows = new Map<string, VideoRow>();
const stops = new Map<string, number>();

export function registerVideoRow(input: Omit<VideoRow, 'id'>): VideoRow {
  const id = uuidv4();
  const row: VideoRow = { ...input, id };
  rows.set(id, row);
  while (rows.size > 12) {
    const oldest = rows.keys().next().value as string | undefined;
    if (!oldest) break;
    rows.delete(oldest);
  }
  return row;
}

export function getVideoRow(id: string | null | undefined): VideoRow | null {
  if (!id) return null;
  return rows.get(id) ?? null;
}

/** Where the video stopped, kept for this session only. */
export function getResumePosition(videoId: string): number {
  return stops.get(videoId) ?? 0;
}

export function setResumePosition(videoId: string, seconds: number): void {
  if (!videoId) return;
  if (!Number.isFinite(seconds) || seconds <= 0) {
    stops.delete(videoId);
    return;
  }
  stops.set(videoId, seconds);
}

export function clearVideoStops(): void {
  stops.clear();
}

export function clearVideoRows(): void {
  rows.clear();
}

/** A video descriptor from a picture descriptor of the same file (cards, Library). */
export function videoFromPicture(picture: PictureDescriptor): VideoDescriptor | null {
  if (!isVideoFile(picture.mimeType, picture.name)) return null;
  return {
    id: picture.id,
    artifactId: picture.artifactId,
    name: picture.name,
    mimeType: picture.mimeType,
    size: picture.size,
    url: picture.url,
    createdAt: picture.createdAt,
    origin: picture.origin,
    showInChat: picture.showInChat,
  };
}
