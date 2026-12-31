// Studio tools: fixed local Docker jobs, MCP registration, stored media results,
// limits, failures, queueing and stop.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../src/store.mjs';
import { MediaService } from '../src/media.mjs';
import { createMcp } from '../src/mcp.mjs';
import { STUDIO_TOOLS } from '../src/studio.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const MP4 = Buffer.from('000000186674797069736f6d0000000069736f6d', 'hex');
const KEY = 'mcp-key-for-tests-0123456789-abcdef';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * A fake Docker runner. The responder sees the job folder, the request JSON and
 * the mounted arguments, and writes /job/out/result.json and output files.
 */
function createFakeRunner(responder = defaultResponder) {
  const state = { calls: [], removed: [], inspected: 0, hasImage: true, signals: [] };
  const runner = {
    state,
    inspectCount: 0,
    async inspect() {
      state.inspected += 1;
      return state.hasImage;
    },
    async run(args, options = {}) {
      const mountAt = args.indexOf('-v');
      assert.ok(mountAt > 0, 'docker args need a mounted job folder');
      const mount = args[mountAt + 1];
      assert.ok(mount.endsWith(':/job:rw'), 'mount must be /job:rw');
      const jobDir = mount.slice(0, -':/job:rw'.length);
      const request = JSON.parse(readFileSync(path.join(jobDir, 'request.json'), 'utf8'));
      const inDir = path.join(jobDir, 'in');
      const inputs = existsSync(inDir)
        ? readdirSync(inDir).sort().map((name) => ({ name, size: statSync(path.join(inDir, name)).size }))
        : [];
      const call = { args, jobDir, request, inputs };
      state.calls.push(call);
      state.signals.push(options.signal);
      const outcome = await responder(call, options, state);
      if (options.signal && options.signal.aborted && !outcome) return { status: -1, stdout: '', stderr: 'killed' };
      return outcome === undefined ? { status: 0, stdout: '', stderr: '' } : outcome;
    },
    async remove(name) {
      state.removed.push(name);
    },
  };
  return runner;
}

async function defaultResponder(call) {
  const outDir = path.join(call.jobDir, 'out');
  const script = call.args[call.args.length - 2];
  if (script === 'studio-join' || script === 'studio-caption') {
    writeFileSync(path.join(outDir, 'joined.mp4'), MP4);
    writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({
      files: [{ path: '/job/out/joined.mp4', type: 'video/mp4', name: 'joined.mp4' }],
      info: script === 'studio-join'
        ? { width: 1280, height: 720, seconds: 6, clips: 2, hasAudio: true }
        : { width: 1280, height: 720, seconds: 4, hasAudio: true, captions: 1, font: 'Vazirmatn' },
    }));
    return { status: 0, stdout: '', stderr: '' };
  }
  if (script === 'studio-check') {
    writeFileSync(path.join(outDir, 'check-sheet.png'), PNG);
    writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({
      files: [{ path: '/job/out/check-sheet.png', type: 'image/png', name: 'check-sheet.png' }],
      info: {
        width: 1280, height: 720, fps: 30, seconds: 3, hasAudio: true,
        frameCount: 3, sheetFrames: 3, sceneCuts: [1.5],
        transcript: { language: 'fa', text: 'سلام دنیا', segments: [{ start: 0, end: 2, text: 'سلام دنیا' }] },
        expected: { text: 'سلام دنیا', totalWords: 2, foundWords: 2, missingWords: [], ratio: 1 },
      },
    }));
    return { status: 0, stdout: '', stderr: '' };
  }
  writeFileSync(path.join(outDir, 'out.png'), PNG);
  writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({
    files: [{ path: '/job/out/out.png', type: 'image/png', name: 'out.png' }],
    info: { width: 1, height: 1 },
  }));
  return { status: 0, stdout: '', stderr: '' };
}

