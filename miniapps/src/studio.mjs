// Studio tools: fixed local media jobs run in one Docker image (`myagent-build-studio`).
// Chat text is never code: each tool has a fixed script and one small JSON request.
// Jobs run one at a time with no network, a read-only root, no capabilities and
// fixed time, memory, CPU and size limits. Results are stored as media files.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { AppError, rejectUnknown, isPlainObject } from './checks.mjs';
import { detectMediaTypeFromFile, isPictureType, isVideoType } from './media-files.mjs';
import { formatBytes, nowIso } from './media-common.mjs';

export const STUDIO_IMAGE = 'myagent-build-studio';
export const STUDIO_TOOLS = [
  'studio_join',
  'studio_caption',
  'studio_text_on_picture',
  'studio_cutout',
  'studio_enlarge',
  'studio_check_video',
];

const MB = 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXTENSIONS = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
};

/** @type {Record<string, { script: string, memory: string, seconds: number, inputBytes: number, outputBytes: number, outputKind: 'picture' | 'video' }>} */
const SPECS = {
  studio_join: { script: 'studio-join', memory: '2g', seconds: 300, inputBytes: 300 * MB, outputBytes: 600 * MB, outputKind: 'video' },
  studio_caption: { script: 'studio-caption', memory: '1536m', seconds: 300, inputBytes: 300 * MB, outputBytes: 400 * MB, outputKind: 'video' },
  studio_text_on_picture: { script: 'studio-text', memory: '1g', seconds: 60, inputBytes: 30 * MB, outputBytes: 40 * MB, outputKind: 'picture' },
  studio_cutout: { script: 'studio-cutout', memory: '2g', seconds: 120, inputBytes: 30 * MB, outputBytes: 40 * MB, outputKind: 'picture' },
  studio_enlarge: { script: 'studio-enlarge', memory: '1g', seconds: 60, inputBytes: 30 * MB, outputBytes: 60 * MB, outputKind: 'picture' },
  studio_check_video: { script: 'studio-check', memory: '3g', seconds: 600, inputBytes: 300 * MB, outputBytes: 30 * MB, outputKind: 'picture' },
};

const MAX_RESULT_CHARS = 200000;

/**
 * Only the variables the Docker CLI needs to reach the local engine. No key or
 * secret of the app is ever passed to the CLI or the container.
 */
function dockerEnv(env = process.env) {
  const keep = [
    'PATH', 'SystemRoot', 'SystemDrive', 'ComSpec', 'USERPROFILE', 'USERNAME',
    'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'TEMP', 'TMP',
    'HOME', 'DOCKER_HOST', 'DOCKER_CONFIG', 'DOCKER_CONTEXT', 'NUMBER_OF_PROCESSORS',
  ];
  /** @type {Record<string, string>} */
  const picked = {};
  for (const name of keep) {
    const value = env[name];
    if (typeof value === 'string' && value !== '') picked[name] = value;
  }
  return picked;
}

/**
 * Run the local docker command and collect a short output.
 * @param {string} dockerPath
 * @param {string[]} args
 * @param {{ signal?: AbortSignal, onProcess?: (child: import('node:child_process').ChildProcess) => void }} [options]
 */
function runDocker(dockerPath, args, options = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(dockerPath, args, {
        env: dockerEnv(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      resolve({ status: -1, stdout: '', stderr: String(error && error.message ? error.message : error) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (/** @type {{ status: number, stdout: string, stderr: string }} */ result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 8000) stdout += String(chunk).slice(0, 8000 - stdout.length);
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 8000) stderr += String(chunk).slice(0, 8000 - stderr.length);
    });
    child.on('error', (error) => finish({ status: -1, stdout, stderr: stderr || String(error.message || error) }));
    child.on('close', (code) => finish({ status: typeof code === 'number' ? code : -1, stdout, stderr }));
    if (options.signal) {
      const stop = () => {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      };
      if (options.signal.aborted) stop();
      else options.signal.addEventListener('abort', stop, { once: true });
    }
    if (options.onProcess) options.onProcess(child);
  });
}

