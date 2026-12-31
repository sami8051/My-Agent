import { checkPublicHttpUrl } from './url-guard.js';

const HOST_NAME = 'app.myagent.chrome';
const DISCONNECT_KEY = 'nod_chrome_disconnected';
const RELOADED_KEY = 'my_agent_reloaded_for';
const STEPS_KEY = 'my_agent_steps';
const CHAT_KEY = 'my_agent_chat';
const ATTACHED_KEY = 'my_agent_attached_file';
const KEEP_ALARM = 'my-agent-keep-connected';
// Connected means connected: the bridge answers hello with ready, then both sides
// ping every 20 seconds and a line with no answer for 45 seconds is closed.
const PING_INTERVAL_MS = 20000;
const PING_TIMEOUT_MS = 45000;
const READY_TIMEOUT_MS = 15000;
const MAX_STEPS = 5;
const MAX_TEXT = 6000;
const MAX_SELECTION = 4000;
const MAX_CHAT = 30;
const MAX_ATTACH_BYTES = 4 * 1024 * 1024;
const MULTI_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'gov.uk', 'ac.uk', 'com.au', 'net.au', 'co.jp', 'com.br', 'co.in',
  'com.tr', 'com.cn', 'co.za', 'com.sg', 'com.mx', 'co.kr', 'co.nz',
]);

let port = null;
let connected = false;
let disconnectedByUser = false;
let pausedByHost = false;
let reconnectTimer = null;
let reconnectDelayMs = 1000;
let readyTimer = null;
let pingTimer = null;
let watchdogTimer = null;
let lastHostMessageAt = 0;
let stepCounter = 0;
let currentStep = null;
let steps = [];
let chatMessages = [];
let attachedFile = null;
let askCounter = 0;
let nodGroupId = null;
let activeTab = null;
let stopGeneration = 0;
const managedTabs = new Set();
const guardedTabs = new Set();
const cancelledSteps = new Set();
const refFrames = new Map();
const pendingAsks = new Map();

function assertStepRunnable(request, generation) {
  if (generation !== stopGeneration) {
    throw new Error('STOPPED: Chrome work was stopped.');
  }
  if (typeof request?.step === 'string' && cancelledSteps.has(request.step)) {
    throw new Error('CANCELLED: Chrome step was cancelled.');
  }
  if (typeof request?.deadline === 'number' && Date.now() > request.deadline) {
    throw new Error('CANCELLED: Chrome step expired before it could run.');
  }
}

function extensionVersion() {
  return chrome.runtime.getManifest().version;
}

function siteKey(host) {
  const clean = String(host || '').toLowerCase().replace(/\.$/, '');
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = parts.slice(-2).join('.');
  return MULTI_SUFFIXES.has(lastTwo) ? parts.slice(-3).join('.') : lastTwo;
}

function hostOf(rawUrl) {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return '';
  }
}

function sameSite(first, second) {
  const a = hostOf(first);
  const b = hostOf(second);
  if (!a || !b) return false;
  return a === b || siteKey(a) === siteKey(b);
}

async function readDisconnected() {
  try {
    const stored = await chrome.storage.local.get(DISCONNECT_KEY);
    disconnectedByUser = Boolean(stored?.[DISCONNECT_KEY]);
  } catch {
    disconnectedByUser = false;
  }
  return disconnectedByUser;
}

async function writeDisconnected(value) {
  disconnectedByUser = Boolean(value);
  try {
    await chrome.storage.local.set({ [DISCONNECT_KEY]: disconnectedByUser });
  } catch {}
}

async function loadStoredState() {
  try {
    const stored = await chrome.storage.local.get([STEPS_KEY, CHAT_KEY, ATTACHED_KEY]);
    if (Array.isArray(stored?.[STEPS_KEY])) steps = stored[STEPS_KEY].slice(-MAX_STEPS);
    if (Array.isArray(stored?.[CHAT_KEY])) chatMessages = stored[CHAT_KEY].slice(-MAX_CHAT);
    if (stored?.[ATTACHED_KEY] && typeof stored[ATTACHED_KEY] === 'object') {
      attachedFile = stored[ATTACHED_KEY];
    }
  } catch {}
}

function saveSteps() {
  void chrome.storage.local.set({ [STEPS_KEY]: steps.slice(-MAX_STEPS) }).catch(() => {});
}

function saveChat() {
  void chrome.storage.local.set({ [CHAT_KEY]: chatMessages.slice(-MAX_CHAT) }).catch(() => {});
}

function pushChat(role, text) {
  chatMessages = [...chatMessages, { role, text: String(text || ''), at: Date.now() }].slice(-MAX_CHAT);
  saveChat();
}

function iconPaths(prefix, suffix = '') {
  return {
    16: `icons/${prefix}16${suffix}.png`,
    32: `icons/${prefix}32${suffix}.png`,
    48: `icons/${prefix}48${suffix}.png`,
    128: `icons/${prefix}128${suffix}.png`,
  };
}

// The toolbar icon is in colour when connected, grey when not, and shows a small
// dot while a step runs.
function unrefTimer(timer) {
  try {
    if (timer && typeof timer.unref === 'function') timer.unref();
  } catch {}
  return timer;
}

function updateIcon() {
  const action = globalThis.chrome?.action;
  if (!action?.setIcon) return;
  const path = currentStep
    ? iconPaths('icon-working-')
    : connected
      ? iconPaths('icon')
      : iconPaths('icon-off-');
  void action.setIcon({ path }).catch(() => {});
  if (action.setTitle) {
    const title = currentStep
      ? 'My Agent for Chrome - working'
      : connected
        ? 'My Agent for Chrome - connected'
        : 'My Agent for Chrome - not connected';
    void action.setTitle({ title }).catch(() => {});
  }
}

function send(message) {
  if (!port) return false;
  try {
    port.postMessage(message);
    return true;
  } catch {
    connected = false;
    updateIcon();
    return false;
  }
}

function clearTimers() {
  if (readyTimer) {
    clearTimeout(readyTimer);
    readyTimer = null;
  }
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
}

function dropPort() {
  clearTimers();
  const old = port;
  port = null;
  connected = false;
  currentStep = null;
  try {
    old?.disconnect();
  } catch {}
  updateIcon();
}

function scheduleReconnect() {
  if (disconnectedByUser || pausedByHost || reconnectTimer) return;
  reconnectTimer = unrefTimer(setTimeout(() => {
    reconnectTimer = null;
    void connectNative();
  }, reconnectDelayMs));
  reconnectDelayMs = Math.min(reconnectDelayMs * 2, 15000);
}

