// TASK-2R: Quick bar for My Agent on Windows.
// A small floating window over all apps. The owner types a message or looks at
// the screen: the picture is shown first, the owner can crop it, and nothing is
// sent until the owner clicks Send. This file is pure (no Electron imports) so
// it can be tested on its own; the main process handles the windows and IPC.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const DEFAULT_SHORTCUT = 'CommandOrControl+Alt+Space';
export const DEFAULT_SHORTCUT_LABEL = 'Ctrl+Alt+Space';
export const QUICK_BAR_CONFIG_FILE = 'quick-bar-config.json';
export const MIN_CROP_SIZE = 16;

const MAX_SHORTCUT_LENGTH = 64;
const MAX_CONFIG_TEXT = 512;
const MAX_IMAGE_DIMENSION = 100000;

const MODIFIERS = new Map([
  ['commandorcontrol', { accelerator: 'CommandOrControl', label: 'Ctrl' }],
  ['cmdorctrl', { accelerator: 'CommandOrControl', label: 'Ctrl' }],
  ['control', { accelerator: 'Control', label: 'Ctrl' }],
  ['ctrl', { accelerator: 'Ctrl', label: 'Ctrl' }],
  ['command', { accelerator: 'Command', label: 'Cmd' }],
  ['cmd', { accelerator: 'Command', label: 'Cmd' }],
  ['alt', { accelerator: 'Alt', label: 'Alt' }],
  ['option', { accelerator: 'Option', label: 'Alt' }],
  ['altgr', { accelerator: 'AltGr', label: 'AltGr' }],
  ['shift', { accelerator: 'Shift', label: 'Shift' }],
  ['super', { accelerator: 'Super', label: 'Win' }],
  ['meta', { accelerator: 'Super', label: 'Win' }],
]);

// Keys that must never be a shortcut key, with or without a modifier.
const BLOCKED_KEYS = new Set([
  'escape',
  'esc',
  'enter',
  'return',
  'tab',
  'backspace',
  'delete',
  'insert',
  'capslock',
  'numlock',
  'scrolllock',
  'printscreen',
  'pause',
  'sleep',
  'wakeup',
  'mediaplaypause',
  'mediastop',
  'medianexttrack',
  'mediaprevioustrack',
]);

const NAMED_KEYS = new Map([
  ['space', { accelerator: 'Space', label: 'Space' }],
  ['plus', { accelerator: 'Plus', label: 'Plus' }],
  ['up', { accelerator: 'Up', label: 'Up' }],
  ['down', { accelerator: 'Down', label: 'Down' }],
  ['left', { accelerator: 'Left', label: 'Left' }],
  ['right', { accelerator: 'Right', label: 'Right' }],
  ['home', { accelerator: 'Home', label: 'Home' }],
  ['end', { accelerator: 'End', label: 'End' }],
  ['pageup', { accelerator: 'PageUp', label: 'PageUp' }],
  ['pagedown', { accelerator: 'PageDown', label: 'PageDown' }],
]);

const SYMBOL_KEYS = new Set(['-', '=', '[', ']', '\\', ';', "'", ',', '.', '/', '`']);

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function shortcutKey(part) {
  if (typeof part !== 'string' || part.length === 0 || part.length > 12) return null;
  const lower = part.toLowerCase();
  if (BLOCKED_KEYS.has(lower)) return null;
  if (NAMED_KEYS.has(lower)) return NAMED_KEYS.get(lower);
  if (/^[a-z]$/i.test(part)) {
    const upper = part.toUpperCase();
    return { accelerator: upper, label: upper };
  }
  if (/^[0-9]$/.test(part)) return { accelerator: part, label: part };
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(part)) {
    const name = `F${Number(part.slice(1))}`;
    return { accelerator: name, label: name };
  }
  if (SYMBOL_KEYS.has(part)) return { accelerator: part, label: part };
  return null;
}

/**
 * Validate an Electron accelerator string strictly.
 * Needs at least one modifier (Ctrl, Alt, Shift, CommandOrControl, Super...)
 * and one safe non-modifier key. Returns the canonical shortcut and a short
 * display label such as "Ctrl+Alt+Space".
 * @returns {{ ok: true, shortcut: string, label: string } | { ok: false, message: string }}
 */
