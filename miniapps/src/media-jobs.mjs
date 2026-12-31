// Media service: models, checks, key, uploads, jobs, workers, files and settings.
// SQLite schema version 4; files live in a folder `media` beside the data file.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { AppError } from './checks.mjs';
import { createOpenRouterClient, OpenRouterError, plainOpenRouterError, validateOrigin } from './openrouter.mjs';
import {
  MAX_PICTURE_BYTES, MAX_VIDEO_BYTES, MAX_TOTAL_BYTES, MAX_UPLOAD_BYTES,
  detectMediaType, looksLikeSvg, isPictureType, isVideoType, safeFileName, serveMediaFile, mediaPixels, mediaPixelsFromFile,
} from './media-files.mjs';
import {
  estimatePicture, estimateVideo, cleanModel, modelChoices, checkChoice, ceilUsd, formatUsd, megapixelsFor,
} from './media-prices.mjs';

import {
  DEFAULT_PICTURE_MODEL, DEFAULT_VIDEO_MODEL, DEFAULT_DAILY_LIMIT, DEFAULT_MONTHLY_LIMIT, WAITING_MS, UPLOAD_KEEP_MS, MAX_PROMPT_CHARS, MAX_VIDEO_SECONDS, MAX_PICTURE_CONCURRENCY, MAX_PICTURE_INPUTS, POLL_DEFAULT_MS, POLL_MAX_MS, MAX_TOOL_PICTURE_COUNT, VIDEO_RESOURCE_MAX_BYTES, PICTURE_RESPONSE_MAX_BYTES, CANCELLED, nowIso, bit, mediaDirOf, zonedDayMonth, checkInteger, checkPrompt, checkKind, checkModelId, requestHash, checkEstimateValue, sameEstimate, tooLarge, formatBytes, trimSentence, moneyOutcome,
} from './media-common.mjs';

/**
 * Turn an existing wait reason into the plain words of the connect flow.
 * @param {string} reason
 */
function connectWaitReason(reason) {
  if (reason === 'dailyLimit' || reason === 'monthlyLimit') return 'limit';
  return 'price';
}

