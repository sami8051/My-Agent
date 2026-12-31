// TASK-2M items 3 and 4: the four skills load with the real library, the
// fitting wishes lead to picture-studio and video-studio, the prompt tells the
// work room tools and that jobs never block the chat, and a chat turn ends
// while its task runs and answers a second message. The engine checks run
// with tsx in work/nod against a throwaway Postgres container named
// myagent-build-*; the copy checks compare the supervisor's folders with the
// prepared engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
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
      'POSTGRES_DB=nod_task2m_test',
      '-p',
      `127.0.0.1:${port}:5432`,
      POSTGRES_IMAGE,
    ],
    { encoding: 'utf8' },
  );
  if (run.error) throw run.error;
  if (run.status !== 0)
    throw new Error(`could not start throwaway Postgres: ${(run.stderr || run.stdout || '').trim()}`);
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/nod_task2m_test`;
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

function filesOf(directory) {
  const found = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) found.push(full);
    }
  };
  walk(directory);
  return found;
}

test('the build copies extension/ over extension/chrome and skills/ into the engine', () => {
  const pairs = [
    [join(appRoot, 'extension'), join(nodDir(), 'extension', 'chrome')],
    [join(appRoot, 'skills', 'picture-studio'), join(nodDir(), 'src', 'runtime', 'skills', 'picture-studio')],
    [join(appRoot, 'skills', 'video-studio'), join(nodDir(), 'src', 'runtime', 'skills', 'video-studio')],
  ];
  for (const [source, target] of pairs) {
    const wanted = filesOf(source).map((file) => file.slice(source.length + 1));
    const got = filesOf(target).map((file) => file.slice(target.length + 1));
    assert.deepEqual(got, wanted, `${target} has a different file list than ${source}`);
    for (const relative of wanted) {
      const a = readFileSync(join(source, relative));
      const b = readFileSync(join(target, relative));
      assert.equal(Buffer.compare(a, b), 0, `${relative} differs between ${source} and ${target}`);
    }
  }
  const asset = join(appRoot, 'extension', 'manifest.json');
  assert.ok(existsSync(asset));
  assert.equal(statSync(join(nodDir(), 'extension', 'chrome', 'manifest.json')).size, statSync(asset).size);
});

test('the new skills, the prompt and the chat page carry no old name', () => {
  const files = [
    join(nodDir(), 'src', 'runtime', 'skills', 'natural-writing', 'SKILL.md'),
    join(nodDir(), 'src', 'runtime', 'skills', 'check-a-tool', 'SKILL.md'),
    join(nodDir(), 'src', 'runtime', 'prompt.ts'),
    join(nodDir(), 'src', 'web', 'pages', 'chat.tsx'),
  ];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /(?<![\w.-])Nod(?![\w.-])|(?<![\w.-])n8n(?![\w.-])/, `${file} has an old name`);
    assert.doesNotMatch(text, /TODO|FIXME/, `${file} has a TODO`);
  }
  const main = readFileSync(join(nodDir(), 'desktop', 'main', 'main.mjs'), 'utf8');
  assert.match(
    main,
    /if \(process\.platform === 'darwin'\) image\.setTemplateImage\(true\);/,
    'the tray picture is a template image on macOS only',
  );
  const chat = readFileSync(join(nodDir(), 'src', 'web', 'pages', 'chat.tsx'), 'utf8');
  assert.match(
    chat,
    /const working = live\.some\(\(item\) => !item\.background && !item\.taskId && !item\.runId\);/,
    'the chat header and live line count only the chat’s own answer',
  );
  assert.match(chat, /onStop=\{working \? \(\) => void stop\(\) : undefined\}/, 'Stop belongs to the chat’s own answer only');
});

test('the skills load, the wishes route and a chat turn ends while its task runs', { timeout: 300_000 }, async (t) => {
  const database = await startPostgres();
  let removed = false;
  t.after(() => {
    if (!removed) database.remove();
  });
  const env = {
    ...process.env,
    MY_AGENT_NOD_DIR: nodDir(),
    TEST_DATABASE_URL: database.url,
    NODE_ENV: 'test',
  };
  for (const key of ['NOD_DESKTOP', 'NOD_DESKTOP_OWNER_ID', 'NOD_DESKTOP_AUTH_TOKEN', 'NOD_DESKTOP_PORT'])
    delete env[key];
  const run = spawnSync(
    process.execPath,
    ['--import', 'tsx', join(appRoot, 'app', 'tests', 'task-2m-engine.mjs')],
    { cwd: nodDir(), env, encoding: 'utf8', timeout: 280_000 },
  );
  removed = true;
  database.remove();
  if (run.error) throw run.error;
  assert.equal(run.status, 0, `engine checks failed: ${(run.stderr || run.stdout || '').trim().slice(-3000)}`);
  const line = (run.stdout || '')
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith('{') && entry.endsWith('}'))
    .at(-1);
  assert.ok(line, `engine checks printed no result: ${run.stdout}`);
  const result = JSON.parse(line);
  assert.deepEqual(
    result.skills.map((skill) => skill.name).sort(),
    ['check-a-tool', 'natural-writing', 'picture-studio', 'video-studio'],
  );
  for (const skill of result.skills) assert.ok(skill.lines > 0 && skill.lines < 120, `${skill.name} lines`);
  assert.deepEqual(result.routing, [
    { wish: 'make a beautiful New Year card', skill: 'picture-studio' },
    { wish: 'a short video for my shop', skill: 'video-studio' },
    { wish: 'یک کارت تبریک زیبا بساز', skill: 'picture-studio' },
  ]);
  assert.ok(result.prompt[0].chatPromptBytes > 1000);
  assert.equal(result.chat?.ok, true, 'the chat did not end its turn while the task ran');
  assert.ok(
    result.chat.messages.some((line) => line.includes('Answer: What time is it in Tehran?')),
    'the second message was not answered',
  );
});