/**
 * The default runner talks to the local Docker CLI. Tests can pass their own
 * object with inspect, run and remove functions.
 * @param {string} dockerPath
 */
export function createDockerRunner(dockerPath = 'docker') {
  return {
    /** @param {string} image */
    async inspect(image) {
      const result = await runDocker(dockerPath, ['image', 'inspect', image]);
      return result.status === 0;
    },
    /** @param {string[]} args @param {{ signal?: AbortSignal }} [options] */
    run(args, options = {}) {
      return runDocker(dockerPath, args, options);
    },
    /** @param {string} name */
    async remove(name) {
      await runDocker(dockerPath, ['rm', '-f', name]);
    },
  };
}

/** @param {unknown} error */
function plainFailure(error) {
  let raw = error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error ?? '');
  // Take the last non-empty line so a traceback tail becomes just its message.
  const tail = raw.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '').pop() || '';
  let message = tail.replace(/\s+/g, ' ').trim();
  const sentences = message.split(/(?<=[.!?])\s+/).filter((line) => line !== '');
  if (sentences.length > 1) message = sentences[sentences.length - 1];
  message = message.replace(/^[A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception):\s*/, '');
  if (message.length > 300) message = message.slice(0, 300);
  return message || 'The studio tool failed.';
}

/**
 * @param {unknown} value
 * @param {string} name
 */
function textArg(value, name, { max = 500, noBraces = false } = {}) {
  if (typeof value !== 'string') throw new AppError(400, `${name} must be text.`);
  const text = value.trim();
  const length = Array.from(text).length;
  if (length < 1) throw new AppError(400, `${name} must not be empty.`);
  if (length > max) throw new AppError(400, `${name} must be at most ${max} characters.`);
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (char === '\n' || char === '\t') continue;
    if (code < 32 || code === 127) throw new AppError(400, `${name} has a control character.`);
  }
  if (noBraces && /[{}\\]/.test(text)) {
    throw new AppError(400, `${name} must not have braces or backslashes.`);
  }
  return text;
}

export class StudioService {
  /**
   * @param {import('./media.mjs').MediaService} media
   * @param {{ image?: string, runner?: any, workRoot?: string, dockerPath?: string }} [options]
   */
  constructor(media, options = {}) {
    this.media = media;
    this.image = options.image || STUDIO_IMAGE;
    this.runner = options.runner || createDockerRunner(options.dockerPath || 'docker');
    this.workRoot = options.workRoot || os.tmpdir();
    /** @type {Promise<any>} */
    this.queue = Promise.resolve();
    /** @type {Map<string, { controller: AbortController, containerName: string }>} */
    this.active = new Map();
    /** @type {Map<string, AbortController>} */
    this.pending = new Map();
    this.counter = 0;
  }

  close() {
    for (const [jobId, active] of [...this.active]) {
      try { active.controller.abort(); } catch { /* already gone */ }
      this.runner.remove(active.containerName).catch(() => {});
      this.active.delete(jobId);
    }
  }

  /**
   * Stop one queued or running studio job.
   * @param {string} jobId
   */
  async stopJob(jobId) {
    const row = this.media.getJobRow(jobId);
    if (!row || row.kind !== 'studio') return false;
    if (row.status === 'queued') {
      this.media.updateJobNotice(jobId, {
        status: 'stopped',
        failure: 'Stopped before it started.',
        finished_at: nowIso(),
      });
      const pending = this.pending.get(jobId);
      if (pending) {
        try { pending.abort(); } catch { /* already gone */ }
      }
      return true;
    }
    if (row.status === 'running') {
      const active = this.active.get(jobId);
      if (active) {
        try { active.controller.abort(); } catch { /* already gone */ }
        this.runner.remove(active.containerName).catch(() => {});
      }
      this.media.updateJobNotice(jobId, {
        status: 'stopped',
        failure: 'Stopped.',
        finished_at: nowIso(),
      });
      return true;
    }
    return false;
  }

