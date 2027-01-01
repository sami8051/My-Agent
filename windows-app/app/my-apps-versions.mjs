// TASK-2X: My Apps Undo/Versions, Export Without Data, Safe Import & Ready Templates.
// Pure helpers (no Electron imports) for My Agent on Windows:
// - exportAppTemplate: copy only structure and strip every personal data field.
// - inspectAppTemplateImport: strict schema, size cap, dangerous markup scan,
//   personal data stripping and a clear preview before import.
// - recordAppVersion / listAppVersions / getAppVersion: last 10 versions per app.
// - Atomic loadAppVersions / saveAppVersions in userData/my-apps-versions.json.
// - READY_APP_TEMPLATES: five offline starter templates.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export const TEMPLATE_FORMAT = 'myagent-app-template-v1';
export const MAX_VERSIONS_PER_APP = 10;
export const MAX_TEMPLATE_BYTES = 256 * 1024;
export const VERSIONS_FORMAT = 'myagent-app-versions-v1';

const EXPORT_STRIP_KEYS = new Set([
  'items',
  'entries',
  'records',
  'rows',
  'reminders',
  'pictures',
  'photos',
  'ownerid',
  'token',
  'secret',
  'id',
]);

const IMPORT_STRIP_KEYS = new Set([
  'items',
  'entries',
  'records',
  'rows',
  'reminders',
  'pictures',
  'photos',
  'ownerid',
  'token',
  'secret',
]);

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const DANGEROUS_PATTERN = /<script|javascript\s*:|onerror\s*=|onload\s*=|eval\s*\(|new\s+function/i;

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function byteLength(text) {
  return Buffer.byteLength(String(text), 'utf8');
}

function stripKeys(value, keys, counter, depth = 0) {
  if (depth > 30) return { value: null };
  if (Array.isArray(value)) {
    return {
      value: value.map((item) => stripKeys(item, keys, counter, depth + 1).value),
    };
  }
  if (isPlain(value)) {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      const lower = key.toLowerCase();
      if (keys.has(lower) || UNSAFE_KEYS.has(lower)) {
        if (counter) counter.count += 1;
        continue;
      }
      out[key] = stripKeys(child, keys, counter, depth + 1).value;
    }
    return { value: out };
  }
  return { value };
}

function findDangerous(value, depth = 0) {
  if (depth > 30) return true;
  if (typeof value === 'string') return DANGEROUS_PATTERN.test(value);
  if (Array.isArray(value)) return value.some((item) => findDangerous(item, depth + 1));
  if (isPlain(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (findDangerous(key, depth + 1)) return true;
      if (findDangerous(child, depth + 1)) return true;
    }
  }
  return false;
}

function cleanList(value) {
  if (!Array.isArray(value)) return [];
  const list = [];
  for (const item of value) {
    if (!isPlain(item)) continue;
    const cleaned = stripKeys(item, EXPORT_STRIP_KEYS, null).value;
    if (isPlain(cleaned)) list.push(cleaned);
  }
  return list;
}

function cleanString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function cleanTemplate(value) {
  if (!isPlain(value)) return null;
  const name = cleanString(value.name).trim();
  if (!name || name.length > 80) return null;
  return {
    name,
    icon: cleanString(value.icon) || '📱',
    description: cleanString(value.description),
    fields: cleanList(value.fields),
    views: cleanList(value.views),
    actions: cleanList(value.actions),
  };
}

