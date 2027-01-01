// TASK-2V: People & Never share rules.
// Sharing levels per person, private notes, a global Never share list that
// always comes first, and the message-check helper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appRoot, nodDir } from './helpers.mjs';

const moduleUrl = pathToFileURL(path.join(appRoot, 'app', 'people-privacy.mjs')).href;
const read = (rel) => fs.readFileSync(path.join(nodDir(), rel), 'utf8');

test('people constants match the privacy contract', async () => {
  const { SHARE_LEVELS, DEFAULT_SHARE_LEVEL, MAX_PEOPLE, MAX_NEVER_SHARE } = await import(
    moduleUrl
  );
  assert.deepEqual(SHARE_LEVELS, ['nothing', 'basics', 'free_times', 'everything']);
  assert.equal(DEFAULT_SHARE_LEVEL, 'nothing');
  assert.equal(MAX_PEOPLE, 500);
  assert.equal(MAX_NEVER_SHARE, 200);
});

test('validatePersonInput defaults level to nothing and accepts Persian names and notes', async () => {
  const { validatePersonInput } = await import(moduleUrl);
  const minimal = validatePersonInput({ name: '  Sara  ' });
  assert.equal(minimal.ok, true);
  assert.equal(minimal.person.name, 'Sara');
  assert.equal(minimal.person.level, 'nothing');
  assert.deepEqual(minimal.person.identifiers, []);
  assert.equal(minimal.person.notes, '');

  const persian = validatePersonInput({
    name: 'سارا احمدی',
    identifiers: [' sara@example.com ', 'sara_tg', 'sara@example.com'],
    level: 'free_times',
    notes: 'درباره شغل جدید حرف نزن.',
  });
  assert.equal(persian.ok, true);
  assert.equal(persian.person.name, 'سارا احمدی');
  assert.equal(persian.person.level, 'free_times');
  assert.deepEqual(persian.person.identifiers, ['sara@example.com', 'sara_tg']);
  assert.equal(persian.person.notes, 'درباره شغل جدید حرف نزن.');

  for (const key of ['other', 'admin', 'neverShare', 'isOwner']) {
    const badKey = validatePersonInput({ name: 'Sara', [key]: true });
    assert.equal(badKey.ok, false, `unknown key ${key} must be rejected`);
  }
  for (const level of ['all', 'free-times', '', 3, null]) {
    const badLevel = validatePersonInput({ name: 'Sara', level });
    assert.equal(badLevel.ok, false, `invalid level ${String(level)} must be rejected`);
  }
  assert.equal(validatePersonInput({}).ok, false);
  assert.equal(validatePersonInput({ name: '   ' }).ok, false);
  assert.equal(validatePersonInput({ name: 'x'.repeat(121) }).ok, false);
  assert.equal(validatePersonInput({ name: 'Sara', notes: 'x'.repeat(1001) }).ok, false);
  assert.equal(validatePersonInput({ name: 'Sara', identifiers: 'sara' }).ok, false);
  assert.equal(validatePersonInput({ name: 'Sara', identifiers: [''] }).ok, false);
  assert.equal(
    validatePersonInput({ name: 'Sara', identifiers: ['x'.repeat(121)] }).ok,
    false,
  );
  assert.equal(
    validatePersonInput({ name: 'Sara', identifiers: Array.from({ length: 11 }, (_, i) => `id${i}`) })
      .ok,
    false,
  );
  assert.equal(validatePersonInput({ name: 'Sara', notes: 7 }).ok, false);
  assert.equal(validatePersonInput(null).ok, false);
  assert.equal(validatePersonInput([]).ok, false);
});

