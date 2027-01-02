// TASK-3I: Full isolated per-member Chat, Library and Tasks.
// Covers the phones.json per-member allowlists, private default chat bot
// auto-creation, scrubbed state with a stable threadId, filtered artifacts
// and schedules, upload registration, My apps profile header anti-spoofing,
// and owner-only route refusals.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { appRoot, freePort } from './helpers.mjs';
import { startGateway } from '../gateway.mjs';
import { createPhones } from '../phones.mjs';
import { scrubModelsForMember } from '../member-isolation.mjs';

const OWNER_ONLY = 'This section is available only to the owner.';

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
    const record = { method: req.method, url: req.url, headers: { ...req.headers }, bodyText: '' };
    requests.push(record);
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      record.bodyBuffer = Buffer.concat(chunks);
      record.bodyText = record.bodyBuffer.toString('utf8');
      Promise.resolve(handler(req, res, record)).catch(() => {
        try {
          res.destroy();
        } catch {
          // The client is already gone.
        }
      });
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

function request(
  port,
  { method = 'GET', path: urlPath = '/', headers = {}, body, timeoutMs = 5000 } = {},
) {
  return new Promise((resolve, reject) => {
    const finalHeaders = { ...headers };
    let text = null;
    if (body !== undefined) {
      if (typeof body === 'string' || Buffer.isBuffer(body)) {
        text = body;
      } else {
        text = JSON.stringify(body);
        if (finalHeaders['content-type'] === undefined) {
          finalHeaders['content-type'] = 'application/json';
        }
      }
      if (finalHeaders['content-type'] === undefined) {
        finalHeaders['content-type'] = 'text/plain; charset=utf-8';
      }
      finalHeaders['content-length'] = Buffer.byteLength(text);
    }
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: finalHeaders, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('aborted', () => reject(new Error('response aborted')));
        res.on('error', reject);
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(raw);
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text: raw, json });
        });
      },
    );
    if (timeoutMs > 0) {
      req.setTimeout(timeoutMs, () => req.destroy(new Error('request timeout')));
    }
    req.on('socket', (socket) => socket.on('error', reject));
    req.on('error', reject);
    if (text !== null) req.end(text);
    else req.end();
  });
}

function parsedBody(record) {
  try {
    return JSON.parse(record.bodyText);
  } catch {
    return null;
  }
}

