// Last known name, icon and description of each app, kept on the phone for
// app cards in the chat when the PC cannot be reached or the app was deleted.

import { File, Paths } from 'expo-file-system';

export interface KnownApp {
  id: string;
  name: string;
  icon: string;
  description: string;
}

interface KnownEnvelope {
  baseUrl: string;
  apps: KnownApp[];
}

const FILE = 'known-apps.json';

function file(): File {
  return new File(Paths.document, FILE);
}

export async function readKnownApps(baseUrl: string): Promise<Record<string, KnownApp>> {
  try {
    const target = file();
    if (!target.exists) return {};
    const parsed = JSON.parse(await target.text()) as KnownEnvelope;
    if (!parsed || parsed.baseUrl !== baseUrl || !Array.isArray(parsed.apps)) return {};
    const map: Record<string, KnownApp> = {};
    for (const app of parsed.apps) {
      if (app && typeof app.id === 'string' && app.id) map[app.id] = app;
    }
    return map;
  } catch {
    return {};
  }
}

export async function rememberKnownApps(
  baseUrl: string,
  apps: Array<{ id: string; name: string; icon: string; description: string }>,
): Promise<Record<string, KnownApp>> {
  const current = await readKnownApps(baseUrl);
  const map: Record<string, KnownApp> = { ...current };
  for (const app of apps) {
    map[app.id] = {
      id: app.id,
      name: app.name,
      icon: app.icon || '📱',
      description: app.description || '',
    };
  }
  try {
    await file().write(JSON.stringify({ baseUrl, apps: Object.values(map) } satisfies KnownEnvelope));
  } catch {
    // Best effort.
  }
  return map;
}

export async function deleteKnownApps(): Promise<void> {
  try {
    const target = file();
    if (target.exists) target.delete();
  } catch {
    // Nothing to delete.
  }
}