test('validateNeverShareInput checks phrase and label rules with a strict whitelist', async () => {
  const { validateNeverShareInput } = await import(moduleUrl);
  const valid = validateNeverShareInput({ phrase: '  the new job  ' });
  assert.equal(valid.ok, true);
  assert.equal(valid.entry.phrase, 'the new job');
  assert.equal(valid.entry.label, 'the new job');

  const persian = validateNeverShareInput({ phrase: 'شغل جدید', label: 'کار' });
  assert.equal(persian.ok, true);
  assert.equal(persian.entry.phrase, 'شغل جدید');
  assert.equal(persian.entry.label, 'کار');

  assert.equal(validateNeverShareInput({ phrase: 'a' }).ok, false);
  assert.equal(validateNeverShareInput({ phrase: 'x'.repeat(201) }).ok, false);
  assert.equal(validateNeverShareInput({ phrase: 'ok', label: 'x'.repeat(121) }).ok, false);
  assert.equal(validateNeverShareInput({ phrase: 'ok', extra: true }).ok, false);
  assert.equal(validateNeverShareInput({ phrase: 'ok', label: 5 }).ok, false);
  assert.equal(validateNeverShareInput({ label: 'only label' }).ok, false);
  assert.equal(validateNeverShareInput(null).ok, false);
});

test('checkOutgoingMessage blocks Never share even when the person is set to everything', async () => {
  const { checkOutgoingMessage } = await import(moduleUrl);
  const store = {
    people: [
      {
        id: 'p1',
        name: 'Sara',
        identifiers: ['sara@example.com'],
        level: 'everything',
        notes: 'درباره شغل جدید حرف نزن.',
      },
    ],
    neverShare: [
      { id: 'n1', label: 'New job', phrase: 'the new job' },
      { id: 'n2', label: 'Persian job', phrase: 'شغل جدید' },
    ],
  };

  const english = checkOutgoingMessage({
    recipient: 'sara@example.com',
    text: 'Sara started THE NEW JOB yesterday!',
    store,
  });
  assert.equal(english.allowed, false);
  assert.equal(english.reason, 'never_share');
  assert.deepEqual(english.matchedNeverShare, ['the new job']);
  assert.equal(english.level, 'everything');
  assert.equal(english.person.id, 'p1');
  assert.equal(typeof english.message, 'string');
  assert.ok(english.message.length > 5);

  // Persian matching is safe across yeh/kaf variants and harakat.
  const persian = checkOutgoingMessage({
    recipient: 'Sara',
    text: 'مي‌خواهم درباره‌ی شُغل جديد صحبت کنم',
    store,
  });
  assert.equal(persian.allowed, false);
  assert.equal(persian.reason, 'never_share');
  assert.deepEqual(persian.matchedNeverShare, ['شغل جدید']);
  assert.equal(persian.level, 'everything');

  const clean = checkOutgoingMessage({
    recipient: 'sara@example.com',
    text: 'Are we still on for lunch?',
    store,
  });
  assert.equal(clean.allowed, true);
  assert.equal(clean.reason, 'ok');
  assert.equal(clean.level, 'everything');
  assert.equal(clean.notes, 'درباره شغل جدید حرف نزن.');
});