async function setup(responder) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'my-apps-studio-test-'));
  const dataFile = path.join(dir, 'my-apps.db');
  const store = new Store(dataFile);
  const runner = createFakeRunner(responder);
  const workRoot = path.join(dir, 'work');
  mkdirSync(workRoot);
  const media = new MediaService({
    store,
    dataFile,
    settings: {
      openrouterOrigin: 'https://openrouter.ai',
      tz: 'Europe/London',
      mediaListTtlMs: 60000,
      studioRunner: runner,
      studioWorkRoot: workRoot,
    },
  });
  const mcp = createMcp({ store, media });
  let rpcId = 0;
  async function rpc(method, params) {
    const reply = await mcp.handleRpc({ jsonrpc: '2.0', id: ++rpcId, method, ...(params ? { params } : {}) });
    return reply;
  }
  async function callTool(name, args) {
    const reply = await rpc('tools/call', { name, arguments: args });
    const result = reply.result;
    assert.ok(result, `missing result: ${JSON.stringify(reply)}`);
    const text = result.content[0].text;
    let data = null;
    if (!result.isError) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    return { isError: Boolean(result.isError), text, data, content: result.content };
  }
  function addStoredFile(kind, bytes, type) {
    const id = randomUUID();
    const name = kind === 'video' ? 'clip.mp4' : 'photo.png';
    media.writeInternalFile(id, bytes);
    const at = new Date().toISOString();
    store.write(() => {
      store.db.prepare('INSERT INTO media_files (id, job_id, kind, type, size, name, width, height, created_at) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, kind, type, bytes.length, name, kind === 'picture' ? 1 : null, kind === 'picture' ? 1 : null, at);
      return { revision: store.bump() };
    });
    return { id, kind, type, bytes };
  }
  async function cleanup() {
    media.close();
    try { store.close(); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
  return { dir, store, media, mcp, runner, workRoot, rpc, callTool, addStoredFile, cleanup };
}

test('studio tools are listed in MCP with schemas and run through the fixed image', async () => {
  const app = await setup();
  try {
    const listed = await app.rpc('tools/list');
    const names = listed.result.tools.map((tool) => tool.name);
    for (const name of STUDIO_TOOLS) {
      const tool = listed.result.tools.find((one) => one.name === name);
      assert.ok(tool, `tool ${name} is missing`);
      assert.equal(tool.inputSchema.type, 'object');
      assert.equal(tool.annotations.readOnlyHint, false);
      assert.ok(tool.description.length > 40);
    }
    assert.equal(STUDIO_TOOLS.length, 6);

    const source = app.addStoredFile('picture', PNG, 'image/png');
    const text = 'سال نو مبارک';
    const outcome = await app.callTool('studio_text_on_picture', {
      picture: source.id,
      text,
      font: 'nastaliq',
      position: 'center',
    });
    assert.equal(outcome.isError, false, outcome.text);
    assert.equal(outcome.data.ids.length, 1);
    assert.equal(outcome.data.files[0].kind, 'picture');
    assert.equal(outcome.data.files[0].type, 'image/png');
    assert.deepEqual(outcome.data.info, { width: 1, height: 1 });
    assert.ok(outcome.content.some((part) => part.type === 'image' && part.mimeType === 'image/png'));

    assert.equal(app.runner.state.calls.length, 1);
    const call = app.runner.state.calls[0];
    const args = call.args;
    assert.equal(args[0], 'run');
    assert.ok(args.includes('--rm'));
    assert.ok(args.includes('--network'));
    assert.equal(args[args.indexOf('--network') + 1], 'none');
    assert.ok(args.includes('--read-only'));
    assert.equal(args[args.indexOf('--cap-drop') + 1], 'ALL');
    assert.equal(args[args.indexOf('--security-opt') + 1], 'no-new-privileges');
    assert.equal(args[args.indexOf('--memory') + 1], '1g');
    assert.equal(args[args.indexOf('--cpus') + 1], '2');
    assert.equal(args[args.indexOf('--pids-limit') + 1], '512');
    assert.ok(args.includes('--tmpfs'));
    const name = args[args.indexOf('--name') + 1];
    assert.match(name, /^myagent-studio-/);
    const imageAt = args.indexOf('myagent-build-studio');
    assert.ok(imageAt > 0);
    assert.equal(args[imageAt + 1], 'studio-text');
    assert.equal(args[imageAt + 2], '/job/request.json');
    // No app environment or key is passed to the container.
    assert.ok(!args.some((one) => String(one).includes('KEY') || String(one).includes('TOKEN')));
    assert.equal(app.runner.state.removed.includes(name), true);
    assert.deepEqual(call.inputs, [{ name: '0.png', size: PNG.length }]);

    assert.equal(call.request.input, '/job/in/0.png');
    assert.equal(call.request.text, text);
    assert.equal(call.request.font, 'nastaliq');
    assert.equal(call.request.position, 'center');
    assert.equal(call.request.outputName, 'text.png');

    // The source text went into the request exactly, with its letters joined by the tool.
    const fileId = outcome.data.ids[0];
    assert.deepEqual(readFileSync(app.media.filePath(fileId)), PNG);

    const job = app.media.getJob(outcome.data.jobId);
    assert.equal(job.kind, 'studio');
    assert.equal(job.status, 'done');
    assert.equal(job.model, 'studio_text_on_picture');
    assert.equal(job.priceText, 'Free on this PC.');
    assert.equal(job.estimateUsd, 0);
    assert.equal(job.canStop, false);
    assert.deepEqual(job.inputs, [source.id]);
    assert.deepEqual(job.choices, {
      font: 'nastaliq',
      position: 'center',
      color: '#ffffff',
      result: { width: 1, height: 1 },
    });
    assert.equal(job.files.length, 1);
    assert.equal(job.files[0].id, fileId);
    assert.equal(existsSync(call.jobDir), false, 'the temporary job folder is removed');

    // The stored result is also readable through the media tools.
    const viaMedia = await app.callTool('media_status', { id: outcome.data.jobId });
    assert.equal(viaMedia.data.job.status, 'done');
    assert.equal(viaMedia.data.fileIds[0], fileId);
  } finally {
    await app.cleanup();
  }
});

test('studio_join joins videos, accepts 2 to 8 clips and refuses wrong inputs', async () => {
  const app = await setup();
  try {
    const a = app.addStoredFile('video', MP4, 'video/mp4');
    const b = app.addStoredFile('video', MP4, 'video/mp4');
    const picture = app.addStoredFile('picture', PNG, 'image/png');

    const ok = await app.callTool('studio_join', { clips: [a.id, b.id] });
    assert.equal(ok.isError, false, ok.text);
    assert.equal(ok.data.files[0].kind, 'video');
    assert.equal(ok.data.info.clips, 2);
    assert.equal(ok.content.length, 1, 'a video result is not sent as an image');
    const call = app.runner.state.calls[0];
    assert.deepEqual(call.request.inputs, ['/job/in/0.mp4', '/job/in/1.mp4']);
    assert.equal(call.args[call.args.indexOf('myagent-build-studio') + 1], 'studio-join');
    assert.equal(call.args[call.args.indexOf('--memory') + 1], '2g');
    assert.deepEqual(call.inputs, [{ name: '0.mp4', size: MP4.length }, { name: '1.mp4', size: MP4.length }]);

    const one = await app.callTool('studio_join', { clips: [a.id] });
    assert.equal(one.isError, true);
    assert.match(one.text, /2 to 8/);
    const tooMany = await app.callTool('studio_join', { clips: Array(9).fill(a.id) });
    assert.equal(tooMany.isError, true);
    const wrongKind = await app.callTool('studio_join', { clips: [a.id, picture.id] });
    assert.equal(wrongKind.isError, true);
    assert.match(wrongKind.text, /not a video/);
    const uploadId = app.media.addUpload(PNG, { attachedInChat: false }).id;
    const uploadAsVideo = await app.callTool('studio_join', { clips: [a.id, uploadId] });
    assert.equal(uploadAsVideo.isError, true);
    const badId = await app.callTool('studio_join', { clips: [a.id, 'not-a-uuid'] });
    assert.equal(badId.isError, true);
    const unknown = await app.callTool('studio_join', { clips: [a.id, b.id], extra: 1 });
    assert.equal(unknown.isError, true);
  } finally {
    await app.cleanup();
  }
});

test('studio_caption makes timed captions and one full text caption; unsafe text is refused', async () => {
  const app = await setup();
  try {
    const video = app.addStoredFile('video', MP4, 'video/mp4');
    const one = await app.callTool('studio_caption', {
      video: video.id,
      text: 'سلام دنیا',
      style: 'vazirmatn',
      position: 'top',
      fontSize: 42,
    });
    assert.equal(one.isError, false, one.text);
    let call = app.runner.state.calls[0];
    assert.equal(call.args[call.args.indexOf('myagent-build-studio') + 1], 'studio-caption');
    assert.equal(call.request.outputName, 'captioned.mp4');
    assert.equal(call.request.style, 'vazirmatn');
    assert.equal(call.request.position, 'top');
    assert.equal(call.request.fontSize, 42);
    assert.deepEqual(call.request.captions, [{ start: 0, end: 86400, text: 'سلام دنیا' }]);
    assert.equal(one.data.files[0].kind, 'video');

    const timed = await app.callTool('studio_caption', {
      video: video.id,
      style: 'nastaliq',
      captions: [
        { start: 0, end: 2.5, text: 'یک' },
        { start: 2.5, end: 5, text: 'دو' },
      ],
    });
    assert.equal(timed.isError, false, timed.text);
    call = app.runner.state.calls[1];
    assert.equal(call.request.style, 'nastaliq');
    assert.equal(call.request.position, 'bottom');
    assert.deepEqual(call.request.captions.map((one) => one.text), ['یک', 'دو']);
    assert.equal(timed.data.info.font, 'Vazirmatn');

    const both = await app.callTool('studio_caption', { video: video.id, text: 'یک', captions: [{ start: 0, end: 1, text: 'یک' }] });
    assert.equal(both.isError, true);
    const none = await app.callTool('studio_caption', { video: video.id });
    assert.equal(none.isError, true);
    const braces = await app.callTool('studio_caption', { video: video.id, text: '{\\fs99}سلام' });
    assert.equal(braces.isError, true);
    assert.match(braces.text, /braces/);
    const badTime = await app.callTool('studio_caption', {
      video: video.id,
      captions: [{ start: 3, end: 2, text: 'یک' }],
    });
    assert.equal(badTime.isError, true);
    const badStyle = await app.callTool('studio_caption', { video: video.id, text: 'یک', style: 'comic' });
    assert.equal(badStyle.isError, true);
    const badSize = await app.callTool('studio_caption', { video: video.id, text: 'یک', fontSize: 500 });
    assert.equal(badSize.isError, true);
  } finally {
    await app.cleanup();
  }
});

test('studio_cutout, studio_enlarge and studio_check_video run the right tools and return info', async () => {
  const app = await setup();
  try {
    const video = app.addStoredFile('video', MP4, 'video/mp4');
    const upload = app.media.addUpload(PNG, { attachedInChat: false });

    const cut = await app.callTool('studio_cutout', { picture: upload.id });
    assert.equal(cut.isError, false, cut.text);
    assert.equal(cut.data.files[0].kind, 'picture');
    assert.ok(cut.content.some((part) => part.type === 'image'));
    let call = app.runner.state.calls[0];
    assert.equal(call.args[call.args.indexOf('myagent-build-studio') + 1], 'studio-cutout');
    assert.equal(call.request.input, '/job/in/0.png');
    assert.equal(call.args[call.args.indexOf('--memory') + 1], '2g');

    const enlarge = await app.callTool('studio_enlarge', { picture: upload.id, scale: 3 });
    assert.equal(enlarge.isError, false, enlarge.text);
    call = app.runner.state.calls[1];
    assert.equal(call.args[call.args.indexOf('myagent-build-studio') + 1], 'studio-enlarge');
    assert.equal(call.request.scale, 3);
    assert.equal(call.request.outputName, 'enlarged.png');
    assert.equal(enlarge.data.files[0].id !== cut.data.files[0].id, true);

    const check = await app.callTool('studio_check_video', {
      video: video.id,
      language: 'fa',
      expectText: 'سلام دنیا',
    });
    assert.equal(check.isError, false, check.text);
    call = app.runner.state.calls[2];
    assert.equal(call.args[call.args.indexOf('myagent-build-studio') + 1], 'studio-check');
    assert.equal(call.request.language, 'fa');
    assert.equal(call.request.expectText, 'سلام دنیا');
    assert.equal(check.data.info.expected.ratio, 1);
    assert.equal(check.data.info.transcript.language, 'fa');
    assert.equal(check.data.files[0].kind, 'picture');
    assert.equal(app.media.getJob(check.data.jobId).files[0].kind, 'picture');

    for (const [name, args] of [
      ['studio_cutout', {}],
      ['studio_cutout', { picture: video.id }],
      ['studio_enlarge', { picture: upload.id, scale: 9 }],
      ['studio_check_video', { video: upload.id }],
      ['studio_check_video', { video: video.id, language: 'de' }],
      ['studio_text_on_picture', { picture: upload.id, text: 'x', font: 'bold' }],
      ['studio_text_on_picture', { picture: upload.id, text: 'x', color: 'red' }],
      ['studio_text_on_picture', { picture: upload.id, text: 'x', position: 'left' }],
      ['studio_text_on_picture', { picture: upload.id, text: 'x', size: 2 }],
      ['studio_text_on_picture', { picture: upload.id, text: '   ' }],
    ]) {
      const result = await app.callTool(name, args);
      assert.equal(result.isError, true, `${name} ${JSON.stringify(args)} must fail`);
    }
  } finally {
    await app.cleanup();
  }
});

test('a failed studio job reports a plain sentence, keeps the job id and removes its folder', async () => {
  let lastFolder = null;
  const app = await setup(async (call) => {
    lastFolder = call.jobDir;
    return { status: 1, stdout: '', stderr: 'The clips could not be joined: bad input' };
  });
  try {
    const a = app.addStoredFile('video', MP4, 'video/mp4');
    const b = app.addStoredFile('video', MP4, 'video/mp4');
    const result = await app.callTool('studio_join', { clips: [a.id, b.id] });
    assert.equal(result.isError, true);
    assert.match(result.text, /The clips could not be joined: bad input/);
    assert.match(result.text, /Job id: [0-9a-f-]{36}/);
    const jobId = result.text.match(/Job id: ([0-9a-f-]{36})/)[1];
    const job = app.media.getJob(jobId);
    assert.equal(job.status, 'failed');
    assert.equal(job.failure, 'The clips could not be joined: bad input');
    assert.equal(job.files.length, 0);
    assert.equal(existsSync(lastFolder), false);
    assert.equal(app.runner.state.removed.length >= 1, true);

    // A tokenizer traceback tail becomes one plain sentence, not a stack.
    const app2 = await setup(async () => ({
      status: 1,
      stdout: '',
      stderr: 'Traceback (most recent call last):\n  File "/opt/x.py", line 1\nValueError: The picture is too small.',
    }));
    try {
      const picture = app2.addStoredFile('picture', PNG, 'image/png');
      const second = await app2.callTool('studio_cutout', { picture: picture.id });
      assert.equal(second.isError, true);
      assert.match(second.text, /^The picture is too small\. Job id: /);
      assert.equal(second.text.includes('Traceback'), false);
    } finally {
      await app2.cleanup();
    }
  } finally {
    await app.cleanup();
  }
});

test('a malformed or unsafe result is refused and no file is stored', async () => {
  const cases = [
    async (call) => {
      writeFileSync(path.join(call.jobDir, 'out', 'result.json'), JSON.stringify({
        files: [{ path: '/job/out/../result.json', type: 'image/png', name: 'x' }],
        info: {},
      }));
      return { status: 0, stdout: '', stderr: '' };
    },
    async (call) => {
      writeFileSync(path.join(call.jobDir, 'out', 'result.json'), 'not json');
      return { status: 0, stdout: '', stderr: '' };
    },
    async (call) => {
      // A text file is not a picture even when its name ends in .png.
      writeFileSync(path.join(call.jobDir, 'out', 'out.png'), 'hello');
      writeFileSync(path.join(call.jobDir, 'out', 'result.json'), JSON.stringify({
        files: [{ path: '/job/out/out.png', type: 'image/png', name: 'out.png' }],
        info: {},
      }));
      return { status: 0, stdout: '', stderr: '' };
    },
    async (call) => {
      writeFileSync(path.join(call.jobDir, 'out', 'result.json'), JSON.stringify({
        files: [{ path: '/job/out/missing.png', type: 'image/png', name: 'missing.png' }],
        info: {},
      }));
      return { status: 0, stdout: '', stderr: '' };
    },
    async (call) => {
      writeFileSync(path.join(call.jobDir, 'out', 'result.json'), JSON.stringify({ files: [], info: {} }));
      return { status: 0, stdout: '', stderr: '' };
    },
  ];
  for (const responder of cases) {
    const app = await setup(responder);
    try {
      const picture = app.addStoredFile('picture', PNG, 'image/png');
      const result = await app.callTool('studio_text_on_picture', { picture: picture.id, text: 'x' });
      assert.equal(result.isError, true);
      assert.match(result.text, /Job id: /);
      const jobs = app.media.listJobs().filter((job) => job.kind === 'studio');
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0].status, 'failed');
      assert.equal(jobs[0].files.length, 0);
      assert.equal(app.store.db.prepare('SELECT COUNT(*) AS count FROM media_files WHERE job_id = ?').get(jobs[0].id).count, 0);
    } finally {
      await app.cleanup();
    }
  }
});

