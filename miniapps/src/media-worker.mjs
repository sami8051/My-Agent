// Media service: models, checks, key, uploads, jobs, workers, files and settings.
// SQLite schema version 4; files live in a folder `media` beside the data file.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { AppError } from './checks.mjs';
import { createOpenRouterClient, OpenRouterError, plainOpenRouterError, validateOrigin, sanitizeExternalText } from './openrouter.mjs';
import {
  MAX_PICTURE_BYTES, MAX_VIDEO_BYTES, MAX_TOTAL_BYTES, MAX_UPLOAD_BYTES,
  detectMediaType, detectMediaTypeFromFile, readFilePrefix, looksLikeSvg, isPictureType, isVideoType, safeFileName, serveMediaFile,
} from './media-files.mjs';
import {
  estimatePicture, estimateVideo, cleanModel, modelChoices, checkChoice, ceilUsd, formatUsd, megapixelsFor,
} from './media-prices.mjs';

import {
  DEFAULT_PICTURE_MODEL, DEFAULT_VIDEO_MODEL, DEFAULT_DAILY_LIMIT, DEFAULT_MONTHLY_LIMIT, WAITING_MS, UPLOAD_KEEP_MS, MAX_PROMPT_CHARS, MAX_VIDEO_SECONDS, MAX_PICTURE_CONCURRENCY, MAX_PICTURE_INPUTS, POLL_DEFAULT_MS, POLL_MAX_MS, MAX_TOOL_PICTURE_COUNT, VIDEO_RESOURCE_MAX_BYTES, PICTURE_RESPONSE_MAX_BYTES, CANCELLED, nowIso, bit, mediaDirOf, zonedDayMonth, checkInteger, checkPrompt, checkKind, checkModelId, requestHash, checkEstimateValue, sameEstimate, tooLarge, trimSentence, moneyOutcome,
} from './media-common.mjs';

