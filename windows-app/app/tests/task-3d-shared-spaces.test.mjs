// TASK-3D: Per-Phone Profile Isolation and Muse-style Shared Spaces.
// Tests the pure bridge helpers (strict profile and role validation, safe
// forwarded profile header, spaces snapshot with timeout fallback), the
// gateway anti-spoofing rule and profile injection for My apps, per-phone
// profile persistence in the phones store and phone access, and the patch 50
// wiring: owner-only IPC guards, preload and renderer bridges, the Shared
// spaces & per-phone profiles section in the phones page, and check.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, freePort, nodDir } from './helpers.mjs';
import { startGateway } from '../gateway.mjs';
import { createPhones, hashToken } from '../phones.mjs';
import { createPhoneAccess } from '../phone-access.mjs';

const modulePath = path.join(appRoot, 'app', 'shared-spaces-bridge.mjs');
const moduleUrl = pathToFileURL(modulePath).href;
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');
const patchFile = path.join(appRoot, 'rebrand', 'patches', '50-task-3d-shared-spaces.patch');

async function tempDir(prefix) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), prefix));
  return {
    dir,
    async cleanup() {
      await fs.promises.rm(dir, { recursive: true, force: true });
    },
  };
}

function startRecorder(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const record = { method: req.method, url: req.url, headers: { ...req.headers } };
    requests.push(record);
    Promise.resolve(handler ? handler(req, res, record) : null).catch(() => {
      try {
        res.destroy();
      } catch {
        // The client is already gone.
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        requests,
        origin: `http://127.0.0.1:${port}`,
        address: `127.0.0.1:${port}`,
        close() {
          return new Promise((done) => {
            server.close(() => done());
            if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
          });
        },
      });
    });
  });
}

function request(port, { method = 'GET', path: urlPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, headers: res.headers, text });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

test('profile and role validation are strict; the forwarded header is always safe', async () => {
  const {
    SHARED_SPACE_ROLES,
    validateProfileId,
    validateSharedSpaceRole,
    buildForwardedProfileHeader,
  } = await import(moduleUrl);

  assert.deepEqual([...SHARED_SPACE_ROLES], ['can_view', 'can_use', 'can_edit_code']);
  assert.equal(Object.isFrozen(SHARED_SPACE_ROLES), true);

  for (const valid of ['owner', 'a', 'member-1', 'work_phone', 'a'.repeat(48)]) {
    assert.equal(validateProfileId(valid), true, `expected ${valid} to be valid`);
  }
  for (const invalid of [
    '',
    'Owner',
    '-lead',
    '_lead',
    'has space',
    'has/slash',
    'a'.repeat(49),
    'owner\r\nx-other: 1',
    'owner\u0000',
    null,
    undefined,
    42,
    {},
    [],
  ]) {
    assert.equal(validateProfileId(invalid), false, `expected ${JSON.stringify(invalid)} to be refused`);
  }

  for (const role of ['can_view', 'can_use', 'can_edit_code']) {
    assert.equal(validateSharedSpaceRole(role), true);
  }
  for (const role of ['owner', 'edit', 'can_admin', 'CAN_VIEW', '', null, undefined, 1]) {
    assert.equal(validateSharedSpaceRole(role), false, `expected ${JSON.stringify(role)} to be refused`);
  }

  assert.deepEqual(buildForwardedProfileHeader({ profileId: 'member-1' }), {
    'x-myagent-profile': 'member-1',
  });
  assert.deepEqual(buildForwardedProfileHeader({ profileId: 'owner' }), {
    'x-myagent-profile': 'owner',
  });
  for (const phone of [
    {},
    null,
    undefined,
    { profileId: '' },
    { profileId: 'BAD PROFILE' },
    { profileId: 'owner\r\nx-injected: 1' },
    { profileId: 7 },
  ]) {
    assert.equal(
      buildForwardedProfileHeader(phone),
      null,
      `a missing or invalid profile must fail closed for ${JSON.stringify(phone)}`,
    );
  }
});

