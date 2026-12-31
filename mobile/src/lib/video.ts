// Pure helpers for video files in the app (TASK-15 B).
// A file is a video by its type, or by its name when the type is missing or
// application/octet-stream. The access key goes in a header, only to the
// owner's server; never in an address, a log or a file name.

import type { Artifact, ArtifactEntry, Presentation } from '../api/types';
import { serverUrlFor } from './address.ts';
import { picturesFromPresentation } from './picture.ts';

export const VIDEO_MIME_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-matroska',
  'video/3gpp',
  'video/x-m4v',
  'video/mpeg',
];

const GENERIC_MIMES = new Set(['', 'application/octet-stream', 'binary/octet-stream', 'application/unknown']);

export type VideoContentType = 'mp4' | 'webm' | 'mov' | 'mkv' | 'm4v' | '3gp' | 'unknown';

export interface VideoDescriptor {
  id: string;
  artifactId: string | null;
  name: string;
  mimeType: string | null;
  size: number | null;
  /** Server path or same-origin address, already checked with serverUrlFor. */
  url: string;
  createdAt: string | null;
  origin: string;
  showInChat: { botId: string | null } | null;
  /** Optional still picture (never made by loading the whole video). */
  thumbnailUrl?: string | null;
  durationMs?: number | null;
  media?: MediaMeta;
}

export interface MediaMeta {
  jobId: string;
  fileId: string;
  kind: 'picture' | 'video';
  prompt: string;
  model: string;
  costUsd: number | null;
  estimateUsd: number | null;
}

export interface VideoContext {
  baseUrl: string | null;
  origin: string;
  botId: string | null;
  createdAt?: string | null;
}

const VIDEO_EXTENSION = /\.(mp4|m4v|webm|mov|mkv|3gp|mpe?g|ts)$/i;