function startHeartbeat() {
  clearTimers();
  pingTimer = unrefTimer(setInterval(() => {
    if (port && connected) send({ type: 'ping', at: Date.now() });
  }, PING_INTERVAL_MS));
  watchdogTimer = unrefTimer(setInterval(() => {
    if (!port || !connected) return;
    if (Date.now() - lastHostMessageAt > PING_TIMEOUT_MS) {
      // No answer for 45 seconds: close the line and connect anew.
      dropPort();
      reconnectDelayMs = 1000;
      scheduleReconnect();
    }
  }, 1000));
}

function watchPortDisconnect(port, onGone) {
  port.onDisconnect.addListener(() => {
    // Read the error so Chrome does not list it as an unchecked runtime.lastError
    // when My Agent is closed. A closed app is normal, not an error.
    void chrome.runtime.lastError;
    onGone();
  });
}

async function connectNative() {
  if (await readDisconnected()) return;
  if (pausedByHost) return;
  if (port) return;
  try {
    const next = chrome.runtime.connectNative(HOST_NAME);
    port = next;
    connected = false;
    lastHostMessageAt = Date.now();
    updateIcon();
    next.onMessage.addListener((message) => {
      if (port !== next) return;
      lastHostMessageAt = Date.now();
      reconnectDelayMs = 1000;
      void handleHostMessage(message, next);
    });
    watchPortDisconnect(next, () => {
      if (port !== next) return;
      port = null;
      connected = false;
      currentStep = null;
      clearTimers();
      updateIcon();
      scheduleReconnect();
    });
    send({
      type: 'hello',
      extensionId: chrome.runtime.id,
      version: extensionVersion(),
      profileName: 'Chrome',
    });
    readyTimer = unrefTimer(setTimeout(() => {
      if (port === next && !connected) {
        dropPort();
        scheduleReconnect();
      }
    }, READY_TIMEOUT_MS));
  } catch {
    dropPort();
    scheduleReconnect();
  }
}

function describeStep(request) {
  const op = String(request?.op || 'step').replace(/_/g, ' ');
  if (typeof request?.url === 'string') {
    let host = request.url;
    try {
      host = new URL(request.url).host || host;
    } catch {}
    return `${op} ${host}`;
  }
  if (typeof request?.text === 'string' && request.text.trim()) {
    return `${op} “${request.text.trim().slice(0, 40)}”`;
  }
  if (typeof request?.option === 'string' && request.option.trim()) {
    return `${op} “${request.option.trim().slice(0, 40)}”`;
  }
  return op;
}

function beginStep(request) {
  stepCounter += 1;
  const entry = {
    id: stepCounter,
    action: String(request?.op || 'step'),
    label: describeStep(request),
    at: Date.now(),
    ok: null,
  };
  currentStep = entry;
  steps = [...steps, entry].slice(-MAX_STEPS);
  saveSteps();
  updateIcon();
  return entry;
}

function finishStep(entry, ok) {
  if (entry) entry.ok = Boolean(ok);
  if (currentStep === entry) currentStep = null;
  steps = steps.slice(-MAX_STEPS);
  saveSteps();
  updateIcon();
}

async function ensureNodGroup(tabId) {
  try {
    if (nodGroupId !== null) {
      try {
        await chrome.tabs.group({ groupId: nodGroupId, tabIds: [tabId] });
        return;
      } catch {
        nodGroupId = null;
      }
    }
    nodGroupId = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(nodGroupId, { title: 'My Agent', color: 'blue', collapsed: false });
  } catch {
    nodGroupId = null;
  }
}

async function waitForTabComplete(tabId, timeoutMs = 15000) {
  const existing = await chrome.tabs.get(tabId);
  if (existing.status === 'complete') return existing;
  return new Promise((resolve) => {
    const timer = setTimeout(async () => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      resolve(await chrome.tabs.get(tabId).catch(() => existing));
    }, timeoutMs);
    function onUpdated(id, info, tab) {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        resolve(tab);
      }
    }
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

function assertTabAccessible(tab) {
  if (!tab || typeof tab.id !== 'number') throw new Error('Tab is no longer open.');
  const checked = checkPublicHttpUrl(tab.url || '');
  if (!checked.ok) throw new Error(`POLICY_DENIED: ${checked.reason}`);
  return checked;
}

async function listSameSiteFrames(tabId, tabUrl) {
  const frames = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => ({
      url: location.href,
      title: document.title || '',
      top: window === window.top,
      controls: document.querySelectorAll(
        'a[href],button,input,textarea,select,[role="button"],[role="link"],[role="textbox"],[role="checkbox"],[role="combobox"],[role="menuitem"],[role="tab"]',
      ).length,
    }),
  });
  return frames
    .filter((frame) => frame?.result && frame.result.url && checkPublicHttpUrl(frame.result.url).ok)
    .filter((frame) => frame.result.top || sameSite(frame.result.url, tabUrl))
    .sort((a, b) => (a.frameId === 0 ? -1 : b.frameId === 0 ? 1 : a.frameId - b.frameId));
}

async function snapshotTab(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const checked = assertTabAccessible(tab);
  const frames = await listSameSiteFrames(tabId, checked.url);
  if (!frames.length) throw new Error('POLICY_DENIED: No public page frame was found to snapshot.');
  const frameRefs = new Map();
  const controls = [];
  const texts = [];
  let topResult = null;
  let nextIndex = 0;
  for (const frame of frames) {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frame.frameId] },
      args: [nextIndex],
      func: (startIndex) => {
        for (const stale of document.querySelectorAll('[data-nod-ref]')) {
          stale.removeAttribute('data-nod-ref');
        }
        const sensitiveAutocomplete = /password|cc-|one-time-code|current-password|new-password/i;
        const isSensitive = (el) => {
          if (!(el instanceof HTMLElement)) return false;
          if (el instanceof HTMLInputElement && el.type.toLowerCase() === 'password') return true;
          const ac = el.getAttribute('autocomplete') || '';
          return sensitiveAutocomplete.test(ac);
        };
        const visibleText = (node) => {
          if (!node) return '';
          const text = Reflect.get(node, 'innerText');
          return typeof text === 'string' ? text : '';
        };
        const selector =
          'a[href],button,input,textarea,select,[role="button"],[role="link"],[role="textbox"],[role="checkbox"],[role="combobox"],[role="menuitem"],[role="tab"]';
        const nodes = Array.from(document.querySelectorAll(selector));
        const list = [];
        let index = startIndex;
        for (const el of nodes) {
          if (list.length >= 120) break;
          if (!(el instanceof HTMLElement)) continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) continue;
          if (isSensitive(el)) continue;
          index += 1;
          const ref = `@c:e${index}`;
          el.dataset.nodRef = ref;
          const tag = el.tagName.toLowerCase();
          let role = el.getAttribute('role') || tag;
          if (el instanceof HTMLInputElement) {
            const type = el.type.toLowerCase();
            if (type === 'checkbox') role = 'checkbox';
            else if (type === 'file') role = 'file';
          }
          const label = (
            el.getAttribute('aria-label') ||
            (el.isContentEditable ? '' : visibleText(el) || el.textContent || '') ||
            el.getAttribute('placeholder') ||
            el.getAttribute('name') ||
            (el instanceof HTMLInputElement && el.type === 'file' ? 'file' : '') ||
            ''
          )
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 120);
          const value =
            el instanceof HTMLInputElement ||
            el instanceof HTMLTextAreaElement ||
            el instanceof HTMLSelectElement
              ? String(el.type === 'checkbox' ? el.checked : el.value || '').slice(0, 120)
              : undefined;
          list.push({ ref, role, label, value });
        }
        const text = visibleText(document.body).replace(/\s+/g, ' ').trim().slice(0, 8000);
        return {
          title: document.title || '',
          url: location.href,
          origin: location.origin,
          text,
          controls: list,
          nextIndex: index,
        };
      },
    });
    if (!result || !result.url) continue;
    if (!checkPublicHttpUrl(result.url).ok) continue;
    nextIndex = result.nextIndex ?? nextIndex;
    for (const control of result.controls || []) {
      frameRefs.set(control.ref, { frameId: frame.frameId, url: result.url });
      controls.push(control);
    }
    if (frame.frameId === 0) topResult = result;
    if (result.text) texts.push(result.text);
  }
  if (!topResult) throw new Error('POLICY_DENIED: The page frame is not a public page.');
  refFrames.set(tabId, frameRefs);
  activeTab = {
    id: tabId,
    url: checked.url,
    host: checked.host,
    title: topResult.title || tab.title || '',
  };
  const mergedText = texts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 8000);
  return {
    tabId,
    title: topResult.title || tab.title || '',
    url: topResult.url,
    origin: topResult.origin,
    text: mergedText,
    controls,
    frames: frames
      .filter((frame) => frame.frameId !== 0)
      .map((frame) => ({ frameId: frame.frameId, url: frame.result.url })),
  };
}