function toIso(now) {
  if (now instanceof Date) {
    const ms = now.getTime();
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  if (typeof now === 'number' && Number.isFinite(now)) return new Date(now).toISOString();
  if (typeof now === 'string' && now.trim()) {
    const ms = Date.parse(now);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return new Date().toISOString();
}

function normalizeStore(raw) {
  const source = isPlain(raw) ? raw : {};
  const appsSource = isPlain(source.apps) ? source.apps : {};
  const apps = {};
  for (const [appId, list] of Object.entries(appsSource)) {
    if (typeof appId !== 'string' || !appId.trim() || appId.length > 200) continue;
    if (!Array.isArray(list)) continue;
    const entries = [];
    for (const item of list) {
      if (!isPlain(item)) continue;
      const template = cleanTemplate(item.template);
      if (!template) continue;
      const fields = template.fields.length;
      const actions = template.actions.length;
      entries.push({
        versionId:
          typeof item.versionId === 'string' && item.versionId.trim()
            ? item.versionId
            : randomUUID(),
        appId,
        savedAt: toIso(item.savedAt),
        summary:
          typeof item.summary === 'string' && item.summary
            ? item.summary
            : `${template.name} (${fields} ${fields === 1 ? 'field' : 'fields'}, ${actions} ${actions === 1 ? 'action' : 'actions'})`,
        template,
      });
      if (entries.length >= MAX_VERSIONS_PER_APP) break;
    }
    if (entries.length) apps[appId] = entries;
  }
  return { format: VERSIONS_FORMAT, apps };
}

export const READY_APP_TEMPLATES = [
  {
    id: 'shopping-list',
    name: 'Shopping list',
    icon: '🛒',
    description: 'Keep a simple shopping list with quantities, one checkbox per item and a quick clear of bought items.',
    fields: [
      { name: 'title', label: 'Item', type: 'text', required: true },
      { name: 'quantity', label: 'How many', type: 'number', required: false },
      { name: 'bought', label: 'Bought', type: 'checkbox', required: false },
    ],
    views: [
      { name: 'To buy', type: 'list' },
      { name: 'Bought', type: 'list' },
    ],
    actions: [{ name: 'Add item', type: 'add_item' }, { name: 'Clear bought', type: 'clear_done' }],
  },
  {
    id: 'habit-tracker',
    name: 'Habit tracker',
    icon: '✅',
    description: 'Track a daily habit with a checkbox for today and a short streak count.',
    fields: [
      { name: 'habit', label: 'Habit', type: 'text', required: true },
      { name: 'doneToday', label: 'Done today', type: 'checkbox', required: false },
      { name: 'streak', label: 'Streak', type: 'number', required: false },
    ],
    views: [
      { name: 'Today', type: 'list' },
      { name: 'Progress', type: 'summary' },
    ],
    actions: [{ name: 'Add habit', type: 'add_item' }, { name: 'Mark today', type: 'toggle_done' }],
  },
  {
    id: 'reading-list',
    name: 'Reading list',
    icon: '📚',
    description: 'Keep books you want to read and mark the ones you finished.',
    fields: [
      { name: 'title', label: 'Title', type: 'text', required: true },
      { name: 'author', label: 'Author', type: 'text', required: false },
      { name: 'finished', label: 'Finished', type: 'checkbox', required: false },
    ],
    views: [
      { name: 'To read', type: 'list' },
      { name: 'Finished', type: 'list' },
    ],
    actions: [{ name: 'Add book', type: 'add_item' }, { name: 'Mark finished', type: 'toggle_done' }],
  },
  {
    id: 'expense-log',
    name: 'Expense log',
    icon: '💸',
    description: 'Write down what you spend with a category and a simple total.',
    fields: [
      { name: 'label', label: 'What for', type: 'text', required: true },
      { name: 'amount', label: 'Amount', type: 'number', required: true },
      { name: 'category', label: 'Category', type: 'text', required: false },
    ],
    views: [
      { name: 'All spending', type: 'list' },
      { name: 'Total', type: 'summary' },
    ],
    actions: [{ name: 'Add expense', type: 'add_item' }, { name: 'Show total', type: 'sum_total' }],
  },
  {
    id: 'trip-packing',
    name: 'Trip packing list',
    icon: '🧳',
    description: 'Plan what to pack for a trip and tick items as you pack them.',
    fields: [
      { name: 'title', label: 'Item', type: 'text', required: true },
      { name: 'bag', label: 'Bag', type: 'text', required: false },
      { name: 'packed', label: 'Packed', type: 'checkbox', required: false },
    ],
    views: [
      { name: 'To pack', type: 'list' },
      { name: 'Packed', type: 'list' },
    ],
    actions: [{ name: 'Add item', type: 'add_item' }, { name: 'Mark packed', type: 'toggle_done' }],
  },
];

/**
 * Export one My app as a clean template.
 * Copies only name, icon, description, fields, views and actions and strips
 * every personal data field, including nested keys, and all ids.
 */
export function exportAppTemplate(app) {
  const source = isPlain(app) ? app : {};
  const name = cleanString(source.name).trim() || 'Untitled app';
  const icon = cleanString(source.icon) || '📱';
  const description = cleanString(source.description);
  const fields = cleanList(source.fields);
  const views = cleanList(source.views);
  const actions = cleanList(source.actions);
  return {
    format: TEMPLATE_FORMAT,
    exportedAt: new Date().toISOString(),
    template: { name, icon, description, fields, views, actions },
  };
}

/**
 * Check an imported template before the owner confirms it.
 * Accepts a JSON string or an object, rejects oversized payloads, invalid JSON,
 * a wrong format, an empty or too long name, unsafe markup and script strings.
 * Personal data keys are removed and counted in the warnings.
 */
export function inspectAppTemplateImport(raw) {
  let source = raw;
  if (typeof raw === 'string') {
    if (byteLength(raw) > MAX_TEMPLATE_BYTES) {
      return { ok: false, message: 'The template is too large. The limit is 256 KB.' };
    }
    if (!raw.trim()) return { ok: false, message: 'The template is empty.' };
    try {
      source = JSON.parse(raw);
    } catch {
      return { ok: false, message: 'The template is not valid JSON.' };
    }
  } else if (isPlain(raw) || Array.isArray(raw)) {
    let text = '';
    try {
      text = JSON.stringify(raw);
    } catch {
      return { ok: false, message: 'The template is not valid JSON.' };
    }
    if (byteLength(text) > MAX_TEMPLATE_BYTES) {
      return { ok: false, message: 'The template is too large. The limit is 256 KB.' };
    }
  } else {
    return { ok: false, message: 'The template is not valid JSON.' };
  }

  if (!isPlain(source)) {
    return { ok: false, message: 'The template must be a JSON object.' };
  }
  if (source.format !== TEMPLATE_FORMAT) {
    return { ok: false, message: 'This file is not a My Agent app template.' };
  }
  const templateSource = source.template;
  if (!isPlain(templateSource)) {
    return { ok: false, message: 'The template is missing its app details.' };
  }
  if (findDangerous(source)) {
    return { ok: false, message: 'The template contains unsafe content and was refused.' };
  }

  const name = cleanString(templateSource.name).trim();
  if (!name || name.length > 80) {
    return { ok: false, message: 'The app name must be 1 to 80 characters.' };
  }
  const icon = cleanString(templateSource.icon);
  const description = cleanString(templateSource.description);

  const fieldsSource = templateSource.fields === undefined ? [] : templateSource.fields;
  const viewsSource = templateSource.views === undefined ? [] : templateSource.views;
  const actionsSource = templateSource.actions === undefined ? [] : templateSource.actions;
  if (!Array.isArray(fieldsSource) || !fieldsSource.every(isPlain)) {
    return { ok: false, message: 'The template fields must be a list of objects.' };
  }
  if (!Array.isArray(viewsSource) || !viewsSource.every(isPlain)) {
    return { ok: false, message: 'The template views must be a list of objects.' };
  }
  if (!Array.isArray(actionsSource) || !actionsSource.every(isPlain)) {
    return { ok: false, message: 'The template actions must be a list of objects.' };
  }

  const counter = { count: 0 };
  const stripped = stripKeys(templateSource, IMPORT_STRIP_KEYS, counter).value;
  const sourceObject = isPlain(stripped) ? stripped : {};
  const template = {
    name,
    icon,
    description,
    fields: Array.isArray(sourceObject.fields) ? sourceObject.fields : [],
    views: Array.isArray(sourceObject.views) ? sourceObject.views : [],
    actions: Array.isArray(sourceObject.actions) ? sourceObject.actions : [],
  };

  const warnings = [];
  if (counter.count > 0) {
    warnings.push(
      `Removed ${counter.count} personal data ${counter.count === 1 ? 'field' : 'fields'} from the template.`,
    );
  }

  return {
    ok: true,
    preview: {
      name,
      icon,
      description,
      fieldCount: fieldsSource.length,
      actionCount: actionsSource.length,
      strippedDataCount: counter.count,
      warnings,
    },
    template,
  };
}

/**
 * Add a version to one app's history at the top and cap that history to
 * MAX_VERSIONS_PER_APP (10), dropping the oldest entry.
 */
export function recordAppVersion(store, appId, snapshot, now = new Date()) {
  if (typeof appId !== 'string' || !appId.trim() || appId.length > 200) {
    throw new Error('An app id is required.');
  }
  const id = appId.trim();
  const current = normalizeStore(store);
  const template = exportAppTemplate(snapshot).template;
  const fields = template.fields.length;
  const actions = template.actions.length;
  const entry = {
    versionId: randomUUID(),
    appId: id,
    savedAt: toIso(now),
    summary: `${template.name} (${fields} ${fields === 1 ? 'field' : 'fields'}, ${actions} ${actions === 1 ? 'action' : 'actions'})`,
    template,
  };
  const list = [entry, ...(current.apps[id] || [])].slice(0, MAX_VERSIONS_PER_APP);
  return {
    format: VERSIONS_FORMAT,
    apps: { ...current.apps, [id]: list },
  };
}

export function listAppVersions(store, appId) {
  if (typeof appId !== 'string' || !appId.trim()) return [];
  const current = normalizeStore(store);
  return current.apps[appId.trim()] || [];
}

export function getAppVersion(store, appId, versionId) {
  if (typeof appId !== 'string' || typeof versionId !== 'string') return null;
  const list = listAppVersions(store, appId);
  return list.find((entry) => entry.versionId === versionId) || null;
}

export async function loadAppVersions(filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) return normalizeStore(null);
  try {
    const text = await readFile(filePath, 'utf8');
    if (byteLength(text) > 4 * 1024 * 1024) return normalizeStore(null);
    return normalizeStore(JSON.parse(text));
  } catch {
    return normalizeStore(null);
  }
}

export async function saveAppVersions(filePath, store) {
  const normalized = normalizeStore(store);
  await mkdir(dirname(filePath), { recursive: true });
  const tempFile = `${filePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(36)
    .slice(2)}.tmp`;
  try {
    await writeFile(tempFile, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
    await rename(tempFile, filePath);
  } catch (error) {
    await rm(tempFile, { force: true }).catch(() => {});
    throw error;
  }
  return normalized;
}