async function startLab() {
  const temp = await tempDir('task-3i-');
  const phonesFile = path.join(temp.dir, 'phones.json');
  const phones = createPhones({ file: phonesFile, log: () => {}, memberPersistDelayMs: 5 });
  const ids = {
    ownerBot: randomUUID(),
    botA: randomUUID(),
    botB: randomUUID(),
    artifactOwner: randomUUID(),
    artifactA: randomUUID(),
    artifactB: randomUUID(),
    scheduleOwner: randomUUID(),
    scheduleA: randomUUID(),
    scheduleB: randomUUID(),
  };
  const ownerState = {
    threadId: randomUUID(),
    messages: [
      { id: 'owner-message-1', role: 'user', text: 'OWNER_MESSAGE_SECRET', turnId: 'OWNER_TURN_SECRET' },
    ],
    bots: [
      { id: ids.ownerBot, name: 'Owner bot', job: 'OWNER_JOB_SECRET', instructions: 'OWNER_INSTRUCTIONS_SECRET' },
      { id: ids.botA, name: 'Member A bot', avatar: 'a.png', status: 'idle', instructions: 'A_INSTRUCTIONS_SECRET' },
      { id: ids.botB, name: 'Member B bot', avatar: 'b.png', status: 'idle' },
    ],
    turns: [
      { id: 'turn-owner', botId: ids.ownerBot, text: 'OWNER_TURN_SECRET' },
      { id: 'turn-a', botId: ids.botA, status: 'done', createdAt: '2026-01-01T00:00:00.000Z', text: 'A_TURN_SECRET' },
      { id: 'turn-b', botId: ids.botB, status: 'running', createdAt: '2026-01-01T00:00:00.000Z' },
    ],
    activity: [
      { botId: ids.ownerBot, title: 'Owner work' },
      { botId: ids.botA, title: 'A work', doing: 'tool', recent: [{ summary: 'A_RECENT_SECRET' }] },
      { botId: ids.botB, title: 'B work', doing: 'model' },
    ],
    tasks: [
      { id: 'task-owner', botId: ids.ownerBot, title: 'Owner task', result: 'OWNER_TASK_SECRET' },
      { id: 'task-a', botId: ids.botA, title: 'A task', status: 'open', doneWhen: 'soon', secret: 'A_TASK_SECRET' },
      { id: 'task-b', botId: ids.botB, title: 'B task', status: 'open' },
      { id: 'task-nobot', title: 'No bot' },
    ],
    schedules: [
      { id: ids.scheduleOwner, title: 'Owner schedule', prompt: 'OWNER_SCHEDULE_SECRET', enabled: true },
      { id: ids.scheduleA, botId: ids.botA, title: 'A schedule', cron: '0 8 * * *', enabled: true, secret: 'A_SCHEDULE_SECRET' },
      { id: ids.scheduleB, botId: ids.botB, title: 'B schedule', cron: '0 9 * * *', enabled: false },
    ],
    vault: { secret: 'OWNER_VAULT_SECRET' },
  };
  const artifacts = [
    { id: ids.artifactOwner, title: 'Owner doc', type: 'docs', version: 1, createdAt: '2026-01-01T00:00:00.000Z', artifact: { id: ids.artifactOwner, name: 'owner.txt', mimeType: 'text/plain', size: 3, url: `/api/artifacts/${ids.artifactOwner}` } },
    { id: ids.artifactA, title: 'A doc', type: 'docs', version: 1, createdAt: '2026-01-02T00:00:00.000Z', artifact: { id: ids.artifactA, name: 'a.txt', mimeType: 'text/plain', size: 3, url: `/api/artifacts/${ids.artifactA}` } },
    { id: ids.artifactB, title: 'B doc', type: 'docs', version: 1, createdAt: '2026-01-03T00:00:00.000Z', artifact: { id: ids.artifactB, name: 'b.txt', mimeType: 'text/plain', size: 3, url: `/api/artifacts/${ids.artifactB}` } },
  ];
  const schedules = ownerState.schedules.map((item) => ({ ...item }));
  const botMessages = new Map();
  botMessages.set(ids.ownerBot, [
    { id: 'owner-bot-message', role: 'assistant', text: 'OWNER_BOT_MESSAGE_SECRET', turnId: 'OWNER_TURN_ID_SECRET' },
  ]);
  botMessages.set(ids.botA, []);
  botMessages.set(ids.botB, []);
  const createdBots = [];
  let ownerMainWrites = 0;

  const engine = await startRecorder(async (req, res, record) => {
    const requestPath = req.url.split('?')[0];
    const method = req.method || 'GET';
    const json = (status, value) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (requestPath === '/api/state' && method === 'GET') {
      json(200, ownerState);
      return;
    }
    if (requestPath === '/api/bots' && method === 'POST') {
      const body = parsedBody(record) || {};
      assert.equal(body.name, 'My Agent');
      const id = randomUUID();
      createdBots.push(id);
      botMessages.set(id, []);
      json(200, { id, name: 'My Agent', status: 'idle' });
      return;
    }
    const botMessagesMatch = /^\/api\/bots\/([^/]+)\/messages$/.exec(requestPath);
    if (botMessagesMatch && method === 'GET') {
      json(200, { messages: botMessages.get(botMessagesMatch[1]) ?? [], hasMore: false });
      return;
    }
    if (requestPath === '/api/messages' && method === 'POST') {
      const body = parsedBody(record) || {};
      if (!body.botId || body.botId === ids.ownerBot) ownerMainWrites += 1;
      const messages = botMessages.get(body.botId) ?? [];
      messages.push({
        id: randomUUID(),
        role: 'user',
        text: typeof body.text === 'string' ? body.text : '',
        createdAt: '2026-01-02T10:00:00.000Z',
        botId: body.botId,
        turnId: 'SECRET_TURN_ID',
      });
      botMessages.set(body.botId, messages);
      json(200, {
        threadId: ownerState.threadId,
        turnId: randomUUID(),
        messageId: randomUUID(),
        messageText: typeof body.text === 'string' ? body.text : '',
      });
      return;
    }
    if ((requestPath === '/api/audio' || requestPath === '/api/messages/audio') && method === 'POST') {
      let body = parsedBody(record) || {};
      if (!body.botId || body.botId === ids.ownerBot) ownerMainWrites += 1;
      json(200, { threadId: ownerState.threadId, turnId: randomUUID(), messageId: randomUUID(), messageText: 'voice' });
      return;
    }
    if (requestPath === '/api/artifacts' && method === 'GET') {
      json(200, { artifacts, next: 'OWNER_CURSOR_SECRET' });
      return;
    }
    if (requestPath === '/api/uploads' && method === 'POST') {
      const id = randomUUID();
      artifacts.push({
        id,
        title: 'Uploaded',
        type: 'docs',
        version: 1,
        createdAt: '2026-01-04T00:00:00.000Z',
        artifact: { id, name: 'upload.txt', mimeType: 'text/plain', size: record.bodyBuffer.length, url: `/api/artifacts/${id}` },
      });
      json(200, { id, name: 'upload.txt', mimeType: 'text/plain', size: record.bodyBuffer.length, url: `/api/artifacts/${id}` });
      return;
    }
    const artifactMatch = /^\/api\/artifacts\/([^/]+)(?:\/(metadata|versions|content))?$/.exec(requestPath);
    if (artifactMatch) {
      const id = artifactMatch[1];
      if (method === 'DELETE') {
        const index = artifacts.findIndex((item) => item.id === id);
        if (index !== -1) artifacts.splice(index, 1);
        json(200, { ok: true });
        return;
      }
      if (method === 'PUT') {
        json(200, { id, name: 'saved.txt', mimeType: 'text/plain', size: record.bodyBuffer.length, url: `/api/artifacts/${id}` });
        return;
      }
      if (artifactMatch[2] === 'versions') {
        json(200, { versions: [] });
        return;
      }
      if (artifactMatch[2] === 'metadata') {
        json(200, { id, name: `${id}.txt`, mimeType: 'text/plain', size: 3, url: `/api/artifacts/${id}` });
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('file bytes');
      return;
    }
    if (requestPath === '/api/schedules' && method === 'GET') {
      json(200, schedules);
      return;
    }
    if (requestPath === '/api/schedules' && method === 'POST') {
      const body = parsedBody(record) || {};
      const created = { ...body, id: randomUUID(), enabled: true };
      schedules.push(created);
      json(200, created);
      return;
    }
    const scheduleMatch = /^\/api\/schedules\/([^/]+)(\/run)?$/.exec(requestPath);
    if (scheduleMatch) {
      const id = scheduleMatch[1];
      if (method === 'DELETE') {
        const index = schedules.findIndex((item) => item.id === id);
        if (index !== -1) schedules.splice(index, 1);
        json(200, { ok: true });
        return;
      }
      if (scheduleMatch[2] === '/run' && method === 'POST') {
        json(200, { ok: true, scheduleId: id });
        return;
      }
      if (method === 'PATCH') {
        json(200, { id, title: 'Patched schedule', enabled: false });
        return;
      }
      json(200, schedules.find((item) => item.id === id) ?? { id, title: 'Schedule' });
      return;
    }
    if (requestPath === '/api/tasks' && method === 'GET') {
      json(200, ownerState.tasks);
      return;
    }
    if (requestPath === '/api/models' && method === 'GET') {
      json(200, {
        connections: [
          {
            id: 'conn-secret-id',
            provider: 'openai',
            label: 'Owner connection',
            keyEnding: 'sk-OWNER-KEY-TAIL',
            apiKey: 'CONNECTION_KEY_SECRET',
            token: 'CONNECTION_TOKEN_SECRET',
            secret: 'CONNECTION_SECRET',
            issue: { reason: 'CONNECTION_ISSUE_SECRET' },
            status: 'connected',
            models: [
              {
                id: 'gpt-5-mini',
                name: 'GPT Mini',
                images: true,
                audio: false,
                apiKey: 'MODEL_SECRET',
                token: 'MODEL_TOKEN_SECRET',
                issue: { reason: 'MODEL_ISSUE_SECRET' },
                efforts: ['low', 'high'],
                contextWindow: 128000,
                pricing: { input: 1, output: 2, secret: 'PRICING_SECRET' },
              },
            ],
          },
        ],
        selected: { connectionId: 'conn-secret-id', modelId: 'gpt-5-mini', effort: 'low' },
        secret: 'MODELS_SECRET',
      });
      return;
    }
    if (requestPath === '/api/thread/stop' && method === 'POST') {
      json(200, { ok: true });
      return;
    }
    if (requestPath === '/api/browser' && method === 'GET') {
      json(200, { currentBrowser: { owner: 'OWNER_BROWSER_SECRET' } });
      return;
    }
    json(200, { ok: true, url: req.url, method, secret: 'ENGINE_RAW_SECRET' });
  });
  const apps = await startRecorder((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, url: req.url, method: req.method, profile: req.headers['x-myagent-profile'] ?? null }));
  });
  const port = await freePort();
  const gateway = await startGateway({
    port,
    engine: () => ({ address: engine.origin, key: 'engine-key' }),
    myApps: () => ({ address: apps.origin, key: 'apps-key' }),
    phones,
    log: () => {},
  });

  function confirmedPhone(name, options) {
    const added = phones.add(name, options);
    const auth = phones.authenticate(added.token, 'setup-sender');
    assert.equal(auth.ok, true);
    return {
      added,
      id: added.id,
      token: added.token,
      profileId: auth.phone.profileId,
      auth: { authorization: `Bearer ${added.token}` },
    };
  }
  const owner = confirmedPhone('Owner phone', { audience: 'owner' });
  const memberA = confirmedPhone('Member A', { audience: 'member' });
  const memberB = confirmedPhone('Member B', { audience: 'member' });
  phones.addMemberBot(memberA.profileId, ids.botA);
  phones.addMemberBot(memberB.profileId, ids.botB);
  phones.addMemberArtifact(memberA.profileId, ids.artifactA);
  phones.addMemberArtifact(memberB.profileId, ids.artifactB);
  phones.addMemberSchedule(memberA.profileId, ids.scheduleA);
  phones.addMemberSchedule(memberB.profileId, ids.scheduleB);

  return {
    temp,
    phones,
    phonesFile,
    ids,
    ownerState,
    owner,
    memberA,
    memberB,
    engine,
    apps,
    port,
    gateway,
    createdBots,
    get ownerMainWrites() {
      return ownerMainWrites;
    },
    async close() {
      await gateway.close();
      await engine.close();
      await apps.close();
      await phones.flush();
      phones.close();
      await temp.cleanup();
    },
  };
}

