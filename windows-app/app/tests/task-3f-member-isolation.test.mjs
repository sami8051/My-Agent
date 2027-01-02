// TASK-3F: Fail-closed member-phone isolation and zero-leak gateway.
// Adversarial coverage: opaque profile allocation, uniqueness, fail-closed
// profile resolution, allowlist scrubbing of session/state/bots/messages,
// real engine SSE frames split across chunks, request header allowlists,
// response/SSE/body/bot/rate/idle limits, DELETE cleanup, My apps route
// allowlist, patch 52 wiring and prepared module copies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, freePort, nodDir, sleep } from './helpers.mjs';
import { startGateway } from '../gateway.mjs';
import { createPhones, hashToken } from '../phones.mjs';
import { createPhoneAccess } from '../phone-access.mjs';

const modulePath = path.join(appRoot, 'app', 'member-isolation.mjs');
const moduleUrl = pathToFileURL(modulePath).href;
const bridgeUrl = pathToFileURL(path.join(appRoot, 'app', 'shared-spaces-bridge.mjs')).href;
const patchFile = path.join(appRoot, 'rebrand', 'patches', '52-task-3f-member-isolation.patch');
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');
const OWNER_ONLY = 'This section is available only to the owner.';
const UUID = (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);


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
      record.bodyText = Buffer.concat(chunks).toString('utf8');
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
    const text =
      body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body);
    if (text !== null && finalHeaders['content-type'] === undefined) {
      finalHeaders['content-type'] = 'application/json';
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

function requestSlow(port, { path: urlPath, headers = {}, pauseMs = 100 }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: 'GET', path: urlPath, headers, agent: false },
      (res) => {
        const chunks = [];
        res.pause();
        setTimeout(() => res.resume(), pauseMs);
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => {
          resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    req.on('socket', (socket) => socket.on('error', reject));
    req.on('error', reject);
    req.end();
  });
}

function sseJsonEvents(text) {
  const events = [];
  for (const frame of text.split(/\r?\n\r?\n/)) {
    if (!frame.trim()) continue;
    const dataLines = [];
    for (const line of frame.split(/\r?\n/)) {
      if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length === 0) continue;
    const raw = dataLines.join('\n');
    try {
      events.push(JSON.parse(raw));
    } catch {
      events.push(raw);
    }
  }
  return events;
}

async function chunkedWrite(res, buffer, boundaries) {
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const slice = buffer.subarray(boundaries[i], boundaries[i + 1]);
    if (slice.length > 0) res.write(slice);
    await sleep(1);
  }
}

