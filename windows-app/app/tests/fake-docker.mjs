// Fake Docker for the About tests: reports one running container with a start
// time and version from the environment, so tests never touch real containers.
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_DOCKER_LOG)
  appendFileSync(process.env.FAKE_DOCKER_LOG, `${JSON.stringify(args)}\n`);
const started = process.env.FAKE_DOCKER_STARTED_AT || '2026-01-01T00:00:00Z';
const version = process.env.FAKE_DOCKER_VERSION || '1.42.0';
if (args[0] === 'ps') {
  process.stdout.write('myagentbuildfakecontainer\n');
  process.exit(0);
}
if (args[0] === 'inspect') {
  process.stdout.write(`${started}|n8nio/n8n:stable\n`);
  process.exit(0);
}
if (args[0] === 'image' && args[1] === 'inspect') {
  process.stdout.write(`${JSON.stringify({ 'org.opencontainers.image.version': version })}\n`);
  process.exit(0);
}
process.stderr.write(`fake docker: unexpected ${args.join(' ')}\n`);
process.exit(1);
