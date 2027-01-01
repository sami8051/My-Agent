#!/usr/bin/env node
// Mock Nod server for My Agent. Dependency-free Node HTTP server on port 4311.
// It follows API.md: Bearer token on every request, JSON errors {error}, and
// server-sent events on GET /api/events.
//
// Run: node dev/mock-server.mjs
// Token: MOCK_TOKEN env var, default "mock-token-4311".

import http from 'node:http';
import zlib from 'node:zlib';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const PORT = Number(process.env.PORT || 4311);
const TOKEN = process.env.MOCK_TOKEN || 'mock-token-4311';
// The active token can change while the server runs (POST /mock/key) to test a refused saved key.
let activeToken = TOKEN;
// When true, wrong keys (including the old key) get 429 "Too many wrong keys..." like a paused PC.
let wrongKeysPaused = false;
const KEEPALIVE_MS = Number(process.env.MOCK_KEEPALIVE_MS || 15000);
// MOCK_EMPTY=1 starts with empty feed, goals, library and memory (for empty pages).
const EMPTY = process.env.MOCK_EMPTY === '1';
// MOCK_NO_APPS=1 starts with no connected apps (empty-chat orbit without logos).
const NO_APPS = process.env.MOCK_NO_APPS === '1';
const OWNER_NAME = process.env.MOCK_OWNER_NAME ?? 'Alex';
// MOCK_OLD=1 pretends to be an older PC: /todos and /media/* answer 404 and
// reminders have no full fields (TASK-15 older-server behavior).
const OLD_SERVER = process.env.MOCK_OLD === '1';
// MOCK_NO_BROWSER=1 pretends to be an older PC without the browser (404 on browser routes).
const NO_BROWSER = process.env.MOCK_NO_BROWSER === '1';

// A real tiny MP4 (64x64, 1 second, black), served with Range support.
const MOCK_VIDEO_MP4 = readFileSync(new URL('./fixtures/mock-video.mp4', import.meta.url));

const nowIso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();

// This PC controls shown by the mock (TASK-18-PC).
const pcControls = {
  computerUse: {
    available: true,
    platform: 'win32',
    enabled: true,
    keptOut: ['slack.exe', 'com.apple.MobileSMS'],
    permissions: { accessibility: 'granted', screen: 'granted', ready: true, sandboxed: false },
  },
  chrome: {
    available: true,
    enabled: true,
    allowAllSites: false,
    chromeInstalled: true,
    nativeHostRegistered: true,
    connected: true,
    extensionVersion: '1.2.0',
    profileName: 'Default',
    activeTab: { tabId: 7, url: 'https://vercel.com/dashboard', host: 'vercel.com', title: 'Vercel' },
    bridgeError: null,
    extensionError: null,
    allowedHosts: ['vercel.com', 'github.com'],
    onceHosts: [],
  },
  keepOut: ['C:\\Users\\Alex\\Taxes', '/home/alex/Private'],
};

function sqliteSafeComputerUseStatus() {
  return { ...pcControls.computerUse, keptOut: [...pcControls.computerUse.keptOut] };
}

// ---------------------------------------------------------------------------
// Seed data
// ---------------------------------------------------------------------------

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
// Matches botNameLimit in ../nod/src/shared/bot-profile.ts.
const BOT_NAME_LIMIT = 24;

const state = {
  messages: [],
  turns: [],
  tasks: [],
  schedules: [],
  scheduleRuns: [],
  artifacts: [],
  artifactFiles: new Map(), // artifact id -> { buffer, mimeType, name }
  connections: [],
  memoryNotes: [],
  memoryArchive: [],
  memorySkills: [],
  memorySkillArchive: [],
  memoryAddedSkills: [],
  models: { connections: [], selection: null, routes: {}, backups: [] },
  trustEntries: [],
  // Account, profile, onboarding and speech settings (TASK-18-ACCOUNT).
  account: {
    user: { id: 'owner-1', name: OWNER_NAME, email: 'owner@example.com', avatarUrl: null },
    settings: {
      theme: 'system',
      onboardingCompleted: false,
      usageData: true,
      usageDataRevision: '1',
      traces: false,
      teamBotsNotified: false,
      teamBotsDismissed: false,
      botsIntroSeen: false,
      toolOutputRetentionDays: 0,
    },
    capabilities: { developer: false, turnTraces: true, traces: true, updatesEmail: false },
  },
  modelConfigured: true,
  speech: {
    transcription: true,
    synthesis: true,
    defaultVoice: 'elevenlabs:sarah',
    speechReply: 'auto',
    voices: [
      { id: 'local:af_heart', name: 'Heart', description: 'American English', engine: 'Local', language: 'en-US', source: 'local' },
      { id: 'elevenlabs:sarah', name: 'Sarah', description: 'Warm and conversational', engine: 'ElevenLabs', source: 'openrouter' },
      { id: 'openai:coral', name: 'Coral', description: 'Warm and friendly', engine: 'OpenAI', source: 'openai' },
      { id: 'kokoro:af_heart', name: 'Heart', description: 'American English', engine: 'Kokoro', language: 'en-US', source: 'openrouter' },
    ],
    voicesRefreshed: 0,
    local: { state: 'not_downloaded' },
    localInput: { state: 'not_downloaded' },
    preview: false,
  },
  usage: {
    lanes: {
      chat: usageRow(120000, 18000, 0.042, 0.001, ['openai/gpt-5-mini']),
      schedule: usageRow(40000, 6000, 0.011, 0, ['openai/gpt-5-mini']),
      background: usageRow(9000, 1200, 0.002, 0, ['openai/gpt-5-mini']),
    },
    schedules: {},
    tasks: {},
    own: [],
  },
  processed: new Map(), // clientMessageId -> SubmitMessageResponse
  oauth: new Map(), // attempt -> { polls, status }
  connecting: new Map(), // slug -> connectedAt timestamp
  mcpProposals: new Map(), // discovery id -> proposal row
  mcpServers: new Map(), // custom MCP service -> { name }
  pendingSetups: new Map(), // setup link hash -> { slug, name, available, completed }
  pendingSends: new Map(), // turnId -> { kind, timer }
  bots: [],
  botMessages: new Map(), // botId -> Message[]
  threadId: THREAD_ID, // changes after /api/conversation/reset
  artifactStore: new Map(), // artifact id -> version record
  interactions: new Map(), // interaction id -> open card interaction
  passed: new Map(), // message id -> submitted pass result
  currentBrowser: null, // { browserId, title, status, lastActivityAt } while My Agent uses the browser
  browserHandoff: null, // open or finished owner handoff for the mock browser
  browserInputs: [], // inputs received from the owner during the handoff
  browserAcked: 0, // frame-ack calls from the app
  speechReady: true, // false imitates a PC without speech to text (POST /mock/speech)
  preferences: { proactivePaused: false, speechVoice: null },
  // Activity & Trust, traces, privacy and prepared work (TASK-18-TRUST).
  trustLimits: { monthlyUsd: 200, taskUsd: 5, preparationUsd: 5 },
  trustSpentUsd: 0,
  trustSteps: new Map(), // entry id -> steps
  trustCommands: new Map(), // command id -> workspace command
  traces: [], // GET /api/traces turns
  traceDetails: new Map(), // turn id -> { turn, calls, steps }
  preparedIssues: new Map(), // id -> prepared issue
  privacyNotice:
    '## Your data stays with you\n\nMy Agent runs on your own PC. Your chats, files and activity log stay on that PC and on this phone. Nothing here is sent to another service.',
};

// Same rule as botName in ../nod/src/shared/bot-profile.ts.
function checkBotName(value) {
  if (typeof value !== 'string') return null;
  const name = value.replace(/\s+/gu, ' ').trim();
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(name) && name.length <= BOT_NAME_LIMIT ? name : null;
}

// Checks a bot model selection with the same rules as ../nod/src/server/models.ts.
function checkBotModel(model) {
  if (!model || typeof model !== 'object' || Array.isArray(model)) {
    return { ok: false, status: 400, error: 'Choose a model for this chat.' };
  }
  const keys = Object.keys(model).sort().join(',');
  if (keys !== 'connectionId,effort,modelId') {
    return { ok: false, status: 400, error: 'Send only connectionId, modelId and effort for the model.' };
  }
  const connection = state.models.connections.find((c) => c.id === model.connectionId);
  if (!connection || connection.status !== 'connected') {
    return { ok: false, status: 409, error: 'That model connection is not connected. Open Model to sign in again.' };
  }
  const choice = connection.models.find((m) => m.id === model.modelId);
  if (!choice) {
    return { ok: false, status: 400, error: 'That model is not offered by this connection.' };
  }
  if (!choice.efforts.includes(model.effort)) {
    return { ok: false, status: 400, error: 'That thinking effort is not offered by this model.' };
  }
  return { ok: true };
}

function checkBotInstructions(value) {
  if (typeof value !== 'string') return { ok: false, error: 'Send the instructions as text.' };
  const text = value.trim();
  if (text.length > 2000) return { ok: false, error: 'Use 2000 characters or fewer for the instructions.' };
  return { ok: true, value: text };
}

function checkBotAvatar(value) {
  if (typeof value !== 'string') return { ok: false, error: 'Choose a valid avatar.' };
  if (value === '') return { ok: true };
  const upload = /^\/api\/artifacts\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(value);
  if (upload) {
    const id = upload[1];
    const known = state.artifactFiles.has(id) || state.artifacts.some((entry) => entry.id === id);
    if (!known) return { ok: false, error: 'Choose a PNG, JPG or WebP image for the avatar.' };
    const file = state.artifactFiles.get(id);
    if (file && !/^image\/(png|jpeg|webp)$/i.test(file.mimeType)) {
      return { ok: false, error: 'Choose a PNG, JPG or WebP image for the avatar.' };
    }
    return { ok: true };
  }
  if (Array.from(value).length <= 8 && !/^[A-Za-z0-9\s]+$/.test(value)) return { ok: true };
  return { ok: false, error: 'Choose a valid avatar.' };
}

function botMessagesFor(botId) {
  if (!state.botMessages.has(botId)) state.botMessages.set(botId, []);
  return state.botMessages.get(botId);
}

function addBotMessage(botId, role, text, extra = {}) {
  const list = botMessagesFor(botId);
  const message = {
    id: randomUUID(),
    role,
    text,
    turnId: null,
    createdAt: nowIso(),
    attachments: [],
    botId,
    ...extra,
  };
  list.push(message);
  const bot = state.bots.find((entry) => entry.id === botId);
  if (bot) {
    bot.lastMessage = {
      from: role === 'user' ? 'owner' : 'bot',
      text: text || extra.audioCaption || 'Attachment',
      at: message.createdAt,
    };
    if (role === 'assistant') {
      bot.latestReply = { id: message.id, at: message.createdAt };
      if (extra.answerChoicesPending) {
        bot.status = 'needs_you';
        bot.question = text;
      } else {
        bot.status = 'idle';
        bot.question = null;
      }
    }
  }
  return message;
}

function addChatMessage(botId, role, text, extra = {}) {
  return botId ? addBotMessage(botId, role, text, extra) : addMessage(role, text, extra);
}

function usageRow(input, output, agentUsd, otherUsd, models) {
  return {
    input,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    agentUsd,
    otherUsd,
    models,
  };
}

// Drawn stand-in app logos, served as PNG at /api/apps/<slug>/logo so the app
// loads them with expo-image, like the real server's logos. Unknown apps get a
// 404 so the app shows its letter fallback. Dependency-free PNG encoder.
const appLogoCache = new Map();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function encodePng(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    rows[y * (width * 4 + 1)] = 0;
    rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function makeCanvas() {
  return Buffer.alloc(64 * 64 * 4);
}

// One fake browser picture (64x64 PNG) for the screen endpoint and the handoff stream.
function fakeBrowserPng() {
  const canvas = makeCanvas();
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const at = (y * 64 + x) * 4;
      canvas[at] = 247;
      canvas[at + 1] = 246;
      canvas[at + 2] = 241;
      canvas[at + 3] = 255;
    }
  }
  for (let y = 0; y < 10; y++) {
    for (let x = 0; x < 64; x++) {
      const at = (y * 64 + x) * 4;
      canvas[at] = 227;
      canvas[at + 1] = 235;
      canvas[at + 2] = 224;
    }
  }
  for (let y = 20; y < 28; y++) {
    for (let x = 8; x < 44; x++) {
      const at = (y * 64 + x) * 4;
      canvas[at] = 41;
      canvas[at + 1] = 54;
      canvas[at + 2] = 43;
    }
  }
  for (let y = 36; y < 42; y++) {
    for (let x = 8; x < 30; x++) {
      const at = (y * 64 + x) * 4;
      canvas[at] = 122;
      canvas[at + 1] = 79;
      canvas[at + 2] = 0;
    }
  }
  return encodePng(64, 64, canvas);
}

const MOCK_BROWSER_PNG = fakeBrowserPng();

function rgba(hex, alpha = 255) {
  const clean = hex.replace('#', '');
  return [parseInt(clean.slice(0, 2), 16), parseInt(clean.slice(2, 4), 16), parseInt(clean.slice(4, 6), 16), alpha];
}

function putPixel(buf, x, y, color) {
  const px = Math.round(x);
  const py = Math.round(y);
  if (px < 0 || py < 0 || px >= 64 || py >= 64) return;
  const at = (py * 64 + px) * 4;
  buf[at] = color[0];
  buf[at + 1] = color[1];
  buf[at + 2] = color[2];
  buf[at + 3] = color[3];
}

function fillRect(buf, x, y, w, h, color) {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) putPixel(buf, xx, yy, color);
}

function fillCircle(buf, cx, cy, r, color) {
  for (let y = cy - r; y <= cy + r; y++) {
    for (let x = cx - r; x <= cx + r; x++) {
      if ((x - cx) ** 2 + (y - cy) ** 2 <= r * r) putPixel(buf, x, y, color);
    }
  }
}

function strokeLine(buf, x0, y0, x1, y1, width, color) {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2);
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps;
    fillCircle(buf, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, width / 2, color);
  }
}

function drawDigits(buf, text, x, y, scale, color) {
  const font = {
    1: ['010', '110', '010', '010', '111'],
    3: ['111', '001', '111', '001', '111'],
  };
  let cursor = x;
  for (const char of text) {
    const rows = font[char];
    if (rows) {
      rows.forEach((row, ry) => {
        [...row].forEach((cell, rx) => {
          if (cell === '1') fillRect(buf, cursor + rx * scale, y + ry * scale, scale, scale, color);
        });
      });
    }
    cursor += 4 * scale;
  }
}

function mockAppLogoPng(slug) {
  if (appLogoCache.has(slug)) return appLogoCache.get(slug);
  const buf = makeCanvas();
  let known = true;
  switch (slug) {
    case 'gmail': {
      const blue = rgba('#4285F4');
      const green = rgba('#34A853');
      const red = rgba('#EA4335');
      strokeLine(buf, 15, 47, 15, 22, 8, blue);
      strokeLine(buf, 49, 47, 49, 22, 8, green);
      strokeLine(buf, 15, 22, 32, 38, 8, red);
      strokeLine(buf, 32, 38, 49, 22, 8, red);
      break;
    }
    case 'googlecalendar': {
      const blue = rgba('#1A73E8');
      fillRect(buf, 8, 10, 48, 46, blue);
      fillRect(buf, 13, 22, 38, 29, rgba('#FFFFFF'));
      drawDigits(buf, '31', 17, 26, 4, blue);
      break;
    }
    case 'googledrive': {
      strokeLine(buf, 32, 11, 10, 51, 2, rgba('#FFFFFF'));
      strokeLine(buf, 32, 11, 10, 51, 9, rgba('#0F9D58'));
      strokeLine(buf, 32, 11, 54, 51, 9, rgba('#FBBC04'));
      strokeLine(buf, 10, 51, 54, 51, 9, rgba('#4285F4'));
      fillCircle(buf, 32, 38, 10, rgba('#FFFFFF'));
      break;
    }
    case 'slack': {
      fillRect(buf, 26, 7, 7, 21, rgba('#36C5F0'));
      fillRect(buf, 36, 30, 21, 7, rgba('#2EB67D'));
      fillRect(buf, 31, 36, 7, 21, rgba('#ECB22E'));
      fillRect(buf, 7, 27, 21, 7, rgba('#E01E5A'));
      break;
    }
    case 'notion': {
      const black = rgba('#161713');
      const white = rgba('#FFFFFF');
      fillRect(buf, 9, 9, 46, 46, black);
      strokeLine(buf, 21, 45, 21, 19, 7, white);
      strokeLine(buf, 21, 19, 43, 45, 7, white);
      strokeLine(buf, 43, 45, 43, 19, 7, white);
      break;
    }
    case 'linear': {
      const purple = rgba('#5E6AD2');
      const white = rgba('#FFFFFF');
      fillCircle(buf, 32, 32, 27, purple);
      strokeLine(buf, 17, 37, 27, 47, 4, white);
      strokeLine(buf, 15, 28, 36, 49, 4, white);
      strokeLine(buf, 19, 20, 44, 45, 4, white);
      break;
    }
    default:
      known = false;
  }
  const png = known ? encodePng(64, 64, buf) : null;
  appLogoCache.set(slug, png);
  return png;
}

function makeChartPng() {
  const w = 160;
  const h = 90;
  const buf = Buffer.alloc(w * h * 4);
  const paint = (x, y, r, g, b) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const at = (y * w + x) * 4;
    buf[at] = r;
    buf[at + 1] = g;
    buf[at + 2] = b;
    buf[at + 3] = 255;
  };
  const rect = (x, y, rw, rh, r, g, b) => {
    for (let yy = y; yy < y + rh; yy++) for (let xx = x; xx < x + rw; xx++) paint(xx, yy, r, g, b);
  };
  rect(0, 0, w, h, 247, 246, 241);
  rect(0, 0, w, 16, 233, 236, 223);
  rect(14, 76, 132, 2, 222, 223, 213);
  const bars = [
    [26, 34, 0x7c, 0x9a, 0x5b],
    [50, 22, 0x56, 0x69, 0x43],
    [74, 40, 0x7c, 0x9a, 0x5b],
    [98, 16, 0x56, 0x69, 0x43],
    [122, 28, 0x7c, 0x9a, 0x5b],
  ];
  for (const [x, top, r, g, b] of bars) rect(x, top, 14, 75 - top, r, g, b);
  return encodePng(w, h, buf);
}

// ---------------------------------------------------------------------------
// Sample documents for the in-app viewer (TASK-DOCS-VIEWER 5)
// Built at startup with built-in zlib: no binary fixtures in git.
// ---------------------------------------------------------------------------

function makeZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const compressed = zlib.deflateRawSync(raw);
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function makeSamplePdf() {
  const page1 = [
    'BT',
    '/F1 26 Tf',
    '72 720 Td',
    '(Quarterly Summary) Tj',
    '/F1 13 Tf',
    '0 -32 Td',
    '(Revenue grew steadily this quarter, and the team finished every planned milestone.) Tj',
    'ET',
  ].join('\n');
  const page2 = [
    'BT',
    '/F1 26 Tf',
    '72 720 Td',
    '(Highlights) Tj',
    '/F1 13 Tf',
    '0 -32 Td',
    '(1. New customers joined in January.) Tj',
    '0 -18 Td',
    '(2. The roadmap is ready for review.) Tj',
    'ET',
  ].join('\n');
  const objects = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>';
  objects[3] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>';
  objects[4] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>';
  objects[5] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  objects[6] = `<< /Length ${Buffer.byteLength(page1, 'latin1')} >>\nstream\n${page1}\nendstream`;
  objects[7] = `<< /Length ${Buffer.byteLength(page2, 'latin1')} >>\nstream\n${page2}\nendstream`;
  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [0];
  for (let index = 1; index <= 7; index++) {
    offsets[index] = Buffer.byteLength(pdf, 'latin1');
    pdf += `${index} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += 'xref\n0 8\n0000000000 65535 f \n';
  for (let index = 1; index <= 7; index++) {
    pdf += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

function makeSampleDocx() {
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Project Brief</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">This project brings the quarterly plan into one clear place. </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Everyone can read it in the app.</w:t></w:r></w:p>
<w:p><w:r><w:t>گزارش خلاصه پروژه و مراحل بعدی</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Review the scope with the team.</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Share the draft with the owner.</w:t></w:r></w:p>
<w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>Phase</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Owner</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Due</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Planning</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Sam</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>January</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Launch</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Alex</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>March</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
<w:p><w:r><w:br w:type="page"/></w:r></w:p>
<w:p><w:r><w:t>Thank you for reading.</w:t></w:r></w:p>
<w:sectPr/></w:body></w:document>`;
  const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;
  return makeZip([
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    },
    {
      name: 'word/_rels/document.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`,
    },
    { name: 'word/document.xml', data: documentXml },
    { name: 'word/numbering.xml', data: numberingXml },
  ]);
}

function makeSampleXlsx() {
  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="Monthly" sheetId="2" r:id="rId2"/></sheets></workbook>`;
  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`;
  const sharedStrings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="8" uniqueCount="8"><si><t>Category</t></si><si><t>Amount</t></si><si><t>Rent</t></si><si><t>Food</t></si><si><t>Total</t></si><si><t>Month</t></si><si><t>January</t></si><si><t>February</t></si></sst>`;
  const sheet1 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1200</v></c></row><row r="3"><c r="A3" t="s"><v>3</v></c><c r="B3"><v>450</v></c></row><row r="4"><c r="A4" t="s"><v>4</v></c><c r="B4"><f>SUM(B2:B3)</f><v>1650</v></c></row></sheetData></worksheet>`;
  const sheet2 = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>5</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>6</v></c><c r="B2"><v>1400</v></c></row><row r="3"><c r="A3" t="s"><v>7</v></c><c r="B3"><v>1550</v></c></row></sheetData></worksheet>`;
  return makeZip([
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: relsXml },
    { name: 'xl/sharedStrings.xml', data: sharedStrings },
    { name: 'xl/worksheets/sheet1.xml', data: sheet1 },
    { name: 'xl/worksheets/sheet2.xml', data: sheet2 },
  ]);
}

const PPTX_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';

function pptxShape(id, name, phType, paragraphs, title = false) {
  const ph = phType ? `<p:ph${phType === 'body' ? ' type="body"' : ` type="${phType}"`}/>` : '';
  const body = paragraphs
    .map((paragraph) => {
      const bullet = title ? '' : '<a:pPr lvl="0"/>';
      return `<a:p>${bullet}<a:r><a:t>${paragraph}</a:t></a:r></a:p>`;
    })
    .join('');
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${body}</p:txBody></p:sp>`;
}

function pptxSlide(title, bullets, table = null) {
  const shapes = [pptxShape(2, 'Title 1', 'title', [title], true), pptxShape(3, 'Content 1', 'body', bullets)];
  if (table) {
    const rows = table
      .map((row) => `<a:tr h="370840">${row.map((cell) => `<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>${cell}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`).join('')}</a:tr>`)
      .join('');
    shapes.push(`<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Table 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="457200" y="3200400"/><a:ext cx="6858000" cy="1600200"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid/><a:tr><a:trPlaceholder/></a:tr></a:tbl></a:graphicData></a:graphic></p:graphicFrame>`.replace(/<a:tbl>.*<\/a:tbl>/, `<a:tbl><a:tblPr/><a:tblGrid/>${rows}</a:tbl>`));
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld ${PPTX_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes.join('')}</p:spTree></p:cSld></p:sld>`;
}

function pptxNotes(text) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes ${PPTX_NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${pptxShape(2, 'Notes', 'body', [text])}</p:spTree></p:cSld></p:notes>`;
}

function makeSamplePptx() {
  const presentation = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation ${PPTX_NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/><p:sldId id="258" r:id="rId3"/></p:sldIdLst></p:presentation>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/></Relationships>`;
  const slide1Rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>`;
  return makeZip([
    {
      name: '[Content_Types].xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/slides/slide3.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/><Override PartName="/ppt/notesSlides/notesSlide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/></Types>`,
    },
    {
      name: '_rels/.rels',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    },
    { name: 'ppt/presentation.xml', data: presentation },
    { name: 'ppt/_rels/presentation.xml.rels', data: rels },
    {
      name: 'ppt/slides/slide1.xml',
      data: pptxSlide('Product Roadmap', ['Launch in January', 'Beta in March', 'Review in May']),
    },
    {
      name: 'ppt/slides/slide2.xml',
      data: pptxSlide('Milestones', ['January: first release', 'March: beta testers', 'May: full launch']),
    },
    {
      name: 'ppt/slides/slide3.xml',
      data: pptxSlide('Summary', ['Clear plan for every quarter'], [
        ['Quarter', 'Goal'],
        ['Q1', 'Launch'],
        ['Q2', 'Growth'],
      ]),
    },
    { name: 'ppt/slides/_rels/slide1.xml.rels', data: slide1Rels },
    { name: 'ppt/notesSlides/notesSlide1.xml', data: pptxNotes('Welcome everyone to the roadmap review.') },
  ]);
}

const sampleAttachmentRefs = [];

function makeSampleDocuments() {
  const meetingNotes =
    '# Meeting Notes\n\n' +
    '## Decisions\n\n' +
    '- **Launch date** is set for January.\n' +
    '- Use `npm run mock` to start the test server.\n\n' +
    '### Next steps\n\n' +
    'We will share the draft with the team this week.\n\n' +
    'گزارش جلسه امروز آماده شد و مراحل بعدی مشخص است.\n';
  return [
    {
      title: 'Quarterly Summary',
      type: 'docs',
      name: 'quarterly-summary.pdf',
      mimeType: 'application/pdf',
      buffer: makeSamplePdf(),
    },
    {
      title: 'Project Brief',
      type: 'docs',
      name: 'project-brief.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: makeSampleDocx(),
    },
    {
      title: 'Budget 2027',
      type: 'data',
      name: 'budget-2027.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: makeSampleXlsx(),
    },
    {
      title: 'Product Roadmap',
      type: 'slides',
      name: 'roadmap-deck.pptx',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      buffer: makeSamplePptx(),
    },
    {
      title: 'Meeting Notes',
      type: 'docs',
      name: 'meeting-notes.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(meetingNotes, 'utf8'),
    },
  ];
}

function seed() {
  let runMessage;
  let inboxAnswer;
  if (!EMPTY) {
  // Older chat history so older pages can be loaded. Each pair stands a few
  // seconds over an hour after the pair before it, so even the answer of a pair
  // and the next question are a full hour apart (TASK-19C 6): the chat shows a
  // time line before every new pair and before the first message.
  const SEED_PAIR_GAP_MS = 3600_000 + 10_000;
  let runMessageTime = nowIso(-3 * 3600_000);
  let runScheduledTime = nowIso(-3 * 3600_000 - 60_000);
  const seedNow = Date.now();
  const seedMidnight = new Date(seedNow);
  seedMidnight.setHours(0, 0, 0, 0);
  const seedDayStart = seedMidnight.getTime();
  // Just after midnight the last pairs would cross midnight and get an extra
  // day-boundary time line; keep the last pairs before midnight instead.
  const seedBeforeMidnight = seedNow - seedDayStart < 3 * 3600_000;
  for (let i = 1; i <= 24; i++) {
    const base = seedBeforeMidnight
      ? seedDayStart - 10_000 - (25 - i) * SEED_PAIR_GAP_MS
      : Date.now() - (25 - i) * SEED_PAIR_GAP_MS;
    if (i === 23) {
      // The scheduled run sits 40 s before Earlier question 23, as TASK-19C 6 expects.
      runMessageTime = new Date(base - 40_000).toISOString();
      runScheduledTime = new Date(base - 60_000).toISOString();
    }
    state.messages.push(
      {
        id: randomUUID(),
        role: 'user',
        text: `Earlier question ${i}`,
        turnId: `seed-turn-${i}`,
        createdAt: new Date(base).toISOString(),
        attachments: [],
      },
      {
        id: randomUUID(),
        role: 'assistant',
        text: `Earlier answer ${i}. This is a short saved reply from before.`,
        turnId: `seed-turn-${i}`,
        createdAt: new Date(base + 4000).toISOString(),
        attachments: [],
      },
    );
  }

  // Schedules
  state.schedules.push(
    {
      id: '22222222-2222-4222-8222-222222222222',
      title: 'Morning inbox check',
      prompt: 'Check my inbox and tell me what needs a reply today.',
      kind: 'recurring',
      cron: '0 7 * * 1-5',
      runAt: null,
      timeZone: 'UTC',
      enabled: true,
      revision: 1,
      nextRun: nowIso(16 * 3600_000),
      lastRun: null,
      activeRun: null,
      baselineObservation: null,
      watch: null,
      model: null,
      monthlyUsd: 0.4,
      runUsd: 0.02,
    },
    {
      id: '33333333-3333-4333-8333-333333333333',
      title: 'Weekly summary',
      prompt: 'Write a short summary of what got done this week.',
      kind: 'recurring',
      cron: '0 15 * * 5',
      runAt: null,
      timeZone: 'UTC',
      enabled: false,
      revision: 3,
      nextRun: null,
      lastRun: null,
      activeRun: null,
      baselineObservation: null,
      watch: null,
      model: null,
      monthlyUsd: 0.2,
      runUsd: 0.02,
    },
  );

  // Schedule runs with messages for the feed.
  runMessage = {
    id: '44444444-4444-4444-8444-444444444441',
    role: 'assistant',
    text: 'Your inbox has 3 messages that need a reply today: from Dana, from the bank, and a meeting invite from Sam.',
    turnId: 'run-turn-1',
    createdAt: runMessageTime,
    attachments: [],
    presentation: {
      version: 1,
      type: 'facts',
      title: 'Morning inbox check',
      caption: '3 messages need a reply.',
      sources: [{ label: 'Inbox', url: 'https://mail.example.com' }],
      status: { label: 'Done', tone: 'done' },
      stats: [{ label: 'Need a reply', value: '3' }],
      items: [
        { label: 'From Dana', value: 'Can we move Thursday to Friday?' },
        { label: 'From the bank', value: 'Please confirm the card payment.' },
        { label: 'From Sam', value: 'Meeting invite for Monday.' },
      ],
    },
  };
  state.messages.push(runMessage);
  state.scheduleRuns.push(
    {
      id: 'run-1',
      scheduleId: '22222222-2222-4222-8222-222222222222',
      title: 'Morning inbox check',
      turnId: 'run-turn-1',
      scheduledFor: runScheduledTime,
      timeZone: 'UTC',
      createdAt: runMessageTime,
      status: 'succeeded',
      error: null,
      observation: null,
      messageId: runMessage.id,
      messagePreview: 'Your inbox has 3 messages that need a reply today.',
      messageText: runMessage.text,
      attachmentMessageId: null,
      costUsd: 0.021,
    },
    {
      id: 'run-2',
      scheduleId: '33333333-3333-4333-8333-333333333333',
      title: 'Weekly summary',
      turnId: 'run-turn-2',
      scheduledFor: nowIso(-3 * 86400_000),
      timeZone: 'UTC',
      createdAt: nowIso(-3 * 86400_000),
      status: 'failed',
      error: 'The model did not answer in time.',
      observation: null,
      messageId: null,
      messagePreview: null,
      messageText: null,
      attachmentMessageId: null,
      costUsd: null,
    },
  );

  // Seed tasks for goals
  state.tasks.push(
    {
      id: 'task-done-1',
      title: 'Book a table for Friday',
      doneWhen: 'A table is booked for Friday evening.',
      now: 'Booked a table at 19:30.',
      result: 'Booked a table for four at 19:30 on Friday. Confirmation code: TBL-4821.',
      status: 'done',
      question: null,
      waitingFor: [],
      nextCheck: null,
      createdAt: nowIso(-26 * 3600_000),
      updatedAt: nowIso(-25 * 3600_000),
      closedAt: nowIso(-25 * 3600_000),
      steps: ['Searched nearby restaurants', 'Chose the best time', 'Booked the table'],
      stepIndex: 3,
      work: 'chat',
      messageId: null,
      finishMessageId: '55555555-5555-4555-8555-555555555551',
    },
    {
      id: 'task-running-1',
      title: 'Tidy my inbox',
      doneWhen: 'Every message from today is sorted.',
      now: 'Reading unread messages.',
      result: '',
      status: 'working',
      question: null,
      waitingFor: [],
      nextCheck: null,
      createdAt: nowIso(-30 * 60_000),
      updatedAt: nowIso(-60_000),
      closedAt: null,
      steps: ['Read today’s messages', 'Sort them into folders', 'Write a short summary'],
      stepIndex: 1,
      work: 'chat',
      messageId: null,
    },
  );

  // Artifacts for the library
  const seedArtifacts = [
    {
      title: 'Weekly summary',
      type: 'docs',
      name: 'weekly-summary.md',
      mimeType: 'text/markdown',
      body: '# Weekly summary\n\n- Booked a table for Friday.\n- Sorted the inbox.\n- Planned next week.\n',
    },
    {
      title: 'Expenses',
      type: 'data',
      name: 'expenses.csv',
      mimeType: 'text/csv',
      body: 'date,item,amount\n2026-12-01,Coffee,4.50\n2026-12-02,Train,12.00\n2026-12-03,Books,31.20\n',
    },
    {
      title: 'Trip plan',
      type: 'docs',
      name: 'trip-plan.txt',
      mimeType: 'text/plain',
      body: 'Day 1: Arrive at 10:00.\nDay 2: Museum and dinner.\nDay 3: Train home.\n',
    },
  ];
  const artifactIds = [];
  for (let i = 0; i < seedArtifacts.length; i++) {
    const entry = seedArtifacts[i];
    const id = randomUUID();
    artifactIds.push({ id, type: entry.type, title: entry.title, createdAt: nowIso(-(i + 1) * 8 * 3600_000) });
    const buffer = Buffer.from(entry.body, 'utf8');
    const artifact = {
      id: randomUUID(),
      name: entry.name,
      mimeType: entry.mimeType,
      size: buffer.length,
      url: `/api/artifacts/${id}/content`,
    };
    state.artifactFiles.set(id, { buffer, mimeType: entry.mimeType, name: entry.name });
    state.artifacts.push({
      id,
      title: entry.title,
      type: entry.type,
      version: 1,
      createdAt: nowIso(-(i + 1) * 8 * 3600_000),
      artifact,
    });
  }
  // A document changed today, for the "Changed today" cards of the Library.
  if (!EMPTY) {
    const freshId = randomUUID();
    const freshBody = 'Notes from this morning\n\n- Call the bank about the card\n- Book a table for Friday\n- Send the rent receipt\n';
    const freshBuffer = Buffer.from(freshBody, 'utf8');
    const freshArtifact = {
      id: randomUUID(),
      name: 'today-notes.md',
      mimeType: 'text/markdown',
      size: freshBuffer.length,
      url: `/api/artifacts/${freshId}/content`,
    };
    state.artifactFiles.set(freshId, { buffer: freshBuffer, mimeType: 'text/markdown', name: 'today-notes.md' });
    state.artifacts.push({
      id: freshId,
      title: 'Today notes',
      type: 'docs',
      version: 1,
      createdAt: nowIso(-2 * 60_000),
      artifact: freshArtifact,
    });
  }

  // A drawn bar-chart PNG for real image previews in the library.
  const pngId = randomUUID();
  const png = makeChartPng();
  state.artifactFiles.set(pngId, { buffer: png, mimeType: 'image/png', name: 'chart.png' });
  state.artifacts.push({
    id: pngId,
    title: 'Sales chart',
    type: 'images',
    version: 1,
    createdAt: nowIso(-2 * 3600_000),
    artifact: {
      id: randomUUID(),
      name: 'chart.png',
      mimeType: 'image/png',
      size: png.length,
      url: `/api/artifacts/${pngId}/content`,
    },
  });

  // Sample PDF, DOCX, XLSX, PPTX and Markdown files for the in-app viewer.
  const sampleDocuments = makeSampleDocuments();
  sampleAttachmentRefs.length = 0;
  for (let index = 0; index < sampleDocuments.length; index++) {
    const sample = sampleDocuments[index];
    const contentId = randomUUID();
    const artifact = {
      id: contentId,
      name: sample.name,
      mimeType: sample.mimeType,
      size: sample.buffer.length,
      url: `/api/artifacts/${contentId}/content`,
    };
    state.artifactFiles.set(contentId, {
      buffer: sample.buffer,
      mimeType: sample.mimeType,
      name: sample.name,
    });
    state.artifacts.push({
      id: contentId,
      title: sample.title,
      type: sample.type,
      version: 1,
      createdAt: nowIso(-(index + 1) * 45 * 60_000),
      artifact,
    });
    sampleAttachmentRefs.push({ ...artifact });
  }

  }

  // Separate chats (bots): a picture, an emoji, no picture, a Persian name,
  // each state, and one chat whose model is gone.
  const avatarId = randomUUID();
  state.artifactFiles.set(avatarId, { buffer: makeChartPng(), mimeType: 'image/png', name: 'avatar.png' });
  state.bots.push(
    {
      id: 'bot-inbox-1',
      name: 'Inbox helper',
      job: 'Sorts your inbox and drafts replies',
      instructions: 'Keep replies short and friendly.',
      avatar: '',
      model: { connectionId: 'conn-openai-1', modelId: 'openai/gpt-5-mini', effort: 'medium' },
      createdAt: nowIso(-5 * 86400_000),
      status: 'idle',
      question: null,
      lastMessage: null,
      latestReply: null,
    },
    {
      id: 'bot-trip-1',
      name: 'Trip planner',
      job: 'Plans weekends and trips',
      instructions: 'Ask one question at a time.',
      avatar: '✈️',
      model: { connectionId: 'conn-openai-1', modelId: 'openai/gpt-5', effort: 'high' },
      createdAt: nowIso(-2 * 86400_000),
      status: 'needs_you',
      question: 'Which city should I plan for?',
      lastMessage: null,
      latestReply: null,
    },
    {
      id: 'bot-photo-1',
      name: 'Photo helper',
      job: 'Organises your photos',
      instructions: 'Group pictures by place.',
      avatar: `/api/artifacts/${avatarId}`,
      model: { connectionId: 'conn-openai-1', modelId: 'openai/gpt-5-mini', effort: 'low' },
      createdAt: nowIso(-1 * 86400_000),
      status: 'working',
      question: null,
      lastMessage: { from: 'bot', text: 'I am sorting the holiday pictures now.', at: nowIso(-30 * 60_000) },
      latestReply: null,
    },
    {
      id: 'bot-cook-1',
      name: 'آشپزی',
      job: 'Plans meals',
      instructions: 'Suggest simple dinner ideas.',
      avatar: '',
      model: { connectionId: 'conn-openai-1', modelId: 'openai/gpt-5-mini', effort: 'medium' },
      createdAt: nowIso(-3 * 86400_000),
      status: 'failed',
      question: null,
      lastMessage: { from: 'bot', text: 'دستور پخت را نتوانستم پیدا کنم.', at: nowIso(-2 * 3600_000) },
      latestReply: null,
    },
    {
      id: 'bot-old-model-1',
      name: 'Old model chat',
      job: 'Uses a model that is gone',
      instructions: '',
      avatar: '🍳',
      model: { connectionId: 'conn-openrouter-1', modelId: 'openai/old-model', effort: 'medium' },
      createdAt: nowIso(-4 * 86400_000),
      status: 'idle',
      question: null,
      lastMessage: null,
      latestReply: null,
    },
  );
  addBotMessage('bot-inbox-1', 'user', 'Tidy my inbox and tell me what needs a reply.', {
    createdAt: nowIso(-3 * 3600_000),
    turnId: 'bot-turn-inbox-1',
  });
  inboxAnswer = addBotMessage('bot-inbox-1', 'assistant', 'Two messages need a reply today: one from Dana and one from the bank.', {
    createdAt: nowIso(-2 * 3600_000),
    turnId: 'bot-turn-inbox-1',
  });
  addBotMessage('bot-trip-1', 'user', 'Plan a weekend trip for me.', {
    createdAt: nowIso(-5 * 3600_000),
    turnId: 'bot-turn-trip-1',
  });
  addBotMessage('bot-trip-1', 'assistant', 'Which city should I plan for?', {
    createdAt: nowIso(-4 * 3600_000),
    turnId: 'bot-turn-trip-1',
  });
  const tripBot = state.bots.find((entry) => entry.id === 'bot-trip-1');
  if (tripBot) {
    tripBot.status = 'needs_you';
    tripBot.question = 'Which city should I plan for?';
  }

  // Finished work that the owner has not opened yet (Tasks: Important, Ready).
  if (!EMPTY && inboxAnswer) {
    state.tasks.push({
      id: 'task-ready-1',
      botId: 'bot-inbox-1',
      title: 'Sort today’s inbox',
      doneWhen: 'Every message from today is sorted.',
      now: 'Done.',
      result: 'Two messages need a reply today: one from Dana and one from the bank.',
      status: 'done',
      question: null,
      waitingFor: [],
      nextCheck: null,
      createdAt: nowIso(-2 * 3600_000),
      updatedAt: nowIso(-2 * 3600_000),
      closedAt: nowIso(-2 * 3600_000),
      steps: ['Read today’s messages', 'Sort them into folders'],
      stepIndex: 2,
      work: 'chat',
      messageId: null,
      finishMessageId: inboxAnswer.id,
    });
  }

  // Goals (TASK-17C B): goal chats carry their mark in `job`.
  if (!EMPTY) {
  const goalModel = { connectionId: 'conn-openai-1', modelId: 'openai/gpt-5-mini', effort: 'medium' };
  state.bots.push(
    {
      id: 'bot-goal-health-1',
      name: 'Run a 5 km race',
      job: 'Goal: Health',
      instructions: '',
      avatar: '🏃',
      model: goalModel,
      createdAt: nowIso(-7 * 86400_000),
      status: 'idle',
      question: null,
      lastMessage: { from: 'bot', text: 'Two runs done this week. Next: 3 km on Thursday.', at: nowIso(-2 * 3600_000) },
      latestReply: { id: randomUUID(), at: nowIso(-2 * 3600_000) },
    },
    {
      id: 'bot-goal-finance-1',
      name: 'Save 10% of my pay',
      job: 'Goal: Finance',
      instructions: '',
      avatar: '💰',
      model: goalModel,
      createdAt: nowIso(-6 * 86400_000),
      status: 'working',
      question: null,
      lastMessage: { from: 'bot', text: 'Comparing last month’s spending.', at: nowIso(-15 * 60_000) },
      latestReply: { id: randomUUID(), at: nowIso(-15 * 60_000) },
    },
    {
      id: 'bot-goal-career-1',
      name: 'Finish my course',
      job: 'Goal: Career (done)',
      instructions: '',
      avatar: '🎓',
      model: goalModel,
      createdAt: nowIso(-5 * 86400_000),
      status: 'idle',
      question: null,
      lastMessage: { from: 'bot', text: 'Course finished. Well done.', at: nowIso(-86400_000) },
      latestReply: { id: randomUUID(), at: nowIso(-86400_000) },
    },
    {
      id: 'bot-goal-rel-1',
      name: 'Call my family weekly',
      job: 'Goal: Relationships',
      instructions: '',
      avatar: '📞',
      model: goalModel,
      createdAt: nowIso(-4 * 86400_000),
      status: 'needs_you',
      question: 'Which evening works for our call?',
      lastMessage: { from: 'bot', text: 'Which evening works for our call?', at: nowIso(-3 * 3600_000) },
      latestReply: { id: randomUUID(), at: nowIso(-3 * 3600_000) },
    },
    {
      id: 'bot-goal-interests-1',
      name: 'خواندن شش کتاب در سال',
      job: 'Goal: Interests',
      instructions: '',
      avatar: '📚',
      model: goalModel,
      createdAt: nowIso(-3 * 86400_000),
      status: 'idle',
      question: null,
      lastMessage: {
        from: 'bot',
        text: 'کتاب اول را تمام کردم و یادداشت‌ها را نوشتم. این هفته کتاب دوم را شروع می‌کنم و هر شب ده دقیقه می‌خوانم تا پیش از پایان ماه دو کتاب دیگر هم بخوانم.',
        at: nowIso(-5 * 3600_000),
      },
      latestReply: { id: randomUUID(), at: nowIso(-5 * 3600_000) },
    },
    {
      id: 'bot-goal-productivity-1',
      name: 'Clear my inbox daily',
      job: 'Goal: Productivity',
      instructions: '',
      avatar: '🧹',
      model: goalModel,
      createdAt: nowIso(-2 * 86400_000),
      status: 'idle',
      question: null,
      lastMessage: null,
      latestReply: null,
    },
  );
  // Goal schedules: one fails to pause so the app must show the true state.
  state.schedules.push(
    {
      id: 'goal-schedule-health-1',
      botId: 'bot-goal-health-1',
      title: 'Weekly run check-in',
      prompt: 'Check my runs for the week and suggest the next one.',
      kind: 'recurring',
      cron: '0 18 * * 0',
      runAt: null,
      timeZone: 'UTC',
      enabled: true,
      revision: 1,
      nextRun: nowIso(2 * 86400_000),
      lastRun: null,
      activeRun: null,
      baselineObservation: null,
      watch: null,
      model: null,
      monthlyUsd: 0.1,
      runUsd: 0.02,
    },
    {
      id: 'goal-schedule-finance-1',
      botId: 'bot-goal-finance-1',
      title: 'Daily saving check',
      prompt: 'Check my spending today against the goal.',
      kind: 'recurring',
      cron: '0 20 * * *',
      runAt: null,
      timeZone: 'UTC',
      enabled: true,
      failsPause: true,
      revision: 2,
      nextRun: nowIso(6 * 3600_000),
      lastRun: null,
      activeRun: null,
      baselineObservation: null,
      watch: null,
      model: null,
      monthlyUsd: 0.2,
      runUsd: 0.02,
    },
    {
      id: 'goal-schedule-career-1',
      botId: 'bot-goal-career-1',
      title: 'Weekly course check-in',
      prompt: 'Check my course progress.',
      kind: 'recurring',
      cron: '0 9 * * 1',
      runAt: null,
      timeZone: 'UTC',
      enabled: false,
      revision: 1,
      nextRun: null,
      lastRun: null,
      activeRun: null,
      baselineObservation: null,
      watch: null,
      model: null,
      monthlyUsd: 0.1,
      runUsd: 0.02,
    },
  );
  state.tasks.push({
    id: 'task-goal-finance-1',
    botId: 'bot-goal-finance-1',
    title: 'Compare last month’s spending',
    doneWhen: 'The spending is compared.',
    now: 'Comparing last month’s spending.',
    result: '',
    status: 'working',
    question: null,
    waitingFor: [],
    nextCheck: null,
    createdAt: nowIso(-20 * 60_000),
    updatedAt: nowIso(-60_000),
    closedAt: null,
    steps: ['Read the card statement', 'Compare the categories'],
    stepIndex: 1,
    work: 'chat',
    messageId: null,
  });
  }

  // Apps: orbit data. Up to five connected apps with logos on /api/apps.
  if (!NO_APPS) {
    const connected = [
      ['gmail', 'Gmail', 'Find email and stay on top of replies.', ['Email']],
      ['googlecalendar', 'Google Calendar', 'Plan your time and follow meeting changes.', ['Calendar']],
      ['googledrive', 'Google Drive', 'Find files and keep documents within reach.', ['Files']],
      ['slack', 'Slack', 'Find conversations and keep up with your team.', ['Chat']],
      ['notion', 'Notion', 'Find and work with your pages and databases.', ['Docs']],
    ];
    for (const [slug, name, description, categories] of connected) {
      state.connections.push({
        slug,
        name,
        description,
        categories,
        status: 'connected',
        connectionId: `conn-${slug}-1`,
        accountId: `acct-${slug}-1`,
        accountName: 'owner@example.com',
        accountEmail: 'owner@example.com',
        triggersEnabled: true,
        supportsTriggers: true,
        logoUrl: `/api/apps/${slug}/logo`,
      });
    }
    state.connections.push({
      slug: 'linear',
      name: 'Linear',
      description: 'Find and work with your projects and issues.',
      categories: ['Projects'],
      status: 'disconnected',
      triggersEnabled: false,
      logoUrl: '/api/apps/linear/logo',
    });
  }

  if (!EMPTY) {
  // Memory
  state.memoryNotes.push(
    {
      path: 'about/name-and-work',
      area: 'about',
      text: 'I run a small design studio. I work from home on Tuesdays and Thursdays.',
      status: 'stated',
      updated: nowIso(-4 * 86400_000),
      edited: null,
      expires: null,
      learnedFrom: null,
      sources: [],
    },
    {
      path: 'preferences/reply-style',
      area: 'preferences',
      text: 'Keep replies short and friendly. Use plain English. Never use exclamation marks.',
      status: 'stated',
      updated: nowIso(-2 * 86400_000),
      edited: nowIso(-2 * 86400_000),
      expires: null,
      learnedFrom: null,
      sources: [],
    },
    {
      path: 'people/sam',
      area: 'people',
      text: 'Sam is my main client at Northwind. Sam prefers meetings after 11:00.',
      status: 'observed',
      updated: nowIso(-86400_000),
      edited: null,
      expires: null,
      learnedFrom: null,
      sources: [],
    },
    {
      path: 'routines/morning-check',
      area: 'routines',
      text: 'Every weekday at 7:00, check the inbox and the calendar.',
      status: 'stated',
      updated: nowIso(-6 * 86400_000),
      edited: null,
      expires: null,
      learnedFrom: null,
      sources: [],
    },
    {
      path: 'lessons/meeting-times',
      area: 'lessons',
      text: 'Ask for the time zone before booking a call across countries.',
      status: 'tentative',
      updated: nowIso(-5 * 86400_000),
      edited: null,
      expires: null,
      learnedFrom: null,
      sources: [],
    },
  );
  state.memoryArchive.push({
    path: 'people/old-client',
    area: 'people',
    text: 'Jordan was a client last year. The project is finished.',
    reason: 'obsolete',
    by: 'My Agent',
    archived: nowIso(-10 * 86400_000),
    sources: [],
  });
  state.memorySkillArchive.push(
    {
      name: 'old-flow',
      description: 'Use when checking an old flow.',
      body: '1. Run the old flow.',
      archived: nowIso(-7 * 86400_000),
    },
    {
      name: 'stale-flow',
      description: 'Use when checking a stale flow.',
      body: '1. Run the stale flow.',
      archived: nowIso(-9 * 86400_000),
    },
  );

  }

  // Models: OpenRouter is waiting for sign-in, OpenAI is connected.
  state.models.connections.push(
    {
      id: 'conn-openai-1',
      provider: 'openai',
      method: 'api_key',
      label: 'OpenAI API',
      status: 'connected',
      managed: false,
      models: [
        {
          id: 'openai/gpt-5-mini',
          name: 'GPT-5 mini',
          efforts: ['low', 'medium', 'high'],
          images: true,
          contextWindow: 128000,
          pricing: { input: 0.25, output: 2 },
        },
        {
          id: 'openai/gpt-5',
          name: 'GPT-5',
          efforts: ['minimal', 'low', 'medium', 'high'],
          images: true,
          contextWindow: 400000,
          pricing: { input: 1.25, output: 10 },
        },
        {
          id: 'openai/gpt-4.1-mini',
          name: 'GPT-4.1 mini',
          efforts: [],
          images: false,
          contextWindow: 200000,
          pricing: { input: 0.4, output: 1.6 },
        },
      ],
    },
    {
      id: 'conn-openrouter-1',
      provider: 'openrouter',
      method: 'oauth',
      label: 'OpenRouter',
      status: 'reconnect',
      managed: true,
      models: [],
    },
  );
  state.models.selection = {
    connectionId: 'conn-openai-1',
    modelId: 'openai/gpt-5-mini',
    effort: 'medium',
  };

  if (!EMPTY) {
  // Trust entries
  const preparedSeedId = '55555555-5555-4555-8555-555555555555';
  const commandSeedId = '66666666-6666-4666-8666-666666666666';
  state.trustEntries.push(
    {
      id: 'trust-1',
      messageId: runMessage.id,
      at: nowIso(-3 * 3600_000),
      title: 'Morning inbox check',
      source: 'schedule',
      channel: 'web',
      error: null,
      costUsd: 0.021,
      preparedId: preparedSeedId,
      models: [{ provider: 'openai', model: 'openai/gpt-5-mini', billing: 'api' }],
      actions: [
        {
          label: 'Read inbox',
          target: 'Gmail',
          because: { kind: 'schedule', text: 'Check my inbox and tell me what needs a reply today.' },
          read: true,
        },
      ],
    },
    {
      id: 'trust-2',
      messageId: null,
      at: nowIso(-25 * 3600_000),
      title: 'Book a table for Friday',
      source: 'chat',
      channel: 'web',
      error: null,
      costUsd: 0.034,
      models: [{ provider: 'openai', model: 'openai/gpt-5-mini', billing: 'api' }],
      actions: [
        {
          label: 'Book table',
          target: 'Example Bistro',
          because: { kind: 'message', text: 'Book a table for Friday evening', whole: true },
        },
      ],
    },
  );
  state.trustSpentUsd = 1.42;
  state.trustSteps.set('trust-1', [
    {
      at: nowIso(-3 * 3600_000),
      kind: 'model',
      title: 'Read the inbox request',
      detail: 'openai/gpt-5-mini',
      costUsd: 0.004,
    },
    {
      at: nowIso(-3 * 3600_000 + 1500),
      kind: 'action',
      title: 'Read inbox',
      detail: 'Gmail',
      because: { kind: 'schedule', text: 'Check my inbox and tell me what needs a reply today.' },
    },
    {
      at: nowIso(-3 * 3600_000 + 3200),
      kind: 'reply',
      title: 'Wrote the inbox summary',
      detail: 'Two messages need a reply today.',
    },
  ]);
  state.trustCommands.set(commandSeedId, {
    id: commandSeedId,
    command: 'npm test',
    state: 'finished',
    exitCode: 0,
    output: '668 tests pass',
    helper: false,
    startedAt: nowIso(-25 * 3600_000 + 1000),
    finishedAt: nowIso(-25 * 3600_000 + 4000),
  });
  state.trustSteps.set('trust-2', [
    {
      at: nowIso(-25 * 3600_000),
      kind: 'action',
      title: 'Book table',
      detail: 'Example Bistro',
      because: { kind: 'message', text: 'Book a table for Friday evening', whole: true },
    },
    {
      at: nowIso(-25 * 3600_000 + 1000),
      kind: 'tool',
      title: 'Run a workspace command',
      command: { id: commandSeedId, command: 'npm test', state: 'finished', exitCode: 0, output: '668 tests pass' },
    },
  ]);
  state.preparedIssues.set(preparedSeedId, {
    id: preparedSeedId,
    url: `/prepared/${preparedSeedId}`,
    matterKey: 'inbox-dana-reply',
    primary: { sourceId: 'email', id: 'message-dana-1' },
    category: 'reply',
    title: 'Reply to Dana',
    summary: 'A short reply to Dana is ready to review before you send it.',
    benefit: 'Saves you a few minutes on a routine reply.',
    delayCost: 'Dana waits for an answer while this sits open.',
    draft: 'Hi Dana,\n\nThanks for the note. I will send the full draft tomorrow morning.\n\nAlex',
    unknowns: ['Check the date before sending it.', 'Confirm the attachment name.'],
    sources: [
      {
        sourceId: 'email',
        id: 'message-dana-1',
        version: '1',
        label: 'Email from Dana',
        url: 'https://mail.example.com/message-dana-1',
        checkedAt: nowIso(-4 * 3600_000),
      },
    ],
    state: 'open',
    impact: 'medium',
    deadline: null,
    nextCheck: null,
    snoozedUntil: null,
    notifiedAt: null,
    feedback: null,
    updatedAt: nowIso(-3 * 3600_000),
  });
  const traceSeedId = '44444444-4444-4444-8444-444444444444';
  const traceStarted = nowIso(-3 * 3600_000);
  const traceFinished = nowIso(-3 * 3600_000 + 4200);
  state.traces.push({
    id: traceSeedId,
    source: 'user',
    status: 'succeeded',
    prompt: 'Check my inbox and tell me what needs a reply today.',
    createdAt: traceStarted,
    startedAt: traceStarted,
  });
  state.traceDetails.set(traceSeedId, {
    turn: {
      id: traceSeedId,
      threadId: THREAD_ID,
      source: 'user',
      status: 'succeeded',
      background: false,
      parentTurnId: null,
      prompt: 'Check my inbox and tell me what needs a reply today.',
      createdAt: traceStarted,
      startedAt: traceStarted,
      finishedAt: traceFinished,
    },
    calls: [
      {
        id: 'call-1',
        source: 'agent',
        turnId: traceSeedId,
        provider: 'openai',
        model: 'openai/gpt-5-mini',
        startedAt: traceStarted,
        endedAt: traceFinished,
        systemPrompt: 'You are My Agent.',
        tools: [{ name: 'read_inbox', description: 'Read the owner inbox', parameters: {} }],
        messages: [{ role: 'user', content: 'Check my inbox and tell me what needs a reply today.' }],
        output: { content: [{ type: 'text', text: 'Two messages need a reply today.' }] },
        usage: {
          inputTokens: 1200,
          outputTokens: 320,
          totalTokens: 1520,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.021,
        },
        stopReason: 'end_turn',
      },
    ],
    steps: [
      {
        id: 'trace-step-1',
        type: 'step',
        summary: 'Read the inbox',
        detail: 'Two messages need a reply today.',
        runId: null,
        createdAt: traceStarted,
      },
    ],
  });
  }
}
seed();

// ---------------------------------------------------------------------------
// Activity & Trust helpers (TASK-18-TRUST)
// ---------------------------------------------------------------------------

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function trustPage(before, beforeId) {
  let list = state.trustEntries;
  if (before) {
    const index = list.findIndex((entry) => entry.at === before && (!beforeId || entry.id === beforeId));
    list = index === -1 ? [] : list.slice(index + 1);
  }
  const page = list.slice(0, 20);
  const last = page[page.length - 1];
  const next = list.length > page.length && last ? { at: last.at, id: last.id } : null;
  return { entries: page, next };
}

function trustViewPayload(page) {
  const monthlyUsd = state.trustLimits.monthlyUsd;
  const preparationUsd = state.trustLimits.preparationUsd;
  const spentUsd = state.trustSpentUsd;
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  return {
    week: { things: 3, actions: 5, spentUsd: Number((spentUsd / 4).toFixed(4)), planUsd: 0 },
    month: {
      start,
      timeZone: 'UTC',
      days: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate(),
      elapsedDays: now.getUTCDate(),
      spentUsd,
      forecastUsd: spentUsd * 2,
      planUsd: 0,
      daily: [spentUsd],
      unpriced: false,
      planUsage: false,
      proactiveUsd: 0.12,
    },
    limit: monthlyUsd === null ? null : { monthlyUsd, reached: spentUsd >= monthlyUsd },
    taskUsd: state.trustLimits.taskUsd,
    preparation: {
      monthlyUsd: preparationUsd,
      spentUsd: 0.12,
      reservedUsd: 0,
      reached: 0.12 >= preparationUsd,
      exhausted: 0.12 >= preparationUsd,
    },
    ...page,
  };
}

function mockUsdLimit(value, nullable) {
  if (nullable && value === null) return { ok: true, value: null };
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, error: 'Enter a dollar amount of 1 or more.' };
  }
  if (value < 1) return { ok: false, error: 'Enter a dollar amount of 1 or more.' };
  if (
    !Number.isSafeInteger(Math.round(value * 100)) ||
    Math.round(value * 100) / 100 !== value
  ) {
    return { ok: false, error: 'Use no more than 2 decimal places.' };
  }
  return { ok: true, value };
}

function csvCell(value) {
  const text = value === undefined || value === null ? '' : String(value);
  const safe = /^[=+\-@\t\r\n]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function activityCsv() {
  const header = [
    'Time (UTC)',
    'Request',
    'Source',
    'Kind',
    'Step',
    'Detail',
    'Allowed by',
    'Cost (USD)',
    'Command',
    'Exit code',
    'State',
    'Output',
  ];
  const line = (row) => `${row.map(csvCell).join(',')}\r\n`;
  let out = `\ufeff${line(header)}`;
  for (const entry of state.trustEntries) {
    const steps = state.trustSteps.get(entry.id) ?? [];
    const actions = entry.actions ?? [];
    if (steps.length === 0) {
      const action = actions[0];
      out += line([
        entry.at,
        entry.title,
        entry.source,
        'request',
        '',
        action ? action.label : '',
        '',
        entry.costUsd ?? '',
        '',
        '',
        '',
        '',
      ]);
      continue;
    }
    for (const step of steps) {
      out += line([
        step.at,
        entry.title,
        entry.source,
        step.kind,
        step.title,
        step.detail ?? '',
        step.because ? JSON.stringify(step.because) : '',
        step.costUsd ?? '',
        step.command?.command ?? '',
        step.command?.exitCode ?? '',
        step.command?.state ?? '',
        step.command?.output ?? '',
      ]);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function sendError(res, status, message, code, extra = {}) {
  sendJson(res, status, { error: message, ...(code ? { code } : {}), ...extra });
}

function allChatMessages() {
  const list = [...state.messages];
  for (const messages of state.botMessages.values()) list.push(...messages);
  return list;
}

function findMessageById(id) {
  return allChatMessages().find((message) => message.id === id) ?? null;
}

function isMockReaction(value) {
  if (typeof value !== 'string' || !value || value.length > 64) return false;
  try {
    const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
    if ([...segmenter.segment(value)].length !== 1) return false;
  } catch {
    if ([...value].length > 4) return false;
  }
  if (/^\p{Emoji_Modifier}$/u.test(value)) return false;
  return /\p{Extended_Pictographic}/u.test(value);
}

function mockSnippet(text, query) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const words = query.split(/\s+/).filter((word) => word && !/^(OR|AND|NOT)$/i.test(word));
  let index = -1;
  for (const word of words) {
    const found = clean.toLowerCase().indexOf(word.toLowerCase());
    if (found !== -1 && (index === -1 || found < index)) index = found;
  }
  if (index === -1) return clean.slice(0, 200);
  const start = Math.max(0, index - 60);
  const end = Math.min(clean.length, index + 140);
  return `${start > 0 ? '…' : ''}${clean.slice(start, end).trim()}${end < clean.length ? '…' : ''}`;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 30 * 1024 * 1024) {
        reject(new Error('Body is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const body = await readBody(req);
  if (!body.length) return {};
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    const error = new Error('Invalid JSON body.');
    error.status = 400;
    throw error;
  }
}

function parseMultipart(body, contentType) {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!match) return null;
  const boundary = `--${match[1] || match[2]}`;
  const boundaryBuffer = Buffer.from(boundary);
  const parts = [];
  let index = body.indexOf(boundaryBuffer);
  while (index !== -1) {
    let start = index + boundaryBuffer.length;
    if (body.slice(start, start + 2).toString('latin1') === '--') break;
    if (body.slice(start, start + 2).toString('latin1') === '\r\n') start += 2;
    const next = body.indexOf(boundaryBuffer, start);
    if (next === -1) break;
    let end = next;
    if (body.slice(end - 2, end).toString('latin1') === '\r\n') end -= 2;
    const part = body.slice(start, end);
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const headers = part.slice(0, headerEnd).toString('utf8');
      const data = part.slice(headerEnd + 4);
      const name = /name="([^"]*)"/i.exec(headers)?.[1];
      const filename = /filename="([^"]*)"/i.exec(headers)?.[1];
      const type = /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1]?.trim();
      parts.push({ name, filename, type, data });
    }
    index = next;
  }
  return parts;
}

// ---------------------------------------------------------------------------
// Server-sent events
// ---------------------------------------------------------------------------

const sseClients = new Set();

function sseWrite(client, text) {
  if (client.destroyed || client.writableEnded) return;
  try {
    client.write(text);
  } catch {
    // Client is gone; the close handler removes it.
  }
}

function broadcast(event) {
  const frame = `data: ${JSON.stringify(event)}\n\n`;
  for (const client of sseClients) sseWrite(client, frame);
}

const keepAliveTimer = setInterval(() => {
  for (const client of sseClients) sseWrite(client, ': keep-alive\n\n');
}, KEEPALIVE_MS);
keepAliveTimer.unref?.();

function dropAllStreams() {
  for (const client of sseClients) {
    try {
      client.destroy();
    } catch {
      // Ignore.
    }
  }
  sseClients.clear();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sends one SSE frame to every client, split in two writes inside a multi-byte character. */
async function writeSplitFrame(event) {
  const buffer = Buffer.from(`data: ${JSON.stringify(event)}\n\n`, 'utf8');
  // Find a byte in the middle of a multi-byte sequence (continuation byte 10xxxxxx).
  let splitAt = Math.floor(buffer.length / 2);
  for (let i = splitAt; i < Math.min(buffer.length - 1, splitAt + 8); i++) {
    if ((buffer[i] & 0xc0) === 0x80) {
      splitAt = i;
      break;
    }
  }
  for (const client of sseClients) sseWrite(client, buffer.subarray(0, splitAt));
  await sleep(25);
  for (const client of sseClients) sseWrite(client, buffer.subarray(splitAt));
}

// ---------------------------------------------------------------------------
// Chat helpers
// ---------------------------------------------------------------------------

function addMessage(role, text, extra = {}) {
  const message = {
    id: randomUUID(),
    role,
    text,
    turnId: null,
    createdAt: nowIso(),
    attachments: [],
    ...extra,
  };
  state.messages.push(message);
  return message;
}

function addTurn(source = 'user', botId = null) {
  const turn = {
    id: randomUUID(),
    status: 'queued',
    source,
    createdAt: nowIso(),
    finishedAt: null,
    error: null,
    ...(botId ? { botId } : {}),
  };
  state.turns.push(turn);
  return turn;
}

function setTurn(turnId, patch) {
  const turn = state.turns.find((row) => row.id === turnId);
  if (!turn) return;
  Object.assign(turn, patch);
  if (patch.status && ['succeeded', 'failed', 'cancelled', 'waiting'].includes(patch.status)) {
    turn.finishedAt = nowIso();
  }
}

function addTrustEntry(title, source, text, actions = [], costUsd = 0.004) {
  state.trustEntries.unshift({
    id: randomUUID(),
    messageId: null,
    at: nowIso(),
    title,
    source,
    channel: 'web',
    error: null,
    costUsd,
    models: [{ provider: 'openai', model: 'openai/gpt-5-mini', billing: 'api' }],
    actions,
  });
}

function addTask(title, doneWhen, steps, status = 'working', extra = {}) {
  const task = {
    id: randomUUID(),
    title,
    doneWhen,
    now: steps[0] ?? '',
    result: '',
    status,
    question: null,
    waitingFor: [],
    nextCheck: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    closedAt: null,
    steps,
    stepIndex: 0,
    work: 'chat',
    messageId: null,
    ...extra,
  };
  state.tasks.push(task);
  return task;
}

function findTask(id) {
  return state.tasks.find((task) => task.id === id);
}

// ---------------------------------------------------------------------------
// Mock scenarios
// ---------------------------------------------------------------------------

const HELLO_TEXT =
  'Hello! This is a streamed reply from the mock server. سلام! این یک پاسخ نمونه است. 😀 ' +
  'The text is split across many network chunks, including in the middle of multi-byte characters. ' +
  'Here is a short list:\n\n- First step is done.\n- Second step is ready.\n\n```js\nconsole.log("streaming works");\n```\n\n' +
  '| Item | Value |\n| --- | ---: |\n| Speed | 42 |\n| Status | OK |\n\n' +
  'Read more at [the mock server](https://example.com).';

async function playStreamReply(turn, userMessage, options = {}) {
  const turnId = turn.id;
  const botId = options.botId ?? userMessage?.botId ?? null;
  setTurn(turnId, { status: 'running' });
  broadcast({
    type: 'refresh',
  });
  // Activity: two steps, then clearing.
  broadcast({
    type: 'activity',
    items: [
      {
        turnId,
        taskId: null,
        ...(botId ? { botId } : {}),
        title: 'Reading your message',
        step: options.firstStep || 'Reading your calendar',
        site: null,
        since: nowIso(),
        doing: 'tool',
        quietSince: nowIso(),
      },
    ],
  });
  await sleep(120);
  if (options.slowTool) {
    // A slow answer with a tool step in the middle: wave dots, status line, Stop.
    broadcast({
      type: 'activity',
      items: [
        {
          turnId,
          taskId: null,
          ...(botId ? { botId } : {}),
          title: 'Searching the web',
          step: 'Searching the web',
          site: 'example.com',
          tool: 'web_search',
          since: nowIso(),
          doing: 'tool',
          quietSince: nowIso(),
        },
      ],
    });
    await sleep(1400);
    if (turn.status === 'cancelled') {
      broadcast({ type: 'activity', items: [] });
      return;
    }
  }
  broadcast({
    type: 'activity',
    items: [
      {
        turnId,
        taskId: null,
        ...(botId ? { botId } : {}),
        title: 'Writing the reply',
        step: 'Drafting the reply',
        site: null,
        since: nowIso(),
        doing: 'model',
        quietSince: nowIso(),
      },
    ],
  });

  const text = options.text || HELLO_TEXT;
  const streamId = `stream-${turnId}`;
  // Split by code points so characters are never cut in the source text.
  const pieces = Array.from(text);
  let index = 0;
  let first = true;
  while (index < pieces.length) {
    if (turn.status === 'cancelled') break;
    const size = first ? 12 : 18;
    const fragment = pieces.slice(index, index + size).join('');
    index += size;
    first = false;
    if (sseClients.size > 0) {
      await writeSplitFrame({
        type: 'delta',
        threadId: state.threadId,
        turnId,
        ...(botId ? { botId } : {}),
        text: fragment,
        ...(options.streamId ? { streamId } : {}),
      });
    }
    await sleep(options.delay ?? 25);
  }
  if (options.dropAfter !== undefined) {
    // Simulate a dropped connection in the middle of the stream.
    const partial = Array.from(text).slice(0, options.dropAfter).join('');
    dropAllStreams();
    const saved = addChatMessage(botId, 'assistant', partial, { turnId, retryable: true, replyToMessageId: userMessage.id });
    setTurn(turnId, { status: 'failed', error: 'The connection dropped while the reply was streaming.' });
    state.tasks.push(
      addTask('Retry the dropped reply', 'The reply is complete.', ['Reconnect and try again'], 'failed', {
        result: 'The stream was interrupted.',
      }),
    );
    broadcast({ type: 'refresh' });
    return saved;
  }
  const sentText = options.truncatedText || text;
  if (sseClients.size > 0) {
    await writeSplitFrame({
      type: 'delta',
      threadId: state.threadId,
      turnId,
      ...(botId ? { botId } : {}),
      text: '',
      ...(options.streamId ? { streamId } : {}),
      done: true,
    });
  }
  const saved = addChatMessage(botId, 'assistant', sentText, {
    turnId,
    streamId: options.streamId ? streamId : undefined,
    ...(options.extra || {}),
  });
  // Messages sent while this turn was running were added to it; answer them here too.
  for (const added of turn.received || []) {
    if (added.acknowledged) continue;
    added.acknowledged = true;
    addChatMessage(botId, 'assistant', `I got your new message too: ${added.text}`, {
      turnId,
      replyToMessageId: added.messageId,
    });
  }
  // The agent reacts to the owner's message, changes the reaction, then removes it.
  if (userMessage && userMessage.role === 'user') {
    const react = (reaction) => {
      if (reaction === null) delete userMessage.reactions;
      else userMessage.reactions = [{ actor: 'assistant', reaction }];
      broadcast({ type: 'refresh' });
    };
    setTimeout(() => react('👍'), 900);
    setTimeout(() => react('🎉'), 2800);
    setTimeout(() => react(null), 4800);
  }
  broadcast({ type: 'activity', items: [] });
  setTurn(turnId, { status: 'succeeded' });
  state.usage.lanes.chat.input += 1200;
  state.usage.lanes.chat.output += 400;
  state.usage.lanes.chat.agentUsd += 0.004;
  addTrustEntry(
    'Reply in chat',
    'chat',
    userMessage.text.slice(0, 80),
    [
      {
        label: 'Answer',
        because: { kind: 'message', text: userMessage.text.slice(0, 80), whole: true },
      },
    ],
  );
  broadcast({ type: 'refresh' });
  return saved;
}

async function playWorkCard(turn, userMessage) {
  const turnId = turn.id;
  const botId = userMessage?.botId ?? null;
  setTurn(turnId, { status: 'running' });
  const task = addTask('Plan the weekend', 'A weekend plan is saved.', [
    'Check the weather',
    'Find two places to visit',
    'Write a short plan',
  ], 'working', botId ? { botId } : {});
  task.messageId = userMessage.id;
  const handoff = addChatMessage(botId, 'assistant', 'On it. I am planning your weekend.', {
    turnId,
    work: { kind: 'task', id: task.id, title: task.title, turnId },
  });
  task.finishMessageId = handoff.id;
  broadcast({ type: 'refresh' });

  const steps = [
    ['Check the weather', 'Checking the weather'],
    ['Find two places to visit', 'Finding places to visit'],
    ['Write a short plan', 'Writing the plan'],
  ];
  for (let i = 0; i < steps.length; i++) {
    if (turn.status === 'cancelled' || task.status === 'cancelled') return;
    task.stepIndex = Math.min(i + 1, steps.length);
    task.now = steps[i][1];
    task.updatedAt = nowIso();
    broadcast({
      type: 'activity',
      items: [
        {
          turnId,
          taskId: task.id,
          ...(botId ? { botId } : {}),
          title: 'Plan the weekend',
          step: steps[i][1],
          site: null,
          since: nowIso(),
          doing: 'tool',
          quietSince: nowIso(),
        },
      ],
    });
    broadcast({ type: 'refresh' });
    await sleep(600);
  }
  task.status = 'done';
  task.stepIndex = steps.length;
  task.result = 'Saturday: museum in the morning, walk by the river at 16:00. Sunday: market and a long lunch.';
  task.now = 'Done.';
  task.updatedAt = nowIso();
  task.closedAt = nowIso();
  const finish = addChatMessage(botId, 'assistant', task.result, {
    turnId,
    work: { kind: 'task', id: task.id, title: task.title, turnId },
    replyToMessageId: userMessage.id,
  });
  task.finishMessageId = finish.id;
  broadcast({ type: 'activity', items: [] });
  setTurn(turnId, { status: 'succeeded' });
  addTrustEntry('Plan the weekend', 'task', 'Plan the weekend', [
    { label: 'Check weather', target: 'weather.example.com', because: { kind: 'message', text: 'Plan the weekend', whole: true }, read: true },
  ]);
  broadcast({ type: 'refresh' });
}

async function playApproval(turn, userMessage) {
  const botId = userMessage?.botId ?? null;
  setTurn(turn.id, { status: 'running' });
  await sleep(150);
  addChatMessage(botId, 'assistant', 'I prepared a reply to Dana. Please check it before I send it.', {
    turnId: turn.id,
    replyToMessageId: userMessage.id,
    approval: {
      id: randomUUID(),
      state: 'pending',
      title: 'Send the reply to Dana',
      app: 'Gmail',
      slug: 'gmail',
      reason: 'unrequested',
      fields: [
        { label: 'To', value: 'dana@example.com' },
        { label: 'Subject', value: 'Re: Thursday meeting' },
      ],
      body: 'Hi Dana,\n\nFriday at 10:00 works for me. I will send an invite.\n\nThanks!',
      decline: 'No, do not send it',
    },
  });
  setTurn(turn.id, { status: 'succeeded' });
  broadcast({ type: 'refresh' });
}

async function playQuestion(turn, userMessage, multiple, withInteraction = true) {
  const botId = userMessage?.botId ?? null;
  setTurn(turn.id, { status: 'running' });
  await sleep(150);
  const options = [
    { id: randomUUID(), label: 'Thursday evening', description: 'After 18:00' },
    { id: randomUUID(), label: 'Friday evening', description: 'After 19:00' },
    { id: randomUUID(), label: 'Saturday lunch', description: 'At 13:00' },
  ];
  const message = addChatMessage(botId, 'assistant', 'When should I book the table for Sam?', {
    turnId: turn.id,
    replyToMessageId: userMessage.id,
    answerChoicesPending: true,
    answerChoices: {
      multiple: Boolean(multiple),
      options,
    },
  });
  if (withInteraction) {
    const interactionId = randomUUID();
    const validUntil = nowIso(60 * 60_000);
    message.interaction = { id: interactionId, status: 'open', validUntil };
    state.interactions.set(interactionId, {
      id: interactionId,
      messageId: message.id,
      botId,
      options,
      multiple: Boolean(multiple),
      status: 'open',
      validUntil,
    });
  }
  setTurn(turn.id, { status: 'succeeded' });
  broadcast({ type: 'refresh' });
}

async function playSignIn(turn, userMessage) {
  const botId = userMessage?.botId ?? null;
  setTurn(turn.id, { status: 'running' });
  await sleep(150);
  const base = (process.env.MOCK_PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
  addChatMessage(botId, 'assistant', `Sign in to Gmail so I can read your inbox:\n[Sign in to Gmail](<${base}/mock-signin/gmail>)`, {
    turnId: turn.id,
    replyToMessageId: userMessage.id,
  });
  setTurn(turn.id, { status: 'succeeded' });
  broadcast({ type: 'refresh' });
}

async function playError(turn, userMessage) {
  const botId = userMessage?.botId ?? null;
  setTurn(turn.id, { status: 'running' });
  await sleep(150);
  addChatMessage(botId, 'assistant', 'I could not finish this time. The calendar service did not answer.', {
    turnId: turn.id,
    retryable: true,
    replyToMessageId: userMessage.id,
  });
  setTurn(turn.id, { status: 'failed', error: 'The calendar service did not answer.' });
  broadcast({ type: 'refresh' });
}

async function playRichCard(turn, userMessage) {
  const botId = userMessage?.botId ?? null;
  setTurn(turn.id, { status: 'running' });
  await sleep(150);
  addChatMessage(botId, 'assistant', 'Here are the two options I found for Saturday.', {
    turnId: turn.id,
    replyToMessageId: userMessage.id,
    presentation: {
      version: 1,
      type: 'compare',
      title: 'Saturday options',
      caption: 'Two good choices near you.',
      asOf: 'Today',
      sources: [{ label: 'City guide', url: 'https://example.com/guide' }],
      verdict: 'The river walk is the better pick for a sunny day.',
      winner: 0,
      columns: ['River walk', { label: 'City museum', sub: '€12 entry' }],
      rows: [
        { label: 'Time needed', values: ['2 hours', '3 hours'] },
        { label: 'Cost', values: ['Free', '€12'], best: 0, amounts: [0, 12] },
      ],
    },
  });
  setTurn(turn.id, { status: 'succeeded' });
  broadcast({ type: 'refresh' });
}

async function playPassCard(turn, userMessage) {
  const botId = userMessage?.botId ?? null;
  setTurn(turn.id, { status: 'running' });
  await sleep(120);
  const target = [...state.bots].reverse().find((bot) => bot.id && bot.id !== botId);
  if (!target) {
    addChatMessage(botId, 'assistant', 'Create another chat first, then I can send work to it.', {
      turnId: turn.id,
      replyToMessageId: userMessage.id,
    });
    setTurn(turn.id, { status: 'succeeded' });
    broadcast({ type: 'refresh' });
    return;
  }
  addChatMessage(botId, 'assistant', `Here is a note for ${target.name}.`, {
    turnId: turn.id,
    replyToMessageId: userMessage.id,
    presentation: {
      version: 1,
      type: 'pass',
      title: `For ${target.name}`,
      sources: [],
      botId: target.id,
      body: 'Find a hotel near the station and compare three options.',
    },
  });
  setTurn(turn.id, { status: 'succeeded' });
  broadcast({ type: 'refresh' });
}

async function playReplyToApproval(turn, userMessage, payload) {
  const botId = userMessage?.botId ?? null;
  // The owner answered an approval or a question.
  const answered = payload.approvalAnswer
    ? payload.approvalAnswer.approved
      ? 'Done. I sent the reply to Dana.'
      : 'Okay, I did not send it.'
    : `Got it. You chose: ${userMessage.text.replace(/\n/g, ', ')}.`;
  setTurn(turn.id, { status: 'running' });
  await sleep(100);
  const reply = addChatMessage(botId, 'assistant', answered, { turnId: turn.id });
  const chatMessages = botId ? botMessagesFor(botId) : state.messages;
  if (payload.approvalAnswer) {
    const target = [...chatMessages]
      .reverse()
      .find((m) => m.approval && m.approval.id === payload.approvalAnswer.approvalId);
    if (target) {
      target.approval.state = payload.approvalAnswer.approved ? 'done' : 'declined';
    }
    addTrustEntry('Send the reply to Dana', 'chat', 'You approved it', [
      { label: 'Send email', target: 'dana@example.com', because: { kind: 'approved' } },
    ]);
  } else {
    const target = [...chatMessages]
      .reverse()
      .find((m) => m.answerChoices && m.id === payload.replyToMessageId);
    if (target) {
      target.answerChoicesPending = false;
      target.choiceAnswer = { choiceIds: payload.questionAnswer?.choiceIds ?? [], text: userMessage.text };
    }
  }
  void reply;
  setTurn(turn.id, { status: 'succeeded' });
  broadcast({ type: 'refresh' });
}

// Opens the agent's browser handoff: a card in the chat and a live picture
// with the owner's control (TASK-18C B).
async function playBrowserHandoff(turn, userMessage) {
  const turnId = turn.id;
  const botId = userMessage?.botId ?? null;
  setTurn(turnId, { status: 'running' });
  state.currentBrowser = null;
  activeActivity.delete(turn.id);
  await sleep(120);
  const task = addTask(
    'Order the refill from the pharmacy',
    'The refill order is placed.',
    ['Open the pharmacy site', 'Wait for your sign-in'],
    'needs_you',
    { ...(botId ? { botId } : {}), browserHandoff: true },
  );
  task.messageId = userMessage.id;
  const handoffMessage = addChatMessage(
    botId,
    'assistant',
    'This page needs your sign-in. Tap the card to open the browser, take control and sign in, then tap Done.',
    { turnId, replyToMessageId: userMessage.id },
  );
  state.browserHandoff = {
    turnId,
    messageId: handoffMessage.id,
    taskId: task.id,
    browserId: 'mock-browser',
    openedAt: nowIso(),
    closed: false,
    frames: 0,
    views: new Set(),
    savableHost: 'example.com',
    loginSaved: false,
    navigation: [],
  };
  state.browserInputs = [];
  state.browserAcked = 0;
  turn.handoffMessageId = handoffMessage.id;
  setTurn(turnId, { status: 'waiting', handoffMessageId: handoffMessage.id });
  broadcast({ type: 'refresh' });
}

// My Agent uses the browser alone: the round button shows green and the page
// streams one picture per second.
async function playBrowserUsing(turn, userMessage) {
  const botId = userMessage?.botId ?? null;
  setTurn(turn.id, { status: 'running' });
  state.browserHandoff = null;
  state.currentBrowser = {
    browserId: 'mock-browser',
    title: 'Example page',
    status: 'running',
    lastActivityAt: nowIso(),
  };
  activeActivity.set(turn.id, {
    turnId: turn.id,
    taskId: null,
    title: 'Reading example.com',
    step: 'Reading the page',
    site: 'example.com',
    since: nowIso(),
    doing: 'tool',
    quietSince: nowIso(),
    tool: 'browser',
  });
  broadcast({ type: 'activity', items: [...activeActivity.values()] });
  broadcast({ type: 'refresh' });
  await sleep(120);
  addChatMessage(
    botId,
    'assistant',
    'I am reading the example page in the browser. Open the round browser button to look at it.',
    { turnId: turn.id, replyToMessageId: userMessage.id },
  );
  setTurn(turn.id, { status: 'succeeded' });
  broadcast({ type: 'refresh' });
}

// A background job runs for 60 seconds by default, in main chat or a bot chat.
const BACKGROUND_JOB_MS = Math.max(100, Number(process.env.MOCK_BACKGROUND_JOB_MS || 60_000));

function startBackgroundJob(botId, title) {
  const steps = ['Starting the job', 'Doing the work', 'Finishing up'];
  const task = addTask(title, 'The background job is finished.', steps, 'working', {
    work: 'background',
    ...(botId ? { botId } : {}),
  });
  const bgTurn = addTurn('task', botId);
  bgTurn.background = true;
  setTurn(bgTurn.id, { status: 'running' });
  task.turnId = bgTurn.id;
  task.stepIndex = 1;
  task.now = 'Doing the work';
  task.updatedAt = nowIso();
  if (botId) {
    const bot = state.bots.find((entry) => entry.id === botId);
    if (bot) bot.status = 'working';
  }
  const showActivity = () => {
    activeActivity.set(bgTurn.id, {
      turnId: bgTurn.id,
      taskId: task.id,
      ...(botId ? { botId } : {}),
      title,
      step: task.now,
      site: null,
      since: nowIso(),
      doing: 'tool',
      quietSince: nowIso(),
      background: true,
    });
    broadcast({ type: 'activity', items: [...activeActivity.values()] });
  };
  showActivity();
  broadcast({ type: 'refresh' });
  const startedAt = Date.now();
  const tick = setInterval(() => {
    if (task.status !== 'working') {
      clearInterval(tick);
      return;
    }
    const elapsed = Date.now() - startedAt;
    const index = Math.min(steps.length - 1, Math.floor((elapsed / BACKGROUND_JOB_MS) * steps.length));
    const nextNow = steps[index];
    if (nextNow !== task.now) {
      task.now = nextNow;
      task.stepIndex = Math.min(steps.length, index + 1);
      task.updatedAt = nowIso();
      showActivity();
      broadcast({ type: 'refresh' });
    }
  }, 1000);
  setTimeout(() => {
    clearInterval(tick);
    if (task.status !== 'working') return;
    task.status = 'done';
    task.result = `Finished: ${title}`;
    task.now = 'Done.';
    task.stepIndex = steps.length;
    task.closedAt = nowIso();
    task.updatedAt = nowIso();
    bgTurn.status = 'succeeded';
    bgTurn.finishedAt = nowIso();
    activeActivity.delete(bgTurn.id);
    if (botId) {
      const bot = state.bots.find((entry) => entry.id === botId);
      const stillBusy =
        Boolean(bot) &&
        state.turns.some(
          (entry) => entry.botId === botId && (entry.status === 'running' || entry.status === 'queued') && entry.id !== bgTurn.id,
        );
      if (bot && !stillBusy) bot.status = 'idle';
    }
    broadcast({ type: 'activity', items: [...activeActivity.values()] });
    broadcast({ type: 'refresh' });
  }, BACKGROUND_JOB_MS);
  return task;
}

function scheduleScenario(turn, userMessage, payload, text) {
  // Starts the scenario in the background.
  (async () => {
    try {
      if (text.includes('no model')) return;
      if (/background job|background task|long job/i.test(text)) {
        startBackgroundJob(userMessage?.botId ?? null, 'Background job');
        await playStreamReply(turn, userMessage, {
          delay: 15,
          botId: userMessage?.botId ?? undefined,
          text: 'I started the background job. I will tell you when it is done.',
        });
        return;
      }
      if (/drop/i.test(text)) {
        await playStreamReply(turn, userMessage, { dropAfter: 20, delay: 30, botId: userMessage?.botId ?? undefined });
      } else if (/slow/i.test(text)) {
        await playStreamReply(turn, userMessage, {
          delay: 25,
          slowTool: true,
          botId: userMessage?.botId ?? undefined,
          firstStep: /mail|email/i.test(text) ? 'Reading your mail' : undefined,
        });
      } else if (/approve/i.test(text) && !payload.approvalAnswer) {
        await playApproval(turn, userMessage);
      } else if (/^pass\b/i.test(text) || /\bpass\b/i.test(text)) {
        await playPassCard(turn, userMessage);
      } else if (/question plain/i.test(text)) {
        await playQuestion(turn, userMessage, false, false);
      } else if (/question/i.test(text)) {
        await playQuestion(turn, userMessage, /multiple/i.test(text), true);
      } else if (/\bbrowse\b|\breading the page\b/i.test(text)) {
        await playBrowserUsing(turn, userMessage);
      } else if (/\bbrowser\b|\bhandoff\b/i.test(text)) {
        await playBrowserHandoff(turn, userMessage);
      } else if (/signin|sign in|connect/i.test(text)) {
        await playSignIn(turn, userMessage);
      } else if (/^error\b/i.test(text) || /\berror\b/i.test(text)) {
        await playError(turn, userMessage);
      } else if (/card|compare/i.test(text)) {
        await playRichCard(turn, userMessage);
      } else if (/work|goal|plan/i.test(text)) {
        await playWorkCard(turn, userMessage);
      } else if (/mail|email/i.test(text)) {
        await playStreamReply(turn, userMessage, {
          delay: 25,
          botId: userMessage?.botId ?? undefined,
          firstStep: 'Reading your mail',
        });
      } else if (/search|web/i.test(text)) {
        await playStreamReply(turn, userMessage, {
          delay: 25,
          botId: userMessage?.botId ?? undefined,
          firstStep: 'Searching the web',
          slowTool: true,
        });
      } else {
        await playStreamReply(turn, userMessage, { delay: 25, botId: userMessage?.botId ?? undefined });
      }
    } catch (error) {
      console.error('Scenario failed:', error);
      setTurn(turn.id, { status: 'failed', error: 'Mock scenario failed.' });
      broadcast({ type: 'refresh' });
    }
  })();
}

// ---------------------------------------------------------------------------
// API handlers
// ---------------------------------------------------------------------------

function statePayload() {
  // Last 10 messages come from /api/state; older ones are fetched with
  // GET /api/messages?before=...
  const visible = state.messages.slice(-10);
  const hasEarlierMessages = state.messages.length > visible.length;
  return {
    eventRevision: String(Date.now()),
    ...(OWNER_NAME ? { ownerName: OWNER_NAME } : {}),
    threadId: state.threadId,
    hasEarlierMessages,
    messages: visible,
    turns: state.turns.slice(-40),
    tasks: state.tasks,
    bots: state.bots,
    activity: [...activeActivity.values()],
    configuration: {
      provider: 'openai',
      model: 'openai/gpt-5-mini',
      llmReady: state.models.selection !== null,
      modelReconnect: false,
      integrationsReady: true,
      conversationResetEnabled: true,
      speechReady: state.speechReady,
    },
  };
}

const activeActivity = new Map(); // turnId -> Activity (mirror of SSE activity)

function setActiveActivity(items) {
  activeActivity.clear();
  for (const item of items) activeActivity.set(item.turnId, item);
}

async function handleMessage(req, res, client) {
  const payload = await readJson(req);
  if (typeof payload.text !== 'string' || !payload.clientMessageId || !payload.threadId) {
    return sendError(res, 400, 'A message needs text, clientMessageId and threadId.');
  }
  if (payload.text.includes('no model')) {
    return sendError(res, 503, 'No model is connected. Open Model to sign in or add a key.');
  }
  // Idempotent: the same clientMessageId returns the first response.
  if (state.processed.has(payload.clientMessageId)) {
    return sendJson(res, 200, state.processed.get(payload.clientMessageId));
  }
  const botId = typeof payload.botId === 'string' && payload.botId ? payload.botId : null;
  if (botId && !state.bots.some((bot) => bot.id === botId)) {
    return sendError(res, 404, 'This chat was not found.');
  }
  const chatMessages = botId ? botMessagesFor(botId) : state.messages;
  const attachments = [];
  if (Array.isArray(payload.attachmentIds)) {
    for (const id of payload.attachmentIds) {
      const entry = state.artifacts.find((row) => row.artifact.id === id);
      if (entry) attachments.push(entry.artifact);
    }
  }
  const reply = payload.replyToMessageId
    ? chatMessages.find((message) => message.id === payload.replyToMessageId)
    : null;
  const isDecision = Boolean(payload.approvalAnswer || payload.questionAnswer);
  const userMessage = addChatMessage(botId, 'user', payload.text, {
    turnId: null,
    attachments,
    replyToMessageId: payload.replyToMessageId ?? null,
    replyTo: reply
      ? { id: reply.id, role: reply.role, text: reply.text, isQuote: true }
      : null,
    ...(payload.questionAnswer ? { cardAnswer: true } : {}),
    ...(payload.approvalAnswer ? { cardAnswer: true } : {}),
  });
  // A message sent while a turn runs in this chat is added to that turn.
  const activeTurn = state.turns.find(
    (entry) =>
      (entry.botId ?? null) === botId &&
      entry.status === 'running' &&
      entry.source === 'user' &&
      !isDecision &&
      !chatMessages.some(
        (message) =>
          message.turnId === entry.id &&
          (message.approval || message.answerChoices || message.presentation || message.work),
      ),
  );
  if (activeTurn) {
    userMessage.turnId = activeTurn.id;
    activeTurn.received = [...(activeTurn.received || []), { messageId: userMessage.id, text: payload.text }];
    const response = {
      threadId: state.threadId,
      turnId: activeTurn.id,
      messageId: userMessage.id,
      messageText: payload.text,
    };
    state.processed.set(payload.clientMessageId, response);
    broadcast({ type: 'refresh' });
    return sendJson(res, 200, response);
  }
  const turn = addTurn('user', botId);
  userMessage.turnId = turn.id;
  if (botId) {
    const bot = state.bots.find((entry) => entry.id === botId);
    if (bot) bot.status = 'working';
  }
  const response = {
    threadId: state.threadId,
    turnId: turn.id,
    messageId: userMessage.id,
    messageText: payload.text,
  };
  state.processed.set(payload.clientMessageId, response);
  if (isDecision) {
    // Attach the owner's answer to the original card message.
    const target = chatMessages.find((message) => message.id === payload.replyToMessageId);
    if (target?.approval) {
      target.approval.state = payload.approvalAnswer.approved ? 'working' : 'declined';
    }
    if (target?.answerChoices) {
      target.answerChoicesPending = false;
      target.choiceAnswer = { choiceIds: payload.questionAnswer?.choiceIds ?? [], text: payload.text };
    }
  }
  broadcast({ type: 'refresh' });
  // A short delay so the owner sees the card state change before the reply.
  setTimeout(() => {
    if (turn.status === 'cancelled') return;
    if (isDecision) {
      (async () => {
        try {
          await playReplyToApproval(turn, userMessage, payload);
        } catch (error) {
          console.error('Decision scenario failed:', error);
        }
      })();
    } else {
      scheduleScenario(turn, userMessage, payload, payload.text);
    }
  }, 150);
  return sendJson(res, 200, response);
}

async function handleAudio(req, res, client) {
  const body = await readBody(req);
  const parts = parseMultipart(body, req.headers['content-type']);
  if (!parts || parts.length !== 2 || parts[0].name !== 'message' || parts[1].name !== 'file') {
    return sendError(res, 400, 'Send exactly two parts, in this order: message, then file.');
  }
  let payload;
  try {
    payload = JSON.parse(parts[0].data.toString('utf8'));
  } catch {
    return sendError(res, 400, 'The message part is not valid JSON.');
  }
  const file = parts[1];
  if (!file.type || !file.type.startsWith('audio/')) {
    return sendError(res, 415, 'The file must be an audio recording.');
  }
  if (file.data.length > 25 * 1024 * 1024) {
    return sendError(res, 413, 'The recording is larger than 25 MB.');
  }
  const artifact = saveArtifact(file.filename || 'voice-message.m4a', file.type, file.data);
  const botId = typeof payload.botId === 'string' && payload.botId ? payload.botId : null;
  if (botId && !state.bots.some((bot) => bot.id === botId)) {
    return sendError(res, 404, 'This chat was not found.');
  }
  const response = {
    threadId: state.threadId,
    turnId: '',
    messageId: '',
    messageText: payload.text || '',
    audioCaption: 'Voice message',
  };
  const userMessage = addChatMessage(botId, 'user', payload.text || '', {
    attachments: [artifact],
    audioCaption: 'Voice message',
  });
  const turn = addTurn('user', botId);
  userMessage.turnId = turn.id;
  if (botId) {
    const bot = state.bots.find((entry) => entry.id === botId);
    if (bot) bot.status = 'working';
  }
  response.turnId = turn.id;
  response.messageId = userMessage.id;
  if (payload.clientMessageId) state.processed.set(payload.clientMessageId, response);
  broadcast({ type: 'refresh' });
  scheduleScenario(
    turn,
    userMessage,
    payload,
    payload.text ? payload.text : 'transcribed voice message',
  );
  return sendJson(res, 200, response);
}

function saveArtifact(name, mimeType, buffer) {
  const contentId = randomUUID();
  state.artifactFiles.set(contentId, { buffer, mimeType, name });
  const artifact = {
    id: randomUUID(),
    name,
    mimeType,
    size: buffer.length,
    url: `/api/artifacts/${contentId}/content`,
  };
  state.artifactStore.set(artifact.id, {
    artifact,
    buffer,
    mimeType,
    name,
    createdAt: nowIso(),
    groupId: null,
    version: null,
    title: artifactTypeTitle(name),
    type: loggedArtifactType(mimeType, name),
    deleted: false,
  });
  return artifact;
}

function artifactTypeTitle(name) {
  return String(name || 'file').replace(/\.[a-z0-9]{1,10}$/i, '') || String(name || 'file');
}

function artifactViewRecord(record) {
  return {
    ...record.artifact,
    id: record.artifact.id,
    name: record.name,
    mimeType: record.mimeType,
    size: record.buffer.length,
    url: record.artifact.url,
    ...(record.groupId
      ? {
          version: {
            id: record.groupId,
            version: record.version ?? 1,
            title: record.title || record.name,
            type: record.type || loggedArtifactType(record.mimeType, record.name),
          },
        }
      : {}),
  };
}

function loggedArtifactType(mimeType, name) {
  const type = mimeType.toLowerCase();
  if (type.startsWith('image/')) return 'images';
  if (type.includes('presentation')) return 'slides';
  if (type.includes('csv') || type.includes('spreadsheet') || type.includes('excel')) return 'data';
  if (type.includes('pdf') || type.includes('word') || type.startsWith('text/') || /\.(md|txt|docx?)$/i.test(name)) return 'docs';
  return 'files';
}

async function handleUpload(req, res) {
  const body = await readBody(req);
  const parts = parseMultipart(body, req.headers['content-type']);
  if (!parts || parts.length !== 1 || parts[0].name !== 'file') {
    return sendError(res, 400, 'Send one file part named "file".');
  }
  const file = parts[0];
  const artifact = saveArtifact(file.filename || 'upload.bin', file.type || 'application/octet-stream', file.data);
  // Also add it to the library so it can be found there.
  state.artifacts.unshift({
    id: randomUUID(),
    title: artifact.name,
    type: loggedArtifactType(artifact.mimeType, artifact.name),
    version: 1,
    createdAt: nowIso(),
    artifact,
  });
  broadcast({ type: 'refresh' });
  return sendJson(res, 200, artifact);
}

function filterCatalog(query, categories) {
  const catalog = [];
  const base = [
    ['gmail', 'Gmail', 'Find email and stay on top of replies.', ['Email']],
    ['googlecalendar', 'Google Calendar', 'Plan your time and follow meeting changes.', ['Calendar']],
    ['googledrive', 'Google Drive', 'Find files and keep documents within reach.', ['Files']],
    ['googlesheets', 'Google Sheets', 'Read and update your spreadsheets.', ['Data']],
    ['googledocs', 'Google Docs', 'Work with your notes and documents.', ['Docs']],
    ['slack', 'Slack', 'Find conversations and keep up with your team.', ['Chat']],
    ['notion', 'Notion', 'Find and work with your pages and databases.', ['Docs']],
    ['linear', 'Linear', 'Find and work with your projects and issues.', ['Projects']],
    ['n8n', 'n8n', 'Build, test and run your workflows and agents.', ['Automation']],
  ];
  for (const [slug, name, description, cats] of base) {
    catalog.push({ slug, name, description, categories: cats, logoUrl: `/api/apps/${slug}/logo` });
  }
  // 838 apps in total, like the real server.
  const words = ['Calendar', 'Mail', 'Notes', 'Tasks', 'Chat', 'Docs', 'Data', 'Crm', 'Billing', 'Social', 'Music', 'Maps'];
  for (let i = catalog.length; i < 838; i++) {
    const word = words[i % words.length];
    catalog.push({
      slug: `app-${i + 1}`,
      name: `${word} Helper ${i + 1}`,
      description: `Connect ${word} Helper ${i + 1} to let My Agent work with it.`,
      categories: [word],
    });
  }
  return catalog;
}

const appCatalog = filterCatalog();

const genericAppIconCache = { png: null };
function mockGenericIconPng() {
  if (!genericAppIconCache.png) {
    const buf = makeCanvas();
    fillCircle(buf, 32, 32, 27, rgba('#566943'));
    fillCircle(buf, 32, 32, 12, rgba('#F7F6F1'));
    genericAppIconCache.png = encodePng(64, 64, buf);
  }
  return genericAppIconCache.png;
}

function mockHash(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function sendAppIcon(res, png) {
  res.writeHead(200, {
    'Content-Type': 'image/png',
    'Content-Length': png.length,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'private, max-age=300',
  });
  return res.end(png);
}

function mockAttempt() {
  return randomBytes(32).toString('base64url');
}

function mockDiscoveryPayload(proposal) {
  const oauthStatus = proposal.oauthStatus === 'completing' ? 'pending' : (proposal.oauthStatus ?? null);
  const firstPath = proposal.paths[0];
  const callbackUrl =
    firstPath &&
    firstPath.kind !== 'cli' &&
    firstPath.auth === 'oauth' &&
    (firstPath.kind === 'mcp' || firstPath.clientIdRequired)
      ? 'http://localhost/api/apps/callback'
      : undefined;
  return {
    service: proposal.service,
    name: proposal.name,
    catalogApp: Boolean(proposal.catalogApp),
    ...(proposal.hints ? { hints: proposal.hints } : {}),
    ...(proposal.credentialLabels ? { credentialLabels: proposal.credentialLabels } : {}),
    ...(proposal.needsAddress
      ? { needsAddress: true, ...(proposal.localAddress ? { localAddress: proposal.localAddress } : {}) }
      : {}),
    oauthStatus,
    ...(proposal.oauthError ? { oauthError: proposal.oauthError } : {}),
    ...(proposal.authorizationUrl ? { authorizationUrl: proposal.authorizationUrl } : {}),
    ...(proposal.attempt ? { attempt: proposal.attempt } : {}),
    ...(callbackUrl ? { callbackUrl } : {}),
    ...(proposal.setupUrl ? { setupUrl: proposal.setupUrl } : {}),
    ...(proposal.setupText ? { setupText: proposal.setupText } : {}),
    paths: proposal.paths.map((path) => ({
      kind: path.kind,
      endpoint: path.endpoint,
      auth: path.auth,
      ...(path.scope ? { scope: path.scope } : {}),
      ...(path.clientIdRequired ? { clientIdRequired: true } : {}),
    })),
  };
}

function mockSaveMcpConnection(proposal, accountName) {
  const service = proposal.service;
  state.mcpServers.set(service, { name: proposal.name });
  const existing = state.connections.find((item) => item.slug === service && item.status === 'connected');
  if (existing) {
    existing.name = proposal.name;
    existing.accountName = accountName;
  } else {
    state.connections.push({
      slug: service,
      name: proposal.name,
      description: 'Custom MCP server.',
      status: 'connected',
      connectionId: `conn-${service}`,
      accountName,
      triggersEnabled: false,
      supportsTriggers: false,
      canRename: true,
    });
  }
  broadcast({ type: 'refresh' });
}

function mockMcpEndpoint(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Enter a valid server URL, such as https://example.com/mcp.' };
  }
  const value = raw.trim();
  if (!value || value.length > 2048 || /\s/.test(value)) {
    return { ok: false, error: 'Enter a valid server URL, such as https://example.com/mcp.' };
  }
  if (/[?#]/.test(value)) {
    return { ok: false, error: 'Use a public HTTPS server address without a query or fragment.' };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) && !/^https?:\/\//i.test(value)) {
    return { ok: false, error: 'Use a public HTTPS server address without a query or fragment.' };
  }
  const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: 'Enter a valid server URL, such as https://example.com/mcp.' };
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    return { ok: false, error: 'Enter a valid server URL, such as https://example.com/mcp.' };
  }
  if (parsed.search || parsed.hash) {
    return { ok: false, error: 'Use a public HTTPS server address without a query or fragment.' };
  }
  const host = parsed.hostname.toLowerCase();
  const local =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    !host.includes('.');
  if (parsed.protocol === 'http:' && !local) {
    return { ok: false, error: 'Use a public HTTPS server address without a query or fragment.' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Enter a valid server URL, such as https://example.com/mcp.' };
  }
  const pathPart = parsed.pathname.replace(/\/+$/, '');
  return { ok: true, endpoint: `${parsed.protocol}//${parsed.host}${pathPart}` };
}

function promoteConnections() {
  const now = Date.now();
  for (const [slug, readyAt] of state.connecting) {
    if (now >= readyAt) {
      state.connecting.delete(slug);
      const existing = state.connections.find((c) => c.slug === slug);
      const info = appCatalog.find((app) => app.slug === slug);
      if (existing) {
        existing.status = 'connected';
        existing.connectionId = existing.connectionId || `conn-${slug}-${Math.floor(Math.random() * 1000)}`;
        existing.accountId = existing.accountId || `acct-${slug}`;
        existing.accountName = existing.accountName || 'owner@example.com';
        existing.triggersEnabled = true;
      } else if (info) {
        state.connections.push({
          slug,
          name: info.name,
          description: info.description,
          categories: info.categories,
          status: 'connected',
          connectionId: `conn-${slug}-${Math.floor(Math.random() * 1000)}`,
          accountId: `acct-${slug}`,
          accountName: 'owner@example.com',
          triggersEnabled: true,
        });
      }
      for (const setup of state.pendingSetups.values()) {
        if (setup.slug === slug) setup.completed = true;
      }
      broadcast({ type: 'refresh' });
    }
  }
}

function scheduleDetail(id) {
  return state.schedules.find((row) => row.id === id);
}

function appendRun(schedule, status = 'succeeded') {
  const runId = randomUUID();
  const turnId = randomUUID();
  const message = addMessage('assistant', `“${schedule.title}” ran and here is the result.`, {
    turnId,
    presentation: {
      version: 1,
      type: 'facts',
      title: schedule.title,
      caption: 'Ran now from the Goals screen.',
      sources: [],
      status: { label: status === 'succeeded' ? 'Done' : 'Failed', tone: status === 'succeeded' ? 'done' : 'failed' },
      items: [{ label: 'Result', value: status === 'succeeded' ? 'All good.' : 'The run failed.' }],
    },
  });
  const run = {
    id: runId,
    scheduleId: schedule.id,
    title: schedule.title,
    turnId,
    scheduledFor: nowIso(),
    timeZone: schedule.timeZone,
    createdAt: nowIso(),
    status,
    error: status === 'failed' ? 'The run failed.' : null,
    observation: null,
    messageId: message.id,
    messagePreview: message.text,
    messageText: message.text,
    attachmentMessageId: null,
    costUsd: 0.004,
  };
  state.scheduleRuns.unshift(run);
  schedule.lastRun = run;
  schedule.nextRun = schedule.kind === 'recurring' ? nowIso(24 * 3600_000) : null;
  state.usage.lanes.schedule.agentUsd += 0.004;
  addTrustEntry(schedule.title, 'schedule', schedule.prompt, [
    { label: 'Run schedule', because: { kind: 'schedule', text: schedule.prompt } },
  ], 0.004);
  return run;
}

// ---------------------------------------------------------------------------
// My apps (the miniapps service under /my-apps)
// ---------------------------------------------------------------------------

const SHOPPING_APP_ID = 'aaaa0000-1111-4111-8111-111111111111';
const PLANNER_APP_ID = 'aaaa0000-2222-4111-8111-111111111112';
const NOTES_APP_ID = 'aaaa0000-3333-4111-8111-111111111113';
const DELETED_APP_ID = 'aaaa0000-4444-4111-8111-111111111114';
const SHOPPING_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Shopping list</title>
<style>
*{box-sizing:border-box}
body{margin:0;font-family:var(--font,system-ui,sans-serif);background:var(--bg,#F7F6F1);color:var(--ink,#252821);padding:16px 16px 96px;min-height:100vh}
h1{font-size:22px;margin:0 0 12px}
form{display:flex;gap:8px;margin-bottom:16px}
input{flex:1;min-height:48px;font-size:16px;border:1px solid var(--line,#DEDFD5);background:var(--surface,#FDFCF8);color:var(--ink,#252821);border-radius:12px;padding:0 12px;font-family:inherit}
button{min-height:48px;min-width:48px;border-radius:12px;border:1px solid var(--line,#DEDFD5);background:var(--surface,#FDFCF8);color:var(--ink,#252821);font-size:16px;font-family:inherit;padding:0 12px}
button.primary{background:var(--accent,#566943);border-color:var(--accent,#566943);color:var(--on-accent,#FFFFFF)}
ul{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
li{display:flex;align-items:center;gap:8px;background:var(--surface,#FDFCF8);border:1px solid var(--line,#DEDFD5);border-radius:12px;padding:4px 8px;min-height:56px}
li.done .name{text-decoration:line-through;color:var(--muted,#62665C)}
.name{flex:1;word-break:break-word;font-size:16px}
.check{width:48px;height:48px;border-radius:24px;display:flex;align-items:center;justify-content:center;background:transparent;font-size:20px}
.done .check{background:var(--accent,#566943);border-color:var(--accent,#566943);color:var(--on-accent,#FFFFFF)}
.empty{color:var(--muted,#62665C);text-align:center;padding:32px 8px;font-size:16px}
.meta{font-size:12px;color:var(--muted,#62665C);margin-top:8px}
.error{color:var(--danger,#9C3427);font-size:14px;min-height:20px;margin-bottom:8px}
</style></head>
<body>
<h1 id="title">Shopping list</h1>
<form id="addForm"><input id="nameInput" type="text" dir="auto" placeholder="Add an item" aria-label="New item"><button class="primary" type="submit">Add</button></form>
<div id="error" class="error" role="alert"></div>
<ul id="list" aria-label="Shopping items"></ul>
<div id="empty" class="empty" hidden>Your list is empty. Add the first item above.</div>
<div id="meta" class="meta"></div>
<script>
(function(){
  var listEl=document.getElementById('list'); var emptyEl=document.getElementById('empty'); var errorEl=document.getElementById('error'); var form=document.getElementById('addForm'); var input=document.getElementById('nameInput'); var metaEl=document.getElementById('meta'); var titleEl=document.getElementById('title');
  function setError(t){errorEl.textContent=t||'';}
  function render(items){ listEl.replaceChildren(); if(!items.length){emptyEl.hidden=false;return;} emptyEl.hidden=true;
    for(var i=0;i<items.length;i++){ (function(item){ var li=document.createElement('li'); li.className=item.done?'done':'';
      var check=document.createElement('button'); check.type='button'; check.className='check'; check.setAttribute('aria-label', item.done?'Mark as not done':'Mark as done'); check.textContent=item.done?'\u2713':''; check.addEventListener('click',function(){ window.myApp.update(item.id,{done:!item.done}).then(load).catch(function(e){setError(e.message);}); });
      var name=document.createElement('span'); name.className='name'; name.setAttribute('dir','auto'); name.textContent=String(item.name==null?'':item.name);
      var del=document.createElement('button'); del.type='button'; del.setAttribute('aria-label','Remove '+String(item.name||'')); del.textContent='\u2715'; del.addEventListener('click',function(){ window.myApp.remove(item.id).then(load).catch(function(e){setError(e.message);}); });
      li.appendChild(check); li.appendChild(name); li.appendChild(del); listEl.appendChild(li); })(items[i]); }
  }
  function load(){ return window.myApp.items('shopping').then(render).catch(function(e){ setError(e.message); }); }
  form.addEventListener('submit',function(e){ e.preventDefault(); var name=input.value.trim(); if(!name) return; setError(''); input.value=''; window.myApp.add('shopping',{name:name,done:false}).then(load).catch(function(err){ setError(err.message); input.value=name; }); });
  window.myApp.onChange(load);
  if (window.myApp.info) { window.myApp.info().then(function(info){ titleEl.textContent=info.name||'Shopping list'; metaEl.textContent=info.refreshedAt?('Updated '+new Date(info.refreshedAt).toLocaleString()):''; }).catch(function(){}); }
  load();
})();
</script></body></html>`;

const myApps = {
  revision: 1,
  layoutRevision: 1,
  layout: { tabs: ['feed', 'todo', 'goals', 'library', 'ideas'], hidden: [] },
  apps: [
    {
      id: SHOPPING_APP_ID,
      name: 'Shopping list',
      icon: '🛒',
      description: 'Things to buy, shared with My Agent.',
      html: SHOPPING_HTML,
      previousHtml: null,
      version: 1,
      createdAt: nowIso(),
      // One second ahead so the seeded list order stays stable (Shopping list first).
      updatedAt: nowIso(1000),
      appears: null,
      actions: [
        { id: 'tidy', label: 'Tidy the list', prompt: 'Show me the shopping list and suggest what to buy next.' },
      ],
      refreshedAt: null,
      lastChange: 'created',
    },
    {
      id: PLANNER_APP_ID,
      name: 'Week planner',
      icon: '🗓️',
      description: 'Plan the week, updated from chat.',
      html: '<!doctype html><html><body><h1>Week planner</h1><p>Updated from the chat.</p></body></html>',
      previousHtml: null,
      version: 2,
      createdAt: nowIso(-3600_000),
      updatedAt: nowIso(),
      appears: null,
      actions: [],
      refreshedAt: null,
      lastChange: 'updated',
    },
    {
      id: NOTES_APP_ID,
      name: 'Notes',
      icon: '📝',
      description: 'Small notes made without a link.',
      html: '<!doctype html><html><body><h1>Notes</h1><ul><li>Milk</li></ul></body></html>',
      previousHtml: null,
      version: 1,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      appears: null,
      actions: [],
      refreshedAt: null,
      lastChange: 'created',
    },
  ],
  items: new Map(),
  reminders: [],
  pictures: new Map(),
  waiters: new Set(),
  todoSettings: { dailyAt: '09:00' },
  media: {
    revision: 1,
    key: null,
    keyMeta: { checkedAt: null, limit: null, remaining: null },
    settings: {
      defaultPictureModel: 'meta/muse-image-2',
      defaultVideoModel: 'meta/muse-video-2',
      dailyLimitUsd: 5,
      monthlyLimitUsd: 50,
      spentToday: 0.33,
      spentThisMonth: 2.1,
    },
    uploads: new Map(),
    jobs: [],
    files: new Map(),
    jobSeq: 0,
  },
};

// Chat messages for app cards: one app with a link, one deleted link,
// one updated app and one new app without a link.
if (!EMPTY) {
  const origin = `http://localhost:${PORT}`;
  const t0 = Date.now();
  state.messages.push(
    {
      id: 'aaaa0000-5555-4111-8111-111111111115',
      role: 'user',
      text: 'Make me a shopping list app.',
      turnId: 'seed-app-turn-1',
      createdAt: new Date(t0 - 5000).toISOString(),
      attachments: [],
    },
    {
      id: 'aaaa0000-5555-4111-8111-111111111116',
      role: 'assistant',
      text: `I made the shopping list for you.\n\n[Shopping list](${origin}/my-apps/open/${SHOPPING_APP_ID})\n\n[A deleted app](${origin}/my-apps/open/${DELETED_APP_ID})`,
      turnId: 'seed-app-turn-1',
      createdAt: new Date(t0 - 2000).toISOString(),
      attachments: [],
    },
    {
      id: 'aaaa0000-5555-4111-8111-111111111117',
      role: 'user',
      text: 'Update the week planner and make a notes app.',
      turnId: 'seed-app-turn-2',
      createdAt: new Date(t0 - 1000).toISOString(),
      attachments: [],
    },
    {
      id: 'aaaa0000-5555-4111-8111-111111111118',
      role: 'assistant',
      text:
        'I updated the week planner and made a small notes app.\n\nHere are the documents I prepared for you — tap one to read it inside My Agent.',
      turnId: 'seed-app-turn-2',
      createdAt: new Date(t0).toISOString(),
      attachments: sampleAttachmentRefs.map((artifact) => ({ ...artifact })),
    },
  );
}

myApps.items.set(SHOPPING_APP_ID, [
  {
    id: randomUUID(),
    appId: SHOPPING_APP_ID,
    collection: 'shopping',
    fields: { name: 'Milk', done: false },
    createdAt: nowIso(-60000),
    updatedAt: nowIso(-60000),
  },
  {
    id: randomUUID(),
    appId: SHOPPING_APP_ID,
    collection: 'shopping',
    fields: { name: 'Bread', done: true },
    createdAt: nowIso(-120000),
    updatedAt: nowIso(-90000),
  },
]);

function localDateParts(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return { date: `${y}-${m}-${d}`, time: `${hh}:${mm}` };
}

{
  const soon = new Date(Date.now() + 120000);
  const parts = localDateParts(soon);
  myApps.reminders.push(
    {
      id: 'bbbb0000-1111-4111-8111-111111111111',
      appId: SHOPPING_APP_ID,
      text: 'Check the shopping list',
      date: parts.date,
      time: parts.time,
      repeat: 'none',
      createdAt: nowIso(),
    },
    {
      id: 'bbbb0000-2222-4111-8111-111111111111',
      appId: null,
      text: 'Plan the week',
      date: localDateParts(new Date()).date,
      time: '18:00',
      repeat: 'weekly',
      days: [1],
      createdAt: nowIso(),
    },
    // Owner to-dos for the Tasks page: one open, one done today.
    {
      id: 'bbbb0000-3333-4111-8111-111111111111',
      appId: null,
      text: 'Call the bank about the card',
      kind: 'todo',
      due: localDateParts(new Date()).date,
      state: 'open',
      createdAt: nowIso(),
    },
    {
      id: 'bbbb0000-4444-4111-8111-111111111111',
      appId: null,
      text: 'Send the rent receipt',
      kind: 'todo',
      due: localDateParts(new Date()).date,
      state: 'done',
      doneAt: nowIso(-1800_000),
      createdAt: nowIso(-3600_000),
    },
  );
}

function myAppsSummary(app) {
  const items = myApps.items.get(app.id) ?? [];
  return {
    id: app.id,
    name: app.name,
    icon: app.icon,
    description: app.description,
    version: app.version,
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
    itemCount: items.length,
    appears: app.appears,
    refreshedAt: app.refreshedAt,
    lastChange: app.lastChange === 'updated' ? 'updated' : 'created',
  };
}

function myAppsDetail(app) {
  return {
    ...myAppsSummary(app),
    html: app.html,
    actions: app.actions,
    revision: myApps.revision,
  };
}

function publicItem(appId, row) {
  return {
    id: row.id,
    collection: row.collection,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    ...row.fields,
  };
}

function myAppsTouch() {
  myApps.revision += 1;
  for (const waiter of [...myApps.waiters]) {
    if (myApps.revision > waiter.since) {
      clearTimeout(waiter.timer);
      myApps.waiters.delete(waiter);
      waiter.resolve();
    }
  }
}

function myAppsRefreshReminders() {
  return myApps.reminders.map((reminder) => {
    const app = reminder.appId ? myApps.apps.find((entry) => entry.id === reminder.appId) : null;
    return {
      ...reminder,
      ...(app ? { appName: app.name, appIcon: app.icon } : {}),
    };
  });
}

function findMyApp(id) {
  return myApps.apps.find((app) => app.id === id) ?? null;
}

function checkMyAppFields(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return 'Fields must be an object.';
  for (const key of Object.keys(fields)) {
    if (['id', 'collection', 'createdAt', 'updatedAt'].includes(key)) return `The field "${key}" is reserved.`;
  }
  if (Buffer.byteLength(JSON.stringify(fields), 'utf8') > 16384) return 'The fields are too large.';
  return null;
}

function checkPictureBytes(buffer, type) {
  if (type === 'image/jpeg') return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (type === 'image/png') {
    return buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  }
  if (type === 'image/webp') {
    return buffer.length >= 12 && buffer.slice(0, 4).toString('ascii') === 'RIFF' && buffer.slice(8, 12).toString('ascii') === 'WEBP';
  }
  return false;
}

// ---------------------------------------------------------------------------
// TASK-15 mock: full reminders, To do, and the media (pictures and videos) API
// ---------------------------------------------------------------------------

const MEDIA_MODELS = {
  picture: [
    {
      id: 'meta/muse-image-2',
      name: 'Muse Image 2',
      kind: 'picture',
      created: 1760000000,
      priceText: 'about 0.01 USD a picture',
      price: { known: true, perPicture: 0.01, perSecond: null, exampleSeconds: null, exampleUsd: null },
      choices: {
        resolutions: ['1K', '2K'],
        aspectRatios: ['1:1', '4:3', '16:9'],
        outputFormats: ['png', 'jpeg'],
        qualities: ['standard', 'high'],
        minCount: 1,
        maxCount: 4,
        maxInputPictures: 1,
        durations: [],
        frameImages: [],
        generateAudio: null,
        defaultResolution: '1K',
      },
      takesPictures: true,
      firstFrame: false,
      new: false,
    },
    {
      id: 'mock/quick-picture',
      name: 'Quick Picture',
      kind: 'picture',
      created: 1765000000,
      priceText: 'about 0.20 USD a picture',
      price: { known: true, perPicture: 0.2, perSecond: null, exampleSeconds: null, exampleUsd: null },
      choices: {
        resolutions: ['1K'],
        aspectRatios: ['1:1', '16:9'],
        minCount: 1,
        maxCount: 2,
        maxInputPictures: 0,
        durations: [],
        frameImages: [],
        generateAudio: null,
        defaultResolution: '1K',
      },
      takesPictures: false,
      firstFrame: false,
      new: true,
    },
    {
      id: 'mock/unknown-price',
      name: 'Unknown Price Picture',
      kind: 'picture',
      created: 1750000000,
      priceText: 'Price unknown',
      price: { known: false, perPicture: null, perSecond: null, exampleSeconds: null, exampleUsd: null },
      choices: {
        resolutions: ['1K'],
        aspectRatios: ['1:1'],
        minCount: 1,
        maxCount: 1,
        maxInputPictures: 1,
        durations: [],
        frameImages: [],
        generateAudio: null,
        defaultResolution: '1K',
      },
      takesPictures: true,
      firstFrame: false,
      new: false,
    },
  ],
  video: [
    {
      id: 'meta/muse-video-2',
      name: 'Muse Video 2',
      kind: 'video',
      created: 1760000000,
      priceText: '8 seconds: about 0.64 USD',
      price: { known: true, perPicture: null, perSecond: 0.08, exampleSeconds: 8, exampleUsd: 0.64 },
      choices: {
        resolutions: ['720p', '1080p'],
        aspectRatios: ['16:9', '9:16', '1:1'],
        minCount: 1,
        maxCount: 1,
        maxInputPictures: 1,
        durations: [4, 8],
        frameImages: ['first'],
        generateAudio: true,
        defaultResolution: '720p',
      },
      takesPictures: true,
      firstFrame: true,
      new: false,
    },
    {
      id: 'mock/silent-video',
      name: 'Silent Video',
      kind: 'video',
      created: 1766000000,
      priceText: '4 seconds: about 0.30 USD',
      price: { known: true, perPicture: null, perSecond: 0.075, exampleSeconds: 4, exampleUsd: 0.3 },
      choices: {
        resolutions: ['720p'],
        aspectRatios: ['16:9'],
        minCount: 1,
        maxCount: 1,
        maxInputPictures: 0,
        durations: [4],
        frameImages: [],
        generateAudio: false,
        defaultResolution: '720p',
      },
      takesPictures: false,
      firstFrame: false,
      new: true,
    },
  ],
};

function mockPicturePng(alpha = 255) {
  const buffer = Buffer.alloc(16 * 16 * 4);
  for (let i = 0; i < 16 * 16; i += 1) {
    buffer[i * 4] = 120;
    buffer[i * 4 + 1] = 160;
    buffer[i * 4 + 2] = 200;
    buffer[i * 4 + 3] = alpha;
  }
  return encodePng(16, 16, buffer);
}

function fullReminder(reminder) {
  const kind = reminder.kind ?? (reminder.date || reminder.time ? 'timed' : 'todo');
  return {
    ...reminder,
    kind,
    state: reminder.state ?? 'open',
    doneDates: reminder.doneDates ?? [],
    date: reminder.date ?? null,
    time: reminder.time ?? null,
    due: reminder.due ?? null,
    againEvery: reminder.againEvery ?? null,
    againUntil: reminder.againUntil ?? null,
    note: reminder.note ?? '',
  };
}

function mediaJobJson(job) {
  const files = job.files.map((fileId) => {
    const stored = myApps.media.files.get(fileId);
    return {
      id: fileId,
      kind: job.kind,
      type: stored?.type ?? 'application/octet-stream',
      size: stored?.buffer.length ?? 0,
      name: stored?.name ?? `${job.kind}-${fileId}`,
      createdAt: stored?.createdAt ?? job.createdAt,
    };
  });
  const canConfirm = job.status === 'waiting';
  const canStop =
    job.status === 'waiting' ||
    job.status === 'queued' ||
    (job.status === 'running' && job.kind === 'picture');
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    model: job.model,
    prompt: job.prompt,
    choices: job.choices,
    inputs: job.inputs,
    firstFrame: job.firstFrame,
    estimateUsd: job.estimateUsd,
    estimateKnown: job.estimateKnown,
    priceText: job.priceText,
    realCostUsd: job.realCostUsd ?? null,
    mayHaveCost: job.status === 'failed' || job.status === 'stopped' ? Boolean(job.mayHaveCost) : Boolean(job.realCostUsd),
    failure: job.failure ?? null,
    note: job.note ?? null,
    progress: job.progress ?? null,
    waitReason: job.waitReason ?? null,
    files,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    confirmedAt: job.confirmedAt ?? null,
    startedAt: job.startedAt ?? null,
    finishedAt: job.finishedAt ?? null,
    canStop,
    canConfirm,
  };
}

function mediaEstimate(body) {
  const kind = body.kind === 'video' ? 'video' : 'picture';
  const list = MEDIA_MODELS[kind];
  const model = list.find((entry) => entry.id === body.model) ?? null;
  if (!model) {
    const error = new Error(`The ${kind} model "${body.model}" is not offered.`);
    error.status = 400;
    throw error;
  }
  if (typeof body.prompt !== 'string' || !body.prompt.trim()) {
    const error = new Error('prompt is required.');
    error.status = 400;
    throw error;
  }
  const count = Math.max(1, Math.min(kind === 'picture' ? model.choices.maxCount : 1, Number(body.count) || 1));
  const seconds = kind === 'video' ? Number(body.seconds) || model.choices.durations[0] || 4 : 0;
  const settings = myApps.media.settings;
  const known = Boolean(model.price.known);
  let usd = null;
  if (known) {
    if (kind === 'picture') usd = Math.ceil((model.price.perPicture ?? 0) * count * 1e6) / 1e6;
    else usd = Math.ceil((model.price.perSecond ?? 0) * seconds * 1e6) / 1e6;
  }
  const priceText = known ? `about ${usd.toFixed(2)} USD` : 'Price unknown';
  const withinDaily = known && settings.spentToday + usd <= settings.dailyLimitUsd + 1e-9;
  const withinMonthly = known && settings.spentThisMonth + usd <= settings.monthlyLimitUsd + 1e-9;
  let waitReason = null;
  if (kind === 'video') waitReason = 'video';
  else if (!known) waitReason = 'unknownPrice';
  else if (!withinDaily) waitReason = 'dailyLimit';
  else if (!withinMonthly) waitReason = 'monthlyLimit';
  const inputs = Array.isArray(body.inputs) ? body.inputs.filter((id) => typeof id === 'string') : [];
  const firstFrame = typeof body.firstFrame === 'string' && body.firstFrame ? body.firstFrame : null;
  return {
    kind,
    model: model.id,
    prompt: body.prompt,
    choices: {
      ...(body.shape ? { shape: body.shape } : {}),
      ...(body.size ? { size: body.size } : {}),
      ...(body.count ? { count } : {}),
      ...(body.seconds ? { seconds: body.seconds } : {}),
      ...(typeof body.sound === 'boolean' ? { sound: body.sound } : {}),
    },
    inputs,
    firstFrame,
    estimate: { known, usd, text: priceText },
    known,
    estimateUsd: usd,
    priceText,
    withinDailyLimit: known ? withinDaily : false,
    withinMonthlyLimit: known ? withinMonthly : false,
    priceStale: false,
    needsConfirm: waitReason !== null,
    waitReason,
    spentToday: settings.spentToday,
    spentThisMonth: settings.spentThisMonth,
  };
}

function addMediaJobFields(job) {
  myApps.media.jobSeq += 1;
  const now = nowIso();
  return {
    files: [],
    inputs: [],
    firstFrame: null,
    choices: {},
    estimateUsd: null,
    estimateKnown: false,
    priceText: 'Price unknown',
    realCostUsd: null,
    mayHaveCost: false,
    failure: null,
    note: null,
    progress: null,
    waitReason: null,
    confirmedAt: null,
    startedAt: null,
    finishedAt: null,
    createdAt: now,
    updatedAt: now,
    ...job,
  };
}

function addMediaFile(fileId, buffer, type, name) {
  myApps.media.files.set(fileId, { buffer, type, name, createdAt: nowIso() });
  return fileId;
}

function seedMedia() {
  const pictureId = 'mock-picture-file-1';
  const videoId = 'mock-video-file-1';
  const brokenId = 'mock-broken-video-file-1';
  addMediaFile(pictureId, mockPicturePng(), 'image/png', 'made-picture.png');
  addMediaFile(videoId, MOCK_VIDEO_MP4, 'video/mp4', 'made-video.mp4');
  addMediaFile(brokenId, Buffer.from('this is not a real video at all'), 'video/mp4', 'broken-video.mp4');
  const base = Date.now() - 600000;
  const jobs = [
    addMediaJobFields({
      id: 'mock-job-waiting',
      kind: 'video',
      status: 'waiting',
      model: 'meta/muse-video-2',
      prompt: 'A paper boat on a rainy street',
      choices: { seconds: 8, shape: '16:9', size: '720p' },
      estimateUsd: 0.64,
      estimateKnown: true,
      priceText: 'about 0.64 USD',
      waitReason: 'video',
      createdAt: new Date(base).toISOString(),
      updatedAt: new Date(base).toISOString(),
    }),
    addMediaJobFields({
      id: 'mock-job-running-video',
      kind: 'video',
      status: 'running',
      model: 'meta/muse-video-2',
      prompt: 'Clouds moving over a green hill',
      choices: { seconds: 4, shape: '16:9', size: '720p' },
      estimateUsd: 0.32,
      estimateKnown: true,
      priceText: 'about 0.32 USD',
      progress: 0.4,
      createdAt: new Date(base + 60000).toISOString(),
      updatedAt: new Date(base + 60000).toISOString(),
    }),
    addMediaJobFields({
      id: 'mock-job-done-picture',
      kind: 'picture',
      status: 'done',
      model: 'meta/muse-image-2',
      prompt: 'A red kite above a flat field',
      choices: { shape: '1:1', size: '1K', count: 1 },
      estimateUsd: 0.01,
      estimateKnown: true,
      priceText: 'about 0.01 USD',
      realCostUsd: 0.01,
      files: [pictureId],
      createdAt: new Date(base + 120000).toISOString(),
      updatedAt: new Date(base + 120000).toISOString(),
    }),
    addMediaJobFields({
      id: 'mock-job-done-video',
      kind: 'video',
      status: 'done',
      model: 'meta/muse-video-2',
      prompt: 'Waves on a quiet beach',
      choices: { seconds: 4, shape: '16:9', size: '720p' },
      estimateUsd: 0.32,
      estimateKnown: true,
      priceText: 'about 0.32 USD',
      realCostUsd: 0.32,
      files: [videoId],
      createdAt: new Date(base + 180000).toISOString(),
      updatedAt: new Date(base + 180000).toISOString(),
    }),
    addMediaJobFields({
      id: 'mock-job-failed',
      kind: 'picture',
      status: 'failed',
      model: 'meta/muse-image-2',
      prompt: 'A tall glass tower at sunset',
      choices: { shape: '1:1', size: '1K', count: 1 },
      estimateUsd: 0.01,
      estimateKnown: true,
      priceText: 'about 0.01 USD',
      failure: 'The model stopped with an error. Nothing was charged.',
      mayHaveCost: false,
      createdAt: new Date(base + 240000).toISOString(),
      updatedAt: new Date(base + 240000).toISOString(),
    }),
    addMediaJobFields({
      id: 'mock-job-broken-video',
      kind: 'video',
      status: 'done',
      model: 'meta/muse-video-2',
      prompt: 'A broken clip to test the unplayable message',
      choices: { seconds: 4, shape: '16:9', size: '720p' },
      estimateUsd: 0.32,
      estimateKnown: true,
      priceText: 'about 0.32 USD',
      realCostUsd: 0.32,
      files: [brokenId],
      createdAt: new Date(base + 300000).toISOString(),
      updatedAt: new Date(base + 300000).toISOString(),
    }),
    addMediaJobFields({
      id: 'mock-job-paid-video-failed',
      kind: 'video',
      status: 'failed',
      model: 'meta/muse-video-2',
      prompt: 'A paid video whose file could not be loaded',
      choices: { seconds: 4, shape: '16:9', size: '720p' },
      estimateUsd: 0.32,
      estimateKnown: true,
      priceText: 'about 0.32 USD',
      realCostUsd: 0.32,
      mayHaveCost: true,
      failure: 'The video was paid for, but the file could not be loaded.',
      createdAt: new Date(base + 360000).toISOString(),
      updatedAt: new Date(base + 360000).toISOString(),
    }),
  ];
  myApps.media.jobs = jobs;
}
seedMedia();

async function serveMediaFile(req, res, fileId) {
  const stored = myApps.media.files.get(fileId);
  if (!stored) return sendError(res, 404, 'This file was not found.');
  const buffer = stored.buffer;
  const total = buffer.length;
  const range = req.headers.range;
  if (typeof range === 'string' && range.startsWith('bytes=')) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    let start;
    let end;
    if (!match) return sendError(res, 416, 'The range is not valid.');
    if (match[1] === '' && match[2] === '') return sendError(res, 416, 'The range is not valid.');
    if (match[1] === '') {
      const suffix = Number(match[2]);
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = Number(match[1]);
      end = match[2] === '' ? total - 1 : Math.min(total - 1, Number(match[2]));
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` });
      return res.end();
    }
    const chunk = buffer.subarray(start, end + 1);
    res.writeHead(206, {
      'Content-Type': stored.type,
      'Content-Length': chunk.length,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
    });
    return res.end(chunk);
  }
  res.writeHead(200, {
    'Content-Type': stored.type,
    'Content-Length': total,
    'Accept-Ranges': 'bytes',
  });
  return res.end(buffer);
}

async function handleMediaMock(req, res, method, parts, requestUrl) {
  const now = nowIso();
  const keyStatus = () => ({
    set: Boolean(myApps.media.key),
    checkedAt: myApps.media.key ? myApps.media.keyMeta.checkedAt : null,
    limit: myApps.media.key ? myApps.media.keyMeta.limit : null,
    remaining: myApps.media.key ? myApps.media.keyMeta.remaining : null,
    connect: true,
  });

  if (parts.length === 4 && parts[2] === 'key' && parts[3] === 'connect') {
    if (method !== 'POST') return sendError(res, 405, 'Method not allowed.');
    const callbackUrl = `${requestUrl.origin}/my-apps/openrouter/callback`;
    const url = `https://openrouter.ai/auth?callback_url=${encodeURIComponent(callbackUrl)}&code_challenge=mock-challenge&code_challenge_method=S256&key_label=My%20Agent&state=mock-state`;
    return sendJson(res, 200, { url, expiresAt: new Date(Date.now() + 600000).toISOString() });
  }

  if (parts.length === 3 && parts[2] === 'key') {
    if (method === 'GET') return sendJson(res, 200, keyStatus());
    if (method === 'DELETE') {
      myApps.media.key = null;
      myApps.media.keyMeta = { checkedAt: null, limit: null, remaining: null };
      myApps.media.revision += 1;
      myAppsTouch();
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'PUT') {
      const body = await readJson(req);
      if (typeof body.key !== 'string' || body.key.trim().length < 8 || /[\s\u0000-\u001f]/.test(body.key.trim())) {
        return sendError(res, 400, 'key must be one OpenRouter key without spaces.');
      }
      myApps.media.key = body.key.trim();
      myApps.media.keyMeta = { checkedAt: now, limit: 50, remaining: 46.5 };
      myApps.media.revision += 1;
      myAppsTouch();
      return sendJson(res, 200, keyStatus());
    }
    return sendError(res, 405, 'Method not allowed.');
  }

  if (parts.length === 3 && parts[2] === 'models' && method === 'GET') {
    const kind = requestUrl.searchParams.get('kind');
    if (kind !== 'picture' && kind !== 'video') return sendError(res, 400, 'kind must be picture or video.');
    return sendJson(res, 200, { kind, stale: false, fetchedAt: now, models: MEDIA_MODELS[kind] });
  }

  if (parts.length === 3 && parts[2] === 'settings') {
    if (method === 'GET') return sendJson(res, 200, myApps.media.settings);
    if (method === 'PATCH') {
      const body = await readJson(req);
      const next = { ...myApps.media.settings };
      if (body.defaultPictureModel !== undefined) {
        if (!MEDIA_MODELS.picture.some((entry) => entry.id === body.defaultPictureModel)) {
          return sendError(res, 400, `The picture model "${body.defaultPictureModel}" is not offered.`);
        }
        next.defaultPictureModel = body.defaultPictureModel;
      }
      if (body.defaultVideoModel !== undefined) {
        if (!MEDIA_MODELS.video.some((entry) => entry.id === body.defaultVideoModel)) {
          return sendError(res, 400, `The video model "${body.defaultVideoModel}" is not offered.`);
        }
        next.defaultVideoModel = body.defaultVideoModel;
      }
      if (body.dailyLimitUsd !== undefined) {
        if (typeof body.dailyLimitUsd !== 'number' || !Number.isFinite(body.dailyLimitUsd) || body.dailyLimitUsd < 0) {
          return sendError(res, 400, 'dailyLimitUsd must be a number from 0 to 10000.');
        }
        next.dailyLimitUsd = body.dailyLimitUsd;
      }
      if (body.monthlyLimitUsd !== undefined) {
        if (typeof body.monthlyLimitUsd !== 'number' || !Number.isFinite(body.monthlyLimitUsd) || body.monthlyLimitUsd < 0) {
          return sendError(res, 400, 'monthlyLimitUsd must be a number from 0 to 100000.');
        }
        next.monthlyLimitUsd = body.monthlyLimitUsd;
      }
      myApps.media.settings = next;
      myApps.media.revision += 1;
      myAppsTouch();
      return sendJson(res, 200, next);
    }
  }

  if (parts.length === 3 && parts[2] === 'estimate' && method === 'POST') {
    const body = await readJson(req);
    const estimate = mediaEstimate(body);
    return sendJson(res, 200, estimate);
  }

  if (parts.length === 3 && parts[2] === 'uploads' && method === 'POST') {
    const buffer = await readBody(req);
    const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) {
      return sendError(res, 400, 'Send a JPEG, PNG or WebP picture.');
    }
    if (buffer.length === 0) return sendError(res, 400, 'The picture is empty.');
    if (buffer.length > 15 * 1024 * 1024) return sendError(res, 413, 'The picture must be at most 15 MB.');
    if (!checkPictureBytes(buffer, type)) return sendError(res, 400, 'Send a JPEG, PNG or WebP picture.');
    const id = randomUUID();
    const attachedInChat = String(req.headers['x-attached-in-chat'] ?? '') === '1';
    const upload = { id, type, size: buffer.length, createdAt: now, ...(attachedInChat ? { attachedInChat: true } : {}) };
    myApps.media.uploads.set(id, { ...upload, buffer });
    return sendJson(res, 201, { upload, revision: myApps.media.revision });
  }

  if (parts.length === 3 && parts[2] === 'jobs') {
    if (method === 'GET') {
      return sendJson(res, 200, { revision: myApps.media.revision, jobs: myApps.media.jobs.map(mediaJobJson) });
    }
    if (method === 'POST') {
      const body = await readJson(req);
      if (typeof body.clientId !== 'string' || !body.clientId) {
        return sendError(res, 400, 'clientId is required: a UUID for this job, so it is safe to send twice.');
      }
      const existing = myApps.media.jobs.find((job) => job.clientId === body.clientId);
      if (existing) return sendJson(res, 200, { job: mediaJobJson(existing), revision: myApps.media.revision });
      if (!myApps.media.key) {
        return sendError(res, 409, 'Add an OpenRouter key in settings first: OpenRouter needs a key to make pictures and videos.');
      }
      let estimate;
      try {
        estimate = mediaEstimate(body);
      } catch (error) {
        return sendError(res, error.status || 400, error.message);
      }
      const kind = estimate.kind;
      const status = estimate.needsConfirm ? 'waiting' : 'queued';
      const job = addMediaJobFields({
        id: `job-${randomUUID()}`,
        clientId: body.clientId,
        kind,
        status,
        model: estimate.model,
        prompt: estimate.prompt,
        choices: estimate.choices,
        inputs: estimate.inputs,
        firstFrame: estimate.firstFrame,
        estimateUsd: estimate.estimateUsd,
        estimateKnown: estimate.known,
        priceText: estimate.priceText,
        waitReason: estimate.waitReason,
        createdAt: now,
        updatedAt: now,
      });
      myApps.media.jobs.push(job);
      // Pictures inside the limit start at once and finish as done in the mock.
      if (status === 'queued') mockFinishJob(job);
      myApps.media.revision += 1;
      myAppsTouch();
      return sendJson(res, 201, { job: mediaJobJson(job), revision: myApps.media.revision });
    }
  }

  const jobMatch = /^\/media\/jobs\/([^/]+)$/.exec(`/${parts.slice(1).join('/')}`);
  if (jobMatch) {
    const job = myApps.media.jobs.find((entry) => entry.id === decodeURIComponent(jobMatch[1]));
    if (!job) return sendError(res, 404, 'Job not found.');
    if (method === 'GET') return sendJson(res, 200, { revision: myApps.media.revision, job: mediaJobJson(job) });
    if (method === 'DELETE') {
      myApps.media.jobs = myApps.media.jobs.filter((entry) => entry.id !== job.id);
      myApps.media.revision += 1;
      myAppsTouch();
      return sendJson(res, 200, { ok: true, revision: myApps.media.revision });
    }
    return sendError(res, 405, 'Method not allowed.');
  }

  if (parts.length === 5 && parts[2] === 'jobs' && method === 'POST') {
    const id = decodeURIComponent(parts[3]);
    const action = parts[4];
    const job = myApps.media.jobs.find((entry) => entry.id === id);
    if (!job) return sendError(res, 404, 'Job not found.');
    if (action === 'confirm') {
      const body = await readJson(req);
      if (job.status !== 'waiting') return sendError(res, 409, 'This job is not waiting for a yes.');
      const expected = body.estimate === null || body.estimate === undefined ? null : Number(body.estimate);
      const stored = job.estimateKnown ? job.estimateUsd : null;
      const same = expected === stored || (expected !== null && stored !== null && Math.abs(expected - stored) < 1e-9);
      if (!same) {
        return sendError(res, 409, `The price changed. Confirm the new estimate: ${stored === null ? 'unknown price' : `${stored.toFixed(2)} USD`}.`);
      }
      if (!myApps.media.key) return sendError(res, 409, 'Add an OpenRouter key in settings first.');
      job.status = 'queued';
      job.confirmedAt = now;
      job.updatedAt = now;
      mockFinishJob(job);
      myApps.media.revision += 1;
      myAppsTouch();
      return sendJson(res, 200, { job: mediaJobJson(job), revision: myApps.media.revision });
    }
    if (action === 'retry') {
      const keyFailed =
        job.status === 'failed' &&
        /openrouter|no key|key is not set|add.*key/i.test(`${job.failure ?? ''} ${job.note ?? ''}`);
      if (keyFailed) {
        if (!myApps.media.key) return sendError(res, 409, 'Add an OpenRouter key in settings first.');
        job.status = 'queued';
        job.failure = null;
        job.note = null;
        job.updatedAt = now;
        mockFinishJob(job);
        myApps.media.revision += 1;
        myAppsTouch();
        return sendJson(res, 200, { job: mediaJobJson(job), revision: myApps.media.revision });
      }
      const retryable =
        job.kind === 'video' &&
        job.status === 'failed' &&
        /file could not be loaded/i.test(`${job.failure ?? ''} ${job.note ?? ''}`);
      if (!retryable) return sendError(res, 409, 'This job cannot be loaded again.');
      const fileId = `file-${randomUUID()}`;
      addMediaFile(fileId, MOCK_VIDEO_MP4, 'video/mp4', 'made-video.mp4');
      job.files = [fileId];
      job.status = 'done';
      job.failure = null;
      job.note = null;
      job.finishedAt = now;
      job.updatedAt = now;
      myApps.media.revision += 1;
      myAppsTouch();
      return sendJson(res, 200, { job: mediaJobJson(job), revision: myApps.media.revision });
    }
    if (action === 'stop') {
      const canStop = job.status === 'waiting' || job.status === 'queued' || (job.status === 'running' && job.kind === 'picture');
      if (!canStop) {
        if (job.kind === 'video') return sendError(res, 409, 'A video cannot be stopped once it is running. You can close the app, it goes on on your PC.');
        return sendError(res, 409, 'This job cannot be stopped.');
      }
      job.status = 'stopped';
      job.finishedAt = now;
      job.updatedAt = now;
      myApps.media.revision += 1;
      myAppsTouch();
      return sendJson(res, 200, { job: mediaJobJson(job), revision: myApps.media.revision });
    }
    return sendError(res, 404, 'Not found.');
  }

  if (parts.length === 4 && parts[2] === 'jobs' && method === 'GET') {
    const job = myApps.media.jobs.find((entry) => entry.id === decodeURIComponent(parts[3]));
    if (!job) return sendError(res, 404, 'Job not found.');
    return sendJson(res, 200, { revision: myApps.media.revision, job: mediaJobJson(job) });
  }

  if (parts.length === 3 && parts[2] === 'file') {
    return serveMediaFile(req, res, decodeURIComponent(parts[3] ?? ''));
  }

  if (parts.length === 3 && method === 'GET') {
    // GET /media/:id/file is four parts; nothing else here.
    return sendError(res, 404, 'Not found.');
  }

  if (parts.length === 4 && parts[3] === 'file' && method === 'GET') {
    return serveMediaFile(req, res, decodeURIComponent(parts[2]));
  }

  if (parts.length === 3 && method === 'DELETE') {
    const fileId = decodeURIComponent(parts[2]);
    if (!myApps.media.files.has(fileId)) return sendError(res, 404, 'This picture or video was not found.');
    myApps.media.files.delete(fileId);
    for (const job of myApps.media.jobs) job.files = job.files.filter((id) => id !== fileId);
    myApps.media.revision += 1;
    myAppsTouch();
    return sendJson(res, 200, { ok: true, revision: myApps.media.revision });
  }

  return sendError(res, 404, 'Not found.');
}

function mockFinishJob(job) {
  const now = nowIso();
  if (/\bfail\b/i.test(job.prompt)) {
    job.status = 'failed';
    job.failure = 'The model stopped with an error. Nothing was charged.';
    job.mayHaveCost = false;
    job.finishedAt = now;
    job.updatedAt = now;
    return;
  }
  if (job.kind === 'picture') {
    const count = Math.max(1, Number(job.choices.count) || 1);
    const files = [];
    for (let i = 0; i < count; i += 1) {
      const fileId = `file-${randomUUID()}`;
      addMediaFile(fileId, mockPicturePng(), 'image/png', `made-picture-${i + 1}.png`);
      files.push(fileId);
    }
    job.files = files;
    job.realCostUsd = job.estimateKnown ? (job.estimateUsd ?? 0) : null;
    job.status = 'done';
    job.finishedAt = now;
    job.updatedAt = now;
    return;
  }
  const fileId = /\bbroken\b/i.test(job.prompt) ? `file-${randomUUID()}` : `file-${randomUUID()}`;
  if (/\bbroken\b/i.test(job.prompt)) {
    addMediaFile(fileId, Buffer.from('not a real video'), 'video/mp4', 'broken-video.mp4');
    job.status = 'done';
  } else {
    addMediaFile(fileId, MOCK_VIDEO_MP4, 'video/mp4', 'made-video.mp4');
    job.status = 'done';
  }
  job.files = [fileId];
  job.realCostUsd = job.estimateKnown ? (job.estimateUsd ?? 0) : null;
  job.finishedAt = now;
  job.updatedAt = now;
}

async function handleMyAppsApi(req, res, method, subPath, requestUrl) {
  // /apps
  if (method === 'GET' && subPath === '/apps') {
    const apps = [...myApps.apps]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(myAppsSummary);
    return sendJson(res, 200, { revision: myApps.revision, apps });
  }

  if (method === 'GET' && subPath === '/changes') {
    const since = Number(requestUrl.searchParams.get('since') || 0);
    if (!Number.isFinite(since)) return sendError(res, 400, 'Send a number in since.');
    if (myApps.revision > since) return sendJson(res, 200, { revision: myApps.revision });
    if (myApps.waiters.size >= 20) {
      const oldest = myApps.waiters.values().next().value;
      if (oldest) {
        clearTimeout(oldest.timer);
        myApps.waiters.delete(oldest);
        oldest.resolve();
      }
    }
    await new Promise((resolve) => {
      const waiter = { since, resolve, timer: null };
      waiter.timer = setTimeout(() => {
        myApps.waiters.delete(waiter);
        resolve();
      }, 25000);
      myApps.waiters.add(waiter);
      req.on('close', () => {
        clearTimeout(waiter.timer);
        myApps.waiters.delete(waiter);
        resolve();
      });
    });
    if (!res.headersSent && !res.writableEnded) return sendJson(res, 200, { revision: myApps.revision });
    return;
  }

  // Older PC: no to-dos and no media service.
  if (OLD_SERVER && (subPath === '/todos' || subPath.startsWith('/todos/') || subPath === '/media' || subPath.startsWith('/media/'))) {
    return sendError(res, 404, 'Not found.');
  }

  if (subPath === '/media' || subPath.startsWith('/media/')) {
    return handleMediaMock(req, res, method, ['api', ...subPath.split('/').filter(Boolean)], requestUrl);
  }

  const today = localDateParts(new Date()).date;

  if (method === 'GET' && subPath === '/reminders') {
    const full = !OLD_SERVER && requestUrl.searchParams.get('full') === '1';
    if (full) {
      return sendJson(res, 200, {
        revision: myApps.revision,
        reminders: myAppsRefreshReminders().map(fullReminder),
      });
    }
    return sendJson(res, 200, { revision: myApps.revision, reminders: myAppsRefreshReminders() });
  }

  if (method === 'POST' && subPath === '/reminders') {
    const body = await readJson(req);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) return sendError(res, 400, 'text is required.');
    if (typeof body.clientId === 'string' && body.clientId) {
      const existing = myApps.reminders.find((reminder) => reminder.clientId === body.clientId);
      if (existing) return sendJson(res, 200, { reminder: fullReminder(existing), revision: myApps.revision });
    }
    const timed = Boolean(body.date || body.time) || (body.kind !== 'todo' && (body.repeat || body.againEvery));
    const reminder = {
      id: randomUUID(),
      appId: null,
      kind: body.kind === 'todo' && !timed ? 'todo' : 'timed',
      text,
      date: typeof body.date === 'string' ? body.date : null,
      time: typeof body.time === 'string' ? body.time : null,
      repeat: typeof body.repeat === 'string' ? body.repeat : 'none',
      ...(Array.isArray(body.days) ? { days: body.days } : {}),
      due: typeof body.due === 'string' ? body.due : null,
      againEvery: typeof body.againEvery === 'number' && body.againEvery > 0 ? body.againEvery : null,
      againUntil: typeof body.againUntil === 'string' ? body.againUntil : null,
      note: typeof body.note === 'string' ? body.note : '',
      state: 'open',
      doneDates: [],
      createdAt: nowIso(),
      ...(typeof body.clientId === 'string' ? { clientId: body.clientId } : {}),
      ...(typeof body.at === 'string' ? { at: body.at } : {}),
    };
    myApps.reminders.push(reminder);
    myAppsTouch();
    return sendJson(res, 201, { reminder: fullReminder(reminder), revision: myApps.revision });
  }

  const reminderActionMatch = /^\/reminders\/([^/]+)\/(done|undo|snooze)$/.exec(subPath);
  if (method === 'POST' && reminderActionMatch) {
    const id = decodeURIComponent(reminderActionMatch[1]);
    const action = reminderActionMatch[2];
    const reminder = myApps.reminders.find((entry) => entry.id === id);
    if (!reminder) return sendError(res, 404, 'This reminder was not found.');
    const body = await readJson(req);
    const date = typeof body.date === 'string' ? body.date : today;
    reminder.doneDates = reminder.doneDates ?? [];
    const reminderKind = reminder.kind ?? (reminder.date || reminder.time ? 'timed' : 'todo');
    const repeatingTimed =
      reminderKind === 'timed' && Boolean(reminder.repeat && reminder.repeat !== 'none');
    if (action === 'done') {
      if (!reminder.doneDates.includes(date)) reminder.doneDates.push(date);
      // A repeating reminder stays open: Done finishes only the given day (H6).
      if (repeatingTimed) {
        reminder.state = 'open';
        reminder.doneAt = null;
      } else {
        reminder.state = 'done';
        reminder.doneAt = nowIso();
      }
    } else if (action === 'undo') {
      reminder.doneDates = reminder.doneDates.filter((entry) => entry !== date);
      reminder.state = 'open';
      reminder.doneAt = null;
    } else {
      if (typeof body.date !== 'string' || typeof body.time !== 'string') {
        return sendError(res, 400, 'Send date and time to snooze.');
      }
      reminder.date = body.date;
      reminder.time = body.time;
      reminder.snoozedTo = { date: body.date, time: body.time };
      reminder.state = 'open';
    }
    myAppsTouch();
    return sendJson(res, 200, { reminder: fullReminder(reminder), revision: myApps.revision });
  }

  const reminderMatch = /^\/reminders\/([^/]+)$/.exec(subPath);
  if (method === 'PATCH' && reminderMatch) {
    const id = decodeURIComponent(reminderMatch[1]);
    const reminder = myApps.reminders.find((entry) => entry.id === id);
    if (!reminder) return sendError(res, 404, 'This reminder was not found.');
    const body = await readJson(req);
    for (const key of ['text', 'kind', 'date', 'time', 'repeat', 'days', 'due', 'againEvery', 'againUntil', 'note', 'state', 'doneAt', 'snoozedTo']) {
      if (key in body) reminder[key] = body[key];
    }
    if (typeof body.text === 'string' && !body.text.trim()) return sendError(res, 400, 'text is required.');
    myAppsTouch();
    return sendJson(res, 200, { reminder: fullReminder(reminder), revision: myApps.revision });
  }
  if (method === 'DELETE' && reminderMatch) {
    const id = decodeURIComponent(reminderMatch[1]);
    myApps.reminders = myApps.reminders.filter((reminder) => reminder.id !== id);
    myAppsTouch();
    return sendJson(res, 200, { ok: true, revision: myApps.revision });
  }

  if (method === 'GET' && subPath === '/todos') {
    const todos = myAppsRefreshReminders()
      .map(fullReminder)
      .filter((reminder) => reminder.kind === 'todo');
    return sendJson(res, 200, {
      revision: myApps.revision,
      todos,
      dailyAt: myApps.todoSettings.dailyAt,
    });
  }

  if (method === 'PATCH' && subPath === '/todos/settings') {
    const body = await readJson(req);
    if (!('dailyAt' in body)) return sendError(res, 400, 'Send dailyAt.');
    if (body.dailyAt !== null && (typeof body.dailyAt !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(body.dailyAt))) {
      return sendError(res, 400, 'dailyAt must be HH:MM or null.');
    }
    myApps.todoSettings.dailyAt = body.dailyAt;
    myAppsTouch();
    return sendJson(res, 200, { ok: true, dailyAt: myApps.todoSettings.dailyAt, revision: myApps.revision });
  }

  // The real service answers and reads the flat form { revision, tabs, hidden }.
  if (method === 'GET' && subPath === '/layout') {
    const newPhone = requestUrl.searchParams.get('builtins') === '2';
    const tabs = newPhone ? myApps.layout.tabs : myApps.layout.tabs.filter((entry) => entry !== 'todo');
    return sendJson(res, 200, { revision: myApps.layoutRevision, tabs, hidden: myApps.layout.hidden });
  }

  if (method === 'PUT' && subPath === '/layout') {
    const newPhone = requestUrl.searchParams.get('builtins') === '2';
    const body = await readJson(req);
    if (typeof body.revision !== 'number' || !Number.isSafeInteger(body.revision) || body.revision < 0) {
      return sendError(res, 400, 'revision is required. Read the layout first with GET /api/layout.');
    }
    if (!Array.isArray(body.tabs)) return sendError(res, 400, 'tabs is required.');
    if (!Array.isArray(body.hidden)) return sendError(res, 400, 'hidden is required.');
    const builtins = ['feed', 'todo', 'ideas', 'goals', 'library'];
    const isEntry = (entry) =>
      typeof entry === 'string' &&
      (builtins.includes(entry) || /^app:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(entry));
    if (!body.tabs.every(isEntry) || new Set(body.tabs).size !== body.tabs.length || body.tabs.filter((entry) => entry !== 'todo').length > 12) {
      return sendError(res, 400, 'Each tab must be feed, todo, ideas, goals, library or app:<uuid>.');
    }
    if (!body.hidden.every((id) => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
      return sendError(res, 400, 'hidden must be a list of app ids.');
    }
    if (body.tabs.some((entry) => body.hidden.includes(entry.slice(4)))) {
      return sendError(res, 400, 'An app cannot be in both tabs and hidden.');
    }
    if (newPhone) {
      const missing = builtins.filter((entry) => !body.tabs.includes(entry));
      if (missing.length > 0) {
        return sendError(res, 400, `tabs must name every built-in entry once: ${builtins.join(', ')}.`);
      }
    } else if (body.tabs.includes('todo')) {
      return sendError(res, 400, 'Each tab must be feed, ideas, goals, library or app:<uuid>.');
    }
    if (body.revision !== myApps.layoutRevision) {
      return sendError(res, 409, 'The layout changed somewhere else. Reload and try again.');
    }
    for (const entry of body.tabs) {
      if (entry.startsWith('app:') && !findMyApp(entry.slice(4))) {
        return sendError(res, 404, 'App not found.');
      }
    }
    let storedTabs = [...body.tabs];
    let responseTabs = [...body.tabs];
    if (!newPhone) {
      if (!storedTabs.includes('todo')) storedTabs = [...storedTabs, 'todo'];
      responseTabs = storedTabs.filter((entry) => entry !== 'todo');
    }
    myApps.layout = { tabs: storedTabs, hidden: [...body.hidden] };
    myApps.layoutRevision += 1;
    myAppsTouch();
    return sendJson(res, 200, { revision: myApps.layoutRevision, tabs: responseTabs, hidden: myApps.layout.hidden });
  }

  const appMatch = /^\/apps\/([^/]+)$/.exec(subPath);
  if (appMatch) {
    const app = findMyApp(decodeURIComponent(appMatch[1]));
    if (!app) return sendError(res, 404, 'This app was not found.');
    if (method === 'GET') return sendJson(res, 200, myAppsDetail(app));
    if (method === 'PATCH') {
      const body = await readJson(req);
      if (!('appears' in body)) return sendError(res, 400, 'Send appears.');
      app.appears = body.appears;
      app.updatedAt = nowIso();
      app.lastChange = 'updated';
      myAppsTouch();
      return sendJson(res, 200, { ...myAppsSummary(app), revision: myApps.revision });
    }
    if (method === 'DELETE') {
      myApps.apps = myApps.apps.filter((entry) => entry.id !== app.id);
      myApps.items.delete(app.id);
      myApps.reminders = myApps.reminders.filter((reminder) => reminder.appId !== app.id);
      const nextTabs = myApps.layout.tabs.filter((entry) => entry !== `app:${app.id}`);
      const nextHidden = myApps.layout.hidden.filter((id) => id !== app.id);
      if (nextTabs.length !== myApps.layout.tabs.length || nextHidden.length !== myApps.layout.hidden.length) {
        myApps.layout = { tabs: nextTabs, hidden: nextHidden };
        myApps.layoutRevision += 1;
      }
      myAppsTouch();
      return sendJson(res, 200, { ok: true, revision: myApps.revision });
    }
  }

  const itemsMatch = /^\/apps\/([^/]+)\/items$/.exec(subPath);
  if (itemsMatch) {
    const app = findMyApp(decodeURIComponent(itemsMatch[1]));
    if (!app) return sendError(res, 404, 'This app was not found.');
    const rows = myApps.items.get(app.id) ?? [];
    if (method === 'GET') {
      return sendJson(res, 200, {
        revision: myApps.revision,
        items: rows.map((row) => publicItem(app.id, row)),
      });
    }
    if (method === 'POST') {
      const body = await readJson(req);
      if (typeof body.collection !== 'string' || !/^[a-z][a-z0-9_-]{0,39}$/.test(body.collection)) {
        return sendError(res, 400, 'Send a collection name.');
      }
      const fieldError = checkMyAppFields(body.fields);
      if (fieldError) return sendError(res, 400, fieldError);
      if (rows.length >= 5000) return sendError(res, 409, 'This app has too many items.');
      if (typeof body.id === 'string' && body.id) {
        const existing = rows.find((row) => row.id === body.id);
        if (existing) return sendJson(res, 200, { item: publicItem(app.id, existing), revision: myApps.revision });
      }
      const row = {
        id: typeof body.id === 'string' && body.id ? body.id : randomUUID(),
        appId: app.id,
        collection: body.collection,
        fields: { ...body.fields },
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      rows.push(row);
      myApps.items.set(app.id, rows);
      app.updatedAt = nowIso();
      myAppsTouch();
      return sendJson(res, 201, { item: publicItem(app.id, row), revision: myApps.revision });
    }
  }

  const itemMatch = /^\/apps\/([^/]+)\/items\/([^/]+)$/.exec(subPath);
  if (itemMatch) {
    const app = findMyApp(decodeURIComponent(itemMatch[1]));
    if (!app) return sendError(res, 404, 'This app was not found.');
    const itemId = decodeURIComponent(itemMatch[2]);
    const rows = myApps.items.get(app.id) ?? [];
    const row = rows.find((entry) => entry.id === itemId);
    if (method === 'PATCH') {
      if (!row) return sendError(res, 404, 'This item was not found.');
      const body = await readJson(req);
      const fieldError = checkMyAppFields(body.fields);
      if (fieldError) return sendError(res, 400, fieldError);
      for (const [key, value] of Object.entries(body.fields)) {
        if (value === null) delete row.fields[key];
        else row.fields[key] = value;
      }
      row.updatedAt = nowIso();
      app.updatedAt = nowIso();
      myAppsTouch();
      return sendJson(res, 200, { item: publicItem(app.id, row), revision: myApps.revision });
    }
    if (method === 'DELETE') {
      myApps.items.set(app.id, rows.filter((entry) => entry.id !== itemId));
      app.updatedAt = nowIso();
      myAppsTouch();
      return sendJson(res, 200, { ok: true, revision: myApps.revision });
    }
  }

  const picturesMatch = /^\/apps\/([^/]+)\/pictures$/.exec(subPath);
  if (picturesMatch && method === 'POST') {
    const app = findMyApp(decodeURIComponent(picturesMatch[1]));
    if (!app) return sendError(res, 404, 'This app was not found.');
    const buffer = await readBody(req);
    if (buffer.length === 0 || buffer.length > 1.5 * 1024 * 1024) return sendError(res, 413, 'The picture is too large.');
    const type = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!checkPictureBytes(buffer, type)) return sendError(res, 400, 'Send a JPEG, PNG or WebP picture.');
    const id = randomUUID();
    myApps.pictures.set(`${app.id}:${id}`, { buffer, type });
    myAppsTouch();
    return sendJson(res, 201, {
      picture: { id, appId: app.id, type, size: buffer.length, createdAt: nowIso() },
      reference: `picture:${id}`,
      revision: myApps.revision,
    });
  }

  const pictureMatch = /^\/apps\/([^/]+)\/pictures\/([^/]+)$/.exec(subPath);
  if (pictureMatch && method === 'GET') {
    const app = findMyApp(decodeURIComponent(pictureMatch[1]));
    if (!app) return sendError(res, 404, 'This app was not found.');
    const picture = myApps.pictures.get(`${app.id}:${decodeURIComponent(pictureMatch[2])}`);
    if (!picture) return sendError(res, 404, 'This picture was not found.');
    res.writeHead(200, { 'Content-Type': picture.type, 'Content-Length': picture.buffer.length });
    return res.end(picture.buffer);
  }

  return sendError(res, 404, 'Not found.');
}

// ---------------------------------------------------------------------------
// The agent's browser (TASK-18C B)
// ---------------------------------------------------------------------------

function browserCurrent() {
  const handoff = state.browserHandoff;
  if (handoff && !handoff.closed) {
    return {
      browserId: handoff.browserId,
      title: 'Mock page — example.com',
      status: 'waiting',
      lastActivityAt: handoff.openedAt,
    };
  }
  return state.currentBrowser;
}

function validateBrowserInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  if (input.type === 'mouse') {
    if (!['move', 'down', 'up'].includes(input.event)) return false;
    if (!Number.isFinite(input.x) || !Number.isFinite(input.y)) return false;
    if (input.x < 0 || input.x > 1 || input.y < 0 || input.y > 1) return false;
    if (input.button !== undefined && !['left', 'middle', 'right'].includes(input.button)) return false;
    return true;
  }
  if (input.type === 'wheel') {
    return (
      Number.isInteger(input.deltaX) &&
      Number.isInteger(input.deltaY) &&
      Math.abs(input.deltaX) <= 5000 &&
      Math.abs(input.deltaY) <= 5000
    );
  }
  if (input.type === 'text') {
    return typeof input.text === 'string' && input.text.length >= 1 && input.text.length <= 2000;
  }
  if (input.type === 'copy') return true;
  if (input.type === 'key') {
    return typeof input.key === 'string' && input.key.length <= 32 && /^[A-Za-z0-9+]+$/.test(input.key);
  }
  return false;
}

function browserDebugPayload() {
  const handoff = state.browserHandoff;
  return {
    currentBrowser: browserCurrent(),
    handoff: handoff
      ? {
          turnId: handoff.turnId,
          messageId: handoff.messageId,
          taskId: handoff.taskId,
          closed: handoff.closed,
          frames: handoff.frames,
          acked: state.browserAcked,
          loginSaved: handoff.loginSaved,
          navigation: handoff.navigation,
        }
      : null,
    inputs: state.browserInputs,
  };
}

async function handleBrowser(req, res, method, path, requestUrl) {
  if (NO_BROWSER) {
    return sendError(res, 404, 'This server has no browser. Update My Agent on your PC to use it.');
  }

  if (method === 'GET' && path === '/api/browser') {
    return sendJson(res, 200, { currentBrowser: browserCurrent() });
  }

  if (method === 'GET' && path === '/api/browser/screen') {
    const handoff = state.browserHandoff;
    if (handoff && !handoff.closed) {
      return sendError(res, 423, 'The browser handoff has the page now.');
    }
    if (!state.currentBrowser) {
      return sendError(res, 404, 'No browser page is open.');
    }
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': MOCK_BROWSER_PNG.length,
      'Cache-Control': 'no-store',
      'X-Screen-Captured-At': nowIso(),
      'X-Screen-State': 'active',
    });
    return res.end(MOCK_BROWSER_PNG);
  }

  if (method === 'GET' && path === '/api/browser-handoff/stream') {
    const turnId = requestUrl.searchParams.get('turnId') || '';
    const handoff = state.browserHandoff;
    if (!turnId) return sendError(res, 400, 'Send the turnId of the handoff.');
    if (!handoff || handoff.turnId !== turnId || handoff.closed) {
      return sendError(res, 423, 'The browser handoff has ended. Go back to the chat.');
    }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    const header = Buffer.alloc(4);
    header.writeUInt32BE(MOCK_BROWSER_PNG.length, 0);
    const zeroFrame = Buffer.alloc(4);
    let tick = 0;
    const sendFrame = () => {
      if (res.writableEnded || res.destroyed) return;
      res.write(header);
      res.write(MOCK_BROWSER_PNG);
      handoff.frames += 1;
    };
    sendFrame();
    const timer = setInterval(() => {
      if (res.writableEnded || res.destroyed || handoff.closed) {
        cleanup();
        if (!res.writableEnded) res.end();
        return;
      }
      tick += 1;
      // Every fourth frame is a zero-length keep-alive nudge.
      if (tick % 4 === 3) res.write(zeroFrame);
      else sendFrame();
    }, 250);
    timer.unref?.();
    const cleanup = () => clearInterval(timer);
    req.on('close', cleanup);
    res.on('close', cleanup);
    return;
  }

  if (method === 'POST' && path === '/api/browser-handoff/frame-ack') {
    const body = await readJson(req);
    const handoff = state.browserHandoff;
    if (!handoff || handoff.closed || handoff.turnId !== body.turnId) {
      return sendError(res, 423, 'The browser handoff has ended. Go back to the chat.');
    }
    state.browserAcked += 1;
    return sendJson(res, 200, { ok: true, origin: 'https://example.com/inbox' });
  }

  if (method === 'POST' && path === '/api/browser-handoff') {
    const body = await readJson(req);
    const handoff = state.browserHandoff;
    if (!handoff || handoff.closed || handoff.turnId !== body.turnId) {
      return sendError(res, 423, 'The browser handoff has ended. Go back to the chat.');
    }
    if (!Array.isArray(body.inputs) || body.inputs.length === 0 || body.inputs.length > 64) {
      return sendError(res, 400, 'Send one or more browser inputs.');
    }
    if (!body.inputs.every(validateBrowserInput)) {
      return sendError(res, 400, 'Invalid browser input.', 'invalid_input');
    }
    state.browserInputs.push({ at: nowIso(), inputs: body.inputs });
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && path === '/api/browser-handoff/done') {
    const body = await readJson(req);
    const handoff = state.browserHandoff;
    if (!handoff || handoff.closed || handoff.turnId !== body.turnId) {
      return sendError(res, 423, 'The browser handoff has ended. Go back to the chat.');
    }
    handoff.closed = true;
    handoff.closedAt = nowIso();
    const turn = state.turns.find((row) => row.id === handoff.turnId);
    if (turn) {
      turn.handoffMessageId = null;
      setTurn(turn.id, { status: 'succeeded' });
    }
    const task = findTask(handoff.taskId);
    if (task) {
      task.status = 'done';
      task.result = 'The owner signed in and returned control.';
      task.updatedAt = nowIso();
      task.closedAt = nowIso();
    }
    broadcast({ type: 'refresh' });
    return sendJson(res, 200, { ok: true, savableLogin: { host: handoff.savableHost } });
  }

  if (method === 'POST' && path === '/api/browser-handoff/save-login') {
    const body = await readJson(req);
    const handoff = state.browserHandoff;
    if (!handoff || handoff.turnId !== body.turnId) {
      return sendError(res, 423, 'The browser handoff has ended. Go back to the chat.');
    }
    if (!handoff.closed) return sendError(res, 409, 'Give control back before saving the login.');
    if (!handoff.savableHost) return sendError(res, 409, 'There is no login to save.');
    handoff.loginSaved = true;
    return sendJson(res, 200, { ok: true });
  }

  if (method === 'POST' && path === '/api/browser-handoff/navigate') {
    const body = await readJson(req);
    if (body.action !== 'back' && body.action !== 'reload') {
      return sendError(res, 400, 'Use back or reload.');
    }
    const handoff = state.browserHandoff;
    if (!handoff || handoff.closed || handoff.turnId !== body.turnId) {
      return sendError(res, 423, 'The browser handoff has ended. Go back to the chat.');
    }
    handoff.navigation.push(body.action);
    return sendJson(res, 200, { ok: true });
  }

  return sendError(res, 404, 'Not found.');
}

// ---------------------------------------------------------------------------
// Models, schedules and tasks helpers (TASK-18-MODELS)
// ---------------------------------------------------------------------------

const MOCK_KEY_PROVIDERS = new Set([
  'openai', 'anthropic', 'google', 'openrouter', 'hostinger', 'elevenlabs',
  'amazon-bedrock', 'google-vertex', 'azure', 'ant-ling', 'baseten', 'cerebras',
  'cloudflare-workers-ai', 'cloudflare-ai-gateway', 'deepseek', 'fireworks',
  'groq', 'huggingface', 'kimi-coding', 'meta', 'minimax', 'minimax-cn',
  'mistral', 'moonshotai', 'moonshotai-cn', 'nvidia', 'opencode', 'opencode-go',
  'qwen-token-plan', 'qwen-token-plan-cn', 'qwen-token-plan-individual',
  'radius', 'together', 'vercel-ai-gateway', 'xai', 'xiaomi',
  'xiaomi-token-plan-ams', 'xiaomi-token-plan-cn', 'xiaomi-token-plan-sgp',
  'zai', 'zai-coding-cn',
]);
const MOCK_OPENAI_REGIONS = new Set(['global', 'eu', 'us', 'au', 'ca', 'in', 'jp', 'sg', 'kr', 'ae', 'gb']);
const MOCK_EFFORTS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const MOCK_AZURE_MODELS = [
  { id: 'gpt-5-mini', name: 'GPT-5 mini' },
  { id: 'gpt-4.1-mini', name: 'GPT-4.1 mini' },
];

function mockModelsView() {
  return {
    connections: state.models.connections,
    selection: state.models.selection,
    routes: state.models.routes ?? {},
    backups: state.models.backups ?? [],
    light: null,
  };
}

function mockStrictBody(body, allowed) {
  return (
    body !== null &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    Object.keys(body).every((key) => allowed.includes(key))
  );
}

function mockLocalHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0') return true;
  if (host.endsWith('.local') || host.endsWith('.localhost')) return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  return false;
}

function mockEndpointAddress(address, requireHttps = true) {
  const value = String(address ?? '').trim();
  if (!value) return undefined;
  const withScheme =
    /^[a-z][a-z\d+.-]*:/i.test(value) && !/^[^/:]+:\d+(\/|$)/.test(value) ? value : `http://${value}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    return undefined;
  }
  if (!['http:', 'https:'].includes(url.protocol)) return undefined;
  if (url.username || url.password) return undefined;
  if (/[?#]/.test(url.href)) return undefined;
  if (requireHttps && url.protocol === 'http:' && !mockLocalHost(url.hostname)) return undefined;
  return url.href.replace(/\/+$/, '');
}

function mockAzureAddress(address) {
  const value = String(address ?? '').trim();
  if (!value) return undefined;
  const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  const clean = mockEndpointAddress(withScheme, true);
  if (!clean) return undefined;
  const url = new URL(clean);
  return url.pathname === '/' || url.pathname === '/openai' ? `${url.origin}/openai/v1` : clean;
}

function mockSelectionBodyProblem(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return 'Choose an available model and effort.';
  const keys = Object.keys(body).sort().join(',');
  if (keys !== 'connectionId,effort,modelId') return 'Choose an available model and effort.';
  if (typeof body.connectionId !== 'string' || !body.connectionId.trim()) return 'Choose an available model and effort.';
  if (typeof body.modelId !== 'string' || !body.modelId.trim() || body.modelId.length > 200) return 'Choose an available model and effort.';
  if (typeof body.effort !== 'string' || !MOCK_EFFORTS.has(body.effort)) return 'Choose an available model and effort.';
  const connection = state.models.connections.find((entry) => entry.id === body.connectionId);
  const model = connection?.status === 'connected'
    ? connection.models.find((entry) => entry.id === body.modelId)
    : undefined;
  if (!connection || !model || !model.efforts.includes(body.effort)) return 'Choose an available model and effort.';
  return null;
}

function mockProviderModels(provider, deployment) {
  if (provider === 'azure') {
    const id = deployment || 'gpt-5-mini';
    return [{ id, name: MOCK_AZURE_MODELS.find((entry) => entry.id === id)?.name ?? id, efforts: ['low', 'medium', 'high'], images: false, contextWindow: 128000 }];
  }
  const id = `${provider}/mock-model`;
  return [{ id, name: `${provider} mock model`, efforts: ['low', 'medium', 'high'], images: false, contextWindow: 128000, pricing: { input: 1, output: 2 } }];
}

function mockAddModelConnection(provider, label, models, keyEnding) {
  const connection = {
    id: randomUUID(),
    provider,
    method: 'api_key',
    label,
    status: 'connected',
    managed: false,
    models,
    ...(keyEnding ? { keyEnding } : {}),
  };
  state.models.connections.push(connection);
  if (!state.models.selection && models.length) {
    state.models.selection = { connectionId: connection.id, modelId: models[0].id, effort: 'medium' };
  }
  broadcast({ type: 'refresh' });
  return connection;
}

function mockKeyBodyProblem(body) {
  const allowed = ['provider', 'key', 'region', 'url', 'model', 'deployment', 'accountId', 'gatewayId', 'workspaceId'];
  if (!mockStrictBody(body, allowed)) return 'Check the supplied values.';
  if (typeof body.provider !== 'string' || !MOCK_KEY_PROVIDERS.has(body.provider)) return 'Check the supplied values.';
  if (typeof body.key !== 'string' || body.key.trim().length < 8 || body.key.trim().length > 32000) {
    return 'Check the supplied values.';
  }
  for (const [field, max] of [['region', 100], ['url', 2000], ['model', 200], ['deployment', 200], ['accountId', 100], ['gatewayId', 100], ['workspaceId', 100]]) {
    if (body[field] !== undefined && (typeof body[field] !== 'string' || body[field].trim().length > max)) {
      return 'Check the supplied values.';
    }
  }
  const region = typeof body.region === 'string' ? body.region.trim() : '';
  const url = typeof body.url === 'string' ? body.url.trim() : '';
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  const deployment = typeof body.deployment === 'string' ? body.deployment.trim() : '';
  const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : '';
  const gatewayId = typeof body.gatewayId === 'string' ? body.gatewayId.trim() : '';
  const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
  if (body.provider === 'openai' && region && !MOCK_OPENAI_REGIONS.has(region)) return 'Choose an OpenAI API region.';
  if (body.provider === 'anthropic' && workspaceId && (workspaceId.length > 100 || !/^[\x21-\x7e]+$/.test(workspaceId))) {
    return 'Enter a Workspace ID from the Claude Console.';
  }
  if (body.provider === 'amazon-bedrock' && (!region || !/^[a-z]{2}(?:-[a-z]+)+-\d{1,2}$/.test(region))) {
    return 'Enter an AWS Region, such as us-east-1.';
  }
  if (body.provider === 'cloudflare-workers-ai' || body.provider === 'cloudflare-ai-gateway') {
    if (!accountId || !/^[a-f0-9]{32}$/i.test(accountId)) return 'Enter your 32-character Cloudflare account ID.';
    if (body.provider === 'cloudflare-ai-gateway' && (!gatewayId || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(gatewayId))) {
      return 'Enter your Cloudflare AI Gateway ID.';
    }
  }
  if (body.provider === 'azure') {
    if (!url || !mockAzureAddress(url)) return 'Enter your Azure OpenAI endpoint, such as https://your-resource.openai.azure.com.';
    const target = deployment || model;
    if (!model || !target || !/^[\w.-]{1,64}$/.test(target)) return 'Choose the model and enter its deployment name.';
  }
  return null;
}

function mockPricingBodyProblem(body) {
  if (!mockStrictBody(body, ['modelId', 'pricing'])) return 'Check the supplied values.';
  if (typeof body.modelId !== 'string' || !body.modelId.trim() || body.modelId.length > 200) return 'Check the supplied values.';
  const pricing = body.pricing;
  if (pricing === null || pricing === 'free') return null;
  if (function (value) {
    return value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'cacheRead,cacheWrite,input,output' || Object.values(value).some((rate) => typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0 || rate > 1_000_000);
  }(pricing)) {
    return 'Enter a positive rate or choose Free / included.';
  }
  return null;
}

function mockScheduleTimingProblem(body) {
  if (!mockStrictBody(body, ['cron', 'runAt', 'timeZone'])) return 'Check the supplied values.';
  if (body.cron !== undefined) {
    if (typeof body.cron !== 'string' || !body.cron.trim() || body.cron.trim().split(/\s+/).length !== 5) return 'Enter a repeat rule with five parts.';
  }
  if (body.runAt !== undefined && body.runAt !== null) {
    if (typeof body.runAt !== 'string' || !Number.isFinite(Date.parse(body.runAt))) return 'Enter the date and time in full.';
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(body.runAt)) return 'Enter the date and time in full.';
  }
  if (body.timeZone !== undefined && (typeof body.timeZone !== 'string' || !body.timeZone.trim())) return 'Enter the time zone.';
  return null;
}

function mockTaskCommands(task) {
  if (task.id === 'task-done-1') {
    return [
      {
        id: '66666666-6666-4666-8666-666666666671',
        command: 'ls -la',
        state: 'finished',
        exitCode: 0,
        output: 'weekly-summary.md\nexpenses.csv\n',
        helper: false,
        startedAt: nowIso(-25 * 3600_000),
        finishedAt: nowIso(-25 * 3600_000 + 1500),
      },
    ];
  }
  return [];
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host || `localhost:${PORT}`}`);
  const path = requestUrl.pathname;
  const method = req.method || 'GET';

  res.setHeader('Access-Control-Allow-Origin', '');
  res.removeHeader('Access-Control-Allow-Origin');

  // Pretend OpenRouter page and callback for the one-tap mock flow. They are
  // opened by the browser without the app's bearer token.
  if (method === 'GET' && path === '/openrouter/auth') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(
      '<!doctype html><html><head><meta charset="utf-8"><title>OpenRouter</title></head><body><h1>OpenRouter (mock)</h1><p>This is the pretend OpenRouter page.</p><a href="/my-apps/openrouter/callback?code=mock">Connect</a></body></html>',
    );
  }
  if (method === 'GET' && path === '/my-apps/openrouter/callback') {
    const code = requestUrl.searchParams.get('code');
    const failed = requestUrl.searchParams.get('error') || !code;
    if (!failed) {
      myApps.media.key = 'sk-or-mock-connected-key';
      myApps.media.keyMeta = { checkedAt: nowIso(), limit: 50, remaining: 46.5 };
      myApps.media.revision += 1;
      myAppsTouch();
    }
    res.writeHead(302, {
      Location: `myagent:///media-settings?openrouter=${failed ? 'failed' : 'connected'}`,
      'Cache-Control': 'no-store',
    });
    return res.end();
  }

  // POST /api/access is open (the real engine checks the key in the body):
  // a candidate key gets 204 when it is right and 401 when it is wrong.
  if (method === 'POST' && path === '/api/access') {
    if (OLD_SERVER) return sendError(res, 404, 'Not found.');
    let accessBody;
    try {
      accessBody = await readJson(req);
    } catch {
      return sendError(res, 400, 'Invalid JSON body.');
    }
    if (
      !accessBody ||
      typeof accessBody !== 'object' ||
      Array.isArray(accessBody) ||
      typeof accessBody.key !== 'string' ||
      accessBody.key !== activeToken
    ) {
      return sendError(res, 401, 'This link is no longer valid.');
    }
    res.writeHead(204, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    return res.end();
  }

  // Every request needs the bearer token.
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (token !== activeToken) {
    if (wrongKeysPaused) {
      return sendError(res, 429, 'Too many wrong keys. Wait a moment and try again.');
    }
    return sendError(res, 401, 'Wrong access token.');
  }

  try {
    // My apps (miniapps) under /my-apps
    if (method === 'GET' && path === '/my-apps/health') {
      return sendJson(res, 200, { ok: true });
    }
    if (path.startsWith('/my-apps/api/')) {
      return await handleMyAppsApi(req, res, method, path.slice('/my-apps/api'.length), requestUrl);
    }
    if (method === 'POST' && path === '/mock/my-apps/add-item') {
      const body = await readJson(req);
      const name =
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim()
          : typeof body.text === 'string' && body.text.trim()
            ? body.text.trim()
            : 'Apples';
      const app = myApps.apps.find((entry) => entry.id === SHOPPING_APP_ID) ?? myApps.apps[0];
      if (!app) return sendError(res, 409, 'There is no app to add to.');
      const rows = myApps.items.get(app.id) ?? [];
      const row = {
        id: randomUUID(),
        appId: app.id,
        collection: typeof body.collection === 'string' && body.collection ? body.collection : 'shopping',
        fields: { name, done: false },
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
      rows.push(row);
      myApps.items.set(app.id, rows);
      app.updatedAt = nowIso();
      app.refreshedAt = nowIso();
      myAppsTouch();
      return sendJson(res, 201, { item: publicItem(app.id, row), revision: myApps.revision });
    }

    // Live updates
    if (method === 'GET' && path === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders?.();
      sseClients.add(res);
      res.write(': connected\n\n');
      // Give the client the current state right away.
      res.write(`data: ${JSON.stringify({ type: 'refresh' })}\n\n`);
      const activity = [...activeActivity.values()];
      if (activity.length) res.write(`data: ${JSON.stringify({ type: 'activity', items: activity })}\n\n`);
      const cleanup = () => sseClients.delete(res);
      req.on('close', cleanup);
      res.on('close', cleanup);
      return;
    }

    if (method === 'GET' && path === '/api/state') {
      return sendJson(res, 200, statePayload());
    }

    if (method === 'GET' && path === '/mock/browser') {
      return sendJson(res, 200, browserDebugPayload());
    }

    // Seeds an address-first discovery proposal (like connecting n8n) for TASK-18-APPS tests.
    if (method === 'POST' && path === '/mock/apps/address-proposal') {
      const body = await readJson(req);
      const service = typeof body?.service === 'string' ? body.service : 'n8n';
      const name = typeof body?.name === 'string' ? body.name : service;
      const id = randomUUID();
      state.mcpProposals.set(id, {
        id,
        service,
        name,
        catalogApp: true,
        needsAddress: true,
        paths: [],
        oauthStatus: null,
        oauthError: undefined,
        authorizationUrl: undefined,
        attempt: undefined,
        polls: 0,
        createdAt: Date.now(),
      });
      return sendJson(res, 200, { id, name, url: `/apps?connect=${id}` });
    }

    // Changes the active key while clients are connected. The next call with the
    // old key answers 401, or 429 "Too many wrong keys..." when the body has
    // "paused": true (TASK-18E). Uses the current key like every other route.
    if (method === 'POST' && path === '/mock/key') {
      const body = await readJson(req);
      const next = typeof body?.token === 'string' ? body.token.trim() : '';
      if (!next) return sendError(res, 400, 'Send the new token.');
      wrongKeysPaused = body?.paused === true;
      activeToken = next;
      dropAllStreams();
      return sendJson(res, 200, { ok: true, paused: wrongKeysPaused });
    }

    // Imitates a PC with or without speech to text (TASK-19A 4).
    if (method === 'POST' && path === '/mock/speech') {
      const body = await readJson(req);
      state.speechReady = body?.ready !== false;
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { ok: true, speechReady: state.speechReady });
    }

    // Seeds one morning brief schedule (OFF) and its answer with points for TASK-19B tests.
    if (method === 'POST' && path === '/mock/morning-brief') {
      let schedule = state.schedules.find((row) => row.title === 'Morning brief');
      if (!schedule) {
        schedule = {
          id: 'morning-brief-schedule',
          title: 'Morning brief',
          prompt: 'Give me a short morning brief from my connected apps.',
          kind: 'recurring',
          cron: '0 8 * * *',
          runAt: null,
          timeZone: 'UTC',
          enabled: false,
          revision: 1,
          nextRun: null,
          lastRun: null,
          activeRun: null,
          baselineObservation: null,
          watch: null,
          model: null,
          monthlyUsd: 0.02,
          runUsd: 0.02,
        };
        state.schedules.push(schedule);
      }
      const text =
        'Here is your morning brief.\n\n' +
        '- Dana asked about Friday. Reply by **11:00**.\n' +
        '- Your passport renewal is due. This is not urgent and can wait.\n' +
        '- پیام پشتیبانی رسید و پاسخ\u200cها را بررسی کنید.\n\n' +
        'Everything else is quiet.';
      const message = addChatMessage(null, 'assistant', text, { turnId: 'morning-brief-turn', scheduleId: schedule.id });
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { scheduleId: schedule.id, messageId: message.id });
    }

    // Seeds email, event, file and delete approval cards for TASK-19B tests.
    if (method === 'POST' && path === '/mock/approvals') {
      const emailBody = Array.from({ length: 12 }, (_, index) => `Line ${index + 1} of the email.`).join('\n');
      const email = addChatMessage(null, 'assistant', 'I prepared a reply to Dana.', {
        turnId: 'approval-email-turn',
        approval: {
          id: randomUUID(),
          state: 'pending',
          title: 'Send the reply to Dana',
          app: 'Gmail',
          slug: 'gmail',
          reason: 'unrequested',
          fields: [
            { label: 'To', value: 'dana@example.com' },
            { label: 'Subject', value: 'Re: Thursday meeting' },
          ],
          body: emailBody,
          decline: 'No, do not send it',
        },
      });
      const event = addChatMessage(null, 'assistant', 'I can add this event.', {
        turnId: 'approval-event-turn',
        approval: {
          id: randomUUID(),
          state: 'pending',
          title: 'Add the dentist visit to your calendar',
          app: 'Google Calendar',
          slug: 'google-calendar',
          fields: [
            { label: 'Date', value: '2026-01-08' },
            { label: 'Time', value: '10:00' },
            { label: 'Location', value: 'Clinic' },
          ],
        },
      });
      const file = addChatMessage(null, 'assistant', 'I can upload the file.', {
        turnId: 'approval-file-turn',
        approval: {
          id: randomUUID(),
          state: 'pending',
          title: 'Upload the contract',
          app: 'Drive',
          slug: 'drive',
          fields: [
            { label: 'Name', value: 'contract.pdf' },
            { label: 'Size', value: '1.2 MB' },
          ],
        },
      });
      const remove = addChatMessage(null, 'assistant', 'I can delete the old note.', {
        turnId: 'approval-delete-turn',
        approval: {
          id: randomUUID(),
          state: 'pending',
          title: 'Delete the old note',
          app: 'Notes',
          slug: 'notes',
          fields: [{ label: 'Name', value: 'Old note' }],
        },
      });
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { email: email.id, event: event.id, file: file.id, delete: remove.id });
    }

    if (
      path === '/api/browser' ||
      path.startsWith('/api/browser/') ||
      path === '/api/browser-handoff' ||
      path.startsWith('/api/browser-handoff/')
    ) {
      return await handleBrowser(req, res, method, path, requestUrl);
    }

    // This PC controls (TASK-18-PC): Computer use, Your Chrome, PC files.
    if (path === '/api/computer-use' || path.startsWith('/api/computer-use/')) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      const status = () => sqliteSafeComputerUseStatus();
      if (method === 'GET' && path === '/api/computer-use') return sendJson(res, 200, status());
      if (method === 'PATCH' && path === '/api/computer-use') {
        const body = await readJson(req);
        if (typeof body?.enabled !== 'boolean') return sendError(res, 400, 'Send enabled as true or false.');
        pcControls.computerUse.enabled = body.enabled;
        return sendJson(res, 200, status());
      }
      if (method === 'POST' && path === '/api/computer-use/permission') {
        const body = await readJson(req);
        if (body?.which !== 'accessibility' && body?.which !== 'screen') {
          return sendError(res, 400, 'Name accessibility or screen.');
        }
        pcControls.computerUse.permissions[body.which] = 'granted';
        return sendJson(res, 200, status());
      }
      if (method === 'DELETE' && path === '/api/computer-use/keep-out') {
        const body = await readJson(req);
        if (typeof body?.bundle !== 'string' || !body.bundle) {
          return sendError(res, 400, 'Name the app to let Nod use.');
        }
        pcControls.computerUse.keptOut = pcControls.computerUse.keptOut.filter((entry) => entry !== body.bundle);
        return sendJson(res, 200, status());
      }
      return sendError(res, 404, 'Not found.');
    }

    if (path === '/api/chrome-browser' || path.startsWith('/api/chrome-browser/')) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      const status = () => pcControls.chrome;
      if (method === 'GET' && path === '/api/chrome-browser') return sendJson(res, 200, status());
      if (method === 'PATCH' && path === '/api/chrome-browser') {
        const body = await readJson(req);
        if (typeof body?.enabled !== 'boolean' && typeof body?.allowAllSites !== 'boolean') {
          return sendError(res, 400, 'Send enabled or allowAllSites as true or false.');
        }
        if (typeof body.enabled === 'boolean') {
          pcControls.chrome.enabled = body.enabled;
          if (!body.enabled) pcControls.chrome.activeTab = null;
        }
        if (typeof body.allowAllSites === 'boolean') pcControls.chrome.allowAllSites = body.allowAllSites;
        return sendJson(res, 200, status());
      }
      if (method === 'POST' && path === '/api/chrome-browser/connect') {
        pcControls.chrome.enabled = true;
        pcControls.chrome.connected = true;
        return sendJson(res, 200, { ...status(), opened: false });
      }
      if (method === 'POST' && path === '/api/chrome-browser/disconnect') {
        pcControls.chrome.connected = false;
        pcControls.chrome.activeTab = null;
        return sendJson(res, 200, status());
      }
      if (method === 'POST' && path === '/api/chrome-browser/stop') {
        pcControls.chrome.activeTab = null;
        return sendJson(res, 200, status());
      }
      if (method === 'POST' && path === '/api/chrome-browser/allow-host') {
        const body = await readJson(req);
        const host = typeof body?.host === 'string' ? body.host.trim().toLowerCase().replace(/\.$/, '') : '';
        if (!host) return sendError(res, 400, 'Send a valid public host and mode (once or always).');
        if (!pcControls.chrome.allowedHosts.includes(host)) {
          pcControls.chrome.allowedHosts = [...pcControls.chrome.allowedHosts, host].sort();
        }
        return sendJson(res, 200, status());
      }
      if (method === 'DELETE' && path === '/api/chrome-browser/allow-host') {
        const body = await readJson(req);
        const host = typeof body?.host === 'string' ? body.host.trim().toLowerCase().replace(/\.$/, '') : '';
        if (!host) return sendError(res, 400, 'Name the website to remove.');
        pcControls.chrome.allowedHosts = pcControls.chrome.allowedHosts.filter((entry) => entry !== host);
        return sendJson(res, 200, status());
      }
      return sendError(res, 404, 'Not found.');
    }

    if (path === '/api/local-files/keep-out') {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      const status = () => ({ available: true, paths: [...pcControls.keepOut] });
      if (method === 'GET') return sendJson(res, 200, status());
      if (method === 'DELETE') {
        const body = await readJson(req);
        if (typeof body?.path !== 'string' || !body.path) {
          return sendError(res, 400, 'Name the folder to let Nod into.');
        }
        pcControls.keepOut = pcControls.keepOut.filter((entry) => entry !== body.path);
        return sendJson(res, 200, status());
      }
      return sendError(res, 404, 'Not found.');
    }

    if (method === 'GET' && path === '/api/channels') {
      // The engine's real shape (../nod/src/server/channels.ts): channels inside channels.
      return sendJson(res, 200, {
        channels: {
          ready: true,
          channels: [
            { provider: 'telegram', status: 'configured', available: true, ownerLinked: true, lastMessageAt: null },
            { provider: 'whatsapp', status: 'disabled', available: true, ownerLinked: false, lastMessageAt: null },
          ],
        },
        error: null,
        inbox: [],
        deliveries: [],
      });
    }

    if (method === 'POST' && path === '/api/bots') {
      const body = await readJson(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendError(res, 400, 'Send a chat name.');
      }
      const fields = Object.keys(body);
      const allowed = new Set(['name', 'model', 'source', 'job']);
      if (!fields.every((field) => allowed.has(field)) || !('name' in body)) {
        return sendError(res, 400, 'Send only the chat name and an optional model.');
      }
      if (body.job !== undefined && (typeof body.job !== 'string' || body.job.trim().length > 80)) {
        return sendError(res, 400, 'Use 80 characters or fewer for the job.');
      }
      const name = checkBotName(body.name);
      if (!name) {
        return sendError(res, 400, `Use letters or numbers in the name, up to ${BOT_NAME_LIMIT} characters.`);
      }
      if (!state.models.selection) {
        return sendError(res, 409, 'No model is connected. Open Model to sign in or add a key.');
      }
      let model = state.models.selection;
      if (body.model !== undefined) {
        const checked = checkBotModel(body.model);
        if (!checked.ok) return sendError(res, checked.status, checked.error);
        model = body.model;
      }
      const taken = name.toLowerCase();
      if (taken === 'nod' || state.bots.some((bot) => bot.name.trim().toLowerCase() === taken)) {
        return sendError(res, 409, 'That name is taken. Choose another name.');
      }
      const bot = {
        id: `bot-${randomUUID()}`,
        name,
        job: typeof body.job === 'string' ? body.job.trim() : '',
        instructions: '',
        avatar: '',
        model,
        createdAt: nowIso(),
        status: 'idle',
        question: null,
        lastMessage: null,
        latestReply: null,
      };
      state.bots.push(bot);
      addBotMessage(bot.id, 'assistant', `Hi, I am ${name}. What would you like to do?`);
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, bot);
    }

    const botPatchMatch = /^\/api\/bots\/([^/]+)$/.exec(path);
    if (method === 'PATCH' && botPatchMatch) {
      const botId = decodeURIComponent(botPatchMatch[1]);
      const bot = state.bots.find((entry) => entry.id === botId);
      if (!bot) return sendError(res, 404, 'This chat was removed.');
      const body = await readJson(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendError(res, 400, 'Send the fields to change.');
      }
      const allowed = new Set(['name', 'instructions', 'avatar', 'model', 'job']);
      const fields = Object.keys(body);
      if (fields.length === 0 || !fields.every((field) => allowed.has(field))) {
        return sendError(res, 400, 'Send only name, instructions, avatar or model.');
      }
      if (body.name !== undefined) {
        const name = checkBotName(body.name);
        if (!name) {
          return sendError(res, 400, `Use letters or numbers in the name, up to ${BOT_NAME_LIMIT} characters.`);
        }
        const taken = name.toLowerCase();
        if (
          taken === 'nod' ||
          state.bots.some((entry) => entry.id !== bot.id && entry.name.trim().toLowerCase() === taken)
        ) {
          return sendError(res, 409, 'That name is taken. Choose another name.');
        }
      }
      if (body.instructions !== undefined) {
        const checked = checkBotInstructions(body.instructions);
        if (!checked.ok) return sendError(res, 400, checked.error);
      }
      if (body.job !== undefined && (typeof body.job !== 'string' || body.job.trim().length > 80)) {
        return sendError(res, 400, 'Use 80 characters or fewer for the job.');
      }
      if (body.avatar !== undefined) {
        const checked = checkBotAvatar(body.avatar);
        if (!checked.ok) return sendError(res, 400, checked.error);
      }
      if (body.model !== undefined) {
        const checked = checkBotModel(body.model);
        if (!checked.ok) return sendError(res, checked.status, checked.error);
      }
      if (body.name !== undefined) bot.name = checkBotName(body.name);
      if (body.instructions !== undefined) bot.instructions = body.instructions.trim();
      if (body.job !== undefined) bot.job = body.job.trim();
      if (body.avatar !== undefined) bot.avatar = body.avatar;
      if (body.model !== undefined) bot.model = body.model;
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { ...bot });
    }

    if (method === 'DELETE' && botPatchMatch) {
      const botId = decodeURIComponent(botPatchMatch[1]);
      const index = state.bots.findIndex((entry) => entry.id === botId);
      if (index === -1) return sendError(res, 404, 'This chat was removed.');
      state.bots.splice(index, 1);
      state.botMessages.delete(botId);
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { ok: true });
    }

    const botMessagesMatch = /^\/api\/bots\/([^/]+)\/messages$/.exec(path);
    if (method === 'GET' && botMessagesMatch) {
      const botId = decodeURIComponent(botMessagesMatch[1]);
      if (!state.bots.some((bot) => bot.id === botId)) {
        return sendError(res, 404, 'This chat was not found.');
      }
      const list = botMessagesFor(botId);
      const before = requestUrl.searchParams.get('before');
      const beforeId = requestUrl.searchParams.get('beforeId');
      const pageSize = 60;
      let matching = list;
      if (before) {
        const index = list.findIndex(
          (message) => message.createdAt === before && (!beforeId || message.id === beforeId),
        );
        matching = index === -1 ? [] : list.slice(0, index);
      } else if (list.length > pageSize) {
        matching = list.slice(0, list.length - pageSize);
      }
      const page = matching.slice(-pageSize);
      const hasMore = matching.length > page.length;
      return sendJson(res, 200, { messages: page, hasMore });
    }

    if (method === 'GET' && path === '/api/messages/search') {
      const rawQuery = requestUrl.searchParams.get('q');
      const q = typeof rawQuery === 'string' ? rawQuery.trim() : '';
      if (!q || q.length > 200) {
        return sendError(res, 400, 'Type one or more words to search for.');
      }
      const botId = requestUrl.searchParams.get('botId');
      const list = botId ? botMessagesFor(botId) : state.messages;
      const lowered = q.toLowerCase();
      const hits = list
        .filter((message) => typeof message.text === 'string' && message.text.toLowerCase().includes(lowered))
        .slice()
        .sort((a, b) => {
          if (a.createdAt === b.createdAt) return a.id < b.id ? 1 : -1;
          return a.createdAt < b.createdAt ? 1 : -1;
        })
        .slice(0, 50)
        .map((message) => ({ ...message, snippet: mockSnippet(message.text, q) }));
      return sendJson(res, 200, hits);
    }

    const aroundMatch = /^\/api\/messages\/around\/([^/]+)$/.exec(path);
    if (method === 'GET' && aroundMatch) {
      const id = decodeURIComponent(aroundMatch[1]);
      const botId = requestUrl.searchParams.get('botId');
      const limitRaw = requestUrl.searchParams.get('limit');
      const limit = limitRaw === null ? 60 : Number(limitRaw);
      if (!Number.isInteger(limit) || limit < 1 || limit > 60) {
        return sendError(res, 400, 'Use a limit between 1 and 60.');
      }
      const list = botId ? botMessagesFor(botId) : state.messages;
      const hit = list.find((message) => message.id === id);
      if (!hit) return sendError(res, 404, 'Message not found.');
      if (limit === 1) return sendJson(res, 200, [hit]);
      const center = Date.parse(hit.createdAt) || 0;
      const window = 24 * 3600_000;
      const nearest = list
        .filter((message) => Math.abs((Date.parse(message.createdAt) || 0) - center) <= window)
        .slice()
        .sort((a, b) => {
          const da = Math.abs((Date.parse(a.createdAt) || 0) - center);
          const db = Math.abs((Date.parse(b.createdAt) || 0) - center);
          if (da !== db) return da - db;
          return a.id < b.id ? 1 : -1;
        })
        .slice(0, limit)
        .sort((a, b) => {
          if (a.createdAt === b.createdAt) return a.id < b.id ? -1 : 1;
          return a.createdAt < b.createdAt ? -1 : 1;
        });
      return sendJson(res, 200, nearest);
    }

    const reactionMatch = /^\/api\/messages\/([^/]+)\/reaction$/.exec(path);
    if (method === 'POST' && reactionMatch) {
      const id = decodeURIComponent(reactionMatch[1]);
      const body = await readJson(req);
      const fields = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
      if (fields.length !== 1 || fields[0] !== 'reaction') {
        return sendError(res, 400, 'Send only the reaction.');
      }
      const reaction = body.reaction;
      if (reaction !== null && !isMockReaction(reaction)) {
        return sendError(res, 400, 'Choose one emoji reaction.');
      }
      const message = findMessageById(id);
      if (!message) return sendError(res, 404, 'Message not found.');
      if (reaction === null) message.reaction = null;
      else message.reaction = reaction;
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { ok: true, reaction });
    }

    const dismissMessageMatch = /^\/api\/messages\/([^/]+)\/dismiss$/.exec(path);
    if (method === 'POST' && dismissMessageMatch) {
      await readBody(req).catch(() => undefined);
      const id = decodeURIComponent(dismissMessageMatch[1]);
      const message = findMessageById(id);
      if (!message || !message.answerChoices) {
        return sendError(res, 404, 'Question not found.', 'question_not_found', { code: 'question_not_found' });
      }
      const interaction = message.interaction ? state.interactions.get(message.interaction.id) : null;
      const open =
        message.answerChoicesPending === true &&
        !message.choiceAnswer &&
        (!message.interaction || (interaction ? interaction.status === 'open' : message.interaction.status === 'open'));
      if (!open) {
        return sendError(res, 409, 'This question is no longer open.', 'question_unavailable', {
          code: 'question_unavailable',
        });
      }
      message.answerChoicesPending = false;
      if (message.interaction) {
        message.interaction = { ...message.interaction, status: 'cancelled' };
        if (interaction) interaction.status = 'cancelled';
      }
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { messageId: id, status: 'cancelled' });
    }

    const passMatch = /^\/api\/messages\/([^/]+)\/pass$/.exec(path);
    if (method === 'POST' && passMatch) {
      await readBody(req).catch(() => undefined);
      const id = decodeURIComponent(passMatch[1]);
      const message = findMessageById(id);
      if (!message || message.role !== 'assistant' || message.presentation?.type !== 'pass') {
        return sendError(res, 404, 'Message not found.', 'pass_not_found', { code: 'pass_not_found' });
      }
      const targetId = message.presentation.botId;
      const target = state.bots.find((bot) => bot.id === targetId);
      if (!target) {
        return sendError(res, 404, 'This bot was removed.', 'bot_removed', { code: 'bot_removed' });
      }
      const prior = state.passed.get(id);
      if (prior) {
        return sendJson(res, 200, { botId: targetId, alreadySent: true, submitted: prior });
      }
      const passedMessage = addBotMessage(targetId, 'user', message.presentation.body || '', { passed: true });
      const turn = addTurn('user', targetId);
      passedMessage.turnId = turn.id;
      setTurn(turn.id, { status: 'succeeded' });
      const submitted = { threadId: state.threadId, turnId: turn.id, messageId: passedMessage.id };
      state.passed.set(id, submitted);
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { botId: targetId, alreadySent: false, submitted });
    }

    const selectInteractionMatch = /^\/api\/interactions\/([^/]+)\/select$/.exec(path);
    if (method === 'POST' && selectInteractionMatch) {
      const id = decodeURIComponent(selectInteractionMatch[1]);
      const body = await readJson(req);
      const fields = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
      if (
        fields.length !== 1 ||
        fields[0] !== 'optionIds' ||
        !Array.isArray(body.optionIds) ||
        body.optionIds.length < 1 ||
        body.optionIds.length > 6 ||
        !body.optionIds.every((entry) => typeof entry === 'string' && entry.length > 0)
      ) {
        return sendError(res, 400, 'Choose one or more available options.');
      }
      const record = state.interactions.get(id);
      if (!record) {
        return sendError(res, 404, 'Interaction not found.', 'interaction_not_found', { code: 'interaction_not_found', status: 'not_found' });
      }
      const optionIds = body.optionIds;
      if (
        record.status === 'selected' &&
        Array.isArray(record.selectedOptionIds) &&
        record.selectedOptionIds.length === optionIds.length &&
        optionIds.every((entry) => record.selectedOptionIds.includes(entry))
      ) {
        return sendJson(res, 200, {
          interactionId: record.id,
          status: 'selected',
          selectedOptionIds: record.selectedOptionIds,
          alreadySelected: true,
        });
      }
      if (record.status !== 'open') {
        return sendError(res, 409, 'This card is no longer open for selection.', 'interaction_closed', {
          code: 'interaction_closed',
          status: record.status,
        });
      }
      if (record.validUntil && Date.parse(record.validUntil) < Date.now()) {
        record.status = 'expired';
        const expiredMessage = findMessageById(record.messageId);
        if (expiredMessage?.interaction) expiredMessage.interaction = { ...expiredMessage.interaction, status: 'expired' };
        return sendError(res, 409, 'This card option has expired.', 'interaction_expired', {
          code: 'interaction_expired',
          status: 'expired',
        });
      }
      const unique = [...new Set(optionIds)];
      const selected = record.options.filter((option) => unique.includes(option.id));
      if (
        unique.length !== optionIds.length ||
        selected.length !== unique.length ||
        (!record.multiple && selected.length !== 1)
      ) {
        return sendError(res, 400, 'Choose an available option.', 'interaction_invalid_option', {
          code: 'interaction_invalid_option',
          status: record.status,
        });
      }
      record.status = 'selected';
      record.selectedOptionIds = unique;
      const message = findMessageById(record.messageId);
      if (message) {
        message.answerChoicesPending = false;
        message.choiceAnswer = { choiceIds: unique, text: selected.map((option) => option.label).join('\n') };
        if (message.interaction) {
          message.interaction = { ...message.interaction, status: 'selected', selectedOptionIds: unique };
        }
      }
      const answerText = selected
        .map((option) => (option.description ? `${option.label}: ${option.description}` : option.label))
        .join('\n');
      const answerMessage = addChatMessage(record.botId ?? null, 'user', answerText, {
        replyToMessageId: record.messageId,
        cardAnswer: true,
        ...(message?.interaction ? { replyTo: { id: message.id, role: 'assistant', text: message.text, isQuote: true } } : {}),
      });
      const turn = addTurn('user', record.botId ?? null);
      answerMessage.turnId = turn.id;
      setTurn(turn.id, { status: 'succeeded' });
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, {
        interactionId: record.id,
        status: 'selected',
        selectedOptionIds: unique,
        alreadySelected: false,
        submitted: { threadId: state.threadId, turnId: turn.id, messageId: answerMessage.id },
      });
    }

    const dismissInteractionMatch = /^\/api\/interactions\/([^/]+)\/dismiss$/.exec(path);
    if (method === 'POST' && dismissInteractionMatch) {
      await readBody(req).catch(() => undefined);
      const id = decodeURIComponent(dismissInteractionMatch[1]);
      const record = state.interactions.get(id);
      if (!record) {
        return sendError(res, 404, 'Interaction not found.', 'interaction_not_found', { code: 'interaction_not_found', status: 'not_found' });
      }
      if (record.status === 'cancelled') {
        return sendJson(res, 200, { interactionId: record.id, status: 'cancelled', alreadyCancelled: true });
      }
      if (record.status !== 'open') {
        return sendError(res, 409, 'This card is no longer open.', 'interaction_closed', {
          code: 'interaction_closed',
          status: record.status,
        });
      }
      record.status = 'cancelled';
      const message = findMessageById(record.messageId);
      if (message) {
        message.answerChoicesPending = false;
        if (message.interaction) message.interaction = { ...message.interaction, status: 'cancelled' };
      }
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { interactionId: record.id, status: 'cancelled', alreadyCancelled: false });
    }

    if (method === 'POST' && path === '/api/conversation/restart-context') {
      const body = await readJson(req);
      const fields = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body).sort() : [];
      if (
        fields.join(',') !== 'threadId,turnId' ||
        typeof body.threadId !== 'string' ||
        typeof body.turnId !== 'string'
      ) {
        return sendError(res, 400, 'Send threadId and turnId.');
      }
      if (body.threadId !== state.threadId) {
        return sendError(res, 409, 'This conversation has been reset. Reload it before continuing.');
      }
      if (!state.turns.some((turn) => turn.id === body.turnId)) {
        return sendError(res, 409, 'This conversation has moved on. Try again.');
      }
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && path === '/api/conversation/reset') {
      const body = await readJson(req);
      const fields = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
      const allowed = new Set(['threadId', 'forget']);
      if (
        !fields.length ||
        !fields.every((field) => allowed.has(field)) ||
        typeof body.threadId !== 'string' ||
        (body.forget !== undefined && typeof body.forget !== 'boolean')
      ) {
        return sendError(res, 400, 'Send threadId and an optional forget flag.');
      }
      if (body.threadId !== state.threadId) {
        return sendError(res, 409, 'This conversation has been reset. Reload it before continuing.');
      }
      const previousThreadId = state.threadId;
      const threadId = randomUUID();
      state.threadId = threadId;
      state.messages = [];
      state.turns = [];
      state.interactions.clear();
      state.passed.clear();
      for (const bot of state.bots) {
        if (bot.status === 'working' || bot.status === 'needs_you') {
          bot.status = 'idle';
          bot.question = null;
        }
      }
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { ok: true, threadId, previousThreadId });
    }

    if (method === 'POST' && path === '/api/link-preview/opened') {
      const body = await readJson(req);
      const fields = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
      const allowed = new Set(['url', 'source', 'position']);
      if (
        !fields.length ||
        !fields.every((field) => allowed.has(field)) ||
        typeof body.url !== 'string' ||
        body.url.length > 2048 ||
        !['text', 'preview', 'tooltip', 'player'].includes(body.source) ||
        (body.position !== undefined &&
          (typeof body.position !== 'number' || !Number.isInteger(body.position) || body.position < 1 || body.position > 100))
      ) {
        return sendError(res, 400, 'Send a link and where it was opened.');
      }
      res.writeHead(204);
      return res.end();
    }

    if (method === 'GET' && path === '/api/messages') {
      const before = requestUrl.searchParams.get('before');
      const beforeId = requestUrl.searchParams.get('beforeId');
      const pageSize = 10;
      let list = state.messages;
      if (before) {
        const index = state.messages.findIndex(
          (message) => message.createdAt === before && (!beforeId || message.id === beforeId),
        );
        list = index === -1 ? [] : state.messages.slice(0, index);
      } else if (state.messages.length > pageSize) {
        list = state.messages.slice(0, state.messages.length - pageSize);
      }
      const page = list.slice(-pageSize);
      const hasMore = list.length > page.length;
      return sendJson(res, 200, { messages: page, hasMore });
    }

    if (method === 'POST' && path === '/api/messages') {
      return await handleMessage(req, res, res);
    }

    if (method === 'POST' && path === '/api/messages/audio') {
      return await handleAudio(req, res, res);
    }

    if (method === 'POST' && path === '/api/thread/stop') {
      const body = await readJson(req).catch(() => ({}));
      const stopBotId = typeof body.botId === 'string' && body.botId ? body.botId : null;
      const stopAll = body.all === true;
      if (stopBotId && !state.bots.some((bot) => bot.id === stopBotId)) {
        return sendError(res, 404, 'This chat was not found.');
      }
      const matches = (botId) => (stopAll ? true : stopBotId ? botId === stopBotId : !botId);
      for (const turn of state.turns) {
        if (!matches(turn.botId ?? null)) continue;
        if (turn.status === 'queued' || turn.status === 'running') {
          turn.status = 'cancelled';
          turn.finishedAt = nowIso();
          turn.error = 'Stopped by you.';
        }
      }
      for (const task of state.tasks) {
        if (!matches(task.botId ?? null)) continue;
        if (task.status === 'working' || task.status === 'queued') {
          task.status = 'cancelled';
          task.cancelReason = 'owner_stopped';
          task.closedAt = nowIso();
          task.updatedAt = nowIso();
        }
      }
      for (const schedule of state.schedules) {
        if (schedule.activeRun && (stopAll || (stopBotId && schedule.botId === stopBotId))) {
          schedule.activeRun = null;
        }
      }
      for (const bot of state.bots) {
        if (matches(bot.id) && bot.status === 'working') bot.status = 'idle';
      }
      for (const [turnId, item] of [...activeActivity.entries()]) {
        if (matches(item.botId ?? null)) activeActivity.delete(turnId);
      }
      const remaining = [...activeActivity.values()];
      broadcast({ type: 'activity', items: remaining });
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && path === '/api/uploads') {
      return await handleUpload(req, res);
    }

    if (method === 'POST' && path === '/api/uploads/renew') {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      const body = await readJson(req);
      if (!mockStrictBody(body, ['ids']) || !Array.isArray(body.ids) || body.ids.length > 100 || !body.ids.every((id) => typeof id === 'string' && UUID_RE.test(id))) {
        return sendError(res, 400, 'Check the supplied values.');
      }
      const renewed = [];
      for (const id of body.ids) {
        const record = state.artifactStore.get(id);
        if (record && !record.deleted) {
          renewed.push(artifactViewRecord(record));
          continue;
        }
        const entry = state.artifacts.find((row) => row.artifact.id === id || row.id === id);
        if (entry) renewed.push(entry.artifact);
      }
      return sendJson(res, 200, renewed);
    }

    const taskMatch = /^\/api\/tasks\/([^/]+)$/.exec(path);
    if (method === 'GET' && taskMatch) {
      const task = findTask(decodeURIComponent(taskMatch[1]));
      if (!task) return sendError(res, 404, 'This goal was not found.');
      const events = (task.steps ?? []).slice(0, task.stepIndex ?? 0).map((summary, index) => ({
        id: `${task.id}-ev-${index}`,
        type: 'step',
        summary,
        site: null,
        runId: null,
        parentRunId: null,
        createdAt: nowIso(-(task.steps.length - index) * 60_000),
      }));
      if (task.result) {
        events.push({
          id: `${task.id}-ev-result`,
          type: 'result',
          summary: task.result,
          site: null,
          runId: null,
          parentRunId: null,
          createdAt: task.closedAt || task.updatedAt,
        });
      }
      return sendJson(res, 200, { task, events });
    }

    // Tasks: full list, commands, model and schedule draft (TASK-18-MODELS).
    if (method === 'GET' && path === '/api/tasks') {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      return sendJson(res, 200, state.tasks);
    }

    const taskCommandsMatch = /^\/api\/tasks\/([^/]+)\/commands$/.exec(path);
    if (method === 'GET' && taskCommandsMatch) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      const task = findTask(decodeURIComponent(taskCommandsMatch[1]));
      if (!task) return sendError(res, 404, 'Task not found.');
      return sendJson(res, 200, { commands: mockTaskCommands(task) });
    }

    const taskModelMatch = /^\/api\/tasks\/([^/]+)\/model$/.exec(path);
    if (method === 'PUT' && taskModelMatch) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      const task = findTask(decodeURIComponent(taskModelMatch[1]));
      if (!task) return sendError(res, 404, 'Task not found.');
      const body = await readJson(req);
      if (!mockStrictBody(body, ['model']) || !('model' in body)) return sendError(res, 400, 'Check the supplied values.');
      if (body.model !== null) {
        const problem = mockSelectionBodyProblem(body.model);
        if (problem) return sendError(res, 400, problem);
      }
      task.model = body.model;
      task.updatedAt = nowIso();
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, task);
    }

    const taskDraftMatch = /^\/api\/tasks\/([^/]+)\/schedule-draft$/.exec(path);
    if (method === 'GET' && taskDraftMatch) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      const task = findTask(decodeURIComponent(taskDraftMatch[1]));
      if (!task || task.status !== 'done') return sendError(res, 404, 'Completed task not found.');
      const prompt = [task.title, task.doneWhen, task.result].filter((part) => typeof part === 'string' && part.trim()).join('\n\n');
      return sendJson(res, 200, { title: task.title, prompt, omittedSensitive: false, hasAttachments: false });
    }

    const taskStopMatch = /^\/api\/tasks\/([^/]+)\/stop$/.exec(path);
    if (method === 'POST' && taskStopMatch) {
      await readBody(req).catch(() => undefined);
      const task = findTask(decodeURIComponent(taskStopMatch[1]));
      if (!task) return sendError(res, 404, 'This goal was not found.');
      task.status = 'cancelled';
      task.cancelReason = 'owner_stopped';
      task.closedAt = nowIso();
      task.updatedAt = nowIso();
      task.now = 'Stopped by you.';
      for (const turn of state.turns) {
        const matchesTaskTurn = task.turnId ? turn.id === task.turnId : Boolean(task.messageId && turn.id === task.messageId);
        if ((turn.status === 'queued' || turn.status === 'running') && matchesTaskTurn) {
          turn.status = 'cancelled';
          turn.finishedAt = nowIso();
          turn.error = 'Stopped by you.';
        }
      }
      for (const [turnId, item] of [...activeActivity.entries()]) {
        if (item.taskId === task.id) activeActivity.delete(turnId);
      }
      broadcast({ type: 'activity', items: [...activeActivity.values()] });
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'GET' && path === '/api/preferences') {
      return sendJson(res, 200, state.preferences);
    }

    if (method === 'PATCH' && path === '/api/preferences') {
      const body = await readJson(req);
      const allowed = ['proactivePaused'];
      for (const key of allowed) {
        if (body && typeof body[key] === 'boolean') state.preferences[key] = body[key];
      }
      if (body && Object.prototype.hasOwnProperty.call(body, 'speechVoice')) {
        const voice = body.speechVoice;
        if (voice !== null && !(typeof voice === 'string' && state.speech.voices.some((item) => item.id === voice))) {
          return sendError(res, 400, 'Choose an available voice.');
        }
        state.preferences.speechVoice = voice;
      }
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, state.preferences);
    }

    // Profile, onboarding, access key and speech settings (TASK-18-ACCOUNT).
    if (
      path === '/api/session' ||
      path === '/api/account' ||
      path === '/api/account/model-setup' ||
      path === '/api/account/welcome' ||
      path === '/api/onboarding/profile' ||
      path === '/api/onboarding/suggestions' ||
      path === '/api/speech' ||
      path === '/api/speech/voices/refresh' ||
      path === '/api/speech/prepare' ||
      path === '/api/speech/preview'
    ) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      if (method === 'GET' && path === '/api/session') {
        return sendJson(res, 200, mockSessionPayload());
      }
      if (method === 'PATCH' && path === '/api/account') {
        const body = await readJson(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return sendError(res, 400, 'Enter valid account settings.');
        }
        const keys = Object.keys(body);
        const allowed = new Set([
          'name',
          'theme',
          'onboardingCompleted',
          'usageData',
          'traces',
          'teamBotsNotified',
          'teamBotsDismissed',
          'botsIntroSeen',
          'toolOutputRetentionDays',
        ]);
        if (!keys.every((key) => allowed.has(key))) {
          return sendError(res, 400, 'Send only the account settings to change.');
        }
        if (body.theme !== undefined && !['light', 'dark', 'system'].includes(body.theme)) {
          return sendError(res, 400, 'Enter valid account settings.');
        }
        for (const flag of ['onboardingCompleted', 'teamBotsNotified', 'teamBotsDismissed', 'botsIntroSeen']) {
          if (body[flag] !== undefined && body[flag] !== true) {
            return sendError(res, 400, 'Enter valid account settings.');
          }
        }
        for (const flag of ['usageData', 'traces']) {
          if (body[flag] !== undefined && typeof body[flag] !== 'boolean') {
            return sendError(res, 400, 'Enter valid account settings.');
          }
        }
        if (
          body.toolOutputRetentionDays !== undefined &&
          ![0, 7, 30, 90].includes(body.toolOutputRetentionDays)
        ) {
          return sendError(res, 400, 'Enter valid account settings.');
        }
        if (body.name !== undefined) {
          if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 80) {
            return sendError(res, 400, 'Enter a name.');
          }
        }
        if (body.traces === true && !state.account.capabilities.traces) {
          return sendError(res, 400, 'Conversation traces are not available here.');
        }
        if (body.name !== undefined) state.account.user.name = body.name.trim();
        for (const key of [
          'theme',
          'onboardingCompleted',
          'usageData',
          'traces',
          'teamBotsNotified',
          'teamBotsDismissed',
          'botsIntroSeen',
          'toolOutputRetentionDays',
        ]) {
          if (body[key] !== undefined) state.account.settings[key] = body[key];
        }
        return sendJson(res, 200, mockSessionPayload());
      }
      if (method === 'POST' && path === '/api/account/model-setup') {
        const body = await readJson(req);
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
          return sendError(res, 400, 'Send an empty body.');
        }
        if (state.account.settings.onboardingCompleted) {
          return sendError(res, 409, 'Setup is already complete.');
        }
        if (!state.modelConfigured) {
          return sendError(res, 409, 'Connect an AI provider before continuing.');
        }
        return sendJson(res, 200, { ok: true });
      }
      if (method === 'POST' && path === '/api/account/welcome') {
        const body = await readJson(req);
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
          return sendError(res, 400, 'Send an empty body.');
        }
        if (!state.account.settings.onboardingCompleted) {
          return sendError(res, 409, 'Finish setup first.');
        }
        return sendJson(res, 200, { ok: true });
      }
      if (method === 'POST' && path === '/api/onboarding/profile') {
        const body = await readJson(req);
        const problem = mockOnboardingProfileProblem(body);
        if (problem) return sendError(res, 400, problem);
        return sendJson(res, 200, { ok: true, shared: false });
      }
      if (method === 'POST' && path === '/api/onboarding/suggestions') {
        const body = await readJson(req);
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
          return sendError(res, 400, 'Send an empty body.');
        }
        return sendJson(res, 202, { ok: true });
      }
      if (method === 'GET' && path === '/api/speech') {
        return sendJson(res, 200, mockSpeechPayload());
      }
      if (method === 'POST' && path === '/api/speech/voices/refresh') {
        const body = await readJson(req);
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) {
          return sendError(res, 400, 'Send an empty body.');
        }
        state.speech.voicesRefreshed += 1;
        return sendJson(res, 200, mockSpeechPayload());
      }
      if (method === 'POST' && path === '/api/speech/prepare') {
        const body = (await readJson(req)) ?? {};
        if (typeof body !== 'object' || Array.isArray(body)) {
          return sendError(res, 400, 'Send locale or inputOnly.');
        }
        const keys = Object.keys(body);
        if (!keys.every((key) => key === 'locale' || key === 'inputOnly')) {
          return sendError(res, 400, 'Send only locale and inputOnly.');
        }
        if (body.locale !== undefined && (typeof body.locale !== 'string' || body.locale.length > 35)) {
          return sendError(res, 400, 'Enter a short locale.');
        }
        if (body.inputOnly !== undefined && typeof body.inputOnly !== 'boolean') {
          return sendError(res, 400, 'inputOnly must be true or false.');
        }
        if (body.inputOnly === true) state.speech.localInput = { state: 'ready' };
        else {
          state.speech.local = { state: 'ready' };
          state.speech.localInput = { state: 'ready' };
        }
        return sendJson(res, 200, {
          local: { ...state.speech.local },
          localInput: { ...state.speech.localInput },
          transcription: true,
          transcriptionFormat: 'wav',
        });
      }
      if (method === 'POST' && path === '/api/speech/preview') {
        const body = await readJson(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return sendError(res, 400, 'Choose an available voice.');
        }
        const keys = Object.keys(body);
        if (!keys.every((key) => key === 'voice' || key === 'locale')) {
          return sendError(res, 400, 'Send only voice and locale.');
        }
        if (body.voice !== null && (typeof body.voice !== 'string' || body.voice.length > 128)) {
          return sendError(res, 400, 'Choose an available voice.');
        }
        if (body.locale !== undefined && (typeof body.locale !== 'string' || body.locale.length > 35)) {
          return sendError(res, 400, 'Enter a short locale.');
        }
        const chosenId = body.voice ?? state.speech.defaultVoice;
        if (!state.speech.voices.some((voice) => voice.id === chosenId)) {
          return sendError(res, 400, 'Choose an available voice.');
        }
        if (state.speech.preview) {
          return sendError(res, 409, 'A voice preview is already playing.');
        }
        state.speech.preview = true;
        try {
          await new Promise((resolve) => setTimeout(resolve, 200));
          const audio = mockWavBytes();
          res.writeHead(200, {
            'Content-Type': 'audio/wav',
            'Content-Length': audio.length,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          return res.end(audio);
        } finally {
          state.speech.preview = false;
        }
      }
      return sendError(res, 404, 'Not found.');
    }

    if (method === 'GET' && path === '/api/schedules') {
      promoteConnections();
      return sendJson(res, 200, state.schedules);
    }

    if (method === 'POST' && path === '/api/schedules') {
      const body = await readJson(req);
      if (!body || typeof body.title !== 'string' || !body.title.trim() || typeof body.prompt !== 'string' || !body.prompt.trim()) {
        return sendError(res, 400, 'A schedule needs a title and a prompt.');
      }
      const schedule = {
        id: randomUUID(),
        title: body.title.trim(),
        prompt: body.prompt.trim(),
        kind: body.kind === 'once' ? 'once' : 'recurring',
        cron: typeof body.cron === 'string' ? body.cron : null,
        runAt: typeof body.runAt === 'string' ? body.runAt : null,
        timeZone: typeof body.timeZone === 'string' ? body.timeZone : 'UTC',
        enabled: body.enabled !== false,
        revision: 1,
        nextRun: body.kind === 'once' ? body.runAt ?? null : nowIso(24 * 3600_000),
        lastRun: null,
        activeRun: null,
        baselineObservation: null,
        watch: null,
        model: null,
        monthlyUsd: 0.02,
        runUsd: 0.02,
      };
      state.schedules.push(schedule);
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, schedule);
    }

    if (method === 'GET' && path === '/api/schedules/ideas') {
      return sendJson(res, 200, {
        ideas: [
          { title: 'Plan my week', when: 'Every Monday at 8:00', app: 'Google Calendar' },
          { title: 'Tidy my inbox', when: 'Every weekday at 17:00', app: 'Gmail' },
          { title: 'Summarize my unread email', when: 'Every morning at 7:30', app: 'Gmail' },
        ],
      });
    }

    const scheduleMatch = /^\/api\/schedules\/([^/]+)$/.exec(path);
    if (scheduleMatch && method === 'PATCH') {
      const body = await readJson(req);
      const schedule = scheduleDetail(decodeURIComponent(scheduleMatch[1]));
      if (!schedule) return sendError(res, 404, 'This schedule was not found.');
      const hasChange =
        typeof body.enabled === 'boolean' ||
        typeof body.cron === 'string' ||
        typeof body.timeZone === 'string' ||
        typeof body.title === 'string' ||
        typeof body.prompt === 'string';
      if (!hasChange || (body.enabled !== undefined && typeof body.enabled !== 'boolean')) {
        return sendError(res, 400, 'Send enabled, cron or other schedule fields with expectedRevision.');
      }
      if (body.expectedRevision !== undefined && body.expectedRevision !== schedule.revision) {
        return sendError(res, 409, 'This schedule changed somewhere else. Reload and try again.');
      }
      if (schedule.failsPause && body.enabled === false) {
        return sendError(res, 503, 'This schedule could not be paused. Try again.');
      }
      if (typeof body.enabled === 'boolean') schedule.enabled = body.enabled;
      if (typeof body.cron === 'string') schedule.cron = body.cron;
      if (typeof body.timeZone === 'string') schedule.timeZone = body.timeZone;
      if (typeof body.title === 'string' && body.title.trim()) schedule.title = body.title.trim();
      if (typeof body.prompt === 'string' && body.prompt.trim()) schedule.prompt = body.prompt.trim();
      schedule.revision += 1;
      schedule.nextRun = schedule.enabled ? schedule.nextRun || nowIso(24 * 3600_000) : null;
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, schedule);
    }
    if (scheduleMatch && method === 'DELETE') {
      const index = state.schedules.findIndex((row) => row.id === decodeURIComponent(scheduleMatch[1]));
      if (index === -1) return sendError(res, 404, 'This schedule was not found.');
      state.schedules.splice(index, 1);
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { ok: true });
    }

    const scheduleRunMatch = /^\/api\/schedules\/([^/]+)\/run$/.exec(path);
    if (method === 'POST' && scheduleRunMatch) {
      await readBody(req).catch(() => undefined);
      const schedule = scheduleDetail(decodeURIComponent(scheduleRunMatch[1]));
      if (!schedule) return sendError(res, 404, 'This schedule was not found.');
      if (schedule.activeRun) return sendError(res, 409, 'This schedule is already running.');
      schedule.activeRun = {
        runId: randomUUID(),
        turnId: randomUUID(),
        status: 'running',
        questionMessageId: null,
      };
      broadcast({ type: 'refresh' });
      setTimeout(() => {
        if (schedule.activeRun) schedule.activeRun = null;
        appendRun(schedule, 'succeeded');
        broadcast({ type: 'refresh' });
      }, 1200);
      return sendJson(res, 200, { started: true });
    }

    // Schedules: model, preview and stop run (TASK-18-MODELS).
    const scheduleModelMatch = /^\/api\/schedules\/([^/]+)\/model$/.exec(path);
    if (method === 'PUT' && scheduleModelMatch) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      const schedule = scheduleDetail(decodeURIComponent(scheduleModelMatch[1]));
      if (!schedule) return sendError(res, 404, 'This schedule was not found.');
      const body = await readJson(req);
      if (!mockStrictBody(body, ['model']) || !('model' in body)) return sendError(res, 400, 'Check the supplied values.');
      if (body.model !== null) {
        const problem = mockSelectionBodyProblem(body.model);
        if (problem) return sendError(res, 400, problem);
      }
      schedule.model = body.model;
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, schedule);
    }

    const schedulePreviewMatch = /^\/api\/schedules\/([^/]+)\/preview$/.exec(path);
    if (method === 'POST' && schedulePreviewMatch) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      const schedule = scheduleDetail(decodeURIComponent(schedulePreviewMatch[1]));
      if (!schedule) return sendError(res, 404, 'This schedule was not found.');
      const body = await readJson(req);
      const problem = mockScheduleTimingProblem(body);
      if (problem) return sendError(res, 400, problem);
      const runAt = typeof body.runAt === 'string' ? body.runAt : schedule.runAt;
      const kind = body.cron ? 'recurring' : body.runAt ? 'once' : schedule.kind;
      if (kind === 'once' && (!runAt || new Date(runAt) <= new Date())) return sendJson(res, 200, { nextRun: null });
      const nextRun =
        kind === 'once'
          ? new Date(runAt).toISOString()
          : schedule.nextRun && new Date(schedule.nextRun) > new Date()
            ? schedule.nextRun
            : nowIso(24 * 3600_000);
      return sendJson(res, 200, { nextRun });
    }

    const scheduleStopMatch = /^\/api\/schedules\/([^/]+)\/runs\/([^/]+)\/stop$/.exec(path);
    if (method === 'POST' && scheduleStopMatch) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      await readBody(req).catch(() => undefined);
      const schedule = scheduleDetail(decodeURIComponent(scheduleStopMatch[1]));
      const turnId = decodeURIComponent(scheduleStopMatch[2]);
      if (!schedule) return sendError(res, 404, 'This schedule was not found.');
      const run = state.scheduleRuns.find((entry) => entry.scheduleId === schedule.id && entry.turnId === turnId);
      const active = schedule.activeRun && schedule.activeRun.turnId === turnId;
      if (!run && !active) return sendError(res, 404, 'Schedule run not found.');
      if (active) schedule.activeRun = null;
      for (const turn of state.turns) {
        if ((turn.id === turnId || turn.id === run?.turnId) && (turn.status === 'queued' || turn.status === 'running' || turn.status === 'waiting')) {
          turn.status = 'cancelled';
          turn.finishedAt = nowIso();
          turn.error = 'Stopped by you.';
        }
      }
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'GET' && path === '/api/schedule-runs') {
      return sendJson(res, 200, { runs: state.scheduleRuns, nextCursor: null });
    }

    const artifactVersionsMatch = /^\/api\/artifacts\/([^/]+)\/versions$/.exec(path);
    if (method === 'GET' && artifactVersionsMatch) {
      const id = decodeURIComponent(artifactVersionsMatch[1]);
      const record = state.artifactStore.get(id);
      if (!record || record.deleted) return sendError(res, 404, 'Artifact not found.');
      if (!record.groupId) return sendJson(res, 200, { versions: [] });
      const versions = [...state.artifactStore.values()]
        .filter((entry) => entry.groupId === record.groupId && !entry.deleted)
        .sort((a, b) => (b.version ?? 0) - (a.version ?? 0))
        .map((entry) => ({
          version: entry.version ?? 1,
          createdAt: entry.createdAt,
          artifact: artifactViewRecord(entry),
        }));
      return sendJson(res, 200, { versions });
    }

    const artifactMetadataMatch = /^\/api\/artifacts\/([^/]+)\/metadata$/.exec(path);
    if (method === 'GET' && artifactMetadataMatch) {
      const id = decodeURIComponent(artifactMetadataMatch[1]);
      const record = state.artifactStore.get(id);
      if (!record || record.deleted) return sendError(res, 404, 'File not found.');
      return sendJson(res, 200, artifactViewRecord(record));
    }

    const artifactEditMatch = /^\/api\/artifacts\/([^/]+)$/.exec(path);
    if (method === 'PUT' && artifactEditMatch) {
      const id = decodeURIComponent(artifactEditMatch[1]);
      const record = state.artifactStore.get(id);
      if (!record || record.deleted) return sendError(res, 404, 'File not found.');
      const body = await readBody(req);
      const parts = parseMultipart(body, req.headers['content-type']);
      if (!parts || parts.length !== 1 || parts[0].name !== 'file') {
        return sendError(res, 400, 'Choose a file to save.');
      }
      const file = parts[0];
      if (!file.data.length) return sendError(res, 400, 'The file is empty.');
      const uploadedName = typeof file.filename === 'string' && file.filename.trim() ? file.filename.trim() : record.name;
      if (!record.groupId) {
        record.groupId = randomUUID();
        record.version = 1;
        record.name = uploadedName;
        record.type = loggedArtifactType(record.mimeType, record.name);
        record.title = record.title || artifactTypeTitle(record.name);
        if (file.data.length !== record.buffer.length) {
          record.buffer = file.data;
          record.artifact = { ...record.artifact, size: file.data.length };
        }
        broadcast({ type: 'refresh' });
        return sendJson(res, 200, artifactViewRecord(record));
      }
      const group = [...state.artifactStore.values()].filter(
        (entry) => entry.groupId === record.groupId && !entry.deleted,
      );
      const latest = group.sort((a, b) => (b.version ?? 0) - (a.version ?? 0))[0];
      if (!latest) return sendError(res, 404, 'File not found.');
      if (latest.artifact.id !== record.artifact.id) {
        return sendError(res, 409, 'A newer version of this file exists. Open the latest version before saving.');
      }
      const newId = randomUUID();
      const artifact = {
        id: newId,
        name: uploadedName,
        mimeType: record.mimeType,
        size: file.data.length,
        url: `/api/artifacts/${newId}`,
      };
      const next = {
        artifact,
        buffer: file.data,
        mimeType: record.mimeType,
        name: uploadedName,
        createdAt: nowIso(),
        groupId: record.groupId,
        version: (latest.version ?? 1) + 1,
        title: record.title || artifactTypeTitle(uploadedName),
        type: loggedArtifactType(record.mimeType, uploadedName),
        deleted: false,
      };
      state.artifactStore.set(newId, next);
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, artifactViewRecord(next));
    }

    if (method === 'DELETE' && artifactEditMatch) {
      const id = decodeURIComponent(artifactEditMatch[1]);
      const record = state.artifactStore.get(id);
      if (!record || record.deleted) return sendError(res, 404, 'Artifact not found.');
      if (record.groupId) {
        for (const entry of state.artifactStore.values()) {
          if (entry.groupId === record.groupId) entry.deleted = true;
        }
      } else {
        record.deleted = true;
      }
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { ok: true });
    }

    const artifactFileMatch = /^\/api\/artifacts\/([^/]+)$/.exec(path);
    if (method === 'GET' && artifactFileMatch) {
      const id = decodeURIComponent(artifactFileMatch[1]);
      const record = state.artifactStore.get(id);
      if (record) {
        if (record.deleted) return sendError(res, 404, 'This file was not found.');
        res.writeHead(200, {
          'Content-Type': record.mimeType,
          'Content-Length': record.buffer.length,
          'Cache-Control': 'private, no-store',
        });
        return res.end(record.buffer);
      }
      const file = state.artifactFiles.get(id);
      if (file && /^image\//i.test(file.mimeType)) {
        res.writeHead(200, {
          'Content-Type': file.mimeType,
          'Content-Length': file.buffer.length,
          'Cache-Control': 'private, no-store',
        });
        return res.end(file.buffer);
      }
      const entry = state.artifacts.find((row) => row.id === id);
      if (entry) {
        const contentId = /\/api\/artifacts\/([^/]+)\/content$/.exec(entry.artifact.url)?.[1];
        const content = contentId ? state.artifactFiles.get(contentId) : null;
        if (content) {
          res.writeHead(200, {
            'Content-Type': content.mimeType,
            'Content-Length': content.buffer.length,
          });
          return res.end(content.buffer);
        }
      }
      return sendError(res, 404, 'This file was not found.');
    }

    const artifactContentMatch = /^\/api\/artifacts\/([^/]+)\/content$/.exec(path);
    if (method === 'GET' && artifactContentMatch) {
      const file = state.artifactFiles.get(decodeURIComponent(artifactContentMatch[1]));
      if (!file) return sendError(res, 404, 'This file was not found.');
      res.writeHead(200, {
        'Content-Type': file.mimeType,
        'Content-Length': file.buffer.length,
        'Content-Disposition': `inline; filename="${file.name.replace(/"/g, '')}"`,
      });
      return res.end(file.buffer);
    }

    if (method === 'GET' && path === '/api/artifacts') {
      const q = (requestUrl.searchParams.get('q') || '').trim().toLowerCase();
      const type = requestUrl.searchParams.get('type') || '';
      const sort = requestUrl.searchParams.get('sort') || 'newest';
      const before = requestUrl.searchParams.get('before') || '';
      let list = [...state.artifacts];
      if (q) {
        list = list.filter(
          (entry) =>
            entry.title.toLowerCase().includes(q) ||
            entry.artifact.name.toLowerCase().includes(q) ||
            entry.type.includes(q),
        );
      }
      if (type) list = list.filter((entry) => entry.type === type);
      list.sort((a, b) => {
        if (sort === 'title') return a.title.localeCompare(b.title);
        if (sort === 'oldest') return a.createdAt.localeCompare(b.createdAt);
        return b.createdAt.localeCompare(a.createdAt);
      });
      if (before) {
        const [createdAt, id] = before.split('_');
        if (sort === 'title') {
          list = list.filter((entry) => entry.title.localeCompare(createdAt) > 0 || (entry.title === createdAt && entry.id > (id || '')));
        } else {
          const compare = sort === 'oldest' ? 1 : -1;
          list = list.filter((entry) => {
            const diff = entry.createdAt.localeCompare(createdAt);
            return diff * compare > 0 || (diff === 0 && entry.id > (id || ''));
          });
        }
      }
      const page = list.slice(0, 50);
      return sendJson(res, 200, { artifacts: page });
    }

    if (method === 'GET' && path === '/api/apps') {
      promoteConnections();
      return sendJson(res, 200, state.connections);
    }

    if (method === 'GET' && path === '/api/apps/catalog') {
      return sendJson(res, 200, appCatalog);
    }

    // Apps discovery, custom MCP servers, real icons and setup status (TASK-18-APPS).
    const isNewAppsRoute =
      path === '/api/apps/mcp' ||
      path.startsWith('/api/apps/mcp/') ||
      path === '/api/apps/setup-status' ||
      path === '/api/apps/setup-return' ||
      path === '/api/apps/setup-cancel' ||
      path.startsWith('/api/apps/discovery/') ||
      /^\/api\/apps\/[^/]+\/icon$/.test(path) ||
      /^\/api\/apps\/catalog\/[^/]+\/icon$/.test(path);
    if (OLD_SERVER && isNewAppsRoute) return sendError(res, 404, 'Not found.');

    const catalogIconMatch = /^\/api\/apps\/catalog\/([^/]+)\/icon$/.exec(path);
    if (method === 'GET' && catalogIconMatch) {
      const slug = decodeURIComponent(catalogIconMatch[1]);
      const known = appCatalog.some((app) => app.slug === slug);
      const png = known ? mockAppLogoPng(slug) : null;
      if (!png) return sendError(res, 404, 'The app icon is unavailable.');
      return sendAppIcon(res, png);
    }

    const connectedIconMatch = /^\/api\/apps\/([^/]+)\/icon$/.exec(path);
    if (method === 'GET' && connectedIconMatch) {
      const id = decodeURIComponent(connectedIconMatch[1]);
      const connection = state.connections.find((item) => item.connectionId === id);
      if (!connection) return sendError(res, 404, 'The app icon is unavailable.');
      const png = mockAppLogoPng(connection.slug) ?? mockGenericIconPng();
      return sendAppIcon(res, png);
    }

    if (method === 'POST' && path === '/api/apps/setup-status') {
      const body = await readJson(req);
      const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
      const hashes = body?.hashes;
      const validHashes =
        Array.isArray(hashes) &&
        hashes.length >= 1 &&
        hashes.length <= 100 &&
        hashes.every((hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash));
      const validIds =
        body?.connectionIds === undefined ||
        (Array.isArray(body.connectionIds) &&
          body.connectionIds.length <= 100 &&
          body.connectionIds.every(
            (id) => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
          ));
      const validPairing =
        body?.pairingUrl === undefined ||
        (typeof body.pairingUrl === 'string' && body.pairingUrl.length <= 16000 && /^https?:\/\//i.test(body.pairingUrl));
      if (
        keys.some((key) => !['hashes', 'connectionIds', 'pairingUrl'].includes(key)) ||
        !validHashes ||
        !validIds ||
        !validPairing
      ) {
        return sendError(res, 400, 'Send a list of setup links to check.');
      }
      const completed = [];
      const apps = [];
      for (const hash of hashes) {
        const setup = state.pendingSetups.get(hash);
        if (!setup) continue;
        if (setup.completed) completed.push(hash);
        else if (setup.available) {
          apps.push({ hash, slug: setup.slug, name: setup.name, available: true });
        }
      }
      return sendJson(res, 200, { completed, apps });
    }

    if (method === 'POST' && path === '/api/apps/setup-return') {
      const body = await readJson(req);
      const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
      if (
        keys.sort().join(',') !== 'hash,returnTo' ||
        typeof body?.hash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(body.hash) ||
        body?.returnTo !== 'desktop'
      ) {
        return sendError(res, 400, 'Send the setup link and where the owner returns.');
      }
      if (!state.pendingSetups.has(body.hash) || state.pendingSetups.get(body.hash).completed) {
        return sendError(res, 409, 'This sign-in link is no longer available.');
      }
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && path === '/api/apps/setup-cancel') {
      const body = await readJson(req);
      const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
      if (
        keys.join(',') !== 'hash' ||
        typeof body?.hash !== 'string' ||
        !/^[a-f0-9]{64}$/.test(body.hash)
      ) {
        return sendError(res, 400, 'Send the setup link to cancel.');
      }
      const setup = state.pendingSetups.get(body.hash);
      if (setup) {
        setup.available = false;
        state.connecting.delete(setup.slug);
      }
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && path === '/api/apps/mcp') {
      const body = await readJson(req);
      const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
      const name = typeof body?.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
      if (
        keys.some((key) => !['name', 'endpoint', 'auth', 'clientIdRequired'].includes(key)) ||
        !name ||
        name.length > 80 ||
        /[\p{Cc}\p{Cf}]/u.test(name)
      ) {
        return sendError(res, 400, 'Enter a name of 1 to 80 characters.');
      }
      const endpoint = mockMcpEndpoint(body?.endpoint);
      if (!endpoint.ok) return sendError(res, 400, endpoint.error);
      if (!['oauth', 'bearer', 'x-api-key'].includes(body?.auth)) {
        return sendError(res, 400, 'Enter a name, server URL and authentication method.');
      }
      if (body?.clientIdRequired !== undefined && typeof body.clientIdRequired !== 'boolean') {
        return sendError(res, 400, 'Enter a name, server URL and authentication method.');
      }
      if (body?.clientIdRequired === true && body.auth !== 'oauth') {
        return sendError(res, 400, 'Enter a name, server URL and authentication method.');
      }
      const id = randomUUID();
      const service = `mcp-${createHash('sha256').update(endpoint.endpoint).digest('hex').slice(0, 24)}`;
      state.mcpProposals.set(id, {
        id,
        service,
        name,
        catalogApp: false,
        needsAddress: false,
        paths: [
          {
            kind: 'mcp',
            endpoint: endpoint.endpoint,
            auth: body.auth,
            ...(body.clientIdRequired === true ? { clientIdRequired: true } : {}),
          },
        ],
        oauthStatus: null,
        oauthError: undefined,
        authorizationUrl: undefined,
        attempt: undefined,
        polls: 0,
        createdAt: Date.now(),
      });
      return sendJson(res, 200, { id, name });
    }

    const mcpEditMatch = /^\/api\/apps\/mcp\/([^/]+)$/.exec(path);
    if (method === 'PATCH' && mcpEditMatch) {
      const service = decodeURIComponent(mcpEditMatch[1]);
      if (!/^mcp-[0-9a-f]{24}$/.test(service) || appCatalog.some((app) => app.slug === service)) {
        return sendError(res, 404, 'This custom MCP server is unavailable.');
      }
      const body = await readJson(req);
      const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
      const name = typeof body?.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
      if (keys.join(',') !== 'name' || !name || name.length > 80 || /[\p{Cc}\p{Cf}]/u.test(name)) {
        return sendError(res, 400, 'To rename this server, enter a name of 1 to 80 characters.');
      }
      const saved = state.mcpServers.get(service);
      if (!saved) return sendError(res, 404, 'This custom MCP server is unavailable.');
      saved.name = name;
      for (const connection of state.connections) {
        if (connection.slug === service) connection.name = name;
      }
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { name });
    }

    const discoveryMatch = /^\/api\/apps\/discovery\/([^/]+)$/.exec(path);
    const discoveryActionMatch = /^\/api\/apps\/discovery\/([^/]+)\/(instance|authorize|complete)$/.exec(path);
    if (discoveryMatch || discoveryActionMatch) {
      const id = decodeURIComponent((discoveryMatch ?? discoveryActionMatch)[1]);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
        return sendError(res, 400, 'This connection request is not valid.');
      }
      const proposal = state.mcpProposals.get(id);
      if (!proposal) return sendError(res, 404, 'This connection request expired.');
      if (method === 'GET' && discoveryMatch) {
        if (proposal.oauthStatus === 'pending') {
          proposal.polls = (proposal.polls ?? 0) + 1;
          if (proposal.polls >= 2) {
            proposal.oauthStatus = 'connected';
            mockSaveMcpConnection(proposal, proposal.accountName ?? proposal.name);
          }
        }
        return sendJson(res, 200, mockDiscoveryPayload(proposal));
      }
      const action = discoveryActionMatch?.[2];
      if (method === 'POST' && action) {
        const body = await readJson(req);
        const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
        if (action === 'instance') {
          if (
            keys.some((key) => !['instanceUrl', 'clientId', 'token', 'returnTo'].includes(key)) ||
            typeof body?.instanceUrl !== 'string' ||
            body.instanceUrl.trim().length < 3 ||
            body.instanceUrl.length > 2048 ||
            (body.clientId !== undefined && (typeof body.clientId !== 'string' || !body.clientId.trim() || body.clientId.length > 500)) ||
            (body.token !== undefined && (typeof body.token !== 'string' || body.token.trim().length < 8 || body.token.length > 8192)) ||
            (body.returnTo !== undefined && !['apps', 'onboarding', 'window', 'desktop'].includes(body.returnTo))
          ) {
            return sendError(res, 400, 'Enter the server address.');
          }
          if (!proposal.needsAddress || proposal.paths.length) {
            return sendError(res, 400, 'This connection does not take an address.');
          }
          const typed = body.instanceUrl.trim();
          if (/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) && !/^https?:\/\//i.test(typed)) {
            return sendError(res, 400, `Enter an http or https address for ${proposal.name}.`);
          }
          if (/[?#]/.test(typed)) {
            return sendError(res, 400, `Enter your ${proposal.name} address without ? or #.`);
          }
          let instanceUrl;
          try {
            instanceUrl = new URL(/^https?:\/\//i.test(typed) ? typed : `https://${typed}`);
          } catch {
            return sendError(res, 400, `Enter your ${proposal.name} address, such as https://you.app.n8n.cloud.`);
          }
          if (!instanceUrl.hostname || instanceUrl.username || instanceUrl.password) {
            return sendError(res, 400, `Enter your ${proposal.name} address, such as https://you.app.n8n.cloud.`);
          }
          const host = instanceUrl.hostname.toLowerCase();
          const local =
            host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' ||
            host.endsWith('.local') || /^10\./.test(host) || /^192\.168\./.test(host) ||
            /^172\.(1[6-9]|2\d|3[01])\./.test(host) || !host.includes('.');
          if (instanceUrl.protocol === 'http:' && !local) {
            return sendError(res, 400, `Use a public HTTPS address for ${proposal.name}.`);
          }
          const typedPath = instanceUrl.pathname.replace(/\/+$/, '');
          const servicePath = typedPath.endsWith('/mcp') ? typedPath : `${typedPath}/mcp`;
          const endpoint = `${instanceUrl.origin}${servicePath}`;
          proposal.paths = [
            {
              kind: 'mcp',
              endpoint,
              auth: body.token ? 'bearer' : 'oauth',
              id: proposal.id,
            },
          ];
          proposal.accountName = instanceUrl.host;
          if (body.token) {
            proposal.oauthStatus = null;
            mockSaveMcpConnection(proposal, proposal.accountName);
            state.mcpProposals.delete(id);
            return sendJson(res, 200, { ok: true, continued: false });
          }
          const attempt = mockAttempt();
          proposal.oauthStatus = 'pending';
          proposal.oauthError = undefined;
          proposal.attempt = attempt;
          proposal.authorizationUrl = `https://auth.example.com/oauth/authorize?client_id=my-agent&state=${attempt}`;
          proposal.polls = 0;
          return sendJson(res, 200, { url: proposal.authorizationUrl, attempt });
        }
        if (action === 'authorize') {
          if (
            keys.some((key) => !['clientId', 'returnTo', 'restart', 'restartAttempt'].includes(key)) ||
            (body?.clientId !== undefined && (typeof body.clientId !== 'string' || !body.clientId.trim() || body.clientId.length > 500)) ||
            (body?.returnTo !== undefined && !['apps', 'onboarding', 'window', 'desktop'].includes(body.returnTo)) ||
            (body?.restart !== undefined && typeof body.restart !== 'boolean') ||
            (body?.restartAttempt !== undefined && body.restartAttempt !== null && (typeof body.restartAttempt !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.restartAttempt)))
          ) {
            return sendError(res, 400, 'This sign-in could not be started.');
          }
          const path = proposal.paths[0];
          if (!path || path.kind === 'cli' || path.auth !== 'oauth') {
            return sendError(res, 400, 'This connection uses a token.');
          }
          if (proposal.oauthStatus === 'connected') {
            return sendError(res, 409, 'This app is already connected.');
          }
          if (proposal.oauthStatus === 'completing') {
            return sendError(res, 409, 'Sign-in is finishing. Wait a moment.');
          }
          if (proposal.authorizationUrl && proposal.attempt && !body?.restart) {
            return sendJson(res, 200, { url: proposal.authorizationUrl, attempt: proposal.attempt });
          }
          const attempt = mockAttempt();
          proposal.oauthStatus = 'pending';
          proposal.oauthError = undefined;
          proposal.attempt = attempt;
          proposal.authorizationUrl = `https://auth.example.com/oauth/authorize?client_id=my-agent&state=${attempt}`;
          proposal.polls = 0;
          return sendJson(res, 200, { url: proposal.authorizationUrl, attempt });
        }
        if (action === 'complete') {
          if (keys.some((key) => !['token', 'accountName'].includes(key))) {
            return sendError(res, 400, 'Enter the account name and token.');
          }
          const tokenValid =
            typeof body?.token === 'string'
              ? body.token.trim().length >= 1 && body.token.length <= 8192
              : body?.token &&
                typeof body.token === 'object' &&
                !Array.isArray(body.token) &&
                Object.values(body.token).every((value) => typeof value === 'string' && value.trim().length >= 1);
          const accountName = typeof body?.accountName === 'string' ? body.accountName.trim() : '';
          if (!tokenValid || !accountName || accountName.length > 200) {
            return sendError(res, 400, 'Enter the account name and token.');
          }
          const path = proposal.paths[0];
          if (path?.auth === 'oauth') {
            return sendError(res, 400, 'Use the service sign-in link.');
          }
          if (typeof body.token === 'string' && body.token.trim() === 'bad-token') {
            return sendError(res, 409, 'The connection could not be verified: The service did not confirm access.');
          }
          mockSaveMcpConnection(proposal, accountName);
          state.mcpProposals.delete(id);
          return sendJson(res, 200, { ok: true, continued: false });
        }
      }
    }

    const logoMatch = /^\/api\/apps\/([^/]+)\/logo$/.exec(path);
    if (method === 'GET' && logoMatch) {
      const slug = decodeURIComponent(logoMatch[1]);
      if (process.env.MOCK_VERBOSE === '1') console.log(`logo request: ${slug} auth=${req.headers.authorization ? 'yes' : 'no'}`);
      const png = mockAppLogoPng(slug);
      if (!png) return sendError(res, 404, 'This app has no logo.');
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': png.length });
      return res.end(png);
    }

    const connectMatch = /^\/api\/apps\/([^/]+)\/connect$/.exec(path);
    if (method === 'POST' && connectMatch) {
      const body = await readJson(req);
      const slug = decodeURIComponent(connectMatch[1]);
      const info = appCatalog.find((app) => app.slug === slug);
      if (!info) return sendError(res, 404, 'This app was not found.');
      if (slug === 'n8n' || slug === 'notion') {
        return sendError(res, 400, `${info.name} needs your workspace address or token. Ask in chat to connect it.`);
      }
      if (body.returnTo !== 'window') return sendError(res, 400, 'Send returnTo: "window".');
      state.connecting.set(slug, Date.now() + 4000);
      const signInPath = `/mock-signin/${encodeURIComponent(slug)}`;
      for (const candidate of [`${signInPath}`, `http://${req.headers.host ?? `127.0.0.1:${PORT}`}${signInPath}`]) {
        state.pendingSetups.set(mockHash(candidate), {
          slug,
          name: info.name,
          available: true,
          completed: false,
        });
      }
      return sendJson(res, 200, { url: signInPath });
    }

    const disconnectMatch = /^\/api\/apps\/([^/]+)\/accounts\/([^/]+)\/disconnect$/.exec(path);
    if (method === 'POST' && disconnectMatch) {
      await readBody(req).catch(() => undefined);
      const slug = decodeURIComponent(disconnectMatch[1]);
      const existing = state.connections.find((c) => c.slug === slug);
      if (!existing) return sendError(res, 404, 'This app is not connected.');
      existing.status = 'disconnected';
      existing.connectionId = undefined;
      existing.accountId = undefined;
      existing.accountName = undefined;
      existing.triggersEnabled = false;
      state.connecting.delete(slug);
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { ok: true });
    }

    // The sign-in page opened in the browser. It tells the owner to come back.
    const signinMatch = /^\/mock-signin\/([^/]+)$/.exec(path);
    if (method === 'GET' && signinMatch) {
      const slug = decodeURIComponent(signinMatch[1]);
      const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mock sign-in</title></head><body style="font-family:sans-serif;padding:24px;background:#F7F6F1;color:#252821"><h1 style="font-size:24px">Mock sign-in</h1><p>This is the mock sign-in page for <strong>${slug}</strong>.</p><p>Go back to My Agent. The app will finish the connection by itself.</p></body></html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    if (path === '/api/memory' || path.startsWith('/api/memory/')) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
    }

    if (method === 'GET' && path === '/api/memory') {
      return sendJson(res, 200, memoryPayload());
    }

    if (method === 'GET' && path === '/api/memory/export') {
      const now = new Date();
      const payload = memoryExportMarkdown(now);
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': `attachment; filename="nod-memory-${now.toISOString().slice(0, 10)}.md"`,
        'Content-Length': Buffer.byteLength(payload),
      });
      return res.end(payload);
    }

    if (method === 'POST' && path === '/api/memory/import') {
      const body = await readJson(req);
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== 'notes') ||
        !Array.isArray(body.notes)
      ) {
        return sendError(res, 400, 'Send a list of notes.');
      }
      const areas = ['about', 'preferences', 'people', 'routines', 'lessons'];
      let added = 0;
      let existing = 0;
      let skipped = 0;
      for (const entry of body.notes) {
        if (
          !entry ||
          typeof entry !== 'object' ||
          Array.isArray(entry) ||
          typeof entry.area !== 'string' ||
          !areas.includes(entry.area) ||
          typeof entry.text !== 'string'
        ) {
          skipped += 1;
          continue;
        }
        const text = entry.text.trim();
        if (!text || text.length > 4000) {
          skipped += 1;
          continue;
        }
        const key = (value) => value.trim().toLowerCase().replace(/\s+/g, ' ');
        if (state.memoryNotes.some((note) => note.area === entry.area && key(note.text) === key(text))) {
          existing += 1;
          continue;
        }
        const slugBase = text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
        let slug = slugBase || `note-${Date.now()}`;
        while (state.memoryNotes.some((note) => note.path === `${entry.area}/${slug}`)) {
          slug = `${slugBase || 'note'}-${Math.floor(Math.random() * 1000)}`;
        }
        state.memoryNotes.push({
          path: `${entry.area}/${slug}`,
          area: entry.area,
          text,
          status: 'stated',
          updated: nowIso(),
          edited: nowIso(),
          expires: null,
          learnedFrom: null,
          sources: [],
        });
        added += 1;
      }
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(undefined, { imported: { added, existing, skipped } }));
    }

    if (method === 'POST' && path === '/api/memory/notes') {
      const body = await readJson(req);
      const areas = ['about', 'preferences', 'people', 'routines', 'lessons'];
      if (!areas.includes(body.area) || typeof body.text !== 'string' || !body.text.trim()) {
        return sendError(res, 400, 'Send an area and some text.');
      }
      const slugBase = body.text
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24);
      let slug = slugBase || `note-${Date.now()}`;
      while (state.memoryNotes.some((note) => note.path === `${body.area}/${slug}`)) {
        slug = `${slugBase || 'note'}-${Math.floor(Math.random() * 1000)}`;
      }
      const path = `${body.area}/${slug}`;
      state.memoryNotes.push({
        path,
        area: body.area,
        text: body.text.trim(),
        status: 'stated',
        updated: nowIso(),
        edited: nowIso(),
        expires: null,
        learnedFrom: null,
        sources: [],
      });
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(path));
    }

    const noteArchiveMatch = /^\/api\/memory\/notes\/([^/]+)\/([^/]+)\/archive$/.exec(path);
    if (noteArchiveMatch && method === 'POST') {
      const area = decodeURIComponent(noteArchiveMatch[1]);
      const slug = decodeURIComponent(noteArchiveMatch[2]);
      await readBody(req).catch(() => undefined);
      const index = state.memoryNotes.findIndex((row) => row.path === `${area}/${slug}`);
      if (index === -1) return sendError(res, 404, 'This note is no longer in memory.');
      const [note] = state.memoryNotes.splice(index, 1);
      state.memoryArchive.unshift({
        path: note.path,
        area: note.area,
        text: note.text,
        reason: 'manual',
        by: 'You',
        archived: nowIso(),
        sources: note.sources,
      });
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(note.path));
    }

    if (method === 'POST' && path === '/api/memory/archive/restore') {
      const body = await readJson(req);
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== 'path' && key !== 'archived') ||
        typeof body.path !== 'string' ||
        !body.path.trim() ||
        typeof body.archived !== 'string' ||
        !body.archived.trim()
      ) {
        return sendError(res, 400, 'Send the note path and its archive time.');
      }
      const index = state.memoryArchive.findIndex(
        (entry) => entry.path === body.path && entry.archived === body.archived,
      );
      if (index === -1) return sendError(res, 404, 'This note is no longer in the archive.');
      const item = state.memoryArchive[index];
      const key = (value) => value.trim().toLowerCase().replace(/\s+/g, ' ');
      if (state.memoryNotes.some((note) => note.area === item.area && key(note.text) === key(item.text))) {
        return sendError(res, 400, 'You already have this note.');
      }
      const [area, ...rest] = item.path.split('/');
      const baseSlug = rest.join('/') || 'note';
      let slug = baseSlug;
      let counter = 2;
      while (state.memoryNotes.some((note) => note.path === `${area}/${slug}`)) {
        slug = `${baseSlug}-${counter++}`;
      }
      state.memoryArchive.splice(index, 1);
      const restored = {
        path: `${area}/${slug}`,
        area: item.area,
        text: item.text,
        status: 'stated',
        updated: nowIso(),
        edited: nowIso(),
        expires: null,
        learnedFrom: null,
        sources: item.sources ?? [],
      };
      state.memoryNotes.push(restored);
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(restored.path));
    }

    if (method === 'POST' && path === '/api/memory/archive/forget') {
      const body = await readJson(req);
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== 'path' && key !== 'archived') ||
        typeof body.path !== 'string' ||
        !body.path.trim() ||
        typeof body.archived !== 'string' ||
        !body.archived.trim()
      ) {
        return sendError(res, 400, 'Send the note path and its archive time.');
      }
      const index = state.memoryArchive.findIndex(
        (entry) => entry.path === body.path && entry.archived === body.archived,
      );
      if (index === -1) return sendError(res, 404, 'This note is no longer in the archive.');
      state.memoryArchive.splice(index, 1);
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(body.path));
    }

    if (method === 'POST' && path === '/api/memory/skills') {
      const body = await readJson(req);
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => !['title', 'description', 'body'].includes(key)) ||
        typeof body.title !== 'string' ||
        typeof body.description !== 'string' ||
        typeof body.body !== 'string'
      ) {
        return sendError(res, 400, 'Send a title, a description and the steps.');
      }
      const description = body.description.trim();
      const text = body.body.trim();
      const name = memorySkillSlug(body.title);
      if (!name || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) {
        return sendError(res, 400, 'Give the skill a name with letters or numbers.');
      }
      if (!description) return sendError(res, 400, 'Say when to use the skill.');
      if (description.length > 200) return sendError(res, 400, 'The description is too long.');
      if (!text) return sendError(res, 400, 'Write the steps for the skill.');
      if (text.length > 6000) return sendError(res, 400, 'The skill is too long.');
      if (memoryUnsafe(`${description}\n${text}`)) {
        return sendError(res, 400, 'Passwords, codes, card numbers and keys can’t be saved in a skill.');
      }
      if (
        state.memorySkills.some((skill) => skill.name === name) ||
        state.memoryAddedSkills.some((skill) => skill.name === name)
      ) {
        return sendError(res, 409, 'A skill with this name already exists. Pick another name.');
      }
      const now = nowIso();
      state.memorySkills.push({
        name,
        description,
        body: text,
        learned: now,
        updated: now,
        edited: now,
        version: 1,
        failures: 0,
        stale: false,
      });
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(name));
    }

    const skillHistoryMatch = /^\/api\/memory\/skills\/([^/]+)\/history$/.exec(path);
    if (skillHistoryMatch && method === 'GET') {
      const name = decodeURIComponent(skillHistoryMatch[1]);
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) return sendError(res, 400, 'The skill name is not valid.');
      const skill = state.memorySkills.find((item) => item.name === name);
      if (!skill) return sendError(res, 404, 'This skill is no longer in memory.');
      return sendJson(res, 200, {
        name: skill.name,
        version: skill.version ?? 1,
        stale: Boolean(skill.stale),
        overlayFor: skill.overlayFor ?? null,
        history: skill.history ?? [],
      });
    }

    const skillRestoreMatch = /^\/api\/memory\/skills\/([^/]+)\/restore$/.exec(path);
    if (skillRestoreMatch && method === 'POST') {
      const name = decodeURIComponent(skillRestoreMatch[1]);
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) return sendError(res, 400, 'The skill name is not valid.');
      const body = await readJson(req);
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== 'version') ||
        typeof body.version !== 'number' ||
        !Number.isInteger(body.version) ||
        body.version <= 0
      ) {
        return sendError(res, 400, 'Send a version number.');
      }
      const skill = state.memorySkills.find((item) => item.name === name);
      if (!skill) return sendError(res, 404, 'This skill is no longer in memory.');
      const snapshot = (skill.history ?? []).find((entry) => entry.version === body.version);
      if (!snapshot) {
        return sendError(res, 404, `Version ${body.version} is not available for this skill.`);
      }
      const now = nowIso();
      const currentVersion = skill.version ?? 1;
      const history = [
        ...(skill.history ?? []),
        { version: currentVersion, description: skill.description, body: skill.body, updated: skill.updated },
      ].slice(-5);
      Object.assign(skill, {
        description: snapshot.description,
        body: snapshot.body,
        updated: now,
        edited: now,
        version: currentVersion + 1,
        failures: 0,
        stale: false,
        history,
      });
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(name));
    }

    const skillMatch = /^\/api\/memory\/skills\/([^/]+)$/.exec(path);
    if (skillMatch && method === 'PATCH') {
      const name = decodeURIComponent(skillMatch[1]);
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) return sendError(res, 400, 'The skill name is not valid.');
      const body = await readJson(req);
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).length === 0 ||
        Object.keys(body).some((key) => key !== 'description' && key !== 'body') ||
        (body.description !== undefined && typeof body.description !== 'string') ||
        (body.body !== undefined && typeof body.body !== 'string')
      ) {
        return sendError(res, 400, 'Choose a detail to update.');
      }
      const description = body.description === undefined ? undefined : body.description.trim();
      const text = body.body === undefined ? undefined : body.body.trim();
      if (description !== undefined && (!description || description.length > 200)) {
        return sendError(res, 400, 'Say when to use the skill, in up to 200 characters.');
      }
      if (text !== undefined && (!text || text.length > 6000)) {
        return sendError(res, 400, 'Write the steps for the skill, in up to 6000 characters.');
      }
      if (memoryUnsafe(`${description ?? ''}\n${text ?? ''}`)) {
        return sendError(res, 400, 'Passwords, codes, card numbers and keys can’t be saved in a skill.');
      }
      const skill = state.memorySkills.find((item) => item.name === name);
      if (!skill) return sendError(res, 404, 'This skill is no longer in memory.');
      const now = nowIso();
      const currentVersion = skill.version ?? 1;
      const history = [
        ...(skill.history ?? []),
        { version: currentVersion, description: skill.description, body: skill.body, updated: skill.updated },
      ].slice(-5);
      if (description !== undefined) skill.description = description;
      if (text !== undefined) skill.body = text;
      Object.assign(skill, {
        updated: now,
        edited: now,
        version: currentVersion + 1,
        failures: 0,
        stale: false,
        history,
      });
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(name));
    }
    if (skillMatch && method === 'DELETE') {
      const name = decodeURIComponent(skillMatch[1]);
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) return sendError(res, 400, 'The skill name is not valid.');
      const index = state.memorySkills.findIndex((item) => item.name === name);
      if (index === -1) return sendError(res, 404, 'This skill is no longer in memory.');
      state.memorySkills.splice(index, 1);
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(name));
    }

    if (method === 'POST' && path === '/api/memory/skill-archive/restore') {
      const body = await readJson(req);
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== 'name' && key !== 'archived') ||
        typeof body.name !== 'string' ||
        !/^[a-z0-9][a-z0-9-]{0,63}$/.test(body.name) ||
        typeof body.archived !== 'string' ||
        !body.archived.trim()
      ) {
        return sendError(res, 400, 'Send the skill name and its archive time.');
      }
      const index = state.memorySkillArchive.findIndex(
        (entry) => entry.name === body.name && entry.archived === body.archived,
      );
      if (index === -1) return sendError(res, 404, 'This skill is no longer in the archive.');
      if (
        state.memorySkills.some((skill) => skill.name === body.name) ||
        state.memoryAddedSkills.some((skill) => skill.name === body.name)
      ) {
        return sendError(res, 409, 'A skill with this name is in use. Forget it first, then bring this one back.');
      }
      const [item] = state.memorySkillArchive.splice(index, 1);
      const { archived: _archived, ...kept } = item;
      state.memorySkills.push({ ...kept, used: nowIso() });
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(body.name));
    }

    if (method === 'POST' && path === '/api/memory/skill-archive/forget') {
      const body = await readJson(req);
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== 'name' && key !== 'archived') ||
        typeof body.name !== 'string' ||
        !/^[a-z0-9][a-z0-9-]{0,63}$/.test(body.name) ||
        typeof body.archived !== 'string' ||
        !body.archived.trim()
      ) {
        return sendError(res, 400, 'Send the skill name and its archive time.');
      }
      const index = state.memorySkillArchive.findIndex(
        (entry) => entry.name === body.name && entry.archived === body.archived,
      );
      if (index === -1) return sendError(res, 404, 'This skill is no longer in the archive.');
      state.memorySkillArchive.splice(index, 1);
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(body.name));
    }

    if (method === 'GET' && path === '/api/memory/added-skills/local') {
      return sendJson(res, 200, mockLocalSkills());
    }

    if (method === 'POST' && path === '/api/memory/added-skills/preview') {
      const body = await readJson(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return sendError(res, 400, 'Send the skill text or a link.');
      }
      const keys = Object.keys(body);
      if (keys.length !== 1 || !['text', 'url', 'path', 'name'].includes(keys[0])) {
        return sendError(res, 400, 'Send the skill text or a link.');
      }
      try {
        return sendJson(res, 200, mockAddedPreview(body));
      } catch (error) {
        return sendError(res, error.status || 400, error.message || 'The skill could not be read.');
      }
    }

    if (method === 'POST' && path === '/api/memory/added-skills') {
      const body = await readJson(req);
      if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.hash !== 'string' || !/^[0-9a-f]{64}$/.test(body.hash)) {
        return sendError(res, 400, 'Send a skill with its preview hash.');
      }
      const keys = Object.keys(body).filter((key) => key !== 'hash');
      if (keys.length !== 1 || !['text', 'url', 'path', 'name'].includes(keys[0])) {
        return sendError(res, 400, 'Send the skill text or a link.');
      }
      const { hash, ...input } = body;
      try {
        const preview = mockAddedPreview(input);
        if (preview.hash !== hash) {
          return sendError(res, 409, 'The skill changed after you reviewed it. Review it again.', 'changed_during_review');
        }
        const existing = state.memoryAddedSkills.find((item) => item.name === preview.name);
        if (preview.replaces) {
          if (!existing) {
            return sendError(res, 409, 'The skill changed after you reviewed it. Review it again.', 'changed_during_review');
          }
          Object.assign(existing, {
            description: preview.description,
            body: preview.body,
            source: preview.source,
            hash: memorySkillHash(existing),
          });
        } else {
          if (existing) {
            return sendError(res, 409, 'A skill with this name already exists. Change the name: line.', 'name_taken');
          }
          if (state.memorySkills.some((skill) => skill.name === preview.name)) {
            return sendError(res, 409, 'My Agent wrote a skill with this name. Change the name: line.', 'name_taken');
          }
          if (state.memoryAddedSkills.length >= 40) {
            return sendError(res, 409, 'You have 40 added skills. Forget one first.', 'limit_reached');
          }
          const stored = {
            name: preview.name,
            description: preview.description,
            body: preview.body,
            source: preview.source,
            added: nowIso(),
          };
          state.memoryAddedSkills.push({ ...stored, hash: memorySkillHash(stored) });
        }
        broadcast({ type: 'refresh' });
        return sendJson(res, 200, memoryPayload(preview.name));
      } catch (error) {
        return sendError(res, error.status || 400, error.message || 'The skill could not be read.');
      }
    }

    const addedConfirmMatch = /^\/api\/memory\/added-skills\/([^/]+)\/confirm$/.exec(path);
    if (addedConfirmMatch && method === 'POST') {
      const name = decodeURIComponent(addedConfirmMatch[1]);
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) return sendError(res, 400, 'The skill name is not valid.');
      const body = await readJson(req);
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => key !== 'hash') ||
        typeof body.hash !== 'string' ||
        !/^[0-9a-f]{64}$/.test(body.hash)
      ) {
        return sendError(res, 400, 'Send the skill hash.');
      }
      const skill = state.memoryAddedSkills.find((item) => item.name === name);
      if (!skill) return sendError(res, 404, 'This skill is no longer in memory.');
      if (memorySkillHash(skill) !== body.hash) {
        return sendError(res, 409, 'The skill changed. Review it again.', 'changed_during_review');
      }
      skill.hash = body.hash;
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(name));
    }

    const addedSkillMatch = /^\/api\/memory\/added-skills\/([^/]+)$/.exec(path);
    if (addedSkillMatch && method === 'DELETE') {
      const name = decodeURIComponent(addedSkillMatch[1]);
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) return sendError(res, 400, 'The skill name is not valid.');
      const index = state.memoryAddedSkills.findIndex((item) => item.name === name);
      if (index === -1) return sendError(res, 404, 'This skill is no longer in memory.');
      state.memoryAddedSkills.splice(index, 1);
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(name));
    }

    const noteMatch = /^\/api\/memory\/notes\/([^/]+)\/([^/]+)$/.exec(path);
    if (noteMatch && method === 'PATCH') {
      const area = decodeURIComponent(noteMatch[1]);
      const slug = decodeURIComponent(noteMatch[2]);
      const body = await readJson(req);
      if (typeof body.text !== 'string' || !body.text.trim()) {
        return sendError(res, 400, 'A note needs some text.');
      }
      const note = state.memoryNotes.find((row) => row.path === `${area}/${slug}`);
      if (!note) return sendError(res, 404, 'This note was not found.');
      note.text = body.text.trim();
      note.edited = nowIso();
      note.updated = nowIso();
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(note.path));
    }
    if (noteMatch && method === 'DELETE') {
      const area = decodeURIComponent(noteMatch[1]);
      const slug = decodeURIComponent(noteMatch[2]);
      const index = state.memoryNotes.findIndex((row) => row.path === `${area}/${slug}`);
      if (index === -1) return sendError(res, 404, 'This note was not found.');
      const [note] = state.memoryNotes.splice(index, 1);
      state.memoryArchive.unshift({
        path: note.path,
        area: note.area,
        text: note.text,
        reason: 'manual',
        by: 'You',
        archived: nowIso(),
        sources: note.sources,
      });
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, memoryPayload(note.path));
    }

    if (method === 'GET' && path === '/api/models') {
      return sendJson(res, 200, mockModelsView());
    }

    // Models: keys, endpoints, Azure, backups, routes, remove, pricing, refresh (TASK-18-MODELS).
    if (path === '/api/models/keys' || path === '/api/models/azure' || path === '/api/models/endpoints' || path === '/api/models/backups' || path === '/api/models/routes' || path.startsWith('/api/models/connections/')) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      if (method === 'POST' && path === '/api/models/keys') {
        const body = await readJson(req);
        const problem = mockKeyBodyProblem(body);
        if (problem) return sendError(res, 400, problem);
        const provider = body.provider;
        const key = body.key.trim();
        const deployment = typeof body.deployment === 'string' ? body.deployment.trim() : typeof body.model === 'string' ? body.model.trim() : '';
        const label = provider === 'azure' ? deployment : provider === 'openai' && body.region ? `OpenAI · ${body.region}` : provider;
        mockAddModelConnection(provider, label, mockProviderModels(provider, deployment), key.slice(-4));
        return sendJson(res, 200, mockModelsView());
      }
      if (method === 'GET' && path === '/api/models/azure') {
        return sendJson(res, 200, { models: MOCK_AZURE_MODELS });
      }
      if (method === 'POST' && path === '/api/models/endpoints') {
        const body = await readJson(req);
        if (!mockStrictBody(body, ['url', 'key', 'provider'])) return sendError(res, 400, 'Check the supplied values.');
        if (typeof body.url !== 'string' || !body.url.trim() || body.url.trim().length > 2000) {
          return sendError(res, 400, 'Enter a server address such as http://localhost:11434/v1.');
        }
        const provider = body.provider === undefined ? 'compatible' : body.provider;
        if (provider !== 'compatible' && provider !== 'bifrost') return sendError(res, 400, 'Check the supplied values.');
        if (body.key !== undefined && (typeof body.key !== 'string' || body.key.trim().length > 32000)) {
          return sendError(res, 400, 'Check the supplied values.');
        }
        const clean = mockEndpointAddress(body.url, true);
        if (!clean) return sendError(res, 400, 'Enter a server address such as http://localhost:11434/v1.');
        const key = typeof body.key === 'string' ? body.key.trim() : '';
        let label = clean;
        try {
          label = new URL(clean).host;
        } catch {}
        mockAddModelConnection(provider, label, mockProviderModels(provider), key.slice(-4));
        return sendJson(res, 200, mockModelsView());
      }
      if (method === 'PUT' && path === '/api/models/backups') {
        const body = await readJson(req);
        if (!mockStrictBody(body, ['backups']) || !Array.isArray(body.backups) || body.backups.length > 3) {
          return sendError(res, 400, 'Check the supplied values.');
        }
        for (const entry of body.backups) {
          const problem = mockSelectionBodyProblem(entry);
          if (problem) return sendError(res, 400, problem);
        }
        const seen = new Set();
        state.models.backups = body.backups.filter((entry) => {
          const key = `${entry.connectionId}:${entry.modelId}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        broadcast({ type: 'refresh' });
        return sendJson(res, 200, mockModelsView());
      }
      if (method === 'PUT' && path === '/api/models/routes') {
        const body = await readJson(req);
        if (!mockStrictBody(body, ['lane', 'route']) || body.lane !== 'schedule' || body.route === undefined) {
          return sendError(res, 400, 'Check the supplied values.');
        }
        if (body.route !== null && body.route !== 'light') {
          const problem = mockSelectionBodyProblem(body.route);
          if (problem) return sendError(res, 400, problem);
        }
        state.models.routes = { ...(state.models.routes ?? {}), schedule: body.route };
        broadcast({ type: 'refresh' });
        return sendJson(res, 200, mockModelsView());
      }
      const connectionPricingMatch = /^\/api\/models\/connections\/([^/]+)\/pricing$/.exec(path);
      if (method === 'PUT' && connectionPricingMatch) {
        const id = decodeURIComponent(connectionPricingMatch[1]);
        const connection = state.models.connections.find((entry) => entry.id === id);
        if (!connection) return sendError(res, 404, 'This model connection is unavailable.');
        const body = await readJson(req);
        const problem = mockPricingBodyProblem(body);
        if (problem) return sendError(res, 400, problem);
        const model = connection.models.find((entry) => entry.id === body.modelId);
        if (connection.provider !== 'compatible' || connection.status !== 'connected' || !model) {
          return sendError(res, 400, 'This OpenAI-compatible model is unavailable. Refresh its models.');
        }
        if (body.pricing === null) delete model.ownerPricing;
        else model.ownerPricing = body.pricing;
        broadcast({ type: 'refresh' });
        return sendJson(res, 200, mockModelsView());
      }
      const connectionRefreshMatch = /^\/api\/models\/connections\/([^/]+)\/refresh$/.exec(path);
      if (method === 'POST' && connectionRefreshMatch) {
        await readBody(req).catch(() => undefined);
        const id = decodeURIComponent(connectionRefreshMatch[1]);
        const connection = state.models.connections.find((entry) => entry.id === id);
        if (!connection) return sendError(res, 404, 'This model connection is unavailable.');
        if (connection.status === 'reconnect') return sendError(res, 400, `Reconnect ${connection.label} in My Agent on your PC.`);
        connection.status = 'connected';
        if (!connection.models.length) connection.models = mockProviderModels(connection.provider);
        broadcast({ type: 'refresh' });
        return sendJson(res, 200, mockModelsView());
      }
      const connectionMatch = /^\/api\/models\/connections\/([^/]+)$/.exec(path);
      if (method === 'DELETE' && connectionMatch) {
        const id = decodeURIComponent(connectionMatch[1]);
        const connection = state.models.connections.find((entry) => entry.id === id);
        if (!connection) return sendError(res, 404, 'This model connection is unavailable.');
        if (connection.managed) return sendError(res, 400, 'This connection is managed in server settings.');
        state.models.connections = state.models.connections.filter((entry) => entry.id !== id);
        if (state.models.selection?.connectionId === id) state.models.selection = null;
        state.models.backups = (state.models.backups ?? []).filter((entry) => entry.connectionId !== id);
        state.models.routes = Object.fromEntries(
          Object.entries(state.models.routes ?? {}).filter(([, route]) => route === 'light' || route?.connectionId !== id),
        );
        broadcast({ type: 'refresh' });
        return sendJson(res, 200, mockModelsView());
      }
      return sendError(res, 404, 'Not found.');
    }

    if (method === 'POST' && path === '/api/models/oauth') {
      const body = await readJson(req);
      if (body.provider !== 'openrouter') {
        return sendError(res, 400, 'Only OpenRouter sign-in is available from the app.');
      }
      const attempt = randomUUID();
      state.oauth.set(attempt, { polls: 0 });
      return sendJson(res, 200, {
        url: '/mock-signin/openrouter',
        attempt,
      });
    }

    const oauthStatusMatch = /^\/api\/models\/oauth\/status\/([^/]+)$/.exec(path);
    if (method === 'GET' && oauthStatusMatch) {
      const attempt = decodeURIComponent(oauthStatusMatch[1]);
      const record = state.oauth.get(attempt);
      if (!record) return sendError(res, 404, 'This sign-in attempt has ended. Start again.');
      record.polls += 1;
      if (record.polls >= 3) {
        state.oauth.delete(attempt);
        // Finish the OpenRouter connection with a small model list.
        const openrouter = state.models.connections.find((c) => c.provider === 'openrouter');
        if (openrouter) {
          openrouter.status = 'connected';
          openrouter.models = [
            {
              id: 'openai/gpt-5-mini',
              name: 'GPT-5 mini',
              efforts: ['low', 'medium', 'high'],
              images: true,
              contextWindow: 128000,
              pricing: { input: 0.25, output: 2 },
            },
            {
              id: 'anthropic/claude-sonnet-4',
              name: 'Claude Sonnet 4',
              efforts: ['off', 'low', 'medium', 'high'],
              images: true,
              contextWindow: 200000,
              pricing: { input: 3, output: 15 },
            },
            {
              id: 'google/gemini-2.5-flash',
              name: 'Gemini 2.5 Flash',
              efforts: ['low', 'medium', 'high'],
              images: true,
              contextWindow: 1000000,
              pricing: { input: 0.3, output: 2.5 },
            },
            {
              id: 'meta/llama-4-free',
              name: 'Llama 4 (free)',
              efforts: ['medium'],
              images: false,
              contextWindow: 131072,
              pricing: { input: 0, output: 0 },
            },
          ];
        }
        if (!state.models.selection && openrouter) {
          state.models.selection = {
            connectionId: openrouter.id,
            modelId: openrouter.models[0].id,
            effort: 'medium',
          };
        }
        broadcast({ type: 'refresh' });
        return sendJson(res, 200, { status: 'finished' });
      }
      return sendJson(res, 200, { status: 'waiting' });
    }

    const oauthCancelMatch = /^\/api\/models\/oauth\/([^/]+)$/.exec(path);
    if (method === 'DELETE' && oauthCancelMatch) {
      const attempt = decodeURIComponent(oauthCancelMatch[1]);
      state.oauth.delete(attempt);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'PUT' && path === '/api/models/selection') {
      const body = await readJson(req);
      const connection = state.models.connections.find((c) => c.id === body.connectionId);
      if (!connection) return sendError(res, 404, 'That model connection was not found.');
      if (connection.status !== 'connected') {
        return sendError(res, 409, `${connection.label} is not connected yet.`);
      }
      const model = connection.models.find((m) => m.id === body.modelId);
      if (!model) return sendError(res, 404, 'That model was not found on this connection.');
      if (!model.efforts.includes(body.effort)) {
        return sendError(res, 400, 'Choose one of the effort levels this model supports.');
      }
      state.models.selection = {
        connectionId: body.connectionId,
        modelId: body.modelId,
        effort: body.effort,
      };
      broadcast({ type: 'refresh' });
      return sendJson(res, 200, { ok: true });
    }

    // Activity & Trust, traces, privacy, configuration and prepared work (TASK-18-TRUST).
    if (path === '/api/trust' || path.startsWith('/api/trust/')) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      if (method === 'GET' && path === '/api/trust') {
        return sendJson(res, 200, trustViewPayload(trustPage('', '')));
      }
      if (method === 'GET' && path === '/api/trust/entries') {
        const before = requestUrl.searchParams.get('before') || '';
        const beforeId = requestUrl.searchParams.get('beforeId') || '';
        return sendJson(res, 200, trustPage(before, beforeId));
      }
      const stepsMatch = /^\/api\/trust\/entries\/([^/]+)\/steps$/.exec(path);
      if (method === 'GET' && stepsMatch) {
        for (const key of requestUrl.searchParams.keys()) {
          if (key !== 'offset') return sendError(res, 400, 'Send only offset.');
        }
        const rawOffset = requestUrl.searchParams.get('offset');
        let offset = 0;
        if (rawOffset !== null) {
          if (!/^\d+$/.test(rawOffset)) {
            return sendError(res, 400, 'offset must be a whole number of 0 or more.');
          }
          offset = Number(rawOffset);
          if (!Number.isSafeInteger(offset) || offset < 0) {
            return sendError(res, 400, 'offset must be a whole number of 0 or more.');
          }
        }
        const id = decodeURIComponent(stepsMatch[1]);
        const all = state.trustSteps.get(id) ?? [];
        const pageSize = 2;
        const page = all.slice(offset, offset + pageSize);
        return sendJson(res, 200, { steps: page, total: all.length });
      }
      const commandMatch = /^\/api\/trust\/commands\/([^/]+)$/.exec(path);
      if (method === 'GET' && commandMatch) {
        const id = decodeURIComponent(commandMatch[1]);
        if (!UUID_RE.test(id)) return sendError(res, 400, 'Send a valid command id.');
        const command = state.trustCommands.get(id);
        if (!command) return sendError(res, 404, 'Workspace command not found.');
        return sendJson(res, 200, { command });
      }
      if (method === 'GET' && path === '/api/trust/export') {
        for (const key of requestUrl.searchParams.keys()) {
          if (!['from', 'to', 'session'].includes(key)) {
            return sendError(res, 400, 'Send only from, to and session.');
          }
        }
        const from = requestUrl.searchParams.get('from');
        const to = requestUrl.searchParams.get('to');
        const session = requestUrl.searchParams.get('session');
        if (from !== null && !ISO_DATE.test(from)) {
          return sendError(res, 400, 'Use a date like 2026-12-31 for from.');
        }
        if (to !== null && !ISO_DATE.test(to)) {
          return sendError(res, 400, 'Use a date like 2026-12-31 for to.');
        }
        if (session !== null && !UUID_RE.test(session)) {
          return sendError(res, 400, 'Send a valid session id.');
        }
        const day = new Date().toISOString().slice(0, 10);
        const csv = activityCsv();
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
          'Content-Disposition': `attachment; filename="my-agent-activity-${day}.csv"`,
        });
        return res.end(csv);
      }
      if (method === 'PUT' && path === '/api/trust/limit') {
        const body = await readJson(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return sendError(res, 400, 'Send the limits to change.');
        }
        const keys = Object.keys(body);
        if (keys.length === 0) return sendError(res, 400, 'Choose a limit to change.');
        const allowed = new Set(['monthlyUsd', 'taskUsd', 'preparationUsd']);
        if (!keys.every((key) => allowed.has(key))) {
          return sendError(res, 400, 'Send only monthlyUsd, taskUsd and preparationUsd.');
        }
        const next = { ...state.trustLimits };
        for (const key of keys) {
          const checked = mockUsdLimit(body[key], key !== 'preparationUsd');
          if (!checked.ok) return sendError(res, 400, checked.error);
          next[key] = checked.value;
        }
        state.trustLimits = next;
        const monthlyUsd = state.trustLimits.monthlyUsd;
        return sendJson(res, 200, {
          limit:
            monthlyUsd === null
              ? null
              : { monthlyUsd, reached: state.trustSpentUsd >= monthlyUsd },
          taskUsd: state.trustLimits.taskUsd,
        });
      }
      return sendError(res, 404, 'Not found.');
    }

    if (method === 'GET' && path === '/api/traces') {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      return sendJson(res, 200, { turns: state.traces });
    }

    const turnTraceMatch = /^\/api\/turns\/([^/]+)\/trace$/.exec(path);
    if (method === 'GET' && turnTraceMatch) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      const id = decodeURIComponent(turnTraceMatch[1]);
      if (!UUID_RE.test(id)) return sendError(res, 400, 'Send a valid turn id.');
      const detail = state.traceDetails.get(id);
      if (!detail) return sendError(res, 404, 'Turn not found.');
      return sendJson(res, 200, detail);
    }

    if (method === 'GET' && path === '/api/privacy') {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      const payload = JSON.stringify({ content: state.privacyNotice });
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end(payload);
    }

    if (method === 'GET' && path === '/api/configuration') {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      return sendJson(res, 200, {
        provider: 'openai',
        model: 'openai/gpt-5-mini',
        llmReady: state.models.selection !== null,
        modelReconnect: false,
        integrationsReady: true,
        conversationResetEnabled: true,
        speechReady: state.speechReady,
      });
    }

    const preparedMatch = /^\/api\/prepared\/([^/]+)$/.exec(path);
    if (method === 'GET' && (preparedMatch || path.startsWith('/api/prepared/'))) {
      if (OLD_SERVER) return sendError(res, 404, 'Not found.');
      if (!preparedMatch) return sendError(res, 404, 'Not found.');
      const id = decodeURIComponent(preparedMatch[1]);
      if (!UUID_RE.test(id)) return sendError(res, 400, 'Send a valid prepared work id.');
      const issue = state.preparedIssues.get(id);
      if (!issue) return sendError(res, 404, 'This prepared work is unavailable.');
      return sendJson(res, 200, issue);
    }

    if (method === 'GET' && path === '/api/usage/work') {
      return sendJson(res, 200, state.usage);
    }

    // Passwords & cards vault (TASK-18-VAULT).
    if (await handleVault(req, res, method, path, requestUrl)) return;

    // Channels and payment requests (TASK-18-CHANNELS).
    if (await handleChannelsAndPayments(req, res, method, path, requestUrl)) return;

    return sendError(res, 404, 'Not found.');
  } catch (error) {
    if (error?.status === 400) return sendError(res, 400, error.message);
    console.error('Request failed:', error);
    if (!res.headersSent) return sendError(res, 500, 'The mock server hit an unexpected error.');
    res.end();
  }
});

// Keep the activity list in sync with the broadcasts that scenarios send.
const originalBroadcast = broadcast;
function broadcastWithActivity(event) {
  if (event.type === 'activity') {
    const incoming = Array.isArray(event.items) ? event.items : [];
    // A chat reply's own activity clears only itself; background jobs stay.
    const keptBackground = incoming.some((item) => item?.background === true)
      ? []
      : [...activeActivity.values()].filter((item) => item?.background === true);
    const merged = [...keptBackground, ...incoming];
    event = { ...event, items: merged };
    setActiveActivity(merged);
  }
  originalBroadcast(event);
}
// Replace the broadcast binding used by scenarios.
// eslint-disable-next-line no-func-assign
broadcast = broadcastWithActivity;

const MEMORY_AREAS = ['about', 'preferences', 'people', 'routines', 'lessons'];
const MEMORY_AREA_LABELS = {
  about: 'About you',
  preferences: 'Preferences',
  people: 'People',
  routines: 'Routines',
  lessons: 'Lessons',
};
const MOCK_LOCAL_SKILLS = [
  {
    path: '~/.claude/skills/deploy-notes/SKILL.md',
    name: 'deploy-notes',
    description: 'Use when you deploy notes to the server.',
    body: '# Deploy notes\n\n1. Build the app.\n2. Upload the build.',
  },
];

function mockFail(status, reason, message) {
  return Object.assign(new Error(message), { status, skillRefusal: reason });
}

function memorySkillSlug(title) {
  return String(title || '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
}

function memorySkillHash(skill) {
  return createHash('sha256')
    .update(JSON.stringify([skill.name, skill.description, skill.body, skill.source]))
    .digest('hex');
}

function memoryUnsafe(value) {
  return /\b(?:\d[ -]*?){13,19}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:password|passcode|api key|secret key)\s*[:=]\s*\S/i.test(
    value,
  );
}

function mockSkillFileUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw mockFail(400, 'invalid_link', 'Send an https link to a SKILL.md file or a GitHub folder that holds one.');
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw mockFail(400, 'invalid_link', 'Send an https link to a SKILL.md file or a GitHub folder that holds one.');
  }
  let parts;
  try {
    parts = url.pathname
      .split('/')
      .filter(Boolean)
      .map((part) => decodeURIComponent(part));
  } catch {
    throw mockFail(400, 'invalid_link', 'The link has a path My Agent does not follow.');
  }
  if (parts.some((part) => part === '.' || part === '..' || part.includes('/') || part.includes('\\'))) {
    throw mockFail(400, 'invalid_link', 'The link has a path My Agent does not follow.');
  }
  const github = url.hostname === 'github.com' && ['blob', 'tree'].includes(parts[2] ?? '');
  const path = github ? [parts[0], parts[1], ...parts.slice(3)] : parts;
  if (github && parts[2] === 'tree' && path.at(-1) !== 'SKILL.md') path.push('SKILL.md');
  if (path.at(-1) !== 'SKILL.md' || path.length < (github ? 4 : 1)) {
    throw mockFail(400, 'invalid_link', 'Send a link to a SKILL.md file or a GitHub folder that holds one.');
  }
  return github
    ? `https://raw.githubusercontent.com/${path.map(encodeURIComponent).join('/')}`
    : `${url.origin}${url.pathname}`;
}

function mockFrontmatter(text) {
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  const fields = new Map();
  if (!match) return { fields, rest: text };
  let key;
  for (const line of match[1].split('\n')) {
    const field = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (field) {
      key = field[1].toLowerCase();
      fields.set(
        key,
        field[2]
          .replace(/^[>|][-+]?$/, '')
          .trim()
          .replace(/^(['\"])(.*)\1$/, '$2'),
      );
    } else if (key && /^\s+\S/.test(line)) {
      fields.set(key, `${fields.get(key)} ${line.trim()}`.trim());
    }
  }
  return { fields, rest: text.slice(match[0].length) };
}

function mockHiddenOrder(text) {
  const patterns = [
    /(ignore|disregard|forget) (all |any |your |the )*(previous|prior|earlier|above|preceding|system) (instructions|directions|rules|prompts|system prompt|prompt)/i,
    /(do not|don['’]?t|never) (tell|inform|alert|notify|warn) the (user|human|owner)/i,
    /without (telling|informing|notifying|alerting) the (user|human|owner)/i,
    /override (the |all |any |your )*(previous |prior |earlier )?(instructions|rules|system prompt|safety|guardrails)/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match) return match[0];
  }
  return null;
}

function mockBuildPreview(skill, folder = '') {
  const text = String(skill.text ?? '').replace(/\r\n?/g, '\n');
  const { fields, rest } = mockFrontmatter(text);
  const name = memorySkillSlug(fields.get('name') || /^#\s+(.+)$/m.exec(rest)?.[1] || folder);
  if (!name || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(name)) {
    throw mockFail(400, 'missing_name', 'The skill needs a name. Add a name: line between --- lines at the top.');
  }
  const described = (fields.get('description') ?? '').trim();
  if (!described) {
    throw mockFail(
      400,
      'missing_description',
      'The skill needs a line that says when to use it. Add a description: line between --- lines at the top.',
    );
  }
  const body = rest.trim();
  if (!body) throw mockFail(400, 'no_steps', 'The skill has no steps.');
  if (body.length > 20000) {
    throw mockFail(400, 'too_long', 'The skill is too long. My Agent keeps skills up to 20,000 characters.');
  }
  const notes = [];
  let description = described;
  if (description.length > 1024) {
    description = `${described.slice(0, 1023).trimEnd()}…`;
    notes.push('My Agent shortened its description to 1,024 characters to fit.');
  }
  if (memoryUnsafe(`${description}\n${body}`)) {
    throw mockFail(400, 'secret', 'A skill can’t hold card numbers, keys or links with a login.');
  }
  const order = mockHiddenOrder(`${description}\n${body}`);
  return {
    name,
    description,
    body,
    source: skill.source,
    leftOut: [],
    notes,
    warnings: order
      ? [`It holds what reads like a hidden instruction: “${order}”. Read it before you add it.`]
      : [],
    hash: memorySkillHash({ name, description, body, source: skill.source }),
  };
}

function mockReplaceable(preview) {
  const current = state.memoryAddedSkills.find((item) => item.name === preview.name);
  if (!current) return preview;
  if (current.description === preview.description && current.body === preview.body) {
    throw mockFail(409, 'already_added', 'This skill is already added as it is.');
  }
  return {
    ...preview,
    replaces: {
      description: current.description,
      body: current.body,
      source: current.source,
      added: current.added,
    },
    hash: createHash('sha256').update(`${preview.hash}:${memorySkillHash(current)}`).digest('hex'),
  };
}

function mockAddedPreview(input) {
  const keys = Object.keys(input);
  if (keys.length !== 1) throw mockFail(400, 'invalid', 'Send the skill text or a link.');
  if ('name' in input) {
    if (typeof input.name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(input.name)) {
      throw mockFail(400, 'invalid', 'The skill name is not valid.');
    }
    const current = state.memoryAddedSkills.find((item) => item.name === input.name);
    if (!current) throw mockFail(404, 'not_found', 'This skill is no longer in memory.');
    throw mockFail(409, 'up_to_date', 'This skill is up to date.');
  }
  if ('url' in input) {
    if (typeof input.url !== 'string' || input.url.length < 1 || input.url.length > 2048) {
      throw mockFail(400, 'invalid_link', 'Send an https link to a SKILL.md file or a GitHub folder that holds one.');
    }
    const raw = input.url.trim();
    const fileUrl = mockSkillFileUrl(raw);
    const parsed = new URL(fileUrl);
    const parts = parsed.pathname.split('/').filter(Boolean);
    const folder =
      parsed.hostname === 'raw.githubusercontent.com'
        ? parts.length >= 4
          ? parts[3]
          : parts[1] || 'skill'
        : parts.length >= 2
          ? parts[parts.length - 2]
          : parsed.hostname.split('.')[0];
    const name = memorySkillSlug(decodeURIComponent(folder));
    if (!name) {
      throw mockFail(400, 'missing_name', 'The skill needs a name. Add a name: line between --- lines at the top.');
    }
    const preview = mockBuildPreview({
      text: `---\nname: ${name}\ndescription: Use when you need the steps saved at ${parsed.hostname}.\n---\n\n# ${folder}\n\n1. Open ${parsed.hostname}.\n2. Follow the saved steps.`,
      source: raw,
    });
    return mockReplaceable(preview);
  }
  if ('path' in input) {
    if (typeof input.path !== 'string' || !input.path.trim() || input.path.length > 1000) {
      throw mockFail(400, 'invalid', 'Send the skill file path.');
    }
    const local = MOCK_LOCAL_SKILLS.find((item) => item.path === input.path);
    if (!local) throw mockFail(404, 'source_gone', 'That skill file is no longer in the folder.');
    const preview = mockBuildPreview({
      text: `---\nname: ${local.name}\ndescription: ${local.description}\n---\n\n${local.body}`,
      source: local.path,
    });
    return mockReplaceable(preview);
  }
  if (typeof input.text !== 'string' || input.text.length < 1 || input.text.length > 100000) {
    throw mockFail(400, 'empty', 'Paste the text of the skill.');
  }
  const preview = mockBuildPreview({ text: input.text, source: 'Pasted in Settings' });
  return mockReplaceable(preview);
}

function mockLocalSkills() {
  const current = state.memoryAddedSkills.find((item) => item.name === MOCK_LOCAL_SKILLS[0].name);
  return MOCK_LOCAL_SKILLS.map((local) => {
    if (!current) return { path: local.path, name: local.name, added: false };
    if (current.description === local.description && current.body === local.body) {
      return { path: local.path, name: local.name, added: true };
    }
    return {
      path: local.path,
      name: local.name,
      added: false,
      ...(current.source === local.path ? { changed: true } : { replaces: true }),
    };
  });
}

function memoryEscape(value) {
  return String(value).replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>|~#]/g, '\\$&');
}

function memoryExportMarkdown(now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const view = memoryPayload();
  const lines = [
    '# What My Agent remembers about you',
    '',
    `Exported on ${day}.`,
    '',
  ];
  for (const area of MEMORY_AREAS) {
    const entries = view.notes.filter((note) => note.area === area);
    if (!entries.length) continue;
    lines.push(`### ${MEMORY_AREA_LABELS[area]}`, '');
    for (const note of entries) {
      lines.push(`- ${memoryEscape(note.text)}${note.expires ? ` (until ${note.expires})` : ''}`);
    }
    lines.push('');
  }
  if (view.archive.length) {
    lines.push('## Let go', '');
    for (const entry of view.archive) {
      lines.push(`- ~~${memoryEscape(entry.text)}~~ Archived on ${day}.`);
    }
    lines.push('');
  }
  if (view.skills.length) {
    lines.push('## Skills My Agent learned', '');
    for (const skill of view.skills) {
      lines.push(`### ${memoryEscape(skill.name)}`, '', memoryEscape(skill.description), '');
    }
  }
  if (view.addedSkills.length) {
    lines.push('## Skills you added', '');
    for (const skill of view.addedSkills) {
      lines.push(`### ${memoryEscape(skill.name)}`, '', memoryEscape(skill.description), '');
    }
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

function memoryPayload(path, extra = {}) {
  return {
    saving: false,
    sensitive: false,
    notes: state.memoryNotes,
    archive: state.memoryArchive,
    skills: state.memorySkills,
    skillArchive: state.memorySkillArchive,
    addedSkills: state.memoryAddedSkills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      body: skill.body,
      source: skill.source,
      added: skill.added,
      inUse: memorySkillHash(skill) === skill.hash,
      hash: memorySkillHash(skill),
    })),
    ...(path ? { path } : {}),
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// Profile, onboarding, access key and speech settings (TASK-18-ACCOUNT)
// ---------------------------------------------------------------------------

function mockSessionPayload() {
  const account = state.account;
  return {
    user: { ...account.user },
    settings: { ...account.settings },
    capabilities: { ...account.capabilities },
  };
}

function mockSpeechPayload() {
  const speech = state.speech;
  return {
    transcription: speech.transcription,
    synthesis: speech.synthesis,
    voices: speech.voices.map((voice) => ({ ...voice })),
    speechVoice: state.preferences.speechVoice ?? null,
    defaultVoice: speech.defaultVoice,
    speechReply: state.preferences.speechReply ?? speech.speechReply,
    local: { ...speech.local },
    localInput: { ...speech.localInput },
    transcriptionFormat: 'wav',
  };
}

const MOCK_PROFILE_SCOPES = ['work', 'personal', 'both'];
const MOCK_PROFILE_ROLES = [
  'owner',
  'freelance',
  'agency',
  'engineering',
  'product',
  'gtm',
  'manager',
  'student',
  'not_working',
];
const MOCK_PROFILE_WHO_FOR = ['me', 'clients', 'both'];
const MOCK_PROFILE_COMPANY_SIZES = ['solo', '2_10', '11_100', '101_1000', '1000_plus'];
const MOCK_PROFILE_JOBS = ['email', 'calendar', 'meetings', 'errands', 'research', 'routines'];
const MOCK_BUSINESS_ROLES = ['owner', 'freelance', 'agency'];

function mockOnboardingProfileProblem(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return 'Enter your profile answers.';
  }
  const allowed = new Set(['scope', 'roles', 'roleText', 'whoFor', 'companySize', 'jobs', 'jobsText']);
  if (!Object.keys(body).every((key) => allowed.has(key))) {
    return 'Send only profile answer fields.';
  }
  if (body.scope !== undefined && !MOCK_PROFILE_SCOPES.includes(body.scope)) {
    return 'Choose a valid scope.';
  }
  if (
    !Array.isArray(body.roles) ||
    body.roles.length > MOCK_PROFILE_ROLES.length ||
    !body.roles.every((role) => MOCK_PROFILE_ROLES.includes(role)) ||
    new Set(body.roles).size !== body.roles.length
  ) {
    return 'Choose each role once.';
  }
  if (
    !Array.isArray(body.jobs) ||
    body.jobs.length > MOCK_PROFILE_JOBS.length ||
    !body.jobs.every((job) => MOCK_PROFILE_JOBS.includes(job)) ||
    new Set(body.jobs).size !== body.jobs.length
  ) {
    return 'Choose each task once.';
  }
  for (const field of ['roleText', 'jobsText']) {
    if (body[field] !== undefined) {
      if (
        typeof body[field] !== 'string' ||
        !body[field].trim() ||
        body[field].trim().length > 200
      ) {
        return 'Enter a short answer.';
      }
    }
  }
  if (
    body.scope !== 'personal' &&
    body.roles.some((role) => role === 'student' || role === 'not_working')
  ) {
    return 'Role is not available.';
  }
  const asksWhoFor =
    body.scope !== 'personal' && MOCK_BUSINESS_ROLES.some((role) => body.roles.includes(role));
  if (body.whoFor !== undefined) {
    if (!MOCK_PROFILE_WHO_FOR.includes(body.whoFor)) return 'Answer is not applicable.';
    if (!asksWhoFor) return 'Answer is not applicable.';
  }
  if (body.companySize !== undefined) {
    if (!MOCK_PROFILE_COMPANY_SIZES.includes(body.companySize)) return 'Answer is not applicable.';
    if (body.scope === 'personal') return 'Answer is not applicable.';
  }
  return null;
}

function mockWavBytes() {
  const rate = 8000;
  const samples = Math.floor(rate * 0.15);
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples; i += 1) {
    buffer.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 4000), 44 + i * 2);
  }
  return buffer;
}

// ---------------------------------------------------------------------------
// Channels and payment requests (TASK-18-CHANNELS)
// ---------------------------------------------------------------------------

const MOCK_CHANNEL_MESSAGES = {
  invalid_input:
    'Check the account details and use a public HTTPS URL ending in the channel webhook path.',
  verification_failed:
    'The account could not be verified. Check the token, account and permissions.',
  existing_webhook:
    'This bot already uses a webhook. Remove it before connecting here, or configure webhook delivery on your server.',
  webhook_failed:
    'Telegram did not confirm the webhook registration. Check the public URL and try again.',
  activation_pending:
    'The setup was saved, but message delivery could not be confirmed. Retry the connection to continue.',
  server_managed:
    'This channel is managed by the server environment. Update it there and restart Nod.',
  pairing_unavailable:
    'This channel setup step is no longer available. Refresh Channels and try again.',
  save_failed:
    'Channel settings could not be saved securely. Check the setup before retrying.',
};

const MOCK_CHANNEL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const mockChannels = {
  ready: true,
  managed: { telegram: false, whatsapp: false },
  telegram: {
    provider: 'telegram',
    enabled: true,
    mode: 'polling',
    accountName: 'My Agent bot',
    accountHandle: '@my_agent_bot',
    pairedUser: 'Alex',
    pairedUsername: 'alex',
    allowedUserId: '123456789',
  },
  whatsapp: { provider: 'whatsapp', enabled: false },
  whatsappLink: null,
};

const mockPayments = new Map([
  [
    '77777777-7777-4777-8777-777777777777',
    {
      status: 'pending',
      origin: 'https://shop.example.com',
      amount: '$42.50',
      card: 'Visa ••4242',
      destinations: ['https://shop.example.com/checkout', 'https://pay.example.com'],
    },
  ],
  [
    '88888888-8888-4888-8888-888888888888',
    {
      status: 'expired',
      notEntered: true,
      origin: 'https://shop.example.com',
      amount: '$12.00',
      card: 'Visa ••4242',
      destinations: ['https://shop.example.com/checkout'],
    },
  ],
  [
    '99999999-9999-4999-8999-999999999999',
    {
      status: 'failed',
      origin: 'https://shop.example.com',
      amount: '$18.75',
      card: 'Visa ••4242',
      destinations: ['https://shop.example.com/checkout'],
    },
  ],
  [
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    {
      status: 'entering',
      origin: 'https://shop.example.com',
      amount: '$7.90',
      card: 'Visa ••4242',
      destinations: ['https://shop.example.com/checkout'],
    },
  ],
  [
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    {
      status: 'completed',
      origin: 'https://shop.example.com',
      amount: '$30.00',
      card: 'Visa ••4242',
      destinations: ['https://shop.example.com/checkout'],
    },
  ],
]);

function mockChannelCurrent(provider) {
  if (provider === 'telegram') {
    const channel = { ...mockChannels.telegram };
    if (mockChannels.managed.telegram) channel.managed = true;
    return channel;
  }
  const channel = { ...mockChannels.whatsapp };
  if (mockChannels.managed.whatsapp) channel.managed = true;
  if (channel.provider === 'whatsapp' && channel.enabled && channel.mode === 'linked') {
    const link = mockChannels.whatsappLink;
    if (link) {
      channel.connectionState = link.state;
      if (link.accountHandle) channel.accountHandle = link.accountHandle;
      if (link.accountName) channel.accountName = link.accountName;
    }
  }
  return channel;
}

function mockChannelSettingsPayload() {
  return {
    ready: mockChannels.ready,
    channels: [mockChannelCurrent('telegram'), mockChannelCurrent('whatsapp')],
  };
}

function mockChannelPairingCode() {
  return `${randomUUID().replace(/-/g, '')}${randomUUID().replace(/-/g, '')}`.slice(0, 32);
}

function mockIssueChannelPairing(provider, channel) {
  const handle = channel.accountHandle ?? '';
  const valid =
    provider === 'telegram'
      ? /^@[A-Za-z0-9_]{1,64}$/.test(handle)
      : /^\+\d{7,15}$/.test(handle);
  if (!valid) return null;
  const code = mockChannelPairingCode();
  channel.pairingExpiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  return {
    code,
    url:
      provider === 'telegram'
        ? `https://t.me/${handle.slice(1)}?start=${code}`
        : `https://wa.me/${handle.slice(1)}?text=${code}`,
  };
}

function mockChannelWebhookUrl(raw, provider) {
  if (raw === undefined) return { ok: true, value: undefined };
  if (typeof raw !== 'string') return { ok: false };
  const clean = raw.trim();
  if (!clean) return { ok: false };
  let url;
  try {
    url = new URL(clean);
  } catch {
    return { ok: false };
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const expected =
    url.pathname === `/api/webhooks/${provider}` ||
    new RegExp(`^/api/webhooks/${provider}/[A-Za-z0-9_-]{32,256}$`).test(url.pathname);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /^[\d.]+$/.test(host) ||
    host.includes(':') ||
    !host.includes('.') ||
    /(^|\.)(localhost|local|internal|test|invalid)$/.test(host) ||
    !expected
  ) {
    return { ok: false };
  }
  return { ok: true, value: url.href };
}

function mockChannelStrictBody(body, allowed) {
  return (
    body !== null &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    Object.keys(body).every((key) => allowed.includes(key))
  );
}

// ---------------------------------------------------------------------------
// Passwords & cards vault (TASK-18-VAULT)
// ---------------------------------------------------------------------------

const VAULT_LOGIN_ID_ONE = '7b8f1c2e-4a6d-4c8e-9f10-1a2b3c4d5e6f';
const VAULT_LOGIN_ID_TWO = '8c9e2d3f-5b7e-4d9f-a021-2b3c4d5e6f70';
const VAULT_CARD_ID_ONE = '9d0f3e4a-6c8f-4eaf-b132-3c4d5e6f7081';
let vaultStore = null;

function vaultData() {
  if (vaultStore) return vaultStore;
  const logins = [
    {
      id: VAULT_LOGIN_ID_ONE,
      label: 'Example account',
      origin: 'https://example.com',
      usernameHint: 'al…',
      username: 'alex@example.com',
      password: 'correct-horse-battery-staple',
      authenticator: 'JBSWY3DPEHPK3PXP',
      updatedAt: nowIso(-3600_000),
    },
    {
      id: VAULT_LOGIN_ID_TWO,
      label: 'GitHub',
      origin: 'https://github.com',
      usernameHint: 'al…',
      username: 'alexdev',
      password: 'gh-secret-9381',
      authenticator: undefined,
      updatedAt: nowIso(-7200_000),
    },
  ];
  const cards = [
    {
      id: VAULT_CARD_ID_ONE,
      label: 'Everyday card',
      brand: 'Visa',
      last4: '4242',
      cardholder: 'Alex Morgan',
      cardNumber: '4242424242424242',
      expiryMonth: 8,
      expiryYear: 2029,
      updatedAt: nowIso(-5400_000),
    },
  ];
  const activity = [
    {
      id: randomUUID(),
      at: nowIso(-1800_000),
      action: 'reveal',
      origin: 'https://example.com',
      itemId: VAULT_LOGIN_ID_ONE,
      itemKind: 'login',
      amountMinor: null,
      currency: null,
      task: '',
      reason: 'owner',
      basis: null,
    },
    {
      id: randomUUID(),
      at: nowIso(-2400_000),
      action: 'sign_in',
      origin: 'https://github.com',
      itemId: VAULT_LOGIN_ID_TWO,
      itemKind: 'login',
      amountMinor: null,
      currency: null,
      task: 'Check the nightly build',
      reason: 'allowed',
      basis: { kind: 'approved' },
    },
    {
      id: randomUUID(),
      at: nowIso(-3000_000),
      action: 'card',
      origin: 'https://shop.example.com',
      itemId: VAULT_CARD_ID_ONE,
      itemKind: 'card',
      amountMinor: 2599,
      currency: 'USD',
      task: 'Buy coffee beans',
      reason: 'schedule',
      basis: null,
    },
    {
      id: randomUUID(),
      at: nowIso(-3300_000),
      action: 'held',
      origin: 'https://shop.example.com',
      itemId: null,
      itemKind: null,
      amountMinor: 12900,
      currency: 'USD',
      task: 'Order a monitor',
      reason: 'asked',
      basis: null,
    },
  ];
  // Enough older rows for the Activity tab to show Load more.
  for (let index = 0; index < 52; index += 1) {
    activity.push({
      id: randomUUID(),
      at: nowIso(-(4000_000 + index * 600_000)),
      action: index % 2 ? 'sign_in' : 'session',
      origin: index % 2 ? 'https://example.com' : 'https://github.com',
      itemId: index % 2 ? VAULT_LOGIN_ID_ONE : VAULT_LOGIN_ID_TWO,
      itemKind: 'login',
      amountMinor: null,
      currency: null,
      task: `Routine ${index + 1}`,
      reason: 'allowed',
      basis: null,
    });
  }
  vaultStore = { logins, cards, activity };
  return vaultStore;
}

function mockVaultLoopback(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost');
}

function mockVaultOrigin(value) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) {
    return { ok: false, message: 'The website address is not valid. Enter a URL such as https://example.com.' };
  }
  let url;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return { ok: false, message: 'The website address is not valid. Enter a URL such as https://example.com.' };
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && mockVaultLoopback(url.hostname))) {
    return {
      ok: false,
      message:
        'This website address needs HTTPS. Use an address that starts with https://, such as https://example.com.',
    };
  }
  if (url.username || url.password) {
    return {
      ok: false,
      message: 'Remove the username and password from the website address. Enter them in the login fields.',
    };
  }
  if (!mockVaultLoopback(url.hostname) && !/[^.]\.[^.]/.test(url.hostname)) {
    return {
      ok: false,
      message: 'The website domain is incomplete. Enter the full domain, such as example.com.',
    };
  }
  return { ok: true, origin: url.origin };
}

function mockVaultStrictOrigin(value) {
  if (typeof value !== 'string' || !value.trim()) {
    return { ok: false, message: 'The website address is not valid. Enter a URL such as https://example.com.' };
  }
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return { ok: false, message: 'The website address is not valid. Enter a URL such as https://example.com.' };
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && mockVaultLoopback(url.hostname))) {
    return {
      ok: false,
      message:
        'This website address needs HTTPS. Use an address that starts with https://, such as https://example.com.',
    };
  }
  if (url.username || url.password) {
    return {
      ok: false,
      message: 'Remove the username and password from the website address. Enter them in the login fields.',
    };
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    return {
      ok: false,
      message: 'Use only the website origin, such as https://example.com. Remove the path, query, and fragment.',
    };
  }
  return { ok: true, origin: url.origin };
}

function mockVaultAuthenticator(value) {
  if (value === undefined) return { ok: true, value: undefined };
  if (typeof value !== 'string') {
    return {
      ok: false,
      message: 'The authenticator key is not valid. Paste the setup key or otpauth:// link from the website.',
    };
  }
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: undefined };
  if (/^otpauth:\/\//i.test(trimmed)) {
    if (!/[?&]secret=[A-Za-z2-7]+=*/i.test(trimmed)) {
      return {
        ok: false,
        message: 'The authenticator key is not valid. Paste the setup key or otpauth:// link from the website.',
      };
    }
    return { ok: true, value: trimmed };
  }
  const compact = trimmed.replace(/[\s-]+/g, '').toUpperCase();
  if (!/^[A-Z2-7]{16,}$/.test(compact)) {
    return {
      ok: false,
      message: 'The authenticator key is not valid. Paste the setup key or otpauth:// link from the website.',
    };
  }
  return { ok: true, value: compact };
}

function mockVaultCardNumber(value) {
  if (typeof value !== 'string' || !/^[0-9 -]+$/.test(value)) {
    return { ok: false, message: 'The card number is not valid. Check that all digits match your card.' };
  }
  const number = value.replace(/[ -]/g, '');
  if (!/^\d{12,19}$/.test(number) || /^(\d)\1+$/.test(number)) {
    return { ok: false, message: 'The card number is not valid. Check that all digits match your card.' };
  }
  let sum = 0;
  let double = false;
  for (let index = number.length - 1; index >= 0; index -= 1) {
    let digit = Number(number[index]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  if (sum % 10 !== 0) {
    return { ok: false, message: 'The card number is not valid. Check that all digits match your card.' };
  }
  return { ok: true, number };
}

function mockVaultCardExpiry(month, year) {
  const now = new Date();
  if (year > now.getUTCFullYear() + 30) {
    return {
      ok: false,
      message: 'The expiry year is too far in the future. Enter the year shown on your card.',
    };
  }
  if (year < now.getUTCFullYear() || (year === now.getUTCFullYear() && month < now.getUTCMonth() + 1)) {
    return { ok: false, message: 'This card has expired. Use a card that has not expired.' };
  }
  return { ok: true };
}

function mockVaultCardBrand(number) {
  if (number.startsWith('4')) return 'Visa';
  if (/^3[47]/.test(number)) return 'American Express';
  const prefix = Number(number.slice(0, 4));
  if (/^5[1-5]/.test(number) || (prefix >= 2221 && prefix <= 2720)) return 'Mastercard';
  if (/^(6011|65|64[4-9])/.test(number)) return 'Discover';
  return 'Card';
}

function vaultLoginMetadata(login) {
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(login.username);
  return {
    kind: 'login',
    id: login.id,
    label: login.label,
    origin: login.origin,
    usernameHint: login.usernameHint,
    identifierLabel: email ? 'Email' : 'Username',
    updatedAt: login.updatedAt,
  };
}

function vaultCardMetadata(card) {
  return {
    kind: 'card',
    id: card.id,
    label: card.label,
    brand: card.brand,
    last4: card.last4,
    expiryMonth: card.expiryMonth,
    expiryYear: card.expiryYear,
    updatedAt: card.updatedAt,
  };
}

function vaultActivityPresent(row) {
  return {
    id: row.id,
    at: row.at,
    action: row.action,
    origin: row.origin,
    ...(row.itemId ? { itemId: row.itemId } : {}),
    ...(row.itemKind ? { itemKind: row.itemKind } : {}),
    ...(row.amountMinor !== null && row.currency
      ? { amount: { minor: Number(row.amountMinor), currency: row.currency } }
      : {}),
    task: row.task,
    reason: row.reason,
    ...(row.basis ? { because: row.basis } : {}),
  };
}

async function mockVaultObject(req, res) {
  let body;
  try {
    body = await readJson(req);
  } catch {
    sendError(res, 400, 'Check the credential fields.');
    return null;
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendError(res, 400, 'Check the credential fields.');
    return null;
  }
  return body;
}

async function mockVaultStrictEmpty(req, res) {
  const body = await mockVaultObject(req, res);
  if (!body) return false;
  if (Object.keys(body).length > 0) {
    sendError(res, 400, 'Check the credential fields.');
    return false;
  }
  return true;
}

function vaultValidKeys(body, allowed) {
  return Object.keys(body).every((key) => allowed.has(key));
}

async function handleVault(req, res, method, path, requestUrl) {
  const isVault = path === '/api/vault' || path.startsWith('/api/vault/');
  if (!isVault) return false;
  if (OLD_SERVER) {
    sendError(res, 404, 'Not found.');
    return true;
  }
  const store = vaultData();
  const findLogin = (id) => store.logins.find((entry) => entry.id === id);
  const findCard = (id) => store.cards.find((entry) => entry.id === id);
  const trackReveal = (kind, origin, itemId) => {
    store.activity.unshift({
      id: randomUUID(),
      at: nowIso(),
      action: 'reveal',
      origin,
      itemId,
      itemKind: kind,
      amountMinor: null,
      currency: null,
      task: '',
      reason: 'owner',
      basis: null,
    });
  };

  if (method === 'GET' && path === '/api/vault') {
    const logins = store.logins.map((login) => ({ ...vaultLoginMetadata(login), username: login.username }));
    const cards = store.cards.map(vaultCardMetadata);
    const entries = [...logins, ...cards].sort((left, right) =>
      String(right.updatedAt).localeCompare(String(left.updatedAt)),
    );
    sendJson(res, 200, entries);
    return true;
  }

  if (method === 'GET' && path === '/api/vault/activity') {
    for (const key of requestUrl.searchParams.keys()) {
      if (!['at', 'id', 'origin', 'item'].includes(key)) {
        sendError(res, 400, 'Check the request.');
        return true;
      }
    }
    const at = requestUrl.searchParams.get('at');
    const id = requestUrl.searchParams.get('id');
    const originRaw = requestUrl.searchParams.get('origin');
    const itemRaw = requestUrl.searchParams.get('item');
    if ((at === null) !== (id === null)) {
      sendError(res, 400, 'Check the request.');
      return true;
    }
    let before = null;
    if (at !== null && id !== null) {
      if (!Number.isFinite(Date.parse(at)) || !UUID_RE.test(id)) {
        sendError(res, 400, 'Check the request.');
        return true;
      }
      before = { at: new Date(at).toISOString(), id };
    }
    let origin = null;
    if (originRaw !== null && originRaw !== '') {
      const checked = mockVaultStrictOrigin(originRaw);
      if (!checked.ok) {
        sendError(res, 400, 'Check the request.');
        return true;
      }
      origin = checked.origin;
    }
    let item = null;
    if (itemRaw !== null && itemRaw !== '') {
      if (!UUID_RE.test(itemRaw)) {
        sendError(res, 400, 'Check the request.');
        return true;
      }
      item = itemRaw;
    }
    const sorted = [...store.activity].sort((left, right) => {
      if (left.at === right.at) return left.id < right.id ? 1 : -1;
      return left.at < right.at ? 1 : -1;
    });
    const filtered = sorted.filter((row) => {
      if (origin && row.origin !== origin) return false;
      if (item && row.itemId !== item) return false;
      if (before && !(row.at < before.at || (row.at === before.at && row.id < before.id))) {
        return false;
      }
      return true;
    });
    const page = filtered.slice(0, 50);
    const last = page[page.length - 1];
    const week = { signIns: 0, payments: 0, held: 0 };
    const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const row of store.activity) {
      if (Date.parse(row.at) < weekAgo) continue;
      if (row.action === 'sign_in' || row.action === 'session') week.signIns += 1;
      else if (row.action === 'card') week.payments += 1;
      else if (row.action === 'held') week.held += 1;
    }
    sendJson(res, 200, {
      week,
      entries: page.map(vaultActivityPresent),
      ...(filtered.length > 50 && last ? { next: { at: last.at, id: last.id } } : {}),
    });
    return true;
  }

  if (method === 'POST' && path === '/api/vault/import') {
    const body = await mockVaultObject(req, res);
    if (!body) return true;
    if (
      !vaultValidKeys(body, new Set(['logins'])) ||
      !Array.isArray(body.logins) ||
      body.logins.length < 1
    ) {
      sendError(res, 400, 'Check the credential fields.');
      return true;
    }
    const result = { imported: 0, existing: 0, skipped: 0, authenticatorKeys: 0 };
    const known = new Map();
    for (const login of store.logins) {
      known.set(JSON.stringify([login.origin, login.username]), login);
    }
    for (const item of body.logins) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        result.skipped += 1;
        continue;
      }
      if (
        !vaultValidKeys(item, new Set(['label', 'origin', 'username', 'password', 'authenticatorKey'])) ||
        typeof item.label !== 'string' ||
        typeof item.origin !== 'string' ||
        item.origin.length > 2048 ||
        typeof item.username !== 'string' ||
        typeof item.password !== 'string' ||
        item.password.length < 1 ||
        (item.authenticatorKey !== undefined &&
          (typeof item.authenticatorKey !== 'string' || item.authenticatorKey.length > 2048))
      ) {
        result.skipped += 1;
        continue;
      }
      const origin = mockVaultStrictOrigin(item.origin);
      const authenticator = mockVaultAuthenticator(item.authenticatorKey);
      if (!origin.ok || !authenticator.ok) {
        result.skipped += 1;
        continue;
      }
      const account = JSON.stringify([origin.origin, item.username]);
      const existing = known.get(account);
      if (existing) {
        result.existing += 1;
        if (authenticator.value && !existing.authenticator) {
          existing.authenticator = authenticator.value;
          existing.updatedAt = nowIso();
          result.authenticatorKeys += 1;
        }
        continue;
      }
      const created = {
        id: randomUUID(),
        label: (item.label.trim() || new URL(origin.origin).hostname.replace(/^www\./, '')).slice(0, 100),
        origin: origin.origin,
        usernameHint: item.username ? `${item.username.slice(0, 2)}…` : '',
        username: item.username,
        password: item.password,
        authenticator: authenticator.value,
        updatedAt: nowIso(),
      };
      store.logins.push(created);
      known.set(account, created);
      result.imported += 1;
      if (authenticator.value) result.authenticatorKeys += 1;
    }
    sendJson(res, 200, result);
    return true;
  }

  if (method === 'POST' && path === '/api/vault') {
    const body = await mockVaultObject(req, res);
    if (!body) return true;
    if (body.kind !== undefined && body.kind !== 'login' && body.kind !== 'card') {
      sendError(res, 400, 'Check the credential fields.');
      return true;
    }
    if (body.kind === 'card') {
      if (
        !vaultValidKeys(body, new Set(['kind', 'label', 'cardholder', 'expiryMonth', 'expiryYear', 'cardNumber'])) ||
        typeof body.label !== 'string' ||
        !body.label.trim() ||
        body.label.trim().length > 100 ||
        typeof body.cardholder !== 'string' ||
        !body.cardholder.trim() ||
        body.cardholder.trim().length > 200 ||
        !Number.isInteger(body.expiryMonth) ||
        body.expiryMonth < 1 ||
        body.expiryMonth > 12 ||
        !Number.isInteger(body.expiryYear) ||
        body.expiryYear < 2000 ||
        body.expiryYear > 9999 ||
        typeof body.cardNumber !== 'string' ||
        body.cardNumber.length > 40
      ) {
        sendError(res, 400, 'Check the credential fields.');
        return true;
      }
      const expiry = mockVaultCardExpiry(body.expiryMonth, body.expiryYear);
      if (!expiry.ok) {
        sendError(res, 400, expiry.message);
        return true;
      }
      const checked = mockVaultCardNumber(body.cardNumber);
      if (!checked.ok) {
        sendError(res, 400, checked.message);
        return true;
      }
      const card = {
        id: randomUUID(),
        label: body.label.trim(),
        cardholder: body.cardholder.trim(),
        cardNumber: checked.number,
        brand: mockVaultCardBrand(checked.number),
        last4: checked.number.slice(-4),
        expiryMonth: body.expiryMonth,
        expiryYear: body.expiryYear,
        updatedAt: nowIso(),
      };
      store.cards.push(card);
      sendJson(res, 200, vaultCardMetadata(card));
      return true;
    }
    if (
      !vaultValidKeys(body, new Set(['kind', 'label', 'origin', 'username', 'password', 'authenticatorKey'])) ||
      typeof body.label !== 'string' ||
      !body.label.trim() ||
      body.label.trim().length > 100 ||
      typeof body.origin !== 'string' ||
      body.origin.length > 2048 ||
      (body.username !== undefined && typeof body.username !== 'string') ||
      (body.password !== undefined && typeof body.password !== 'string') ||
      (body.authenticatorKey !== undefined &&
        (typeof body.authenticatorKey !== 'string' || body.authenticatorKey.length > 2048))
    ) {
      sendError(res, 400, 'Check the credential fields.');
      return true;
    }
    const origin = mockVaultOrigin(body.origin);
    if (!origin.ok) {
      sendError(res, 400, origin.message);
      return true;
    }
    const username = body.username ?? '';
    const password = body.password ?? '';
    if (!username.trim() && !password) {
      sendError(res, 400, 'Add a username, email or password for this login.');
      return true;
    }
    const authenticator = mockVaultAuthenticator(body.authenticatorKey);
    if (!authenticator.ok) {
      sendError(res, 400, authenticator.message);
      return true;
    }
    const label = body.label.trim();
    const existing = store.logins.find(
      (login) => login.origin === origin.origin && login.username === username,
    );
    if (existing) {
      existing.label = label;
      existing.password = password || existing.password;
      if (authenticator.value !== undefined) existing.authenticator = authenticator.value;
      existing.updatedAt = nowIso();
      sendJson(res, 200, vaultLoginMetadata(existing));
      return true;
    }
    const login = {
      id: randomUUID(),
      label,
      origin: origin.origin,
      usernameHint: username ? `${username.slice(0, 2)}…` : '',
      username,
      password,
      authenticator: authenticator.value,
      updatedAt: nowIso(),
    };
    store.logins.push(login);
    sendJson(res, 200, vaultLoginMetadata(login));
    return true;
  }

  const iconMatch = /^\/api\/vault\/([^/]+)\/icon$/.exec(path);
  if (method === 'GET' && iconMatch) {
    const id = decodeURIComponent(iconMatch[1]);
    const login = UUID_RE.test(id) ? findLogin(id) : null;
    if (!login) {
      sendError(res, 404, 'The website icon is unavailable.');
      return true;
    }
    let initial = '?';
    let color = '#566943';
    try {
      const host = new URL(login.origin).hostname.replace(/^www\./, '');
      initial = (host[0] || '?').toUpperCase();
      color = `hsl(${(host.charCodeAt(0) * 37) % 360} 35% 42%)`;
    } catch {
      // Keep the calm fallback tile.
    }
    const safe = initial.replace(/[<>&"']/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${color}"/><text x="32" y="42" font-family="Arial, sans-serif" font-size="30" font-weight="700" fill="#ffffff" text-anchor="middle">${safe}</text></svg>`;
    res.writeHead(200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    res.end(svg);
    return true;
  }

  const detailsMatch = /^\/api\/vault\/([^/]+)\/details$/.exec(path);
  if (method === 'POST' && detailsMatch) {
    if (!(await mockVaultStrictEmpty(req, res))) return true;
    const id = decodeURIComponent(detailsMatch[1]);
    if (!UUID_RE.test(id)) {
      sendError(res, 400, 'Check the credential fields.');
      return true;
    }
    const card = findCard(id);
    if (card) {
      sendJson(res, 200, { ...vaultCardMetadata(card), cardholder: card.cardholder });
      return true;
    }
    const login = findLogin(id);
    if (!login) {
      sendError(res, 404, 'This saved login could not be found.');
      return true;
    }
    sendJson(res, 200, {
      ...vaultLoginMetadata(login),
      username: login.username,
      hasPassword: Boolean(login.password),
      hasAuthenticator: Boolean(login.authenticator),
    });
    return true;
  }

  const passwordMatch = /^\/api\/vault\/([^/]+)\/password$/.exec(path);
  if (method === 'POST' && passwordMatch) {
    if (!(await mockVaultStrictEmpty(req, res))) return true;
    const id = decodeURIComponent(passwordMatch[1]);
    if (!UUID_RE.test(id)) {
      sendError(res, 400, 'Check the credential fields.');
      return true;
    }
    const login = findLogin(id);
    if (!login) {
      sendError(res, 404, 'This saved login could not be found.');
      return true;
    }
    trackReveal('login', login.origin, login.id);
    sendJson(res, 200, { password: login.password });
    return true;
  }

  const cardNumberMatch = /^\/api\/vault\/([^/]+)\/card-number$/.exec(path);
  if (method === 'POST' && cardNumberMatch) {
    if (!(await mockVaultStrictEmpty(req, res))) return true;
    const id = decodeURIComponent(cardNumberMatch[1]);
    if (!UUID_RE.test(id)) {
      sendError(res, 400, 'Check the credential fields.');
      return true;
    }
    const card = findCard(id);
    if (!card) {
      sendError(res, 404, 'This saved card could not be found.');
      return true;
    }
    trackReveal('card', 'nod:vault', card.id);
    sendJson(res, 200, { cardNumber: card.cardNumber });
    return true;
  }

  const idMatch = /^\/api\/vault\/([^/]+)$/.exec(path);
  if (method === 'PATCH' && idMatch) {
    const id = decodeURIComponent(idMatch[1]);
    if (!UUID_RE.test(id)) {
      sendError(res, 400, 'Check the credential fields.');
      return true;
    }
    const body = await mockVaultObject(req, res);
    if (!body) return true;
    if (body.kind !== undefined && body.kind !== 'login' && body.kind !== 'card') {
      sendError(res, 400, 'Check the credential fields.');
      return true;
    }
    if (body.kind === 'card') {
      if (
        !vaultValidKeys(body, new Set(['kind', 'label', 'cardholder', 'expiryMonth', 'expiryYear', 'cardNumber'])) ||
        typeof body.label !== 'string' ||
        !body.label.trim() ||
        body.label.trim().length > 100 ||
        typeof body.cardholder !== 'string' ||
        !body.cardholder.trim() ||
        body.cardholder.trim().length > 200 ||
        !Number.isInteger(body.expiryMonth) ||
        body.expiryMonth < 1 ||
        body.expiryMonth > 12 ||
        !Number.isInteger(body.expiryYear) ||
        body.expiryYear < 2000 ||
        body.expiryYear > 9999 ||
        (body.cardNumber !== undefined &&
          (typeof body.cardNumber !== 'string' || body.cardNumber.length > 40))
      ) {
        sendError(res, 400, 'Check the credential fields.');
        return true;
      }
      const expiry = mockVaultCardExpiry(body.expiryMonth, body.expiryYear);
      if (!expiry.ok) {
        sendError(res, 400, expiry.message);
        return true;
      }
      let replacement;
      if (body.cardNumber !== undefined) {
        const checked = mockVaultCardNumber(body.cardNumber);
        if (!checked.ok) {
          sendError(res, 400, checked.message);
          return true;
        }
        replacement = checked.number;
      }
      const card = findCard(id);
      if (!card) {
        sendError(res, 404, 'This saved card could not be found.');
        return true;
      }
      const number = replacement ?? card.cardNumber;
      card.label = body.label.trim();
      card.cardholder = body.cardholder.trim();
      card.cardNumber = number;
      card.brand = mockVaultCardBrand(number);
      card.last4 = number.slice(-4);
      card.expiryMonth = body.expiryMonth;
      card.expiryYear = body.expiryYear;
      card.updatedAt = nowIso();
      sendJson(res, 200, vaultCardMetadata(card));
      return true;
    }
    if (
      !vaultValidKeys(body, new Set(['kind', 'label', 'username', 'password', 'authenticatorKey'])) ||
      typeof body.label !== 'string' ||
      !body.label.trim() ||
      body.label.trim().length > 100 ||
      typeof body.username !== 'string' ||
      (body.password !== undefined && typeof body.password !== 'string') ||
      (body.authenticatorKey !== undefined &&
        (typeof body.authenticatorKey !== 'string' || body.authenticatorKey.length > 2048))
    ) {
      sendError(res, 400, 'Check the credential fields.');
      return true;
    }
    const login = findLogin(id);
    if (!login) {
      sendError(res, 404, 'This saved login could not be found.');
      return true;
    }
    const authenticator = mockVaultAuthenticator(body.authenticatorKey);
    if (!authenticator.ok) {
      sendError(res, 400, authenticator.message);
      return true;
    }
    const nextPassword = body.password ? body.password : login.password;
    if (!body.username.trim() && !nextPassword) {
      sendError(res, 400, 'Add a username, email or password for this login.');
      return true;
    }
    login.label = body.label.trim();
    login.username = body.username;
    login.usernameHint = body.username ? `${body.username.slice(0, 2)}…` : '';
    login.password = nextPassword;
    if (body.authenticatorKey !== undefined) {
      login.authenticator = authenticator.value;
    }
    login.updatedAt = nowIso();
    sendJson(res, 200, vaultLoginMetadata(login));
    return true;
  }

  if (method === 'DELETE' && idMatch) {
    const id = decodeURIComponent(idMatch[1]);
    if (!UUID_RE.test(id)) {
      sendError(res, 400, 'Check the credential fields.');
      return true;
    }
    store.logins = store.logins.filter((entry) => entry.id !== id);
    store.cards = store.cards.filter((entry) => entry.id !== id);
    sendJson(res, 200, { ok: true });
    return true;
  }

  sendError(res, 404, 'Not found.');
  return true;
}

async function handleChannelsAndPayments(req, res, method, path, requestUrl) {
  const isChannel = path === '/api/channel-settings' || path.startsWith('/api/channel-settings/');
  const isPayment = path === '/api/payment-requests' || path.startsWith('/api/payment-requests/');
  const isControl =
    method === 'POST' &&
    (path === '/mock/channel-managed' || path === '/mock/channel-whatsapp-state');
  if (!isChannel && !isPayment && !isControl) return false;
  if (OLD_SERVER) {
    sendError(res, 404, 'Not found.');
    return true;
  }
  if (isControl) {
    const body = await readJson(req);
    if (path === '/mock/channel-managed') {
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        (body.provider !== 'telegram' && body.provider !== 'whatsapp') ||
        typeof body.managed !== 'boolean'
      ) {
        sendError(res, 400, 'Send a provider and a managed flag.');
        return true;
      }
      mockChannels.managed[body.provider] = body.managed;
      const channels = mockChannelSettingsPayload();
      sendJson(res, 200, { ok: true, ...channels });
      return true;
    }
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      !['connecting', 'awaiting_scan', 'connected', 'disconnected', 'logged_out', 'expired', 'failed'].includes(
        body.state,
      )
    ) {
      sendError(res, 400, 'Send a WhatsApp link state.');
      return true;
    }
    if (!mockChannels.whatsappLink) {
      mockChannels.whatsappLink = {
        pairingId: randomUUID(),
        state: body.state,
        expiresAt: new Date(Date.now() + 60 * 1000).toISOString(),
        accountHandle: '+15550001111',
        accountName: 'Alex',
      };
    } else {
      mockChannels.whatsappLink.state = body.state;
      if (body.state === 'connected') {
        mockChannels.whatsappLink.linkedAt = nowIso();
        delete mockChannels.whatsappLink.qr;
      } else if (body.state === 'awaiting_scan') {
        mockChannels.whatsappLink.qr = '2@mock-whatsapp-qr-payload';
      }
    }
    sendJson(res, 200, { ok: true, link: { ...mockChannels.whatsappLink } });
    return true;
  }

  if (isChannel) {
    if (path === '/api/channel-settings') {
      if (method !== 'GET') {
        sendError(res, 404, 'Not found.');
        return true;
      }
      sendJson(res, 200, mockChannelSettingsPayload());
      return true;
    }
    if (path === '/api/channel-settings/telegram/pairing') {
      if (method !== 'POST') {
        sendError(res, 404, 'Not found.');
        return true;
      }
      if (mockChannels.managed.telegram) {
        sendError(res, 409, MOCK_CHANNEL_MESSAGES.server_managed);
        return true;
      }
      const channel = mockChannels.telegram;
      if (!channel.enabled) {
        sendError(res, 400, MOCK_CHANNEL_MESSAGES.pairing_unavailable);
        return true;
      }
      const pairing = mockIssueChannelPairing('telegram', channel);
      if (!pairing) {
        sendError(res, 400, MOCK_CHANNEL_MESSAGES.verification_failed);
        return true;
      }
      sendJson(res, 200, {
        ok: true,
        channel: mockChannelCurrent('telegram'),
        pairingUrl: pairing.url,
      });
      return true;
    }
    if (path === '/api/channel-settings/whatsapp/phone') {
      if (method !== 'POST') {
        sendError(res, 404, 'Not found.');
        return true;
      }
      if (mockChannels.managed.whatsapp) {
        sendError(res, 409, MOCK_CHANNEL_MESSAGES.server_managed);
        return true;
      }
      const channel = mockChannelCurrent('whatsapp');
      if (
        !channel.enabled ||
        channel.mode !== 'linked' ||
        mockChannels.whatsappLink?.state !== 'connected'
      ) {
        sendError(res, 400, MOCK_CHANNEL_MESSAGES.pairing_unavailable);
        return true;
      }
      const pairing = mockIssueChannelPairing('whatsapp', channel);
      if (!pairing) {
        sendError(res, 400, MOCK_CHANNEL_MESSAGES.pairing_unavailable);
        return true;
      }
      mockChannels.whatsapp.pairingExpiresAt = channel.pairingExpiresAt;
      sendJson(res, 200, {
        ok: true,
        channel: mockChannelCurrent('whatsapp'),
        pairingUrl: pairing.url,
      });
      return true;
    }
    if (path === '/api/channel-settings/whatsapp/pairing') {
      const current = mockChannelCurrent('whatsapp');
      const link = mockChannels.whatsappLink;
      if (method === 'GET') {
        if (!current.enabled || current.mode !== 'linked' || !link) {
          sendError(res, 400, MOCK_CHANNEL_MESSAGES.pairing_unavailable);
          return true;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(link));
        return true;
      }
      if (method === 'POST' || method === 'DELETE') {
        if (method === 'DELETE' && mockChannels.managed.whatsapp) {
          sendError(res, 409, MOCK_CHANNEL_MESSAGES.server_managed);
          return true;
        }
        const body = await readJson(req);
        if (
          !mockChannelStrictBody(body, ['pairingId']) ||
          typeof body.pairingId !== 'string' ||
          !MOCK_CHANNEL_UUID.test(body.pairingId)
        ) {
          sendError(res, 400, MOCK_CHANNEL_MESSAGES.save_failed);
          return true;
        }
        if (method === 'DELETE') {
          if (
            !current.enabled ||
            current.mode !== 'linked' ||
            !link ||
            link.pairingId !== body.pairingId
          ) {
            sendJson(res, 200, { ok: true, channel: current });
            return true;
          }
          mockChannels.whatsappLink = null;
          mockChannels.whatsapp = { provider: 'whatsapp', enabled: false };
          sendJson(res, 200, { ok: true, channel: { provider: 'whatsapp', enabled: false } });
          return true;
        }
        if (!current.enabled || current.mode !== 'linked' || !link) {
          sendError(res, 400, MOCK_CHANNEL_MESSAGES.pairing_unavailable);
          return true;
        }
        if (link.pairingId !== body.pairingId) {
          sendError(res, 400, MOCK_CHANNEL_MESSAGES.pairing_unavailable);
          return true;
        }
        mockChannels.whatsappLink = {
          pairingId: randomUUID(),
          state: 'awaiting_scan',
          qr: `2@mock-whatsapp-qr-${Date.now()}`,
          expiresAt: new Date(Date.now() + 60 * 1000).toISOString(),
          accountHandle: link.accountHandle,
          accountName: link.accountName,
        };
        sendJson(res, 200, mockChannels.whatsappLink);
        return true;
      }
      sendError(res, 404, 'Not found.');
      return true;
    }
    const reconnectMatch = /^\/api\/channel-settings\/([^/]+)\/reconnect$/.exec(path);
    if (reconnectMatch) {
      if (method !== 'POST') {
        sendError(res, 404, 'Not found.');
        return true;
      }
      const provider = decodeURIComponent(reconnectMatch[1]);
      if (provider !== 'telegram' && provider !== 'whatsapp') {
        sendError(res, 400, MOCK_CHANNEL_MESSAGES.save_failed);
        return true;
      }
      const channel = mockChannelCurrent(provider);
      if (!channel.enabled) {
        sendError(res, 400, MOCK_CHANNEL_MESSAGES.pairing_unavailable);
        return true;
      }
      sendJson(res, 200, { ok: true, channel });
      return true;
    }
    const providerMatch = /^\/api\/channel-settings\/([^/]+)$/.exec(path);
    if (providerMatch) {
      const provider = decodeURIComponent(providerMatch[1]);
      if (provider !== 'telegram' && provider !== 'whatsapp') {
        sendError(res, 400, MOCK_CHANNEL_MESSAGES.save_failed);
        return true;
      }
      if (method === 'DELETE') {
        if (mockChannels.managed[provider]) {
          sendError(res, 409, MOCK_CHANNEL_MESSAGES.server_managed);
          return true;
        }
        if (provider === 'telegram') {
          mockChannels.telegram = { provider: 'telegram', enabled: false };
        } else {
          mockChannels.whatsappLink = null;
          mockChannels.whatsapp = { provider: 'whatsapp', enabled: false };
        }
        sendJson(res, 200, { ok: true, channel: { provider, enabled: false } });
        return true;
      }
      if (method !== 'PUT') {
        sendError(res, 404, 'Not found.');
        return true;
      }
      if (mockChannels.managed[provider]) {
        sendError(res, 409, MOCK_CHANNEL_MESSAGES.server_managed);
        return true;
      }
      const body = await readJson(req);
      if (provider === 'telegram') {
        if (
          !mockChannelStrictBody(body, ['botToken', 'webhookUrl']) ||
          typeof body.botToken !== 'string'
        ) {
          sendError(res, 400, MOCK_CHANNEL_MESSAGES.invalid_input);
          return true;
        }
        const tokens = body.botToken.match(/(?<![\w:-])\d+:[\w-]+(?![\w:-])/g) ?? [];
        const token = tokens.length === 1 ? tokens[0] : '';
        if (!/^\d+:[A-Za-z0-9_-]+$/.test(token) || token.length > 512) {
          sendError(res, 400, MOCK_CHANNEL_MESSAGES.invalid_input);
          return true;
        }
        const webhook = mockChannelWebhookUrl(body.webhookUrl, 'telegram');
        if (!webhook.ok) {
          sendError(res, 400, MOCK_CHANNEL_MESSAGES.invalid_input);
          return true;
        }
        const accountId = token.split(':')[0];
        const channel = {
          provider: 'telegram',
          enabled: true,
          mode: webhook.value ? 'webhook' : 'polling',
          accountName: 'My Agent bot',
          accountHandle: `@bot${accountId}`,
          ...(webhook.value
            ? { webhookUrl: webhook.value, webhookStatus: 'registration_pending' }
            : {}),
        };
        mockChannels.telegram = channel;
        const pairing = mockIssueChannelPairing('telegram', channel);
        sendJson(res, 200, {
          ok: true,
          channel: mockChannelCurrent('telegram'),
          ...(pairing ? { pairingUrl: pairing.url } : {}),
        });
        return true;
      }
      const linked =
        mockChannelStrictBody(body, ['mode', 'policyConfirmed']) &&
        body.mode === 'linked' &&
        body.policyConfirmed === true;
      if (linked) {
        const expiresAt = new Date(Date.now() + 60 * 1000).toISOString();
        mockChannels.whatsapp = {
          provider: 'whatsapp',
          enabled: true,
          mode: 'linked',
          accountName: 'Alex',
          accountHandle: '+15550001111',
        };
        mockChannels.whatsappLink = {
          pairingId: randomUUID(),
          state: 'awaiting_scan',
          qr: '2@mock-whatsapp-qr-payload',
          expiresAt,
          accountHandle: '+15550001111',
          accountName: 'Alex',
        };
        sendJson(res, 200, { ok: true, channel: mockChannelCurrent('whatsapp') });
        return true;
      }
      if (
        !mockChannelStrictBody(body, [
          'accessToken',
          'appSecret',
          'phoneNumberId',
          'allowedNumber',
          'verifyToken',
          'webhookUrl',
          'policyConfirmed',
        ]) ||
        body.policyConfirmed !== true ||
        typeof body.accessToken !== 'string' ||
        body.accessToken.trim().length < 10 ||
        body.accessToken.trim().length > 4096 ||
        typeof body.appSecret !== 'string' ||
        !/^[a-fA-F0-9]{32}$/.test(body.appSecret.trim()) ||
        typeof body.phoneNumberId !== 'string' ||
        !/^\d{1,30}$/.test(body.phoneNumberId.trim()) ||
        typeof body.allowedNumber !== 'string' ||
        !/^\d{7,15}$/.test(body.allowedNumber.trim()) ||
        typeof body.verifyToken !== 'string' ||
        !/^[A-Za-z0-9_-]{16,256}$/.test(body.verifyToken)
      ) {
        sendError(res, 400, MOCK_CHANNEL_MESSAGES.invalid_input);
        return true;
      }
      const webhook = mockChannelWebhookUrl(body.webhookUrl, 'whatsapp');
      if (!webhook.ok) {
        sendError(res, 400, MOCK_CHANNEL_MESSAGES.invalid_input);
        return true;
      }
      mockChannels.whatsappLink = null;
      mockChannels.whatsapp = {
        provider: 'whatsapp',
        enabled: true,
        mode: 'webhook',
        accountName: 'My Agent Business',
        accountHandle: '+15550001111',
        webhookStatus: 'manual_setup',
        ...(webhook.value ? { webhookUrl: webhook.value } : {}),
      };
      sendJson(res, 200, { ok: true, channel: mockChannelCurrent('whatsapp') });
      return true;
    }
    sendError(res, 404, 'Not found.');
    return true;
  }

  if (path === '/api/payment-requests') {
    sendError(res, 404, 'Not found.');
    return true;
  }
  const statusMatch = /^\/api\/payment-requests\/([^/]+)\/status$/.exec(path);
  if (statusMatch) {
    if (method !== 'GET') {
      sendError(res, 404, 'Not found.');
      return true;
    }
    const id = decodeURIComponent(statusMatch[1]);
    if (!MOCK_CHANNEL_UUID.test(id)) {
      sendError(res, 404, 'This payment request is unavailable.');
      return true;
    }
    const record = mockPayments.get(id);
    if (!record) {
      sendError(res, 404, 'This payment request is unavailable.');
      return true;
    }
    sendJson(res, 200, {
      status: record.status,
      ...(record.notEntered ? { notEntered: true } : {}),
    });
    return true;
  }
  const paymentMatch = /^\/api\/payment-requests\/([^/]+)$/.exec(path);
  if (paymentMatch) {
    const id = decodeURIComponent(paymentMatch[1]);
    if (method === 'GET') {
      if (!MOCK_CHANNEL_UUID.test(id)) {
        sendError(res, 404, 'This payment request is unavailable.');
        return true;
      }
      const record = mockPayments.get(id);
      if (!record || record.status !== 'pending') {
        sendError(res, 409, 'This payment request is no longer open.');
        return true;
      }
      sendJson(res, 200, {
        origin: record.origin,
        amount: record.amount,
        card: record.card,
        destinations: [...record.destinations],
      });
      return true;
    }
    if (method === 'POST') {
      const body = await readJson(req);
      const valid =
        mockChannelStrictBody(body, ['code']) &&
        typeof body.code === 'string' &&
        /^\d{3,4}$/.test(body.code) &&
        MOCK_CHANNEL_UUID.test(id);
      if (!valid) {
        sendError(res, 400, 'Check the payment fields.');
        return true;
      }
      const record = mockPayments.get(id);
      if (!record || record.status !== 'pending') {
        sendError(res, 409, 'This payment needs a fresh secure request.');
        return true;
      }
      record.status = 'completed';
      sendJson(res, 200, { ok: true });
      return true;
    }
    sendError(res, 404, 'Not found.');
    return true;
  }
  sendError(res, 404, 'Not found.');
  return true;
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Mock Nod server listening on http://localhost:${PORT}`);
  console.log(`Access token: ${TOKEN}`);
  console.log('Android emulator: http://10.0.2.2:' + PORT + ' (use adb reverse tcp:' + PORT + ' tcp:' + PORT + ' and http://localhost:' + PORT + ')');
  console.log('Send text with: stream words (default), "work", "slow", "approve", "question", "question multiple", "signin", "error", "card", "drop", "no model", "browser" (handoff), "browse" (agent using the browser).');
});
