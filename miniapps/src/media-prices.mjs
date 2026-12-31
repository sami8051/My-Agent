// Prices, estimates and model cleaning for pictures and videos.

import { isPictureType, isVideoType } from './media-files.mjs';
import { sanitizeExternalText } from './openrouter.mjs';

/**
 * @param {number} value
 */
export function ceilUsd(value) {
  return Math.ceil(value * 1e6 - 1e-9) / 1e6;
}

/**
 * Format a USD number with at least two decimals, at most four.
 * @param {number} value
 */
export function formatUsd(value) {
  const rounded = Math.ceil(value * 10000 - 1e-9) / 10000;
  let text = rounded.toFixed(4).replace(/0+$/, '');
  const dot = text.indexOf('.');
  if (dot === -1) return `${text}.00`;
  if (text.length - dot - 1 < 2) return text.padEnd(dot + 3, '0');
  return text;
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function numberOrNull(value) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function textOf(value) {
  if (value === undefined || value === null) return '';
  return String(value);
}

/**
 * One cleaned list of texts from outside: the key, key-like tokens and control
 * characters are removed and each entry is at most 200 characters.
 * @param {unknown[] | null | undefined} list
 * @returns {string[]}
 */
function cleanExternalList(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const value of list) {
    const text = sanitizeExternalText(textOf(value)).trim();
    if (text !== '') out.push(text);
  }
  return out;
}

/**
 * @param {any} model
 * @param {string} key
 */
function supportedValues(model, key) {
  const params = model && model.supported_parameters && typeof model.supported_parameters === 'object'
    ? model.supported_parameters : {};
  const entry = params[key];
  if (!entry || typeof entry !== 'object') return [];
  if (entry.type === 'enum' && Array.isArray(entry.values)) return entry.values;
  if (Array.isArray(entry.values)) return entry.values;
  return [];
}

/**
 * @param {any} model
 * @param {string} key
 */
function supportedRange(model, key) {
  const params = model && model.supported_parameters && typeof model.supported_parameters === 'object'
    ? model.supported_parameters : {};
  const entry = params[key];
  if (!entry || typeof entry !== 'object' || entry.type !== 'range') return null;
  return { min: numberOrNull(entry.min), max: numberOrNull(entry.max) };
}

/**
 * @param {any} model
 * @returns {string[]}
 */
function pictureResolutions(model) {
  return cleanExternalList(supportedValues(model, 'resolution'));
}

/** Plain sentence when a model that needs a picture is asked for without one. */
export const NEEDS_PICTURE_TEXT = 'This model needs a picture to start from. Add a picture or choose another model.';

/**
 * Required input kinds from required_input_modalities. Null when the field is missing or not a list (as today).
 * @param {any} model
 * @returns {string[] | null}
 */
export function requiredInputModalities(model) {
  if (!model || typeof model !== 'object' || !Object.hasOwn(model, 'required_input_modalities')) return null;
  const raw = model.required_input_modalities;
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const item of raw) {
    if (typeof item === 'string') {
      const kind = item.trim().toLowerCase();
      if (kind !== '') out.push(kind);
    } else if (item && typeof item.type === 'string') {
      const kind = item.type.trim().toLowerCase();
      if (kind !== '') out.push(kind);
    } else {
      out.push('unknown');
    }
  }
  return out;
}

/**
 * True when the model requires an input picture. Missing field means false.
 * @param {any} model
 */
export function modelNeedsPicture(model) {
  const required = requiredInputModalities(model);
  return required !== null && required.includes('image');
}

/**
 * False when the model requires an input kind we cannot send (video, audio, or anything else besides text and image).
 * Missing field means true (as today).
 * @param {any} model
 */
export function modelUsable(model) {
  const required = requiredInputModalities(model);
  if (required === null) return true;
  return required.every((kind) => kind === 'text' || kind === 'image');
}