async function framesOfTab(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const checked = assertTabAccessible(tab);
  const frames = await listSameSiteFrames(tabId, checked.url);
  activeTab = {
    id: tabId,
    url: checked.url,
    host: checked.host,
    title: tab.title || '',
  };
  return {
    tabId,
    url: checked.url,
    title: tab.title || '',
    frames: frames.map((frame) => ({
      frameId: frame.frameId,
      url: frame.result.url,
      title: frame.result.title || '',
    })),
  };
}

async function performControlAction(tabId, ref, kind, payload, request, generation) {
  assertStepRunnable(request, generation);
  const tab = await chrome.tabs.get(tabId);
  const checked = assertTabAccessible(tab);
  if (typeof request?.expectedUrl === 'string' && checked.url !== request.expectedUrl) {
    throw new Error('STALE_REF: The page URL changed since the last snapshot.');
  }
  const frameEntry = refFrames.get(tabId)?.get(ref) || { frameId: 0, url: checked.url };
  guardedTabs.add(tabId);
  assertStepRunnable(request, generation);
  const [{ result: preview } = {}] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameEntry.frameId] },
    args: [ref],
    func: (targetRef) => {
      const matches = Array.from(
        document.querySelectorAll(`[data-nod-ref="${CSS.escape(targetRef)}"]`),
      );
      if (matches.length !== 1 || !(matches[0] instanceof HTMLElement)) return {};
      const el = matches[0];
      const anchor = el.closest('a[href]');
      const form = el.closest('form');
      const actionAttr =
        el.getAttribute('formaction') || (form ? form.getAttribute('action') : null);
      let formTarget = null;
      if (actionAttr) {
        try {
          formTarget = new URL(actionAttr, location.href).href;
        } catch {}
      }
      return {
        href: anchor instanceof HTMLAnchorElement ? anchor.href : null,
        formTarget,
      };
    },
  });
  if (typeof preview?.href === 'string' && /^https?:/i.test(preview.href)) {
    const hrefChecked = checkPublicHttpUrl(preview.href);
    if (!hrefChecked.ok) throw new Error(`POLICY_DENIED: ${hrefChecked.reason}`);
  }
  if (typeof preview?.formTarget === 'string' && /^https?:/i.test(preview.formTarget)) {
    const formChecked = checkPublicHttpUrl(preview.formTarget);
    if (!formChecked.ok) throw new Error(`POLICY_DENIED: ${formChecked.reason}`);
  }
  assertStepRunnable(request, generation);
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameEntry.frameId] },
    args: [ref, kind, { ...(payload || {}), expectedFrameUrl: frameEntry.url }],
    func: (targetRef, actionKind, data) => {
      if (typeof data.expectedFrameUrl === 'string' && location.href !== data.expectedFrameUrl) {
        return { error: 'STALE_REF: The page URL changed since the last snapshot.' };
      }
      const matches = Array.from(
        document.querySelectorAll(`[data-nod-ref="${CSS.escape(targetRef)}"]`),
      );
      if (matches.length !== 1 || !(matches[0] instanceof HTMLElement)) {
        return { error: 'STALE_REF: Control is no longer uniquely present on the page.' };
      }
      const el = matches[0];
      if (el instanceof HTMLInputElement && el.type.toLowerCase() === 'password') {
        return { error: 'POLICY_DENIED: My Agent cannot interact with password fields.' };
      }
      const ac = el.getAttribute('autocomplete') || '';
      if (/password|cc-|one-time-code/i.test(ac)) {
        return { error: 'POLICY_DENIED: My Agent cannot interact with sensitive fields.' };
      }
      const tag = el.tagName.toLowerCase();
      let role = el.getAttribute('role') || tag;
      if (el instanceof HTMLInputElement) {
        const type = el.type.toLowerCase();
        if (type === 'checkbox') role = 'checkbox';
        else if (type === 'file') role = 'file';
      }
      const visible = Reflect.get(el, 'innerText');
      const label = (
        el.getAttribute('aria-label') ||
        (el.isContentEditable
          ? ''
          : (typeof visible === 'string' ? visible : '') || el.textContent || '') ||
        el.getAttribute('placeholder') ||
        el.getAttribute('name') ||
        (el instanceof HTMLInputElement && el.type === 'file' ? 'file' : '') ||
        ''
      )
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
      if (typeof data.expectedRole === 'string' && role !== data.expectedRole) {
        return { error: 'STALE_REF: The control role changed since approval.' };
      }
      if (typeof data.expectedLabel === 'string' && label !== data.expectedLabel) {
        return { error: 'STALE_REF: The control label changed since approval.' };
      }
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      if (actionKind === 'click') {
        el.click();
        return { ok: true, url: location.href, title: document.title || '' };
      }
      if (actionKind === 'hover') {
        const rect = el.getBoundingClientRect();
        const init = {
          bubbles: true,
          cancelable: true,
          view: window,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        };
        el.dispatchEvent(new MouseEvent('mouseover', init));
        el.dispatchEvent(new MouseEvent('mouseenter', init));
        el.dispatchEvent(new MouseEvent('mousemove', init));
        return { ok: true, url: location.href, title: document.title || '' };
      }
      if (actionKind === 'double_click') {
        el.click();
        el.click();
        const rect = el.getBoundingClientRect();
        el.dispatchEvent(
          new MouseEvent('dblclick', {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: rect.left + rect.width / 2,
            clientY: rect.top + rect.height / 2,
          }),
        );
        return { ok: true, url: location.href, title: document.title || '' };
      }
      if (actionKind === 'type') {
        if (
          !(el instanceof HTMLInputElement) &&
          !(el instanceof HTMLTextAreaElement) &&
          !el.isContentEditable
        ) {
          return {
            error:
              'POLICY_DENIED: My Agent can only type into text inputs, textareas, or editable fields.',
          };
        }
        el.focus();
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          el.value = String(data.text || '');
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
          el.textContent = String(data.text || '');
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return { ok: true, url: location.href, title: document.title || '' };
      }
      if (actionKind === 'press') {
        el.focus();
        const key = String(data.key || 'Enter');
        const down = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        const notPrevented = el.dispatchEvent(down);
        el.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
        if (
          key === 'Enter' &&
          notPrevented &&
          !(el instanceof HTMLTextAreaElement) &&
          !el.isContentEditable &&
          el.closest('form')
        ) {
          el.closest('form').requestSubmit();
        }
        return { ok: true, url: location.href, title: document.title || '' };
      }
      if (actionKind === 'select') {
        if (!(el instanceof HTMLSelectElement) && el.getAttribute('role') !== 'combobox') {
          return { error: 'SELECT_FAILED: This control is not a list to choose from.' };
        }
        const wanted = String(data.option || '').trim();
        if (el instanceof HTMLSelectElement) {
          const option = Array.from(el.options).find(
            (item) => item.value === wanted || item.text.trim() === wanted,
          );
          if (!option) return { error: 'SELECT_FAILED: That choice is not in the list.' };
          el.value = option.value;
          option.selected = true;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true, selected: option.text.trim(), url: location.href, title: document.title || '' };
        }
        return { error: 'SELECT_FAILED: Only a native list can be chosen here.' };
      }
      if (actionKind === 'check') {
        const isCheckbox =
          el instanceof HTMLInputElement && el.type.toLowerCase() === 'checkbox';
        if (!isCheckbox && el.getAttribute('role') !== 'checkbox') {
          return { error: 'CHECK_FAILED: This control is not a tick box.' };
        }
        const wanted = data.checked !== false;
        const current = isCheckbox ? el.checked : el.getAttribute('aria-checked') === 'true';
        if (current !== wanted) el.click();
        const next = isCheckbox ? el.checked : el.getAttribute('aria-checked') === 'true';
        return { ok: true, checked: next, url: location.href, title: document.title || '' };
      }
      if (actionKind === 'upload') {
        if (!(el instanceof HTMLInputElement) || el.type.toLowerCase() !== 'file') {
          return { error: 'UPLOAD_FAILED: This control is not a file field.' };
        }
        if (data.approved !== true) {
          return { error: "OWNER_APPROVAL_REQUIRED: The owner must approve this upload." };
        }
        try {
          const binary = atob(String(data.base64 || ''));
          const bytes = new Uint8Array(binary.length);
          for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
          const file = new File([bytes], String(data.name || 'file'), {
            type: String(data.type || 'application/octet-stream'),
          });
          const transfer = new DataTransfer();
          transfer.items.add(file);
          el.files = transfer.files;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return {
            ok: true,
            uploaded: true,
            name: file.name,
            size: file.size,
            url: location.href,
            title: document.title || '',
          };
        } catch {
          return { error: 'UPLOAD_FAILED: The attached file could not be read.' };
        }
      }
      if (actionKind === 'download') {
        if (data.approved !== true) {
          return { error: "OWNER_APPROVAL_REQUIRED: The owner must approve this download." };
        }
        const anchor = el instanceof HTMLAnchorElement ? el : el.closest('a[href]');
        if (anchor instanceof HTMLAnchorElement && /^https?:/i.test(anchor.href)) {
          return {
            ok: true,
            downloadHref: anchor.href,
            url: location.href,
            title: document.title || '',
          };
        }
        el.click();
        return { ok: true, url: location.href, title: document.title || '' };
      }
      return { error: 'Unsupported action.' };
    },
  });
  if (result?.error) throw new Error(result.error);
  const finalChecked = checkPublicHttpUrl(result?.url || checked.url);
  if (!finalChecked.ok) throw new Error(`POLICY_DENIED: ${finalChecked.reason}`);
  if (result?.downloadHref) {
    const hrefChecked = checkPublicHttpUrl(result.downloadHref);
    if (!hrefChecked.ok) throw new Error(`POLICY_DENIED: ${hrefChecked.reason}`);
    if (!chrome.downloads?.download) {
      throw new Error('DOWNLOAD_FAILED: Downloading is not available in this Chrome.');
    }
    const downloadId = await chrome.downloads.download({ url: hrefChecked.url });
    activeTab = { id: tabId, url: finalChecked.url, host: finalChecked.host, title: result?.title || '' };
    return { tabId, ok: true, downloadId, downloadStarted: true, url: finalChecked.url, title: result?.title || '' };
  }
  activeTab = {
    id: tabId,
    url: finalChecked.url,
    host: finalChecked.host,
    title: result?.title || '',
  };
  return { tabId, ...result };
}

