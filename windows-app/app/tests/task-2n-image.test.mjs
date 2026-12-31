// TASK-2N item A: the studio tools image tests, without network.
// Uses the image myagent-build-studio (built from the prepared
// Dockerfile.studio when missing) and a throwaway container that starts
// with --network none, a read-only root and no capabilities. Only
// myagent-build-* images and containers are touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { appRoot, nodDir } from './helpers.mjs';

const IMAGE = 'myagent-build-studio';

function docker(args, options = {}) {
  return spawnSync('docker', args, { encoding: 'utf8', timeout: 900_000, ...options });
}

test('the studio image runs all six studio tools without network', { timeout: 1_500_000 }, () => {
  if (!existsSync(join(nodDir(), 'Dockerfile.studio'))) {
    throw new Error('Run "node build.mjs prepare" first; the prepared engine is missing.');
  }
  const inspect = docker(['image', 'inspect', IMAGE]);
  if (inspect.status !== 0) {
    const build = docker([
      'build',
      '--platform',
      'linux/amd64',
      '-f',
      join(nodDir(), 'Dockerfile.studio'),
      '-t',
      IMAGE,
      nodDir(),
    ]);
    assert.equal(
      build.status,
      0,
      `the studio image did not build: ${(build.stderr || build.stdout || '').slice(-1500)}`,
    );
  }
  const script = readFileSync(join(appRoot, 'app', 'tests', 'task-2n-image-checks.py'), 'utf8');
  const name = `myagent-build-studio-test-${process.pid}-${Date.now()}`;
  const result = docker(
    [
      'run',
      '--rm',
      '--name',
      name,
      '--network',
      'none',
      '--read-only',
      '--cap-drop',
      'ALL',
      '--security-opt',
      'no-new-privileges',
      '--pids-limit',
      '512',
      '--memory',
      '3g',
      '--cpus',
      '2',
      '--tmpfs',
      '/tmp:rw,size=536870912,mode=1777',
      '--tmpfs',
      '/job:rw,size=536870912,mode=1777',
      '-e',
      'HOME=/tmp',
      '-i',
      IMAGE,
      '/opt/studio-tools/bin/python',
      '-',
    ],
    { input: script, timeout: 900_000 },
  );
  docker(['rm', '-f', name]);
  const output = (result.stdout || '').trim();
  const line = output.split(/\r?\n/).filter((entry) => entry.startsWith('{')).at(-1);
  assert.ok(line, `the studio image checks printed no result: ${output} ${result.stderr}`);
  const report = JSON.parse(line);
  assert.deepEqual(report.failures, [], `studio image checks failed: ${JSON.stringify(report.failures)}`);
  assert.equal(report.ok, true);
  assert.equal(result.status, 0);
  for (const name of [
    'Pillow version is 13.0.0',
    'rembg version is 2.0.100',
    'faster-whisper version is 1.2.1',
    'PySceneDetect version is 0.7.4',
    'Pillow has Raqm right-to-left text',
    'ffmpeg is on the path',
    'ffprobe is on the path',
    'ffmpeg has the libass subtitles filter',
    'studio-join is on the path',
    'studio-caption is on the path',
    'studio-text is on the path',
    'studio-cutout is on the path',
    'studio-enlarge is on the path',
    'studio-check is on the path',
    'hyperframes-studio is on the path',
    'font Vazirmatn-Bold.ttf is in the image',
    'font Vazirmatn-Regular.ttf is in the image',
    'font NotoNastaliqUrdu-Bold.ttf is in the image',
    'fontconfig finds Vazirmatn',
    'fontconfig finds Noto Nastaliq Urdu',
    'U-2-Net model is fixed in the image',
    'whisper config.json is fixed in the image',
    'whisper model.bin is fixed in the image',
    'HyperFrames version is 0.10.84',
    'Chromium is in the image',
    'licence STUDIO-NOTES.md is in the image',
    'licence rembg.txt is in the image',
    'licence faster-whisper.txt is in the image',
    'licence whisper.txt is in the image',
    'licence scenedetect.txt is in the image',
    'licence vazirmatn-OFL.txt is in the image',
    'licence noto-nastaliq-OFL.txt is in the image',
    'licence u2net-LICENSE is in the image',
    'licence hyperframes-LICENSE is in the image',
    'no BiRefNet licence is in the image',
    'container has no network access',
    'studio-join joins two clips with sound',
    'studio-caption burns Persian captions',
    'studio-text sets Persian text with vazirmatn',
    'studio-text sets Persian text with nastaliq',
    'studio-cutout cuts out a picture with U-2-Net',
    'studio-enlarge doubles a picture',
    'studio-check-video checks frames, cuts and spoken words',
  ]) {
    assert.equal(report.checks[name]?.ok, true, `${name} is missing or failed`);
  }
});
