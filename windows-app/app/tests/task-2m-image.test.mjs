// TASK-2M item 4: the work room image tests, without network.
// Uses the image myagent-build-workspace:task2m (built from the prepared
// Dockerfile.workspace when missing) and a throwaway container that starts
// with --network none. Only myagent-build-* images and containers are touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { appRoot, nodDir } from './helpers.mjs';

const IMAGE = 'myagent-build-workspace:task2m';

function docker(args, options = {}) {
  return spawnSync('docker', args, { encoding: 'utf8', timeout: 600_000, ...options });
}

test('the work room image reads Persian pictures, documents, articles and a 100,000 row CSV without network', { timeout: 1_500_000 }, () => {
  if (!existsSync(join(nodDir(), 'Dockerfile.workspace'))) {
    throw new Error('Run "node build.mjs prepare" first; the prepared engine is missing.');
  }
  const inspect = docker(['image', 'inspect', IMAGE]);
  if (inspect.status !== 0) {
    const build = docker([
      'build',
      '--platform',
      'linux/amd64',
      '-f',
      join(nodDir(), 'Dockerfile.workspace'),
      '-t',
      IMAGE,
      nodDir(),
    ]);
    assert.equal(
      build.status,
      0,
      `the work room image did not build: ${(build.stderr || build.stdout || '').slice(-1500)}`,
    );
  }
  const script = readFileSync(join(appRoot, 'app', 'tests', 'task-2m-image-checks.py'), 'utf8');
  const name = `myagent-build-image-test-${process.pid}-${Date.now()}`;
  const result = docker(
    [
      'run',
      '--rm',
      '--name',
      name,
      '--network',
      'none',
      '-i',
      IMAGE,
      '/opt/nod-artifacts/bin/python',
      '-',
    ],
    { input: script, timeout: 600_000 },
  );
  docker(['rm', '-f', name]);
  const output = (result.stdout || '').trim();
  const line = output.split(/\r?\n/).filter((entry) => entry.startsWith('{')).at(-1);
  assert.ok(line, `the image checks printed no result: ${output} ${result.stderr}`);
  const report = JSON.parse(line);
  assert.deepEqual(report.failures, [], `image checks failed: ${JSON.stringify(report.failures)}`);
  assert.equal(report.ok, true);
  assert.equal(result.status, 0);
  for (const name of [
    'Persian tesseract reads the sample picture',
    'DOCX gives text',
    'PPTX gives text',
    'XLSX gives text',
    'EPUB gives text',
    'trafilatura keeps the article text',
    'trafilatura drops menu and advertising',
    'duckdb-query counts 100,000 rows',
    'duckdb-query row limit is 200',
    'duckdb-query gives a table by default',
    'duckdb-query refuses a write',
    'duckdb-query refuses CREATE',
    'duckdb-query has no network access',
    'markitdown is on the path',
    'trafilatura is on the path',
    'duckdb-query is on the path',
    'licence markitdown.md is in the image',
    'licence duckdb.md is in the image',
    'licence apache-2.0.txt is in the image',
  ]) {
    assert.equal(report.checks[name]?.ok, true, `${name} is missing or failed`);
  }
});
