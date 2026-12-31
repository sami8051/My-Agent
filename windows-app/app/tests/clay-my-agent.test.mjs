// Tests for the My Agent clay logo character (TASK-2J): the model builds and
// is closed within its face budget, its ring outline follows the logo geometry,
// the orb returns to its corner after working, and no config gives the old one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { nodDir } from './helpers.mjs';

const clayDir = join(nodDir(), 'src', 'web', 'lib', 'clay');
const load = (name) => import(pathToFileURL(join(clayDir, name)).href);

// The leanest budget for the logo character: the ring alone needs about 400
// faces at the required 28+ outside steps; the face and orb add about 250.
const FACE_BUDGET = 800;

test('the My Agent model builds, is closed and stays in the face budget', async () => {
  const { MODELS, FLOOR } = await load('models.js');
  const { build } = await load('mesh.js');
  assert.ok(MODELS['my-agent'], 'the my-agent model exists');
  assert.equal(Object.hasOwn(MODELS, 'nod'), false, 'the old nod model is gone');
  const parts = MODELS['my-agent'].parts();
  assert.equal(parts.length, 3, 'ring, face and orb');
  parts.forEach((part, index) => {
    const directed = new Map();
    for (const [a, b, c] of part.f) {
      for (const [u, w] of [
        [a, b],
        [b, c],
        [c, a],
      ]) {
        const key = `${u},${w}`;
        directed.set(key, (directed.get(key) || 0) + 1);
      }
    }
    for (const [key, count] of directed) {
      const [u, w] = key.split(',');
      assert.equal(count, 1, `part ${index}: edge ${key} is used twice`);
      assert.equal(directed.get(`${w},${u}`), 1, `part ${index}: edge ${key} is open or flipped`);
    }
  });
  const mesh = build(parts, 'my-agent', FLOOR);
  assert.ok(mesh.faces > 0);
  assert.ok(
    mesh.faces <= FACE_BUDGET,
    `${mesh.faces} faces is over the ${FACE_BUDGET} face budget`,
  );
});

