// Builds the lists of pictures shown in the in-app viewer. Pure TypeScript:
// only pictures on the owner's server pass the address check, and every
// descriptor carries ids and server paths, never an access key.

import type { Artifact, ArtifactEntry, Message, Presentation } from '../api/types';
import { serverUrlFor } from './address.ts';
import { parseMarkdown, type Block, type Inline } from './markdown.ts';

export interface PictureContext {
  baseUrl: string | null;
  /** Where the picture comes from, shown in Details, for example "Chat" or "Library". */
  origin: string;
  /** Chat the picture belongs to for "Show in chat" and "Ask about this". */
  botId: string | null;
  createdAt?: string | null;
}

export interface PictureDescriptor {
  id: string;
  /** Server artifact id when known; used for the artifact request. */
  artifactId: string | null;
  name: string;
  /** Type from the server when known; the viewer detects the real type from bytes. */
  mimeType: string | null;
  size: number | null;
  /** Server path or same-origin address, already checked with serverUrlFor. */
  url: string;
  createdAt: string | null;
  alt: string;
  origin: string;
  showInChat: { botId: string | null } | null;
  /** Set when the picture was made by the Pictures and videos service. */
  media?: import('./video.ts').MediaMeta;
}

const ARTIFACT_CONTENT = /^\/api\/artifacts\/([^/?#]+)\/content/;

function mimeFromName(name: string): string | null {
  const lower = name.toLowerCase();
  if (/\.jpe?g$/.test(lower)) return 'image/jpeg';
  if (/\.png$/.test(lower)) return 'image/png';
  if (/\.webp$/.test(lower)) return 'image/webp';
  if (/\.gif$/.test(lower)) return 'image/gif';
  if (/\.avif$/.test(lower)) return 'image/avif';
  if (/\.bmp$/.test(lower)) return 'image/bmp';
  if (/\.svg$/.test(lower)) return 'image/svg+xml';
  return null;
}

/** Image or video type by file extension, for the card media check. */
function fileMimeFromName(name: string): string | null {
  const image = mimeFromName(name);
  if (image) return image;
  const lower = name.toLowerCase().split(/[?#]/)[0] ?? '';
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

function mimeFromRecord(record: Record<string, unknown>): string | null {
  const direct = record.mimeType;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const type = record.type;
  if (typeof type === 'string' && type.includes('/')) return type.trim();
  return null;
}

function nameFromUrl(url: string): string {
  try {
    const path = url.split(/[?#]/)[0] ?? '';
    const last = path.split('/').filter(Boolean).pop() ?? '';
    return last || 'Picture';
  } catch {
    return 'Picture';
  }
}

function artifactIdFromUrl(url: string): string | null {
  try {
    const path = url.startsWith('/') ? url.split(/[?#]/)[0] ?? url : new URL(url).pathname;
    const match = ARTIFACT_CONTENT.exec(path);
    return match ? decodeURIComponent(match[1] ?? '') || null : null;
  } catch {
    return null;
  }
}

/** Server path for a picture address, or null when it is not on the server. */
export function checkedServerUrl(baseUrl: string | null, url: string): string | null {
  if (!baseUrl || !url) return null;
  return serverUrlFor(baseUrl, url);
}

export function artifactUrl(artifactId: string): string {
  return `/api/artifacts/${encodeURIComponent(artifactId)}/content`;
}

function descriptorForUrl(input: {
  url: string;
  baseUrl: string | null;
  name: string;
  alt: string;
  mimeType?: string | null;
  size?: number | null;
  createdAt?: string | null;
  origin: string;
  botId: string | null;
  idSuffix?: string;
}): PictureDescriptor | null {
  if (!checkedServerUrl(input.baseUrl, input.url)) return null;
  const artifactId = artifactIdFromUrl(input.url);
  const id = artifactId ? `art:${artifactId}` : `url:${input.url}`;
  const name = input.name.trim() || input.alt.trim() || nameFromUrl(input.url);
  return {
    id,
    artifactId,
    name,
    mimeType: input.mimeType ?? fileMimeFromName(input.url) ?? fileMimeFromName(name),
    size: input.size ?? null,
    url: input.url,
    createdAt: input.createdAt ?? null,
    alt: input.alt.trim() || name,
    origin: input.origin,
    showInChat: { botId: input.botId },
  };
}

/** Descriptor for a message attachment of an image type. */
export function pictureFromArtifact(
  artifact: Artifact,
  context: PictureContext,
  extra: { name?: string; alt?: string } = {},
): PictureDescriptor | null {
  if (!checkedServerUrl(context.baseUrl, artifact.url)) return null;
  const id = `art:${artifact.id}`;
  const name = extra.name?.trim() || artifact.name || 'Picture';
  return {
    id,
    artifactId: artifact.id,
    name,
    mimeType: artifact.mimeType || mimeFromName(artifact.name),
    size: Number.isFinite(artifact.size) ? artifact.size : null,
    url: artifact.url,
    createdAt: context.createdAt ?? null,
    alt: extra.alt?.trim() || name,
    origin: context.origin,
    showInChat: { botId: context.botId },
  };
}

/** Descriptor for one picture field of a card, or null when it is not on our server. */
export function pictureForPresentationImage(
  image: unknown,
  context: PictureContext,
  fallbackName: string,
): PictureDescriptor | null {
  return presentationImage(image, context, fallbackName, 'card');
}

function presentationImage(
  image: unknown,
  context: PictureContext,
  fallbackName: string,
  idSuffix: string,
): PictureDescriptor | null {
  if (typeof image === 'string') {
    return descriptorForUrl({
      url: image,
      baseUrl: context.baseUrl,
      name: fallbackName,
      alt: fallbackName,
      createdAt: context.createdAt,
      origin: context.origin,
      botId: context.botId,
      idSuffix,
    });
  }
  if (image && typeof image === 'object' && !Array.isArray(image)) {
    const record = image as Record<string, unknown>;
    if (typeof record.artifactId === 'string' && record.artifactId) {
      const alt = typeof record.alt === 'string' && record.alt.trim() ? record.alt.trim() : fallbackName;
      const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : alt;
      const url = artifactUrl(record.artifactId);
      return descriptorForUrl({
        url,
        baseUrl: context.baseUrl,
        name,
        alt,
        mimeType: mimeFromRecord(record),
        createdAt: context.createdAt,
        origin: context.origin,
        botId: context.botId,
      });
    }
  }
  return null;
}

/**
 * All pictures of a rich card, in the order they appear:
 * image card, item pictures, map tiles, compare column pictures, booking photos.
 */
export function picturesFromPresentation(
  presentation: Presentation | null | undefined,
  context: PictureContext,
): PictureDescriptor[] {
  if (!presentation) return [];
  const value = presentation as Presentation & Record<string, unknown>;
  const found: Array<PictureDescriptor | null> = [];
  const type = value.type;
  if (type === 'image') {
    const alt = typeof value.alt === 'string' && value.alt.trim() ? value.alt.trim() : value.title || 'Picture';
    const info = value as Record<string, unknown>;
    found.push(
      presentationImage(
        {
          artifactId: value.artifactId,
          alt,
          ...(typeof info.mimeType === 'string' ? { mimeType: info.mimeType } : {}),
          ...(typeof info.name === 'string' ? { name: info.name } : {}),
        },
        context,
        alt,
        'image',
      ),
    );
  }
  if (type === 'items') {
    const items = Array.isArray(value.items) ? value.items : [];
    items.forEach((item, index) => {
      if (!item || typeof item !== 'object') return;
      const record = item as { image?: unknown; title?: unknown };
      const title = typeof record.title === 'string' && record.title.trim() ? record.title.trim() : 'Picture';
      found.push(presentationImage(record.image, context, title, `item-${index}`));
    });
    const map = value.map;
    if (map && typeof map === 'object' && typeof (map as { tiles?: unknown }).tiles !== 'undefined') {
      const tiles = (map as { tiles?: unknown }).tiles;
      if (Array.isArray(tiles)) {
        tiles.forEach((tile, index) => {
          const record = tile as { artifactId?: unknown; alt?: unknown };
          const alt = typeof record.alt === 'string' && record.alt.trim() ? record.alt.trim() : 'Map';
          found.push(presentationImage({ artifactId: record.artifactId, alt }, context, alt, `map-${index}`));
        });
      }
    }
  }
  if (type === 'compare') {
    const columns = Array.isArray(value.columns) ? value.columns : [];
    columns.forEach((column, index) => {
      if (!column || typeof column !== 'object') return;
      const record = column as { image?: unknown; label?: unknown };
      const label = typeof record.label === 'string' && record.label.trim() ? record.label.trim() : 'Picture';
      found.push(presentationImage(record.image, context, label, `column-${index}`));
    });
  }
  const photos: Array<{ photo: unknown; index: number }> = [];
  if (type === 'booking') {
    if (Array.isArray(value.photos)) value.photos.forEach((photo, index) => photos.push({ photo, index }));
    if (Array.isArray(value.alternatives)) {
      (value.alternatives as unknown[]).forEach((alternative, altIndex) => {
        if (!alternative || typeof alternative !== 'object') return;
        const list = (alternative as { photos?: unknown }).photos;
        if (Array.isArray(list)) list.forEach((photo, index) => photos.push({ photo, index: altIndex * 10 + index }));
      });
    }
  }
  for (const entry of photos) {
    found.push(presentationImage(entry.photo, context, 'Picture', `photo-${entry.index}`));
  }
  return uniquePictures(found);
}

/** Descriptor for a Markdown picture, or null when it is not on our server. */
export function pictureFromMarkdown(href: string, alt: string, context: PictureContext): PictureDescriptor | null {
  const name = alt.trim() || nameFromUrl(href);
  return descriptorForUrl({
    url: href,
    baseUrl: context.baseUrl,
    name,
    alt: alt.trim() || 'Picture',
    createdAt: context.createdAt ?? null,
    origin: context.origin,
    botId: context.botId,
  });
}

function inlineImages(text: string): Array<{ alt: string; href: string }> {
  const blocks: Block[] = parseMarkdown(text);
  const result: Array<{ alt: string; href: string }> = [];
  const visit = (tokens: Inline[]) => {
    for (const token of tokens) {
      if (token.type === 'image') result.push({ alt: token.text, href: token.href });
    }
  };
  for (const block of blocks) {
    if (block.type === 'paragraph') block.lines.forEach(visit);
    else if (block.type === 'heading' || block.type === 'quote') visit(block.inlines);
    else if (block.type === 'list') block.items.forEach(visit);
  }
  return result;
}

/** All pictures of one message: attachments, Markdown pictures on our server and card pictures. */
export function picturesFromMessage(message: Message, context: PictureContext): PictureDescriptor[] {
  const result: PictureDescriptor[] = [];
  const messageContext: PictureContext = { ...context, createdAt: message.createdAt ?? context.createdAt ?? null };
  for (const attachment of message.attachments ?? []) {
    if (!attachment || typeof attachment !== 'object') continue;
    const mime = (attachment.mimeType ?? '').toLowerCase();
    const isImage = mime.startsWith('image/') || Boolean(mimeFromName(attachment.name ?? ''));
    if (!isImage) continue;
    const picture = pictureFromArtifact(attachment, messageContext);
    if (picture) result.push(picture);
  }
  if (message.role === 'assistant') {
    const text = message.displayText || message.text || '';
    inlineImages(text).forEach((image) => {
      const picture = pictureFromMarkdown(image.href, image.alt, messageContext);
      if (picture) result.push(picture);
    });
  }
  if (message.presentation) {
    result.push(...picturesFromPresentation(message.presentation, messageContext));
  }
  return uniquePictures(result);
}

/** Removes repeated pictures, keeping the first place of each. */
export function uniquePictures(pictures: Array<PictureDescriptor | null | undefined>): PictureDescriptor[] {
  const seen = new Set<string>();
  const result: PictureDescriptor[] = [];
  for (const picture of pictures) {
    if (!picture || seen.has(picture.id)) continue;
    seen.add(picture.id);
    result.push(picture);
  }
  return result;
}

function timeOf(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/** All pictures of a chat's loaded messages, oldest first. */
export function collectChatPictures(messages: Message[], context: PictureContext): PictureDescriptor[] {
  const ordered = messages.map((message, index) => ({
    message,
    index,
    time: timeOf(message.createdAt),
  }));
  ordered.sort((a, b) => {
    if (a.time !== null && b.time !== null && a.time !== b.time) return a.time - b.time;
    return a.index - b.index;
  });
  const all: PictureDescriptor[] = [];
  for (const entry of ordered) {
    all.push(...picturesFromMessage(entry.message, context));
  }
  return uniquePictures(all);
}

/** Descriptor for one picture entry in the Library. */
export function pictureFromLibraryEntry(entry: ArtifactEntry, context: PictureContext): PictureDescriptor | null {
  const mime = (entry.artifact.mimeType ?? '').toLowerCase();
  if (!mime.startsWith('image/') && !mimeFromName(entry.artifact.name ?? '')) return null;
  const picture = pictureFromArtifact(entry.artifact, {
    ...context,
    createdAt: entry.createdAt ?? context.createdAt ?? null,
  }, { name: entry.title || entry.artifact.name, alt: entry.title || entry.artifact.name });
  if (!picture) return null;
  return { ...picture, id: `art:${entry.artifact.id}` };
}

export function isImageMime(mimeType: string | null | undefined, name?: string | null): boolean {
  const mime = (mimeType ?? '').toLowerCase();
  if (mime.startsWith('image/')) return true;
  return Boolean(mimeFromName(name ?? ''));
}

/** The Artifact shape the server calls expect, built from one descriptor. */
export function artifactForPicture(picture: PictureDescriptor): Artifact {
  return {
    id: picture.artifactId ?? picture.id,
    name: picture.name,
    mimeType: picture.mimeType ?? 'application/octet-stream',
    size: picture.size ?? 0,
    url: picture.url,
  };
}