/**
 * Megapixels for a size choice, rather too high when unclear.
 * @param {string | undefined | null} resolution
 * @param {string[]} offered
 */
export function megapixelsFor(resolution, offered) {
  const parseOne = (/** @type {string} */ value) => {
    const text = value.trim().toLowerCase();
    const wxh = /^(\d+)\s*[x×*]\s*(\d+)$/.exec(text);
    if (wxh) return (Number(wxh[1]) * Number(wxh[2])) / 1e6;
    const k = /^(\d+(?:\.\d+)?)\s*k$/.exec(text);
    if (k) return Number(k[1]) * Number(k[1]);
    const num = Number(text);
    if (Number.isFinite(num) && num > 0) return num;
    return null;
  };
  if (typeof resolution === 'string' && resolution.trim() !== '') {
    const one = parseOne(resolution);
    if (one !== null) return one;
  }
  let best = 0;
  for (const value of offered) {
    const one = parseOne(value);
    if (one !== null && one > best) best = one;
  }
  return best > 0 ? best : 16;
}

/**
 * @param {any} entry
 * @param {{ size?: string, quality?: string }} choices
 */
function variantMatches(entry, choices) {
  if (!entry || typeof entry.variant !== 'string' || entry.variant.trim() === '') return true;
  const variant = entry.variant.trim().toLowerCase().replace(/\s+/g, '_');
  const size = typeof choices.size === 'string' ? choices.size.trim().toLowerCase().replace(/\s+/g, '_') : '';
  const quality = typeof choices.quality === 'string' ? choices.quality.trim().toLowerCase().replace(/\s+/g, '_') : '';
  if (size === '' && quality === '') return true;
  const candidates = [];
  if (size !== '') candidates.push(size);
  if (quality !== '') candidates.push(quality);
  if (size !== '' && quality !== '') {
    candidates.push(`${quality}_${size}`, `${size}_${quality}`);
  }
  if (candidates.includes(variant)) return true;
  if (size !== '' && variant.includes(size) && (quality === '' || variant.includes(quality))) return true;
  if (quality !== '' && variant === quality) return true;
  return false;
}

/**
 * Price one picture model request (one picture and its input pictures).
 * @param {{ model: any, choices: Record<string, any>, inputCount: number, endpoints?: any[] | null }} options
 */