test('scrubModelsForMember keeps the mobile ModelsResponse contract and strips secrets', () => {
  const raw = {
    connections: [
      {
        id: 'conn-1',
        label: '',
        provider: 'openai',
        method: 'subscription',
        status: 'expired',
        keyEnding: 'sk-KEY-ENDING-SECRET',
        apiKey: 'API_KEY_SECRET',
        secret: 'CONNECTION_SECRET',
        token: 'TOKEN_SECRET',
        auth: { bearer: 'AUTH_SECRET' },
        credentials: { key: 'CREDENTIALS_SECRET' },
        headers: { authorization: 'HEADERS_SECRET' },
        issue: { reason: 'ISSUE_SECRET' },
        models: [
          {
            id: 'model-1',
            name: '',
            contextWindow: 64000,
            efforts: ['low', 'medium', 7],
            images: true,
            audio: true,
            pricing: { input: 0.5, output: 1.5, cacheRead: 9 },
            keyEnding: 'MODEL_KEY_ENDING',
            apiKey: 'MODEL_API_KEY',
            secret: 'MODEL_SECRET',
            token: 'MODEL_TOKEN',
            issue: { reason: 'MODEL_ISSUE' },
          },
          { id: 'model-2', contextWindow: Number.NaN, efforts: 'high', pricing: 'variable' },
        ],
      },
      { id: 'conn-2', provider: 'anthropic', status: 42, method: 'magic', models: 'bad' },
      { label: 'no id' },
    ],
    selected: { connectionId: 'conn-1', modelId: 'model-1', effort: 'medium', secret: 'SELECTED_SECRET' },
    selection: { connectionId: 'conn-other', modelId: 'model-other' },
    models: [],
    secret: 'ROOT_SECRET',
  };
  const out = scrubModelsForMember(raw);
  assert.deepEqual(Object.keys(out).sort(), ['connections', 'models', 'selected']);
  assert.equal(Array.isArray(out.connections), true);
  assert.equal(out.connections.length, 2);
  assert.deepEqual(out.connections[0], {
    id: 'conn-1',
    label: 'openai',
    provider: 'openai',
    method: 'subscription',
    status: 'expired',
    models: [
      {
        id: 'model-1',
        name: 'model-1',
        contextWindow: 64000,
        efforts: ['low', 'medium'],
        images: true,
        audio: true,
        pricing: { input: 0.5, output: 1.5 },
      },
      {
        id: 'model-2',
        name: 'model-2',
        efforts: [],
        images: false,
        audio: false,
      },
    ],
  });
  assert.deepEqual(out.connections[1], {
    id: 'conn-2',
    label: 'anthropic',
    provider: 'anthropic',
    method: 'api_key',
    status: 'connected',
    models: [],
  });
  assert.deepEqual(out.selected, { connectionId: 'conn-1', modelId: 'model-1', effort: 'medium' });
  assert.equal(out.models.length, 2);
  assert.deepEqual(out.models[0], {
    id: 'model-1',
    name: 'model-1',
    provider: 'openai',
    capabilities: { text: true, images: true, audio: true },
  });
  for (const connection of out.connections) {
    assert.equal(Array.isArray(connection.models), true);
    for (const entry of connection.models) assert.equal(Array.isArray(entry.efforts), true);
  }
  const serialized = JSON.stringify(out);
  for (const secret of [
    'sk-KEY-ENDING-SECRET',
    'API_KEY_SECRET',
    'CONNECTION_SECRET',
    'TOKEN_SECRET',
    'AUTH_SECRET',
    'CREDENTIALS_SECRET',
    'HEADERS_SECRET',
    'ISSUE_SECRET',
    'MODEL_KEY_ENDING',
    'MODEL_API_KEY',
    'MODEL_SECRET',
    'MODEL_TOKEN',
    'MODEL_ISSUE',
    'SELECTED_SECRET',
    'ROOT_SECRET',
    'conn-other',
  ]) {
    assert.equal(serialized.includes(secret), false, `models leak ${secret}`);
  }

  // A flat array or a legacy { models } reply always gets one usable connection.
  const fromArray = scrubModelsForMember([
    { id: 'flat-1', provider: 'openai', apiKey: 'FLAT_SECRET', images: true },
  ]);
  assert.deepEqual(Object.keys(fromArray).sort(), ['connections', 'models', 'selected']);
  assert.deepEqual(fromArray.connections, [
    {
      id: 'default',
      label: 'Available models',
      provider: 'myagent',
      method: 'api_key',
      status: 'connected',
      models: [{ id: 'flat-1', name: 'flat-1', efforts: [], images: true, audio: false }],
    },
  ]);
  assert.equal(fromArray.selected, null);
  assert.deepEqual(fromArray.models, [
    { id: 'flat-1', name: 'flat-1', provider: 'openai', capabilities: { text: true, images: true, audio: false } },
  ]);
  assert.equal(JSON.stringify(fromArray).includes('FLAT_SECRET'), false);

  const fromLegacy = scrubModelsForMember({ models: [{ id: 'legacy-1', secret: 'LEGACY_SECRET' }] });
  assert.equal(Array.isArray(fromLegacy.connections), true);
  assert.equal(fromLegacy.connections[0].id, 'default');
  assert.equal(fromLegacy.connections[0].label, 'Available models');
  assert.equal(fromLegacy.connections[0].models[0].efforts.length, 0);
  assert.equal(JSON.stringify(fromLegacy).includes('LEGACY_SECRET'), false);

  // Invalid selections fall back to null; missing input still has a connections array.
  for (const bad of [
    { selected: null },
    { selected: { connectionId: 'c' } },
    { selected: { modelId: 'm' } },
    { selected: { connectionId: 1, modelId: 'm' } },
    { selected: [] },
    null,
    7,
  ]) {
    const result = scrubModelsForMember(bad);
    assert.equal(Array.isArray(result.connections), true);
    assert.equal(result.selected, null);
    assert.equal(Array.isArray(result.models), true);
  }
  const noEffort = scrubModelsForMember({ selected: { connectionId: 'c', modelId: 'm' } });
  assert.deepEqual(noEffort.selected, { connectionId: 'c', modelId: 'm', effort: undefined });
});