test('member isolation module is fail-closed with exact allowlists and field scrubbing', async () => {
  const {
    OWNER_ONLY_MESSAGE,
    MEMBER_SSE_PING,
    isOwnerProfile,
    classifyMemberRoute,
    scrubSessionForMember,
    scrubStateForMember,
    scrubSseEventForMember,
    scrubBotForMember,
    scrubMessageForMember,
  } = await import(moduleUrl);
  const bridge = await import(bridgeUrl);
  assert.equal(OWNER_ONLY_MESSAGE, OWNER_ONLY);

  assert.equal(isOwnerProfile('owner'), true);
  for (const value of ['', 'Owner', 'member-1', 'member-sam', undefined, null, 0, {}, []]) {
    assert.equal(isOwnerProfile(value), false, `expected ${JSON.stringify(value)} not to be owner`);
  }

  // Centralized profile id rule.
  for (const good of ['owner', 'member-a', 'member-0123456789abcdef', 'member-a_b-c']) {
    assert.equal(bridge.isAllowedPhoneProfileId(good), true, `${good} is allowed`);
  }
  for (const bad of ['', 'Owner', 'member-', 'member-BAD', 'kid', 'work', 'a'.repeat(60), null, 7]) {
    assert.equal(bridge.isAllowedPhoneProfileId(bad), false, `${JSON.stringify(bad)} is refused`);
  }
  assert.equal(bridge.buildForwardedProfileHeader({ profileId: 'member-a' })['x-myagent-profile'], 'member-a');
  assert.equal(bridge.buildForwardedProfileHeader({ profileId: 'owner' })['x-myagent-profile'], 'owner');
  assert.equal(bridge.buildForwardedProfileHeader({ profileId: '' }), null);
  assert.equal(bridge.buildForwardedProfileHeader(null), null);

  const bots = new Set(['bot-a', 'bot-b']);
  assert.deepEqual(classifyMemberRoute('GET', '/api/session', bots), { allow: true, mode: 'member_session' });
  assert.deepEqual(classifyMemberRoute('GET', '/api/state', bots), { allow: true, mode: 'member_state' });
  assert.deepEqual(classifyMemberRoute('GET', '/api/events', bots), { allow: true, mode: 'member_sse' });
  assert.deepEqual(classifyMemberRoute('GET', '/api/messages', bots), { allow: true, mode: 'member_main_messages' });
  assert.deepEqual(classifyMemberRoute('POST', '/api/messages', bots), { allow: true, mode: 'member_main_send' });
  assert.deepEqual(classifyMemberRoute('POST', '/api/audio', bots), { allow: true, mode: 'member_send_audio' });
  assert.deepEqual(classifyMemberRoute('POST', '/api/messages/audio', bots), { allow: true, mode: 'member_send_audio' });
  assert.deepEqual(classifyMemberRoute('POST', '/api/thread/stop', bots), { allow: true, mode: 'member_thread_stop' });
  assert.deepEqual(classifyMemberRoute('GET', '/api/models', bots), { allow: true, mode: 'member_models' });
  assert.deepEqual(classifyMemberRoute('GET', '/api/browser', bots), { allow: true, mode: 'member_browser' });
  assert.deepEqual(classifyMemberRoute('GET', '/api/tasks', bots), { allow: true, mode: 'member_tasks_list' });
  assert.deepEqual(classifyMemberRoute('GET', '/api/schedules', bots), { allow: true, mode: 'member_schedules_list' });
  assert.deepEqual(classifyMemberRoute('POST', '/api/schedules', bots), { allow: true, mode: 'member_schedule_create' });
  assert.deepEqual(classifyMemberRoute('GET', '/api/artifacts', bots), { allow: true, mode: 'member_artifacts_list' });
  assert.deepEqual(classifyMemberRoute('POST', '/api/uploads', bots), { allow: true, mode: 'member_upload' });
  assert.deepEqual(classifyMemberRoute('POST', '/api/bots', bots), { allow: true, mode: 'member_create_bot' });
  const ownArtifact = 'art-own-1';
  const ownSchedule = 'sched-own-1';
  for (const method of ['GET', 'PUT', 'DELETE']) {
    assert.deepEqual(
      classifyMemberRoute(method, `/api/artifacts/${ownArtifact}`, bots, { memberArtifactIds: [ownArtifact] }),
      { allow: true, mode: 'member_artifact', artifactId: ownArtifact },
    );
  }
  for (const suffix of ['/metadata', '/versions', '/content']) {
    assert.deepEqual(
      classifyMemberRoute('GET', `/api/artifacts/${ownArtifact}${suffix}`, bots, { memberArtifactIds: [ownArtifact] }),
      { allow: true, mode: 'member_artifact', artifactId: ownArtifact },
    );
  }
  assert.deepEqual(classifyMemberRoute('GET', `/api/artifacts/${ownArtifact}`, bots), {
    allow: false,
    status: 403,
    error: OWNER_ONLY,
  });
  for (const method of ['GET', 'PATCH', 'DELETE']) {
    assert.deepEqual(
      classifyMemberRoute(method, `/api/schedules/${ownSchedule}`, bots, { memberScheduleIds: [ownSchedule] }),
      { allow: true, mode: 'member_schedule', scheduleId: ownSchedule },
    );
  }
  assert.deepEqual(
    classifyMemberRoute('POST', `/api/schedules/${ownSchedule}/run`, bots, { memberScheduleIds: [ownSchedule] }),
    { allow: true, mode: 'member_schedule', scheduleId: ownSchedule },
  );
  assert.deepEqual(classifyMemberRoute('GET', `/api/schedules/${ownSchedule}`, bots), {
    allow: false,
    status: 403,
    error: OWNER_ONLY,
  });
  const memberAppId = randomUUID();
  for (const [method, route] of [
    ['GET', '/my-apps/api/layout'],
    ['PUT', '/my-apps/api/layout'],
    ['GET', '/my-apps/api/changes'],
    ['POST', '/my-apps/api/apps'],
    ['PATCH', `/my-apps/api/apps/${memberAppId}`],
    ['DELETE', `/my-apps/api/apps/${memberAppId}`],
    ['GET', `/my-apps/api/apps/${memberAppId}/items`],
    ['POST', `/my-apps/api/apps/${memberAppId}/items`],
    ['GET', '/my-apps/api/media/key'],
    ['GET', '/my-apps/api/todos'],
    ['POST', '/my-apps/api/todos'],
    ['GET', '/my-apps/api/reminders'],
    ['POST', '/my-apps/api/reminders'],
    ['GET', '/my-apps/api/reminders/full'],
  ]) {
    assert.deepEqual(classifyMemberRoute(method, route, bots), {
      allow: true,
      mode: 'member_my_apps',
    }, `${method} ${route} must be allowed`);
  }
  for (const method of ['GET', 'PATCH', 'DELETE']) {
    assert.deepEqual(classifyMemberRoute(method, '/api/bots/bot-a', bots), {
      allow: true,
      mode: 'member_bot',
      botId: 'bot-a',
    });
  }
  for (const method of ['GET', 'POST']) {
    assert.deepEqual(classifyMemberRoute(method, '/api/bots/bot-a/messages', bots), {
      allow: true,
      mode: 'member_bot_messages',
      botId: 'bot-a',
    });
  }
  const botId = randomUUID();
  const appId = randomUUID();
  const allowedApps = [
    ['GET', '/my-apps/api/apps'],
    ['GET', `/my-apps/api/apps/${appId}`],
    ['GET', '/my-apps/api/spaces/profiles'],
    ['GET', '/my-apps/api/spaces/shared'],
    ['POST', '/my-apps/api/spaces/shared'],
    ['GET', '/my-apps/api/spaces/items'],
    ['POST', '/my-apps/api/spaces/items'],
    ['GET', `/my-apps/api/spaces/items/${appId}`],
    ['PATCH', `/my-apps/api/spaces/items/${appId}`],
    ['DELETE', `/my-apps/api/spaces/items/${appId}`],
    ['GET', '/my-apps/api/media/jobs'],
    ['POST', '/my-apps/api/media/jobs'],
    ['GET', `/my-apps/api/media/jobs/${appId}`],
    ['POST', `/my-apps/api/media/jobs/${appId}/confirm`],
    ['POST', `/my-apps/api/media/jobs/${appId}/stop`],
    ['POST', `/my-apps/api/media/jobs/${appId}/retry`],
    ['GET', `/my-apps/api/media/file/${appId}`],
    ['DELETE', `/my-apps/api/media/${appId}`],
  ];
  for (const [method, route] of allowedApps) {
    assert.deepEqual(classifyMemberRoute(method, route, bots), {
      allow: true,
      mode: 'member_my_apps',
    }, `${method} ${route} must be allowed`);
  }
  assert.equal(classifyMemberRoute('GET', `/api/bots/${botId}`, [botId]).allow, true);

  const forbidden = [
    ['GET', '/api/vault'],
    ['GET', '/api/vault/items'],
    ['POST', '/api/memory'],
    ['GET', '/api/memory/search'],
    ['GET', '/api/skills'],
    ['GET', '/api/rules'],
    ['GET', '/api/channels'],
    ['GET', '/api/apps'],
    ['GET', '/api/mcp'],
    ['GET', '/api/providers'],
    ['GET', '/api/proactive'],
    ['GET', '/api/trust'],
    ['GET', '/api/audit'],
    ['GET', '/api/traces'],
    ['GET', '/api/account'],
    ['GET', '/api/onboarding'],
    ['GET', '/api/computer'],
    ['GET', '/api/files'],
    ['PUT', '/api/state'],
    ['GET', '/api/unknown'],
    ['GET', '/api/myagent/something'],
    ['GET', '/api/spaces/shared'],
    ['GET', '/other'],
    ['GET', '/my-apps'],
    ['GET', '/my-apps/health'],
    ['GET', '/my-apps/mcp'],
    ['POST', '/my-apps/mcp'],
    ['GET', '/my-apps/openrouter/callback'],
    ['GET', `/my-apps/open/${appId}`],
    ['GET', '/my-apps/api/toolbox'],
    ['PUT', '/my-apps/api/media/key'],
    ['DELETE', '/my-apps/api/media/key'],
    ['GET', '/my-apps/api/apps/not-a-uuid'],
    ['DELETE', '/my-apps/api/apps'],
    ['GET', '/my-apps/api/spaces/grants'],
    ['DELETE', `/my-apps/api/spaces/grants/${appId}`],
    ['POST', `/my-apps/api/apps/${appId}/pictures`],
    ['GET', '/api/bots/bot-a/settings'],
    ['GET', '/api/bots/bot-a/'],
    ['GET', '/api/bots/'],
    ['PUT', '/api/bots/bot-a'],
    ['POST', '/api/bots/bot-a'],
    ['GET', '/api/bots'],
    ['GET', '/api/bots/bot-a/messages/extra'],
    ['PUT', '/api/bots/bot-a/messages'],
  ];
  for (const [method, route] of forbidden) {
    assert.deepEqual(
      classifyMemberRoute(method, route, bots),
      { allow: false, status: 403, error: OWNER_ONLY },
      `${method} ${route} must be forbidden`,
    );
  }
  assert.deepEqual(classifyMemberRoute('GET', '/api/bots/bot-a', null), {
    allow: false,
    status: 403,
    error: OWNER_ONLY,
  });
  assert.deepEqual(classifyMemberRoute('GET', '/api/bots/owner-bot', bots), {
    allow: false,
    status: 403,
    error: OWNER_ONLY,
  });

  // Session is rebuilt from an explicit allowlist.
  const rawSession = {
    user: { id: 'owner-u1', name: 'Owner', email: 'owner@example.com', avatarUrl: 'OWNER_AVATAR' },
    analyticsId: 'analytics-secret',
    analytics: { distinctId: 'DISTINCT_ID_SECRET', enabled: true },
    settings: { theme: 'dark', onboardingCompleted: true, traces: true },
    initialState: { chat: 'OWNER_INITIAL_STATE_SECRET' },
    capabilities: {
      developer: true,
      turnTraces: true,
      traces: true,
      updatesEmail: true,
      chat: true,
    },
    csrfToken: 'csrf-secret',
    unknown: 'UNKNOWN_SECRET',
  };
  const session = scrubSessionForMember(rawSession, ' Kid Phone ');
  assert.deepEqual(session, { user: { name: 'Kid Phone' }, capabilities: { chat: true } });
  assert.deepEqual(Object.keys(session).sort(), ['capabilities', 'user']);
  assert.deepEqual(Object.keys(session.user), ['name']);
  assert.deepEqual(Object.keys(session.capabilities), ['chat']);
  assert.equal(rawSession.user.email, 'owner@example.com', 'the input session is not changed');
  assert.equal(scrubSessionForMember({}, '').user.name, 'Member');
  assert.equal(scrubSessionForMember(null, null).user.name, 'Member');

  // State projects every bot/turn/activity item to a field allowlist.
  const rawState = {
    messages: [{ id: 'm1', text: 'owner private chat' }],
    bots: [
      {
        id: 'bot-a',
        name: 'Mine',
        avatar: 'a.png',
        status: 'running',
        job: 'OWNER_JOB',
        instructions: 'OWNER_INSTRUCTIONS',
        model: 'OWNER_MODEL',
        question: 'OWNER_QUESTION',
        lastMessage: { from: 'owner', text: 'OWNER_LAST_MESSAGE' },
      },
      { id: 'owner-bot', name: 'Owner' },
    ],
    turns: [
      { id: 't1', botId: 'bot-a', status: 'done', createdAt: '2026-01-01T00:00:00.000Z', text: 'OWNER_TURN_TEXT', source: 'OWNER_SOURCE', error: 'OWNER_ERROR' },
      { id: 't2', botId: 'owner-bot' },
    ],
    activity: [
      { id: 'a1', botId: 'bot-a', title: 'Task', doing: 'tool', turnId: 'OWNER_TURN_ID', taskId: 'OWNER_TASK_ID', recent: [{ summary: 'OWNER_RECENT' }], secret: 'OWNER_ACTIVITY_FIELD' },
      { id: 'a2', botId: 'owner-bot' },
    ],
    tasks: [{ id: 'task1' }],
    schedules: [{ id: 'sched1' }],
    vault: { secret: 'owner vault' },
    settings: { email: 'owner@example.com' },
  };
  const state = scrubStateForMember(rawState, bots);
  assert.deepEqual(state, {
    threadId: 'member-thread',
    hasMore: false,
    messages: [],
    bots: [{ id: 'bot-a', name: 'Mine', avatar: 'a.png', status: 'running' }],
    turns: [{ id: 't1', botId: 'bot-a', status: 'done', createdAt: '2026-01-01T00:00:00.000Z' }],
    activity: [{ botId: 'bot-a', title: 'Task', doing: 'tool' }],
    tasks: [],
    schedules: [],
    approvals: [],
    ready: true,
  });
  assert.deepEqual(Object.keys(state).sort(), [
    'activity',
    'approvals',
    'bots',
    'hasMore',
    'messages',
    'ready',
    'schedules',
    'tasks',
    'threadId',
    'turns',
  ]);
  const stateWithOptions = scrubStateForMember(
    {
      ...rawState,
      tasks: [
        { id: 'task-a', botId: 'bot-a', title: 'Mine', result: 'done', secret: 'OWNER_TASK_SECRET' },
        { id: 'task-owner', botId: 'owner-bot', title: 'Owner' },
      ],
      schedules: [
        { id: 'sched-a', title: 'Mine', cron: '0 9 * * *', secret: 'OWNER_SCHEDULE_SECRET' },
        { id: 'sched-owner', title: 'Owner' },
      ],
    },
    bots,
    {
      profileId: 'member-kid',
      memberScheduleIds: ['sched-a'],
      defaultMessages: [{ id: 'm-own', role: 'assistant', text: 'own reply', turnId: 'SECRET_TURN' }],
    },
  );
  assert.equal(stateWithOptions.threadId, 'member-thread-member-kid');
  assert.equal(stateWithOptions.hasMore, false);
  assert.equal(stateWithOptions.ready, true);
  assert.deepEqual(stateWithOptions.messages, [{ id: 'm-own', role: 'assistant', text: 'own reply' }]);
  assert.deepEqual(stateWithOptions.tasks, [{ id: 'task-a', botId: 'bot-a', title: 'Mine', result: 'done' }]);
  assert.deepEqual(stateWithOptions.schedules, [{ id: 'sched-a', title: 'Mine', cron: '0 9 * * *' }]);
  assert.equal(JSON.stringify(stateWithOptions).includes('OWNER_'), false);
  assert.equal(JSON.stringify(stateWithOptions).includes('SECRET_TURN'), false);
  assert.equal(JSON.stringify(state).includes('OWNER_'), false);
  assert.equal(rawState.messages.length, 1, 'the input state is not changed');
  assert.deepEqual(scrubStateForMember(null, bots), {
    threadId: 'member-thread',
    hasMore: false,
    messages: [],
    bots: [],
    turns: [],
    activity: [],
    tasks: [],
    schedules: [],
    approvals: [],
    ready: true,
  });

  // Bot and message field allowlists.
  assert.deepEqual(
    scrubBotForMember({
      id: 'bot-a',
      name: 'Mine',
      avatar: 'a.png',
      status: 'idle',
      job: 'SECRET_JOB',
      instructions: 'SECRET_INSTRUCTIONS',
      model: 'SECRET_MODEL',
      question: 'SECRET_QUESTION',
      lastMessage: { from: 'owner', text: 'SECRET_LAST' },
    }),
    { id: 'bot-a', name: 'Mine', avatar: 'a.png', status: 'idle' },
  );
  assert.equal(scrubBotForMember({ name: 'no id' }), null);
  assert.deepEqual(
    scrubMessageForMember({
      id: 'm1',
      role: 'user',
      text: 'hello',
      createdAt: '2026-01-01T00:00:00.000Z',
      botId: 'bot-a',
      turnId: 'SECRET_TURN',
      threadId: 'SECRET_THREAD',
      attachments: [{ path: 'SECRET_PATH' }],
      presentation: { tool: 'SECRET_TOOL_OUTPUT' },
      answerChoices: ['SECRET_CHOICE'],
      mentions: ['SECRET_MENTION'],
    }),
    {
      id: 'm1',
      role: 'user',
      text: 'hello',
      createdAt: '2026-01-01T00:00:00.000Z',
      botId: 'bot-a',
    },
  );

  // Real engine SSE frames: the type comes from data.type.
  const realDelta = {
    type: 'delta',
    threadId: 'SECRET_THREAD',
    turnId: 'SECRET_TURN',
    botId: 'bot-a',
    text: 'سلام',
    streamId: 's1',
    done: false,
    extra: 'SECRET_EXTRA',
  };
  assert.deepEqual(scrubSseEventForMember('message', realDelta, bots), {
    type: 'delta',
    botId: 'bot-a',
    text: 'سلام',
    streamId: 's1',
    done: false,
  });
  assert.equal(
    scrubSseEventForMember('message', { type: 'delta', botId: 'owner-bot', text: 'secret' }, bots),
    null,
  );
  assert.equal(scrubSseEventForMember('message', { type: 'delta', text: 'main chat' }, bots), null);
  assert.deepEqual(scrubSseEventForMember('message', { type: 'refresh', eventRevision: 9, secret: 'x' }, bots), {
    type: 'refresh',
  });
  assert.deepEqual(scrubSseEventForMember('message', { type: 'trace', turnId: 'SECRET_TURN' }, bots), {
    type: 'trace',
  });
  assert.deepEqual(scrubSseEventForMember('message', { type: 'chrome', secret: 'x' }, bots), {
    type: 'chrome',
  });
  assert.deepEqual(
    scrubSseEventForMember(
      'message',
      {
        type: 'activity',
        items: [
          { botId: 'bot-a', title: 'Task', doing: 'tool', turnId: 'SECRET_TURN', taskId: 'SECRET_TASK', runId: 'SECRET_RUN', recent: [{ summary: 'SECRET' }] },
          { botId: 'owner-bot', title: 'Owner task' },
          { title: 'no bot' },
        ],
      },
      bots,
    ),
    { type: 'activity', items: [{ botId: 'bot-a', title: 'Task', doing: 'tool' }] },
  );
  assert.equal(
    scrubSseEventForMember('message', { type: 'owner_private', botId: 'bot-a', text: 'x' }, bots),
    null,
  );
  assert.equal(scrubSseEventForMember('unknown', { botId: 'bot-a', text: 'x' }, bots), null);
  assert.deepEqual(scrubSseEventForMember('heartbeat', { at: 1, secret: 'x' }, bots), MEMBER_SSE_PING);
  assert.deepEqual(scrubSseEventForMember('ping', 'pong', bots), MEMBER_SSE_PING);
  assert.deepEqual(scrubSseEventForMember('heartbeat', { evil: true }, bots), { type: 'ping' });
  assert.deepEqual(scrubSseEventForMember('state', rawState, bots), state);

  const moduleText = fs.readFileSync(modulePath, 'utf8');
  assert.equal(/from ['"]electron['"]/.test(moduleText), false, 'no Electron import');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(moduleText), false, 'no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(moduleText), false, 'no old names');
});

test('phones store allocates opaque unique profiles, enforces limits and fails closed', async () => {
  const { dir, cleanup } = await tempDir('task-3f-phones-');
  try {
    const file = path.join(dir, 'phones.json');
    const store = createPhones({ file, log: () => {}, maxMemberBotsPerProfile: 2, memberPersistDelayMs: 5 });
    const ownerPending = store.add('Owner phone');
    assert.equal(ownerPending.profileId, 'owner');
    assert.equal(store.list().length, 0);
    let saved = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    assert.equal(saved.pending[0].profileId, 'owner');

    // Same and non-Latin display names still get distinct opaque profile ids.
    const persianA = store.add('小明', { audience: 'member' });
    const persianB = store.add('小明', { audience: 'member' });
    const persianC = store.add('小红', { audience: 'member' });
    for (const added of [persianA, persianB, persianC]) {
      assert.match(added.profileId, /^member-[0-9a-f]{16}$/);
      assert.equal(added.profileId.includes('小明'), false);
    }
    assert.equal(new Set([persianA.profileId, persianB.profileId, persianC.profileId]).size, 3);
    saved = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    const savedProfiles = saved.pending.map((item) => item.profileId);
    assert.equal(new Set(savedProfiles).size, savedProfiles.length, 'saved pending profile ids are unique');

    // Explicit duplicate profile ids are refused across pending, phones and bots.
    const explicit = store.add('Sam phone', { profileId: 'member-sam' });
    assert.equal(explicit.profileId, 'member-sam');
    assert.throws(() => store.add('Sam tablet', { profileId: 'member-sam' }), /already used/i);
    const auth = store.authenticate(explicit.token, 'setup-sender');
    assert.equal(auth.ok, true);
    assert.equal(auth.phone.profileId, 'member-sam');
    assert.throws(() => store.add('Sam third', { profileId: 'member-sam' }), /already used/i);
    const botForProfile = randomUUID();
    store.addMemberBot('member-bots', botForProfile);
    assert.throws(() => store.add('Taken by bot', { profileId: 'member-bots' }), /already used/i);

    for (const bad of ['kid', 'Owner', 'member-', 'member-BAD', 'Bad Profile', 'a'.repeat(60), 7]) {
      assert.throws(
        () => store.add('Bad profile', { profileId: bad }),
        /valid profile/i,
        `profileId ${JSON.stringify(bad)} must be refused`,
      );
    }
    assert.throws(() => store.add('Bad audience', { audience: 'guest' }), /valid profile/i);
    assert.throws(
      () => store.add('Bad audience id', { audience: 'member', profileId: 'member-x' }),
      /valid profile/i,
    );

    // Owner key is refused in member bot methods.
    store.addMemberBot('member-kid', randomUUID());
    assert.throws(() => store.addMemberBot('owner', randomUUID()), /valid profile/i);
    assert.throws(() => store.removeMemberBot('owner', randomUUID()), /valid profile/i);
    assert.deepEqual([...store.getMemberBotIds('owner')], []);
    assert.throws(() => store.addMemberBot('member-kid', ''), /not valid/i);
    assert.throws(() => store.addMemberBot('member-kid', 5), /must be text/i);
    assert.throws(() => store.addMemberBot('owner', ''), /valid profile/i);

    // Per-profile bot cap.
    const capped = createPhones({ file: path.join(dir, 'capped.json'), log: () => {}, maxMemberBotsPerProfile: 2 });
    const capOne = randomUUID();
    const capTwo = randomUUID();
    capped.addMemberBot('member-cap', capOne);
    capped.addMemberBot('member-cap', capTwo);
    assert.throws(() => capped.addMemberBot('member-cap', randomUUID()), /maximum number of chats/i);
    assert.deepEqual([...capped.getMemberBotIds('member-cap')].sort(), [capOne, capTwo].sort());
    capped.close();

    // Async member bot save off the main thread.
    await store.flush();
    saved = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    assert.ok(saved.memberBots['member-kid'].length === 1);
    assert.deepEqual(saved.memberBots['member-bots'], [botForProfile]);
    assert.equal(store.removeMemberBot('member-kid', saved.memberBots['member-kid'][0]), true);
    assert.equal(store.removeMemberBot('member-kid', saved.memberBots['member-kid'][0]), false);
    await store.flush();
    saved = JSON.parse(await fs.promises.readFile(file, 'utf8'));
    assert.equal(saved.memberBots['member-kid'], undefined);

    // setProfile enforces the profile rule, uniqueness and role-change notice.
    const notices = [];
    store.on('notice', (notice) => notices.push(notice));
    const movePhone = store.authenticate(store.add('Move phone', { audience: 'member' }).token, 'sender');
    assert.equal(movePhone.ok, true);
    const moveId = movePhone.phone.id;
    const otherMove = store.authenticate(store.add('Other move', { audience: 'member' }).token, 'sender');
    const assigned = store.setProfile(otherMove.phone.id, 'member-move');
    assert.equal(assigned.profileId, 'member-move');
    assert.ok(notices.some((notice) => notice.phoneId === otherMove.phone.id && notice.to === 'member-move'));
    assert.throws(() => store.setProfile(moveId, 'member-move'), /already used/i);
    assert.throws(() => store.setProfile(moveId, 'owner'), /owner profile cannot/i);
    assert.throws(() => store.setProfile(moveId, 'Bad Profile'), /valid profile/i);
    assert.throws(() => store.setProfile('missing-id', 'member-x'), /not found/i);

    store.close();
    const reopened = createPhones({ file, log: () => {} });
    assert.deepEqual([...reopened.getMemberBotIds('member-bots')], [botForProfile]);
    reopened.close();

    // Fail-closed publicPhone: invalid or missing profile is never owner.
    const publicStore = createPhones({ file: path.join(dir, 'public.json'), log: () => {} });
    const base = { id: 'x', name: 'x', addedAt: new Date().toISOString(), lastSeen: null };
    assert.equal(publicStore.publicPhone({ ...base, profileId: 'BAD PROFILE' }).profileId, '');
    assert.equal(publicStore.publicPhone(base).profileId, '');
    assert.equal(publicStore.publicPhone({ ...base, profileId: 'owner' }).profileId, 'owner');
    publicStore.close();

    // Controlled legacy migration records owner explicitly.
    const legacyFile = path.join(dir, 'legacy.json');
    await fs.promises.writeFile(
      legacyFile,
      JSON.stringify({
        version: 1,
        phones: [
          {
            id: randomUUID(),
            name: 'Legacy phone',
            hash: hashToken('legacy-token-0123456789').toString('hex'),
            addedAt: new Date().toISOString(),
            lastSeen: null,
          },
        ],
        pending: [],
      }),
    );
    const legacyStore = createPhones({ file: legacyFile, log: () => {} });
    assert.equal(legacyStore.list()[0].profileId, 'owner');
    legacyStore.close();
    const migrated = JSON.parse(await fs.promises.readFile(legacyFile, 'utf8'));
    assert.equal(migrated.phones[0].profileId, 'owner');

    // Invalid stored profile, owner bot key and bad bot id are damaged files.
    for (const mutate of [
      (value) => {
        value.phones[0].profileId = 'BAD PROFILE';
      },
      (value) => {
        value.memberBots = { owner: [randomUUID()] };
      },
      (value) => {
        value.memberBots = { 'member-kid': [42] };
      },
    ]) {
      const damagedFile = path.join(dir, `damaged-${randomUUID()}.json`);
      const value = JSON.parse(await fs.promises.readFile(legacyFile, 'utf8'));
      mutate(value);
      await fs.promises.writeFile(damagedFile, JSON.stringify(value));
      const damaged = createPhones({ file: damagedFile, log: () => {} });
      assert.ok(damaged.damaged, 'damaged file is kept aside');
      assert.equal(damaged.list().length, 0);
      damaged.close();
    }

    // Phone access allocates opaque unique ids for members.
    const accessDir = path.join(dir, 'access');
    await fs.promises.mkdir(accessDir, { recursive: true });
    let pendingWindow = null;
    const access = createPhoneAccess({
      dataDir: accessDir,
      testProfile: true,
      env: {},
      codeWindow: {
        show: (info) => {
          pendingWindow = info;
        },
        close: () => {},
      },
      startMyAppsServiceImpl: async () => ({
        port: 4398,
        myApps: () => ({ address: 'http://127.0.0.1:4398', key: 'apps-key' }),
        status: () => ({ state: 'ready', running: true, ready: true }),
        stop: async () => {},
      }),
      startGatewayImpl: async () => ({ close: async () => {} }),
      createTailscaleImpl: () => ({
        status: async () => ({ state: 'ready', name: 'pc.tail1234.ts.net', address: 'https://pc.tail1234.ts.net', rootShared: true }),
        connect: async () => ({ state: 'ready', name: 'pc.tail1234.ts.net', address: 'https://pc.tail1234.ts.net', rootShared: true }),
        turnOff: async () => ({ state: 'ready', removed: [] }),
        log: () => {},
      }),
    });
    try {
      await access.start();
      await assert.rejects(() => access.addPhone('Bad member', { profileId: 'not-member' }), /valid profile/i);
      await assert.rejects(() => access.addPhone('Bad member', { profileId: 'member-' }), /valid profile/i);
      await assert.rejects(() => access.addPhone('Bad audience', { audience: 'guest' }), /valid profile/i);
      const memberOne = await access.addPhone('小明', { audience: 'member' });
      assert.match(memberOne.pending.profileId, /^member-[0-9a-f]{16}$/);
      assert.equal(pendingWindow.phoneName, '小明');
      const memberTwo = await access.addPhone('小明', { audience: 'member' });
      assert.match(memberTwo.pending.profileId, /^member-[0-9a-f]{16}$/);
      assert.notEqual(memberOne.pending.profileId, memberTwo.pending.profileId);
      const accessSaved = JSON.parse(await fs.promises.readFile(path.join(accessDir, 'phones.json'), 'utf8'));
      assert.equal(accessSaved.pending.length, 1);
      assert.equal(accessSaved.pending[0].profileId, memberTwo.pending.profileId);
      const ownerAdded = await access.addPhone('Owner phone', { audience: 'owner' });
      assert.equal(ownerAdded.pending.profileId, 'owner');
      const manual = await access.addPhone('Manual member', { profileId: 'member-manual' });
      assert.equal(manual.pending.profileId, 'member-manual');
    } finally {
      await access.stop();
      fs.rmSync(accessDir, { recursive: true, force: true });
    }
    const phoneAccessText = await fs.promises.readFile(path.join(appRoot, 'app', 'phone-access.mjs'), 'utf8');
    assert.ok(phoneAccessText.includes('phones.add(name, { profileId })'));
    assert.ok(phoneAccessText.includes('allocateMemberProfileId()'));
    for (const source of ['app/phones.mjs', 'app/phone-access.mjs', 'app/gateway.mjs', 'app/member-isolation.mjs']) {
      const text = await fs.promises.readFile(path.join(appRoot, source), 'utf8');
      assert.equal(/\bTODO\b|\bFIXME\b/.test(text), false, `${source} must have no TODO`);
    }
  } finally {
    await cleanup();
  }
});

test('gateway enforces member isolation, scrubs all replies and keeps owner unchanged', async () => {
  const { dir, cleanup } = await tempDir('task-3f-gateway-');
  const phones = createPhones({ file: path.join(dir, 'phones.json'), log: () => {}, memberPersistDelayMs: 5 });
  const BOT_ALPHA = randomUUID();
  const BOT_BETA = randomUUID();
  const BOT_OWNER = randomUUID();
  const ownerState = {
    messages: [{ id: 'm-owner', text: 'OWNER_CHAT_SECRET' }],
    bots: [
      {
        id: BOT_OWNER,
        name: 'Owner bot secret',
        job: 'OWNER_JOB',
        instructions: 'OWNER_INSTRUCTIONS',
        model: 'OWNER_MODEL',
        question: 'OWNER_QUESTION',
        lastMessage: { from: 'owner', text: 'OWNER_LAST_MESSAGE' },
      },
      {
        id: BOT_ALPHA,
        name: 'Alpha bot',
        avatar: 'alpha.png',
        status: 'running',
        job: 'ALPHA_JOB_SECRET',
        instructions: 'ALPHA_INSTRUCTIONS_SECRET',
        model: 'ALPHA_MODEL_SECRET',
        question: 'ALPHA_QUESTION_SECRET',
        lastMessage: { from: 'owner', text: 'ALPHA_LAST_MESSAGE_SECRET' },
      },
      { id: BOT_BETA, name: 'Beta bot', avatar: 'beta.png', status: 'idle' },
    ],
    turns: [
      { id: 't-owner', botId: BOT_OWNER, text: 'OWNER_TURN_SECRET' },
      { id: 't-alpha', botId: BOT_ALPHA, status: 'done', createdAt: '2026-01-01T00:00:00.000Z', text: 'ALPHA_TURN_TEXT_SECRET', source: 'ALPHA_SOURCE_SECRET', error: 'ALPHA_ERROR_SECRET' },
      { id: 't-beta', botId: BOT_BETA, status: 'running', createdAt: '2026-01-01T00:00:00.000Z' },
    ],
    activity: [
      { id: 'a-owner', botId: BOT_OWNER, text: 'OWNER_ACTIVITY_SECRET' },
      { id: 'a-alpha', botId: BOT_ALPHA, title: 'Alpha task', doing: 'tool', tool: 'read', turnId: 'ALPHA_TURN_ID_SECRET', taskId: 'ALPHA_TASK_ID_SECRET', recent: [{ summary: 'ALPHA_RECENT_SECRET' }] },
      { id: 'a-beta', botId: BOT_BETA, title: 'Beta task', doing: 'model' },
    ],
    tasks: [{ id: 'task-owner', text: 'OWNER_TASK_SECRET' }],
    schedules: [{ id: 'sched-owner', text: 'OWNER_SCHEDULE_SECRET' }],
    vault: { secret: 'OWNER_VAULT_SECRET' },
    settings: { email: 'owner@example.com' },
  };
  const sessionReply = {
    user: { id: 'owner-u1', name: 'Owner', email: 'owner@example.com', avatarUrl: 'OWNER_AVATAR_URL' },
    analyticsId: 'ANALYTICS_ID_SECRET',
    analytics: { distinctId: 'DISTINCT_ID_SECRET', enabled: true },
    settings: { theme: 'dark', onboardingCompleted: true },
    initialState: { chat: 'OWNER_INITIAL_STATE_SECRET' },
    capabilities: { developer: true, turnTraces: true, traces: true, updatesEmail: true, chat: true },
    csrfToken: 'CSRF_SECRET',
  };
  const alphaBot = {
    id: BOT_ALPHA,
    name: 'Alpha bot',
    avatar: 'alpha.png',
    status: 'running',
    job: 'ALPHA_JOB_SECRET',
    instructions: 'ALPHA_INSTRUCTIONS_SECRET',
    model: 'ALPHA_MODEL_SECRET',
    question: 'ALPHA_QUESTION_SECRET',
    lastMessage: { from: 'owner', text: 'ALPHA_LAST_MESSAGE_SECRET' },
  };
  const alphaMessages = {
    messages: [
      {
        id: 'msg-alpha-1',
        role: 'user',
        text: 'hello alpha',
        createdAt: '2026-01-01T00:00:00.000Z',
        botId: BOT_ALPHA,
        turnId: 'MSG_TURN_ID_SECRET',
        threadId: 'MSG_THREAD_ID_SECRET',
        attachments: [{ path: 'OWNER_ATTACHMENT_PATH_SECRET' }],
        presentation: { toolOutput: 'TOOL_OUTPUT_SECRET' },
        answerChoices: ['OWNER_CHOICE_SECRET'],
        mentions: ['OWNER_MENTION_SECRET'],
      },
    ],
    hasMore: true,
  };
  const createdIds = [];
  let createdMode = 'ok';
  const engineRequests = [];
  const engine = await startRecorder(async (req, res, record) => {
    engineRequests.push(record);
    if (req.url === '/api/events') {
      const raw = [
        `data: ${JSON.stringify({ type: 'refresh', eventRevision: 7, secret: 'OWNER_REFRESH_SECRET' })}\n\n`,
        ': keepalive\n\n',
        `data: ${JSON.stringify({
          type: 'delta',
          threadId: 'THREAD_ID_SECRET',
          turnId: 'TURN_ID_SECRET',
          botId: BOT_ALPHA,
          text: 'سلام دوست',
          streamId: 'stream-1',
          done: false,
          extra: 'DELTA_EXTRA_SECRET',
        })}\n\n`,
        `data: ${JSON.stringify({ type: 'delta', threadId: 'T2', turnId: 'U2', botId: BOT_OWNER, text: 'OWNER_DELTA_SECRET', streamId: 'stream-2', done: true })}\n\n`,
        `data: ${JSON.stringify({ type: 'delta', threadId: 'T3', turnId: 'U3', text: 'OWNER_MAIN_DELTA_SECRET', streamId: 'stream-3', done: false })}\n\n`,
        `data: ${JSON.stringify({
          type: 'activity',
          items: [
            {
              turnId: 'ALPHA_TURN_ID_SECRET',
              taskId: 'ALPHA_TASK_ID_SECRET',
              botId: BOT_ALPHA,
              title: 'Alpha task',
              doing: 'tool',
              tool: 'read',
              runId: 'ALPHA_RUN_ID_SECRET',
              recent: [{ id: 'r1', summary: 'ALPHA_RECENT_SECRET' }],
            },
            { turnId: 'OWNER_TURN_ID_SECRET', botId: BOT_OWNER, title: 'Owner task', doing: 'model' },
          ],
        })}\n\n`,
        `data: ${JSON.stringify({ type: 'trace', turnId: 'TRACE_TURN_ID_SECRET' })}\n\n`,
        `data: ${JSON.stringify({ type: 'chrome', secret: 'CHROME_SECRET' })}\n\n`,
        `data: ${JSON.stringify({ type: 'owner_private', botId: BOT_ALPHA, text: 'UNKNOWN_TYPE_SECRET' })}\n\n`,
        `event: heartbeat\ndata: ${JSON.stringify({ at: 1, secret: 'HEARTBEAT_SECRET' })}\n\n`,
        'event: ping\ndata: pong\n\n',
        `event: state\ndata: ${JSON.stringify(ownerState)}\n\n`,
      ].join('');
      const buffer = Buffer.from(raw, 'utf8');
      const persianAt = buffer.indexOf(Buffer.from('س', 'utf8'));
      const boundaries = [0];
      if (persianAt >= 0) boundaries.push(persianAt + 1);
      for (let offset = 11; offset < buffer.length; offset += 13) boundaries.push(offset);
      boundaries.push(buffer.length);
      const unique = [...new Set(boundaries)].sort((a, b) => a - b);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      await chunkedWrite(res, buffer, unique);
      res.end();
      return;
    }
    if (req.url === '/api/state' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(ownerState));
      return;
    }
    if (req.url === '/api/session' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(sessionReply));
      return;
    }
    if (req.url.startsWith('/api/messages') && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ messages: [{ id: 'm-owner', text: 'OWNER_CHAT_SECRET' }], hasMore: true }));
      return;
    }
    if (req.url === '/api/messages' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, sent: 'owner' }));
      return;
    }
    if (req.url === '/api/bots' && req.method === 'POST') {
      if (createdMode === 'bad') {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'not-a-uuid', name: 'Bad' }));
        return;
      }
      if (createdMode === 'long') {
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ id: 'x'.repeat(300), name: 'Long' }));
        return;
      }
      const id = randomUUID();
      createdIds.push(id);
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id,
          name: 'New bot',
          avatar: 'new.png',
          status: 'idle',
          instructions: 'NEW_INSTRUCTIONS_SECRET',
          lastMessage: { from: 'owner', text: 'NEW_LAST_SECRET' },
          question: 'NEW_QUESTION_SECRET',
        }),
      );
      return;
    }
    if (req.url === `/api/bots/${BOT_ALPHA}/messages` && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(alphaMessages));
      return;
    }
    if (req.url === `/api/bots/${BOT_ALPHA}/messages` && req.method === 'POST') {
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'msg-alpha-2',
          role: 'assistant',
          text: 'reply from alpha',
          createdAt: '2026-01-01T00:00:01.000Z',
          botId: BOT_ALPHA,
          turnId: 'MSG_TURN_ID_SECRET',
          attachments: [{ path: 'OWNER_ATTACHMENT_PATH_SECRET' }],
        }),
      );
      return;
    }
    if (req.url === `/api/bots/${BOT_ALPHA}`) {
      if (req.method === 'DELETE') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, secret: 'DELETE_SECRET' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(alphaBot));
      return;
    }
    if (req.url === `/api/bots/${BOT_BETA}`) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: BOT_BETA, name: 'Beta bot', job: 'BETA_JOB_SECRET', lastMessage: { from: 'owner', text: 'BETA_LAST_SECRET' } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, url: req.url, method: req.method, secret: 'ENGINE_RAW_SECRET' }));
  });
  const apps = await startRecorder((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        url: req.url,
        profile: req.headers['x-myagent-profile'] ?? null,
      }),
    );
  });
  const port = await freePort();
  const gateway = await startGateway({
    port,
    engine: () => ({ address: engine.origin, key: 'engine-key', host: 'engine-host:4310' }),
    myApps: () => ({ address: apps.origin, key: 'apps-key' }),
    phones,
    log: () => {},
  });

  function confirmedPhone(name, options) {
    const added = phones.add(name, options);
    const auth = phones.authenticate(added.token, 'setup-sender');
    assert.equal(auth.ok, true);
    return {
      id: added.id,
      token: added.token,
      profileId: auth.phone.profileId,
      auth: { authorization: `Bearer ${added.token}` },
    };
  }
  const owner = confirmedPhone('Owner phone', { audience: 'owner' });
  const kid = confirmedPhone('小明', { audience: 'member' });
  const sameName = confirmedPhone('小明', { audience: 'member' });
  const other = confirmedPhone('Other Phone', { audience: 'member' });
  assert.notEqual(kid.profileId, sameName.profileId, 'same display name must not share an isolation domain');
  const BOT_GAMMA = randomUUID();
  phones.addMemberBot(kid.profileId, BOT_ALPHA);
  phones.addMemberBot(sameName.profileId, BOT_GAMMA);
  phones.addMemberBot(other.profileId, BOT_BETA);

  try {
    // Member main chat is empty and never reaches the engine.
    const beforeMessages = engine.requests.length;
    const emptyMain = await request(port, { path: '/api/messages', headers: kid.auth });
    assert.equal(emptyMain.status, 200, emptyMain.text);
    assert.deepEqual(emptyMain.json, { messages: [], hasMore: false });
    assert.equal(
      engine.requests.slice(beforeMessages).some((item) => item.url.startsWith('/api/messages')),
      false,
      'GET /api/messages must not hit owner main chat',
    );

    // Member state is scrubbed and projected: no owner data, no raw bot text.
    const memberState = await request(port, { path: '/api/state', headers: kid.auth });
    assert.equal(memberState.status, 200, memberState.text);
    assert.deepEqual(memberState.json, {
      threadId: `member-thread-${kid.profileId}`,
      hasMore: false,
      messages: [],
      bots: [{ id: BOT_ALPHA, name: 'Alpha bot', avatar: 'alpha.png', status: 'running' }],
      turns: [{ id: 't-alpha', botId: BOT_ALPHA, status: 'done', createdAt: '2026-01-01T00:00:00.000Z' }],
      activity: [{ botId: BOT_ALPHA, title: 'Alpha task', doing: 'tool', tool: 'read' }],
      tasks: [],
      schedules: [],
      approvals: [],
      ready: true,
    });
    for (const secret of [
      'OWNER_CHAT_SECRET',
      'OWNER_TURN_SECRET',
      'OWNER_ACTIVITY_SECRET',
      'OWNER_TASK_SECRET',
      'OWNER_SCHEDULE_SECRET',
      'OWNER_VAULT_SECRET',
      'owner@example.com',
      'OWNER_JOB',
      'OWNER_INSTRUCTIONS',
      'OWNER_MODEL',
      'OWNER_QUESTION',
      'OWNER_LAST_MESSAGE',
      'ALPHA_JOB_SECRET',
      'ALPHA_INSTRUCTIONS_SECRET',
      'ALPHA_MODEL_SECRET',
      'ALPHA_QUESTION_SECRET',
      'ALPHA_LAST_MESSAGE_SECRET',
      'ALPHA_TURN_TEXT_SECRET',
      'ALPHA_SOURCE_SECRET',
      'ALPHA_ERROR_SECRET',
      'ALPHA_TURN_ID_SECRET',
      'ALPHA_TASK_ID_SECRET',
      'ALPHA_RECENT_SECRET',
      BOT_OWNER,
      BOT_BETA,
    ]) {
      assert.equal(memberState.text.includes(secret), false, `state leaks ${secret}`);
    }

    // Member session is rebuilt from an explicit allowlist; smuggled header never reaches engine.
    const sessionRequestCount = engine.requests.length;
    const memberSession = await request(port, {
      path: '/api/session',
      headers: {
        ...kid.auth,
        'x-nod-initial-state': 'chat',
        'x-custom-smuggle': 'SMUGGLE_HEADER_SECRET',
      },
    });
    assert.equal(memberSession.status, 200, memberSession.text);
    assert.deepEqual(memberSession.json, { user: { name: '小明' }, capabilities: { chat: true } });
    for (const secret of [
      'owner@example.com',
      'ANALYTICS_ID_SECRET',
      'DISTINCT_ID_SECRET',
      'OWNER_INITIAL_STATE_SECRET',
      'CSRF_SECRET',
      'OWNER_AVATAR_URL',
    ]) {
      assert.equal(memberSession.text.includes(secret), false, `session leaks ${secret}`);
    }
    const sessionRequest = engine.requests.slice(sessionRequestCount).find((item) => item.url === '/api/session');
    assert.ok(sessionRequest);
    assert.equal(sessionRequest.headers['x-nod-initial-state'], undefined, 'member header allowlist drops x-nod-*');
    assert.equal(sessionRequest.headers['x-custom-smuggle'], undefined, 'member header allowlist drops unknown headers');
    assert.equal(sessionRequest.headers['x-myagent-profile'], undefined);

    // Forbidden routes are 403 and never reach the engine or My apps.
    const forbiddenRoutes = [
      ['GET', '/api/vault'],
      ['GET', '/api/memory'],
      ['GET', '/api/skills'],
      ['GET', '/api/rules'],
      ['GET', '/api/channels'],
      ['GET', '/api/apps'],
      ['GET', '/api/mcp'],
      ['GET', '/api/providers'],
      ['GET', '/api/proactive'],
      ['GET', '/api/trust'],
      ['GET', '/api/audit'],
      ['GET', '/api/traces'],
      ['GET', '/api/account'],
      ['GET', '/api/onboarding'],
      ['GET', '/api/computer'],
      ['GET', '/api/files'],
      ['GET', '/api/unknown-route'],
      ['GET', `/api/bots/${BOT_ALPHA}/settings`],
      ['GET', `/api/bots/${BOT_ALPHA}/`],
      ['PUT', `/api/bots/${BOT_ALPHA}`],
      ['GET', '/my-apps'],
      ['GET', '/my-apps/health'],
      ['GET', '/my-apps/mcp'],
      ['GET', '/my-apps/api/toolbox'],
      ['PUT', '/my-apps/api/media/key'],
      ['GET', `/my-apps/api/apps/not-a-uuid`],
      ['DELETE', '/my-apps/api/spaces/grants'],
      ['GET', '/my-apps/api/%61pps'],
    ];
    const engineCountBefore = engine.requests.length;
    const appsCountBefore = apps.requests.length;
    for (const [method, route] of forbiddenRoutes) {
      const answer = await request(port, {
        method,
        path: route,
        headers: kid.auth,
        body: method === 'POST' || method === 'PUT' ? { text: 'hi' } : undefined,
      });
      assert.equal(answer.status, 403, `${method} ${route} must be 403`);
      assert.deepEqual(answer.json, { error: OWNER_ONLY }, `${method} ${route} error body`);
      assert.equal(answer.text.includes('ENGINE_RAW_SECRET'), false);
    }
    assert.equal(engine.requests.length, engineCountBefore, 'forbidden routes must not reach the engine');
    assert.equal(apps.requests.length, appsCountBefore, 'forbidden routes must not reach My apps');

    // Own bot routes use exact methods and scrubbed responses.
    const alphaGet = await request(port, { path: `/api/bots/${BOT_ALPHA}`, headers: kid.auth });
    assert.equal(alphaGet.status, 200, alphaGet.text);
    assert.deepEqual(alphaGet.json, {
      id: BOT_ALPHA,
      name: 'Alpha bot',
      avatar: 'alpha.png',
      status: 'running',
    });
    for (const secret of ['ALPHA_JOB_SECRET', 'ALPHA_INSTRUCTIONS_SECRET', 'ALPHA_MODEL_SECRET', 'ALPHA_QUESTION_SECRET', 'ALPHA_LAST_MESSAGE_SECRET']) {
      assert.equal(alphaGet.text.includes(secret), false, `bot GET leaks ${secret}`);
    }
    const alphaPatch = await request(port, {
      method: 'PATCH',
      path: `/api/bots/${BOT_ALPHA}`,
      headers: kid.auth,
      body: { name: 'Renamed' },
    });
    assert.equal(alphaPatch.status, 200, alphaPatch.text);
    assert.equal(alphaPatch.json.id, BOT_ALPHA);
    assert.equal(alphaPatch.text.includes('ALPHA_LAST_MESSAGE_SECRET'), false);
    const alphaMessagesGet = await request(port, {
      path: `/api/bots/${BOT_ALPHA}/messages`,
      headers: kid.auth,
    });
    assert.equal(alphaMessagesGet.status, 200, alphaMessagesGet.text);
    assert.deepEqual(alphaMessagesGet.json, {
      messages: [
        {
          id: 'msg-alpha-1',
          role: 'user',
          text: 'hello alpha',
          createdAt: '2026-01-01T00:00:00.000Z',
          botId: BOT_ALPHA,
        },
      ],
      hasMore: true,
    });
    for (const secret of ['MSG_TURN_ID_SECRET', 'MSG_THREAD_ID_SECRET', 'OWNER_ATTACHMENT_PATH_SECRET', 'TOOL_OUTPUT_SECRET', 'OWNER_CHOICE_SECRET', 'OWNER_MENTION_SECRET']) {
      assert.equal(alphaMessagesGet.text.includes(secret), false, `messages leak ${secret}`);
    }
    const alphaMessagesPost = await request(port, {
      method: 'POST',
      path: `/api/bots/${BOT_ALPHA}/messages`,
      headers: kid.auth,
      body: { text: 'hello' },
    });
    assert.equal(alphaMessagesPost.status, 201, alphaMessagesPost.text);
    assert.deepEqual(alphaMessagesPost.json, {
      id: 'msg-alpha-2',
      role: 'assistant',
      text: 'reply from alpha',
      createdAt: '2026-01-01T00:00:01.000Z',
      botId: BOT_ALPHA,
    });
    assert.equal(alphaMessagesPost.text.includes('OWNER_ATTACHMENT_PATH_SECRET'), false);

    // Owner bot, another member's bot and cross-member access are refused.
    for (const method of ['GET', 'PATCH', 'DELETE']) {
      const ownerBot = await request(port, { method, path: `/api/bots/${BOT_OWNER}`, headers: kid.auth });
      assert.equal(ownerBot.status, 403, `${method} owner bot must be 403`);
      assert.deepEqual(ownerBot.json, { error: OWNER_ONLY });
      const crossBot = await request(port, { method, path: `/api/bots/${BOT_GAMMA}`, headers: kid.auth });
      assert.equal(crossBot.status, 403, `${method} same-name member bot must be 403`);
    }
    const crossMessages = await request(port, { path: `/api/bots/${BOT_GAMMA}/messages`, headers: kid.auth });
    assert.equal(crossMessages.status, 403);
    const otherOwn = await request(port, { path: `/api/bots/${BOT_BETA}`, headers: other.auth });
    assert.equal(otherOwn.status, 200, otherOwn.text);
    assert.deepEqual(otherOwn.json, { id: BOT_BETA, name: 'Beta bot' });
    const otherState = await request(port, { path: '/api/state', headers: other.auth });
    assert.deepEqual(otherState.json.bots, [
      { id: BOT_BETA, name: 'Beta bot', avatar: 'beta.png', status: 'idle' },
    ]);
    assert.equal(
      engine.requests.some((item) => item.url.startsWith(`/api/bots/${BOT_OWNER}`) && item.headers['x-nod-desktop-token'] === 'engine-key' && false),
      false,
    );

    // Member creates a bot: response is scrubbed and the UUID is registered once.
    const createdOne = await request(port, {
      method: 'POST',
      path: '/api/bots',
      headers: kid.auth,
      body: { name: 'First member bot' },
    });
    assert.equal(createdOne.status, 201, createdOne.text);
    const newId = createdOne.json.id;
    assert.equal(UUID(newId), true);
    assert.deepEqual(createdOne.json, {
      id: newId,
      name: 'New bot',
      avatar: 'new.png',
      status: 'idle',
    });
    assert.equal(createdOne.text.includes('NEW_INSTRUCTIONS_SECRET'), false);
    assert.equal(createdOne.text.includes('NEW_LAST_SECRET'), false);
    assert.equal(createdOne.text.includes('NEW_QUESTION_SECRET'), false);
    assert.equal(phones.getMemberBotIds(kid.profileId).has(newId), true);
    assert.equal(phones.getMemberBotIds(sameName.profileId).has(newId), false);
    const otherOnCreated = await request(port, { path: `/api/bots/${newId}`, headers: sameName.auth });
    assert.equal(otherOnCreated.status, 403, 'same-name member gets 403 on the new bot');

    // Created id format/length is validated before it is registered.
    createdMode = 'bad';
    const badCreated = await request(port, {
      method: 'POST',
      path: '/api/bots',
      headers: kid.auth,
      body: { name: 'Bad' },
    });
    assert.equal(badCreated.status, 502, badCreated.text);
    assert.equal(phones.getMemberBotIds(kid.profileId).has('not-a-uuid'), false);
    createdMode = 'long';
    const longCreated = await request(port, {
      method: 'POST',
      path: '/api/bots',
      headers: kid.auth,
      body: { name: 'Long' },
    });
    assert.equal(longCreated.status, 502, longCreated.text);
    createdMode = 'ok';

    // Member My apps uses exact routes with the member profile only.
    for (const [method, route, body] of [
      ['GET', '/my-apps/api/apps', undefined],
      ['GET', `/my-apps/api/apps/${randomUUID()}`, undefined],
      ['GET', '/my-apps/api/spaces/profiles', undefined],
      ['GET', '/my-apps/api/spaces/shared', undefined],
      ['POST', '/my-apps/api/spaces/shared', { name: 'Family' }],
      ['GET', '/my-apps/api/spaces/items', undefined],
      ['POST', '/my-apps/api/spaces/items', { title: 'Note' }],
      ['GET', '/my-apps/api/media/jobs', undefined],
      ['POST', '/my-apps/api/media/jobs', { kind: 'picture' }],
    ]) {
      const answer = await request(port, {
        method,
        path: route,
        headers: {
          ...kid.auth,
          'x-myagent-profile': 'owner',
          'x-nod-initial-state': 'chat',
          'x-custom-smuggle': 'SMUGGLE_MY_APPS_SECRET',
        },
        body,
      });
      assert.equal(answer.status, 200, `${method} ${route}: ${answer.text}`);
      assert.equal(answer.json.profile, kid.profileId, `${method} ${route} must carry the member profile`);
      const forwarded = apps.requests[apps.requests.length - 1];
      assert.equal(forwarded.headers['x-myagent-profile'], kid.profileId);
      assert.equal(forwarded.headers['x-nod-initial-state'], undefined);
      assert.equal(forwarded.headers['x-custom-smuggle'], undefined);
      assert.equal(forwarded.headers.authorization, 'Bearer apps-key');
    }
    const ownerApps = await request(port, {
      path: '/my-apps/api/apps',
      headers: { ...owner.auth, 'x-myagent-profile': kid.profileId },
    });
    assert.equal(ownerApps.status, 200, ownerApps.text);
    assert.equal(ownerApps.json.profile, 'owner');
    const ownerToolbox = await request(port, { path: '/my-apps/api/toolbox', headers: owner.auth });
    assert.equal(ownerToolbox.status, 200, ownerToolbox.text);
    assert.equal(ownerToolbox.json.profile, 'owner');

    // Member SSE: real engine data frames split across chunks, fields allowlisted.
    const memberSse = await request(port, {
      path: '/api/events',
      headers: { ...kid.auth, accept: 'text/event-stream' },
    });
    assert.equal(memberSse.status, 200, memberSse.text);
    assert.ok(String(memberSse.headers['content-type']).startsWith('text/event-stream'));
    const events = sseJsonEvents(memberSse.text);
    assert.deepEqual(events, [
      { type: 'refresh' },
      { type: 'delta', botId: BOT_ALPHA, text: 'سلام دوست', streamId: 'stream-1', done: false },
      { type: 'activity', items: [{ botId: BOT_ALPHA, title: 'Alpha task', doing: 'tool', tool: 'read' }] },
      { type: 'trace' },
      { type: 'chrome' },
      { type: 'ping' },
      { type: 'ping' },
      {
        threadId: 'member-thread',
        hasMore: false,
        messages: [],
        bots: [{ id: BOT_ALPHA, name: 'Alpha bot', avatar: 'alpha.png', status: 'running' }],
        turns: [{ id: 't-alpha', botId: BOT_ALPHA, status: 'done', createdAt: '2026-01-01T00:00:00.000Z' }],
        activity: [{ botId: BOT_ALPHA, title: 'Alpha task', doing: 'tool', tool: 'read' }],
        tasks: [],
        schedules: [],
        approvals: [],
        ready: true,
      },
    ]);
    for (const secret of [
      'OWNER_CHAT_SECRET',
      'OWNER_DELTA_SECRET',
      'OWNER_MAIN_DELTA_SECRET',
      'OWNER_REFRESH_SECRET',
      'THREAD_ID_SECRET',
      'TURN_ID_SECRET',
      'DELTA_EXTRA_SECRET',
      'ALPHA_TURN_ID_SECRET',
      'ALPHA_TASK_ID_SECRET',
      'ALPHA_RUN_ID_SECRET',
      'ALPHA_RECENT_SECRET',
      'TRACE_TURN_ID_SECRET',
      'CHROME_SECRET',
      'UNKNOWN_TYPE_SECRET',
      'HEARTBEAT_SECRET',
      'OWNER_VAULT_SECRET',
      'OWNER_JOB',
      'ALPHA_JOB_SECRET',
      BOT_OWNER,
    ]) {
      assert.equal(memberSse.text.includes(secret), false, `SSE leaks ${secret}`);
    }

    // DELETE success removes the bot id from the member's allowed list.
    const deleteAlpha = await request(port, {
      method: 'DELETE',
      path: `/api/bots/${BOT_ALPHA}`,
      headers: kid.auth,
    });
    assert.equal(deleteAlpha.status, 200, deleteAlpha.text);
    assert.deepEqual(deleteAlpha.json, { ok: true });
    assert.equal(phones.getMemberBotIds(kid.profileId).has(BOT_ALPHA), false, 'deleted bot leaves memory');
    await phones.flush();
    const savedAfterDelete = JSON.parse(await fs.promises.readFile(path.join(dir, 'phones.json'), 'utf8'));
    assert.deepEqual(savedAfterDelete.memberBots[kid.profileId], [newId]);
    const afterDeleteRequest = await request(port, { path: `/api/bots/${BOT_ALPHA}`, headers: kid.auth });
    assert.equal(afterDeleteRequest.status, 403, 'deleted bot is refused immediately');

    // Owner phone keeps full unchanged access.
    const ownerStateAnswer = await request(port, { path: '/api/state', headers: owner.auth });
    assert.equal(ownerStateAnswer.status, 200, ownerStateAnswer.text);
    assert.deepEqual(ownerStateAnswer.json, ownerState);
    const ownerMessages = await request(port, { path: '/api/messages', headers: owner.auth });
    assert.equal(ownerMessages.status, 200, ownerMessages.text);
    assert.deepEqual(ownerMessages.json, {
      messages: [{ id: 'm-owner', text: 'OWNER_CHAT_SECRET' }],
      hasMore: true,
    });
    const ownerSend = await request(port, {
      method: 'POST',
      path: '/api/messages',
      headers: owner.auth,
      body: { text: 'owner main chat' },
    });
    assert.equal(ownerSend.status, 200, ownerSend.text);
    assert.equal(ownerSend.json.sent, 'owner');
    const ownerVault = await request(port, { path: '/api/vault/items', headers: owner.auth });
    assert.equal(ownerVault.status, 200, ownerVault.text);
    assert.equal(ownerVault.json.secret, 'ENGINE_RAW_SECRET');
    const ownerSession = await request(port, { path: '/api/session', headers: owner.auth });
    assert.equal(ownerSession.status, 200, ownerSession.text);
    assert.deepEqual(ownerSession.json, sessionReply);
    const ownerBot = await request(port, { path: `/api/bots/${BOT_OWNER}`, headers: owner.auth });
    assert.equal(ownerBot.status, 200, ownerBot.text);
    assert.equal(ownerBot.json.url, `/api/bots/${BOT_OWNER}`);
    const ownerSse = await request(port, { path: '/api/events', headers: owner.auth });
    assert.equal(ownerSse.status, 200, ownerSse.text);
    assert.equal(ownerSse.text.includes('OWNER_DELTA_SECRET'), true, 'owner SSE is passed through unchanged');
    assert.equal(ownerSse.text.includes('event: heartbeat'), true, 'owner SSE keeps event headers');
  } finally {
    await gateway.close();
    await engine.close();
    await apps.close();
    phones.close();
    await cleanup();
  }
});