export function estimatePicture({ model, choices, inputCount, endpoints = null }) {
  const unknown = { known: false, usd: null, perPicture: null, text: 'price unknown: the owner confirms on the phone' };
  let list = endpoints;
  if (!Array.isArray(list)) {
    if (model && Array.isArray(model._endpoints)) list = model._endpoints;
    else if (model && model.endpoints && typeof model.endpoints === 'object' && Array.isArray(model.endpoints.endpoints)) list = model.endpoints.endpoints;
    else list = null;
  }
  if (!Array.isArray(list) || list.length === 0) return unknown;
  const offered = pictureResolutions(model);
  const requestedSize = typeof choices.size === 'string' ? choices.size : '';
  const requestedQuality = typeof choices.quality === 'string' ? choices.quality : '';
  let dearest = -1;
  for (const endpoint of list) {
    const pricing = endpoint && Array.isArray(endpoint.pricing) ? endpoint.pricing : null;
    if (!pricing || pricing.length === 0) return unknown;
    const outputEntries = pricing.filter((entry) => entry && entry.billable === 'output_image');
    if (outputEntries.length === 0) return unknown;
    const hasVariants = outputEntries.some((entry) => typeof entry.variant === 'string' && entry.variant.trim() !== '');
    let outputCandidates = outputEntries;
    if (hasVariants && (requestedSize !== '' || requestedQuality !== '')) {
      const matched = outputEntries.filter((entry) => variantMatches(entry, choices));
      if (matched.length > 0) outputCandidates = matched;
    }
    /** @type {number | null} */
    let outputCost = null;
    for (const entry of outputCandidates) {
      const cost = numberOrNull(entry.cost_usd);
      if (entry.unit === 'token' || !['image', 'megapixel'].includes(entry.unit)) return unknown;
      if (cost === null) return unknown;
      let one;
      if (entry.unit === 'image') one = cost;
      else {
        const mp = megapixelsFor(requestedSize === '' ? null : requestedSize, offered);
        one = cost * mp;
      }
      if (outputCost === null || one > outputCost) outputCost = one;
    }
    if (outputCost === null) return unknown;
    let inputCost = 0;
    if (inputCount > 0) {
      const inputEntries = pricing.filter((entry) => entry && (entry.billable === 'input_image' || entry.billable === 'input_reference'));
      // No input entry: OpenRouter bills only the output, so the price is the output price.
      // An input entry that exists but cannot be read stays unknown.
      if (inputEntries.length > 0) {
        let dearestInput = -1;
        for (const entry of inputEntries) {
          if (entry.unit === 'token' || !['image', 'megapixel'].includes(entry.unit)) return unknown;
          const cost = numberOrNull(entry.cost_usd);
          if (cost === null) return unknown;
          const one = entry.unit === 'image' ? cost : cost * megapixelsFor(requestedSize === '' ? null : requestedSize, offered);
          if (one > dearestInput) dearestInput = one;
        }
        if (dearestInput < 0) return unknown;
        inputCost = dearestInput * inputCount;
      }
    }
    const textEntries = pricing.filter((entry) => entry && entry.billable === 'input_text');
    let textCost = 0;
    for (const entry of textEntries) {
      if (entry.unit === 'token' || !['request'].includes(entry.unit)) return unknown;
      const cost = numberOrNull(entry.cost_usd);
      if (cost === null) return unknown;
      if (cost > textCost) textCost = cost;
    }
    for (const entry of pricing) {
      if (!entry || typeof entry !== 'object') return unknown;
      const billable = textOf(entry.billable);
      if (billable === 'input_font') continue;
      if (!['output_image', 'input_image', 'input_reference', 'input_text'].includes(billable)) return unknown;
    }
    const perRequest = outputCost + inputCost + textCost;
    if (dearest < 0 || perRequest > dearest) dearest = perRequest;
  }
  if (dearest < 0) return unknown;
  const count = Number.isInteger(choices.count) && choices.count > 0 ? choices.count : 1;
  const total = ceilUsd(dearest * count);
  const perPicture = ceilUsd(dearest);
  const text = count === 1
    ? `about ${formatUsd(total)} USD a picture`
    : `${count} pictures: about ${formatUsd(total)} USD`;
  return { known: true, usd: total, perPicture, text };
}

/**
 * @param {string} name
 * @param {string} valueText
 */
function parseSkuValue(name, valueText) {
  const raw = String(valueText ?? '').trim();
  if (raw === '') return null;
  const cleaned = raw.replace(/[$,\s]/g, '');
  const number = Number(cleaned);
  if (!Number.isFinite(number) || number < 0) return null;
  return name.toLowerCase().includes('cents') ? number / 100 : number;
}

/**
 * Price a video request, seconds times the dearest price that can apply.
 * @param {{ model: any, choices: Record<string, any>, inputCount?: number }} options
 */