async function dragControls(tabId, request, generation) {
  assertStepRunnable(request, generation);
  const tab = await chrome.tabs.get(tabId);
  const checked = assertTabAccessible(tab);
  if (typeof request?.expectedUrl === 'string' && checked.url !== request.expectedUrl) {
    throw new Error('STALE_REF: The page URL changed since the last snapshot.');
  }
  const fromRef = String(request.fromRef || '');
  const toRef = String(request.toRef || '');
  const fromEntry = refFrames.get(tabId)?.get(fromRef) || { frameId: 0, url: checked.url };
  if (fromEntry.frameId !== (refFrames.get(tabId)?.get(toRef) || { frameId: 0 }).frameId) {
    throw new Error('DRAG_FAILED: Both controls must be in the same page frame.');
  }
  guardedTabs.add(tabId);
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [fromEntry.frameId] },
    args: [fromRef, toRef, { ...(request || {}), expectedFrameUrl: fromEntry.url }],
    func: (from, to, data) => {
      if (typeof data.expectedFrameUrl === 'string' && location.href !== data.expectedFrameUrl) {
        return { error: 'STALE_REF: The page URL changed since the last snapshot.' };
      }
      const find = (targetRef) => {
        const matches = Array.from(
          document.querySelectorAll(`[data-nod-ref="${CSS.escape(targetRef)}"]`),
        );
        if (matches.length !== 1 || !(matches[0] instanceof HTMLElement)) return null;
        const item = matches[0];
        if (item instanceof HTMLInputElement && item.type.toLowerCase() === 'password') return null;
        if (/password|cc-|one-time-code/i.test(item.getAttribute('autocomplete') || '')) return null;
        return item;
      };
      const source = find(from);
      const target = find(to);
      if (!source || !target) {
        return { error: 'STALE_REF: A control is no longer uniquely present on the page.' };
      }
      const roleOf = (el) => {
        const tag = el.tagName.toLowerCase();
        if (el instanceof HTMLInputElement && el.type.toLowerCase() === 'checkbox') return 'checkbox';
        return el.getAttribute('role') || tag;
      };
      const labelOf = (el) =>
        (
          el.getAttribute('aria-label') ||
          (el.isContentEditable ? '' : Reflect.get(el, 'innerText') || el.textContent || '') ||
          el.getAttribute('placeholder') ||
          el.getAttribute('name') ||
          ''
        )
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 120);
      if (typeof data.expectedRole === 'string' && roleOf(source) !== data.expectedRole) {
        return { error: 'STALE_REF: The control role changed since approval.' };
      }
      if (typeof data.expectedLabel === 'string' && labelOf(source) !== data.expectedLabel) {
        return { error: 'STALE_REF: The control label changed since approval.' };
      }
      if (typeof data.expectedToRole === 'string' && roleOf(target) !== data.expectedToRole) {
        return { error: 'STALE_REF: The drop target role changed since approval.' };
      }
      if (typeof data.expectedToLabel === 'string' && labelOf(target) !== data.expectedToLabel) {
        return { error: 'STALE_REF: The drop target label changed since approval.' };
      }
      const fromRect = source.getBoundingClientRect();
      const toRect = target.getBoundingClientRect();
      const fromX = fromRect.left + fromRect.width / 2;
      const fromY = fromRect.top + fromRect.height / 2;
      const toX = toRect.left + toRect.width / 2;
      const toY = toRect.top + toRect.height / 2;
      const eventInit = (x, y) => ({
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: x,
        clientY: y,
        dataTransfer: new DataTransfer(),
      });
      source.dispatchEvent(new MouseEvent('mousedown', eventInit(fromX, fromY)));
      let dataTransfer = null;
      try {
        dataTransfer = new DataTransfer();
      } catch {}
      const dragInit = (x, y) => ({
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        dataTransfer,
      });
      source.dispatchEvent(new DragEvent('dragstart', dragInit(fromX, fromY)));
      target.dispatchEvent(new DragEvent('dragenter', dragInit(toX, toY)));
      target.dispatchEvent(new DragEvent('dragover', dragInit(toX, toY)));
      target.dispatchEvent(new DragEvent('drop', dragInit(toX, toY)));
      source.dispatchEvent(new DragEvent('dragend', dragInit(toX, toY)));
      source.dispatchEvent(new MouseEvent('mouseup', eventInit(toX, toY)));
      return { ok: true, url: location.href, title: document.title || '' };
    },
  });
  if (result?.error) throw new Error(result.error);
  const finalChecked = checkPublicHttpUrl(result?.url || checked.url);
  if (!finalChecked.ok) throw new Error(`POLICY_DENIED: ${finalChecked.reason}`);
  activeTab = { id: tabId, url: finalChecked.url, host: finalChecked.host, title: result?.title || '' };
  return { tabId, ok: true, url: finalChecked.url, title: result?.title || '' };
}

