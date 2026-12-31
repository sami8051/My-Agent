// Library app search, sorting and the compact tile row on the All segment.

import type { MyAppSummary } from './my-apps-api.ts';

export type LibraryAppSort = 'newest' | 'oldest' | 'title';

export const APP_TILE_LIMIT = 8;

/** Apps in the Library for a search and a sort order, by name and description. */
export function filterLibraryApps(
  apps: MyAppSummary[],
  query: string,
  sort: LibraryAppSort,
): MyAppSummary[] {
  const q = query.trim().toLowerCase();
  const filtered = q
    ? apps.filter((app) => `${app.name} ${app.description}`.toLowerCase().includes(q))
    : [...apps];
  filtered.sort((a, b) => {
    if (sort === 'title') return a.name.localeCompare(b.name);
    const aTime = Date.parse(a.updatedAt || a.createdAt || '');
    const bTime = Date.parse(b.updatedAt || b.createdAt || '');
    const left = Number.isFinite(aTime) ? aTime : 0;
    const right = Number.isFinite(bTime) ? bTime : 0;
    return sort === 'oldest' ? left - right : right - left;
  });
  return filtered;
}

export interface AppTiles {
  apps: MyAppSummary[];
  hasMore: boolean;
}

/** The compact row of app tiles on All: newest first, at most eight, with See all. */
export function tilesForAll(apps: MyAppSummary[]): AppTiles {
  const sorted = filterLibraryApps(apps, '', 'newest');
  if (sorted.length <= APP_TILE_LIMIT) return { apps: sorted, hasMore: false };
  return { apps: sorted.slice(0, APP_TILE_LIMIT), hasMore: true };
}

export type LibrarySegment = 'all' | 'apps' | 'files' | 'media';
export type LibraryTypeFilter = '' | 'docs' | 'slides' | 'data' | 'images' | 'videos' | 'files';

export interface LibraryTypeOption {
  id: LibraryTypeFilter;
  label: string;
}

export const APPS_EMPTY_TEXT = 'Apps My Agent makes for you appear here. Ask for one in the chat.';
export const FILES_HEADING = 'Files';

const TYPE_OPTIONS: Record<LibraryTypeFilter, LibraryTypeOption> = {
  '': { id: '', label: 'All' },
  docs: { id: 'docs', label: 'Docs' },
  slides: { id: 'slides', label: 'Slides' },
  data: { id: 'data', label: 'Data' },
  images: { id: 'images', label: 'Images' },
  videos: { id: 'videos', label: 'Videos' },
  files: { id: 'files', label: 'Files' },
};

/**
 * The second filter row appears only when Files is chosen (TASK-18B 10):
 * All, Docs, Slides, Data, Files. Other segments show no type filter row.
 */
export function typeFilterOptionsForSegment(segment: LibrarySegment): LibraryTypeOption[] {
  if (segment === 'files') return [TYPE_OPTIONS[''], TYPE_OPTIONS.docs, TYPE_OPTIONS.slides, TYPE_OPTIONS.data, TYPE_OPTIONS.files];
  return [];
}

/** The Files heading is gone with the old filter row (TASK-18B 10). */
export function filesHeadingForSegment(segment: LibrarySegment): string | null {
  void segment;
  return null;
}
