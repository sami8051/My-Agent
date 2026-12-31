// One-tap OpenRouter connect for cards in a chat and model choosers.
// Opens the server's sign-in link in the browser, then checks the key status
// after the owner comes back. Returns true only when a key is really saved.

import * as WebBrowser from 'expo-web-browser';

import type { ApiClient } from '../api/client';
import { openRouterAuthUrl } from './make';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Opens the OpenRouter link and waits until the server reports a saved key. */
export async function connectOpenRouterNow(
  api: ApiClient,
  options: { attempts?: number; delayMs?: number } = {},
): Promise<boolean> {
  const answer = await api.connectMediaKey();
  const url = openRouterAuthUrl(answer?.url);
  if (!url) throw new Error('The service did not send a safe OpenRouter address. Try again.');
  await WebBrowser.openBrowserAsync(url);
  const attempts = Math.max(1, options.attempts ?? 6);
  const delayMs = Math.max(0, options.delayMs ?? 500);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const status = await api.getMediaKeyStatus();
      if (status.set) return true;
    } catch {
      // Try again until the attempts run out.
    }
    if (attempt + 1 < attempts) await wait(delayMs);
  }
  return false;
}