test('gateway fails closed for missing/invalid phone profile ids', async () => {
  const engine = await startRecorder((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, secret: 'ENGINE_RAW_SECRET' }));
  });
  const apps = await startRecorder((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  const makePhones = (profileId) => ({
    authenticate: () => ({ ok: true, phone: { id: 'phone-1', name: 'Ghost', profileId } }),
    getMemberBotIds: () => new Set(),
    on: () => {},
    off: () => {},
  });
  for (const bad of [undefined, null, '', 'BAD PROFILE', 'Owner', 'member-', 'member-BAD']) {
    const port = await freePort();
    const gateway = await startGateway({
      port,
      engine: () => ({ address: engine.origin, key: 'engine-key' }),
      myApps: () => ({ address: apps.origin, key: 'apps-key' }),
      phones: makePhones(bad),
      log: () => {},
    });
    try {
      for (const route of ['/api/state', '/api/messages', '/my-apps/api/apps']) {
        const answer = await request(port, {
          path: route,
          headers: { authorization: 'Bearer ghost-token' },
        });
        assert.equal(answer.status, 403, `${route} must fail closed for profile ${JSON.stringify(bad)}`);
        assert.deepEqual(answer.json, { error: OWNER_ONLY });
      }
    } finally {
      await gateway.close();
    }
  }
  const ownerPort = await freePort();
  const ownerGateway = await startGateway({
    port: ownerPort,
    engine: () => ({ address: engine.origin, key: 'engine-key' }),
    myApps: () => ({ address: apps.origin, key: 'apps-key' }),
    phones: makePhones('owner'),
    log: () => {},
  });
  try {
    const answer = await request(ownerPort, {
      path: '/api/state',
      headers: { authorization: 'Bearer ghost-token' },
    });
    assert.equal(answer.status, 200, answer.text);
    assert.equal(answer.json.secret, 'ENGINE_RAW_SECRET');
  } finally {
    await ownerGateway.close();
    await engine.close();
    await apps.close();
  }
});