export function estimateVideo({ model, choices, inputCount = 0 }) {
  const unknown = { known: false, usd: null, perSecond: null, text: 'price unknown: the owner confirms on the phone' };
  const skus = model && model.pricing_skus && typeof model.pricing_skus === 'object' ? model.pricing_skus : null;
  if (!skus || Array.isArray(skus)) return unknown;
  const entries = Object.entries(skus);
  if (entries.length === 0) return unknown;
  const seconds = Number.isInteger(choices.seconds) && choices.seconds > 0 ? choices.seconds : null;
  if (seconds === null) return unknown;
  const resolution = typeof choices.size === 'string' && choices.size.trim() !== '' ? choices.size.trim().toLowerCase() : '';
  const sound = typeof choices.sound === 'boolean' ? choices.sound : null;
  let dearest = -1;
  for (const [name, value] of entries) {
    const lower = name.toLowerCase();
    if (lower.includes('token')) return unknown;
    const resMatch = /(\d{3,4}p|\d+k)/.exec(lower);
    if (resMatch && resolution !== '' && resMatch[1] !== resolution) continue;
    const hasAudio = /(audio|sound)/.test(lower) && !/(no_audio|no_sound|silent|mute)/.test(lower);
    const noAudio = /(no_audio|no_sound|silent|mute)/.test(lower);
    if (sound === true && noAudio) continue;
    if (sound === false && hasAudio) continue;
    const needsInput = /(input_reference|reference|image_to_video|i2v|frame_image)/.test(lower);
    if (needsInput && inputCount === 0) continue;
    if (/no_input/.test(lower) && inputCount > 0) continue;
    const perSecond = parseSkuValue(name, value);
    if (perSecond === null) return unknown;
    if (perSecond > dearest) dearest = perSecond;
  }
  if (dearest < 0) return unknown;
  const usd = ceilUsd(dearest * seconds);
  return {
    known: true,
    usd,
    perSecond: ceilUsd(dearest),
    text: `${seconds} seconds: about ${formatUsd(usd)} USD`,
  };
}

/**
 * Model choices from the raw OpenRouter model.
 * @param {'picture' | 'video'} kind
 * @param {any} model
 */
export function modelChoices(kind, model) {
  if (kind === 'picture') {
    const nRange = supportedRange(model, 'n');
    const refRange = supportedRange(model, 'input_references');
    return {
      resolutions: pictureResolutions(model),
      aspectRatios: cleanExternalList(supportedValues(model, 'aspect_ratio')),
      outputFormats: cleanExternalList(supportedValues(model, 'output_format')),
      qualities: cleanExternalList(supportedValues(model, 'quality')),
      backgrounds: cleanExternalList(supportedValues(model, 'background')),
      minCount: nRange ? (nRange.min ?? 1) : 1,
      maxCount: nRange && nRange.max !== null ? nRange.max : 1,
      maxInputPictures: refRange && refRange.max !== null ? refRange.max : 0,
      seed: Boolean(model && model.supported_parameters && model.supported_parameters.seed),
      size: Boolean(model && model.supported_parameters && model.supported_parameters.size),
    };
  }
  const durations = Array.isArray(model && model.supported_durations)
    ? model.supported_durations.map((value) => Number(value)).filter((value) => Number.isFinite(value) && value > 0)
    : [];
  const resolutions = cleanExternalList(model && model.supported_resolutions);
  const aspectRatios = cleanExternalList(model && model.supported_aspect_ratios);
  const frameImages = cleanExternalList(model && model.supported_frame_images);
  const tasks = cleanExternalList(model && model.supported_tasks);
  const firstFrame = frameImages.includes('first_frame');
  const imageModalities = [];
  for (const key of ['input_modalities', 'required_input_modalities']) {
    const list = Array.isArray(model && model[key]) ? model[key] : [];
    for (const item of list) {
      if (typeof item === 'string') imageModalities.push(item);
      else if (item && typeof item.type === 'string') imageModalities.push(item.type);
    }
  }
  const takesPictures = firstFrame || frameImages.length > 0 || imageModalities.includes('image');
  return {
    resolutions,
    aspectRatios,
    durations,
    tasks,
    frameImages,
    generateAudio: typeof model?.generate_audio === 'boolean' ? model.generate_audio : null,
    defaultResolution: typeof model?.default_resolution === 'string'
      ? (sanitizeExternalText(model.default_resolution).trim() || null)
      : null,
    firstFrame,
    takesPictures,
  };
}

/**
 * @param {unknown} value
 */
function createdMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? value : value * 1000;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    if (Number.isFinite(num)) return num > 1e12 ? num : num * 1000;
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

/**
 * Clean one model for the phone and for tools.
 * @param {'picture' | 'video'} kind
 * @param {any} model
 * @param {{ now?: number }} [options]
 */
export function cleanModel(kind, model, options = {}) {
  const now = options.now ?? Date.now();
  const choices = modelChoices(kind, model);
  let price;
  if (kind === 'picture') {
    price = estimatePicture({ model, choices: {}, inputCount: 0 });
  } else {
    const durations = choices.durations;
    const exampleSeconds = durations.includes(10) ? 10 : (durations.length > 0 ? durations[0] : 10);
    price = estimateVideo({ model, choices: { seconds: exampleSeconds }, inputCount: 0 });
  }
  const ms = createdMs(model && model.created);
  const isNew = ms !== null && now - ms >= 0 && now - ms <= 30 * 24 * 60 * 60 * 1000;
  const priceNumbers = kind === 'picture'
    ? { known: price.known, perPicture: price.known ? price.perPicture : null, perSecond: null, exampleSeconds: null, exampleUsd: null }
    : { known: price.known, perPicture: null, perSecond: price.known ? price.perSecond : null, exampleSeconds: choices.durations.includes(10) ? 10 : (choices.durations[0] ?? 10), exampleUsd: price.known ? price.usd : null };
  return {
    id: sanitizeExternalText(String(model.id)).trim(),
    name: sanitizeExternalText(typeof model.name === 'string' && model.name !== '' ? model.name : String(model.id)),
    kind,
    created: model.created ?? null,
    priceText: price.text,
    price: priceNumbers,
    choices: kind === 'picture'
      ? {
        resolutions: choices.resolutions,
        aspectRatios: choices.aspectRatios,
        outputFormats: choices.outputFormats,
        qualities: choices.qualities,
        backgrounds: choices.backgrounds,
        minCount: choices.minCount,
        maxCount: choices.maxCount,
        maxInputPictures: choices.maxInputPictures,
        seed: choices.seed,
        size: choices.size,
        durations: [],
        frameImages: [],
        tasks: [],
        generateAudio: null,
      }
      : {
        resolutions: choices.resolutions,
        aspectRatios: choices.aspectRatios,
        outputFormats: [],
        qualities: [],
        backgrounds: [],
        minCount: 1,
        maxCount: 1,
        maxInputPictures: choices.takesPictures ? 10 : 0,
        seed: false,
        size: false,
        durations: choices.durations,
        tasks: choices.tasks,
        frameImages: choices.frameImages,
        generateAudio: choices.generateAudio,
        defaultResolution: choices.defaultResolution,
      },
    takesPictures: kind === 'picture' ? choices.maxInputPictures > 0 : choices.takesPictures,
    needsPicture: modelNeedsPicture(model),
    firstFrame: kind === 'picture' ? false : choices.firstFrame,
    new: isNew,
  };
}

/**
 * Check that a value is one of the offered choices, else name the choices.
 * @param {unknown} value
 * @param {unknown[]} offered
 * @param {string} name
 */
export function checkChoice(value, offered, name) {
  const list = Array.isArray(offered) ? offered : [];
  if (list.length === 0) {
    throw new Error(`${name} is not offered by this model.`);
  }
  const text = String(value);
  const found = list.find((one) => String(one) === text)
    ?? list.find((one) => String(one).toLowerCase() === text.toLowerCase());
  if (found === undefined) {
    const offeredText = list.map((one) => sanitizeExternalText(String(one))).join(', ');
    throw new Error(`${name} must be one of: ${offeredText}.`);
  }
  return found;
}

/**
 * True when a media type belongs to a picture or a video.
 * @param {string} type
 */
export function typeKind(type) {
  if (isPictureType(type)) return 'picture';
  if (isVideoType(type)) return 'video';
  return null;
}
