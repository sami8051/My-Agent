// Tells the screens behind the full-screen picture viewer that the viewer is
// open, so TalkBack cannot reach the chat underneath it.

let open = false;
const listeners = new Set<() => void>();

export function isViewerOpen(): boolean {
  return open;
}

export function setViewerOpen(value: boolean): void {
  const next = Boolean(value);
  if (open === next) return;
  open = next;
  for (const listener of [...listeners]) listener();
}

export function subscribeViewerOpen(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