  /**
   * Run one studio tool and return the finished job, files and info.
   * @param {string} tool
   * @param {Record<string, any>} args
   */
  async runTool(tool, args) {
    const spec = SPECS[tool];
    if (!spec) throw new AppError(400, 'Unknown studio tool.');
    if (!isPlainObject(args)) throw new AppError(400, 'arguments must be a JSON object.');
    const prepared = this.prepare(tool, args, spec);
    const jobId = randomUUID();
    this.insertJob(jobId, tool, prepared);
    const pending = new AbortController();
    this.pending.set(jobId, pending);
    const run = this.queue.then(() => this.executeJob(jobId, tool, prepared, spec));
    this.queue = run.then(() => undefined, () => undefined);
    // A job stopped while it waits in the queue answers at once, not after the jobs before it.
    const stoppedEarly = new Promise((_, reject) => {
      pending.signal.addEventListener('abort', () => {
        reject(new AppError(409, `Stopped before it started. Job id: ${jobId}.`));
      }, { once: true });
    });
    try {
      return await Promise.race([run, stoppedEarly]);
    } finally {
      this.pending.delete(jobId);
    }
  }

  /**
   * Validate arguments, resolve input files and build the JSON request.
   * @param {string} tool
   * @param {Record<string, any>} args
   * @param {{ inputBytes: number }} spec
   */
  prepare(tool, args, spec) {
    const inputs = [];
    const addInput = (/** @type {string} */ id, /** @type {'picture' | 'video'} */ kind) => {
      const file = this.resolveInput(id, kind, spec.inputBytes);
      const slot = inputs.length;
      const extension = EXTENSIONS[file.type] || 'bin';
      inputs.push({ ...file, name: `${slot}.${extension}` });
      return `/job/in/${slot}.${extension}`;
    };

    if (tool === 'studio_join') {
      rejectUnknown(args, ['clips']);
      if (!Array.isArray(args.clips) || args.clips.length < 2 || args.clips.length > 8) {
        throw new AppError(400, 'clips must be a list of 2 to 8 video ids.');
      }
      const paths = args.clips.map((one) => addInput(one, 'video'));
      return {
        inputs,
        summary: 'studio joined video',
        choices: { clips: paths.length },
        request: { inputs: paths, outputName: 'joined.mp4' },
      };
    }

    if (tool === 'studio_caption') {
      rejectUnknown(args, ['video', 'captions', 'text', 'style', 'position', 'fontSize']);
      const video = addInput(args.video, 'video');
      const style = args.style === undefined ? 'vazirmatn' : args.style;
      if (style !== 'vazirmatn' && style !== 'nastaliq') {
        throw new AppError(400, 'style must be vazirmatn or nastaliq.');
      }
      const position = args.position === undefined ? 'bottom' : args.position;
      if (position !== 'bottom' && position !== 'top') {
        throw new AppError(400, 'position must be bottom or top.');
      }
      let fontSize;
      if (args.fontSize !== undefined) {
        if (!Number.isInteger(args.fontSize) || args.fontSize < 12 || args.fontSize > 200) {
          throw new AppError(400, 'fontSize must be a whole number from 12 to 200.');
        }
        fontSize = args.fontSize;
      }
      /** @type {{ start: number, end: number, text: string }[]} */
      let captions;
      if (args.captions !== undefined) {
        if (args.text !== undefined) {
          throw new AppError(400, 'Give captions or text, not both.');
        }
        if (!Array.isArray(args.captions) || args.captions.length < 1 || args.captions.length > 200) {
          throw new AppError(400, 'captions must be a list of 1 to 200 captions.');
        }
        let total = 0;
        captions = args.captions.map((one, index) => {
          if (!isPlainObject(one)) throw new AppError(400, `captions[${index}] must be an object.`);
          rejectUnknown(one, ['start', 'end', 'text'], `captions[${index}]`);
          if (typeof one.start !== 'number' || !Number.isFinite(one.start) || one.start < 0) {
            throw new AppError(400, `captions[${index}].start must be a time in seconds from 0.`);
          }
          if (typeof one.end !== 'number' || !Number.isFinite(one.end) || one.end <= one.start) {
            throw new AppError(400, `captions[${index}].end must be after start.`);
          }
          if (one.end > 24 * 3600) throw new AppError(400, `captions[${index}].end is too long.`);
          const text = textArg(one.text, `captions[${index}].text`, { max: 500, noBraces: true });
          total += Array.from(text).length;
          if (total > 6000) throw new AppError(400, 'The captions are too long in total (limit 6000 characters).');
          return { start: one.start, end: one.end, text };
        });
      } else {
        if (args.text === undefined) throw new AppError(400, 'Give captions or text.');
        const text = textArg(args.text, 'text', { max: 2000, noBraces: true });
        captions = [{ start: 0, end: 24 * 3600, text }];
      }
      /** @type {Record<string, any>} */
      const request = {
        input: video,
        outputName: 'captioned.mp4',
        style,
        position,
        captions,
      };
      if (fontSize !== undefined) request.fontSize = fontSize;
      return {
        inputs,
        summary: style === 'nastaliq' ? 'studio captioned video nastaliq' : 'studio captioned video',
        choices: { style, position, captions: captions.length },
        request,
      };
    }

    if (tool === 'studio_text_on_picture') {
      rejectUnknown(args, ['picture', 'text', 'font', 'position', 'color', 'size']);
      const picture = addInput(args.picture, 'picture');
      const text = textArg(args.text, 'text', { max: 500 });
      const font = args.font === undefined ? 'vazirmatn' : args.font;
      if (font !== 'vazirmatn' && font !== 'nastaliq') {
        throw new AppError(400, 'font must be vazirmatn or nastaliq.');
      }
      const position = args.position === undefined ? 'bottom' : args.position;
      if (position !== 'top' && position !== 'center' && position !== 'bottom') {
        throw new AppError(400, 'position must be top, center or bottom.');
      }
      const color = args.color === undefined ? '#ffffff' : args.color;
      if (typeof color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(color)) {
        throw new AppError(400, 'color must look like #ffffff.');
      }
      /** @type {Record<string, any>} */
      const request = {
        input: picture,
        outputName: 'text.png',
        text,
        font,
        position,
        color,
      };
      if (args.size !== undefined) {
        if (!Number.isInteger(args.size) || args.size < 8 || args.size > 400) {
          throw new AppError(400, 'size must be a whole number from 8 to 400.');
        }
        request.size = args.size;
      }
      return {
        inputs,
        summary: font === 'nastaliq' ? 'studio nastaliq text picture' : 'studio text picture',
        choices: { font, position, color },
        request,
      };
    }

    if (tool === 'studio_cutout') {
      rejectUnknown(args, ['picture']);
      const picture = addInput(args.picture, 'picture');
      return {
        inputs,
        summary: 'studio cutout picture',
        choices: {},
        request: { input: picture, outputName: 'cutout.png' },
      };
    }

    if (tool === 'studio_enlarge') {
      rejectUnknown(args, ['picture', 'scale']);
      const picture = addInput(args.picture, 'picture');
      const scale = args.scale === undefined ? 2 : args.scale;
      if (!Number.isInteger(scale) || scale < 2 || scale > 4) {
        throw new AppError(400, 'scale must be a whole number from 2 to 4.');
      }
      const source = inputs[0];
      const extension = source.type === 'image/jpeg' ? 'jpg' : source.type === 'image/webp' ? 'webp' : 'png';
      return {
        inputs,
        summary: `studio enlarged picture ${scale}x`,
        choices: { scale },
        request: { input: picture, outputName: `enlarged.${extension}`, scale },
      };
    }

    // studio_check_video
    rejectUnknown(args, ['video', 'language', 'expectText']);
    const video = addInput(args.video, 'video');
    const language = args.language === undefined ? 'auto' : args.language;
    if (language !== 'auto' && language !== 'fa' && language !== 'en') {
      throw new AppError(400, 'language must be auto, fa or en.');
    }
    /** @type {Record<string, any>} */
    const request = { input: video, outputName: 'check-sheet.png', language };
    let expectText;
    if (args.expectText !== undefined) {
      expectText = textArg(args.expectText, 'expectText', { max: 500 });
      request.expectText = expectText;
    }
    return {
      inputs,
      summary: 'studio checked video',
      choices: { language },
      request,
    };
  }