/** Media service methods: mediaJobs. */
export const mediaJobsMethods = {
  // ---------- job rows ----------

  /**
   * @param {string} id
   */
  getJobRow(id) {
    return this.store.db.prepare('SELECT * FROM media_jobs WHERE id = ?').get(id);
  },

  /**
   * @param {string} id
   */
  getJobFiles(jobId) {
    return this.store.db.prepare('SELECT * FROM media_files WHERE job_id = ? ORDER BY created_at ASC, rowid ASC').all(jobId);
  },

  /**
   * @param {string} id
   * @param {boolean} [withFiles]
   */
  jobJson(id, withFiles = true) {
    const row = this.getJobRow(id);
    if (!row) return null;
    const files = withFiles ? this.getJobFiles(id).map((file) => {
      const dims = this.fileDimensions(file);
      return {
        id: file.id,
        kind: file.kind,
        type: file.type,
        size: file.size,
        name: file.name,
        width: dims.width,
        height: dims.height,
        createdAt: file.created_at,
      };
    }) : [];
    const parsedInputs = JSON.parse(row.inputs || '[]');
    return {
      id: row.id,
      kind: row.kind,
      status: row.status,
      model: row.model,
      prompt: row.prompt,
      choices: JSON.parse(row.choices || '{}'),
      inputs: parsedInputs,
      firstFrame: row.first_frame ?? null,
      estimateUsd: row.estimate_known ? row.estimate_usd : null,
      estimateKnown: Boolean(row.estimate_known),
      priceText: row.price_text,
      realCostUsd: row.real_cost_usd ?? null,
      mayHaveCost: Boolean(row.may_have_cost),
      failure: row.failure ?? null,
      note: row.note ?? null,
      progress: row.progress ?? null,
      waitReason: row.wait_reason ?? null,
      files,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      confirmedAt: row.confirmed_at ?? null,
      startedAt: row.started_at ?? null,
      finishedAt: row.finished_at ?? null,
      canStop: row.status === 'waiting' || row.status === 'queued' || (row.status === 'running' && (row.kind === 'picture' || row.kind === 'studio')),
      canConfirm: row.status === 'waiting' && row.wait_reason !== 'connect',
    };
  },

  /**
   * Pixel size of one stored file. Older files have none yet; read the header once and keep it.
   * @param {any} file
   */
  fileDimensions(file) {
    let width = Number.isInteger(file.width) && file.width > 0 ? file.width : null;
    let height = Number.isInteger(file.height) && file.height > 0 ? file.height : null;
    if (width === null || height === null) {
      let pixels = null;
      try {
        pixels = mediaPixelsFromFile(file.kind, this.filePath(file.id));
      } catch {
        pixels = null;
      }
      if (pixels && pixels.width > 0 && pixels.height > 0) {
        width = pixels.width;
        height = pixels.height;
        try {
          this.store.db.prepare('UPDATE media_files SET width = ?, height = ? WHERE id = ?').run(width, height, file.id);
        } catch {
          // A read-only failure leaves the values for this answer only.
        }
      }
    }
    return { width, height };
  },

  listJobs() {
    this.expireWaiting();
    const rows = this.store.db.prepare('SELECT id FROM media_jobs ORDER BY created_at DESC, rowid DESC').all();
    return rows.map((row) => this.jobJson(row.id));
  },

  getJob(id) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
    this.expireWaiting();
    return this.jobJson(id);
  },

  /**
   * @param {string} id
   */
  updateJob(id, fields) {
    const keys = Object.keys(fields);
    if (keys.length === 0) return;
    const sets = keys.map((key) => `${key} = ?`).join(', ');
    const values = keys.map((key) => fields[key]);
    this.store.db.prepare(`UPDATE media_jobs SET ${sets} WHERE id = ?`).run(...values, id);
  },

  /**
   * Update progress without waking /api/changes.
   * @param {string} id
   * @param {Record<string, any>} fields
   */
  updateJobSilent(id, fields) {
    this.updateJob(id, { ...fields, updated_at: nowIso() });
  },

  /**
   * A noticeable change: bump revision and tell listeners.
   * @param {string} id
   * @param {Record<string, any>} fields
   */
  updateJobNotice(id, fields) {
    const revision = this.store.write(() => {
      this.updateJob(id, { ...fields, updated_at: nowIso() });
      return { revision: this.bump() };
    }).revision;
    this.emitRevision(revision);
    this.notifyJob(id);
  },

  expireWaiting() {
    const cutoff = new Date(Date.now() - WAITING_MS).toISOString();
    const rows = this.store.db.prepare("SELECT id, wait_reason FROM media_jobs WHERE status = 'waiting' AND created_at < ?").all(cutoff);
    if (rows.length === 0) return;
    const outcome = moneyOutcome({ sent: false });
    const revision = this.store.write(() => {
      for (const row of rows) {
        const failure = row.wait_reason === 'connect'
          ? `OpenRouter was not connected within 24 hours, so this request expired. ${outcome.costText}`
          : `No yes came within 24 hours, so this job was not made. ${outcome.costText}`;
        this.updateJob(row.id, {
          status: 'stopped',
          failure,
          real_cost_usd: outcome.realCost,
          may_have_cost: outcome.mayHaveCost ? 1 : 0,
          finished_at: nowIso(),
          updated_at: nowIso(),
        });
      }
      return { revision: this.bump() };
    }).revision;
    this.emitRevision(revision);
    for (const row of rows) this.notifyJob(row.id);
  },

  // ---------- create/confirm/stop/delete ----------

  /**
   * @param {Record<string, any>} body
   * @param {{ clientId?: string | null, maxCount?: number }} [options]
   */
  async createJob(body, options = {}) {
    this.expireWaiting();
    // Prepare and price once, then decide limits inside the write that inserts the job.
    const hadKey = Boolean(this.readKey());
    let prepared;
    try {
      prepared = await this.prepareRequest(body, { forJob: true });
    } catch (err) {
      if (!hadKey && !(err instanceof AppError)) {
        // No key and no model list now: keep the request and check the choices when the key arrives.
        prepared = this.prepareConnectRequest(body);
      } else {
        throw err;
      }
    }
    if (options.maxCount !== undefined && prepared.choices.count > options.maxCount) {
      throw new AppError(400, `count must be at most ${options.maxCount} here.`);
    }
    const priced = this.pricePrepared(prepared, prepared.model);
    const estimate = priced.estimate;
    const clientId = options.clientId ?? randomUUID();
    const hash = requestHash({
      kind: prepared.kind,
      model: prepared.modelId,
      prompt: prepared.prompt,
      choices: prepared.choices,
      inputs: prepared.inputs,
      firstFrame: prepared.firstFrame,
    });
    const existing = this.store.db.prepare('SELECT * FROM media_jobs WHERE client_id = ?').get(clientId);
    if (existing) {
      if (existing.request_hash !== hash) {
        throw new AppError(409, 'This clientId was already used for another job.');
      }
      return { job: this.jobJson(existing.id), revision: this.store.revision() };
    }
    // Store capacity and limits: both are decided in the same write that inserts the job.
    const projected = prepared.kind === 'picture'
      ? this.maxPictureBytes * prepared.choices.count
      : this.maxVideoBytes;
    const id = randomUUID();
    const at = nowIso();
    const parts = prepared.kind === 'picture'
      ? JSON.stringify(Array.from({ length: prepared.choices.count }, (_, index) => ({
        index,
        state: 'pending',
        fileId: null,
        error: null,
        cost: null,
        estimateUsd: estimate.known ? ceilUsd((estimate.usd ?? 0) / prepared.choices.count) : null,
      })))
      : null;
    this.expireWaiting();
    let status = 'queued';
    const revision = this.store.write(() => {
      this.cleanupUploads();
      if (this.totalBytesUsed() + projected > this.maxTotalBytes) {
        throw new AppError(409, `The media store is full (${formatBytes(this.maxTotalBytes)}). Delete some pictures or videos first.`);
      }
      let waitReason;
      if (this.readKey() === null) {
        waitReason = 'connect';
        status = 'waiting';
      } else {
        const decision = this.limitReason(prepared.kind, estimate, priced.priceStale);
        waitReason = decision.reason;
        status = waitReason === null ? 'queued' : 'waiting';
      }
      this.store.db.prepare(
        `INSERT INTO media_jobs (id, client_id, request_hash, kind, status, model, prompt, choices, inputs, first_frame,
          estimate_usd, estimate_known, price_text, wait_reason, parts, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id, clientId, hash, prepared.kind, status, prepared.modelId, prepared.prompt,
        JSON.stringify(prepared.choices), JSON.stringify(prepared.inputs), prepared.firstFrame,
        estimate.known ? estimate.usd : null, bit(estimate.known), estimate.text,
        waitReason, parts, at, at
      );
      if (prepared.inputs.length > 0) this.touchUploads(prepared.inputs);
      if (prepared.firstFrame) this.touchUploads([prepared.firstFrame]);
      return { revision: this.bump() };
    }).revision;
    this.emitRevision(revision);
    this.notifyJob(id);
    if (status === 'queued') this.pumpPictures();
    return { job: this.jobJson(id), revision };
  },

  /**
   * Basic checks without a model list, so a request can wait for OpenRouter to be connected.
   * @param {Record<string, any>} body
   */
  prepareConnectRequest(body) {
    const kind = checkKind(body.kind);
    const prompt = checkPrompt(body.prompt);
    const modelId = body.model === undefined || body.model === null || body.model === ''
      ? this.defaultModelId(kind)
      : checkModelId(body.model);
    const inputs = this.checkInputList(body.inputs);
    for (const id of inputs) this.resolvePictureInput(id);
    if (kind === 'picture') {
      if (body.seconds !== undefined && body.seconds !== null) throw new AppError(400, 'seconds is only for a video.');
      if (body.sound !== undefined && body.sound !== null) throw new AppError(400, 'sound is only for a video.');
      if (body.firstFrame !== undefined && body.firstFrame !== null) throw new AppError(400, 'firstFrame is only for a video.');
      const count = body.count === undefined || body.count === null ? 1 : body.count;
      if (!Number.isInteger(count) || count < 1 || count > 10) {
        throw new AppError(400, 'count must be a whole number from 1 to 10.');
      }
      /** @type {Record<string, any>} */
      const choices = { count };
      for (const field of ['shape', 'size', 'format', 'quality']) {
        const value = body[field];
        if (value !== undefined && value !== null && value !== '') {
          if (typeof value !== 'string') throw new AppError(400, `${field} must be text.`);
          choices[field] = value;
        }
      }
      return { kind, model: null, modelId, prompt, choices, inputs, firstFrame: null };
    }
    if (body.count !== undefined && body.count !== null) throw new AppError(400, 'count is only for a picture. Use seconds for a video.');
    if (body.format !== undefined && body.format !== null && body.format !== '') throw new AppError(400, 'format is only for a picture.');
    if (body.quality !== undefined && body.quality !== null && body.quality !== '') throw new AppError(400, 'quality is only for a picture.');
    if (body.seconds === undefined || body.seconds === null) throw new AppError(400, 'seconds is required for a video.');
    if (!Number.isInteger(body.seconds) || body.seconds < 1 || body.seconds > MAX_VIDEO_SECONDS) {
      throw new AppError(400, `seconds must be a whole number from 1 to ${MAX_VIDEO_SECONDS}.`);
    }
    /** @type {Record<string, any>} */
    const choices = { seconds: body.seconds };
    for (const field of ['shape', 'size']) {
      const value = body[field];
      if (value !== undefined && value !== null && value !== '') {
        if (typeof value !== 'string') throw new AppError(400, `${field} must be text.`);
        choices[field] = value;
      }
    }
    if (body.sound !== undefined && body.sound !== null) {
      if (typeof body.sound !== 'boolean') throw new AppError(400, 'sound must be true or false.');
      choices.sound = body.sound;
    }
    let firstFrame = null;
    if (body.firstFrame !== undefined && body.firstFrame !== null && body.firstFrame !== '') {
      if (typeof body.firstFrame !== 'string') {
        throw new AppError(400, 'firstFrame must be an upload id or one of our media ids.');
      }
      this.resolvePictureInput(body.firstFrame);
      firstFrame = body.firstFrame;
    }
    if (inputs.length > MAX_PICTURE_INPUTS) {
      throw new AppError(400, `This model takes at most ${MAX_PICTURE_INPUTS} pictures.`);
    }
    return { kind, model: null, modelId, prompt, choices, inputs, firstFrame };
  },

  /**
   * @param {string} id
   * @param {unknown} estimateValue
   */
  async confirmJob(id, estimateValue) {
    this.expireWaiting();
    const expected = checkEstimateValue(estimateValue);
    const row = this.getJobRow(id);
    if (!row) throw new AppError(404, 'Job not found.');
    if (row.status !== 'waiting') throw new AppError(409, 'This job is not waiting for a yes.');
    if (row.wait_reason === 'connect') throw new AppError(409, 'This job waits for OpenRouter to be connected, not for a yes.');
    const storedKnown = Boolean(row.estimate_known);
    const stored = storedKnown ? row.estimate_usd : null;
    if (!sameEstimate(expected, stored)) {
      throw new AppError(409, `The price changed. Confirm the new estimate: ${stored === null ? 'unknown price' : `${formatUsd(stored)} USD`}.`);
    }
    // Check the price again before the yes is taken.
    let freshEstimate;
    try {
      const body = {
        kind: row.kind, model: row.model, prompt: row.prompt, ...JSON.parse(row.choices || '{}'),
        inputs: JSON.parse(row.inputs || '[]'), firstFrame: row.first_frame ?? undefined,
      };
      freshEstimate = await this.estimate(body, { fresh: true });
    } catch (err) {
      if (err instanceof AppError) {
        // The input or the model is no longer usable: the waiting job ends as failed and costs nothing.
        const outcome = moneyOutcome({ sent: false });
        const reason = `The ${row.kind} could not be started: ${trimSentence(err.message)}. ${outcome.costText}`;
        const revision = this.store.write(() => {
          const current = this.getJobRow(id);
          if (!current || current.status !== 'waiting') return { revision: this.store.revision() };
          this.updateJob(id, {
            status: 'failed',
            failure: reason,
            real_cost_usd: outcome.realCost,
            may_have_cost: outcome.mayHaveCost ? 1 : 0,
            finished_at: nowIso(),
            updated_at: nowIso(),
          });
          return { revision: this.bump() };
        }).revision;
        this.emitRevision(revision);
        this.notifyJob(id);
        throw new AppError(err.status, reason);
      }
      throw new AppError(409, 'The price could not be checked now. Try again.');
    }
    if (freshEstimate.priceStale) {
      throw new AppError(409, 'The price could not be checked now. Try again.');
    }
    const fresh = freshEstimate.known ? freshEstimate.estimateUsd : null;
    if (!sameEstimate(fresh, stored)) {
      const revision = this.store.write(() => {
        const fields = {
          estimate_usd: fresh,
          estimate_known: bit(freshEstimate.known),
          price_text: freshEstimate.priceText,
          updated_at: nowIso(),
        };
        if (row.kind === 'picture') {
          let parts;
          try { parts = JSON.parse(row.parts || '[]'); } catch { parts = []; }
          if (Array.isArray(parts) && parts.length > 0) {
            const perPart = freshEstimate.known ? ceilUsd((fresh ?? 0) / parts.length) : null;
            for (const part of parts) part.estimateUsd = perPart;
            fields.parts = JSON.stringify(parts);
          }
        }
        this.updateJob(id, fields);
        return { revision: this.bump() };
      }).revision;
      this.emitRevision(revision);
      throw new AppError(409, `The price changed. Confirm the new estimate: ${fresh === null ? 'unknown price' : `${formatUsd(fresh)} USD`}.`);
    }
    const key = this.readKey();
    if (!key) throw new AppError(409, 'Add an OpenRouter key in settings first.');
    const revision = this.store.write(() => {
      const current = this.getJobRow(id);
      if (!current || current.status !== 'waiting') throw new AppError(409, 'This job is not waiting for a yes.');
      this.updateJob(id, {
        status: 'queued',
        confirmed_at: nowIso(),
        updated_at: nowIso(),
      });
      return { revision: this.bump() };
    }).revision;
    this.emitRevision(revision);
    this.notifyJob(id);
    if (row.kind === 'picture') this.pumpPictures();
    else this.startVideo(id);
    return { job: this.jobJson(id), revision };
  },

  /**
   * @param {string} id
   */
  async stopJob(id) {
    this.expireWaiting();
    const row = this.getJobRow(id);
    if (!row) throw new AppError(404, 'Job not found.');
    if (row.kind === 'studio') {
      const stopped = this.studio ? await this.studio.stopJob(id) : false;
      if (!stopped) throw new AppError(409, 'This job is already finished.');
      return { job: this.jobJson(id), revision: this.store.revision() };
    }
    if (row.status === 'waiting' || row.status === 'queued') {
      const outcome = moneyOutcome({ sent: false });
      this.updateJobNotice(id, {
        status: 'stopped',
        failure: `Stopped before it started. ${outcome.costText}`,
        real_cost_usd: outcome.realCost,
        may_have_cost: outcome.mayHaveCost ? 1 : 0,
        finished_at: nowIso(),
      });
      return { job: this.jobJson(id), revision: this.store.revision() };
    }
    if (row.status === 'running' && row.kind === 'video') {
      throw new AppError(409, 'The maker cannot stop it any more.');
    }
    if (row.status === 'running' && row.kind === 'picture') {
      const controller = this.pictureSignals.get(id);
      if (controller) {
        try { controller.abort(); } catch { /* already gone */ }
      }
      const parts = JSON.parse(row.parts || '[]');
      for (const part of parts) {
        if (part.state === 'sending') {
          part.state = 'stopped';
          part.sent = true;
        }
        if (part.state === 'pending') part.state = 'stopped';
      }
      const summary = this.summarizePictureParts(row, parts);
      const sentence = `Stopped. ${summary.costText}`;
      this.updateJobNotice(id, {
        status: 'stopped',
        real_cost_usd: summary.booked,
        may_have_cost: summary.anyMay ? 1 : 0,
        failure: sentence,
        parts: JSON.stringify(parts),
        finished_at: nowIso(),
      });
      return { job: this.jobJson(id), revision: this.store.revision() };
    }
    throw new AppError(409, 'This job is already finished.');
  },

  /**
   * Load a paid video file again without making a new order.
   * @param {string} id
   */
  async retryJob(id) {
    this.expireWaiting();
    const row = this.getJobRow(id);
    if (!row) throw new AppError(404, 'Job not found.');
    if (row.kind !== 'video' || !row.download_url || row.status !== 'failed') {
      throw new AppError(409, 'This job cannot be tried again.');
    }
    const revision = this.store.write(() => {
      const current = this.getJobRow(id);
      if (!current || current.kind !== 'video' || !current.download_url || current.status !== 'failed') {
        throw new AppError(409, 'This job cannot be tried again.');
      }
      this.updateJob(id, {
        status: 'running',
        failure: null,
        note: null,
        poll_paused: null,
        download_attempts: 0,
        download_retry_started_at: null,
        download_next_at: null,
        finished_at: null,
        updated_at: nowIso(),
      });
      return { revision: this.bump() };
    }).revision;
    this.emitRevision(revision);
    this.notifyJob(id);
    this.startVideo(id);
    return { job: this.jobJson(id), revision };
  },

  /**
   * Delete one file by id, or all files of a job by job id. The cost stays.
   * @param {string} id
   */
  deleteMedia(id) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new AppError(404, 'Media not found.');
    const file = this.store.db.prepare('SELECT * FROM media_files WHERE id = ?').get(id);
    if (file) {
      try { fs.unlinkSync(this.filePath(file.id)); } catch { /* already gone */ }
      const revision = this.store.write(() => {
        this.store.db.prepare('DELETE FROM media_files WHERE id = ?').run(id);
        return { revision: this.bump() };
      }).revision;
      this.emitRevision(revision);
      return { ok: true, removed: 1, revision };
    }
    const upload = this.store.db.prepare('SELECT * FROM media_uploads WHERE id = ?').get(id);
    if (upload) {
      try { fs.unlinkSync(this.filePath(upload.id)); } catch { /* already gone */ }
      const revision = this.store.write(() => {
        this.store.db.prepare('DELETE FROM media_uploads WHERE id = ?').run(id);
        return { revision: this.bump() };
      }).revision;
      this.emitRevision(revision);
      return { ok: true, removed: 1, revision };
    }
    const job = this.getJobRow(id);
    if (!job) throw new AppError(404, 'Media not found.');
    const files = this.getJobFiles(id);
    for (const one of files) {
      try { fs.unlinkSync(this.filePath(one.id)); } catch { /* already gone */ }
    }
    const revision = this.store.write(() => {
      this.store.db.prepare('DELETE FROM media_files WHERE job_id = ?').run(id);
      return { revision: this.bump() };
    }).revision;
    this.emitRevision(revision);
    return { ok: true, removed: files.length, revision };
  },

  /**
   * @param {string} id
   */
  fileMeta(id) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) return null;
    const file = this.store.db.prepare('SELECT * FROM media_files WHERE id = ?').get(id);
    if (!file) return null;
    const dims = this.fileDimensions(file);
    return {
      id: file.id,
      jobId: file.job_id,
      kind: file.kind,
      type: file.type,
      size: file.size,
      name: file.name,
      width: dims.width,
      height: dims.height,
      createdAt: file.created_at,
    };
  },

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {string} id
   */
  serveFile(req, res, id) {
    let meta = this.fileMeta(id);
    if (!meta && typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)) {
      const upload = this.store.db.prepare('SELECT * FROM media_uploads WHERE id = ?').get(id);
      if (upload) {
        meta = {
          id: upload.id,
          jobId: null,
          kind: 'upload',
          type: upload.type,
          size: upload.size,
          name: 'upload',
          createdAt: upload.created_at,
        };
      }
    }
    if (!meta) throw new AppError(404, 'File not found.');
    const file = this.filePath(id);
    if (!fs.existsSync(file)) throw new AppError(404, 'File not found.');
    const stat = fs.statSync(file);
    serveMediaFile(req, res, { ...meta, size: stat.size }, file);
  },

  // ---------- files on disk ----------

  /**
   * Store one finished file and return its record.
   * @param {{ id: string, jobId: string, kind: 'picture' | 'video', type: string, bytes?: Buffer, tempPath?: string, prompt: string }} input
   */
  async addFinishedFile({ id, jobId, kind, type, bytes = null, tempPath = null, prompt }) {
    const name = safeFileName(prompt, type);
    let size;
    const target = this.filePath(id);
    if (bytes !== null) {
      size = bytes.length;
    } else if (tempPath !== null) {
      size = fs.statSync(tempPath).size;
    } else {
      throw new Error('No file bytes.');
    }
    let pixels = null;
    try {
      pixels = bytes !== null ? mediaPixels(kind, bytes) : mediaPixelsFromFile(kind, tempPath);
    } catch {
      pixels = null;
    }
    const width = pixels ? pixels.width : null;
    const height = pixels ? pixels.height : null;
    // A paid file is kept. A small overrun is allowed and the owner is told.
    const over = this.storedBytesUsed() + size > this.maxTotalBytes;
    if (bytes !== null) {
      fs.mkdirSync(this.mediaDir, { recursive: true });
      const temp = this.internalTempPath(id);
      fs.writeFileSync(temp, bytes);
      fs.renameSync(temp, target);
    } else {
      fs.renameSync(tempPath, target);
    }
    const at = nowIso();
    let revision;
    try {
      revision = this.store.write(() => {
        this.store.db.prepare(
          'INSERT INTO media_files (id, job_id, kind, type, size, name, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(id, jobId, kind, type, size, name, width, height, at);
        return { revision: this.bump() };
      }).revision;
    } catch (err) {
      try { fs.unlinkSync(target); } catch { /* already gone */ }
      throw err;
    }
    this.emitRevision(revision);
    const warning = over
      ? `The media store is over its limit (${formatBytes(this.maxTotalBytes)}). The paid file was kept. Delete some pictures or videos.`
      : null;
    return { id, jobId, kind, type, size, name, width, height, createdAt: at, warning };
  },

  // ---------- jobs waiting for OpenRouter to be connected ----------

  async recheckConnectJobs() {
    if (this.stopping) return;
    this.expireWaiting();
    const cutoff = new Date(Date.now() - WAITING_MS).toISOString();
    const rows = this.store.db.prepare(
      "SELECT id FROM media_jobs WHERE status = 'waiting' AND wait_reason = 'connect' AND created_at >= ? ORDER BY created_at ASC, rowid ASC LIMIT 5"
    ).all(cutoff);
    for (const entry of rows) {
      if (this.stopping) return;
      if (!this.readKey()) return;
      const row = this.getJobRow(entry.id);
      if (!row || row.status !== 'waiting' || row.wait_reason !== 'connect') continue;
      await this.recheckOneConnectJob(row);
    }
  },

  /**
   * @param {any} row
   */
  async recheckOneConnectJob(row) {
    const id = row.id;
    const kind = row.kind;
    let prepared;
    let priced;
    try {
      await this.client.refreshModels(kind);
      let choices = {};
      try { choices = JSON.parse(row.choices || '{}'); } catch { choices = {}; }
      let inputs = [];
      try { inputs = JSON.parse(row.inputs || '[]'); } catch { inputs = []; }
      const body = { kind, model: row.model, prompt: row.prompt, ...choices, inputs };
      if (row.first_frame) body.firstFrame = row.first_frame;
      prepared = await this.prepareRequest(body, { forJob: false });
      priced = this.pricePrepared(prepared, prepared.model);
    } catch (err) {
      if (!this.readKey()) return;
      if (err instanceof AppError) {
        const outcome = moneyOutcome({ sent: false });
        this.failConnectJob(id, `The ${kind} could not be started: ${trimSentence(err.message)}. ${outcome.costText}`);
        return;
      }
      if (err instanceof OpenRouterError) {
        if (err.code === 'network' || err.code === 'timeout' || err.code === 'aborted') return;
        const message = plainOpenRouterError(err);
        this.failConnectJob(id, `The ${kind} could not be started: ${trimSentence(message)}. It costs nothing.`);
        return;
      }
      return;
    }
    const estimate = priced.estimate;
    let outcomeStatus = null;
    const result = this.store.write(() => {
      const current = this.getJobRow(id);
      if (!current || current.status !== 'waiting' || current.wait_reason !== 'connect') {
        return { revision: this.store.revision(), changed: false, status: null };
      }
      if (!this.readKey()) return { revision: this.store.revision(), changed: false, status: null };
      const decision = this.limitReason(prepared.kind, estimate, priced.priceStale);
      const nextReason = decision.reason === null ? null : connectWaitReason(decision.reason);
      /** @type {Record<string, any>} */
      const fields = {
        estimate_usd: estimate.known ? estimate.usd : null,
        estimate_known: bit(estimate.known),
        price_text: estimate.text,
        wait_reason: nextReason,
        failure: null,
        updated_at: nowIso(),
      };
      if (prepared.kind === 'picture') {
        let parts;
        try { parts = JSON.parse(current.parts || '[]'); } catch { parts = []; }
        if (Array.isArray(parts) && parts.length > 0) {
          const perPart = estimate.known ? ceilUsd((estimate.usd ?? 0) / parts.length) : null;
          for (const part of parts) part.estimateUsd = perPart;
          fields.parts = JSON.stringify(parts);
        }
      }
      if (nextReason === null) {
        fields.status = 'queued';
        outcomeStatus = 'queued';
      } else {
        fields.status = 'waiting';
        outcomeStatus = 'waiting';
      }
      this.updateJob(id, fields);
      return { revision: this.bump(), changed: true, status: outcomeStatus };
    });
    if (!result.changed) return;
    this.emitRevision(result.revision);
    this.notifyJob(id);
    if (result.status === 'queued' && prepared.kind === 'picture') this.pumpPictures();
  },

  /**
   * @param {string} jobId
   * @param {string} sentence
   */
  failConnectJob(jobId, sentence) {
    const outcome = moneyOutcome({ sent: false });
    const result = this.store.write(() => {
      const current = this.getJobRow(jobId);
      if (!current || current.status !== 'waiting' || current.wait_reason !== 'connect') {
        return { revision: this.store.revision(), changed: false };
      }
      this.updateJob(jobId, {
        status: 'failed',
        failure: sentence,
        real_cost_usd: outcome.realCost,
        may_have_cost: outcome.mayHaveCost ? 1 : 0,
        finished_at: nowIso(),
        updated_at: nowIso(),
      });
      return { revision: this.bump(), changed: true };
    });
    if (!result.changed) return;
    this.emitRevision(result.revision);
    this.notifyJob(jobId);
  },

  // ---------- picture worker ----------

  /**
   * Build the OpenRouter picture body for one request.
   * @param {any} row
   * @param {string[]} inputUrls
   */
};