test('the ring outline lies on the logo geometry and the orb is the logo orb', async () => {
  const { ringOutline, SCALE, CENTRE_Y, ORB_CENTRE, ORB_RADIUS, GAP_RADIUS, RING_RADIUS, myAgent } =
    await load('my-agent.js');
  assert.ok(Math.abs(SCALE * 38.5 - 0.475) < 1e-12, 'outer radius is 0.475 of the engine');
  assert.ok(Math.abs(RING_RADIUS - 0.475) < 1e-12);
  assert.ok(Math.abs(ORB_CENTRE[0] - (71.92 - 50) * SCALE) < 1e-12);
  assert.ok(Math.abs(ORB_CENTRE[1] - (CENTRE_Y + (50 - 28.08) * SCALE)) < 1e-12);
  assert.ok(Math.abs(ORB_RADIUS - 10 * SCALE) < 1e-12);
  assert.ok(Math.abs(GAP_RADIUS - 16.5 * SCALE) < 1e-12);

  const outline = ringOutline();
  assert.ok(outline.length >= 28, 'at least 28 outline points');
  const at = (u, v) => [u * SCALE, CENTRE_Y + v * SCALE];
  const outerCentre = [0, CENTRE_Y];
  const cornerOutCentre = at(-29.5, -29.5);
  const cornerInCentre = at(-22, -22);
  const segDist = (p, a, b) => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
    return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
  };
  const circleDist = (p, c, r) => Math.abs(Math.hypot(p[0] - c[0], p[1] - c[1]) - r);
  for (const point of outline) {
    const logoU = point[0] / SCALE;
    const logoV = (point[1] - CENTRE_Y) / SCALE;
    const radius = Math.hypot(point[0] - outerCentre[0], point[1] - outerCentre[1]);
    const distances = [
      Math.abs(radius - 0.475),
      Math.abs(radius - 23.5 * SCALE),
      circleDist(point, ORB_CENTRE, GAP_RADIUS),
      segDist(point, at(-38.5, -29.5), at(-38.5, 0)),
      segDist(point, at(-38.5, -38.5), at(-29.5, -38.5)),
      circleDist(point, cornerOutCentre, 9 * SCALE),
      segDist(point, at(-23.5, -22), at(-23.5, 0)),
      segDist(point, at(-23.5, -23.5), at(-22, -23.5)),
      circleDist(point, cornerInCentre, 1.5 * SCALE),
    ];
    const nearest = Math.min(...distances);
    assert.ok(nearest <= 0.01, `outline point (${logoU.toFixed(2)}, ${logoV.toFixed(2)}) is off the logo by ${nearest}`);
    const fromOrb = Math.hypot(point[0] - ORB_CENTRE[0], point[1] - ORB_CENTRE[1]);
    assert.ok(fromOrb >= GAP_RADIUS - 1e-9, 'the ring is cut away inside the gap');
  }
  // The square corner and both concave gap ends really are in the outline.
  const near = (p, c, r) => Math.abs(Math.hypot(p[0] - c[0], p[1] - c[1]) - r) < 1e-6;
  assert.ok(outline.some((p) => near(p, cornerOutCentre, 9 * SCALE)), 'outer corner arc');
  assert.ok(outline.some((p) => near(p, cornerInCentre, 1.5 * SCALE)), 'inner corner arc');
  assert.ok(outline.some((p) => near(p, ORB_CENTRE, GAP_RADIUS)), 'gap arc');

  // The orb part sits on the logo orb: centre and radius within 0.01.
  const orb = myAgent.parts()[2];
  const centre = orb.v.reduce(
    (a, p) => [a[0] + p[0] / orb.v.length, a[1] + p[1] / orb.v.length, a[2] + p[2] / orb.v.length],
    [0, 0, 0],
  );
  assert.ok(Math.hypot(centre[0] - ORB_CENTRE[0], centre[1] - ORB_CENTRE[1]) < 0.01);
  const reach = Math.max(
    ...orb.v.map((p) => Math.hypot(p[0] - centre[0], p[1] - centre[1], p[2] - centre[2])),
  );
  assert.ok(Math.abs(reach - ORB_RADIUS) < 0.01, `orb reach ${reach} is not ${ORB_RADIUS}`);
  // The orb floats in front of the ring.
  const ringFront = Math.max(...myAgent.parts()[0].v.map((p) => p[2]));
  assert.ok(centre[2] > ringFront, 'the orb is in front of the ring');
});

test('the orb travels around the ring while working and returns to its corner', async () => {
  if (!globalThis.window) {
    globalThis.window = { matchMedia: () => ({ matches: false }), addEventListener() {} };
  }
  if (!globalThis.document) globalThis.document = { hidden: false, addEventListener() {} };
  if (!globalThis.requestAnimationFrame) globalThis.requestAnimationFrame = () => 0;
  if (!globalThis.cancelAnimationFrame) globalThis.cancelAnimationFrame = () => {};
  const { Rig, restPose } = await load('rig.js');
  assert.equal(restPose().orbit, 0, 'the rest pose has the orb in its corner');
  const rig = new Rig();
  // Even travel: a full turn in 2.4 s.
  rig.setState('working');
  for (const [time, angle] of [
    [0.3, Math.PI / 4],
    [0.6, Math.PI / 2],
    [1.2, Math.PI],
    [1.8, (3 * Math.PI) / 2],
    [2.4, 0],
  ]) {
    rig.st = time;
    const pose = rig.step(0);
    assert.ok(Math.abs(pose.orbit - angle) < 1e-9, `at ${time}s the orb is at ${pose.orbit} not ${angle}`);
  }
  // Working for a while, then idle: the orb comes back exactly to its corner.
  rig.setState('working');
  let pose = restPose();
  for (let i = 0; i < 30; i++) pose = rig.step(1 / 30);
  assert.ok(pose.orbit > 1, 'the orb moved while working');
  rig.setState('idle');
  for (let i = 0; i < 120; i++) pose = rig.step(1 / 30);
  assert.equal(pose.orbit, 0, 'the orb is back in its corner after working');
  // Reduced motion keeps the orb still, also while working.
  const calm = new Rig();
  calm.setState('working');
  calm.st = 1.2;
  assert.equal(calm.step(0, true).orbit, 0, 'reduced motion keeps the orb in its corner');
  calm.setState('idle');
  for (let i = 0; i < 20; i++) assert.equal(calm.step(1 / 30, true).orbit, 0);
});