export function videoMimeFromName(name: string | null | undefined): string | null {
  const lower = String(name ?? '').toLowerCase().split(/[?#]/)[0] ?? '';
  if (/\.mp4$/.test(lower)) return 'video/mp4';
  if (/\.m4v$/.test(lower)) return 'video/x-m4v';
  if (/\.webm$/.test(lower)) return 'video/webm';
  if (/\.mov$/.test(lower)) return 'video/quicktime';
  if (/\.mkv$/.test(lower)) return 'video/x-matroska';
  if (/\.3gp$/.test(lower)) return 'video/3gpp';
  if (/\.mpe?g$/.test(lower)) return 'video/mpeg';
  if (/\.ts$/.test(lower)) return 'video/mp2t';
  return null;
}

/** True when the file is a video by type, or by name when the type is missing or generic. */
export function isVideoFile(mimeType: string | null | undefined, name?: string | null): boolean {
  const mime = (mimeType ?? '').trim().toLowerCase().split(';')[0]?.trim() ?? '';
  if (mime.startsWith('video/')) return true;
  if (mime.startsWith('image/') || mime.startsWith('audio/')) return false;
  if (mime !== '' && !GENERIC_MIMES.has(mime)) return false;
  return VIDEO_EXTENSION.test(String(name ?? '').split(/[?#]/)[0] ?? '');
}

export function contentTypeForVideo(mimeType: string | null | undefined, name?: string | null): VideoContentType {
  const mime = (mimeType ?? '').toLowerCase();
  if (mime.includes('webm')) return 'webm';
  if (mime.includes('quicktime')) return 'mov';
  if (mime.includes('matroska')) return 'mkv';
  if (mime.includes('x-m4v')) return 'm4v';
  if (mime.includes('3gpp')) return '3gp';
  if (mime.includes('mp4') || mime.includes('mpeg')) return 'mp4';
  const byName = videoMimeFromName(name);
  if (byName?.includes('webm')) return 'webm';
  if (byName?.includes('quicktime')) return 'mov';
  if (byName?.includes('matroska')) return 'mkv';
  if (byName?.includes('x-m4v')) return 'm4v';
  if (byName?.includes('3gpp')) return '3gp';
  if (byName?.includes('mp4')) return 'mp4';
  return 'unknown';
}

/** Full URL for a server path only when it stays on the owner's server. */
export function ownServerUrl(baseUrl: string | null, pathOrUrl: string): string | null {
  if (!baseUrl || !pathOrUrl) return null;
  return serverUrlFor(baseUrl, pathOrUrl);
}

export interface VideoSourceInput {
  baseUrl: string | null;
  token: string | null;
  pathOrUrl: string;
  mimeType?: string | null;
  name?: string | null;
}

/**
 * Source for useVideoPlayer: the key only in the Authorization header and only
 * when the address stays on the owner's server. No caching and no URL key.
 */
export function buildVideoSource(input: VideoSourceInput): {
  uri: string;
  headers: Record<string, string>;
  contentType: VideoContentType;
} | null {
  const uri = ownServerUrl(input.baseUrl, input.pathOrUrl);
  if (!uri || !input.token) return null;
  return {
    uri,
    headers: { Authorization: `Bearer ${input.token}` },
    contentType: contentTypeForVideo(input.mimeType, input.name),
  };
}

/** The address never carries the key. */
export function urlHasKeyInAddress(url: string): boolean {
  return /[?&](token|key|access_token|authorization|auth)=/i.test(url) || /Bearer%20/i.test(url);
}

function nameFromUrl(url: string): string {
  try {
    const path = url.split(/[?#]/)[0] ?? '';
    const last = path.split('/').filter(Boolean).pop() ?? '';
    return last || 'Video';
  } catch {
    return 'Video';
  }
}

const ARTIFACT_CONTENT = /^\/api\/artifacts\/([^/?#]+)\/content/;

function artifactIdFromUrl(url: string): string | null {
  try {
    const path = url.startsWith('/') ? url.split(/[?#]/)[0] ?? url : new URL(url).pathname;
    const match = ARTIFACT_CONTENT.exec(path);
    return match ? decodeURIComponent(match[1] ?? '') || null : null;
  } catch {
    return null;
  }
}

function optionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function videoFromArtifact(artifact: Artifact, context: VideoContext): VideoDescriptor | null {
  if (!ownServerUrl(context.baseUrl, artifact.url)) return null;
  const withoutExtras = artifact as Artifact & { thumbnailUrl?: unknown; durationMs?: unknown };
  const artifactId = artifact.id || artifactIdFromUrl(artifact.url);
  return {
    id: `art:${artifactId}`,
    artifactId: artifact.id,
    name: artifact.name || 'Video',
    mimeType: artifact.mimeType || videoMimeFromName(artifact.name),
    size: Number.isFinite(artifact.size) ? artifact.size : null,
    url: artifact.url,
    createdAt: context.createdAt ?? null,
    origin: context.origin,
    showInChat: { botId: context.botId },
    thumbnailUrl:
      typeof withoutExtras.thumbnailUrl === 'string' && withoutExtras.thumbnailUrl.trim()
        ? withoutExtras.thumbnailUrl
        : null,
    durationMs: optionalNumber(withoutExtras.durationMs),
  };
}

export function videoFromLibraryEntry(entry: ArtifactEntry, context: VideoContext): VideoDescriptor | null {
  const artifact = entry.artifact;
  if (!isVideoFile(artifact.mimeType, artifact.name)) return null;
  const video = videoFromArtifact(artifact, {
    ...context,
    createdAt: entry.createdAt ?? context.createdAt ?? null,
  });
  if (!video) return null;
  return { ...video, id: `art:${artifact.id}`, name: entry.title || artifact.name };
}

export function videoFromMediaFile(
  file: { id: string; name: string; type: string; size: number; createdAt?: string },
  meta: MediaMeta,
  context: Omit<VideoContext, 'createdAt'>,
): VideoDescriptor {
  return {
    id: `media:${file.id}`,
    artifactId: file.id,
    name: file.name || 'Video',
    mimeType: file.type,
    size: file.size,
    url: `/my-apps/api/media/${encodeURIComponent(file.id)}/file`,
    createdAt: file.createdAt ?? null,
    origin: context.origin,
    showInChat: { botId: context.botId },
    media: meta,
  };
}

/** All videos of one message: video attachments, Markdown links and card media on our server. */
export function videosFromMessage(message: { attachments?: Artifact[]; role: string; text?: string; displayText?: string; presentation?: Presentation; createdAt?: string }, context: VideoContext): VideoDescriptor[] {
  const result: VideoDescriptor[] = [];
  const messageContext: VideoContext = { ...context, createdAt: message.createdAt ?? context.createdAt ?? null };
  for (const attachment of message.attachments ?? []) {
    if (!attachment || typeof attachment !== 'object') continue;
    if (!isVideoFile(attachment.mimeType, attachment.name)) continue;
    const video = videoFromArtifact(attachment, messageContext);
    if (video) result.push(video);
  }
  if (message.role === 'assistant') {
    const text = message.displayText || message.text || '';
    const links: Array<{ href: string; text: string }> = [];
    const markdownLink = /\[([^\]\n]*)\]\(<?([^()\s<>]+)>?\)/g;
    let match: RegExpExecArray | null;
    while ((match = markdownLink.exec(text)) !== null) {
      const href = match[2] ?? '';
      if (isVideoFile(null, href)) links.push({ href, text: match[1] ?? '' });
    }
    const bareLink = /(https?:\/\/[^\s<>()]+|\/[A-Za-z0-9_./-]+\.(?:mp4|m4v|webm|mov|mkv|3gp))/gi;
    while ((match = bareLink.exec(text)) !== null) {
      const href = match[1] ?? '';
      if (isVideoFile(null, href) && !links.some((link) => link.href === href)) {
        links.push({ href, text: '' });
      }
    }
    for (const link of links) {
      if (!ownServerUrl(context.baseUrl, link.href)) continue;
      const artifact = artifactIdFromUrl(link.href);
      const name = link.text.trim() || nameFromUrl(link.href);
      result.push({
        id: artifact ? `art:${artifact}` : `url:${link.href}`,
        artifactId: artifact,
        name,
        mimeType: videoMimeFromName(link.href) ?? 'video/mp4',
        size: null,
        url: link.href,
        createdAt: messageContext.createdAt ?? null,
        origin: context.origin,
        showInChat: { botId: context.botId },
      });
    }
  }
  if (message.presentation) {
    for (const picture of picturesFromPresentation(message.presentation, {
      baseUrl: context.baseUrl,
      origin: context.origin,
      botId: context.botId,
      createdAt: messageContext.createdAt,
    })) {
      if (!isVideoFile(picture.mimeType, picture.name)) continue;
      result.push({
        id: picture.id,
        artifactId: picture.artifactId,
        name: picture.name,
        mimeType: picture.mimeType ?? videoMimeFromName(picture.name),
        size: picture.size,
        url: picture.url,
        createdAt: picture.createdAt,
        origin: context.origin,
        showInChat: { botId: context.botId },
      });
    }
  }
  const seen = new Set<string>();
  return result.filter((video) => {
    if (seen.has(video.id)) return false;
    seen.add(video.id);
    return true;
  });
}

/** Resolves a redirect target only when it stays on the owner's exact origin. */
export function resolveVideoRedirect(
  baseUrl: string | null,
  currentUrl: string,
  location: string,
): string | null {
  if (!baseUrl || !currentUrl || !location) return null;
  try {
    const resolved = new URL(location, currentUrl).toString();
    return serverUrlFor(baseUrl, resolved);
  } catch {
    return null;
  }
}

export type VideoPreflightFailure = 'address' | 'redirect' | 'network' | 'not_found' | 'refused';

export interface VideoFetchLike {
  status: number;
  headers: { get(name: string): string | null };
}

export type VideoPreflightResult =
  | { ok: true; source: { uri: string; headers: Record<string, string>; contentType: VideoContentType } }
  | { ok: false; reason: VideoPreflightFailure };

/**
 * Checks every redirect hop before the player gets the URL and the access key.
 * A hop off the owner's server is refused, never followed with the header.
 */
export async function preflightVideoSource(
  input: VideoSourceInput & {
    fetchImpl: (
      url: string,
      init: { method: string; headers: Record<string, string>; redirect: 'manual' },
    ) => Promise<VideoFetchLike>;
  },
): Promise<VideoPreflightResult> {
  const start = ownServerUrl(input.baseUrl, input.pathOrUrl);
  if (!start || !input.token) return { ok: false, reason: 'address' };
  let current = start;
  for (let hops = 0; hops <= 5; hops += 1) {
    let response: VideoFetchLike;
    try {
      response = await input.fetchImpl(current, {
        method: 'GET',
        headers: { Authorization: `Bearer ${input.token}`, Range: 'bytes=0-0' },
        redirect: 'manual',
      });
    } catch {
      return { ok: false, reason: 'network' };
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) return { ok: false, reason: 'redirect' };
      const next = resolveVideoRedirect(input.baseUrl, current, location);
      if (!next) return { ok: false, reason: 'redirect' };
      if (hops === 5) return { ok: false, reason: 'redirect' };
      current = next;
      continue;
    }
    if (response.status === 404) return { ok: false, reason: 'not_found' };
    if (response.status === 401 || response.status === 403) return { ok: false, reason: 'refused' };
    if (response.status >= 400) return { ok: false, reason: 'network' };
    const source = buildVideoSource({ ...input, pathOrUrl: current });
    if (!source) return { ok: false, reason: 'address' };
    return { ok: true, source };
  }
  return { ok: false, reason: 'redirect' };
}

/** First bytes that only a common video container starts with. */
export function looksLikeVideoBytes(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 4) return false;
  if (bytes.length >= 8 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) return true;
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return true;
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && (bytes[3] === 0xba || bytes[3] === 0xb3 || bytes[3] === 0xba)) return true;
  if (bytes[0] === 0x46 && bytes[1] === 0x4c && bytes[2] === 0x56) return true;
  return false;
}

export type VideoErrorKind = 'format' | 'not_found' | 'refused' | 'redirect' | 'network' | 'unknown';

export function videoErrorKind(message: string): VideoErrorKind {
  const text = String(message ?? '');
  if (/unsupported|codec|av01|decoder|format|container|not supported/i.test(text)) return 'format';
  if (/\b404\b|not found|no such file/i.test(text)) return 'not_found';
  if (/\b401\b|\b403\b|forbidden|unauthorized|refused|access denied/i.test(text)) return 'refused';
  if (/network|timeout|timed out|connection|offline|socket|failed to connect|host/i.test(text)) return 'network';
  return 'unknown';
}

export function videoErrorSentence(kind: VideoErrorKind): string {
  if (kind === 'format') return 'This video uses a format this phone cannot play.';
  if (kind === 'not_found') return 'The video was not found on your server.';
  if (kind === 'refused') return 'Your server refused access to this video.';
  if (kind === 'redirect') return 'This video was redirected to another server, so it was not played.';
  if (kind === 'network') return 'The connection was lost.';
  return 'This video cannot be played on this phone.';
}

/** Save progress as a percentage when the total size is known. */
export function saveProgressText(doneBytes: number, totalBytes: number | null | undefined): string | null {
  if (typeof totalBytes !== 'number' || !Number.isFinite(totalBytes) || totalBytes <= 0) return null;
  const done = Number.isFinite(doneBytes) && doneBytes > 0 ? doneBytes : 0;
  const percent = Math.min(100, Math.max(0, Math.floor((done / totalBytes) * 100)));
  return `${percent}%`;
}

/** Format seconds as 0:00 or 1:00:00. */
export function formatDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatMilliseconds(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '';
  return formatDuration(ms / 1000);
}

/** 10 seconds back or forward by double tap, kept between 0 and the length. */
export function seekBy(currentSeconds: number, deltaSeconds: number, durationSeconds: number): number {
  const cur = Number.isFinite(currentSeconds) ? currentSeconds : 0;
  const dur = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 0;
  const next = cur + deltaSeconds;
  if (next < 0) return 0;
  if (dur > 0 && next > dur) return dur;
  return next;
}

export const PLAYBACK_SPEEDS = [0.5, 1, 1.5, 2] as const;

export function nextPlaybackSpeed(current: number, direction: 1 | -1 = 1): number {
  const speeds = PLAYBACK_SPEEDS as readonly number[];
  let index = speeds.findIndex((speed) => Math.abs(speed - current) < 0.01);
  if (index < 0) index = 1;
  const next = Math.min(speeds.length - 1, Math.max(0, index + direction));
  return speeds[next] ?? 1;
}

/** True when a job result is already in a message, so the same file is never shown twice. */
export function jobFileInMessages(file: { id: string; name?: string }, messages: Array<{ attachments?: Artifact[]; text?: string; displayText?: string }>): boolean {
  for (const message of messages) {
    for (const attachment of message.attachments ?? []) {
      const url = attachment.url ?? '';
      if (url.includes(`/media/${file.id}/`) || url.includes(`/media/${file.id}`)) return true;
      if (attachment.id === file.id) return true;
    }
    const text = `${message.text ?? ''}\n${message.displayText ?? ''}`;
    if (text.includes(`/media/${file.id}/`)) return true;
  }
  return false;
}
