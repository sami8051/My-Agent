// TASK-2X: My apps undo, copy, share.
// Clean export without data, safe import with preview, last 10 versions per
// app, five offline ready templates, atomic persistence and wiring checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir } from './helpers.mjs';

const moduleUrl = pathToFileURL(path.join(appRoot, 'app', 'my-apps-versions.mjs')).href;
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');

const validTemplate = {
  name: 'Garden log',
  icon: '🌱',
  description: 'Keep track of plants and watering.',
  fields: [
    { name: 'plant', label: 'Plant', type: 'text', required: true },
    { name: 'watered', label: 'Watered', type: 'checkbox', required: false },
  ],
  views: [{ name: 'All plants', type: 'list' }],
  actions: [{ name: 'Add plant', type: 'add_item' }],
};

const wrap = (template) => ({ format: 'myagent-app-template-v1', template });

test('version and template constants match the contract', async () => {
  const { TEMPLATE_FORMAT, MAX_VERSIONS_PER_APP, MAX_TEMPLATE_BYTES } = await import(moduleUrl);
  assert.equal(TEMPLATE_FORMAT, 'myagent-app-template-v1');
  assert.equal(MAX_VERSIONS_PER_APP, 10);
  assert.equal(MAX_TEMPLATE_BYTES, 256 * 1024);
});

test('exportAppTemplate strips every personal data key and keeps structure', async () => {
  const { exportAppTemplate, TEMPLATE_FORMAT } = await import(moduleUrl);
  const app = {
    id: 'app-123',
    name: 'Shopping list',
    icon: '🛒',
    description: 'Things to buy',
    fields: [
      { name: 'title', label: 'Item', type: 'text', id: 'field-1', token: 'secret-token' },
      { name: 'bought', label: 'Bought', type: 'checkbox', items: ['milk'] },
    ],
    views: [{ name: 'To buy', type: 'list', entries: [{ id: 'entry-1', title: 'Bread' }] }],
    actions: [{ name: 'Add item', type: 'add_item', secret: 'hide-me' }],
    items: [{ id: 'i1', title: 'Milk', picture: 'picture-1' }],
    entries: [{ id: 'e1', note: 'Private note' }],
    records: [{ id: 'r1' }],
    rows: [{ id: 'row1' }],
    reminders: [{ id: 'rem1', at: '2027-01-02T10:00:00.000Z' }],
    pictures: ['data:image/png;base64,AAAA'],
    photos: ['data:image/jpeg;base64,BBBB'],
    ownerId: 'owner-1',
    token: 'token-value',
    secret: 'secret-value',
  };
  const exported = exportAppTemplate(app);
  assert.equal(exported.format, TEMPLATE_FORMAT);
  assert.ok(Number.isFinite(Date.parse(exported.exportedAt)));
  assert.deepEqual(Object.keys(exported.template).sort(), [
    'actions',
    'description',
    'fields',
    'icon',
    'name',
    'views',
  ]);
  assert.equal(exported.template.name, 'Shopping list');
  assert.equal(exported.template.icon, '🛒');
  assert.equal(exported.template.description, 'Things to buy');
  assert.equal(exported.template.fields.length, 2);
  assert.equal(exported.template.views.length, 1);
  assert.equal(exported.template.actions.length, 1);

  const text = JSON.stringify(exported.template);
  for (const banned of [
    'items',
    'entries',
    'records',
    'rows',
    'reminders',
    'pictures',
    'photos',
    'ownerId',
    'owner-1',
    'token',
    'token-value',
    'secret',
    'secret-value',
    'Private note',
    'Milk',
    'Bread',
    'entry-1',
    'field-1',
    '"id"',
    'app-123',
  ]) {
    assert.equal(text.includes(banned), false, `export must not contain ${banned}`);
  }
  assert.equal(text.includes('data:image'), false, 'export must not contain pictures');
  assert.deepEqual(exported.template.fields[0], { name: 'title', label: 'Item', type: 'text' });
  assert.deepEqual(exported.template.actions[0], { name: 'Add item', type: 'add_item' });
});

