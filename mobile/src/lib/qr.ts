// Parses the connection QR code:
//   {"app":"my-agent","v":1,"address":"https://pc.example.ts.net","token":"..."}
// The address follows the same rules as typed input.

import { normalizeServerAddress } from './address.ts';

export type QrResult =
  | { ok: true; address: string; token: string }
  | { ok: false; error: string };

export const NOT_MY_AGENT_CODE = 'This is not a My Agent code.';

export function parseConnectQr(raw: string): QrResult {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return { ok: false, error: NOT_MY_AGENT_CODE };
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: NOT_MY_AGENT_CODE };
  }
  const data = payload as Record<string, unknown>;
  if (data.app !== 'my-agent' || data.v !== 1) {
    return { ok: false, error: NOT_MY_AGENT_CODE };
  }
  if (typeof data.address !== 'string' || !data.address.trim()) {
    return { ok: false, error: NOT_MY_AGENT_CODE };
  }
  if (typeof data.token !== 'string' || !data.token.trim()) {
    return { ok: false, error: NOT_MY_AGENT_CODE };
  }
  const normalized = normalizeServerAddress(data.address);
  if (!normalized.ok) return { ok: false, error: normalized.error };
  return { ok: true, address: normalized.url, token: data.token.trim() };
}