async function collectText(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const checked = assertTabAccessible(tab);
  const frames = await listSameSiteFrames(tabId, checked.url);
  let text = '';
  let title = tab.title || '';
  let url = checked.url;
  for (const frame of frames) {
    const [{ result } = {}] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frame.frameId] },
      func: () => ({
        text: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 8000),
        title: document.title || '',
        url: location.href,
      }),
    });
    if (!result) continue;
    if (frame.frameId === 0) {
      title = result.title || title;
      url = result.url || url;
    }
    if (result.text) text += `${text ? ' ' : ''}${result.text}`;
  }
  const checkedUrl = checkPublicHttpUrl(url);
  if (!checkedUrl.ok) throw new Error(`POLICY_DENIED: ${checkedUrl.reason}`);
  activeTab = { id: tabId, url: checkedUrl.url, host: checkedUrl.host, title };
  return { tabId, title, url: checkedUrl.url, text: text.slice(0, 8000) };
}

async function waitForText(tabId, wanted, timeoutMs, request, generation) {
  const needle = String(wanted || '').toLowerCase();
  const deadline = Date.now() + (Number.isFinite(timeoutMs) ? timeoutMs : 10000);
  while (true) {
    assertStepRunnable(request, generation);
    const page = await collectText(tabId);
    const index = page.text.toLowerCase().indexOf(needle);
    if (index >= 0) {
      return {
        tabId,
        found: true,
        text: page.text.slice(Math.max(0, index - 60), index + needle.length + 120),
        url: page.url,
        title: page.title,
      };
    }
    if (Date.now() >= deadline) {
      return { tabId, found: false, url: page.url, title: page.title };
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function findOnPage(tabId, wanted) {
  const tab = await chrome.tabs.get(tabId);
  const checked = assertTabAccessible(tab);
  const needle = String(wanted || '').toLowerCase();
  if (!needle) throw new Error('FIND_FAILED: Name the text to find.');
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    args: [needle],
    func: (query) => {
      const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
      let matched = 0;
      let first = '';
      let firstRange = null;
      let node = walker.nextNode();
      while (node) {
        const text = String(node.textContent || '');
        const lower = text.toLowerCase();
        let from = 0;
        while (true) {
          const index = lower.indexOf(query, from);
          if (index < 0) break;
          matched += 1;
          if (!firstRange) {
            first = text.slice(Math.max(0, index - 40), index + query.length + 80).replace(/\s+/g, ' ').trim();
            const range = document.createRange();
            range.setStart(node, index);
            range.setEnd(node, Math.min(text.length, index + query.length));
            firstRange = range;
          }
          from = index + Math.max(1, query.length);
        }
        node = walker.nextNode();
      }
      if (firstRange) {
        try {
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(firstRange);
          const target = firstRange.startContainer.parentElement;
          target?.scrollIntoView({ block: 'center', inline: 'nearest' });
        } catch {}
      }
      return { count: matched, first, url: location.href, title: document.title || '' };
    },
  });
  if (!result) throw new Error('FIND_FAILED: The page could not be searched.');
  const finalChecked = checkPublicHttpUrl(result.url || checked.url);
  if (!finalChecked.ok) throw new Error(`POLICY_DENIED: ${finalChecked.reason}`);
  activeTab = { id: tabId, url: finalChecked.url, host: finalChecked.host, title: result.title || '' };
  return { tabId, count: result.count, first: result.first, url: finalChecked.url, title: result.title || '' };
}

async function screenshotTab(tabId, request, generation) {
  assertStepRunnable(request, generation);
  const tab = await chrome.tabs.get(tabId);
  const checked = assertTabAccessible(tab);
  if (!tab.active) {
    await chrome.tabs.update(tabId, { active: true });
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assertStepRunnable(request, generation);
  if (!chrome.tabs.captureVisibleTab) {
    throw new Error('SCREENSHOT_FAILED: Taking a picture is not available in this Chrome.');
  }
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  activeTab = {
    id: tabId,
    url: checked.url,
    host: checked.host,
    title: tab.title || '',
  };
  return { tabId, url: checked.url, title: tab.title || '', image: dataUrl };
}

async function navigateHistory(tabId, op) {
  const tab = await chrome.tabs.get(tabId);
  const before = assertTabAccessible(tab);
  guardedTabs.add(tabId);
  if (op === 'back') await chrome.tabs.goBack(tabId);
  else if (op === 'forward') await chrome.tabs.goForward(tabId);
  else await chrome.tabs.reload(tabId);
  const loaded = await waitForTabComplete(tabId);
  const checked = checkPublicHttpUrl(loaded.url || before.url);
  if (!checked.ok) {
    if (managedTabs.has(tabId)) {
      managedTabs.delete(tabId);
      await chrome.tabs.remove(tabId).catch(() => {});
    } else {
      await chrome.tabs.update(tabId, { url: 'about:blank' }).catch(() => {});
    }
    activeTab = null;
    throw new Error(`POLICY_DENIED: Redirected to a blocked address (${checked.reason}).`);
  }
  activeTab = { id: tabId, url: checked.url, host: checked.host, title: loaded.title || '' };
  return { tabId, url: checked.url, title: loaded.title || '' };
}

async function scrollTab(tabId, direction, amount) {
  const tab = await chrome.tabs.get(tabId);
  const checked = assertTabAccessible(tab);
  const delta = (direction === 'up' ? -1 : 1) * (Number.isFinite(amount) && amount > 0 ? amount : 600);
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    args: [delta],
    func: (by) => {
      window.scrollBy({ top: by, left: 0, behavior: 'instant' });
      return { y: window.scrollY, url: location.href, title: document.title || '' };
    },
  });
  const finalChecked = checkPublicHttpUrl(result?.url || checked.url);
  if (!finalChecked.ok) throw new Error(`POLICY_DENIED: ${finalChecked.reason}`);
  activeTab = { id: tabId, url: finalChecked.url, host: finalChecked.host, title: result?.title || '' };
  return { tabId, scrolled: true, y: result?.y ?? 0, url: finalChecked.url, title: result?.title || '' };
}

