// File storage for the My apps cache. The envelope holds the server address so
// an answer from another server is never shown. Deleted on sign-out.
// One queue owns every write: callers hand in the change they want and the
// queue reads, updates and writes the file in order, so no update is lost.

import { File, Paths } from 'expo-file-system';
import {
  emptyMyAppsCache,
  parseMyAppsCache,
  serializeMyAppsCache,
  type MyAppsCache,
} from '../lib/my-apps-cache.ts';
import { createSerialQueue } from '../lib/serial-queue.ts';

const CACHE_FILE = 'my-apps-cache.json';
const writeQueue = createSerialQueue();

function cacheFile(): File {
  return new File(Paths.document, CACHE_FILE);
}

export async function readMyAppsCache(baseUrl: string): Promise<MyAppsCache | null> {
  try {
    const file = cacheFile();
    if (!file.exists) return null;
    return parseMyAppsCache(await file.text(), baseUrl);
  } catch {
    return null;
  }
}

async function writeNow(cache: MyAppsCache, isCurrent: () => boolean): Promise<void> {
  try {
    if (!isCurrent()) return;
    const file = cacheFile();
    await file.write(serializeMyAppsCache({ ...cache, savedAt: Date.now() }));
  } catch {
    // The cache is best effort. The app still works without it.
  }
}

/**
 * Reads the cache for this server, applies `update`, and writes the result.
 * All cache changes go through this queue, one at a time in call order.
 */
export function updateMyAppsCache(
  baseUrl: string,
  isCurrent: () => boolean,
  update: (cache: MyAppsCache) => MyAppsCache,
): Promise<void> {
  return writeQueue.run(async () => {
    if (!isCurrent()) return;
    try {
      const cached = await readMyAppsCache(baseUrl);
      const current = cached ?? emptyMyAppsCache(baseUrl);
      const next = update(current);
      await writeNow(next, isCurrent);
    } catch {
      // The cache is best effort. The app still works without it.
    }
  });
}

export function deleteMyAppsCache(): Promise<void> {
  return writeQueue.run(async () => {
    try {
      const file = cacheFile();
      if (file.exists) file.delete();
    } catch {
      // Nothing to delete.
    }
  });
}
