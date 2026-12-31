// Links that still point at removed pages open their new place.
// /make goes to the chat; /my-apps goes to the Library on Apps.
// Payment request links open the secure payment screen.
import { paymentRequestIdFromLink } from '../lib/payments';

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  const paymentId = paymentRequestIdFromLink(path);
  if (paymentId) return `/payment/${paymentId}`;
  let route = '';
  try {
    const parsed = new URL(path);
    route = parsed.pathname.replace(/\/+$/, '') || '/';
  } catch {
    const clean = path.split(/[?#]/)[0] ?? path;
    route = clean.replace(/\/+$/, '') || '/';
  }
  // /feed and /ideas are gone: a tap on an old link opens the chat.
  if (route === '/make' || route === 'make') return '/';
  if (route === '/feed' || route === 'feed' || route === '/ideas' || route === 'ideas') return '/';
  if (route === '/my-apps' || route === 'my-apps') return '/library?segment=apps';
  return path;
}