test('inspectAppTemplateImport accepts valid templates and strips personal data with a warning', async () => {
  const { inspectAppTemplateImport, TEMPLATE_FORMAT } = await import(moduleUrl);

  const okFromString = inspectAppTemplateImport(JSON.stringify(wrap(validTemplate)));
  assert.equal(okFromString.ok, true);
  assert.equal(okFromString.preview.name, 'Garden log');
  assert.equal(okFromString.preview.icon, '🌱');
  assert.equal(okFromString.preview.description, validTemplate.description);
  assert.equal(okFromString.preview.fieldCount, 2);
  assert.equal(okFromString.preview.actionCount, 1);
  assert.equal(okFromString.preview.strippedDataCount, 0);
  assert.deepEqual(okFromString.preview.warnings, []);
  assert.deepEqual(okFromString.template.fields, validTemplate.fields);
  assert.deepEqual(okFromString.template.actions, validTemplate.actions);

  const okFromObject = inspectAppTemplateImport(wrap(validTemplate));
  assert.equal(okFromObject.ok, true);
  assert.equal(okFromObject.preview.name, 'Garden log');

  const dirty = {
    format: TEMPLATE_FORMAT,
    template: {
      ...validTemplate,
      id: 'shared-id',
      items: [{ id: 'i1', title: 'Private' }],
      entries: [{ id: 'e1' }],
      records: [{ id: 'r1' }],
      reminders: [{ id: 'rem1' }],
      pictures: ['data:image/png;base64,AAAA'],
      token: 'tok',
      secret: 'sec',
      fields: [
        { name: 'title', label: 'Title', type: 'text', items: ['private'], token: 'inside' },
        { name: 'done', label: 'Done', type: 'checkbox' },
      ],
    },
  };
  const cleaned = inspectAppTemplateImport(JSON.stringify(dirty));
  assert.equal(cleaned.ok, true);
  assert.ok(cleaned.preview.strippedDataCount >= 7, 'personal keys must be counted');
  assert.ok(cleaned.preview.warnings.length >= 1, 'a warning must be present');
  assert.match(cleaned.preview.warnings.join(' '), /personal data/i);
  assert.equal(cleaned.preview.fieldCount, 2);
  assert.equal(cleaned.preview.actionCount, 1);
  const cleanedText = JSON.stringify(cleaned.template);
  for (const banned of ['"items"', '"entries"', '"records"', '"reminders"', '"pictures"', '"token"', '"secret"', 'private', 'data:image']) {
    assert.equal(cleanedText.includes(banned), false, `stripped template must not contain ${banned}`);
  }
  assert.equal(cleaned.template.fields[0].label, 'Title');
});

test('inspectAppTemplateImport rejects dangerous content, oversized payloads and bad formats', async () => {
  const { inspectAppTemplateImport } = await import(moduleUrl);

  const dangerousTexts = [
    '<script>alert(1)</script>',
    'javascript:alert(1)',
    'onerror=alert(1)',
    'onload=alert(1)',
    'eval("x")',
    'new Function("return 1")',
  ];
  for (const bad of dangerousTexts) {
    const cases = [
      { ...validTemplate, name: bad },
      { ...validTemplate, description: bad },
      { ...validTemplate, fields: [{ name: 'title', label: bad, type: 'text' }] },
      { ...validTemplate, actions: [{ name: 'Run', type: 'run', prompt: bad }] },
      { ...validTemplate, views: [{ name: bad, type: 'list' }] },
    ];
    for (const template of cases) {
      const result = inspectAppTemplateImport(JSON.stringify(wrap(template)));
      assert.equal(result.ok, false, `must reject ${bad}`);
      assert.ok(result.message.length > 0);
    }
  }

  const big = 'x'.repeat(256 * 1024 + 10);
  const oversized = inspectAppTemplateImport(
    JSON.stringify({ format: 'myagent-app-template-v1', template: { ...validTemplate, description: big } }),
  );
  assert.equal(oversized.ok, false);
  assert.match(oversized.message, /large/i);

  const oversizedObject = inspectAppTemplateImport({
    format: 'myagent-app-template-v1',
    template: { ...validTemplate, description: big },
  });
  assert.equal(oversizedObject.ok, false);

  assert.equal(inspectAppTemplateImport('{ not json').ok, false);
  assert.equal(inspectAppTemplateImport('').ok, false);
  assert.equal(inspectAppTemplateImport('[]').ok, false);
  assert.equal(inspectAppTemplateImport(null).ok, false);
  assert.equal(inspectAppTemplateImport(42).ok, false);
  assert.equal(inspectAppTemplateImport({ format: 'other-format', template: validTemplate }).ok, false);
  assert.equal(inspectAppTemplateImport({ format: 'myagent-app-template-v1' }).ok, false);
  assert.equal(inspectAppTemplateImport(wrap({ ...validTemplate, name: '' })).ok, false);
  assert.equal(inspectAppTemplateImport(wrap({ ...validTemplate, name: '   ' })).ok, false);
  assert.equal(inspectAppTemplateImport(wrap({ ...validTemplate, name: 'a'.repeat(81) })).ok, false);
  assert.equal(inspectAppTemplateImport(wrap({ ...validTemplate, name: 42 })).ok, false);
  assert.equal(inspectAppTemplateImport(wrap({ ...validTemplate, fields: 'nope' })).ok, false);
  assert.equal(inspectAppTemplateImport(wrap({ ...validTemplate, fields: ['nope'] })).ok, false);
  assert.equal(inspectAppTemplateImport(wrap({ ...validTemplate, views: [1] })).ok, false);
  assert.equal(inspectAppTemplateImport(wrap({ ...validTemplate, actions: [null] })).ok, false);
});