/** Media service methods: mediaWorker. */
export const mediaWorkerMethods = {
  startVideo(jobId) {
    if (this.stopping) return;
    if (this.videoSignals.has(jobId)) return;
    const row = this.getJobRow(jobId);
    if (!row) return;
    if (row.status !== 'queued' && row.status !== 'running') return;
    const controller = new AbortController();
    this.videoSignals.set(jobId, controller);
    this.runVideo(jobId, controller).catch((err) => this.failVideoOrLog(jobId, err)).finally(() => {
      this.videoSignals.delete(jobId);
    });
  },

  /**
   * @param {string} id
   * @param {string} url
   */
  checkPollingUrl(id, url) {
    // checkVideoUrl is called inside client.pollVideo; this gives a plain failure sentence.
    try {
      const parsed = new URL(url);
      if (parsed.pathname.startsWith('/api/v1/videos/')) return true;
    } catch {
      // fall through
    }
    return false;
  },

  /**
   * @param {string} jobId
   * @param {AbortController} controller
   */
  async runVideo(jobId, controller) {
    let row = this.getJobRow(jobId);
    if (!row) return;
    const key = this.readKey();
    if (!key) {
      const sent = Boolean(row.remote_id || row.idempotency_key || row.download_url);
      const note = sent
        ? 'Add an OpenRouter key in settings first: the video waits for the owner to repair the key.'
        : 'Add an OpenRouter key in settings first: the video waits for a key.';
      this.updateJobNotice(jobId, { poll_paused: 'key', note });
      return;
    }
    // 1. Send with the idempotency key stored BEFORE the request.
    if (!row.remote_id) {
      const sentBefore = Boolean(row.idempotency_key);
      if (sentBefore) {
        const sentMs = row.sent_at ? Date.parse(row.sent_at) : 0;
        if (!Number.isFinite(sentMs) || Date.now() - sentMs > WAITING_MS) {
          const estimate = row.estimate_known ? row.estimate_usd : null;
          this.finishUnknownVideo(jobId, estimate);
          return;
        }
      }
      let body;
      try {
        body = this.videoBody(row);
      } catch {
        const outcome = this.videoMoney(row, { sent: sentBefore });
        this.failVideo(jobId, `An input picture could not be read. ${outcome.costText}`, outcome.realCost, outcome.mayHaveCost);
        return;
      }
      if (!sentBefore) {
        const idempotencyKey = randomUUID();
        const revision = this.store.write(() => {
          const current = this.getJobRow(jobId);
          if (!current) return { revision: this.store.revision() };
          this.updateJob(jobId, {
            status: 'running',
            started_at: current.started_at ?? nowIso(),
            idempotency_key: idempotencyKey,
            sent_at: nowIso(),
            updated_at: nowIso(),
          });
          return { revision: this.bump() };
        }).revision;
        this.emitRevision(revision);
        this.notifyJob(jobId);
        row = this.getJobRow(jobId);
      }
      try {
        const accepted = await this.client.postVideo({ key, idempotencyKey: row.idempotency_key, body });
        this.updateJobNotice(jobId, {
          remote_id: accepted.id,
          polling_url: accepted.polling_url,
          status: 'running',
          poll_started_at: nowIso(),
          next_poll_at: nowIso(),
        });
      } catch (err) {
        if (err instanceof OpenRouterError && err.aborted) return;
        const message = plainOpenRouterError(err, key);
        if (err instanceof OpenRouterError && (err.code === 'network' || err.code === 'timeout')) {
          // Same key may be sent again within 24 hours on the next start/restart.
          this.schedulePumpRetry(jobId, this.pollMs);
          return;
        }
        const clearRefusal = err instanceof OpenRouterError && err.status >= 400 && err.status < 500;
        const outcome = this.videoMoney(row, { refusal: clearRefusal });
        const sentence = `The video could not be started: ${trimSentence(message)}. ${outcome.costText}`;
        this.failVideo(jobId, sentence, outcome.realCost, outcome.mayHaveCost);
        return;
      }
      row = this.getJobRow(jobId);
      if (!row) return;
    }
    // 2. If completed and the file address is saved, download without sending again.
    if (row.download_url) {
      await this.downloadVideoFile(jobId, controller);
      return;
    }
    // 3. Poll.
    this.schedulePoll(jobId, 0);
  },

  /**
   * Last-resort handler so a rejected task can never end the service or leave a stuck job.
   * @param {string} jobId
   */
  failVideoOrLog(jobId, err) {
    try {
      const row = this.getJobRow(jobId);
      if (!row || ['done', 'failed', 'stopped', 'unknown'].includes(row.status)) return;
      const sent = Boolean(row.remote_id || row.idempotency_key || row.download_url);
      const outcome = this.videoMoney(row, { sent });
      this.failVideo(jobId, `The video job stopped because of an error. ${outcome.costText}`, outcome.realCost, outcome.mayHaveCost);
    } catch {
      // Nothing else can be done.
    }
    void err;
  },

  /**
   * Apply the one money rule to a video job.
   * @param {any} row
   * @param {{ sent?: boolean, refusal?: boolean, cost?: number | null }} [extra]
   */
  videoMoney(row, extra = {}) {
    const estimate = row && row.estimate_known && typeof row.estimate_usd === 'number' ? row.estimate_usd : null;
    return moneyOutcome({
      sent: extra.sent ?? true,
      refusal: extra.refusal === true,
      cost: extra.cost ?? null,
      estimate,
    });
  },

  /**
   * @param {any} row
   */
  videoBody(row) {
    const choices = JSON.parse(row.choices || '{}');
    /** @type {Record<string, any>} */
    const body = {
      model: row.model,
      prompt: row.prompt,
      duration: choices.seconds,
    };
    if (choices.size !== undefined) body.resolution = choices.size;
    if (choices.shape !== undefined) body.aspect_ratio = choices.shape;
    if (choices.sound !== undefined) body.generate_audio = choices.sound;
    const inputs = JSON.parse(row.inputs || '[]');
    if (row.first_frame) {
      body.frame_images = [{
        type: 'image_url',
        image_url: { url: this.loadInputDataUrls([row.first_frame])[0] },
        frame_type: 'first_frame',
      }];
    }
    if (inputs.length > 0) {
      body.input_references = this.loadInputDataUrls(inputs).map((url) => ({ type: 'image_url', image_url: { url } }));
    }
    return body;
  },

  /**
   * @param {string} jobId
   * @param {number} delayMs
   */
  schedulePoll(jobId, delayMs) {
    if (this.stopping) return;
    const existing = this.pollTimers.get(jobId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.pollTimers.delete(jobId);
      if (this.stopping) return;
      this.pollVideoOnce(jobId).catch(() => { /* handled inside */ });
    }, Math.max(0, delayMs));
    timer.unref?.();
    this.pollTimers.set(jobId, timer);
  },

  schedulePumpRetry(jobId, delayMs) {
    if (this.stopping) return;
    const existing = this.pollTimers.get(jobId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.pollTimers.delete(jobId);
      if (this.stopping) return;
      this.startVideo(jobId);
    }, Math.max(10, delayMs));
    timer.unref?.();
    this.pollTimers.set(jobId, timer);
  },

  /**
   * @param {string} jobId
   * @param {Record<string, any>} fields
   */
  failVideo(jobId, failure, realCost, mayHaveCost) {
    const row = this.getJobRow(jobId);
    if (!row || ['done', 'failed', 'stopped', 'unknown'].includes(row.status)) return;
    this.updateJobNotice(jobId, {
      status: 'failed',
      failure,
      real_cost_usd: realCost,
      may_have_cost: mayHaveCost ? 1 : 0,
      finished_at: nowIso(),
    });
  },

  /**
   * @param {string} jobId
   * @param {number | null} estimate
   */
  finishUnknownVideo(jobId, estimate) {
    const outcome = moneyOutcome({ sent: true, estimate });
    const sentence = `The video was sent more than 24 hours ago without an answer, so it is unknown whether it was made. ${outcome.costText}`;
    this.updateJobNotice(jobId, {
      status: 'unknown',
      failure: sentence,
      real_cost_usd: outcome.realCost,
      may_have_cost: outcome.mayHaveCost ? 1 : 0,
      finished_at: nowIso(),
    });
  },

  /**
   * @param {string} jobId
   */
  async pollVideoOnce(jobId) {
    if (this.stopping) return;
    const row = this.getJobRow(jobId);
    if (!row) return;
    if (row.status !== 'running' || !row.polling_url) return;
    if (row.poll_paused === 'key') return;
    const startedMs = row.poll_started_at ? Date.parse(row.poll_started_at) : Date.now();
    if (Date.now() - startedMs > this.pollMaxMs) {
      const limitText = this.pollMaxMs >= 60000
        ? `${Math.max(1, Math.round(this.pollMaxMs / 60000))} minutes`
        : `${Math.max(1, Math.round(this.pollMaxMs / 1000))} seconds`;
      const outcome = this.videoMoney(row, { cost: row.real_cost_usd ?? null });
      const sentence = `The maker did not finish in ${limitText}. ${outcome.costText}`;
      this.failVideo(jobId, sentence, outcome.realCost, outcome.mayHaveCost);
      return;
    }
    const key = this.readKey();
    if (!key) {
      this.updateJobNotice(jobId, { poll_paused: 'key', note: 'Add an OpenRouter key in settings first: the video waits for the owner to repair the key.' });
      return;
    }
    let poll;
    try {
      poll = await this.client.pollVideo({ key, url: row.polling_url });
    } catch (err) {
      if (err instanceof OpenRouterError && err.aborted) return;
      if (err instanceof OpenRouterError && (err.status === 401 || err.status === 402)) {
        const message = plainOpenRouterError(err, key);
        this.updateJobNotice(jobId, { poll_paused: 'key', failure: null, note: `${message} The job waits for the owner to repair the key.` });
        return;
      }
      if (err instanceof OpenRouterError && err.status === 429) {
        const attempts = (row.poll_429_count ?? 0) + 1;
        const base = row.poll_delay_ms && row.poll_delay_ms > this.pollMs ? row.poll_delay_ms : this.pollMs;
        const delay = err.retryAfterMs !== null ? Math.max(this.pollMs, err.retryAfterMs) : Math.min(this.pollMaxMs, Math.max(this.pollMs * 2, base * 2));
        this.updateJobSilent(jobId, { poll_429_count: attempts, poll_delay_ms: delay, next_poll_at: new Date(Date.now() + delay).toISOString() });
        this.schedulePoll(jobId, delay);
        return;
      }
      const message = plainOpenRouterError(err, key);
      const outcome = this.videoMoney(row, { cost: row.real_cost_usd ?? null });
      const sentence = `The video poll failed: ${message} ${outcome.costText}`;
      this.failVideo(jobId, sentence, outcome.realCost, outcome.mayHaveCost);
      return;
    }
    if (this.stopping) return;
    const status = typeof poll.status === 'string' ? poll.status : '';
    const usageCost = poll.usage && typeof poll.usage.cost === 'number' && Number.isFinite(poll.usage.cost) ? poll.usage.cost : null;
    if (status === 'pending' || status === 'in_progress' || status === 'queued') {
      const progress = typeof poll.progress === 'number' && Number.isFinite(poll.progress) ? poll.progress : null;
      if (progress !== null) this.updateJobSilent(jobId, { progress });
      const delay = this.pollMs;
      this.updateJobSilent(jobId, { next_poll_at: new Date(Date.now() + delay).toISOString(), poll_429_count: 0, poll_delay_ms: null });
      this.schedulePoll(jobId, delay);
      return;
    }
    if (status === 'completed') {
      const urls = Array.isArray(poll.unsigned_urls) ? poll.unsigned_urls.filter((u) => typeof u === 'string') : [];
      const outcome = this.videoMoney(row, { cost: usageCost });
      if (urls.length === 0) {
        const sentence = `The video finished but the maker gave no file address. ${outcome.costText}`;
        this.failVideo(jobId, sentence, outcome.realCost, outcome.mayHaveCost);
        return;
      }
      this.updateJobNotice(jobId, {
        download_url: urls[0],
        real_cost_usd: outcome.realCost,
        may_have_cost: outcome.mayHaveCost ? 1 : 0,
        note: outcome.mayHaveCost ? `The maker did not report the cost. ${outcome.costText}` : null,
        progress: 100,
        next_poll_at: null,
        poll_429_count: 0,
        poll_delay_ms: null,
        download_attempts: 0,
        download_retry_started_at: null,
        download_next_at: null,
      });
      const controller = this.videoSignals.get(jobId) ?? new AbortController();
      await this.downloadVideoFile(jobId, controller);
      return;
    }
    if (status === 'failed' || status === 'cancelled' || status === 'expired') {
      const rawMessage = poll.error && typeof poll.error === 'object' && typeof poll.error.message === 'string'
        ? trimSentence(sanitizeExternalText(poll.error.message, key))
        : '';
      const reason = status === 'cancelled'
        ? 'The maker cancelled the video.'
        : status === 'expired'
          ? 'The video expired at the maker.'
          : `The maker failed the video${rawMessage ? `: ${rawMessage}` : ''}.`;
      const outcome = this.videoMoney(row, { cost: usageCost });
      const sentence = `${reason} ${outcome.costText}`;
      this.failVideo(jobId, sentence, outcome.realCost, outcome.mayHaveCost);
      return;
    }
    const outcome = this.videoMoney(row, { cost: usageCost });
    const sentence = `The video poll gave an unknown status. ${outcome.costText}`;
    this.failVideo(jobId, sentence, outcome.realCost, outcome.mayHaveCost);
  },

  /**
   * @param {string} jobId
   * @param {number} delayMs
   */
  scheduleDownloadRetry(jobId, delayMs) {
    if (this.stopping) return;
    const existing = this.pollTimers.get(jobId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.pollTimers.delete(jobId);
      if (this.stopping) return;
      this.startVideo(jobId);
    }, Math.max(10, delayMs));
    timer.unref?.();
    this.pollTimers.set(jobId, timer);
  },

  /**
   * A paid video whose file could not be loaded ends with a clear paid sentence and keeps the file address for Try again.
   * @param {string} jobId
   * @param {any} row
   * @param {string} sentence
   */
  finishPaidDownloadFailure(jobId, row, sentence) {
    const outcome = this.videoMoney(row, { cost: row.real_cost_usd ?? null });
    const failure = `${sentence} ${outcome.costText} Try again to load it without a new order.`;
    this.failVideo(jobId, failure, outcome.realCost, outcome.mayHaveCost);
  },

  /**
   * @param {string} jobId
   * @param {AbortController} controller
   */
  async downloadVideoFile(jobId, controller) {
    if (this.stopping) return;
    const row = this.getJobRow(jobId);
    if (!row || !row.download_url) return;
    // A finished file for this job is never downloaded and stored a second time after a crash.
    const existing = this.store.db.prepare(
      "SELECT * FROM media_files WHERE job_id = ? AND kind = 'video' ORDER BY created_at ASC, rowid ASC"
    ).get(jobId);
    if (existing) {
      const storedPath = this.filePath(existing.id);
      let valid = false;
      try {
        const stat = fs.statSync(storedPath);
        if (stat.size === existing.size && stat.size > 0 && stat.size <= this.maxVideoBytes) {
          const type = detectMediaTypeFromFile(storedPath);
          valid = type !== null && isVideoType(type);
        }
      } catch {
        valid = false;
      }
      if (valid) {
        const outcome = this.videoMoney(row, { cost: row.real_cost_usd ?? null });
        const notes = [];
        if (outcome.mayHaveCost) notes.push(`The maker did not report the exact cost. ${outcome.costText}`);
        this.updateJobNotice(jobId, {
          status: 'done',
          real_cost_usd: outcome.realCost,
          may_have_cost: outcome.mayHaveCost ? 1 : 0,
          progress: 100,
          failure: null,
          note: notes.length > 0 ? notes.join(' ') : null,
          download_url: null,
          download_attempts: 0,
          download_retry_started_at: null,
          download_next_at: null,
          poll_paused: null,
          finished_at: nowIso(),
        });
        return;
      }
      try { fs.unlinkSync(storedPath); } catch { /* already gone */ }
      const revision = this.store.write(() => {
        this.store.db.prepare('DELETE FROM media_files WHERE id = ?').run(existing.id);
        return { revision: this.bump() };
      }).revision;
      this.emitRevision(revision);
    }
    if (row.download_next_at) {
      const nextMs = Date.parse(row.download_next_at);
      if (Number.isFinite(nextMs) && nextMs > Date.now()) {
        this.scheduleDownloadRetry(jobId, nextMs - Date.now());
        return;
      }
    }
    const key = this.readKey();
    if (!key) {
      this.updateJobNotice(jobId, { poll_paused: 'key', note: 'Add an OpenRouter key in settings first: the video waits for the owner to repair the key.' });
      return;
    }
    const fileId = randomUUID();
    let tempPath = this.internalTempPath(fileId);
    this.activeTempPaths.add(tempPath);
    try {
      try {
        await this.client.downloadVideo({
          key,
          url: row.download_url,
          destPath: tempPath,
          maxBytes: this.maxVideoBytes,
        });
      } catch (err) {
        if (err instanceof OpenRouterError && err.aborted) return;
        try { fs.unlinkSync(tempPath); } catch { /* already gone */ }
        const message = plainOpenRouterError(err, key);
        if (err instanceof OpenRouterError && (err.status === 401 || err.status === 402 || err.status === 403)) {
          this.updateJobNotice(jobId, {
            poll_paused: 'key',
            failure: null,
            note: `${message} The job waits for the owner to repair the key.`,
          });
          return;
        }
        const transient = err instanceof OpenRouterError && (
          err.status === 429
          || err.status >= 500
          || (err.status === 0 && (err.code === 'network' || err.code === 'timeout'))
        );
        if (transient) {
          const retryWindow = this.downloadRetryMs;
          const startedAt = row.download_retry_started_at || nowIso();
          const startedMs = Date.parse(startedAt);
          const attempts = (row.download_attempts ?? 0) + 1;
          const deadline = Number.isFinite(startedMs) ? startedMs + retryWindow : Date.now() + retryWindow;
          if (Date.now() >= deadline) {
            this.finishPaidDownloadFailure(jobId, row, `The video was paid for, but the video file could not be loaded: ${trimSentence(message)}.`);
            return;
          }
          const base = Math.max(this.pollMs, 100);
          let delay = Math.min(retryWindow, base * (2 ** Math.min(attempts, 10)));
          if (err.retryAfterMs !== null && err.retryAfterMs > delay) delay = Math.min(retryWindow, err.retryAfterMs);
          const remaining = Math.max(10, deadline - Date.now());
          if (delay > remaining) delay = remaining;
          this.updateJobNotice(jobId, {
            poll_paused: null,
            failure: null,
            note: `The video file could not be loaded yet. It is tried again. ${trimSentence(message)}.`,
            download_attempts: attempts,
            download_retry_started_at: startedAt,
            download_next_at: new Date(Date.now() + delay).toISOString(),
          });
          this.scheduleDownloadRetry(jobId, delay);
          return;
        }
        this.finishPaidDownloadFailure(jobId, row, `The video was paid for, but the video file could not be loaded: ${trimSentence(message)}.`);
        return;
      }
      try {
        const type = detectMediaTypeFromFile(tempPath);
        if (type === null || !isVideoType(type)) {
          const prefix = readFilePrefix(tempPath, 64);
          if (looksLikeSvg(prefix)) throw new Error('The video file was an SVG. SVG is not allowed.');
          throw new Error('The video file was not an MP4 or WebM video.');
        }
        const stored = await this.addFinishedFile({ id: fileId, jobId, kind: 'video', type, tempPath, prompt: row.prompt });
        const outcome = this.videoMoney(row, { cost: row.real_cost_usd ?? null });
        const notes = [];
        if (outcome.mayHaveCost) notes.push(`The maker did not report the exact cost. ${outcome.costText}`);
        if (stored.warning) notes.push(stored.warning);
        this.updateJobNotice(jobId, {
          status: 'done',
          real_cost_usd: outcome.realCost,
          may_have_cost: outcome.mayHaveCost ? 1 : 0,
          progress: 100,
          failure: null,
          note: notes.length > 0 ? notes.join(' ') : null,
          download_url: null,
          download_attempts: 0,
          download_retry_started_at: null,
          download_next_at: null,
          poll_paused: null,
          finished_at: nowIso(),
        });
      } catch (err) {
        try { fs.unlinkSync(tempPath); } catch { /* already gone */ }
        const rawMessage = err instanceof Error ? err.message : 'The video file was not a video.';
        const message = sanitizeExternalText(rawMessage, key);
        this.finishPaidDownloadFailure(jobId, row, `The video was paid for, but the video file could not be loaded: ${trimSentence(message)}.`);
      }
    } finally {
      this.activeTempPaths.delete(tempPath);
    }
  },

  resumePausedVideoJobs() {
    if (this.stopping) return;
    const rows = this.store.db.prepare("SELECT id FROM media_jobs WHERE kind = 'video' AND status IN ('queued', 'running') AND poll_paused = 'key'").all();
    for (const row of rows) {
      const full = this.getJobRow(row.id);
      if (!full) continue;
      this.updateJobNotice(row.id, { poll_paused: null, note: null });
      this.startVideo(row.id);
    }
  },

  // ---------- recovery ----------

  async recover() {
    // Picture parts that were sending when the process ended are unknown and are never sent again.
    const pictures = this.store.db.prepare("SELECT * FROM media_jobs WHERE kind = 'picture' AND status IN ('queued', 'running')").all();
    for (const row of pictures) {
      let parts;
      try { parts = JSON.parse(row.parts || '[]'); } catch { parts = []; }
      if (!Array.isArray(parts)) parts = [];
      let changed = false;
      for (const part of parts) {
        if (part.state === 'sending') {
          part.state = 'unknown';
          part.error = 'The service stopped after sending, so the picture may have been made.';
          changed = true;
        }
      }
      if (changed) {
        const pending = parts.some((/** @type {any} */ one) => one.state === 'pending');
        if (pending) {
          const revision = this.store.write(() => {
            this.updateJob(row.id, { parts: JSON.stringify(parts), updated_at: nowIso() });
            return { revision: this.bump() };
          }).revision;
          this.emitRevision(revision);
        } else {
          this.finalizePictureParts(row, parts);
        }
      }
    }
    // Continue queued/running pictures with pending parts.
    this.pumpPictures();

    // Videos: continue from the saved point without a second paid job.
    const videos = this.store.db.prepare("SELECT id FROM media_jobs WHERE kind = 'video' AND status IN ('queued', 'running')").all();
    for (const row of videos) {
      this.startVideo(row.id);
    }
  }
};
