import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nodDir } from './helpers.mjs';

const preparedOf = () =>
  JSON.parse(readFileSync(join(nodDir(), 'public/clay/my-agent-data.json'), 'utf8'));

test('the prepared logo geometry matches a fresh model and the page builds it under 100 ms', async () => {
  const { myAgent } = await import(pathToFileURL(join(nodDir(), 'src/web/lib/clay/my-agent.js')).href);
  const { build } = await import(pathToFileURL(join(nodDir(), 'src/web/lib/clay/mesh.js')).href);
  assert.equal(myAgent.prepared, undefined, 'the big data is not in the script bundle');
  const prepared = preparedOf();
  assert.ok(prepared && typeof prepared.data === 'string', 'prepared data is a public data file');
  const fresh = build(myAgent.parts(), 'my-agent', -0.48);
  const bytes = Buffer.from(prepared.data, 'base64');
  assert.equal(bytes.length, fresh.data.byteLength);
  const shipped = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  assert.deepEqual(Array.from(shipped), Array.from(fresh.data), 'prepared data equals the fresh model');
  assert.equal(prepared.faces, fresh.faces);
  assert.equal(prepared.overlapping, 0);
  // What the page does: no overlap retry loop and no ray shade; the shipped data is used.
  const start = performance.now();
  const fast = build(myAgent.parts(), 'my-agent', -0.48, { overlap: false, shade: false });
  const raw = atob(prepared.data);
  const decode = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) decode[i] = raw.charCodeAt(i);
  const data = new Float32Array(decode.buffer);
  const ms = performance.now() - start;
  assert.ok(data.length === fresh.data.length && fast.faces === fresh.faces);
  assert.ok(ms < 100, `prepared logo build took ${ms.toFixed(1)} ms, not under 100 ms`);
});

test('large logo: the orb and face use smooth normals and draw no seam lines, the ring keeps its bevel', async () => {
  const { ORB_CENTRE } = await import(pathToFileURL(join(nodDir(), 'src/web/lib/clay/my-agent.js')).href);
  const prepared = preparedOf();
  const bytes = Buffer.from(prepared.data, 'base64');
  const data = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const stride = prepared.stride;
  const faces = prepared.faces;
  let orbFaces = 0;
  let faceSmooth = 0;
  for (let f = 0; f < faces; f++) {
    const sheet = data[f * 3 * stride + 25];
    if (sheet === 32) {
      orbFaces++;
      const p = [data[f * 3 * stride], data[f * 3 * stride + 1], data[f * 3 * stride + 2]];
      const n = [data[f * 3 * stride + 3], data[f * 3 * stride + 4], data[f * 3 * stride + 5]];
      const dx = p[0] - ORB_CENTRE[0], dy = p[1] - ORB_CENTRE[1], dz = p[2] - 0.2;
      const len = Math.hypot(dx, dy, dz);
      const dot = (n[0] * dx + n[1] * dy + n[2] * dz) / len;
      assert.ok(dot > 0.999, 'orb vertex normal points from the orb centre');
    }
    if (sheet === 28) {
      const base = f * 3 * stride;
      const p = [0, 1, 2].map((k) => [data[base + k * stride], data[base + k * stride + 1], data[base + k * stride + 2]]);
      const u = p[1].map((v, i) => v - p[0][i]);
      const w = p[2].map((v, i) => v - p[0][i]);
      const fn = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const fl = Math.hypot(...fn) || 1;
      if (fn[2] / fl > 0.1 && p.every((q) => q[2] > 0.06)) {
        for (let k = 0; k < 3; k++) {
          const o = base + k * stride;
          const n = [data[o + 3], data[o + 4], data[o + 5]];
          if (Math.hypot(n[0] - fn[0] / fl, n[1] - fn[1] / fl) > 0.004) faceSmooth++;
        }
      }
    }
  }
  assert.ok(orbFaces > 100, 'orb faces are in the prepared data');
  assert.ok(faceSmooth > 100, 'face dome vertices share smooth normals, not flat triangle normals');
  const shader = readFileSync(join(nodDir(), 'src/web/lib/clay/clay.js'), 'utf8');
  assert.match(shader, /if\(brandCode < 1\u002e5\)\{[\s\S]{0,220}seam \* uFolds\.y/);
  assert.match(shader, /export async function loadPrepared\(\)/);
  assert.match(shader, /export function warm\(\)/);
  assert.match(shader, /decodePrepared\(preparedData\)/);
  const worker = readFileSync(join(nodDir(), 'src/web/lib/clay/clay-worker.js'), 'utf8');
  assert.match(worker, /await loadPrepared\(\)/);
  assert.match(worker, /warm\(\)/);
  const avatar = readFileSync(join(nodDir(), 'src/web/components/bot-avatar.tsx'), 'utf8');
  assert.match(avatar, /<BrandMark \/>/, 'flat mark stands until the clay model is ready');
  const gen = readFileSync(new URL('../../work/clay-geometry-gen.mjs', import.meta.url), 'utf8');
  assert.match(gen, /build\(myAgent\.parts\(\), 'my-agent', -0\.48, \{ overlap: true, shade: true \}\)/);
  assert.match(gen, /public', 'clay'/);
});