test('READY_APP_TEMPLATES has five clean offline starter apps that pass import checks', async () => {
  const { READY_APP_TEMPLATES, inspectAppTemplateImport, TEMPLATE_FORMAT } = await import(moduleUrl);
  assert.equal(Array.isArray(READY_APP_TEMPLATES), true);
  assert.equal(READY_APP_TEMPLATES.length, 5);
  const ids = READY_APP_TEMPLATES.map((item) => item.id);
  assert.deepEqual(ids, ['shopping-list', 'habit-tracker', 'reading-list', 'expense-log', 'trip-packing']);
  const names = READY_APP_TEMPLATES.map((item) => item.name);
  assert.deepEqual(names, [
    'Shopping list',
    'Habit tracker',
    'Reading list',
    'Expense log',
    'Trip packing list',
  ]);
  for (const template of READY_APP_TEMPLATES) {
    assert.equal(typeof template.icon, 'string');
    assert.ok(template.icon.length > 0);
    assert.equal(typeof template.description, 'string');
    assert.ok(template.description.length > 5);
    assert.ok(Array.isArray(template.fields) && template.fields.length > 0);
    assert.ok(Array.isArray(template.views) && template.views.length > 0);
    assert.ok(Array.isArray(template.actions) && template.actions.length > 0);
    const checked = inspectAppTemplateImport(JSON.stringify(wrap(template)));
    assert.equal(checked.ok, true, `${template.id} must pass inspectAppTemplateImport`);
    assert.equal(checked.preview.name, template.name);
    assert.equal(checked.preview.fieldCount, template.fields.length);
    assert.equal(checked.preview.actionCount, template.actions.length);
    assert.equal(checked.preview.strippedDataCount, 0);
    const exported = inspectAppTemplateImport(
      JSON.stringify({ format: TEMPLATE_FORMAT, template }),
    );
    assert.equal(exported.ok, true);
  }
  const text = JSON.stringify(READY_APP_TEMPLATES);
  assert.equal(text.includes('data:image'), false);
  assert.equal(/token|secret|ownerId/i.test(text), false, 'ready templates must not carry personal fields');
});