test('phones store keeps per-member artifacts, schedules and default bot allowlists', async () => {
  const { dir, cleanup } = await tempDir('task-3i-phones-');
  try {
    const file = path.join(dir, 'phones.json');
    const store = createPhones({ file, log: () => {}, memberPersistDelayMs: 5 });
    const botId = randomUUID();
    const artifactId = randomUUID();
    const scheduleId = randomUUID();

    assert.equal(store.getMemberDefaultBotId('member-kid'), '');
    assert.equal(store.getMemberDefaultBotId('owner'), '');
    assert.equal(store.setMemberDefaultBotId('member-kid', botId), botId);
    assert.equal(store.getMemberDefaultBotId('member-kid'), botId);
    assert.throws(() => store.setMemberDefaultBotId('owner', botId), /valid profile/i);
    assert.throws(() => store.setMemberDefaultBotId('member-kid', ''), /not valid/i);
    assert.throws(() => store.setMemberDefaultBotId('member-kid', 5), /must be text/i);

    assert.deepEqual([...store.getMemberArtifactIds('member-kid')], []);
    assert.deepEqual([...store.getMemberArtifactIds('owner')], []);
    assert.deepEqual([...store.addMemberArtifact('member-kid', artifactId)], [artifactId]);
    assert.deepEqual([...store.addMemberArtifact('member-kid', artifactId)], [artifactId]);
    assert.throws(() => store.addMemberArtifact('owner', artifactId), /valid profile/i);
    assert.throws(() => store.removeMemberArtifact('owner', artifactId), /valid profile/i);
    assert.throws(() => store.addMemberArtifact('member-kid', ''), /not valid/i);
    assert.throws(() => store.addMemberArtifact('member-kid', 5), /must be text/i);
    assert.throws(() => store.removeMemberArtifact('member-kid', ''), /not valid/i);

    assert.deepEqual([...store.getMemberScheduleIds('member-kid')], []);
    assert.deepEqual([...store.addMemberSchedule('member-kid', scheduleId)], [scheduleId]);
    assert.throws(() => store.addMemberSchedule('owner', scheduleId), /valid profile/i);
    assert.throws(() => store.removeMemberSchedule('owner', scheduleId), /valid profile/i);
    assert.throws(() => store.addMemberSchedule('member-kid', ''), /not valid/i);
    assert.throws(() => store.addMemberSchedule('member-kid', 5), /must be text/i);

    await store.flush();
    let saved = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    assert.deepEqual(saved.memberArtifacts['member-kid'], [artifactId]);
    assert.deepEqual(saved.memberSchedules['member-kid'], [scheduleId]);
    assert.equal(saved.memberDefaultBot['member-kid'], botId);

    const reopened = createPhones({ file, log: () => {} });
    assert.deepEqual([...reopened.getMemberArtifactIds('member-kid')], [artifactId]);
    assert.deepEqual([...reopened.getMemberScheduleIds('member-kid')], [scheduleId]);
    assert.equal(reopened.getMemberDefaultBotId('member-kid'), botId);
    assert.equal(reopened.removeMemberArtifact('member-kid', artifactId), true);
    assert.equal(reopened.removeMemberArtifact('member-kid', artifactId), false);
    assert.equal(reopened.removeMemberSchedule('member-kid', scheduleId), true);
    assert.equal(reopened.removeMemberSchedule('member-kid', scheduleId), false);
    reopened.addMemberBot('member-kid', botId);
    reopened.setMemberDefaultBotId('member-kid', botId);
    reopened.removeMemberBot('member-kid', botId);
    assert.equal(reopened.getMemberDefaultBotId('member-kid'), '');
    await reopened.flush();
    saved = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    assert.equal(saved.memberArtifacts['member-kid'], undefined);
    assert.equal(saved.memberSchedules['member-kid'], undefined);
    assert.equal(saved.memberDefaultBot['member-kid'], undefined);
    reopened.close();

    // Per-profile caps: 500 artifacts and 100 schedules.
    const capped = createPhones({ file: path.join(dir, 'capped.json'), log: () => {} });
    for (let i = 0; i < 500; i += 1) capped.addMemberArtifact('member-cap', randomUUID());
    assert.throws(() => capped.addMemberArtifact('member-cap', randomUUID()), /maximum number of artifacts/i);
    for (let i = 0; i < 100; i += 1) capped.addMemberSchedule('member-cap', randomUUID());
    assert.throws(() => capped.addMemberSchedule('member-cap', randomUUID()), /maximum number of schedules/i);
    capped.close();

    // Older files without the new maps default to empty.
    const legacyFile = path.join(dir, 'legacy.json');
    await fs.promises.writeFile(
      legacyFile,
      JSON.stringify({ version: 1, phones: [], pending: [] }),
    );
    const legacy = createPhones({ file: legacyFile, log: () => {} });
    assert.deepEqual([...legacy.getMemberArtifactIds('member-kid')], []);
    assert.deepEqual([...legacy.getMemberScheduleIds('member-kid')], []);
    assert.equal(legacy.getMemberDefaultBotId('member-kid'), '');
    legacy.close();

    // Invalid owner keys or malformed new maps keep the file aside as damaged.
    for (const mutate of [
      (value) => {
        value.memberArtifacts = { owner: [randomUUID()] };
      },
      (value) => {
        value.memberArtifacts = { 'member-kid': [42] };
      },
      (value) => {
        value.memberSchedules = { 'member-kid': 'not-a-list' };
      },
      (value) => {
        value.memberDefaultBot = { owner: randomUUID() };
      },
      (value) => {
        value.memberDefaultBot = { 'member-kid': 7 };
      },
    ]) {
      const damagedFile = path.join(dir, `damaged-${randomUUID()}.json`);
      const value = { version: 1, phones: [], pending: [] };
      mutate(value);
      await fs.promises.writeFile(damagedFile, JSON.stringify(value));
      const damaged = createPhones({ file: damagedFile, log: () => {} });
      assert.ok(damaged.damaged, 'damaged file is kept aside');
      damaged.close();
    }

    for (const source of ['app/phones.mjs', 'app/gateway.mjs', 'app/member-isolation.mjs']) {
      const text = await fs.promises.readFile(path.join(appRoot, source), 'utf8');
      assert.equal(/\bTODO\b|\bFIXME\b/.test(text), false, `${source} must have no TODO`);
    }
  } finally {
    await cleanup();
  }
});

