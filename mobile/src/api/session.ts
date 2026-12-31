// Session storage. The token lives only in SecureStore and in this module's
// memory. It is never put in React state, logs, URLs or error messages.

import * as SecureStore from 'expo-secure-store';

const SERVER_KEY = 'myagent.server';
const TOKEN_KEY = 'myagent.token';

export interface Session {
  baseUrl: string;
  token: string;
}

let current: Session | null = null;

export function getSession(): Session | null {
  return current;
}

export function getBaseUrl(): string | null {
  return current?.baseUrl ?? null;
}

export function setSession(session: Session): void {
  current = session;
}

export function clearSession(): void {
  current = null;
}

/** Reads the remembered connection from SecureStore into memory. */
export async function loadSession(): Promise<{ baseUrl: string; hasToken: boolean } | null> {
  try {
    const [baseUrl, token] = await Promise.all([
      SecureStore.getItemAsync(SERVER_KEY),
      SecureStore.getItemAsync(TOKEN_KEY),
    ]);
    if (!baseUrl || !token) return null;
    current = { baseUrl, token };
    return { baseUrl, hasToken: true };
  } catch {
    return null;
  }
}

/** Stores the connection after a successful connection test. */
export async function saveSession(session: Session): Promise<void> {
  await Promise.all([
    SecureStore.setItemAsync(SERVER_KEY, session.baseUrl),
    SecureStore.setItemAsync(TOKEN_KEY, session.token),
  ]);
  current = session;
}

export async function forgetSession(): Promise<void> {
  current = null;
  try {
    await Promise.all([SecureStore.deleteItemAsync(SERVER_KEY), SecureStore.deleteItemAsync(TOKEN_KEY)]);
  } catch {
    // Nothing else to do: the in-memory session is already gone.
  }
}

export async function readStoredServerAddress(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(SERVER_KEY);
  } catch {
    return null;
  }
}

export async function saveStoredServerAddress(baseUrl: string): Promise<void> {
  try {
    await SecureStore.setItemAsync(SERVER_KEY, baseUrl);
  } catch {
    // Keep the in-memory session working even when storage fails.
  }
}
