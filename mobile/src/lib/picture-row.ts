// In-memory rows of pictures opened in the viewer. The route carries only ids
// (the row id and the tapped picture id), never a picture address.

import type { PictureDescriptor } from './picture';
import { uuidv4 } from './ids';

export interface PictureRow {
  id: string;
  pictures: PictureDescriptor[];
  /** Loads more pictures near the end of the row (Library pages). */
  loadMore?: () => Promise<PictureDescriptor[]>;
  /** True when the row has more pages to load. */
  hasMore?: boolean;
  source: 'chat' | 'library' | 'card' | 'composer';
}

const rows = new Map<string, PictureRow>();

export function registerPictureRow(input: Omit<PictureRow, 'id'>): PictureRow {
  const id = uuidv4();
  const row: PictureRow = { ...input, id };
  rows.set(id, row);
  // Keep only the most recent rows so a long session does not hold old lists.
  while (rows.size > 12) {
    const oldest = rows.keys().next().value as string | undefined;
    if (!oldest) break;
    rows.delete(oldest);
  }
  return row;
}

export function getPictureRow(id: string | null | undefined): PictureRow | null {
  if (!id) return null;
  return rows.get(id) ?? null;
}

export function updatePictureRow(id: string, pictures: PictureDescriptor[], hasMore?: boolean): void {
  const row = rows.get(id);
  if (!row) return;
  row.pictures = pictures;
  if (hasMore !== undefined) row.hasMore = hasMore;
}

export function clearPictureRows(): void {
  rows.clear();
}