test('recordAppVersion keeps at most 10 versions per app and getAppVersion returns the exact snapshot', async () => {
  const { recordAppVersion, listAppVersions, getAppVersion } = await import(moduleUrl);
  let store = { format: 'myagent-app-versions-v1', apps: {} };
  const snapshots = [];
  for (let index = 1; index <= 12; index += 1) {
    const snapshot = {
      name: `Garden log ${index}`,
      icon: '🌱',
      description: `Snapshot ${index}`,
      fields: [{ name: `field-${index}`, label: `Field ${index}`, type: 'text' }],
      views: [{ name: 'All', type: 'list' }],
      actions: [{ name: `Action ${index}`, type: 'add_item' }],
      items: [{ id: `secret-${index}`, title: `Private ${index}` }],
      pictures: ['data:image/png;base64,AAAA'],
    };
    snapshots.push(snapshot);
    store = recordAppVersion(store, 'app-1', snapshot, new Date(Date.UTC(2027, 0, 1, 0, index)));
  }
  const list = listAppVersions(store, 'app-1');
  assert.equal(list.length, 10);
  assert.equal(list[0].template.name, 'Garden log 12', 'newest version is first');
  assert.equal(list[9].template.name, 'Garden log 3', 'oldest two versions were dropped');
  assert.equal(list.some((entry) => entry.template.name === 'Garden log 1'), false);
  assert.equal(list.some((entry) => entry.template.name === 'Garden log 2'), false);
  const ids = new Set(list.map((entry) => entry.versionId));
  assert.equal(ids.size, 10, 'every version id must be unique');
  for (const entry of list) {
    assert.equal(entry.appId, 'app-1');
    assert.equal(typeof entry.summary, 'string');
    assert.ok(entry.summary.includes('Garden log'));
    assert.ok(Number.isFinite(Date.parse(entry.savedAt)));
    assert.equal(JSON.stringify(entry.template).includes('Private'), false);
    assert.equal(JSON.stringify(entry.template).includes('data:image'), false);
  }

  const target = list[4];
  const found = getAppVersion(store, 'app-1', target.versionId);
  assert.deepEqual(found, target);
  assert.equal(found.template.description, target.template.description);
  assert.equal(getAppVersion(store, 'app-1', 'missing-id'), null);
  assert.equal(getAppVersion(store, 'other-app', target.versionId), null);
  assert.deepEqual(listAppVersions(store, 'other-app'), []);

  const other = recordAppVersion(store, 'app-2', snapshots[0], new Date(Date.UTC(2027, 0, 2)));
  assert.equal(listAppVersions(other, 'app-2').length, 1);
  assert.equal(listAppVersions(other, 'app-1').length, 10, 'other apps keep their history');
  assert.throws(() => recordAppVersion(store, '', snapshots[0]));
  assert.throws(() => recordAppVersion(store, '   ', snapshots[0]));
});

