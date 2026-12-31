// The saved old greeting is corrected once at engine start, against a real
// throwaway Postgres container (named myagent-build-* and removed after).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appRoot, freePort, nodDir, sleep } from './helpers.mjs';

const POSTGRES_IMAGE = 'postgres:17-alpine';

async function startPostgres() {
  const name = `myagent-build-pgtest-${process.pid}-${Date.now()}`;
  const port = await freePort();
  const password = 'myagent-test-password';
  const run = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '-d',
      '--name',
      name,
      '--pull=never',
      '-e',
      `POSTGRES_PASSWORD=${password}`,
      '-e',
      'POSTGRES_DB=nod_greeting_test',
      '-p',
      `127.0.0.1:${port}:5432`,
      POSTGRES_IMAGE,
    ],
    { encoding: 'utf8' },
  );
  if (run.error) throw run.error;
  if (run.status !== 0)
    throw new Error(`could not start throwaway Postgres: ${(run.stderr || run.stdout || '').trim()}`);
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/nod_greeting_test`;
  const remove = () => spawnSync('docker', ['rm', '-f', name], { encoding: 'utf8' });
  const require = createRequire(join(nodDir(), 'package.json'));
  const pg = require('pg');
  const deadline = Date.now() + 60_000;
  let lastError;
  while (Date.now() < deadline) {
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2000 });
    try {
      await client.connect();
      await client.end();
      return { url, remove };
    } catch (error) {
      lastError = error;
      await client.end().catch(() => {});
      await sleep(300);
    }
  }
  remove();
  throw new Error(`throwaway Postgres did not start: ${lastError?.message || 'timeout'}`);
}

test('the old saved greeting is corrected once on engine start', { timeout: 150_000 }, async (t) => {
  const database = await startPostgres();
  let removed = false;
  t.after(() => {
    if (!removed) database.remove();
  });
  const dataRoot = await mkdtemp(join(tmpdir(), 'myagent-greeting-test-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));

  const env = { ...process.env, DATABASE_URL: database.url, NOD_DATA_ROOT: dataRoot };
  for (const key of [
    'NOD_DESKTOP',
    'NOD_DESKTOP_OWNER_ID',
    'NOD_DESKTOP_AUTH_TOKEN',
    'NOD_DESKTOP_PORT',
  ])
    delete env[key];
  const run = spawnSync(
    process.execPath,
    [
      '--no-warnings',
      '--experimental-transform-types',
      join(appRoot, 'app', 'tests', 'saved-greeting-runner.mjs'),
      nodDir(),
    ],
    { cwd: nodDir(), env, encoding: 'utf8', timeout: 120_000 },
  );
  removed = true;
  database.remove();
  if (run.error) throw run.error;
  assert.equal(run.status, 0, `runner failed: ${(run.stderr || run.stdout || '').trim()}`);
  const line = (run.stdout || '')
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith('{') && entry.endsWith('}'))
    .at(-1);
  assert.ok(line, `runner printed no result: ${run.stdout}`);
  const output = JSON.parse(line);
  const { keys, before, afterFirst, afterSecond } = output;

  const byId = (rows) => new Map(rows.map((row) => [row.id, row]));
  const old = byId(before);
  const first = byId(afterFirst);
  assert.equal(before.length, 7);
  assert.equal(afterFirst.length, 7);
  assert.deepEqual(
    afterFirst.map((row) => row.id),
    before.map((row) => row.id),
    'message order stays the same',
  );

  const oldGreeting =
    'Hi! I’m Nod. **Tell me what you’d like off your plate**, or start with one of the ideas below. I’ll check with you before I send, buy or delete anything you didn’t ask for.';
  const oldNamedGreeting =
    'Hi Sam! I’m Nod. **Tell me what you’d like off your plate**, or start with one of the ideas below. I’ll check with you before I send, buy or delete anything you didn’t ask for.';
  const newGreeting = oldGreeting.replace('I’m Nod', 'I’m My Agent');
  const newNamedGreeting = oldNamedGreeting.replace('I’m Nod', 'I’m My Agent');

  // The two seeded greetings written by the assistant get only the new name.
  assert.equal(first.get(keys.noName).text, newGreeting);
  assert.equal(first.get(keys.named).text, newNamedGreeting);
  // The owner's message with the same words, another reply mentioning Nod,
  // a different greeting by the assistant, the greeting inside other text and
  // the already-current greeting all stay as they are.
  assert.equal(first.get(keys.owner).text, oldGreeting);
  assert.equal(first.get(keys.mentions).text, 'You can ask Nod about that. Nod is the old name.');
  assert.equal(first.get(keys.otherGreeting).text, 'Hi! I’m Nod. **Tell me something else**');
  assert.equal(
    first.get(keys.embedded).text,
    'Note: Hi! I’m Nod. **Tell me what you’d like off your plate**',
  );
  assert.equal(first.get(keys.alreadyNew).text, newGreeting);

  // Id, time, order, read state and every other field stay the same.
  for (const row of before) {
    const { text: _beforeText, ...restBefore } = row;
    const { text: _afterText, ...restAfter } = first.get(row.id);
    assert.deepEqual(restAfter, restBefore, `fields other than text stay for ${restBefore.id}`);
  }
  // A changed row is sent to open windows and phones again (refresh event).
  assert.ok(output.refreshesFirst > 0, 'clients are told to load the changed row again');

  // The second start changes nothing.
  assert.deepEqual(afterSecond, afterFirst, 'a second start changes nothing');
  assert.equal(output.refreshesSecond, 0, 'a second start does not refresh clients');
});
