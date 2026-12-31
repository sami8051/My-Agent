// Media service: the class and its constructor. Methods live in media-setup.mjs, media-jobs.mjs and media-worker.mjs.

import {
  DEFAULT_PICTURE_MODEL, DEFAULT_VIDEO_MODEL, DEFAULT_DAILY_LIMIT, DEFAULT_MONTHLY_LIMIT, WAITING_MS, UPLOAD_KEEP_MS, MAX_PROMPT_CHARS, MAX_PICTURE_CONCURRENCY, MAX_PICTURE_INPUTS, POLL_DEFAULT_MS, POLL_MAX_MS, MAX_TOOL_PICTURE_COUNT, VIDEO_RESOURCE_MAX_BYTES, PICTURE_RESPONSE_MAX_BYTES, CANCELLED, nowIso, bit, mediaDirOf, zonedDayMonth, checkInteger, checkPrompt, checkKind, checkModelId, requestHash, checkEstimateValue, sameEstimate, tooLarge,
} from './media-common.mjs';
import { mediaSetupMethods } from './media-setup.mjs';
import { mediaJobsMethods } from './media-jobs.mjs';
import { mediaPictureMethods } from './media-picture.mjs';
import { mediaWorkerMethods } from './media-worker.mjs';
import { StudioService } from './studio.mjs';

export { zonedDayMonth } from './media-common.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppError } from './checks.mjs';
import { createOpenRouterClient, validateOrigin, LIMITS } from './openrouter.mjs';
import { MAX_PICTURE_BYTES, MAX_VIDEO_BYTES, MAX_TOTAL_BYTES, MAX_UPLOAD_BYTES } from './media-files.mjs';

export class MediaService {
  constructor({ store, settings, dataFile, signal }) {
    this.store = store;
    this.settings = settings;
    this.dataFile = dataFile;
    this.mediaDir = mediaDirOf(dataFile);
    this.keyFile = path.join(path.dirname(dataFile), 'openrouter.key');
    this.origin = validateOrigin(settings.openrouterOrigin);
    this.tz = settings.tz || 'Europe/London';
    this.pollMs = settings.mediaPollMs ?? POLL_DEFAULT_MS;
    this.pollMaxMs = settings.mediaPollMaxMs ?? POLL_MAX_MS;
    this.downloadRetryMs = settings.mediaDownloadRetryMs ?? 24 * 60 * 60 * 1000;
    this.maxPictureBytes = settings.mediaPictureMaxBytes ?? MAX_PICTURE_BYTES;
    this.maxVideoBytes = settings.mediaVideoMaxBytes ?? MAX_VIDEO_BYTES;
    this.maxTotalBytes = settings.mediaTotalMaxBytes ?? MAX_TOTAL_BYTES;
    this.maxUploadBytes = settings.mediaUploadMaxBytes ?? MAX_UPLOAD_BYTES;
    this.publicUrl = settings.publicUrl ?? null;
    this.connectTtlMs = settings.mediaConnectTtlMs ?? 10 * 60 * 1000;
    this.connectTimeoutMs = settings.mediaConnectTimeoutMs ?? LIMITS.keyMs;
    /** @type {Map<string, { verifier: string, expiresAtMs: number }>} */
    this.connectStates = new Map();
    this.keyGeneration = 0;
    this.signal = signal;
    this.client = createOpenRouterClient({ origin: this.origin, signal, listTtlMs: settings.mediaListTtlMs ?? 6 * 60 * 60 * 1000 });
    this.stopping = false;
    this.pictureSignals = new Map();
    this.videoSignals = new Map();
    this.pollTimers = new Map();
    this.activeTempPaths = new Set();
    this.activePictures = 0;
    this.pumping = false;
    /** @type {Set<(id: string) => void>} */
    this.jobListeners = new Set();
    /** @type {Set<() => void>} */
    this.anyListeners = new Set();
    this.started = false;
    this.studio = new StudioService(this, {
      image: settings.studioImage,
      runner: settings.studioRunner,
      workRoot: settings.studioWorkRoot,
      dockerPath: settings.studioDockerPath,
    });
  }

  // ---------- lifecycle ----------