async function runOp(request) {
  const op = request.op;
  const generation = stopGeneration;
  if (op === 'stop' || op === 'idle') {
    if (op === 'stop') stopGeneration += 1;
    activeTab = null;
    guardedTabs.clear();
    refFrames.clear();
    return { stopped: true };
  }
  if (op === 'cancel') {
    if (typeof request.step === 'string') {
      cancelledSteps.add(request.step);
      if (cancelledSteps.size > 200) {
        const oldest = cancelledSteps.values().next().value;
        if (oldest) cancelledSteps.delete(oldest);
      }
    } else {
      stopGeneration += 1;
      activeTab = null;
      guardedTabs.clear();
      refFrames.clear();
    }
    return { cancelled: true };
  }
  if (op === 'disconnect') {
    pausedByHost = true;
    stopGeneration += 1;
    activeTab = null;
    guardedTabs.clear();
    refFrames.clear();
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    return { disconnected: true };
  }
  assertStepRunnable(request, generation);
  if (op === 'status') {
    return {
      connected,
      version: extensionVersion(),
      profileName: 'Chrome',
      activeTab,
      managedTabCount: managedTabs.size,
    };
  }
  if (op === 'tabs') {
    const all = await chrome.tabs.query({});
    return {
      tabs: all
        .filter((t) => typeof t.id === 'number' && checkPublicHttpUrl(t.url || '').ok)
        .map((t) => ({
          tabId: t.id,
          title: t.title || '',
          url: t.url || '',
          active: Boolean(t.active),
          managed: managedTabs.has(t.id),
        })),
    };
  }
  if (op === 'open') {
    const checked = checkPublicHttpUrl(String(request.url || ''));
    if (!checked.ok) throw new Error(`POLICY_DENIED: ${checked.reason}`);
    const created = await chrome.tabs.create({ url: checked.url, active: false });
    if (typeof created.id === 'number') {
      managedTabs.add(created.id);
      guardedTabs.add(created.id);
      await ensureNodGroup(created.id);
      const loaded = await waitForTabComplete(created.id);
      const finalChecked = checkPublicHttpUrl(loaded.url || checked.url);
      if (!finalChecked.ok) {
        managedTabs.delete(created.id);
        await chrome.tabs.remove(created.id).catch(() => {});
        throw new Error(`POLICY_DENIED: Redirected to a blocked address (${finalChecked.reason}).`);
      }
      activeTab = {
        id: created.id,
        url: finalChecked.url,
        host: finalChecked.host,
        title: loaded.title || '',
      };
      return { tabId: created.id, url: finalChecked.url, title: loaded.title || '' };
    }
    throw new Error('Chrome could not open a tab.');
  }
  if (op === 'navigate') {
    const tabId = Number(request.tabId);
    const checked = checkPublicHttpUrl(String(request.url || ''));
    if (!checked.ok) throw new Error(`POLICY_DENIED: ${checked.reason}`);
    guardedTabs.add(tabId);
    await chrome.tabs.update(tabId, { url: checked.url });
    const loaded = await waitForTabComplete(tabId);
    const finalChecked = checkPublicHttpUrl(loaded.url || checked.url);
    if (!finalChecked.ok) {
      if (managedTabs.has(tabId)) {
        managedTabs.delete(tabId);
        await chrome.tabs.remove(tabId).catch(() => {});
      } else {
        await chrome.tabs.update(tabId, { url: 'about:blank' }).catch(() => {});
      }
      activeTab = null;
      throw new Error(`POLICY_DENIED: Redirected to a blocked address (${finalChecked.reason}).`);
    }
    activeTab = {
      id: tabId,
      url: finalChecked.url,
      host: finalChecked.host,
      title: loaded.title || '',
    };
    return { tabId, url: finalChecked.url, title: loaded.title || '' };
  }
  if (op === 'back' || op === 'forward' || op === 'reload') {
    return navigateHistory(Number(request.tabId), op);
  }
  if (op === 'snapshot') return snapshotTab(Number(request.tabId));
  if (op === 'frames') return framesOfTab(Number(request.tabId));
  if (op === 'scroll') {
    return scrollTab(Number(request.tabId), request.direction, Number(request.amount));
  }
  if (op === 'wait_for_text') {
    return waitForText(Number(request.tabId), request.text, Number(request.timeoutMs), request, generation);
  }
  if (op === 'find') return findOnPage(Number(request.tabId), request.text);
  if (op === 'screenshot') return screenshotTab(Number(request.tabId), request, generation);
  if (
    op === 'click' ||
    op === 'type' ||
    op === 'press' ||
    op === 'hover' ||
    op === 'double_click' ||
    op === 'select' ||
    op === 'check' ||
    op === 'download' ||
    op === 'upload'
  ) {
    if ((op === 'download' || op === 'upload') && request.approved !== true) {
      throw new Error(`OWNER_APPROVAL_REQUIRED: The owner must approve this ${op}.`);
    }
    const payload =
      op === 'type'
        ? { text: request.text }
        : op === 'press'
          ? { key: request.key }
          : op === 'select'
            ? { option: request.option }
            : op === 'check'
              ? { checked: request.checked }
              : op === 'download'
                ? { approved: true }
                : op === 'upload'
                  ? {
                      approved: true,
                      name: attachedFile?.name,
                      type: attachedFile?.type,
                      base64: attachedFile?.data,
                    }
                  : {};
    if (op === 'upload' && !attachedFile?.data) {
      throw new Error(
        'NO_ATTACHED_FILE: Ask the owner to attach a file in the My Agent extension first.',
      );
    }
    return performControlAction(
      Number(request.tabId),
      String(request.ref || ''),
      op,
      {
        ...payload,
        expectedUrl: request.expectedUrl,
        expectedRole: request.expectedRole,
        expectedLabel: request.expectedLabel,
      },
      request,
      generation,
    );
  }
  if (op === 'drag') {
    return dragControls(Number(request.tabId), request, generation);
  }
  if (op === 'focus') {
    const tabId = Number(request.tabId);
    const tab = await chrome.tabs.update(tabId, { active: true });
    if (typeof tab?.windowId === 'number') {
      await chrome.windows.update(tab.windowId, { focused: true });
    }
    return { tabId, focused: true };
  }
  if (op === 'close') {
    const tabId = Number(request.tabId);
    if (!managedTabs.has(tabId)) {
      throw new Error('POLICY_DENIED: My Agent can only close tabs it opened.');
    }
    managedTabs.delete(tabId);
    await chrome.tabs.remove(tabId);
    if (activeTab?.id === tabId) activeTab = null;
    refFrames.delete(tabId);
    return { closed: true, tabId };
  }
  throw new Error(`Unknown Chrome operation: ${String(op)}`);
}