test('spaces snapshot reads profiles and shared spaces with timeout fallback', async () => {
  const { fetchSpacesSnapshot, SPACES_SNAPSHOT_TIMEOUT_MS } = await import(moduleUrl);
  assert.equal(SPACES_SNAPSHOT_TIMEOUT_MS, 2500);

  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/api/spaces/profiles')) {
      return {
        ok: true,
        json: async () => ({
          profiles: [
            { profileId: 'owner', displayName: 'Owner', role: 'owner' },
            { profileId: 'member-1', displayName: 'Sam', role: 'member' },
            { profileId: 'BAD', displayName: 'Bad' },
          ],
        }),
      };
    }
    if (url.endsWith('/api/spaces/shared')) {
      return {
        ok: true,
        json: async () => ({
          spaces: [{ id: 's1', name: 'Family', description: '', members: [] }],
        }),
      };
    }
    return { ok: false, status: 404, json: async () => null };
  };
  const good = await fetchSpacesSnapshot({
    myAppsUrl: 'http://127.0.0.1:4320/',
    myAppsKey: 'my-apps-key',
    fetchImpl,
  });
  assert.equal(good.ok, true);
  assert.equal(good.offline, false);
  assert.deepEqual(
    good.profiles.map((profile) => profile.profileId),
    ['owner', 'member-1'],
    'invalid profiles are dropped',
  );
  assert.equal(good.shared.length, 1);
  assert.equal(good.shared[0].name, 'Family');
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.options.method, 'GET');
    assert.equal(call.options.headers.authorization, 'Bearer my-apps-key');
    assert.equal(call.options.headers.accept, 'application/json');
    assert.ok(call.options.signal, 'each read has an abort signal');
  }
  assert.ok(calls.some((call) => call.url === 'http://127.0.0.1:4320/api/spaces/profiles'));
  assert.ok(calls.some((call) => call.url === 'http://127.0.0.1:4320/api/spaces/shared'));

  // An older My apps without the shared route keeps the profiles it has.
  const older = await fetchSpacesSnapshot({
    myAppsUrl: 'http://127.0.0.1:4320',
    myAppsKey: 'my-apps-key',
    fetchImpl: async (url) =>
      url.endsWith('/api/spaces/profiles')
        ? { ok: true, json: async () => ({ profiles: [{ profileId: 'owner', displayName: 'Owner', role: 'owner' }] }) }
        : { ok: false, status: 404, json: async () => null },
  });
  assert.equal(older.ok, true);
  assert.equal(older.offline, true);
  assert.equal(older.profiles.length, 1);
  assert.deepEqual(older.shared, []);

  // Offline and malformed replies fall back without throwing.
  const offline = await fetchSpacesSnapshot({
    myAppsUrl: 'http://127.0.0.1:4320',
    myAppsKey: 'my-apps-key',
    fetchImpl: async () => {
      throw new Error('connect ECONNREFUSED');
    },
  });
  assert.equal(offline.ok, false);
  assert.equal(offline.offline, true);
  assert.deepEqual(offline.profiles, []);
  assert.deepEqual(offline.shared, []);

  const missing = await fetchSpacesSnapshot({});
  assert.equal(missing.ok, false);
  assert.equal(missing.offline, true);

  const broken = await fetchSpacesSnapshot({
    myAppsUrl: 'http://127.0.0.1:4320',
    myAppsKey: 'my-apps-key',
    fetchImpl: async () => ({ ok: true, json: async () => 'not-an-object' }),
  });
  assert.equal(broken.ok, false);

  // A fetch that never answers is cut by the 2500 ms timeout.
  const started = Date.now();
  const timedOut = await fetchSpacesSnapshot({
    myAppsUrl: 'http://127.0.0.1:4320',
    myAppsKey: 'my-apps-key',
    fetchImpl: () => new Promise(() => {}),
  });
  const elapsed = Date.now() - started;
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.offline, true);
  assert.ok(elapsed >= 2400, `timeout fired too early: ${elapsed} ms`);
  assert.ok(elapsed < 4500, `timeout fired too late: ${elapsed} ms`);
});