test('member state, private chat, models and owner-only routes stay isolated', async () => {
  const lab = await startLab();
  try {
    const { port, ids, owner, memberA, memberB, phones, engine, apps } = lab;

    // Member state has a stable threadId, hasMore false, ready true, and only own data.
    const stateA = await request(port, { path: '/api/state', headers: memberA.auth });
    assert.equal(stateA.status, 200, stateA.text);
    assert.equal(stateA.json.threadId, `member-thread-${memberA.profileId}`);
    assert.equal(stateA.json.hasMore, false);
    assert.equal(stateA.json.ready, true);
    assert.deepEqual(stateA.json.approvals, []);
    assert.deepEqual(stateA.json.messages, []);
    assert.deepEqual(stateA.json.bots, [{ id: ids.botA, name: 'Member A bot', avatar: 'a.png', status: 'idle' }]);
    assert.deepEqual(stateA.json.turns, [
      { id: 'turn-a', botId: ids.botA, status: 'done', createdAt: '2026-01-01T00:00:00.000Z' },
    ]);
    assert.deepEqual(stateA.json.activity, [{ botId: ids.botA, title: 'A work', doing: 'tool' }]);
    assert.deepEqual(stateA.json.tasks, [
      { id: 'task-a', botId: ids.botA, title: 'A task', status: 'open', doneWhen: 'soon' },
    ]);
    assert.deepEqual(stateA.json.schedules, [
      { id: ids.scheduleA, botId: ids.botA, title: 'A schedule', cron: '0 8 * * *', enabled: true },
    ]);
    for (const secret of [
      'OWNER_MESSAGE_SECRET',
      'OWNER_BOT_MESSAGE_SECRET',
      'OWNER_TURN_SECRET',
      'A_TURN_SECRET',
      'A_RECENT_SECRET',
      'A_TASK_SECRET',
      'A_SCHEDULE_SECRET',
      'OWNER_VAULT_SECRET',
      'A_INSTRUCTIONS_SECRET',
      ids.ownerBot,
      ids.botB,
      ids.scheduleOwner,
      ids.scheduleB,
    ]) {
      assert.equal(stateA.text.includes(secret), false, `state leaks ${secret}`);
    }

    const stateB = await request(port, { path: '/api/state', headers: memberB.auth });
    assert.equal(stateB.status, 200, stateB.text);
    assert.deepEqual(stateB.json.bots, [{ id: ids.botB, name: 'Member B bot', avatar: 'b.png', status: 'idle' }]);
    assert.deepEqual(stateB.json.schedules, [
      { id: ids.scheduleB, botId: ids.botB, title: 'B schedule', cron: '0 9 * * *', enabled: false },
    ]);
    assert.equal(stateB.text.includes(ids.botA), false);
    assert.equal(stateB.text.includes(ids.scheduleA), false);
    assert.equal(stateB.text.includes('A_TURN_SECRET'), false);

    // Owner state is unchanged and complete.
    const ownerState = await request(port, { path: '/api/state', headers: owner.auth });
    assert.equal(ownerState.status, 200, ownerState.text);
    assert.deepEqual(ownerState.json, lab.ownerState);

    // Browser is local and null, never the owner's browser.
    const browserBefore = engine.requests.length;
    const browser = await request(port, { path: '/api/browser', headers: memberA.auth });
    assert.equal(browser.status, 200, browser.text);
    assert.deepEqual(browser.json, { currentBrowser: null });
    assert.equal(
      engine.requests.slice(browserBefore).some((entry) => entry.url.startsWith('/api/browser')),
      false,
      'member browser route must not reach the owner browser',
    );

    // Models keep the mobile ModelsResponse contract: connections array, selected and flat models.
    const models = await request(port, { path: '/api/models', headers: memberA.auth });
    assert.equal(models.status, 200, models.text);
    assert.deepEqual(models.json, {
      connections: [
        {
          id: 'conn-secret-id',
          label: 'Owner connection',
          provider: 'openai',
          method: 'api_key',
          status: 'connected',
          models: [
            {
              id: 'gpt-5-mini',
              name: 'GPT Mini',
              contextWindow: 128000,
              efforts: ['low', 'high'],
              images: true,
              audio: false,
              pricing: { input: 1, output: 2 },
            },
          ],
        },
      ],
      selected: { connectionId: 'conn-secret-id', modelId: 'gpt-5-mini', effort: 'low' },
      models: [
        {
          id: 'gpt-5-mini',
          name: 'GPT Mini',
          provider: 'openai',
          capabilities: { text: true, images: true, audio: false },
        },
      ],
    });
    assert.equal(Array.isArray(models.json.connections), true);
    for (const connection of models.json.connections) {
      assert.equal(Array.isArray(connection.models), true);
      for (const entry of connection.models) {
        assert.equal(Array.isArray(entry.efforts), true);
      }
    }
    for (const secret of [
      'sk-OWNER-KEY-TAIL',
      'CONNECTION_KEY_SECRET',
      'CONNECTION_TOKEN_SECRET',
      'CONNECTION_SECRET',
      'CONNECTION_ISSUE_SECRET',
      'MODEL_SECRET',
      'MODEL_TOKEN_SECRET',
      'MODEL_ISSUE_SECRET',
      'PRICING_SECRET',
      'MODELS_SECRET',
    ]) {
      assert.equal(models.text.includes(secret), false, `models leak ${secret}`);
    }

    // Owner-only engine routes still refuse members and never reach the engine.
    const engineBefore = engine.requests.length;
    for (const route of [
      '/api/connections',
      '/api/settings',
      '/api/credentials',
      '/api/vault',
      '/api/computer-use',
      '/api/memory',
    ]) {
      for (const method of ['GET', 'POST']) {
        const answer = await request(port, {
          method,
          path: route,
          headers: memberA.auth,
          body: method === 'POST' ? { text: 'x' } : undefined,
        });
        assert.equal(answer.status, 403, `${method} ${route} must be 403`);
        assert.deepEqual(answer.json, { error: OWNER_ONLY });
      }
    }
    assert.equal(engine.requests.length, engineBefore, 'owner-only routes must not reach the engine');

    // Thread stop: never owner's thread; own bot allowed; no bot returns ok locally.
    const stopBefore = engine.requests.length;
    const stopOwner = await request(port, {
      method: 'POST',
      path: '/api/thread/stop',
      headers: memberA.auth,
      body: { botId: ids.ownerBot, all: true },
    });
    assert.equal(stopOwner.status, 403, stopOwner.text);
    assert.deepEqual(stopOwner.json, { error: OWNER_ONLY });
    assert.equal(engine.requests.length, stopBefore, 'stopping the owner thread must not reach the engine');

    const stopNoBot = await request(port, {
      method: 'POST',
      path: '/api/thread/stop',
      headers: memberB.auth,
      body: {},
    });
    assert.equal(stopNoBot.status, 200, stopNoBot.text);
    assert.deepEqual(stopNoBot.json, { ok: true });
    assert.equal(engine.requests.length, stopBefore, 'a member with no bot must not call the engine');

    const stopOwn = await request(port, {
      method: 'POST',
      path: '/api/thread/stop',
      headers: memberA.auth,
      body: { botId: ids.botA, all: true },
    });
    assert.equal(stopOwn.status, 200, stopOwn.text);
    assert.deepEqual(stopOwn.json, { ok: true });
    const stopRecord = engine.requests.slice(stopBefore).find((entry) => entry.url === '/api/thread/stop');
    assert.ok(stopRecord);
    assert.deepEqual(parsedBody(stopRecord), { botId: ids.botA }, 'all is stripped from thread stop');

    // First member message auto-creates one private default bot and never writes owner's main chat.
    assert.equal(lab.createdBots.length, 0);
    const sendA = await request(port, {
      method: 'POST',
      path: '/api/messages',
      headers: memberA.auth,
      body: {
        text: 'hello own chat',
        threadId: `member-thread-${memberA.profileId}`,
        botId: ids.ownerBot,
        chatClearedAt: '2026-01-01T00:00:00.000Z',
      },
    });
    assert.equal(sendA.status, 200, sendA.text);
    assert.equal(sendA.json.ok, true);
    assert.equal(sendA.json.threadId, `member-thread-${memberA.profileId}`);
    assert.equal(typeof sendA.json.messageId, 'string');
    assert.equal(lab.createdBots.length, 1, 'exactly one default bot is created');
    const defaultA = phones.getMemberDefaultBotId(memberA.profileId);
    assert.equal(defaultA, lab.createdBots[0]);
    assert.equal(phones.getMemberBotIds(memberA.profileId).has(defaultA), true);
    assert.equal(phones.getMemberBotIds(memberB.profileId).has(defaultA), false);
    assert.equal(lab.ownerMainWrites, 0, 'member send must never write the owner main thread');
    const createBotRequest = engine.requests.find((entry) => entry.url === '/api/bots' && entry.method === 'POST');
    assert.ok(createBotRequest);
    assert.deepEqual(parsedBody(createBotRequest), { name: 'My Agent' });
    const sentA = engine.requests.find((entry) => entry.url === '/api/messages' && entry.method === 'POST');
    assert.ok(sentA);
    const sentABody = parsedBody(sentA);
    assert.equal(sentABody.botId, defaultA);
    assert.notEqual(sentABody.botId, ids.ownerBot);
    assert.equal(sentABody.threadId, undefined, 'synthetic threadId is removed before the engine');
    assert.equal(sentABody.chatClearedAt, undefined);
    assert.equal(sentABody.text, 'hello own chat');

    // GET /api/messages uses the member's own bot messages and scrubs fields.
    const messagesA = await request(port, { path: '/api/messages', headers: memberA.auth });
    assert.equal(messagesA.status, 200, messagesA.text);
    assert.equal(messagesA.json.hasMore, false);
    assert.equal(messagesA.json.messages.length, 1);
    assert.equal(messagesA.json.messages[0].text, 'hello own chat');
    assert.equal(messagesA.json.messages[0].role, 'user');
    assert.equal(messagesA.json.messages[0].botId, defaultA);
    assert.equal(messagesA.json.messages[0].turnId, undefined, 'message turn ids are scrubbed');
    assert.equal(messagesA.text.includes('OWNER_BOT_MESSAGE_SECRET'), false);
    assert.equal(
      engine.requests.some((entry) => entry.url === `/api/bots/${defaultA}/messages` && entry.method === 'GET'),
      true,
    );
    assert.equal(
      engine.requests.some((entry) => entry.url === `/api/bots/${ids.ownerBot}/messages`),
      false,
      'member messages never read the owner bot thread',
    );

    // State now includes the member's own default bot messages, still scrubbed.
    const stateAAfter = await request(port, { path: '/api/state', headers: memberA.auth });
    assert.equal(stateAAfter.status, 200, stateAAfter.text);
    assert.equal(stateAAfter.json.threadId, `member-thread-${memberA.profileId}`);
    assert.equal(stateAAfter.json.messages.length, 1);
    assert.equal(stateAAfter.json.messages[0].text, 'hello own chat');
    assert.equal(stateAAfter.json.messages[0].turnId, undefined);
    assert.equal(stateAAfter.text.includes('OWNER_MESSAGE_SECRET'), false);

    // Member B gets a different private default bot and cannot see Member A's chat.
    const sendB = await request(port, {
      method: 'POST',
      path: '/api/messages',
      headers: memberB.auth,
      body: { text: 'hello B chat', botId: ids.ownerBot },
    });
    assert.equal(sendB.status, 200, sendB.text);
    assert.equal(lab.createdBots.length, 2);
    const defaultB = phones.getMemberDefaultBotId(memberB.profileId);
    assert.notEqual(defaultB, defaultA);
    assert.equal(lab.ownerMainWrites, 0);
    const messagesB = await request(port, { path: '/api/messages', headers: memberB.auth });
    assert.equal(messagesB.status, 200, messagesB.text);
    assert.equal(messagesB.json.messages.length, 1);
    assert.equal(messagesB.json.messages[0].text, 'hello B chat');
    const messagesAAgain = await request(port, { path: '/api/messages', headers: memberA.auth });
    assert.equal(messagesAAgain.json.messages.length, 1);
    assert.equal(messagesAAgain.json.messages[0].text, 'hello own chat');

    // JSON audio message also forces the private bot and strips the synthetic thread id.
    const audioA = await request(port, {
      method: 'POST',
      path: '/api/audio',
      headers: { ...memberA.auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        text: 'voice note',
        threadId: `member-thread-${memberA.profileId}`,
        botId: ids.ownerBot,
      }),
    });
    assert.equal(audioA.status, 200, audioA.text);
    const audioRecord = engine.requests.filter((entry) => entry.url === '/api/audio' && entry.method === 'POST').pop();
    assert.ok(audioRecord);
    const audioBody = parsedBody(audioRecord);
    assert.equal(audioBody.botId, defaultA);
    assert.equal(audioBody.threadId, undefined);
    assert.equal(lab.ownerMainWrites, 0);

    // Member My apps routes pass with the member's own profile, never a spoofed one.
    for (const [method, route, body] of [
      ['GET', '/my-apps/api/layout', undefined],
      ['PUT', '/my-apps/api/layout', { revision: 1, tabs: ['feed', 'todo', 'goals', 'library', 'ideas'], hidden: [] }],
      ['GET', '/my-apps/api/changes?since=0', undefined],
      ['GET', '/my-apps/api/todos', undefined],
      ['POST', '/my-apps/api/todos', { title: 'Buy milk' }],
      ['GET', '/my-apps/api/reminders', undefined],
      ['POST', '/my-apps/api/reminders', { text: 'Call home' }],
      ['GET', '/my-apps/api/reminders/full', undefined],
      ['GET', '/my-apps/api/media/key', undefined],
    ]) {
      const answer = await request(port, {
        method,
        path: route,
        headers: {
          ...memberA.auth,
          'x-myagent-profile': 'owner',
          'x-myagent-profile-extra': memberB.profileId,
          'x-nod-initial-state': 'chat',
          'x-custom-smuggle': 'SMUGGLE_SECRET',
        },
        body,
      });
      assert.equal(answer.status, 200, `${method} ${route}: ${answer.text}`);
      assert.equal(answer.json.profile, memberA.profileId, `${method} ${route} must carry member A profile`);
      const forwarded = apps.requests[apps.requests.length - 1];
      assert.equal(forwarded.headers['x-myagent-profile'], memberA.profileId);
      assert.equal(forwarded.headers['x-nod-initial-state'], undefined);
      assert.equal(forwarded.headers['x-custom-smuggle'], undefined);
      assert.equal(forwarded.headers.authorization, 'Bearer apps-key');
    }
    const ownerLayout = await request(port, {
      path: '/my-apps/api/layout',
      headers: { ...owner.auth, 'x-myagent-profile': memberA.profileId },
    });
    assert.equal(ownerLayout.status, 200, ownerLayout.text);
    assert.equal(ownerLayout.json.profile, 'owner');
    for (const [method, route] of [
      ['GET', '/my-apps/api/toolbox'],
      ['PUT', '/my-apps/api/media/key'],
      ['DELETE', '/my-apps/api/media/key'],
    ]) {
      const refused = await request(port, { method, path: route, headers: memberA.auth, body: method === 'PUT' ? { key: 'k' } : undefined });
      assert.equal(refused.status, 403, `${method} ${route} must be 403`);
      assert.deepEqual(refused.json, { error: OWNER_ONLY });
    }
  } finally {
    await lab.close();
  }
});