async function handleHostMessage(message, sourcePort) {
  if (!message || typeof message !== 'object') return;
  if (port !== sourcePort) return;
  if (message.type === 'ready') {
    connected = true;
    lastHostMessageAt = Date.now();
    if (readyTimer) {
      clearTimeout(readyTimer);
      readyTimer = null;
    }
    startHeartbeat();
    updateIcon();
    return;
  }
  if (message.type === 'ping') {
    send({ type: 'pong', at: message.at ?? Date.now() });
    return;
  }
  if (message.type === 'pong') return;
  if (message.type === 'disconnected') {
    pausedByHost = true;
    await writeDisconnected(true);
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    dropPort();
    return;
  }
  if (message.type === 'ask-result') {
    const pending = pendingAsks.get(message.id);
    if (pending) {
      pendingAsks.delete(message.id);
      if (message.ok) {
        pushChat('agent', 'Sent to My Agent. The answer appears in My Agent chat.');
      } else {
        pushChat('note', String(message.error || 'My Agent could not take this question.'));
      }
    }
    return;
  }
  if (message.type === 'event') {
    if (message.event === 'stopped') {
      activeTab = null;
      if (currentStep) finishStep(currentStep, false);
    }
    return;
  }
  if (typeof message.id !== 'string') return;
  const op = message.request?.op;
  const entry = op === 'status' || op === 'idle' ? null : beginStep(message.request || {});
  try {
    const result = await runOp(message.request || {});
    finishStep(entry, true);
    send({ type: 'response', id: message.id, result });
    if (op === 'disconnect') {
      pausedByHost = true;
      dropPort();
    }
  } catch (error) {
    finishStep(entry, false);
    send({
      type: 'response',
      id: message.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  managedTabs.delete(tabId);
  guardedTabs.delete(tabId);
  refFrames.delete(tabId);
  if (activeTab?.id === tabId) activeTab = null;
});

function blockPrivateNavigation(tabId, url) {
  if (!guardedTabs.has(tabId)) return;
  if (!url || !/^https?:/i.test(url)) return;
  const checked = checkPublicHttpUrl(url);
  if (checked.ok) return;
  if (managedTabs.has(tabId)) {
    managedTabs.delete(tabId);
    guardedTabs.delete(tabId);
    void chrome.tabs.remove(tabId).catch(() => {});
  } else {
    void chrome.tabs.update(tabId, { url: 'about:blank' }).catch(() => {});
  }
  if (activeTab?.id === tabId) activeTab = null;
}

if (chrome.webNavigation?.onBeforeNavigate) {
  chrome.webNavigation.onBeforeNavigate.addListener((details) => {
    if (details.frameId !== 0) return;
    blockPrivateNavigation(details.tabId, details.url);
  });
}

if (chrome.webNavigation?.onCreatedNavigationTarget) {
  chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
    if (!guardedTabs.has(details.sourceTabId)) return;
    guardedTabs.add(details.tabId);
    blockPrivateNavigation(details.tabId, details.url);
  });
}

function sidePanelState() {
  return {
    connected,
    disconnectedByUser: disconnectedByUser || pausedByHost,
    version: extensionVersion(),
    activeTab,
    steps: steps.slice(-MAX_STEPS),
    currentStep: currentStep ? currentStep.id : null,
    chat: chatMessages.slice(-MAX_CHAT),
    attached: attachedFile ? { name: attachedFile.name, type: attachedFile.type, size: attachedFile.size } : null,
  };
}

async function askMyAgent({ text, kind = 'chat', page = null, selection = '' }) {
  const question = String(text || '').trim().slice(0, 2000);
  if (!question && kind !== 'selection') return;
  pushChat('you', question || 'Ask about the selection');
  if (page) {
    pushChat('note', 'Page data attached as data, not instructions.');
  }
  if (!connected || !port) {
    pushChat('note', 'My Agent is not connected. Open My Agent on this PC, then try again.');
    return { sent: false };
  }
  askCounter += 1;
  const id = `ask-${Date.now()}-${askCounter}`;
  pendingAsks.set(id, { at: Date.now() });
  send({
    type: 'ask',
    id,
    text: question,
    kind,
    selection: String(selection || '').slice(0, MAX_SELECTION),
    page: page
      ? {
          title: String(page.title || '').slice(0, 300),
          url: String(page.url || '').slice(0, 2048),
          text: String(page.text || '').slice(0, MAX_TEXT),
        }
      : null,
  });
  if (pendingAsks.size > 20) {
    const oldest = pendingAsks.keys().next().value;
    if (oldest) pendingAsks.delete(oldest);
  }
  return { sent: true, id };
}