test('brand colours are the exact logo colours and are not in the colour picker', async () => {
  const { BRAND, COLORS } = await load('palette.js');
  assert.equal(BRAND.dark.ring.base, '#ECEDE5');
  assert.equal(BRAND.dark.face.base, '#1E211B');
  assert.equal(BRAND.dark.eyes, '#ECEDE5');
  assert.equal(BRAND.dark.orb.base, '#BFD98F');
  assert.equal(BRAND.light.ring.base, '#29362B');
  assert.equal(BRAND.light.face.base, '#F4F4EC');
  assert.equal(BRAND.light.eyes, '#29362B');
  assert.equal(BRAND.light.orb.base, '#7C9A5B');
  for (const theme of ['dark', 'light']) {
    for (const role of ['ring', 'face', 'orb']) {
      const sheet = BRAND[theme][role];
      assert.equal(sheet.ramp.length, 4);
      assert.equal(sheet.ramp[2], sheet.base, `${theme} ${role} ramp keeps the exact colour`);
      assert.ok(sheet.ramp.every((hex) => /^#[0-9a-fA-F]{6}$/.test(hex)));
    }
  }
  assert.equal(COLORS.length, 8);
  assert.equal(
    COLORS.some((entry) => /brand|ECEDE5|29362B|BFD98F|7C9A5B/i.test(entry.id + entry.base)),
    false,
    'brand colours are not offered in the colour picker',
  );
});

test('no config of the app gives the old character', async () => {
  const catalog = await load('catalog.js');
  const { MODELS } = await load('models.js');
  const shared = await import(
    pathToFileURL(join(nodDir(), 'src', 'shared', 'clay-avatar.ts')).href
  );
  assert.equal(Object.hasOwn(catalog.CHARACTERS, 'nod'), false);
  assert.equal(Object.hasOwn(MODELS, 'nod'), false);
  assert.equal(existsSync(join(clayDir, 'mono-folded.js')), false, 'the old model file is deleted');
  assert.equal(catalog.NOD_CHARACTER, 'my-agent');
  assert.ok(shared.clayCharacters.includes('my-agent'));
  assert.equal(shared.clayCharacters.includes('nod'), false);
  assert.equal(shared.defaultNodClayAvatar.character, 'my-agent');
  assert.equal(
    Object.hasOwn(catalog.CHARACTERS, shared.defaultNodClayAvatar.character),
    false,
    'the logo character is not offered in the character picker',
  );
  for (const preset of shared.defaultBotClayPresets) {
    const config = shared.parseClayAvatar(preset);
    assert.ok(config, `preset ${preset} parses`);
    assert.notEqual(config.character, 'nod');
    assert.ok(Object.hasOwn(MODELS, config.character), `model for ${config.character}`);
    assert.ok(Object.hasOwn(catalog.CHARACTERS, config.character), `picker entry for ${config.character}`);
  }
  const old = shared.parseClayAvatar('clay:nod:pink');
  assert.ok(old, 'an old saved salt still parses');
  assert.equal(old.character, 'my-agent', 'an old saved id no longer gives the old character');
  assert.ok(shared.isClayAvatar(shared.formatClayAvatar(shared.defaultNodClayAvatar)));

  // No source text sets the old character id either.
  const failures = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (/\\.(?:ts|tsx|js|jsx|mjs|json)$/.test(entry.name)) {
        const text = await readFile(full, 'utf8');
        if (/character:\\s*['"]nod['"]|['"]clay:nod:/.test(text)) {
          failures.push(relative(nodDir(), full).replaceAll('\\\\', '/'));
        }
      }
    }
  }
  await walk(join(nodDir(), 'src', 'web'));
  await walk(join(nodDir(), 'src', 'shared'));
  assert.deepEqual(failures, [], 'no source sets the old character id');
});