export function validateShortcut(raw) {
  if (typeof raw !== 'string') return { ok: false, message: 'The shortcut must be text.' };
  const text = raw.trim();
  if (!text) return { ok: false, message: 'Enter a shortcut, for example Ctrl+Alt+Space.' };
  if (text.length > MAX_SHORTCUT_LENGTH) {
    return { ok: false, message: 'The shortcut is too long.' };
  }
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    return { ok: false, message: 'The shortcut has a character that is not allowed.' };
  }
  const parts = text.split('+');
  if (parts.length < 2) {
    return {
      ok: false,
      message: 'Use at least one modifier such as Ctrl or Alt, plus a key.',
    };
  }
  if (parts.some((part) => part.length === 0 || part !== part.trim())) {
    return { ok: false, message: 'The shortcut has an empty part.' };
  }
  const modifiers = [];
  const labels = [];
  const seen = new Set();
  let key = null;
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    const modifier = MODIFIERS.get(part.toLowerCase());
    if (modifier) {
      if (key) return { ok: false, message: 'Put the modifiers before the key.' };
      if (seen.has(modifier.accelerator)) {
        return { ok: false, message: 'A modifier is listed more than once.' };
      }
      if (modifier.accelerator === 'AltGr' && modifiers.length) {
        return { ok: false, message: 'AltGr cannot be combined with other modifiers.' };
      }
      seen.add(modifier.accelerator);
      modifiers.push(modifier.accelerator);
      labels.push(modifier.label);
      continue;
    }
    if (index !== parts.length - 1) {
      return { ok: false, message: `"${part.slice(0, 20)}" is not a modifier.` };
    }
    const checked = shortcutKey(part);
    if (!checked) {
      return {
        ok: false,
        message: 'That key cannot be used in a shortcut. Choose a letter, digit or F key.',
      };
    }
    key = checked;
    labels.push(checked.label);
  }
  if (!modifiers.length) {
    return {
      ok: false,
      message: 'Use at least one modifier such as Ctrl or Alt, plus a key.',
    };
  }
  if (!key) return { ok: false, message: 'Add a key after the modifiers.' };
  return { ok: true, shortcut: [...modifiers, key.accelerator].join('+'), label: labels.join('+') };
}

export function defaultQuickBarConfig() {
  return { enabled: true, shortcut: DEFAULT_SHORTCUT };
}

function cleanQuickBarConfig(value) {
  const base = defaultQuickBarConfig();
  if (!isPlain(value)) return base;
  if (typeof value.enabled === 'boolean') base.enabled = value.enabled;
  if (typeof value.shortcut === 'string' && value.shortcut.length <= MAX_CONFIG_TEXT) {
    const checked = validateShortcut(value.shortcut);
    if (checked.ok) base.shortcut = checked.shortcut;
  }
  return base;
}

/** Read quick-bar-config.json; a missing or broken file gives the defaults. */
export function readQuickBarConfig(configPath) {
  if (typeof configPath !== 'string' || configPath.trim().length === 0) {
    return defaultQuickBarConfig();
  }
  try {
    return cleanQuickBarConfig(JSON.parse(readFileSync(configPath, 'utf8')));
  } catch {
    return defaultQuickBarConfig();
  }
}

const CONFIG_KEYS = ['enabled', 'shortcut'];