  /**
   * Find one picture or video input by an upload id or one of our media file ids.
   * @param {unknown} id
   * @param {'picture' | 'video'} wanted
   * @param {number} maxBytes
   */
  resolveInput(id, wanted, maxBytes) {
    if (typeof id !== 'string' || !UUID_RE.test(id)) {
      throw new AppError(400, `The ${wanted} must be an upload id or one of our media file ids.`);
    }
    const db = this.media.store.db;
    const file = db.prepare('SELECT id, kind, type, size FROM media_files WHERE id = ?').get(id);
    /** @type {{ id: string, type: string, size: number, kind: string } | undefined} */
    let row;
    if (file) {
      row = { id: file.id, type: file.type, size: file.size, kind: file.kind };
      if (wanted === 'video' && row.kind !== 'video') {
        throw new AppError(400, 'This id is not a video. Use a video id.');
      }
      if (wanted === 'picture' && row.kind !== 'picture') {
        throw new AppError(400, 'This id is not a picture. Use a picture id.');
      }
    } else {
      const upload = db.prepare('SELECT id, type, size FROM media_uploads WHERE id = ?').get(id);
      if (!upload) throw new AppError(404, 'File not found. Use an id from media_status or picture_make.');
      if (wanted === 'video') {
        throw new AppError(400, 'Only uploads of pictures are kept here. Use a video id from media_status.');
      }
      row = { id: upload.id, type: upload.type, size: upload.size, kind: 'upload' };
    }
    if (wanted === 'picture' && !isPictureType(row.type)) {
      throw new AppError(400, 'The input must be a picture.');
    }
    if (wanted === 'video' && !isVideoType(row.type)) {
      throw new AppError(400, 'The input must be a video.');
    }
    if (row.size > maxBytes) {
      throw new AppError(413, `The file is too large for this tool (limit ${formatBytes(maxBytes)}).`);
    }
    const filePath = this.media.filePath(id);
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      throw new AppError(404, 'File not found.');
    }
    if (!stat.isFile() || stat.size < 1) throw new AppError(404, 'File not found.');
    if (stat.size > maxBytes) {
      throw new AppError(413, `The file is too large for this tool (limit ${formatBytes(maxBytes)}).`);
    }
    return { id, path: filePath, type: row.type };
  }

  /**
   * @param {string} jobId
   * @param {string} tool
   * @param {{ summary: string, choices: Record<string, any>, inputs: { id: string }[] }} prepared
   */
  insertJob(jobId, tool, prepared) {
    const at = nowIso();
    const inputIds = prepared.inputs.map((one) => one.id);
    const revision = this.media.store.write(() => {
      this.media.store.db.prepare(
        `INSERT INTO media_jobs (id, kind, status, model, prompt, choices, inputs, estimate_usd, estimate_known, price_text, may_have_cost, created_at, updated_at)
         VALUES (?, 'studio', 'queued', ?, ?, ?, ?, 0, 1, 'Free on this PC.', 0, ?, ?)`
      ).run(jobId, tool, prepared.summary, JSON.stringify(prepared.choices), JSON.stringify(inputIds), at, at);
      return { revision: this.media.bump() };
    }).revision;
    this.media.emitRevision(revision);
    this.media.notifyJob(jobId);
  }

  /**
   * Mark a job failed only when the owner did not stop it in the meantime.
   * @param {string} jobId
   * @param {string} message
   */
  failIfActive(jobId, message) {
    const row = this.media.getJobRow(jobId);
    if (!row) return;
    if (row.status !== 'running' && row.status !== 'queued') return;
    this.media.updateJobNotice(jobId, {
      status: 'failed',
      failure: message,
      finished_at: nowIso(),
    });
  }

  /**
   * @param {string} jobId
   */
  jobOutcome(jobId) {
    const job = this.media.getJob(jobId);
    if (!job) throw new AppError(409, `The studio job is gone. Job id: ${jobId}.`);
    if (job.status === 'done') {
      return { jobId, status: 'done', job, info: job.choices && job.choices.result ? job.choices.result : null };
    }
    const reason = job.failure || (job.status === 'stopped' ? 'Stopped.' : 'The studio tool failed.');
    throw new AppError(409, `${reason} Job id: ${jobId}.`);
  }

  /**
   * @param {string} jobId
   * @param {string} tool
   * @param {any} prepared
   * @param {any} spec
   */
  async executeJob(jobId, tool, prepared, spec) {
    const row = this.media.getJobRow(jobId);
    if (!row || row.status !== 'queued') return this.jobOutcome(jobId);
    const controller = new AbortController();
    this.counter += 1;
    const containerName = `myagent-studio-${jobId.slice(0, 8)}-${this.counter}`;
    this.active.set(jobId, { controller, containerName });
    this.media.updateJobNotice(jobId, {
      status: 'running',
      started_at: nowIso(),
      progress: 10,
      failure: null,
    });
    let jobDir = null;
    /** @type {NodeJS.Timeout | null} */
    let timer = null;
    let timedOut = false;
    const stoppedError = new Error('Stopped.');

    try {
      if (controller.signal.aborted) throw stoppedError;
      const hasImage = await this.runner.inspect(this.image);
      if (controller.signal.aborted) throw stoppedError;
      if (!hasImage) {
        throw new Error('The studio image myagent-build-studio is not installed on this PC.');
      }

      jobDir = fs.mkdtempSync(path.join(this.workRoot, 'myagent-studio-'));
      const inDir = path.join(jobDir, 'in');
      const outDir = path.join(jobDir, 'out');
      fs.mkdirSync(inDir);
      fs.mkdirSync(outDir);
      for (const input of prepared.inputs) {
        fs.copyFileSync(input.path, path.join(inDir, input.name));
      }
      fs.writeFileSync(path.join(jobDir, 'request.json'), JSON.stringify(prepared.request), 'utf8');
      this.media.updateJobNotice(jobId, { progress: 20 });

      const args = [
        'run', '--rm',
        '--name', containerName,
        '--network', 'none',
        '--read-only',
        '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges',
        '--pids-limit', '512',
        '--memory', spec.memory,
        '--cpus', '2',
        '--shm-size', '256m',
        '--tmpfs', '/tmp:rw,size=536870912,mode=1777',
        '-e', 'HOME=/tmp',
        '-e', 'TZ=UTC',
        '-e', 'PYTHONDONTWRITEBYTECODE=1',
        '-e', 'PYTHONUNBUFFERED=1',
        '-v', `${jobDir}:/job:rw`,
        this.image,
        spec.script,
        '/job/request.json',
      ];

      const timeoutMs = spec.seconds * 1000;
      const timeoutPromise = new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort();
          this.runner.remove(containerName).catch(() => {});
          reject(new Error(`The job took longer than ${spec.seconds} seconds and was stopped.`));
        }, timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      });

      const result = await Promise.race([
        this.runner.run(args, { signal: controller.signal }),
        timeoutPromise,
      ]);
      if (timer) { clearTimeout(timer); timer = null; }
      this.runner.remove(containerName).catch(() => {});
      if (controller.signal.aborted) throw stoppedError;
      if (!result || result.status !== 0) {
        const detail = result && result.stderr ? plainFailure(result.stderr) : '';
        throw new Error(detail || 'The studio tool did not finish.');
      }

      const resultFile = path.join(outDir, 'result.json');
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      } catch {
        throw new Error('The studio tool did not write a result.');
      }
      if (!isPlainObject(parsed) || !Array.isArray(parsed.files) || parsed.files.length < 1 || parsed.files.length > 8) {
        throw new Error('The studio tool wrote a result with no files.');
      }
      const info = isPlainObject(parsed.info) ? parsed.info : {};
      if (JSON.stringify(info).length > MAX_RESULT_CHARS) {
        throw new Error('The studio tool result is too large.');
      }

      const saved = [];
      for (const entry of parsed.files) {
        if (!isPlainObject(entry) || typeof entry.path !== 'string' || !entry.path.startsWith('/job/out/')) {
          throw new Error('The studio tool named an invalid output file.');
        }
        const baseName = entry.path.slice('/job/out/'.length);
        if (!/^[A-Za-z0-9._-]{1,80}$/.test(baseName) || baseName.includes('..')) {
          throw new Error('The studio tool named an invalid output file.');
        }
        const produced = path.join(outDir, baseName);
        let stat;
        try {
          stat = fs.statSync(produced);
        } catch {
          throw new Error('The studio tool did not write its output file.');
        }
        if (!stat.isFile() || stat.size < 1) throw new Error('The studio tool wrote an empty file.');
        if (stat.size > spec.outputBytes) {
          throw new Error(`The result is too large (limit ${formatBytes(spec.outputBytes)}).`);
        }
        const type = detectMediaTypeFromFile(produced);
        const expectedKind = spec.outputKind;
        const okType = expectedKind === 'video' ? (type !== null && isVideoType(type)) : (type !== null && isPictureType(type));
        if (!okType) throw new Error('The studio tool made a file of an unexpected type.');
        const fileId = randomUUID();
        const tempPath = this.media.internalTempPath(fileId);
        fs.copyFileSync(produced, tempPath);
        try {
          const stored = await this.media.addFinishedFile({
            id: fileId,
            jobId,
            kind: expectedKind,
            type,
            tempPath,
            prompt: prepared.summary,
          });
          saved.push({ id: stored.id, type: stored.type, size: stored.size, name: stored.name, width: stored.width, height: stored.height });
        } catch (error) {
          try { fs.unlinkSync(tempPath); } catch { /* already gone */ }
          throw error;
        }
      }

      this.media.updateJobNotice(jobId, {
        status: 'done',
        failure: null,
        progress: 100,
        finished_at: nowIso(),
        choices: JSON.stringify({ ...prepared.choices, result: info }),
      });
      return this.jobOutcome(jobId);
    } catch (error) {
      if (timer) { clearTimeout(timer); timer = null; }
      const current = this.media.getJobRow(jobId);
      if (timedOut) {
        const message = `The job took longer than ${spec.seconds} seconds and was stopped.`;
        this.failIfActive(jobId, message);
      } else if (controller.signal.aborted) {
        if (current && current.status === 'running') {
          this.media.updateJobNotice(jobId, { status: 'stopped', failure: 'Stopped.', finished_at: nowIso() });
        }
      } else if (current && (current.status === 'running' || current.status === 'queued')) {
        this.failIfActive(jobId, plainFailure(error));
      }
      return this.jobOutcome(jobId);
    } finally {
      this.active.delete(jobId);
      try { await this.runner.remove(containerName); } catch { /* best effort */ }
      if (jobDir) {
        try { fs.rmSync(jobDir, { recursive: true, force: true }); } catch { /* best effort */ }
      }
    }
  }
}
