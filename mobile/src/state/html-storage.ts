// Stored values of HTML files on the phone, keyed by the server address and
// the file's own artifact id. One file never sees another file's values.
// Removed on sign-out.

import { File, Paths } from 'expo-file-system';

import { MAX_HTML_STORAGE_BYTES, htmlStorageByteLength, type HtmlStorageMap } from '../lib/html-storage.ts';

interface StorageEnvelope {
  baseUrl: string;
  files: Record<string, HtmlStorageMap>;
}

const FILE = 'html-storage.json';

function file(): File {
  return new File(Paths.document, FILE);
}

function sanitizeMap(value: unknown): HtmlStorageMap {
  const map: HtmlStorageMap = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return map;
  for (const key of Object.keys(value as Record<string, unknown>)) {
    const entry = (value as Record<string, unknown>)[key];
    if (typeof entry === 'string') map[key] = entry;
  }
  return htmlStorageByteLength(map) <= MAX_HTML_STORAGE_BYTES ? map : {};
}

async function readEnvelope(baseUrl: string): Promise<Record<string, HtmlStorageMap>> {
  try {
    const target = file();
    if (!target.exists) return {};
    const parsed = JSON.parse(await target.text()) as StorageEnvelope;
    if (!parsed || parsed.baseUrl !== baseUrl || !parsed.files || typeof parsed.files !== 'object') return {};
    const files: Record<string, HtmlStorageMap> = {};
    for (const id of Object.keys(parsed.files)) {
      files[id] = sanitizeMap(parsed.files[id]);
    }
    return files;
  } catch {
    return {};
  }
}

export async function readHtmlStorage(baseUrl: string, artifactId: string): Promise<HtmlStorageMap> {
  if (!baseUrl || !artifactId) return {};
  const files = await readEnvelope(baseUrl);
  return { ...(files[artifactId] ?? {}) };
}

let writeChain: Promise<void> = Promise.resolve();

export function writeHtmlStorage(
  baseUrl: string,
  artifactId: string,
  values: HtmlStorageMap,
): Promise<void> {
  if (!baseUrl || !artifactId) return Promise.resolve();
  const run = writeChain
    .catch(() => undefined)
    .then(async () => {
      try {
        const files = await readEnvelope(baseUrl);
        files[artifactId] = sanitizeMap(values);
        const envelope: StorageEnvelope = { baseUrl, files };
        await file().write(JSON.stringify(envelope));
      } catch {
        // The stored values are best effort.
      }
    });
  writeChain = run;
  return run;
}

export async function deleteHtmlStorage(): Promise<void> {
  try {
    const target = file();
    if (target.exists) target.delete();
  } catch {
    // Nothing to delete.
  }
}