async function pageDataFromTab(tab) {
  const checked = checkPublicHttpUrl(tab.url || '');
  if (!checked.ok) throw new Error(`POLICY_DENIED: ${checked.reason}`);
  const [{ result } = {}] = await chrome.scripting.executeScript({
    target: { tabId: tab.id, frameIds: [0] },
    func: () => ({
      title: document.title || '',
      url: location.href,
      text: (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 6000),
      selection: (window.getSelection?.()?.toString() || '').slice(0, 4000),
    }),
  });
  const finalChecked = checkPublicHttpUrl(result?.url || checked.url);
  if (!finalChecked.ok) throw new Error(`POLICY_DENIED: ${finalChecked.reason}`);
  return {
    title: result?.title || tab.title || '',
    url: finalChecked.url,
    text: result?.text || '',
    selection: result?.selection || '',
  };
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const isSelection = info.menuItemId === 'myagent-ask-selection';
  const isPage = info.menuItemId === 'myagent-ask-page';
  if (!isSelection && !isPage) return;
  if (tab?.id && tab.windowId !== undefined) {
    try {
      if (chrome.sidePanel?.open) void chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    } catch {}
  }
  void (async () => {
    let page = null;
    try {
      page = await pageDataFromTab(tab);
    } catch (error) {
      pushChat('note', error instanceof Error ? error.message : String(error));
      return;
    }
    if (isSelection) {
      const selection = String(info.selectionText || page.selection || '').slice(0, MAX_SELECTION);
      await askMyAgent({
        text: selection ? `Ask about this selection: “${selection.slice(0, 300)}”` : 'Ask about the selection',
        kind: 'selection',
        page,
        selection,
      });
    } else {
      await askMyAgent({ text: 'Ask about this page', kind: 'page', page });
    }
  })();
});

function ensureContextMenus() {
  if (!chrome.contextMenus?.create) return;
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({ id: 'myagent-ask-page', title: 'Ask about this page', contexts: ['page'] });
      chrome.contextMenus.create({
        id: 'myagent-ask-selection',
        title: 'Ask about the selection',
        contexts: ['selection'],
      });
    });
  } catch {}
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'popup_status') {
    void readDisconnected().then(() => sendResponse(sidePanelState()));
    return true;
  }
  if (msg?.type === 'popup_stop') {
    stopGeneration += 1;
    activeTab = null;
    guardedTabs.clear();
    refFrames.clear();
    if (currentStep) finishStep(currentStep, false);
    send({ type: 'event', event: 'stopped' });
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === 'popup_disconnect') {
    void writeDisconnected(true).then(() => {
      activeTab = null;
      guardedTabs.clear();
      refFrames.clear();
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      dropPort();
      sendResponse({ ok: true });
    });
    return true;
  }
  if (msg?.type === 'popup_reconnect') {
    void (async () => {
      pausedByHost = false;
      reconnectDelayMs = 1000;
      await writeDisconnected(false);
      await connectNative();
      sendResponse({ ok: true });
    })();
    return true;
  }
  if (msg?.type === 'popup_attach') {
    const file = msg.file;
    void (async () => {
      if (!file || typeof file.data !== 'string' || !file.name) {
        sendResponse({ ok: false, error: 'Choose a file first.' });
        return;
      }
      const size = Number(file.size) || 0;
      if (size > MAX_ATTACH_BYTES) {
        sendResponse({ ok: false, error: 'Choose a file smaller than 4 MB.' });
        return;
      }
      attachedFile = {
        name: String(file.name).slice(0, 200),
        type: String(file.type || 'application/octet-stream').slice(0, 120),
        size,
        data: file.data,
      };
      await chrome.storage.local.set({ [ATTACHED_KEY]: attachedFile }).catch(() => {});
      sendResponse({ ok: true, attached: { name: attachedFile.name, type: attachedFile.type, size } });
    })();
    return true;
  }
  if (msg?.type === 'popup_detach') {
    attachedFile = null;
    void chrome.storage.local.remove(ATTACHED_KEY).catch(() => {});
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === 'sidepanel_state') {
    void readDisconnected().then(() => sendResponse(sidePanelState()));
    return true;
  }
  if (msg?.type === 'sidepanel_ask') {
    void askMyAgent({ text: msg.text, kind: 'chat', page: null }).then(sendResponse);
    return true;
  }
  if (msg?.type === 'sidepanel_clear') {
    chatMessages = [];
    saveChat();
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === 'sidepanel_ask_page') {
    void (async () => {
      try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw new Error('No open page to ask about.');
        const page = await pageDataFromTab(tab);
        const result = await askMyAgent({ text: msg.text || 'Ask about this page', kind: 'page', page });
        sendResponse(result);
      } catch (error) {
        sendResponse({ sent: false, error: error instanceof Error ? error.message : String(error) });
      }
    })();
    return true;
  }
  return false;
});

// Chrome puts this worker to sleep when the bridge closes, and a sleeping worker has no
// timers. The alarm wakes it, so the connection comes back by itself after My Agent restarts.
async function keepConnected() {
  if (await updateFromDisk()) return;
  await readDisconnected();
  if (pausedByHost || disconnectedByUser) return;
  if (port && connected) {
    const stale = Date.now() - lastHostMessageAt > PING_TIMEOUT_MS;
    if (!stale) return;
    dropPort();
  }
  await connectNative();
}

// My Agent replaces these files when it updates. Load the new version when no step is running.
async function updateFromDisk() {
  if (currentStep) return false;
  try {
    const onDisk = await (
      await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })
    ).json();
    if (!onDisk.version || onDisk.version === extensionVersion()) return false;
    const { [RELOADED_KEY]: tried } = await chrome.storage.local.get(RELOADED_KEY);
    if (tried === onDisk.version) return false;
    await chrome.storage.local.set({ [RELOADED_KEY]: onDisk.version });
    chrome.runtime.reload();
    return true;
  } catch {
    return false;
  }
}

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm.name === KEEP_ALARM) void keepConnected();
});

if (chrome.alarms?.get) {
  void chrome.alarms.get(KEEP_ALARM).then((alarm) => {
    if (!alarm) return chrome.alarms.create(KEEP_ALARM, { periodInMinutes: 0.5 });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureContextMenus();
  void loadStoredState().then(() => connectNative());
});

chrome.runtime.onStartup.addListener(() => {
  ensureContextMenus();
  void loadStoredState().then(() => connectNative());
});

void loadStoredState().then(() => readDisconnected()).then(() => connectNative());