/** Merge and save the quick bar config. Returns { ok, config } or { ok: false, message }. */
export function saveQuickBarConfig(configPath, patch) {
  if (typeof configPath !== 'string' || configPath.trim().length === 0) {
    return { ok: false, message: 'The settings file path is missing.' };
  }
  if (!isPlain(patch)) return { ok: false, message: 'The quick bar setting is not valid.' };
  for (const key of Object.keys(patch)) {
    if (!CONFIG_KEYS.includes(key)) {
      return { ok: false, message: 'One quick bar setting is not allowed.' };
    }
  }
  const next = readQuickBarConfig(configPath);
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') {
      return { ok: false, message: 'The quick bar must be on or off.' };
    }
    next.enabled = patch.enabled;
  }
  if (patch.shortcut !== undefined) {
    const checked = validateShortcut(patch.shortcut);
    if (!checked.ok) return { ok: false, message: checked.message };
    next.shortcut = checked.shortcut;
  }
  try {
    mkdirSync(dirname(configPath), { recursive: true });
    const temporary = `${configPath}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    renameSync(temporary, configPath);
  } catch {
    return { ok: false, message: 'The quick bar setting could not be saved.' };
  }
  return { ok: true, config: next };
}

/**
 * Validate and clamp a crop rectangle inside an image.
 * Coordinates must be finite integers; the result is clamped inside
 * [0, width] x [0, height] and must stay at least 16 x 16 pixels.
 * @returns {{ ok: true, rect: { x: number, y: number, width: number, height: number } } | { ok: false, message: string }}
 */
export function validateCropRect(rect, width, height) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_IMAGE_DIMENSION ||
    height > MAX_IMAGE_DIMENSION
  ) {
    return { ok: false, message: 'The picture size is not valid.' };
  }
  if (!isPlain(rect)) return { ok: false, message: 'The crop area is not valid.' };
  for (const field of ['x', 'y', 'width', 'height']) {
    if (!Number.isFinite(rect[field]) || !Number.isInteger(rect[field])) {
      return { ok: false, message: 'The crop area must use whole numbers.' };
    }
  }
  if (rect.width < MIN_CROP_SIZE || rect.height < MIN_CROP_SIZE) {
    return { ok: false, message: `The crop area must be at least ${MIN_CROP_SIZE} x ${MIN_CROP_SIZE}.` };
  }
  if (rect.x >= width || rect.y >= height || rect.x + rect.width <= 0 || rect.y + rect.height <= 0) {
    return { ok: false, message: 'The crop area is outside the picture.' };
  }
  const x = Math.max(0, Math.min(width - MIN_CROP_SIZE, rect.x));
  const y = Math.max(0, Math.min(height - MIN_CROP_SIZE, rect.y));
  const right = Math.max(0, Math.min(width, rect.x + rect.width));
  const bottom = Math.max(0, Math.min(height, rect.y + rect.height));
  const cropWidth = right - x;
  const cropHeight = bottom - y;
  if (cropWidth < MIN_CROP_SIZE || cropHeight < MIN_CROP_SIZE) {
    return { ok: false, message: `The crop area must be at least ${MIN_CROP_SIZE} x ${MIN_CROP_SIZE}.` };
  }
  return { ok: true, rect: { x, y, width: cropWidth, height: cropHeight } };
}

function sha256Base64(text) {
  return createHash('sha256').update(text, 'utf8').digest('base64');
}

const PAGE_SCRIPT = `(function () {
  var api = window.myAgentQuickBar || {};
  var input = document.getElementById('message');
  var form = document.getElementById('composer');
  var lookBtn = document.getElementById('look');
  var openBtn = document.getElementById('open-main');
  var closeBtn = document.getElementById('close');
  var reply = document.getElementById('reply');
  var status = document.getElementById('status');
  var previewCard = document.getElementById('preview-card');
  var previewWrap = document.getElementById('preview-wrap');
  var previewImg = document.getElementById('preview');
  var cropBox = document.getElementById('crop-box');
  var wholeBtn = document.getElementById('use-whole');
  var discardBtn = document.getElementById('discard');
  var state = { image: '', width: 0, height: 0, crop: null, busy: false, dragging: null };

  function setStatus(text, isError) {
    status.textContent = text || '';
    status.classList.toggle('is-error', Boolean(isError));
  }

  function drawCrop() {
    if (!state.crop || !state.width || !state.height) {
      cropBox.hidden = true;
      return;
    }
    cropBox.hidden = false;
    cropBox.style.left = (state.crop.x / state.width) * 100 + '%';
    cropBox.style.top = (state.crop.y / state.height) * 100 + '%';
    cropBox.style.width = (state.crop.width / state.width) * 100 + '%';
    cropBox.style.height = (state.crop.height / state.height) * 100 + '%';
  }

  function clearPicture() {
    state.image = '';
    state.width = 0;
    state.height = 0;
    state.crop = null;
    state.dragging = null;
    previewImg.removeAttribute('src');
    previewCard.hidden = true;
    drawCrop();
  }

  function clearAll() {
    clearPicture();
    input.value = '';
    reply.textContent = '';
    reply.hidden = true;
    setStatus('', false);
  }

  function clamp(value, low, high) {
    return Math.max(low, Math.min(high, value));
  }

  function pointToImage(event) {
    var bounds = previewImg.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return null;
    var x = clamp(((event.clientX - bounds.left) / bounds.width) * state.width, 0, state.width);
    var y = clamp(((event.clientY - bounds.top) / bounds.height) * state.height, 0, state.height);
    return { x: Math.round(x), y: Math.round(y) };
  }

  function dragRect(from, to) {
    var x = Math.min(from.x, to.x);
    var y = Math.min(from.y, to.y);
    var width = Math.max(from.x, to.x) - x;
    var height = Math.max(from.y, to.y) - y;
    return { x: x, y: y, width: width, height: height };
  }

  previewWrap.addEventListener('pointerdown', function (event) {
    if (!state.image || state.busy) return;
    var point = pointToImage(event);
    if (!point) return;
    event.preventDefault();
    state.dragging = { start: point };
    state.crop = { x: point.x, y: point.y, width: 0, height: 0 };
    drawCrop();
    try {
      previewWrap.setPointerCapture(event.pointerId);
    } catch (error) {}
  });

  previewWrap.addEventListener('pointermove', function (event) {
    if (!state.dragging) return;
    var point = pointToImage(event);
    if (!point) return;
    state.crop = dragRect(state.dragging.start, point);
    drawCrop();
  });

  function finishDrag(event) {
    if (!state.dragging) return;
    var point = pointToImage(event);
    var start = state.dragging.start;
    state.dragging = null;
    if (!point) return;
    var rect = dragRect(start, point);
    if (rect.width < 16 || rect.height < 16) {
      state.crop = null;
      drawCrop();
      setStatus('The crop is too small. Drag a larger area, or use the whole screen.', false);
      return;
    }
    state.crop = rect;
    drawCrop();
    setStatus('Crop chosen. Click Send to send it.', false);
  }

  previewWrap.addEventListener('pointerup', finishDrag);
  previewWrap.addEventListener('pointercancel', function () {
    state.dragging = null;
    if (state.crop && (state.crop.width < 16 || state.crop.height < 16)) {
      state.crop = null;
      drawCrop();
    }
  });

  wholeBtn.addEventListener('click', function () {
    if (!state.image) return;
    state.crop = null;
    drawCrop();
    setStatus('The whole screen will be sent when you click Send.', false);
  });

  discardBtn.addEventListener('click', function () {
    clearPicture();
    setStatus('Picture discarded. Nothing was sent.', false);
  });

  async function look() {
    if (state.busy) return;
    if (typeof api.capture !== 'function') {
      setStatus('Look at my screen is not available in this window.', true);
      return;
    }
    state.busy = true;
    lookBtn.disabled = true;
    clearPicture();
    setStatus('Capturing the screen...', false);
    try {
      var answer = await api.capture();
      if (!answer || answer.ok !== true || !answer.imageDataUrl) {
        setStatus((answer && answer.message) || 'The screen could not be captured.', true);
        return;
      }
      state.image = answer.imageDataUrl;
      state.width = answer.width;
      state.height = answer.height;
      state.crop = null;
      previewImg.onload = function () {
        drawCrop();
      };
      previewImg.src = answer.imageDataUrl;
      previewCard.hidden = false;
      setStatus(
        'Preview ready. Drag on the picture to crop it, or use the whole screen. Nothing is sent until you click Send.',
        false,
      );
    } catch (error) {
      setStatus('The screen could not be captured.', true);
    } finally {
      state.busy = false;
      lookBtn.disabled = false;
    }
  }

  async function sendMessage() {
    if (state.busy) return;
    var text = input.value.trim();
    if (!text && !state.image) {
      setStatus('Type a message or look at my screen first.', true);
      input.focus();
      return;
    }
    if (typeof api.send !== 'function') {
      setStatus('The quick bar is not available in this window.', true);
      return;
    }
    state.busy = true;
    var payload = { text: text };
    if (state.image) payload.imageDataUrl = state.image;
    if (state.image && state.crop) payload.crop = state.crop;
    reply.hidden = true;
    setStatus('Sending to My Agent...', false);
    try {
      var answer = await api.send(payload);
      if (!answer || answer.ok !== true) {
        setStatus((answer && answer.message) || 'My Agent could not answer.', true);
        return;
      }
      reply.textContent = answer.reply || 'Done.';
      reply.hidden = false;
      input.value = '';
      clearPicture();
      setStatus('Reply ready.', false);
    } catch (error) {
      setStatus('My Agent could not answer.', true);
    } finally {
      state.busy = false;
    }
  }

  function closeBar() {
    clearAll();
    if (typeof api.close === 'function') api.close();
  }

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    sendMessage();
  });
  lookBtn.addEventListener('click', look);
  closeBtn.addEventListener('click', closeBar);
  openBtn.addEventListener('click', function () {
    if (typeof api.openMain === 'function') api.openMain();
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' || event.key === 'Esc') {
      event.preventDefault();
      closeBar();
    }
  });
})();`;

/**
 * Build the local Quick Bar page. It has a strict hash-only CSP, no network
 * access, light and dark themes, and RTL-safe input and reply areas.
 */
export function buildQuickBarHtml() {
  const hash = `sha256-${sha256Base64(PAGE_SCRIPT)}`;
  const csp =
    "default-src 'none'; script-src '" +
    hash +
    "'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Quick bar</title>
<style>
  :root { color-scheme: light dark; --bg:#f7f6f1; --surface:#fdfcf8; --ink:#252821; --muted:#585c52; --line:#dedfd5; --accent:#4f613c; --on-accent:#ffffff; --danger:#9c3427; --soft:#ecebe3; }
  @media (prefers-color-scheme: dark) { :root { --bg:#161713; --surface:#1e1f1a; --ink:#f4f3ee; --muted:#b8bcae; --line:#383b33; --accent:#a6c184; --on-accent:#1a1c17; --danger:#f0a79c; --soft:#272922; } }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: var(--bg); color: var(--ink); font-family: 'Segoe UI', system-ui, sans-serif; font-size: 14px; }
  body { padding: 14px; display: flex; flex-direction: column; gap: 10px; min-height: 100vh; }
  header { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  h1 { margin: 0; font-size: 15px; font-weight: 600; }
  .top-actions { display: flex; gap: 6px; }
  .composer { display: flex; gap: 8px; align-items: flex-end; }
  textarea { flex: 1 1 auto; resize: none; min-height: 44px; max-height: 96px; padding: 9px 10px; border-radius: 10px; border: 1px solid var(--line); background: var(--surface); color: var(--ink); font: inherit; line-height: 1.4; }
  button { font: inherit; font-size: 13px; font-weight: 500; border-radius: 8px; min-height: 36px; padding: 7px 12px; cursor: pointer; border: 1px solid var(--line); background: var(--surface); color: var(--ink); white-space: nowrap; }
  button:disabled { opacity: 0.6; cursor: default; }
  button:focus-visible, textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .primary { background: var(--accent); color: var(--on-accent); border-color: var(--accent); }
  .tools { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  #status { margin: 0; flex: 1 1 160px; min-width: 0; color: var(--muted); font-size: 12px; line-height: 1.4; }
  #status.is-error { color: var(--danger); }
  .preview-card { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
  .preview-card[hidden] { display: none; }
  #preview-wrap { position: relative; overflow: hidden; border-radius: 8px; background: var(--soft); touch-action: none; cursor: crosshair; user-select: none; }
  #preview { display: block; width: 100%; height: auto; max-height: 300px; object-fit: contain; pointer-events: none; }
  #crop-box { position: absolute; border: 2px solid var(--accent); background: rgba(79, 97, 60, 0.18); box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.35); pointer-events: none; }
  #crop-box[hidden] { display: none; }
  .preview-actions { display: flex; gap: 8px; justify-content: flex-end; flex-wrap: wrap; }
  #reply { margin: 0; padding: 10px 12px; max-height: 190px; overflow: auto; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.5; }
  #reply[hidden] { display: none; }
  @media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
</style>
</head>
<body>
  <header>
    <h1>Quick bar</h1>
    <div class="top-actions">
      <button id="open-main" type="button">Open My Agent</button>
      <button id="close" type="button" title="Close (Esc)">Close</button>
    </div>
  </header>
  <form id="composer" class="composer">
    <textarea id="message" dir="auto" rows="2" maxlength="8000" placeholder="Ask My Agent anything..." aria-label="Message to My Agent"></textarea>
    <button id="send" class="primary" type="submit">Send</button>
  </form>
  <div class="tools">
    <button id="look" type="button">Look at my screen</button>
    <p id="status" role="status" aria-live="polite"></p>
  </div>
  <section id="preview-card" class="preview-card" aria-label="Screen preview" hidden>
    <div id="preview-wrap" aria-label="Screen preview crop area">
      <img id="preview" alt="Screen preview">
      <div id="crop-box" hidden></div>
    </div>
    <div class="preview-actions">
      <button id="use-whole" type="button">Use whole screen</button>
      <button id="discard" type="button">Discard picture</button>
    </div>
  </section>
  <div id="reply" dir="auto" aria-live="polite" hidden></div>
  <script>${PAGE_SCRIPT}</script>
</body>
</html>`;
}

export default {
  DEFAULT_SHORTCUT,
  DEFAULT_SHORTCUT_LABEL,
  QUICK_BAR_CONFIG_FILE,
  MIN_CROP_SIZE,
  validateShortcut,
  defaultQuickBarConfig,
  readQuickBarConfig,
  saveQuickBarConfig,
  validateCropRect,
  buildQuickBarHtml,
};