test('member artifacts and schedules isolate Member A, Member B and Owner', async () => {
  const lab = await startLab();
  try {
    const { port, ids, owner, memberA, memberB, phones, engine } = lab;

    // Library list is strictly filtered; no owner cursor leaks.
    const listA = await request(port, { path: '/api/artifacts', headers: memberA.auth });
    assert.equal(listA.status, 200, listA.text);
    assert.deepEqual(Object.keys(listA.json), ['artifacts']);
    assert.deepEqual(listA.json.artifacts.map((item) => item.id), [ids.artifactA]);
    assert.equal(listA.text.includes('OWNER_CURSOR_SECRET'), false);
    assert.equal(listA.text.includes(ids.artifactOwner), false);
    assert.equal(listA.text.includes(ids.artifactB), false);
    const listB = await request(port, { path: '/api/artifacts', headers: memberB.auth });
    assert.equal(listB.status, 200, listB.text);
    assert.deepEqual(listB.json.artifacts.map((item) => item.id), [ids.artifactB]);
    const listOwner = await request(port, { path: '/api/artifacts', headers: owner.auth });
    assert.equal(listOwner.status, 200, listOwner.text);
    assert.equal(listOwner.json.artifacts.length, 3);
    assert.equal(listOwner.json.next, 'OWNER_CURSOR_SECRET');

    // Own artifact routes work; another member's or the owner's are 403 and never reach the engine.
    const metaA = await request(port, { path: `/api/artifacts/${ids.artifactA}/metadata`, headers: memberA.auth });
    assert.equal(metaA.status, 200, metaA.text);
    assert.equal(metaA.json.id, ids.artifactA);
    const versionsA = await request(port, { path: `/api/artifacts/${ids.artifactA}/versions`, headers: memberA.auth });
    assert.equal(versionsA.status, 200, versionsA.text);
    assert.deepEqual(versionsA.json, { versions: [] });
    const contentA = await request(port, { path: `/api/artifacts/${ids.artifactA}`, headers: memberA.auth });
    assert.equal(contentA.status, 200, contentA.text);
    assert.equal(contentA.text, 'file bytes');
    const putA = await request(port, {
      method: 'PUT',
      path: `/api/artifacts/${ids.artifactA}`,
      headers: { ...memberA.auth, 'content-type': 'text/plain' },
      body: 'new bytes',
    });
    assert.equal(putA.status, 200, putA.text);
    assert.equal(putA.json.id, ids.artifactA);

    const crossBefore = engine.requests.length;
    for (const [method, pathName] of [
      ['GET', `/api/artifacts/${ids.artifactB}/metadata`],
      ['GET', `/api/artifacts/${ids.artifactOwner}/metadata`],
      ['GET', `/api/artifacts/${ids.artifactB}/versions`],
      ['GET', `/api/artifacts/${ids.artifactOwner}`],
      ['PUT', `/api/artifacts/${ids.artifactB}`],
      ['DELETE', `/api/artifacts/${ids.artifactB}`],
      ['DELETE', `/api/artifacts/${ids.artifactOwner}`],
    ]) {
      const refused = await request(port, {
        method,
        path: pathName,
        headers: memberA.auth,
        body: method === 'PUT' ? 'x' : undefined,
      });
      assert.equal(refused.status, 403, `${method} ${pathName} must be 403`);
      assert.deepEqual(refused.json, { error: OWNER_ONLY });
    }
    assert.equal(engine.requests.length, crossBefore, 'cross-member artifact routes must not reach the engine');

    // Upload registers the returned artifact id for that member only.
    const uploadA = await request(port, {
      method: 'POST',
      path: '/api/uploads',
      headers: { ...memberA.auth, 'content-type': 'text/plain' },
      body: 'hello upload',
    });
    assert.equal(uploadA.status, 200, uploadA.text);
    const uploadedId = uploadA.json.id;
    assert.match(uploadedId, /^[0-9a-f-]{36}$/i);
    assert.equal(phones.getMemberArtifactIds(memberA.profileId).has(uploadedId), true);
    assert.equal(phones.getMemberArtifactIds(memberB.profileId).has(uploadedId), false);
    assert.equal(phones.getMemberArtifactIds(owner.profileId).has(uploadedId), false);
    const listAAfterUpload = await request(port, { path: '/api/artifacts', headers: memberA.auth });
    assert.deepEqual(listAAfterUpload.json.artifacts.map((item) => item.id).sort(), [ids.artifactA, uploadedId].sort());
    const listBAfterUpload = await request(port, { path: '/api/artifacts', headers: memberB.auth });
    assert.deepEqual(listBAfterUpload.json.artifacts.map((item) => item.id), [ids.artifactB]);
    const crossUpload = await request(port, { path: `/api/artifacts/${uploadedId}/metadata`, headers: memberB.auth });
    assert.equal(crossUpload.status, 403, crossUpload.text);

    // DELETE success removes the id from that member's allowlist immediately.
    const deleteUploaded = await request(port, {
      method: 'DELETE',
      path: `/api/artifacts/${uploadedId}`,
      headers: memberA.auth,
    });
    assert.equal(deleteUploaded.status, 200, deleteUploaded.text);
    assert.deepEqual(deleteUploaded.json, { ok: true });
    assert.equal(phones.getMemberArtifactIds(memberA.profileId).has(uploadedId), false);
    const afterDelete = await request(port, { path: `/api/artifacts/${uploadedId}/metadata`, headers: memberA.auth });
    assert.equal(afterDelete.status, 403, afterDelete.text);
    assert.equal(phones.getMemberArtifactIds(memberB.profileId).has(ids.artifactB), true);

    const deleteOwn = await request(port, {
      method: 'DELETE',
      path: `/api/artifacts/${ids.artifactA}`,
      headers: memberA.auth,
    });
    assert.equal(deleteOwn.status, 200, deleteOwn.text);
    assert.equal(phones.getMemberArtifactIds(memberA.profileId).has(ids.artifactA), false);

    // Schedules list is strictly filtered; owner gets the raw array.
    const schedulesA = await request(port, { path: '/api/schedules', headers: memberA.auth });
    assert.equal(schedulesA.status, 200, schedulesA.text);
    assert.deepEqual(schedulesA.json.map((item) => item.id), [ids.scheduleA]);
    assert.equal(schedulesA.text.includes(ids.scheduleOwner), false);
    assert.equal(schedulesA.text.includes(ids.scheduleB), false);
    const schedulesB = await request(port, { path: '/api/schedules', headers: memberB.auth });
    assert.equal(schedulesB.status, 200, schedulesB.text);
    assert.deepEqual(schedulesB.json.map((item) => item.id), [ids.scheduleB]);
    const schedulesOwner = await request(port, { path: '/api/schedules', headers: owner.auth });
    assert.equal(schedulesOwner.status, 200, schedulesOwner.text);
    assert.equal(schedulesOwner.json.length, 3);

    // Cross-member and owner schedule routes are 403 and never reach the engine.
    const scheduleCrossBefore = engine.requests.length;
    for (const [method, pathName] of [
      ['GET', `/api/schedules/${ids.scheduleB}`],
      ['PATCH', `/api/schedules/${ids.scheduleOwner}`],
      ['DELETE', `/api/schedules/${ids.scheduleB}`],
      ['POST', `/api/schedules/${ids.scheduleOwner}/run`],
      ['POST', `/api/schedules/${ids.scheduleB}/run`],
    ]) {
      const refused = await request(port, {
        method,
        path: pathName,
        headers: memberA.auth,
        body: method === 'PATCH' ? { title: 'hack' } : method === 'POST' ? {} : undefined,
      });
      assert.equal(refused.status, 403, `${method} ${pathName} must be 403`);
      assert.deepEqual(refused.json, { error: OWNER_ONLY });
    }
    assert.equal(engine.requests.length, scheduleCrossBefore, 'cross-member schedule routes must not reach the engine');

    // Creating a schedule registers its id for that member only; an owner botId is removed.
    const createA = await request(port, {
      method: 'POST',
      path: '/api/schedules',
      headers: memberA.auth,
      body: {
        title: 'My schedule',
        prompt: 'Do the thing',
        cron: '* * * * *',
        botId: ids.ownerBot,
      },
    });
    assert.equal(createA.status, 200, createA.text);
    const createdScheduleId = createA.json.id;
    assert.match(createdScheduleId, /^[0-9a-f-]{36}$/i);
    assert.equal(phones.getMemberScheduleIds(memberA.profileId).has(createdScheduleId), true);
    assert.equal(phones.getMemberScheduleIds(memberB.profileId).has(createdScheduleId), false);
    const createRequest = engine.requests.filter((entry) => entry.url === '/api/schedules' && entry.method === 'POST').pop();
    assert.ok(createRequest);
    const createBody = parsedBody(createRequest);
    assert.notEqual(createBody.botId, ids.ownerBot, 'member cannot make an owner bot schedule');
    assert.equal(createBody.title, 'My schedule');
    const schedulesAAfterCreate = await request(port, { path: '/api/schedules', headers: memberA.auth });
    assert.equal(schedulesAAfterCreate.json.some((item) => item.id === createdScheduleId), true);
    const schedulesBAfterCreate = await request(port, { path: '/api/schedules', headers: memberB.auth });
    assert.equal(schedulesBAfterCreate.json.some((item) => item.id === createdScheduleId), false);
    const crossCreated = await request(port, { path: `/api/schedules/${createdScheduleId}`, headers: memberB.auth });
    assert.equal(crossCreated.status, 403, crossCreated.text);

    // Own schedule GET/PATCH/run work and DELETE removes the allowlist entry.
    const getCreated = await request(port, { path: `/api/schedules/${createdScheduleId}`, headers: memberA.auth });
    assert.equal(getCreated.status, 200, getCreated.text);
    assert.equal(getCreated.json.id, createdScheduleId);
    const patchCreated = await request(port, {
      method: 'PATCH',
      path: `/api/schedules/${createdScheduleId}`,
      headers: memberA.auth,
      body: { title: 'Patched' },
    });
    assert.equal(patchCreated.status, 200, patchCreated.text);
    const runCreated = await request(port, {
      method: 'POST',
      path: `/api/schedules/${createdScheduleId}/run`,
      headers: memberA.auth,
      body: {},
    });
    assert.equal(runCreated.status, 200, runCreated.text);
    assert.equal(runCreated.json.scheduleId, createdScheduleId);
    const deleteCreated = await request(port, {
      method: 'DELETE',
      path: `/api/schedules/${createdScheduleId}`,
      headers: memberA.auth,
    });
    assert.equal(deleteCreated.status, 200, deleteCreated.text);
    assert.deepEqual(deleteCreated.json, { ok: true });
    assert.equal(phones.getMemberScheduleIds(memberA.profileId).has(createdScheduleId), false);
    const afterScheduleDelete = await request(port, {
      path: `/api/schedules/${createdScheduleId}`,
      headers: memberA.auth,
    });
    assert.equal(afterScheduleDelete.status, 403, afterScheduleDelete.text);
    assert.equal(phones.getMemberScheduleIds(memberB.profileId).has(ids.scheduleB), true);
  } finally {
    await lab.close();
  }
});
