// Build the prepared My Agent geometry with the same clay code the page uses.
// Usage: node work/clay-geometry-gen.mjs [nodDir]
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const nodDir = resolve(process.argv[2] || 'work/nod');
const clayDir = join(nodDir, 'src', 'web', 'lib', 'clay');
const { myAgent } = await import(pathToFileURL(join(clayDir, 'my-agent.js')).href);
const { build } = await import(pathToFileURL(join(clayDir, 'mesh.js')).href);

const start = performance.now();
const mesh = build(myAgent.parts(), 'my-agent', -0.48, { overlap: true, shade: true });
const ms = performance.now() - start;
const bytes = Buffer.from(mesh.data.buffer, mesh.data.byteOffset, mesh.data.byteLength);
const out = {
  stride: mesh.stride,
  count: mesh.count,
  faces: mesh.faces,
  low: mesh.low,
  high: mesh.high,
  shadow: mesh.shadow,
  overlapping: mesh.overlapping,
  refolded: mesh.refolded,
  split: mesh.split,
  data: bytes.toString('base64'),
};
const publicDir = join(nodDir, 'public', 'clay');
mkdirSync(publicDir, { recursive: true });
const target = join(publicDir, 'my-agent-data.json');
writeFileSync(target, JSON.stringify(out) + '\n');
const old = join(clayDir, 'my-agent-data.js');
if (existsSync(old)) rmSync(old);
console.log(
  `clay geometry: ${mesh.faces} faces, ${bytes.length} bytes in ${ms.toFixed(1)} ms -> ${target}`,
);