test('checkOutgoingMessage defaults unknown people and Nothing to blocked', async () => {
  const { checkOutgoingMessage } = await import(moduleUrl);
  const store = {
    people: [
      { id: 'p1', name: 'Ali', identifiers: ['ali@example.com'], level: 'nothing', notes: '' },
      { id: 'p2', name: 'Mina', identifiers: ['@mina'], level: 'basics', notes: 'No work talk.' },
      { id: 'p3', name: 'Reza', identifiers: [], level: 'free_times', notes: '' },
    ],
    neverShare: [],
  };

  const unknown = checkOutgoingMessage({
    recipient: 'stranger@example.com',
    text: 'Hello there',
    store,
  });
  assert.equal(unknown.allowed, false);
  assert.equal(unknown.reason, 'unknown_person');
  assert.equal(unknown.level, 'nothing');
  assert.equal(unknown.person, null);
  assert.equal(unknown.message, 'No sharing rule is set for this person yet (defaults to Nothing).');

  const emptyRecipient = checkOutgoingMessage({ recipient: '   ', text: 'Hello', store });
  assert.equal(emptyRecipient.allowed, false);
  assert.equal(emptyRecipient.reason, 'unknown_person');

  const nothing = checkOutgoingMessage({ recipient: 'ali@example.com', text: 'Hi', store });
  assert.equal(nothing.allowed, false);
  assert.equal(nothing.reason, 'level_nothing');
  assert.equal(nothing.level, 'nothing');
  assert.equal(nothing.person.id, 'p1');
  assert.equal(typeof nothing.message, 'string');

  const basics = checkOutgoingMessage({ recipient: ' @MINA ', text: 'Hi', store });
  assert.equal(basics.allowed, true);
  assert.equal(basics.reason, 'ok');
  assert.equal(basics.level, 'basics');
  assert.equal(basics.person.id, 'p2');
  assert.equal(basics.notes, 'No work talk.');

  const freeTimes = checkOutgoingMessage({ recipient: 'reza', text: 'Hi', store });
  assert.equal(freeTimes.allowed, true);
  assert.equal(freeTimes.level, 'free_times');

  // A stored Never share list still wins over Basics and Free times.
  const withNever = {
    ...store,
    neverShare: [{ id: 'n1', label: 'Salary', phrase: 'salary' }],
  };
  const blocked = checkOutgoingMessage({
    recipient: '@mina',
    text: 'Your salary is ready.',
    store: withNever,
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, 'never_share');
  assert.deepEqual(blocked.matchedNeverShare, ['salary']);
});

test('upsertPerson, deletePerson, addNeverShare and removeNeverShare CRUD works on copies', async () => {
  const {
    normalizePeopleStore,
    upsertPerson,
    deletePerson,
    addNeverShare,
    removeNeverShare,
    MAX_PEOPLE,
    MAX_NEVER_SHARE,
  } = await import(moduleUrl);

  const empty = normalizePeopleStore(null);
  assert.deepEqual(empty, { people: [], neverShare: [] });

  const added = upsertPerson(empty, { name: 'Sara', notes: 'Private note' });
  assert.equal(added.ok, true);
  assert.ok(added.person.id);
  assert.equal(added.person.level, 'nothing');
  assert.equal(added.store.people.length, 1);
  assert.equal(empty.people.length, 0, 'the input store must not change');

  const updated = upsertPerson(added.store, {
    id: added.person.id,
    name: 'Sara A.',
    identifiers: ['sara@example.com'],
    level: 'basics',
    notes: 'Updated',
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.store.people.length, 1);
  assert.equal(updated.store.people[0].name, 'Sara A.');
  assert.equal(updated.store.people[0].level, 'basics');
  assert.equal(updated.store.people[0].notes, 'Updated');

  const badUpsert = upsertPerson(updated.store, { name: '', level: 'everything' });
  assert.equal(badUpsert.ok, false);

  const neverAdded = addNeverShare(updated.store, { phrase: 'new job' });
  assert.equal(neverAdded.ok, true);
  assert.ok(neverAdded.entry.id);
  assert.equal(neverAdded.entry.label, 'new job');
  assert.equal(neverAdded.store.neverShare.length, 1);

  const duplicate = addNeverShare(neverAdded.store, { phrase: '  NEW JOB  ' });
  assert.equal(duplicate.ok, false);

  const neverAdded2 = addNeverShare(neverAdded.store, {
    phrase: 'شغل جدید',
    label: 'کار',
  });
  assert.equal(neverAdded2.ok, true);
  assert.equal(neverAdded2.store.neverShare.length, 2);

  const removed = removeNeverShare(neverAdded2.store, neverAdded.entry.id);
  assert.equal(removed.ok, true);
  assert.equal(removed.store.neverShare.length, 1);
  assert.equal(removed.store.neverShare[0].phrase, 'شغل جدید');
  assert.equal(removeNeverShare(removed.store, 'missing').ok, false);

  const deleted = deletePerson(updated.store, added.person.id);
  assert.equal(deleted.ok, true);
  assert.deepEqual(deleted.store.people, []);
  assert.equal(deletePerson(updated.store, 'missing').ok, false);

  // Limits: 500 people and 200 Never share phrases, with unique ids.
  let store = empty;
  const ids = new Set();
  for (let index = 0; index < MAX_PEOPLE; index += 1) {
    const result = upsertPerson(store, { name: `Person ${index}` });
    assert.equal(result.ok, true, `person ${index}`);
    ids.add(result.person.id);
    store = result.store;
  }
  assert.equal(store.people.length, MAX_PEOPLE);
  assert.equal(ids.size, MAX_PEOPLE, 'person ids must be unique');
  assert.equal(upsertPerson(store, { name: 'One too many' }).ok, false);

  for (let index = 0; index < MAX_NEVER_SHARE; index += 1) {
    const result = addNeverShare(store, { phrase: `secret phrase ${index}` });
    assert.equal(result.ok, true, `phrase ${index}`);
    store = result.store;
  }
  assert.equal(store.neverShare.length, MAX_NEVER_SHARE);
  assert.equal(addNeverShare(store, { phrase: 'one too many' }).ok, false);
});

test('normalizePeopleStore repairs stored data safely', async () => {
  const { normalizePeopleStore } = await import(moduleUrl);
  const raw = {
    people: [
      { name: 'Sara', level: 'basics' },
      { name: 'Sara', level: 'bogus' },
      { name: '', level: 'everything' },
      { id: 'dup', name: 'One', level: 'nothing' },
      { id: 'dup', name: 'Two', level: 'nothing' },
      'not a person',
    ],
    neverShare: [
      { phrase: 'secret', label: 'Secret' },
      { phrase: 'SECRET' },
      { phrase: 'x' },
      null,
      { phrase: 'شغل جدید', id: 'keep-me' },
    ],
  };
  const store = normalizePeopleStore(raw);
  assert.equal(store.people.length, 3);
  assert.equal(store.people[0].name, 'Sara');
  assert.equal(store.people[0].level, 'basics');
  assert.equal(store.people[0].id.length > 0, true);
  assert.equal(new Set(store.people.map((item) => item.id)).size, 3);
  assert.equal(store.neverShare.length, 2);
  assert.equal(store.neverShare[0].phrase, 'secret');
  assert.equal(store.neverShare[1].phrase, 'شغل جدید');
  assert.equal(store.neverShare[1].id, 'keep-me');
});

test('loadPeoplePrivacy and savePeoplePrivacy round-trip atomically in a temp folder', async () => {
  const { loadPeoplePrivacy, savePeoplePrivacy } = await import(moduleUrl);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'myagent-people-'));
  const file = path.join(folder, 'nested', 'people-privacy.json');
  try {
    const missing = await loadPeoplePrivacy(file);
    assert.deepEqual(missing, { people: [], neverShare: [] });

    const store = {
      people: [
        {
          id: 'p1',
          name: 'سارا',
          identifiers: ['sara@example.com'],
          level: 'basics',
          notes: 'Do not mention the new job',
        },
      ],
      neverShare: [{ id: 'n1', label: 'New job', phrase: 'new job' }],
    };
    const saved = await savePeoplePrivacy(file, store);
    assert.equal(saved.people.length, 1);
    assert.equal(saved.neverShare.length, 1);

    const loaded = await loadPeoplePrivacy(file);
    assert.deepEqual(loaded, saved);
    assert.equal(loaded.people[0].level, 'basics');
    assert.equal(loaded.people[0].name, 'سارا');

    const entries = fs.readdirSync(path.dirname(file));
    assert.deepEqual(entries, ['people-privacy.json'], 'no temp file may be left behind');

    fs.writeFileSync(file, '{ not valid json', 'utf8');
    assert.deepEqual(await loadPeoplePrivacy(file), { people: [], neverShare: [] });

    fs.writeFileSync(file, '"just a string"', 'utf8');
    assert.deepEqual(await loadPeoplePrivacy(file), { people: [], neverShare: [] });

    assert.deepEqual(await loadPeoplePrivacy(''), { people: [], neverShare: [] });
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('people IPC, preload, bridge, /people route and UI are wired with safe checks', () => {
  const main = read('desktop/main/main.mjs');
  assert.match(
    main,
    /import \{\n  addNeverShare,\n  checkOutgoingMessage,\n  deletePerson,\n  loadPeoplePrivacy,\n  removeNeverShare,\n  savePeoplePrivacy,\n  upsertPerson,\n\} from '\.\/myagent\/people-privacy\.mjs';/,
  );
  assert.match(
    main,
    /function peoplePrivacyPath\(\) \{\n  return join\(app\.getPath\('userData'\), 'people-privacy\.json'\);\n\}/,
  );
  const channels = [
    'myagent:people:get',
    'myagent:people:savePerson',
    'myagent:people:deletePerson',
    'myagent:people:addNeverShare',
    'myagent:people:removeNeverShare',
    'myagent:people:checkMessage',
  ];
  for (const channel of channels) {
    assert.match(
      main,
      new RegExp(
        `ipcMain\\.handle\\('${channel}', async \\(event(?:, [a-z]+)?\\) => \\{\\n\\s+if \\(!isEngine\\(event\\)\\) throw new Error\\('This action is unavailable\\.'\\);`,
      ),
      `${channel} must check isEngine(event)`,
    );
  }
  const start = main.indexOf("ipcMain.handle('myagent:people:get'");
  const end = main.indexOf("ipcMain.handle('myagent:backup:status'");
  assert.ok(start > 0 && end > start, 'people handlers must exist');
  const handler = main.slice(start, end);
  assert.match(handler, /loadPeoplePrivacy\(peoplePrivacyPath\(\)\)/);
  assert.match(handler, /upsertPerson\(current, input\)/);
  assert.match(handler, /deletePerson\(current, id\)/);
  assert.match(handler, /addNeverShare\(current, input\)/);
  assert.match(handler, /removeNeverShare\(current, id\)/);
  assert.match(handler, /checkOutgoingMessage\(\{/);
  assert.match(handler, /savePeoplePrivacy\(peoplePrivacyPath\(\), result\.store\)/);
  assert.equal(/authToken|engineOrigin|Bearer/.test(handler), false, 'tokens stay in main only');

  const preload = read('desktop/preload/engine.cjs');
  assert.match(
    preload,
    /people: \{\n    get: \(\) => invoke\('myagent:people:get'\),\n    savePerson: \(input\) => invoke\('myagent:people:savePerson', input\),\n    deletePerson: \(id\) => invoke\('myagent:people:deletePerson', id\),\n    addNeverShare: \(input\) => invoke\('myagent:people:addNeverShare', input\),\n    removeNeverShare: \(id\) => invoke\('myagent:people:removeNeverShare', id\),\n    checkMessage: \(payload\) => invoke\('myagent:people:checkMessage', payload\),\n  \},/,
  );

  const bridge = read('src/web/lib/myagent-desktop.ts');
  for (const needed of [
    'people?: {',
    'get(): Promise<MyAgentPeopleAnswer>;',
    'savePerson(input: Record<string, unknown>): Promise<MyAgentPeopleAnswer>;',
    'deletePerson(id: string): Promise<MyAgentPeopleAnswer>;',
    'addNeverShare(input: Record<string, unknown>): Promise<MyAgentPeopleAnswer>;',
    'removeNeverShare(id: string): Promise<MyAgentPeopleAnswer>;',
    'checkMessage(payload: { recipient: string; text: string }): Promise<MyAgentPeopleCheckAnswer>;',
    'export type MyAgentPeopleStore',
    'export type MyAgentShareLevel',
    'export type MyAgentPeopleCheckVerdict',
  ]) {
    assert.ok(bridge.includes(needed), `myagent-desktop.ts is missing: ${needed}`);
  }
  for (const channel of channels) {
    assert.equal(bridge.includes(channel), false, 'the renderer bridge must not name the IPC channel');
  }

  const page = read('src/web/pages/people.tsx');
  for (const needed of [
    'Only you can change these rules. My Agent cannot edit them. Never share always comes first.',
    'Never share',
    'People',
    'Check a message',
    'Nothing',
    'Basics',
    'Free times',
    'Everything',
    'Add person',
    'Delete person',
    'Confirm delete',
    'Cancel',
    'dir="auto"',
    'myAgentPeopleGet',
    'myAgentPeopleSavePerson',
    'myAgentPeopleDeletePerson',
    'myAgentPeopleAddNeverShare',
    'myAgentPeopleRemoveNeverShare',
    'myAgentPeopleCheckMessage',
    'Allowed',
    'Blocked',
    'aria-label="People & Never share"',
    'aria-live="polite"',
  ]) {
    assert.ok(page.includes(needed), `people page is missing: ${needed}`);
  }

  const appPages = JSON.parse(read('src/shared/app-pages.json'));
  const groups = JSON.parse(read('src/shared/app-route-groups.json'));
  assert.equal(appPages['/people'], 'People');
  assert.ok(groups.sidebar.includes('/people'), 'sidebar group must include /people');
  assert.ok(groups.workspace.includes('/people'), 'workspace routes must include /people');
  assert.ok(read('src/web/lib/navigation.ts').includes("'/people': ''"), 'navigation keys must include /people');
  assert.ok(read('src/web/components/page-title.tsx').includes("'/people':"), 'page title subtitle must exist');
  assert.match(
    read('src/web/workspace.tsx'),
    /const PeoplePage = lazy\(\(\) => import\('\.\/pages\/people'\)\);/,
  );
  assert.match(read('src/web/workspace.tsx'), /\{path === '\/people' && <PeoplePage \/>\}/);
  assert.ok(
    read('src/web/workspace.tsx').includes("import('./pages/people')"),
    'workspace must lazy-load the people page',
  );

  for (const file of ['src/web/pages/people.tsx', 'src/web/pages/people.css']) {
    assert.equal(fs.existsSync(path.join(nodDir(), file)), true, `${file} must exist`);
    const text = read(file);
    assert.equal(/\bTODO\b|\bFIXME\b/.test(text), false, `${file} must have no TODO`);
    assert.equal(/\bNod\b|\bn8n\b/.test(text), false, `${file} must not say old names`);
    assert.equal(text.includes('myagent:people:'), false, `${file} must not name the IPC channel`);
  }

  const moduleText = fs.readFileSync(path.join(appRoot, 'app', 'people-privacy.mjs'), 'utf8');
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
  assert.match(partsBlock, /'people-privacy\.mjs'/, 'check.mjs must require people-privacy.mjs');
  const prepared = path.join(nodDir(), 'desktop', 'main', 'myagent', 'people-privacy.mjs');
  assert.equal(fs.existsSync(prepared), true, 'people-privacy.mjs must be copied into the prepared main process');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(fs.readFileSync(prepared, 'utf8')), false);

  const patchFile = path.join(appRoot, 'rebrand', 'patches', '42-task-2v-people.patch');
  assert.equal(fs.existsSync(patchFile), true, 'patch 42 must exist');
  const patch = fs.readFileSync(patchFile, 'utf8');
  for (const channel of channels) {
    assert.ok(patch.includes(channel), `patch 42 must add ${channel}`);
  }
  assert.ok(patch.includes('isEngine(event)'), 'patch 42 must keep the sender checks');
  assert.ok(patch.includes('src/web/pages/people.tsx'), 'patch 42 must add the people page');
  assert.equal(/\bTODO\b|\bFIXME\b/.test(patch), false, 'patch 42 must have no TODO');
});
