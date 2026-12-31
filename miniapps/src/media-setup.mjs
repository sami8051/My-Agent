// Media service: models, checks, key, uploads, jobs, workers, files and settings.
// SQLite schema version 4; files live in a folder `media` beside the data file.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { AppError } from './checks.mjs';
import { createOpenRouterClient, OpenRouterError, plainOpenRouterError, validateOrigin } from './openrouter.mjs';
import {
  MAX_PICTURE_BYTES, MAX_VIDEO_BYTES, MAX_TOTAL_BYTES, MAX_UPLOAD_BYTES,
  detectMediaType, looksLikeSvg, isPictureType, isVideoType, safeFileName, serveMediaFile, picturePixelsFromFile,
} from './media-files.mjs';
import {
  estimatePicture, estimateVideo, cleanModel, modelChoices, checkChoice, ceilUsd, formatUsd, megapixelsFor,
  modelNeedsPicture, modelUsable, NEEDS_PICTURE_TEXT,
} from './media-prices.mjs';

import {
  DEFAULT_PICTURE_MODEL, DEFAULT_VIDEO_MODEL, DEFAULT_DAILY_LIMIT, DEFAULT_MONTHLY_LIMIT, WAITING_MS, UPLOAD_KEEP_MS, MAX_PROMPT_CHARS, MAX_VIDEO_SECONDS, MAX_PICTURE_CONCURRENCY, MAX_PICTURE_INPUTS, POLL_DEFAULT_MS, POLL_MAX_MS, MAX_TOOL_PICTURE_COUNT, VIDEO_RESOURCE_MAX_BYTES, PICTURE_RESPONSE_MAX_BYTES, CANCELLED, nowIso, bit, mediaDirOf, zonedDayMonth, checkInteger, checkPrompt, checkKind, checkModelId, requestHash, checkEstimateValue, sameEstimate, tooLarge, formatBytes, trimSentence,
} from './media-common.mjs';