test('a missing studio image fails with a clear sentence', async () => {
  const app = await setup();
  app.runner.state.hasImage = false;
  try {
    const picture = app.addStoredFile('picture', PNG, 'image/png');
    const result = await app.callTool('studio_enlarge', { picture: picture.id });
    assert.equal(result.isError, true);
    assert.match(result.text, /studio image myagent-build-studio is not installed/);
    assert.equal(app.runner.state.calls.length, 0);
    const job = app.media.listJobs()[0];
    assert.equal(job.status, 'failed');
    assert.match(job.failure, /studio image myagent-build-studio is not installed/);
  } finally {
    await app.cleanup();
  }
});

test('studio jobs run one at a time and a queued or running job can be stopped', async () => {
  /** @type {Array<() => void>} */
  const releases = [];
  const app = await setup(async (call) => {
    if (call.request && call.request.text === 'wait') {
      await new Promise((resolve) => releases.push(resolve));
    }
    return defaultResponder(call);
  });
  try {
    const a = app.addStoredFile('picture', PNG, 'image/png');
    const b = app.addStoredFile('picture', PNG, 'image/png');

    // First job blocks inside the container.
    const firstPromise = app.callTool('studio_text_on_picture', { picture: a.id, text: 'wait' });
    const startedAt = Date.now();
    while (Date.now() - startedAt < 2000) {
      const running = app.media.listJobs().find((job) => job.status === 'running');
      if (running) break;
      await sleep(5);
    }
    const firstJob = app.media.listJobs().find((job) => job.status === 'running');
    assert.ok(firstJob, 'the first job must be running');
    assert.equal(app.runner.state.calls.length, 1);

    // Second job waits in the queue; the third is stopped in the queue.
    const secondPromise = app.callTool('studio_text_on_picture', { picture: b.id, text: 'second' });
    const thirdPromise = app.callTool('studio_text_on_picture', { picture: b.id, text: 'third' });
    while (Date.now() - startedAt < 2000 && app.media.listJobs().filter((job) => job.status === 'queued').length < 2) {
      await sleep(5);
    }
    const queued = app.media.listJobs().filter((job) => job.status === 'queued');
    assert.equal(queued.length, 2);
    assert.equal(app.runner.state.calls.length, 1, 'only the first job reached the runner');
    // Jobs are listed newest first: queued[0] is the third job.
    const stoppedQueued = await app.media.stopJob(queued[0].id);
    assert.equal(stoppedQueued.job.status, 'stopped');
    assert.equal(stoppedQueued.job.failure, 'Stopped before it started.');
    assert.equal(stoppedQueued.job.canStop, false);
    const thirdResult = await thirdPromise;
    assert.equal(thirdResult.isError, true);
    assert.match(thirdResult.text, /Stopped before it started/);

    // Stop the running job; the second queued job must start after it.
    const stoppedRunning = await app.media.stopJob(firstJob.id);
    assert.equal(stoppedRunning.job.status, 'stopped');
    assert.equal(stoppedRunning.job.failure, 'Stopped.');
    assert.equal(app.runner.state.signals[0].aborted, true);
    releases.shift()?.();
    const firstResult = await firstPromise;
    assert.equal(firstResult.isError, true);
    assert.match(firstResult.text, /Stopped\./);

    while (Date.now() - startedAt < 3000 && app.runner.state.calls.length < 2) await sleep(5);
    releases.shift()?.();
    const secondResult = await secondPromise;
    assert.equal(secondResult.isError, false, secondResult.text);
    assert.equal(app.runner.state.calls.length, 2, 'the stopped queued job never reached the runner');

    // A finished job cannot be stopped again.
    await assert.rejects(() => app.media.stopJob(secondResult.data.jobId), /already finished/);
  } finally {
    await app.cleanup();
  }
});