test('loadAppVersions and saveAppVersions round-trip atomically in a temp folder', async () => {
  const { loadAppVersions, saveAppVersions, recordAppVersion, listAppVersions, MAX_VERSIONS_PER_APP } =
    await import(moduleUrl);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'myagent-versions-'));
  const file = path.join(folder, 'nested', 'my-apps-versions.json');
  try {
    const missing = await loadAppVersions(file);
    assert.deepEqual(missing.apps, {});

    let store = recordAppVersion(missing, 'app-a', validTemplate, new Date(Date.UTC(2027, 0, 1, 8)));
    store = recordAppVersion(store, 'app-b', { ...validTemplate, name: 'Second app' }, new Date(Date.UTC(2027, 0, 1, 9)));
    for (let index = 0; index < 3; index += 1) {
      store = recordAppVersion(store, 'app-a', { ...validTemplate, description: `Edit ${index}` }, new Date(Date.UTC(2027, 0, 1, 10 + index)));
    }
    const saved = await saveAppVersions(file, store);
    const loaded = await loadAppVersions(file);
    assert.deepEqual(loaded, saved);
    assert.equal(listAppVersions(loaded, 'app-a').length, 4);
    assert.equal(listAppVersions(loaded, 'app-b').length, 1);

    const folderEntries = fs.readdirSync(path.dirname(file));
    assert.deepEqual(folderEntries, ['my-apps-versions.json'], 'no temp file may be left behind');

    fs.writeFileSync(file, '{ not valid json', 'utf8');
    const corrupt = await loadAppVersions(file);
    assert.deepEqual(corrupt.apps, {});

    fs.writeFileSync(file, '"just a string"', 'utf8');
    assert.deepEqual((await loadAppVersions(file)).apps, {});

    fs.writeFileSync(file, '[]', 'utf8');
    assert.deepEqual((await loadAppVersions(file)).apps, {});

    const bigList = { apps: { 'app-c': Array.from({ length: 15 }, (_, index) => store.apps['app-a'][0]) } };
    fs.writeFileSync(file, JSON.stringify(bigList), 'utf8');
    const trimmed = await loadAppVersions(file);
    assert.equal(listAppVersions(trimmed, 'app-c').length, MAX_VERSIONS_PER_APP);

    assert.deepEqual((await loadAppVersions('')).apps, {});
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('My apps templates IPC, preload, bridge and UI are wired safely', () => {
  const main = read('desktop/main/main.mjs');
  assert.match(
    main,
    /import \{\n  exportAppTemplate,\n  getAppVersion,\n  inspectAppTemplateImport,\n  listAppVersions,\n  loadAppVersions,\n  READY_APP_TEMPLATES,\n  recordAppVersion,\n  saveAppVersions,\n\} from '\.\/myagent\/my-apps-versions\.mjs';/,
  );
  assert.match(
    main,
    /function myAppsVersionsPath\(\) \{\n  return join\(app\.getPath\('userData'\), 'my-apps-versions\.json'\);\n\}/,
  );
  const channels = [
    'myagent:myapps:readyTemplates',
    'myagent:myapps:versions',
    'myagent:myapps:saveVersion',
    'myagent:myapps:restoreVersion',
    'myagent:myapps:exportTemplate',
    'myagent:myapps:previewImport',
  ];
  for (const channel of channels) {
    assert.match(
      main,
      new RegExp(
        `ipcMain\\.handle\\('${channel}', async \\(event(?:, [a-zA-Z]+)*\\) => \\{\\n\\s+if \\(!isEngine\\(event\\)\\) throw new Error\\('This action is unavailable\\.'\\);`,
      ),
      `${channel} must check isEngine(event)`,
    );
  }
  const start = main.indexOf("ipcMain.handle('myagent:myapps:readyTemplates'");
  const end = main.indexOf("ipcMain.handle('myagent:backup:status'");
  assert.ok(start > 0 && end > start, 'templates handlers must exist');
  const handler = main.slice(start, end);
  assert.match(handler, /READY_APP_TEMPLATES/);
  assert.match(handler, /loadAppVersions\(myAppsVersionsPath\(\)\)/);
  assert.match(handler, /listAppVersions\(store, appId\.trim\(\)\)/);
  assert.match(handler, /recordAppVersion\(store, appId\.trim\(\), snapshot, new Date\(\)\)/);
  assert.match(handler, /saveAppVersions\(myAppsVersionsPath\(\), next\)/);
  assert.match(handler, /getAppVersion\(store, appId\.trim\(\), versionId\.trim\(\)\)/);
  assert.match(handler, /exportAppTemplate\(app\)/);
  assert.match(handler, /inspectAppTemplateImport\(raw\)/);
  assert.equal(/authToken|engineOrigin|Bearer/.test(handler), false, 'tokens stay in main only');

  const preload = read('desktop/preload/engine.cjs');
  for (const needed of [
    "myAppsTemplates: {",
    "readyTemplates: () => invoke('myagent:myapps:readyTemplates'),",
    "versions: (appId) => invoke('myagent:myapps:versions', appId),",
    "saveVersion: (appId, snapshot) => invoke('myagent:myapps:saveVersion', appId, snapshot),",
    "invoke('myagent:myapps:restoreVersion', appId, versionId),",
    "exportTemplate: (app) => invoke('myagent:myapps:exportTemplate', app),",
    "previewImport: (raw) => invoke('myagent:myapps:previewImport', raw),",
  ]) {
    assert.ok(preload.includes(needed), `preload is missing: ${needed}`);
  }

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'myAppsTemplates?: {',
    'readyTemplates(): Promise<MyAgentReadyTemplatesAnswer>;',
    'versions(appId: string): Promise<MyAgentAppVersionsAnswer>;',
    'saveVersion(',
    'restoreVersion(appId: string, versionId: string): Promise<MyAgentAppRestoreAnswer>;',
    'exportTemplate(app: Record<string, unknown>): Promise<MyAgentTemplateExportAnswer>;',
    'previewImport(raw: string | Record<string, unknown>): Promise<MyAgentTemplateImportAnswer>;',
    'export type MyAgentAppTemplate',
    'export type MyAgentReadyAppTemplate',
    'export type MyAgentAppVersionEntry',
    'export type MyAgentAppTemplateExport',
    'export type MyAgentReadyTemplatesAnswer',
    'export type MyAgentAppVersionsAnswer',
    'export type MyAgentAppRestoreAnswer',
    'export type MyAgentTemplateExportAnswer',
    'export type MyAgentTemplatePreview',
    'export type MyAgentTemplateImportAnswer',
  ]) {
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }
  for (const channel of channels) {
    assert.equal(bridge.includes(channel), false, 'the renderer bridge must not name the IPC channel');
  }

  const panel = read('src/web/components/my-apps-templates.tsx');
  for (const needed of [
    'Ready templates',
    'Export without data',
    'Check &amp; preview',
    'Check & preview',
    'Version history (last 10)',
    'Preview',
    'Create',
    'Restore',
    'Import',
  ]) {
    assert.ok(panel.includes(needed), `templates panel is missing: ${needed}`);
  }
  for (const needed of [
    'myAgentDesktop',
    'bridge?.myAppsTemplates',
    'previewImport',
    'saveVersion',
    'restoreVersion',
    'exportTemplate',
    'readyTemplates',
    'fieldCount',
    'actionCount',
    'warnings',
    'dir="auto"',
    'aria-live="polite"',
    'Offline',
    'no public store',
    'Restore',
  ]) {
    assert.ok(panel.includes(needed), `templates panel is missing: ${needed}`);
  }
  assert.equal(panel.includes('myagent:myapps:'), false, 'the panel must not name IPC channels');

  const library = read('src/web/pages/library.tsx');
  assert.match(library, /import \{ MyAppsTemplates \} from '\.\.\/components\/my-apps-templates';/);
  assert.match(library, /<MyAppsTemplates apps=\{apps\} \/>/);
  const myApps = read('src/web/pages/my-apps.tsx');
  assert.match(myApps, /import \{ MyAppsTemplates \} from '\.\.\/components\/my-apps-templates';/);
  assert.match(myApps, /<MyAppsTemplates apps=\{apps\} \/>/);

  for (const file of [
    'src/web/components/my-apps-templates.tsx',
    'src/web/components/my-apps-templates.css',
  ]) {
    assert.equal(fs.existsSync(path.join(nodDir(), file)), true, `${file} must exist`);
    const text = read(file);
    assert.equal(/\bTODO\b|\bFIXME\b/.test(text), false, `${file} must have no TODO`);
    assert.equal(/\bNod\b|\bn8n\b/.test(text), false, `${file} must not say old names`);
  }

  const moduleText = fs.readFileSync(path.join(appRoot, 'app', 'my-apps-versions.mjs'), 'utf8');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(moduleText), false, 'the module must have no TODO');
  assert.equal(/\bNod\b|\bn8n\b/.test(moduleText), false, 'the module must not carry old names');
  assert.equal(
    moduleText.includes('authToken') || moduleText.includes('engineOrigin') || moduleText.includes('Bearer'),
    false,
    'the module must not handle tokens',
  );

  const check = fs.readFileSync(path.join(appRoot, 'check.mjs'), 'utf8');
  const partsBlock = check.slice(
    check.indexOf('const myagentParts = ['),
    check.indexOf('for (const part of myagentParts)'),
  );
  assert.match(partsBlock, /'my-apps-versions\.mjs'/, 'check.mjs must require my-apps-versions.mjs');
  const prepared = path.join(nodDir(), 'desktop', 'main', 'myagent', 'my-apps-versions.mjs');
  assert.equal(fs.existsSync(prepared), true, 'my-apps-versions.mjs must be copied into the prepared main process');

  const patchFile = path.join(appRoot, 'rebrand', 'patches', '44-task-2x-my-apps-versions.patch');
  assert.equal(fs.existsSync(patchFile), true, 'patch 44 must exist');
  const patchText = fs.readFileSync(patchFile, 'utf8');
  for (const needed of [
    ...channels,
    'isEngine(event)',
    'src/web/components/my-apps-templates.tsx',
    'src/web/components/my-apps-templates.css',
    'desktop/preload/engine.cjs',
    'src/web/lib/myagent-desktop.ts',
  ]) {
    assert.ok(patchText.includes(needed), `patch 44 is missing: ${needed}`);
  }
  assert.equal(/\bTODO\b|\bFIXME\b/.test(patchText), false, 'the patch must have no TODO');
  assert.equal(/\bNod\b/.test(patchText), false, 'the patch must not say the old self-name');
});