/** Media service methods: mediaSetup. */
export const mediaSetupMethods = {
  async catalog(kind) {
    return this.client.getCatalog(kind);
  },

  /**
   * @param {'picture' | 'video'} kind
   */
  async cleanModels(kind) {
    const catalog = await this.catalog(kind);
    return {
      kind,
      stale: catalog.stale,
      fetchedAt: new Date(catalog.fetchedAt).toISOString(),
      models: catalog.models.filter((model) => modelUsable(model)).map((model) => cleanModel(kind, model)),
    };
  },

  /**
   * @param {'picture' | 'video'} kind
   */
  async allCleanModels() {
    const [pictures, videos] = await Promise.all([this.cleanModels('picture'), this.cleanModels('video')]);
    return {
      stale: pictures.stale || videos.stale,
      models: [...pictures.models, ...videos.models],
    };
  },

  /**
   * @param {'picture' | 'video'} kind
   * @param {string} id
   */
  async findModel(kind, id) {
    const catalog = await this.catalog(kind);
    const model = catalog.models.find((one) => one.id === id) ?? null;
    return model && modelUsable(model) ? model : null;
  },

  /**
   * @param {'picture' | 'video'} kind
   * @param {string} id
   */
  async findModelFresh(kind, id) {
    // Always fetch the list fresh. A network failure throws so the confirm answers 409 and the job stays waiting.
    const models = await this.client.refreshModels(kind);
    const model = models.find((one) => one.id === id) ?? null;
    if (!model || !modelUsable(model)) return null;
    if (kind === 'picture' && model._priceStale) {
      throw new OpenRouterError(0, 'bad_answer', 'The picture price list could not be read.');
    }
    return model;
  },

  // ---------- settings ----------

  getSettingsRow() {
    return this.store.db.prepare('SELECT * FROM media_settings WHERE id = 1').get();
  },

  getSettings() {
    const row = this.getSettingsRow();
    const { spentToday, spentThisMonth } = this.spend();
    return {
      defaultPictureModel: row.default_picture_model,
      defaultVideoModel: row.default_video_model,
      dailyLimitUsd: row.daily_limit_usd,
      monthlyLimitUsd: row.monthly_limit_usd,
      spentToday,
      spentThisMonth,
    };
  },

  /**
   * Settings for the phone, with a clear note when a default model needs a picture to start from.
   * Uses only the model lists already kept in memory, so it never waits for the network.
   */
  async getSettingsView() {
    const settings = this.getSettings();
    const notes = [];
    for (const [kind, modelId] of [['picture', settings.defaultPictureModel], ['video', settings.defaultVideoModel]]) {
      const models = this.client.peekCatalog(kind);
      const model = Array.isArray(models) ? models.find((one) => one.id === modelId) ?? null : null;
      if (model && modelNeedsPicture(model)) {
        notes.push(`The default ${kind} model "${modelId}" needs a picture to start from. Requests without a picture with it are refused.`);
      }
    }
    return { ...settings, note: notes.length > 0 ? notes.join(' ') : null };
  },

  /**
   * @param {Record<string, any>} body
   */
  async patchSettings(body) {
    const allowed = ['defaultPictureModel', 'defaultVideoModel', 'dailyLimitUsd', 'monthlyLimitUsd'];
    const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
    if (unknown.length > 0) {
      throw new AppError(400, `Unknown field "${unknown[0].slice(0, 60)}". Allowed fields: ${allowed.join(', ')}.`);
    }
    if (Object.keys(body).length === 0) throw new AppError(400, 'Give at least one setting to change.');
    const row = this.getSettingsRow();
    let pictureModel = row.default_picture_model;
    let videoModel = row.default_video_model;
    let daily = row.daily_limit_usd;
    let monthly = row.monthly_limit_usd;
    if (body.defaultPictureModel !== undefined) {
      const id = checkModelId(body.defaultPictureModel);
      const model = await this.findModel('picture', id);
      if (!model) {
        throw new AppError(400, `The picture model "${id}" is not offered. Choose a model from the list, for example the default ${DEFAULT_PICTURE_MODEL}.`);
      }
      pictureModel = id;
    }
    if (body.defaultVideoModel !== undefined) {
      const id = checkModelId(body.defaultVideoModel);
      const model = await this.findModel('video', id);
      if (!model) {
        throw new AppError(400, `The video model "${id}" is not offered. Choose a model from the list, for example the default ${DEFAULT_VIDEO_MODEL}.`);
      }
      videoModel = id;
    }
    if (body.dailyLimitUsd !== undefined) {
      if (typeof body.dailyLimitUsd !== 'number' || !Number.isFinite(body.dailyLimitUsd) || body.dailyLimitUsd < 0 || body.dailyLimitUsd > 10000) {
        throw new AppError(400, 'dailyLimitUsd must be a number from 0 to 10000.');
      }
      daily = ceilUsd(body.dailyLimitUsd);
    }
    if (body.monthlyLimitUsd !== undefined) {
      if (typeof body.monthlyLimitUsd !== 'number' || !Number.isFinite(body.monthlyLimitUsd) || body.monthlyLimitUsd < 0 || body.monthlyLimitUsd > 100000) {
        throw new AppError(400, 'monthlyLimitUsd must be a number from 0 to 100000.');
      }
      monthly = ceilUsd(body.monthlyLimitUsd);
    }
    this.store.write(() => {
      this.store.db.prepare(
        'UPDATE media_settings SET default_picture_model = ?, default_video_model = ?, daily_limit_usd = ?, monthly_limit_usd = ? WHERE id = 1'
      ).run(pictureModel, videoModel, daily, monthly);
      const revision = this.bump();
      return { revision };
    });
    return this.getSettingsView();
  },

  // ---------- key ----------

  hasKey() {
    try {
      return fs.existsSync(this.keyFile) && fs.readFileSync(this.keyFile, 'utf8').trim() !== '';
    } catch {
      return false;
    }
  },

  readKey() {
    try {
      const text = fs.readFileSync(this.keyFile, 'utf8').trim();
      return text === '' ? null : text;
    } catch {
      return null;
    }
  },

  /**
   * @param {string} key
   * @param {number | null} limit
   * @param {number | null} remaining
   * @param {number | null} usageMonthly
   */
  saveKeyMeta(checkedAt, limit, remaining, usageMonthly) {
    this.store.db.prepare(
      'UPDATE media_key_meta SET checked_at = ?, limit_usd = ?, remaining_usd = ?, usage_monthly_usd = ? WHERE id = 1'
    ).run(checkedAt, limit, remaining, usageMonthly);
  },

  getKeyStatus() {
    const row = this.store.db.prepare('SELECT * FROM media_key_meta WHERE id = 1').get();
    const set = this.hasKey();
    return {
      set,
      checkedAt: set ? (row?.checked_at ?? null) : null,
      limit: set ? (row?.limit_usd ?? null) : null,
      remaining: set ? (row?.remaining_usd ?? null) : null,
      connect: Boolean(this.publicUrl),
    };
  },

  // ---------- one-tap connect (PKCE) ----------

  /**
   * Start a one-tap OpenRouter connection. The verifier and state live in memory only.
   * @returns {{ url: string, expiresAt: string }}
   */
  startConnect() {
    if (!this.publicUrl) {
      throw new AppError(409, 'One-tap OpenRouter connection is not set up here: set PUBLIC_URL to the https origin the phone uses, for example https://pc.example.ts.net.');
    }
    const now = Date.now();
    this.pruneConnectStates(now);
    while (this.connectStates.size >= 5) {
      const oldest = this.connectStates.keys().next().value;
      this.connectStates.delete(oldest);
    }
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier, 'utf8').digest('base64url');
    const expiresAtMs = now + this.connectTtlMs;
    this.connectStates.set(state, { verifier, expiresAtMs });
    const callbackUrl = `${this.publicUrl}/my-apps/openrouter/callback`;
    const row = this.getSettingsRow();
    const monthly = Number(row.monthly_limit_usd);
    const query = [
      ['callback_url', callbackUrl],
      ['code_challenge', challenge],
      ['code_challenge_method', 'S256'],
      ['key_label', 'My Agent'],
    ];
    if (Number.isFinite(monthly) && monthly > 0 && monthly < 1000000) {
      const limit = Math.round(monthly * 100) / 100;
      if (limit > 0) query.push(['limit', String(limit)]);
    }
    query.push(['state', state]);
    const url = `${this.origin}/auth?${query.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')}`;
    return { url, expiresAt: new Date(expiresAtMs).toISOString() };
  },

  /**
   * Remove expired waiting states.
   * @param {number} now
   */
  pruneConnectStates(now) {
    for (const [state, entry] of [...this.connectStates]) {
      if (entry.expiresAtMs <= now) this.connectStates.delete(state);
    }
  },

  /**
   * Find and remove one waiting state in constant time. Returns null for unknown or expired states.
   * @param {unknown} candidate
   */
  takeConnectState(candidate) {
    if (typeof candidate !== 'string' || candidate.length === 0 || candidate.length > 512) return null;
    this.pruneConnectStates(Date.now());
    const candidateHash = createHash('sha256').update(candidate, 'utf8').digest();
    let match = null;
    for (const state of this.connectStates.keys()) {
      const stateHash = createHash('sha256').update(state, 'utf8').digest();
      if (timingSafeEqual(candidateHash, stateHash) && match === null) match = state;
    }
    if (match === null) return null;
    const entry = this.connectStates.get(match);
    this.connectStates.delete(match);
    return { verifier: entry.verifier };
  },

  /**
   * Finish a one-tap connection from the browser callback. Returns only a page kind, never a key or a sentence with input.
   * @param {URLSearchParams} params
   * @returns {Promise<{ ok: boolean, reason: string }>}
   */
  async finishConnect(params) {
    const error = params.get('error');
    const state = params.get('state');
    const code = params.get('code');
    const waiting = this.takeConnectState(state);
    if (error !== null && error !== '') return { ok: false, reason: 'denied' };
    if (waiting === null) return { ok: false, reason: 'state' };
    if (typeof code !== 'string' || code.length < 1 || code.length > 2048 || /[\u0000-\u001f\u007f]/.test(code)) {
      return { ok: false, reason: 'state' };
    }
    const generation = ++this.keyGeneration;
    let exchanged;
    try {
      exchanged = await this.client.exchangeKey({ code, verifier: waiting.verifier, timeoutMs: this.connectTimeoutMs });
    } catch {
      return { ok: false, reason: 'exchange' };
    }
    if (generation !== this.keyGeneration) return { ok: false, reason: 'exchange' };
    try {
      await this.putKey(exchanged.key);
    } catch {
      return { ok: false, reason: 'exchange' };
    }
    return { ok: true, reason: 'connected' };
  },

  /**
   * @param {unknown} value
   */
  checkKeyText(value) {
    if (typeof value !== 'string') throw new AppError(400, 'key must be the OpenRouter key text.');
    const key = value.trim();
    if (key.length < 8 || key.length > 500 || /[\s\u0000-\u001f]/.test(key)) {
      throw new AppError(400, 'key must be one OpenRouter key without spaces.');
    }
    return key;
  },

  /**
   * @param {unknown} value
   */
  async putKey(value) {
    const key = this.checkKeyText(value);
    // The last change started wins; a delete or a later key change cancels this one.
    const generation = ++this.keyGeneration;
    let info;
    try {
      info = await this.client.checkKey(key);
    } catch (err) {
      const status = err instanceof OpenRouterError && err.status === 401 ? 401 : 409;
      throw new AppError(status, plainOpenRouterError(err, key));
    }
    if (generation !== this.keyGeneration) {
      throw new AppError(409, 'The key was removed or changed while it was checked. Try again.');
    }
    fs.mkdirSync(path.dirname(this.keyFile), { recursive: true });
    const temp = `${this.keyFile}.tmp-${randomUUID()}`;
    fs.writeFileSync(temp, key, { mode: 0o600 });
    try { fs.chmodSync(temp, 0o600); } catch { /* Windows ignores modes */ }
    try {
      fs.renameSync(temp, this.keyFile);
    } catch (err) {
      try { fs.unlinkSync(temp); } catch { /* already gone */ }
      throw err;
    }
    try { fs.chmodSync(this.keyFile, 0o600); } catch { /* Windows ignores modes */ }
    const checkedAt = nowIso();
    this.store.write(() => {
      this.saveKeyMeta(checkedAt, info.limit, info.remaining, info.usageMonthly);
      this.bump();
      return { revision: this.store.revision() };
    });
    await this.recheckConnectJobs();
    this.resumePausedVideoJobs();
    return this.getKeyStatus();
  },

  deleteKey() {
    // End waiting sign-ins and win over any key check still running.
    this.keyGeneration += 1;
    this.connectStates.clear();
    this.cleanupKeyTempFiles();
    try { fs.unlinkSync(this.keyFile); } catch { /* already gone */ }
    this.store.write(() => {
      this.saveKeyMeta(null, null, null, null);
      this.bump();
      return { revision: this.store.revision() };
    });
    return { ok: true, set: false };
  },

  // ---------- uploads and inputs ----------

  storedBytesUsed() {
    const files = this.store.db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM media_files').get().n;
    const uploads = this.store.db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM media_uploads').get().n;
    return Number(files) + Number(uploads);
  },

  activeReservedBytes() {
    const rows = this.store.db.prepare(
      "SELECT kind, choices FROM media_jobs WHERE status IN ('waiting', 'queued', 'running')"
    ).all();
    let total = 0;
    for (const row of rows) {
      if (row.kind === 'video') {
        total += this.maxVideoBytes;
      } else {
        let choices = {};
        try { choices = JSON.parse(row.choices || '{}'); } catch { choices = {}; }
        const count = Number.isInteger(choices.count) && choices.count > 0 ? choices.count : 1;
        total += this.maxPictureBytes * count;
      }
    }
    return total;
  },

  totalBytesUsed() {
    return this.storedBytesUsed() + this.activeReservedBytes();
  },

  cleanupUploads() {
    const cutoff = new Date(Date.now() - UPLOAD_KEEP_MS).toISOString();
    const rows = this.store.db.prepare('SELECT id FROM media_uploads WHERE last_used_at < ?').all(cutoff);
    if (rows.length === 0) return 0;
    for (const row of rows) {
      try { fs.unlinkSync(this.filePath(row.id)); } catch { /* already gone */ }
    }
    const del = this.store.db.prepare('DELETE FROM media_uploads WHERE id = ?');
    for (const row of rows) del.run(row.id);
    return rows.length;
  },

  /**
   * @param {Buffer} bytes
   * @param {{ attachedInChat?: boolean }} [options]
   */
  addUpload(bytes, { attachedInChat = false } = {}) {
    if (!bytes || bytes.length === 0) throw new AppError(400, 'The picture is empty.');
    if (bytes.length > this.maxUploadBytes) {
      throw new AppError(413, `The picture must be at most ${formatBytes(this.maxUploadBytes)}.`);
    }
    if (looksLikeSvg(bytes)) throw new AppError(400, 'SVG pictures are not allowed. Use a JPEG, PNG or WebP picture.');
    const type = detectMediaType(bytes);
    if (type === null || !isPictureType(type)) {
      throw new AppError(400, 'The upload must be a JPEG, PNG or WebP picture.');
    }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) {
      throw new AppError(400, 'The upload must be a JPEG, PNG or WebP picture.');
    }
    this.expireWaiting();
    this.cleanupUploads();
    const id = randomUUID();
    this.writeInternalFile(id, bytes);
    const at = nowIso();
    let revision;
    try {
      revision = this.store.write(() => {
        this.cleanupUploads();
        if (this.totalBytesUsed() + bytes.length > this.maxTotalBytes) {
          throw new AppError(409, `The picture store is full (${formatBytes(this.maxTotalBytes)}). Delete some pictures or videos first.`);
        }
        this.store.db.prepare(
          'INSERT INTO media_uploads (id, type, size, created_at, last_used_at, attached_in_chat) VALUES (?, ?, ?, ?, ?, ?)'
        ).run(id, type, bytes.length, at, at, attachedInChat ? 1 : 0);
        return { revision: this.bump() };
      }).revision;
    } catch (err) {
      try { fs.unlinkSync(this.filePath(id)); } catch { /* already gone */ }
      throw err;
    }
    this.emitRevision(revision);
    const upload = { id, type, size: bytes.length, createdAt: at };
    if (attachedInChat) upload.attachedInChat = true;
    return upload;
  },

  /**
   * Pictures attached in the chat in the last 24 hours, newest first.
   * @param {number} limit
   */
  attachedUploads(limit) {
    const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const rows = this.store.db.prepare(
      'SELECT * FROM media_uploads WHERE attached_in_chat = 1 AND created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT ?'
    ).all(cutoff, limit);
    return rows.map((row) => {
      let pixels = null;
      try {
        pixels = picturePixelsFromFile(this.filePath(row.id));
      } catch {
        pixels = null;
      }
      return {
        id: row.id,
        createdAt: row.created_at,
        time: row.created_at,
        type: row.type,
        size: row.size,
        width: pixels ? pixels.width : null,
        height: pixels ? pixels.height : null,
      };
    });
  },

  touchUploads(ids) {
    const at = nowIso();
    const update = this.store.db.prepare('UPDATE media_uploads SET last_used_at = ? WHERE id = ?');
    for (const id of ids) update.run(at, id);
  },

  /**
   * Resolve an input id to a stored picture (upload or our own media).
   * @param {unknown} id
   */
  resolvePictureInput(id) {
    if (typeof id !== 'string' || id === '') throw new AppError(400, 'Each input must be an upload id or one of our media file ids.');
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError(400, 'Each input must be an upload id or one of our media file ids.');
    const upload = this.store.db.prepare('SELECT * FROM media_uploads WHERE id = ?').get(id);
    if (upload) {
      const file = this.filePath(id);
      if (!fs.existsSync(file)) throw new AppError(404, 'The uploaded picture was not found.');
      return { id, type: upload.type, path: file, source: 'upload' };
    }
    const fileRow = this.store.db.prepare('SELECT * FROM media_files WHERE id = ?').get(id);
    if (fileRow) {
      if (!isPictureType(fileRow.type)) {
        throw new AppError(400, 'Inputs must be pictures, not videos.');
      }
      const file = this.filePath(id);
      if (!fs.existsSync(file)) throw new AppError(404, 'The picture file was not found.');
      return { id, type: fileRow.type, path: file, source: 'media' };
    }
    throw new AppError(404, 'An input picture was not found. Use an upload id or one of our media ids.');
  },

  /**
   * @param {unknown} inputs
   * @returns {string[]}
   */
  checkInputList(inputs) {
    if (inputs === undefined || inputs === null) return [];
    if (!Array.isArray(inputs)) throw new AppError(400, 'inputs must be a list of upload ids or our media ids.');
    const list = inputs.map((id) => {
      if (typeof id !== 'string' || id === '') {
        throw new AppError(400, 'Each input must be an upload id or one of our media file ids.');
      }
      return id;
    });
    return list;
  },

  /**
   * Resolve inputs to data URLs and count.
   * @param {string[]} ids
   */
  loadInputDataUrls(ids) {
    return ids.map((id) => {
      const input = this.resolvePictureInput(id);
      const bytes = fs.readFileSync(input.path);
      return `data:${input.type};base64,${bytes.toString('base64')}`;
    });
  },

  // ---------- pricing and validation ----------

  /**
   * @param {string} kind
   */
  defaultModelId(kind) {
    const row = this.getSettingsRow();
    return kind === 'picture' ? row.default_picture_model : row.default_video_model;
  },

  /**
   * Validate and normalise a job/estimate request.
   * @param {Record<string, any>} body
   * @param {{ forJob?: boolean }} [options]
   */
  async prepareRequest(body, { forJob = true } = {}) {
    const kind = checkKind(body.kind);
    const prompt = checkPrompt(body.prompt, { required: forJob });
    let modelId;
    if (body.model === undefined || body.model === null || body.model === '') modelId = this.defaultModelId(kind);
    else modelId = checkModelId(body.model);
    const catalog = await this.catalog(kind);
    const model = catalog.models.find((entry) => entry.id === modelId) ?? null;
    if (!model || !modelUsable(model)) {
      const fallback = kind === 'picture' ? DEFAULT_PICTURE_MODEL : DEFAULT_VIDEO_MODEL;
      if (body.model === undefined || body.model === null || body.model === '') {
        throw new AppError(409, `The default ${kind} model "${modelId}" is not offered any more. Choose another model from the list, for example the default ${fallback}.`);
      }
      throw new AppError(400, `The ${kind} model "${modelId}" is not offered. Choose a model from the list, for example the default ${fallback}.`);
    }
    const choices = modelChoices(kind, model);
    const inputs = this.checkInputList(body.inputs);
    const inputObjects = inputs.map((id) => this.resolvePictureInput(id));
    if (kind === 'picture') {
      if (body.seconds !== undefined && body.seconds !== null) throw new AppError(400, 'seconds is only for a video.');
      if (body.sound !== undefined && body.sound !== null) throw new AppError(400, 'sound is only for a video.');
      if (body.firstFrame !== undefined && body.firstFrame !== null) throw new AppError(400, 'firstFrame is only for a video.');
      if (inputObjects.length > 0) {
        const max = choices.maxInputPictures;
        if (max <= 0) throw new AppError(400, 'This model does not take pictures to start from. Remove inputs.');
        if (inputObjects.length > Math.min(max, MAX_PICTURE_INPUTS)) {
          throw new AppError(400, `This model takes at most ${Math.min(max, MAX_PICTURE_INPUTS)} pictures to start from.`);
        }
      }
      if (modelNeedsPicture(model) && inputs.length === 0) throw new AppError(400, NEEDS_PICTURE_TEXT);
      let count = body.count === undefined || body.count === null ? 1 : body.count;
      if (!Number.isInteger(count)) throw new AppError(400, `count must be a whole number from ${choices.minCount ?? 1} to ${Math.min(choices.maxCount ?? 1, 10)}.`);
      const maxCount = Math.min(choices.maxCount ?? 1, 10);
      if (count < (choices.minCount ?? 1) || count > maxCount) {
        throw new AppError(400, `count must be a whole number from ${choices.minCount ?? 1} to ${maxCount}.`);
      }
      /** @type {Record<string, any>} */
      const out = { count };
      if (body.shape !== undefined && body.shape !== null && body.shape !== '') {
        try { out.shape = checkChoice(body.shape, choices.aspectRatios, 'shape'); } catch (err) { throw new AppError(400, err.message); }
      }
      if (body.size !== undefined && body.size !== null && body.size !== '') {
        try { out.size = checkChoice(body.size, choices.resolutions, 'size'); } catch (err) { throw new AppError(400, err.message); }
      }
      if (body.format !== undefined && body.format !== null && body.format !== '') {
        try { out.format = checkChoice(body.format, choices.outputFormats, 'format'); } catch (err) { throw new AppError(400, err.message); }
      }
      if (body.quality !== undefined && body.quality !== null && body.quality !== '') {
        try { out.quality = checkChoice(body.quality, choices.qualities, 'quality'); } catch (err) { throw new AppError(400, err.message); }
      }
      return { kind, model, modelId, prompt, choices: out, inputs, firstFrame: null };
    }
    // video
    if (body.count !== undefined && body.count !== null) throw new AppError(400, 'count is only for a picture. Use seconds for a video.');
    if (body.format !== undefined && body.format !== null && body.format !== '') throw new AppError(400, 'format is only for a picture.');
    if (body.quality !== undefined && body.quality !== null && body.quality !== '') throw new AppError(400, 'quality is only for a picture.');
    if (body.seconds === undefined || body.seconds === null) throw new AppError(400, 'seconds is required for a video.');
    const duration = body.seconds;
    const allowed = Array.isArray(model.supported_durations)
      ? model.supported_durations.map((value) => Number(value)).filter((value) => Number.isFinite(value) && value > 0)
      : [];
    const maxSeconds = allowed.length > 0 ? MAX_VIDEO_SECONDS : 60;
    if (!Number.isInteger(duration) || duration < 1 || duration > maxSeconds) {
      throw new AppError(400, `seconds must be a whole number from 1 to ${maxSeconds}.`);
    }
    if (allowed.length > 0 && !allowed.includes(duration)) {
      throw new AppError(400, `seconds must be one of: ${allowed.join(', ')}.`);
    }
    /** @type {Record<string, any>} */
    const out = { seconds: duration };
    if (body.shape !== undefined && body.shape !== null && body.shape !== '') {
      try { out.shape = checkChoice(body.shape, choices.aspectRatios, 'shape'); } catch (err) { throw new AppError(400, err.message); }
    }
    if (body.size !== undefined && body.size !== null && body.size !== '') {
      try { out.size = checkChoice(body.size, choices.resolutions, 'size'); } catch (err) { throw new AppError(400, err.message); }
    }
    if (body.sound !== undefined && body.sound !== null) {
      if (typeof body.sound !== 'boolean') throw new AppError(400, 'sound must be true or false.');
      if (body.sound === true && choices.generateAudio === false) {
        throw new AppError(400, 'sound is not offered by this model.');
      }
      out.sound = body.sound;
    }
    let firstFrame = null;
    if (body.firstFrame !== undefined && body.firstFrame !== null && body.firstFrame !== '') {
      if (typeof body.firstFrame !== 'string' || body.firstFrame === '') {
        throw new AppError(400, 'firstFrame must be an upload id or one of our media ids.');
      }
      this.resolvePictureInput(body.firstFrame);
      if (!choices.firstFrame) {
        throw new AppError(400, 'This model does not take a first frame. Send the picture in inputs as a reference.');
      }
      firstFrame = body.firstFrame;
    }
    if (inputObjects.length > 0) {
      if (!choices.takesPictures) throw new AppError(400, 'This model does not take pictures.');
      if (inputObjects.length > MAX_PICTURE_INPUTS) {
        throw new AppError(400, `This model takes at most ${MAX_PICTURE_INPUTS} pictures.`);
      }
    }
    if (modelNeedsPicture(model) && inputs.length === 0 && !firstFrame) throw new AppError(400, NEEDS_PICTURE_TEXT);
    return { kind, model, modelId, prompt, choices: out, inputs, firstFrame };
  },

  /**
   * Estimate a prepared or raw request. Uses fresh price when asked.
   * @param {Record<string, any>} body
   * @param {{ fresh?: boolean }} [options]
   */
  /**
   * Price one prepared request with the given model. No limits and no network.
   * @param {any} prepared
   * @param {any} priceModel
   */
  pricePrepared(prepared, priceModel) {
    const { kind, choices, inputs } = prepared;
    const priceStale = Boolean(priceModel && priceModel._priceStale);
    const inputCount = inputs.length + (prepared.firstFrame ? 1 : 0);
    let estimate;
    if (kind === 'picture') {
      estimate = estimatePicture({ model: priceModel, choices, inputCount: inputs.length });
    } else {
      estimate = estimateVideo({ model: priceModel, choices, inputCount });
    }
    return { estimate, priceStale };
  },

  /**
   * Decide the limits and the wait reason from the current spending. Uses spend(), so
   * money promised to queued and running jobs counts too.
   * @param {string} kind
   * @param {any} estimate
   * @param {boolean} priceStale
   */
  limitReason(kind, estimate, priceStale) {
    const settings = this.getSettings();
    const withinDaily = estimate.known && settings.spentToday + estimate.usd <= settings.dailyLimitUsd + 1e-9;
    const withinMonthly = estimate.known && settings.spentThisMonth + estimate.usd <= settings.monthlyLimitUsd + 1e-9;
    let reason;
    if (kind === 'video') reason = 'video';
    else if (!estimate.known) reason = 'unknownPrice';
    else if (priceStale) reason = 'stalePrice';
    else if (!withinDaily) reason = 'dailyLimit';
    else if (!withinMonthly) reason = 'monthlyLimit';
    else reason = null;
    return { settings, withinDaily, withinMonthly, reason };
  },

  async estimate(body, { fresh = false } = {}) {
    const prepared = await this.prepareRequest(body, { forJob: false });
    const { kind, model, modelId, choices, inputs } = prepared;
    let priceModel = model;
    if (fresh) {
      const freshModel = await this.findModelFresh(kind, modelId);
      if (!freshModel || !modelUsable(freshModel)) {
        const fallback = kind === 'picture' ? DEFAULT_PICTURE_MODEL : DEFAULT_VIDEO_MODEL;
        throw new AppError(400, `The ${kind} model "${modelId}" is not offered. Choose a model from the list, for example the default ${fallback}.`);
      }
      if (modelNeedsPicture(freshModel) && inputs.length === 0 && !prepared.firstFrame) {
        throw new AppError(400, NEEDS_PICTURE_TEXT);
      }
      priceModel = freshModel;
    }
    const { estimate, priceStale } = this.pricePrepared(prepared, priceModel);
    const { settings, withinDaily, withinMonthly, reason } = this.limitReason(kind, estimate, priceStale);
    return {
      kind,
      model: modelId,
      prompt: prepared.prompt,
      choices,
      inputs,
      firstFrame: prepared.firstFrame,
      estimate: { known: estimate.known, usd: estimate.known ? estimate.usd : null, text: estimate.text },
      known: estimate.known,
      estimateUsd: estimate.known ? estimate.usd : null,
      priceText: estimate.text,
      withinDailyLimit: estimate.known ? withinDaily : false,
      withinMonthlyLimit: estimate.known ? withinMonthly : false,
      priceStale,
      needsConfirm: reason !== null,
      waitReason: reason,
      spentToday: settings.spentToday,
      spentThisMonth: settings.spentThisMonth,
    };
  },

  // ---------- spending / limits ----------

  /**
   * @param {any} row
   * @returns {number}
   */
  chargedCost(row) {
    const estimate = typeof row.estimate_usd === 'number' && Number.isFinite(row.estimate_usd) ? row.estimate_usd : 0;
    const real = typeof row.real_cost_usd === 'number' && Number.isFinite(row.real_cost_usd) ? row.real_cost_usd : null;
    if (row.status === 'waiting') return 0;
    if (row.status === 'done') return real !== null ? real : estimate;
    if (row.status === 'failed') return real !== null ? real : (row.may_have_cost ? estimate : 0);
    if (row.status === 'unknown') return real !== null ? real : estimate;
    if (row.status === 'stopped') {
      if (row.may_have_cost) return real !== null ? real : estimate;
      return real !== null ? real : 0;
    }
    return estimate; // queued or running
  },

  /**
   * @param {any} row
   */
  spendTime(row) {
    const raw = row.status === 'queued' || row.status === 'running'
      ? (row.started_at ?? row.confirmed_at ?? row.created_at)
      : (row.finished_at ?? row.updated_at ?? row.created_at);
    return Date.parse(raw);
  },

  spend() {
    const rows = this.store.db.prepare(
      "SELECT * FROM media_jobs WHERE status NOT IN ('waiting')"
    ).all();
    const now = new Date();
    const today = zonedDayMonth(now, this.tz).day;
    const month = zonedDayMonth(now, this.tz).month;
    let spentToday = 0;
    let spentThisMonth = 0;
    for (const row of rows) {
      const ms = this.spendTime(row);
      if (!Number.isFinite(ms)) continue;
      const cost = this.chargedCost(row);
      if (cost <= 0) continue;
      const when = zonedDayMonth(new Date(ms), this.tz);
      if (when.month === month) spentThisMonth += cost;
      if (when.day === today) spentToday += cost;
    }
    return {
      spentToday: ceilUsd(spentToday),
      spentThisMonth: ceilUsd(spentThisMonth),
    };
  }
};