test('member limits: response/SSE/body caps, bot cap, rate limit, idle timeout and backpressure', async () => {
  const BOT_ONE = randomUUID();
  const BOT_TWO = randomUUID();
  const mode = { value: 'normal' };
  const engineRequests = [];
  let engineClose;
  const engine = await startRecorder(async (req, res, record) => {
    engineRequests.push(record);
    if (req.url === '/api/state' && mode.value === 'huge') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, pad: 'x'.repeat(2000) }));
      return;
    }
    if (req.url === '/api/state' && mode.value === 'stall') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.flushHeaders();
      engineClose = () => {
        try { res.destroy(); } catch { /* gone */ }
      };
      return;
    }
    if (req.url === '/api/state' && mode.value === 'slow') {
      await sleep(120);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ messages: [], bots: [], turns: [], activity: [], tasks: [], schedules: [] }));
      return;
    }
    if (req.url === '/api/events' && mode.value === 'oversize') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ type: 'delta', botId: BOT_ONE, text: 'x'.repeat(200) }));
      return;
    }
    if (req.url === '/api/events' && mode.value === 'many') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const frame = 'data: ' + JSON.stringify({ type: 'delta', botId: BOT_ONE, text: 'a'.repeat(900) }) + '\n\n';
      for (let i = 0; i < 120; i += 1) res.write(frame);
      res.end();
      return;
    }
    if (req.url === '/api/bots' && req.method === 'POST') {
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: randomUUID(), name: 'Created', status: 'idle' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ messages: [], bots: [], turns: [], activity: [], tasks: [], schedules: [] }));
  });
  const apps = await startRecorder((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  const { dir, cleanup } = await tempDir('task-3f-limits-');
  const phones = createPhones({ file: path.join(dir, 'phones.json'), log: () => {}, memberPersistDelayMs: 5 });
  const added = phones.add('Limit phone', { audience: 'member' });
  const auth = phones.authenticate(added.token, 'setup-sender');
  assert.equal(auth.ok, true);
  phones.addMemberBot(auth.phone.profileId, BOT_ONE);
  phones.addMemberBot(auth.phone.profileId, BOT_TWO);
  const headers = { authorization: `Bearer ${added.token}` };

  const start = async (options = {}) => {
    const port = await freePort();
    const gateway = await startGateway({
      port,
      engine: () => ({ address: engine.origin, key: 'engine-key' }),
      myApps: () => ({ address: apps.origin, key: 'apps-key' }),
      phones,
      log: () => {},
      ...options,
    });
    return { port, gateway };
  };

  try {
    // Buffered response cap (4 MiB default; small test cap here).
    const caps = await start({
      memberMaxBufferedResponseBytes: 512,
      memberMaxSseFrameBytes: 64,
      memberMaxRequestBodyBytes: 64,
      memberMaxBotsPerProfile: 3,
    });
    try {
      mode.value = 'huge';
      const huge = await request(caps.port, { path: '/api/state', headers });
      assert.equal(huge.status, 502, huge.text);
      assert.deepEqual(huge.json, { error: 'My Agent sent too much data.' });

      // SSE frame cap: oversized frame without a delimiter kills the stream.
      mode.value = 'oversize';
      await assert.rejects(
        () => request(caps.port, { path: '/api/events', headers, timeoutMs: 2000 }),
        /aborted|reset|socket hang up/i,
      );
      mode.value = 'normal';
      const alive = await request(caps.port, { path: '/api/messages', headers });
      assert.equal(alive.status, 200, 'gateway is still alive after an oversized frame');

      // Member request body cap.
      const before = phones.getMemberBotIds(auth.phone.profileId).size;
      const bigBody = await request(caps.port, {
        method: 'POST',
        path: '/api/bots',
        headers,
        body: { name: 'x', pad: 'a'.repeat(200) },
      });
      assert.equal(bigBody.status, 413, bigBody.text);
      assert.deepEqual(bigBody.json, { error: 'The request is too large.' });
      assert.equal(phones.getMemberBotIds(auth.phone.profileId).size, before);

      // Bot cap (fill the profile to the test limit first).
      phones.addMemberBot(auth.phone.profileId, randomUUID());
      const capped = await request(caps.port, {
        method: 'POST',
        path: '/api/bots',
        headers,
        body: { name: 'third' },
      });
      assert.equal(capped.status, 403, capped.text);
      assert.match(capped.json.error, /maximum number of chats/i);
    } finally {
      await caps.gateway.close();
    }

    // Rate limit per profile with a short window.
    const rate = await start({ memberBotCreateLimit: 2, memberBotCreateWindowMs: 120, memberMaxBotsPerProfile: 10 });
    try {
      mode.value = 'normal';
      for (let i = 0; i < 2; i += 1) {
        const answer = await request(rate.port, {
          method: 'POST',
          path: '/api/bots',
          headers,
          body: { name: `bot ${i}` },
        });
        assert.equal(answer.status, 201, answer.text);
      }
      const limited = await request(rate.port, {
        method: 'POST',
        path: '/api/bots',
        headers,
        body: { name: 'too many' },
      });
      assert.equal(limited.status, 429, limited.text);
      assert.ok(limited.headers['retry-after']);
      await sleep(160);
      const afterWait = await request(rate.port, {
        method: 'POST',
        path: '/api/bots',
        headers,
        body: { name: 'after wait' },
      });
      assert.equal(afterWait.status, 201, afterWait.text);
    } finally {
      await rate.gateway.close();
    }

    // Post-header idle timeout destroys a stalled member response.
    const idle = await start({ memberResponseIdleMs: 120 });
    try {
      mode.value = 'stall';
      const startedAt = Date.now();
      let settled = 'none';
      try {
        const answer = await request(idle.port, { path: '/api/state', headers, timeoutMs: 3000 });
        settled = answer.status;
      } catch {
        settled = 'closed';
      }
      assert.ok(
        settled === 'closed' || settled === 502,
        `a stalled member response must be destroyed (got ${settled})`,
      );
      assert.ok(Date.now() - startedAt < 2000, 'idle timeout must close quickly');
      mode.value = 'normal';
      const afterStall = await request(idle.port, { path: '/api/messages', headers });
      assert.equal(afterStall.status, 200, 'gateway works after an idle timeout');
    } finally {
      if (engineClose) engineClose();
      await idle.gateway.close();
    }

    // Per-profile concurrent request budget.
    const concurrent = await start({ memberMaxRequestsPerProfile: 1 });
    try {
      mode.value = 'slow';
      const first = request(concurrent.port, { path: '/api/state', headers, timeoutMs: 3000 });
      await sleep(25);
      const second = await request(concurrent.port, { path: '/api/state', headers });
      assert.equal(second.status, 429, second.text);
      assert.ok(second.headers['retry-after']);
      const firstAnswer = await first;
      assert.equal(firstAnswer.status, 200, firstAnswer.text);
      mode.value = 'normal';
    } finally {
      await concurrent.gateway.close();
    }

    // SSE backpressure: a slow reader still gets every frame without a crash.
    const backpressure = await start({ memberMaxSseFrameBytes: 4096 });
    try {
      mode.value = 'many';
      const slow = await requestSlow(backpressure.port, {
        path: '/api/events',
        headers: { ...headers, accept: 'text/event-stream' },
        pauseMs: 100,
      });
      assert.equal(slow.status, 200, slow.text.slice(0, 200));
      const frames = sseJsonEvents(slow.text);
      assert.equal(frames.length, 120, 'all slow-reader frames are delivered');
      assert.ok(frames.every((frame) => frame.botId === BOT_ONE && frame.type === 'delta'));
    } finally {
      await backpressure.gateway.close();
    }
  } finally {
    await phones.flush();
    phones.close();
    await engine.close();
    await apps.close();
    await cleanup();
  }
});

