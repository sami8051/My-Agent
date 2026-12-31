import net from 'node:net';
import path from 'node:path';

/** The windows-app folder. */
export const appRoot = path.resolve(import.meta.dirname, '..', '..');

/** The build work folder (default windows-app/work; the updater sets MY_AGENT_WORK_DIR). */
export function workDir() {
  return process.env.MY_AGENT_WORK_DIR
    ? path.resolve(process.env.MY_AGENT_WORK_DIR)
    : path.join(appRoot, 'work');
}

/** The prepared Nod build folder. */
export function nodDir() {
  return path.join(workDir(), 'nod');
}

/** A free port on 127.0.0.1. Tests never use fixed ports. */
export function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(predicate, timeoutMs = 5000, pollMs = 20) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await predicate()) return true;
    await sleep(pollMs);
  }
  return Boolean(await predicate());
}