  async start() {
    if (this.started) return;
    this.started = true;
    this.cleanupKeyTempFiles();
    fs.mkdirSync(this.mediaDir, { recursive: true });
    this.cleanupTempFiles({ force: true });
    this.sweepOrphanFiles();
    this.expireWaiting();
    this.cleanupUploads();
    await this.recover();
  }

  sweepOrphanFiles() {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    let entries;
    try {
      entries = fs.readdirSync(this.mediaDir);
    } catch {
      return;
    }
    const named = new Set();
    for (const row of this.store.db.prepare('SELECT id FROM media_files UNION SELECT id FROM media_uploads').all()) {
      named.add(row.id);
    }
    for (const entry of entries) {
      if (!uuid.test(entry) || named.has(entry)) continue;
      const full = path.join(this.mediaDir, entry);
      try {
        if (fs.statSync(full).mtimeMs > cutoff) continue;
        fs.unlinkSync(full);
      } catch {
        // Already gone or not a file.
      }
    }
  }

  cleanupKeyTempFiles() {
    const dir = path.dirname(this.keyFile);
    const prefix = `${path.basename(this.keyFile)}.tmp-`;
    try {
      for (const entry of fs.readdirSync(dir)) {
        if (!entry.startsWith(prefix)) continue;
        try { fs.unlinkSync(path.join(dir, entry)); } catch { /* ignore */ }
      }
    } catch {
      // The folder may not exist yet.
    }
  }

  close() {
    this.stopping = true;
    this.studio.close();
    this.connectStates.clear();
    for (const timer of this.pollTimers.values()) clearTimeout(timer);
    this.pollTimers.clear();
    for (const controller of this.pictureSignals.values()) {
      try { controller.abort(); } catch { /* already gone */ }
    }
    for (const controller of this.videoSignals.values()) {
      try { controller.abort(); } catch { /* already gone */ }
    }
    this.pictureSignals.clear();
    this.videoSignals.clear();
  }

  cleanupTempFiles({ force = false } = {}) {
    const cutoff = Date.now() - LIMITS.videoFileMs;
    try {
      for (const entry of fs.readdirSync(this.mediaDir)) {
        if (!entry.includes('.tmp-')) continue;
        const full = path.join(this.mediaDir, entry);
        if (this.activeTempPaths.has(full)) continue;
        if (!force) {
          try {
            if (fs.statSync(full).mtimeMs > cutoff) continue;
          } catch {
            continue;
          }
        }
        try { fs.unlinkSync(full); } catch { /* ignore */ }
      }
    } catch {
      // The folder may not exist yet.
    }
  }

  onJobChange(listener) {
    this.jobListeners.add(listener);
    return () => this.jobListeners.delete(listener);
  }

  notifyJob(id) {
    for (const listener of [...this.jobListeners]) {
      try { listener(id); } catch { /* ignore */ }
    }
  }

  bump() {
    this.store.bump();
    return this.store.revision();
  }

  emitRevision(revision) {
    this.store.notify(revision);
  }

  updateRevisionWithBump(fn) {
    return this.store.write(fn);
  }

  // ---------- path helpers ----------

  /**
   * @param {string} id
   */
  filePath(id) {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) throw new AppError(404, 'File not found.');
    const target = path.join(this.mediaDir, id);
    const resolved = path.resolve(target);
    if (!resolved.startsWith(path.resolve(this.mediaDir) + path.sep)) throw new AppError(404, 'File not found.');
    return resolved;
  }

  /**
   * Write bytes under a temporary name and rename it. No path comes from outside.
   * @param {string} id
   * @param {Buffer} bytes
   */
  writeInternalFile(id, bytes) {
    fs.mkdirSync(this.mediaDir, { recursive: true });
    const target = this.filePath(id);
    const temp = path.join(this.mediaDir, `${id}.tmp-${randomUUID()}`);
    fs.writeFileSync(temp, bytes);
    fs.renameSync(temp, target);
  }

  /**
   * @param {string} id
   */
  internalTempPath(id) {
    return path.join(this.mediaDir, `${id}.tmp-${randomUUID()}`);
  }
}

Object.assign(MediaService.prototype, mediaSetupMethods, mediaJobsMethods, mediaPictureMethods, mediaWorkerMethods);