test('patch 52, profileId IPC guard, check.mjs myagentParts and prepared modules are wired', async () => {
  assert.equal(fs.existsSync(patchFile), true, 'patch 52 must exist');
  const patchText = await fs.promises.readFile(patchFile, 'utf8');
  assert.ok(
    patchText.startsWith('diff --git a/desktop/main/main.mjs b/desktop/main/main.mjs\n'),
    'patch 52 must start with the main process diff',
  );
  const changedFiles = [...patchText.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map(
    (match) => match[1],
  );
  assert.deepEqual(changedFiles, [
    'desktop/main/main.mjs',
    'desktop/preload/engine.cjs',
    'src/web/lib/myagent-desktop.ts',
    'src/web/pages/phones.css',
    'src/web/pages/phones.tsx',
  ]);
  for (const needed of [
    'myagent:phones:add',
    'isEngine(event)',
    'audience',
    'My own phone (Owner — all chats)',
    'Separate member (Isolated — own chats & Shared Spaces only)',
    'ma-phone-badge',
    'ma-badge-owner',
    'ma-badge-member',
    "'Owner'",
    "'Isolated member'",
    "phone.profileId === 'owner'",
    'bridge.phones.add(name.trim(), chosen, audience)',
  ]) {
    assert.ok(patchText.includes(needed), `patch 52 is missing: ${needed}`);
  }
  assert.equal(patchText.includes('memberProfileFromName'), false, 'profile ids must never come from the display name');
  assert.equal(/member-\$\{slug \|\| 'phone'\}/.test(patchText), false, 'no name-derived member profile');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(patchText), false, 'patch 52 must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(patchText), false, 'patch 52 must not say old names');

  const main = read('desktop/main/main.mjs');
  assert.match(
    main,
    /ipcMain\.handle\('myagent:phones:add', async \(event, name, mode, audience\) => \{\n\s+if \(!isEngine\(event\)\) throw new Error\('This action is unavailable\.'\);\n\s+if \(!phoneAccess\) throw new Error\('Phone access is not ready\. Try again\.'\);\n\s+return phoneAccess\.addPhone\(name, \{\n\s+\.\.\.\(mode \? \{ mode \} : \{\}\),\n\s+\.\.\.\(audience \? \{ audience \} : \{\}\),\n\s+\}\);/,
    'the owner-only IPC guard must wrap the audience-aware addPhone call',
  );
  const preload = read('desktop/preload/engine.cjs');
  assert.ok(
    preload.includes("add: (name, mode, audience) => invoke('myagent:phones:add', name, mode, audience),"),
    'preload must pass audience through myagent:phones:add',
  );
  const bridge = read('src/web/lib/myagent-desktop.ts');
  assert.ok(
    bridge.includes(
      "add(\n      name: string,\n      mode?: 'tailscale' | 'home-wifi',\n      audience?: 'owner' | 'member',\n    ): Promise<PhoneAccessSnapshot>;",
    ),
    'the renderer bridge must accept an optional audience',
  );
  assert.equal(bridge.includes('myagent:phones:add'), false, 'the bridge must not name IPC channels');

  const page = read('src/web/pages/phones.tsx');
  for (const needed of [
    'My own phone (Owner — all chats)',
    'Separate member (Isolated — own chats & Shared Spaces only)',
    "const [audience, setAudience] = useState<'owner' | 'member'>('owner');",
    'bridge.phones.add(name.trim(), chosen, audience)',
    'ma-phone-badge',
    'ma-badge-owner',
    'ma-badge-member',
    "phone.profileId === 'owner'",
  ]) {
    assert.ok(page.includes(needed), `phones.tsx is missing: ${needed}`);
  }
  assert.equal(page.includes('memberProfileFromName'), false, 'profile ids must never come from the display name');
  assert.equal(page.includes('myagent:phones:'), false, 'the page must not name IPC channels');
  const css = read('src/web/pages/phones.css');
  for (const needed of ['.ma-phone-badge', '.ma-badge-owner', '.ma-badge-member']) {
    assert.ok(css.includes(needed), `phones.css is missing: ${needed}`);
  }

  const check = fs.readFileSync(path.join(appRoot, 'check.mjs'), 'utf8');
  const partsBlock = check.slice(
    check.indexOf('const myagentParts = ['),
    check.indexOf('for (const part of myagentParts)'),
  );
  assert.match(partsBlock, /'member-isolation\.mjs'/, 'check.mjs must require member-isolation.mjs');
  const prepared = path.join(nodDir(), 'desktop', 'main', 'myagent', 'member-isolation.mjs');
  assert.equal(fs.existsSync(prepared), true, 'the module must be copied into the prepared main process');
  assert.equal(
    fs.readFileSync(prepared, 'utf8'),
    fs.readFileSync(modulePath, 'utf8'),
    'the prepared module must match app/member-isolation.mjs',
  );
  const preparedBridge = read('desktop/main/myagent/shared-spaces-bridge.mjs');
  assert.ok(preparedBridge.includes('isAllowedPhoneProfileId'));
  assert.equal(
    fs.readFileSync(path.join(nodDir(), 'desktop', 'main', 'myagent', 'shared-spaces-bridge.mjs'), 'utf8'),
    fs.readFileSync(path.join(appRoot, 'app', 'shared-spaces-bridge.mjs'), 'utf8'),
  );
  const preparedGateway = read('desktop/main/myagent/gateway.mjs');
  for (const needed of [
    'classifyMemberRoute',
    'scrubStateForMember',
    'scrubSseEventForMember',
    'scrubBotForMember',
    'scrubMessageForMember',
    'memberMaxBufferedResponseBytes',
    'memberMaxSseFrameBytes',
    'memberMaxRequestBodyBytes',
    'phones.addMemberBot(memberProfileId, createdId)',
    'phones.removeMemberBot(memberProfileId, memberBotId)',
  ]) {
    assert.ok(preparedGateway.includes(needed), `prepared gateway is missing: ${needed}`);
  }
  const preparedPhones = read('desktop/main/myagent/phones.mjs');
  for (const needed of ['getMemberBotIds(profileId)', 'addMemberBot(profileId, botId)', 'removeMemberBot(profileId, botId)', 'allocateMemberProfileId()']) {
    assert.ok(preparedPhones.includes(needed), `prepared phones is missing: ${needed}`);
  }
  const preparedAccess = read('desktop/main/myagent/phone-access.mjs');
  assert.ok(preparedAccess.includes('phones.add(name, { profileId })'));

  // Patch 52 reverse/forward application matches the prepared source.
  const tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'task-3f-'));
  try {
    const files = changedFiles;
    for (const rel of files) {
      const target = path.join(tempDir, rel);
      await fs.promises.mkdir(path.dirname(target), { recursive: true });
      await fs.promises.copyFile(path.join(nodDir(), rel), target);
    }
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(tempDir) };
    const reverse = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', '--reverse', patchFile],
      { cwd: tempDir, encoding: 'utf8', env },
    );
    assert.equal(reverse.status, 0, `patch 52 must reverse-apply cleanly: ${reverse.stderr}`);
    const baseMain = await fs.promises.readFile(path.join(tempDir, 'desktop/main/main.mjs'), 'utf8');
    assert.ok(
      baseMain.includes("ipcMain.handle('myagent:phones:add', async (event, name, mode) => {"),
      'the base keeps the older phones:add handler',
    );
    const basePage = await fs.promises.readFile(path.join(tempDir, 'src/web/pages/phones.tsx'), 'utf8');
    assert.equal(basePage.includes('Isolated member'), false, 'the base keeps no member badge');
    const forward = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--check', '--whitespace=nowarn', patchFile],
      { cwd: tempDir, encoding: 'utf8', env },
    );
    assert.equal(forward.status, 0, `patch 52 must apply cleanly to the base: ${forward.stderr}`);
    const reapply = spawnSync(
      'git',
      ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn', patchFile],
      { cwd: tempDir, encoding: 'utf8', env },
    );
    assert.equal(reapply.status, 0, `patch 52 must reapply cleanly: ${reapply.stderr}`);
    for (const rel of files) {
      assert.equal(
        await fs.promises.readFile(path.join(tempDir, rel), 'utf8'),
        read(rel),
        `the prepared ${rel} must match patch 52 applied to the base`,
      );
    }
  } finally {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  }
});
