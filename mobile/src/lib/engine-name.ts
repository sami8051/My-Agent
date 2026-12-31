// Shows "My Agent" instead of the engine name the server writes about itself.
// One function, used where server answers are read, and one recursive helper
// that leaves messages, file names, addresses, ids and code blocks alone.

const ENGINE_WORD = /(?<![A-Za-z0-9])Nod(['’]s)?(?![A-Za-z0-9])/gi;

/** Replaces every whole word "Nod" (also "Nod's", "Nod’s") with "My Agent". */
export function renameEngineText(text: string): string {
  if (!text) return text;
  return text.replace(ENGINE_WORD, (_match, possessive: string | undefined) =>
    possessive ? "My Agent's" : 'My Agent',
  );
}

const KEEP_KEYS = new Set([
  'id',
  'url',
  'href',
  'path',
  'name',
  'file',
  'file_name',
  'fileName',
  'filename',
  'text',
  'displayText',
  'audioCaption',
  'code',
  'html',
  'avatar',
  'icon',
  'token',
  'slug',
  'mimeType',
]);

function keepKey(key: string): boolean {
  if (KEEP_KEYS.has(key)) return true;
  if (key === 'id' || key.endsWith('Id') || key.endsWith('ID')) return true;
  if (key.endsWith('Url') || key.endsWith('url')) return true;
  return false;
}

/**
 * Renames engine text in a parsed server answer. Strings under message and
 * file fields stay as they are. Returns a new value.
 */
export function renameServerAnswer<T>(value: T, key?: string): T {
  if (key !== undefined && keepKey(key)) return value;
  if (typeof value === 'string') return renameEngineText(value) as T;
  if (Array.isArray(value)) return value.map((entry) => renameServerAnswer(entry)) as T;
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [entryKey, entryValue] of Object.entries(value as Record<string, unknown>)) {
      result[entryKey] = renameServerAnswer(entryValue, entryKey);
    }
    return result as T;
  }
  return value;
}