test('gateway strips spoofed profile headers and injects the authenticated phone profile for My apps', async () => {
  const { dir, cleanup } = await tempDir('task-3d-gateway-');
  const phones = createPhones({ file: path.join(dir, 'phones.json'), log: () => {} });
  const engine = await startRecorder((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  const apps = await startRecorder((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  const port = await freePort();
  const gateway = await startGateway({
    port,
    engine: () => ({ address: engine.origin, key: 'engine-key', host: 'engine-host:4310' }),
    myApps: () => ({ address: apps.origin, key: 'apps-key' }),
    phones,
    log: () => {},
  });
  const added = phones.add('Pocket');
  const first = phones.authenticate(added.token, 'setup-sender');
  assert.equal(first.ok, true);
  const phoneId = added.id;
  const auth = { authorization: `Bearer ${added.token}` };
  try {
    assert.equal(phones.list()[0].profileId, 'owner');

    // Default owner profile replaces a spoofed client header.
    const ownerAnswer = await request(port, {
      path: '/my-apps/api/spaces/profiles',
      headers: { ...auth, 'x-myagent-profile': 'member-admin' },
    });
    assert.equal(ownerAnswer.status, 200, ownerAnswer.text);
    assert.equal(apps.requests.length, 1);
    assert.equal(apps.requests[0].headers['x-myagent-profile'], 'owner');
    assert.equal(apps.requests[0].headers.authorization, 'Bearer apps-key');

    // The saved member profile is what reaches My apps, even with a spoofed header.
    phones.setProfile(phoneId, 'member-alpha');
    const memberAnswer = await request(port, {
      path: '/my-apps/api/spaces/shared',
      headers: { ...auth, 'x-myagent-profile': 'owner' },
    });
    assert.equal(memberAnswer.status, 200, memberAnswer.text);
    assert.equal(apps.requests.length, 2);
    assert.equal(apps.requests[1].headers['x-myagent-profile'], 'member-alpha');

    // A second header spelling cannot slip past either.
    const multiAnswer = await request(port, {
      path: '/my-apps/api/spaces/shared',
      headers: {
        ...auth,
        'x-myagent-profile': 'member-alpha',
        'X-MyAgent-Profile': 'owner',
      },
    });
    assert.equal(multiAnswer.status, 200);
    assert.equal(apps.requests[2].headers['x-myagent-profile'], 'member-alpha');

    // Engine requests never get a profile header from a phone.
    const engineAnswer = await request(port, {
      path: '/api/state',
      headers: { ...auth, 'x-myagent-profile': 'member-alpha' },
    });
    assert.equal(engineAnswer.status, 200);
    assert.equal(engine.requests.length, 1);
    assert.equal(engine.requests[0].headers['x-myagent-profile'], undefined);

    // Browser pages have no phone key, so no profile header is added or passed on.
    const openId = randomUUID();
    const browserAnswer = await request(port, {
      path: `/my-apps/open/${openId}`,
      headers: { 'x-myagent-profile': 'member-alpha' },
    });
    assert.equal(browserAnswer.status, 200);
    const browserRequest = apps.requests.find((item) => item.url === `/my-apps/open/${openId}`);
    assert.ok(browserRequest, 'the browser page reached My apps');
    assert.equal(browserRequest.headers['x-myagent-profile'], undefined);
  } finally {
    await gateway.close();
    await engine.close();
    await apps.close();
    phones.close();
    await cleanup();
  }
});

test('phones store and phone access persist one profileId per paired phone, default owner', async () => {
  const { dir, cleanup } = await tempDir('task-3d-phones-');
  try {
    const file = path.join(dir, 'phones.json');
    const store = createPhones({ file, log: () => {} });
    const added = store.add('Work phone');
    const auth = store.authenticate(added.token, 'setup-sender');
    assert.equal(auth.ok, true);
    assert.equal(auth.phone.profileId, 'owner');
    assert.equal(store.list()[0].profileId, 'owner');
    let saved = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    assert.equal(saved.phones[0].profileId, 'owner');

    const updated = store.setProfile(added.id, 'member-work');
    assert.equal(updated.profileId, 'member-work');
    assert.equal(store.list()[0].profileId, 'member-work');
    saved = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    assert.equal(saved.phones[0].profileId, 'member-work');

    // The assignment survives a restart.
    store.close();
    const reopened = createPhones({ file, log: () => {} });
    assert.equal(reopened.list()[0].profileId, 'member-work');
    assert.equal(reopened.get(added.id).profileId, 'member-work');

    assert.throws(() => reopened.setProfile(added.id, 'Bad Profile'), /valid profile/i);
    assert.throws(() => reopened.setProfile('missing-id', 'member-work'), /not found/i);
    assert.equal(reopened.list()[0].profileId, 'member-work');

    // An older file without a profileId loads as owner.
    const legacy = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    delete legacy.phones[0].profileId;
    await fs.promises.writeFile(file, JSON.stringify(legacy));
    reopened.close();
    const legacyStore = createPhones({ file, log: () => {} });
    assert.equal(legacyStore.list()[0].profileId, 'owner');
    legacyStore.close();

    // A damaged profile value is refused as a damaged file, not trusted.
    const damaged = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    damaged.phones[0].profileId = 'BAD PROFILE';
    const damagedFile = path.join(dir, 'phones-damaged.json');
    await fs.promises.writeFile(damagedFile, JSON.stringify(damaged));
    const damagedStore = createPhones({ file: damagedFile, log: () => {} });
    assert.ok(damagedStore.damaged, 'a bad profile makes the file damaged');
    assert.equal(damagedStore.list().length, 0);
    damagedStore.close();

    // Phone access exposes the same profile per phone and saves through the store.
    const accessDir = path.join(dir, 'access');
    await fs.promises.mkdir(accessDir, { recursive: true });
    const phoneId = randomUUID();
    const token = 'phone-access-profile-test-token-0123456789';
    await fs.promises.writeFile(
      path.join(accessDir, 'phones.json'),
      JSON.stringify({
        version: 1,
        phones: [
          {
            id: phoneId,
            name: 'Access phone',
            hash: hashToken(token).toString('hex'),
            addedAt: new Date().toISOString(),
            lastSeen: null,
          },
        ],
        pending: [],
      }),
    );
    const target = { address: 'http://127.0.0.1:4399', key: 'my-apps-key', authHeader: 'authorization', authPrefix: 'Bearer ' };
    const access = createPhoneAccess({
      dataDir: accessDir,
      testProfile: true,
      env: {},
      startMyAppsServiceImpl: async () => ({
        port: 4399,
        myApps: () => target,
        status: () => ({ state: 'ready', running: true, ready: true }),
        stop: async () => {},
      }),
      startGatewayImpl: async () => ({ close: async () => {} }),
      createTailscaleImpl: () => ({
        status: async () => ({ state: 'ready', name: 'pc.tail1234.ts.net', address: 'https://pc.tail1234.ts.net', rootShared: false }),
        connect: async () => ({ state: 'ready', name: 'pc.tail1234.ts.net', address: 'https://pc.tail1234.ts.net', rootShared: true }),
        turnOff: async () => ({ state: 'ready', removed: [] }),
        log: () => {},
      }),
    });
    try {
      const initial = await access.start();
      assert.equal(initial.phones.length, 1);
      assert.equal(initial.phones[0].profileId, 'owner');
      assert.deepEqual(access.listPhones(), [
        { id: phoneId, name: 'Access phone', profileId: 'owner' },
      ]);
      assert.deepEqual(access.myAppsTarget(), target);

      const changed = access.setPhoneProfile(phoneId, 'member-home');
      assert.equal(changed.phones[0].profileId, 'member-home');
      assert.equal(access.listPhones()[0].profileId, 'member-home');
      const accessSaved = JSON.parse(
        await fs.promises.readFile(path.join(accessDir, 'phones.json'), 'utf8'),
      );
      assert.equal(accessSaved.phones[0].profileId, 'member-home');

      assert.throws(() => access.setPhoneProfile(phoneId, 'Bad Profile'), /valid profile/i);
      assert.throws(() => access.setPhoneProfile('not-a-uuid', 'member-home'), /not found/i);
      assert.equal(access.listPhones()[0].profileId, 'member-home');
    } finally {
      await access.stop();
    }
  } finally {
    await cleanup();
  }
});

test('patch 50, owner-only IPC guards, preload/bridge helpers and the phones page section are wired', async () => {
  assert.equal(fs.existsSync(patchFile), true, 'patch 50 must exist');
  const patchText = await fs.promises.readFile(patchFile, 'utf8');
  for (const channel of [
    'myagent:spaces:snapshot',
    'myagent:spaces:assignPhone',
    'myagent:spaces:create',
    'myagent:spaces:setMember',
    'myagent:spaces:removeMember',
  ]) {
    assert.ok(patchText.includes(channel), `patch 50 must add ${channel}`);
  }
  assert.match(patchText, /new file mode 100644[\s\S]*src\/web\/components\/shared-spaces-panel\.tsx/);
  assert.match(patchText, /new file mode 100644[\s\S]*src\/web\/components\/shared-spaces-panel\.css/);
  for (const file of [
    'desktop/main/main.mjs',
    'desktop/preload/engine.cjs',
    'src/web/lib/myagent-desktop.ts',
    'src/web/lib/myagent-spaces.ts',
    'src/web/pages/phones.tsx',
  ]) {
    assert.ok(patchText.includes(file), `patch 50 must change ${file}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(patchText), false, 'patch 50 must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(patchText), false, 'patch 50 must not say old names');

  const main = read('desktop/main/main.mjs');
  assert.match(
    main,
    /import \{\n  fetchSpacesSnapshot,\n  validateProfileId,\n  validateSharedSpaceRole,\n\} from '\.\/myagent\/shared-spaces-bridge\.mjs';/,
  );
  assert.match(main, /function sharedSpacesPath\(\) \{\n  return join\(app\.getPath\('userData'\), 'shared-spaces\.json'\);\n\}/);
  assert.match(main, /async function spacesSnapshot\(\) \{/);
  assert.match(main, /async function assignSpacePhone\(payload\) \{/);
  assert.match(main, /async function createSharedSpace\(payload\) \{/);
  assert.match(main, /async function setSharedSpaceMember\(payload\) \{/);
  assert.match(main, /async function removeSharedSpaceMember\(payload\) \{/);
  assert.match(main, /fetchSpacesSnapshot\(\{/);
  assert.match(main, /phoneAccess\.setPhoneProfile\(payload\.phoneId, payload\.profileId\)/);
  assert.match(main, /validateProfileId\(payload\.profileId\)/);
  assert.match(main, /validateSharedSpaceRole\(payload\.role\)/);

  for (const [channel, args] of [
    ['snapshot', ''],
    ['assignPhone', ', payload'],
    ['create', ', payload'],
    ['setMember', ', payload'],
    ['removeMember', ', payload'],
  ]) {
    assert.match(
      main,
      new RegExp(
        `ipcMain\\.handle\\('myagent:spaces:${channel}', async \\(event${args}\\) => \\{\\n\\s+if \\(!isEngine\\(event\\)\\) throw new Error\\('This action is unavailable\\.'\\);`,
      ),
      `handler ${channel} must check isEngine(event)`,
    );
  }
  const start = main.indexOf("ipcMain.handle('myagent:spaces:snapshot'");
  const end = main.indexOf("ipcMain.handle('myagent:quickbar:status'");
  assert.ok(start > 0 && end > start, 'spaces handlers must exist before the quick bar');
  const handlers = main.slice(start, end);
  for (const call of [
    'return spacesSnapshot();',
    'return assignSpacePhone(payload);',
    'return createSharedSpace(payload);',
    'return setSharedSpaceMember(payload);',
    'return removeSharedSpaceMember(payload);',
  ]) {
    assert.ok(handlers.includes(call), `spaces handlers are missing: ${call}`);
  }
  assert.equal(handlers.includes('myagent:computer'), false);

  const preload = read('desktop/preload/engine.cjs');
  assert.match(
    preload,
    /spaces: \{\n    snapshot: \(\) => invoke\('myagent:spaces:snapshot'\),\n    assignPhone: \(payload\) => invoke\('myagent:spaces:assignPhone', payload\),\n    create: \(payload\) => invoke\('myagent:spaces:create', payload\),\n    setMember: \(payload\) => invoke\('myagent:spaces:setMember', payload\),\n    removeMember: \(payload\) => invoke\('myagent:spaces:removeMember', payload\),\n  \},/,
  );

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'profileId?: string;',
    'spaces?: {',
    'snapshot(): Promise<MyAgentSpacesSnapshot>;',
    'assignPhone(payload: { phoneId: string; profileId: string }): Promise<MyAgentSpacesSnapshot>;',
    'create(payload: { name: string; description?: string }): Promise<MyAgentSpacesSnapshot>;',
    'role: MyAgentSpacesRole;',
    'removeMember(payload: {',
    'export type MyAgentSpacesRole',
    'export type MyAgentSpacesProfile',
    'export type MyAgentSpacesMember',
    'export type MyAgentSpacesSharedSpace',
    'export type MyAgentSpacesPhone',
    'export type MyAgentSpacesSnapshot',
  ]) {
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }
  assert.equal(bridge.includes('myagent:spaces:'), false, 'the renderer bridge must not name IPC channels');

  const spacesHelpers = read('src/web/lib/myagent-spaces.ts');
  for (const needed of [
    'export async function myAgentSpacesSnapshot',
    'export async function myAgentSpacesAssignPhone',
    'export async function myAgentSpacesCreate',
    'export async function myAgentSpacesSetMember',
    'export async function myAgentSpacesRemoveMember',
  ]) {
    assert.ok(spacesHelpers.includes(needed), `myagent-spaces.ts is missing: ${needed}`);
  }
  assert.equal(spacesHelpers.includes('myagent:spaces:'), false, 'the renderer helpers must not name IPC channels');

  const page = read('src/web/pages/phones.tsx');
  assert.match(page, /const SharedSpacesPanel = lazy\(\(\) => import\('\.\.\/components\/shared-spaces-panel'\)\);/);
  assert.match(page, /<Suspense fallback=\{null\}>\n\s+<SharedSpacesPanel \/>\n\s+<\/Suspense>/);
  assert.equal(page.includes('myagent:spaces:'), false, 'the page must not name IPC channels');

  const component = read('src/web/components/shared-spaces-panel.tsx');
  for (const needed of [
    'Shared spaces & per-phone profiles',
    'Each phone keeps its own private space. Shared spaces never share personal Gmail, Calendar or passwords.',
    'Can View',
    'Can Use',
    'Can Edit Code',
    'Create shared space',
    'Invite',
    'Remove',
    'Phone profiles',
    'Shared spaces',
    'myAgentSpacesSnapshot',
    'myAgentSpacesAssignPhone',
    'myAgentSpacesCreate',
    'myAgentSpacesSetMember',
    'myAgentSpacesRemoveMember',
    'aria-label={`Profile for ${phone.name}`}',
    'aria-live',
  ]) {
    assert.ok(component.includes(needed), `shared spaces panel is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(component), false, 'the panel must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(component), false, 'the panel must not say old names');
  assert.equal(component.includes('myagent:spaces:'), false, 'the panel must not name IPC channels');
  assert.equal(component.includes('authToken') || component.includes('engineOrigin'), false);

  const css = read('src/web/components/shared-spaces-panel.css');
  for (const needed of [
    '.ss-panel',
    '--color-bg-raised',
    '--color-text-secondary',
    ':focus-visible',
    '@media (max-width: 640px)',
    'prefers-reduced-motion',
  ]) {
    assert.ok(css.includes(needed), `shared spaces CSS is missing: ${needed}`);
  }

  const moduleText = fs.readFileSync(modulePath, 'utf8');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(moduleText), false, 'the bridge module must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(moduleText), false, 'the bridge module must not carry old names');
  assert.equal(/from ['"]electron['"]/.test(moduleText), false, 'the bridge module must not import Electron');
  for (const exported of [
    "export const SHARED_SPACE_ROLES = Object.freeze(['can_view', 'can_use', 'can_edit_code']);",
    'export function validateProfileId',
    'export function validateSharedSpaceRole',
    'export function buildForwardedProfileHeader',
    'export async function fetchSpacesSnapshot',
  ]) {
    assert.ok(moduleText.includes(exported), `shared spaces bridge is missing: ${exported}`);
  }

  const check = fs.readFileSync(path.join(appRoot, 'check.mjs'), 'utf8');
  const partsBlock = check.slice(
    check.indexOf('const myagentParts = ['),
    check.indexOf('for (const part of myagentParts)'),
  );
  assert.match(partsBlock, /'shared-spaces-bridge\.mjs'/, 'check.mjs must require shared-spaces-bridge.mjs');
  const prepared = path.join(nodDir(), 'desktop', 'main', 'myagent', 'shared-spaces-bridge.mjs');
  assert.equal(fs.existsSync(prepared), true, 'the module must be copied into the prepared main process');
  assert.equal(
    fs.readFileSync(prepared, 'utf8'),
    moduleText,
    'the prepared module must match app/shared-spaces-bridge.mjs',
  );
  const preparedGateway = read('desktop/main/myagent/gateway.mjs');
  assert.ok(preparedGateway.includes('buildForwardedProfileHeader'));
  assert.ok(preparedGateway.includes("if (name === 'x-myagent-profile') continue;"));
  assert.ok(preparedGateway.includes('const profileHeader = buildForwardedProfileHeader(auth.phone);'));
  assert.ok(preparedGateway.includes('if (!profileHeader)'));
  assert.ok(preparedGateway.includes('Object.assign(headers, profileHeader);'));

  for (const file of ['app/gateway.mjs', 'app/phones.mjs', 'app/phone-access.mjs']) {
    const text = fs.readFileSync(path.join(appRoot, file), 'utf8');
    assert.equal(/\bTODO\b|\bFIXME\b/.test(text), false, `${file} must have no TODO`);
  }
});
