// Build My Agent for Windows from a clean copy of Nod.
// Usage: node build.mjs [steps...] [--tag nod-vX.Y.Z] [--work <dir>] [--dist <dir>]
// With no step, runs all steps. Each step is skipped when its inputs did not change.
// --tag chooses the Nod release tag (default nod-v0.11.4). --work and --dist put
// the build folders somewhere else, so the updater can build in its own folder.
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  copyFile,
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = dirname(fileURLToPath(import.meta.url));
const nodSource = resolve(appRoot, '..', 'nod');

function optionValue(name) {
  const args = process.argv.slice(2);
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === name) {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) fail(`${name} needs a value`);
      return value;
    }
    if (args[index].startsWith(`${name}=`)) return args[index].slice(name.length + 1);
  }
  return undefined;
}

function normalizeTag(value) {
  const text = String(value || '').trim();
  if (/^nod-v\d+\.\d+\.\d+$/.test(text)) return text;
  if (/^v?\d+\.\d+\.\d+$/.test(text)) return `nod-v${text.replace(/^v/, '')}`;
  fail(`invalid Nod tag: ${value}. Use a tag like nod-v0.11.4`);
}

const workDir = resolve(appRoot, optionValue('--work') || 'work');
const nodDir = join(workDir, 'nod');
const stateFile = join(workDir, '.myagent-state.json');
const distDir = resolve(appRoot, optionValue('--dist') || 'dist');
const NOD_TAG = normalizeTag(optionValue('--tag') || process.env.NOD_TAG || 'nod-v0.11.4');
const NOD_VERSION = NOD_TAG.replace(/^nod-v/, '');
const GO_IMAGE = 'golang:1.26.8-bookworm';
const NSIS_IMAGE = 'myagent-build-nsis';
const STATE_VERSION = 4;

const steps = ['prepare', 'extension', 'install', 'clay', 'web', 'runtime', 'package', 'check', 'dist'];

function fail(message) {
  console.error(`build: ${message}`);
  process.exit(1);
}

function run(command, args, options = {}) {
  console.log(`> ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(' ')} exited with status ${result.status}`);
}

function runPnpm(args, cwd) {
  console.log(`> pnpm ${args.join(' ')} (${cwd})`);
  const result = spawnSync('pnpm', args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`pnpm ${args.join(' ')} exited with status ${result.status}`);
}

function output(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) return '';
  return (result.stdout || '').trim();
}

async function listFiles(directory, skip = new Set()) {
  const entries = [];
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || skip.has(entry.name)) continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) entries.push(full);
    }
  }
  await walk(directory);
  entries.sort();
  return entries;
}

async function hashFiles(paths) {
  const hash = createHash('sha256');
  for (const item of paths) {
    const full = resolve(appRoot, item);
    hash.update(relative(appRoot, full).replaceAll('\\', '/'));
    hash.update('\0');
    hash.update(await readFile(full));
    hash.update('\0');
  }
  return hash.digest('hex');
}

async function hashDirectory(directory, skip) {
  const files = await listFiles(directory, skip);
  return hashFiles(files);
}

async function hashAbsolute(paths) {
  const hash = createHash('sha256');
  for (const full of paths) {
    hash.update(relative(appRoot, full).replaceAll('\\', '/'));
    hash.update('\0');
    hash.update(await readFile(full));
    hash.update('\0');
  }
  return hash.digest('hex');
}

function miniappsSource() {
  return resolve(appRoot, '..', 'miniapps');
}

async function hashMiniapps() {
  const root = miniappsSource();
  const files = (await listFiles(root)).filter((file) =>
    /(?:^|[\\/])(?:server\.mjs|package\.json|src[\\/].*)$/.test(relative(root, file)),
  );
  return hashAbsolute(files);
}

async function readState() {
  try {
    const state = JSON.parse(await readFile(stateFile, 'utf8'));
    return state.version === STATE_VERSION ? state : {};
  } catch {
    return {};
  }
}

async function writeState(state) {
  await mkdir(workDir, { recursive: true });
  await writeFile(stateFile, `${JSON.stringify({ ...state, version: STATE_VERSION }, null, 2)}\n`);
}

async function normalizeLineEndings(directory) {
  const files = await listFiles(directory, new Set(['.local', 'dist']));
  for (const file of files) {
    if (!/\.(?:ts|tsx|mjs|cjs|js|jsx|json|css|html|nsi|md|txt|yml|yaml|sh|py|go|svg)$/.test(file)) continue;
    const buffer = await readFile(file);
    if (!buffer.includes(13) || !buffer.includes(10)) continue;
    const text = buffer.toString('utf8');
    if (!text.includes('\r\n')) continue;
    await writeFile(file, text.replaceAll('\r\n', '\n'));
  }
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function inputs() {
  const rebrandFiles = await listFiles(join(appRoot, 'rebrand'));
  const brandFiles = await listFiles(join(appRoot, 'brand'));
  const appFiles = (await listFiles(join(appRoot, 'app'))).filter(
    (file) => /\.(?:mjs|txt)$/.test(file) && !file.replaceAll('\\', '/').includes('/tests/'),
  );
  const miniappsFiles = await hashMiniapps();
  const rebrandHash = await hashFiles(rebrandFiles);
  const brandHash = await hashFiles(brandFiles);
  const skillsHash = await hashFiles(await listFiles(join(appRoot, 'skills')));
  const tagCommit = output('git', ['-C', nodSource, 'rev-parse', `${NOD_TAG}^{commit}`]);
  if (!tagCommit) fail(`cannot find tag ${NOD_TAG} in ${nodSource}`);
  const prepareHash = createHash('sha256')
    .update(tagCommit)
    .update(rebrandHash)
    .update(brandHash)
    .update(skillsHash)
    .update(await hashAbsolute(appFiles))
    .update(miniappsFiles)
    .digest('hex');
  return { tagCommit, prepareHash };
}

async function prepare(state) {
  const { tagCommit, prepareHash } = await inputs();
  if (
    state.prepare === prepareHash &&
    (await exists(join(nodDir, 'package.json'))) &&
    (await exists(join(nodDir, '.myagent-prepared')))
  ) {
    console.log('prepare: up to date');
    return;
  }
  console.log(`prepare: extracting Nod ${NOD_TAG} (${tagCommit.slice(0, 12)})`);
  await rm(nodDir, { recursive: true, force: true });
  await mkdir(nodDir, { recursive: true });
  const tarFile = join(workDir, '.nod-archive.tar');
  await rm(tarFile, { force: true });
  run('git', ['-C', nodSource, 'archive', '--format=tar', `--output=${tarFile}`, NOD_TAG]);
  run('tar', ['-xf', '.nod-archive.tar', '-C', 'nod'], { cwd: workDir });
  await rm(tarFile, { force: true });

  // Brand images and style sheet.
  const copies = [
    ['brand/my-agent.ico', 'desktop/assets/nod.ico'],
    ['brand/favicon.png', 'public/favicon.png'],
    ['brand/apple-touch-icon.png', 'public/apple-touch-icon.png'],
    ['brand/logo.png', 'public/nod-logo.png'],
    ['brand/mark.png', 'public/nod-character.png'],
    ['brand/mark-dark.png', 'public/nod-character-dark.png'],
    ['brand/trayTemplate.png', 'desktop/main/trayTemplate.png'],
    ['brand/trayTemplate@2x.png', 'desktop/main/trayTemplate@2x.png'],
    ['brand/desktop-icon.png', 'desktop/assets/nod-linux.png'],
    ['brand/brand.css', 'src/web/my-agent.css'],
    ['brand/brand.css', 'src/web/my-agent-opening.css'],
    ['brand/brand-setup.css', 'desktop/ui/my-agent-setup.css'],
    ['brand/opening-mark.json', 'src/web/ui/opening-mark.json'],
  ];
  for (const [from, to] of copies) {
    await mkdir(dirname(join(nodDir, to)), { recursive: true });
    await copyFile(join(appRoot, from), join(nodDir, to));
  }

  // Install dependencies first so the TypeScript parser can be loaded.
  runPnpm(['install', '--frozen-lockfile'], nodDir);
  const exceptions = join(appRoot, 'rebrand', 'exceptions.txt');
  if (!(await exists(exceptions))) fail('rebrand/exceptions.txt is missing');
  run(process.execPath, [join(appRoot, 'rebrand', 'text-change.mjs'), nodDir], {
    cwd: appRoot,
  });

  // Patches, in subject order.
  const patchDir = join(appRoot, 'rebrand', 'patches');
  const patches = (await readdir(patchDir)).filter((name) => name.endsWith('.patch')).sort();
  if (!patches.length) fail('no patches in rebrand/patches');
  for (const patch of patches) {
    run('git', ['apply', '--whitespace=nowarn', join(patchDir, patch)], {
      cwd: nodDir,
      // Patches are written for the extracted tree. Keep Git from using a
      // repository above this folder, which would skip their paths.
      env: { ...process.env, GIT_CEILING_DIRECTORIES: appRoot },
    });
  }
  // My Agent phone access and My apps modules ship inside the packaged main process.
  // The My apps service folder sits beside phone-access.mjs so defaultServerDir finds it.
  const myagentDir = join(nodDir, 'desktop', 'main', 'myagent');
  await mkdir(join(myagentDir, 'qr'), { recursive: true });
  for (const name of await readdir(join(appRoot, 'app'))) {
    if (!/\.mjs$/.test(name)) continue;
    await copyFile(join(appRoot, 'app', name), join(myagentDir, name));
  }
  for (const name of await readdir(join(appRoot, 'app', 'qr'))) {
    if (!/\.(?:mjs|txt)$/.test(name)) continue;
    await copyFile(join(appRoot, 'app', 'qr', name), join(myagentDir, 'qr', name));
  }
  const miniappsRoot = miniappsSource();
  await cp(miniappsRoot, join(myagentDir, 'miniapps'), {
    recursive: true,
    filter: (source) => {
      const rel = relative(miniappsRoot, source).replaceAll('\\', '/');
      if (!rel) return true;
      return (
        !/(?:^|\/)(?:node_modules|\.git|tests|\.env)(?:[./]|$)/.test(rel) &&
        (rel === 'server.mjs' || rel === 'package.json' || rel.startsWith('src'))
      );
    },
  });
  // Git for Windows may write patched files with CRLF; keep the source LF like upstream.
  await normalizeLineEndings(nodDir);
  // The studio skills of this folder replace the prepared copies.
  for (const entry of await readdir(join(appRoot, 'skills'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const target = join(nodDir, 'src', 'runtime', 'skills', entry.name);
    await rm(target, { recursive: true, force: true });
    await cp(join(appRoot, 'skills', entry.name), target, { recursive: true });
  }
  await writeFile(join(nodDir, '.myagent-prepared'), `${prepareHash}\n`);
  await writeFile(join(nodDir, '.myagent-root-installed'), `${prepareHash}\n`);
  state.prepare = prepareHash;
  state.tagCommit = tagCommit;
  state.patchHash = hashFiles(patches.map((patch) => join('rebrand', 'patches', patch)));
  await writeState(state);
  console.log('prepare: done');
}

// The extension/ folder of this repository is the source of truth for the Chrome
// extension. This own step replaces the prepared extension/chrome after the patches,
// so no earlier patch carries extension files and a new install never ships the old one.
async function extensionStep(state) {
  const extensionHash = await hashFiles(await listFiles(join(appRoot, 'extension')));
  const extensionDir = join(nodDir, 'extension', 'chrome');
  if (state.extension === extensionHash && (await exists(join(extensionDir, 'sidepanel.html')))) {
    console.log('extension: up to date');
    return;
  }
  await rm(extensionDir, { recursive: true, force: true });
  await cp(join(appRoot, 'extension'), extensionDir, { recursive: true });
  state.extension = extensionHash;
  await writeState(state);
  console.log('extension: done');
}

async function install(state) {
  const hash = createHash('sha256')
    .update(state.prepare)
    .update(await hashFiles([join(nodDir, 'package.json'), join(nodDir, 'pnpm-lock.yaml')]))
    .update(await hashFiles([join(nodDir, 'desktop', 'package.json'), join(nodDir, 'desktop', 'pnpm-lock.yaml')]))
    .digest('hex');
  const rootInstalled = await exists(join(nodDir, 'node_modules', 'typescript'));
  const desktopInstalled = await exists(join(nodDir, 'desktop', 'node_modules', 'electron'));
  if (state.install === hash && rootInstalled && desktopInstalled) {
    console.log('install: up to date');
    return;
  }
  const marker = await readFile(join(nodDir, '.myagent-root-installed'), 'utf8').catch(() => '');
  if (!rootInstalled || marker.trim() !== state.prepare) {
    runPnpm(['install', '--frozen-lockfile'], nodDir);
    await writeFile(join(nodDir, '.myagent-root-installed'), `${state.prepare}\n`);
  }
  if (!desktopInstalled || state.install !== hash) {
    runPnpm(['--dir', 'desktop', 'install', '--frozen-lockfile'], nodDir);
  }
  state.install = hash;
  await writeState(state);
  console.log('install: done');
}

async function clay(state) {
  // Make the prepared My Agent geometry at build time with the same clay code.
  run(process.execPath, [join(appRoot, 'work', 'clay-geometry-gen.mjs'), nodDir], { cwd: appRoot });
  state.clay = state.prepare;
  await writeState(state);
  console.log('clay: done');
}

async function web(state) {
  if (
    state.web === state.prepare &&
    state.clay === state.prepare &&
    (await exists(join(nodDir, 'dist', 'web', 'index.html')))
  ) {
    console.log('web: up to date');
    return;
  }
  // Remove the old web build first so no stale hashed file stays in dist/web.
  await rm(join(nodDir, 'dist', 'web'), { recursive: true, force: true });
  runPnpm(['run', 'build'], nodDir);
  state.web = state.prepare;
  await writeState(state);
  console.log('web: done');
}

function cleanupBuildContainers() {
  const ids = ['name=^/myagent-build-']
    .flatMap((filter) => output('docker', ['ps', '-aq', '--filter', filter]).split(/\s+/))
    .filter(Boolean);
  if (!ids.length) return;
  console.log(`> docker rm --force ${[...new Set(ids)].join(' ')}`);
  run('docker', ['rm', '--force', ...[...new Set(ids)]]);
}

async function runtime(state) {
  const runtimeInputs = await hashFiles(
    [
      join(nodDir, 'desktop/scripts/prepare-windows-runtime.mjs'),
      join(nodDir, 'desktop/scripts/prepare-runtime.mjs'),
      join(nodDir, 'desktop/scripts/runtime-build-lock.json'),
      join(nodDir, 'desktop/scripts/runtime-inputs.mjs'),
      join(nodDir, 'desktop/scripts/runtime-pack.mjs'),
      join(nodDir, 'desktop/runtime/Dockerfile.windows'),
      join(nodDir, 'desktop/runtime/windows-guest.py'),
    ],
  );
  const hash = createHash('sha256').update(state.prepare).update(runtimeInputs).digest('hex');
  const assets = join(nodDir, '.local', 'windows-runtime-assets');
  if (
    state.runtime === hash &&
    (await exists(join(assets, 'guest.tar.gz'))) &&
    (await exists(join(assets, 'manifest.json')))
  ) {
    console.log('runtime: up to date');
    return;
  }
  cleanupBuildContainers();
  const env = { ...process.env, NOD_DESKTOP_TARGET: 'win32-x64' };
  // Keep saved workload images single-manifest so the guest's Docker image id matches the saved config digest.
  env.BUILDX_NO_DEFAULT_ATTESTATIONS = '1';
  // Nod's runtime scripts call tar with Windows paths; use Windows' own bsdtar, not Git's GNU tar.
  if (process.platform === 'win32')
    env.PATH = `${process.env.SystemRoot || 'C:\\Windows'}\\System32;${env.PATH || ''}`;
  delete env.NOD_RUNTIME_ASSETS;
  const result = spawnSync(
    process.execPath,
    ['desktop/scripts/prepare-windows-runtime.mjs'],
    { cwd: nodDir, stdio: 'inherit', env },
  );
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`prepare-windows-runtime.mjs exited with status ${result.status}`);
  state.runtime = hash;
  await writeState(state);
  console.log('runtime: done');
}

async function dockerImage(name) {
  return output('docker', ['image', 'inspect', name]) !== '';
}

async function packageStep(state) {
  const hash = createHash('sha256')
    .update(state.prepare)
    .update(state.extension || '')
    .update(state.web || '')
    .update(state.runtime || '')
    .update(GO_IMAGE)
    .update(NSIS_IMAGE)
    .update(await hashFiles([join('updater', 'update.ps1'), join('updater', 'update.mjs')]))
    .digest('hex');
  const installer = join(nodDir, 'dist', 'windows', 'My-Agent-Setup.exe');
  if (state.package === hash && (await exists(installer))) {
    console.log('package: up to date');
    return;
  }
  if (!(await dockerImage(NSIS_IMAGE))) {
    run('docker', [
      'build',
      '--rm',
      '--tag',
      NSIS_IMAGE,
      '--file',
      join(appRoot, 'rebrand', 'docker', 'nsis.Dockerfile'),
      join(appRoot, 'rebrand', 'docker'),
    ], { timeout: 1_800_000 });
  }
  cleanupBuildContainers();
  const env = { ...process.env };
  delete env.NOD_NSIS;
  delete env.NOD_RELEASE_BUILD;
  delete env.NOD_DESKTOP_UPDATE_SOURCE_URL;
  delete env.NOD_RUNTIME_ASSETS;
  if (process.platform === 'win32')
    env.PATH = `${process.env.SystemRoot || 'C:\\Windows'}\\System32;${env.PATH || ''}`;
  env.NOD_DESKTOP_VERSION = NOD_VERSION;
  env.MYAGENT_GO_IMAGE = GO_IMAGE;
  env.MYAGENT_NSIS_IMAGE = NSIS_IMAGE;
  env.MYAGENT_SOURCE_REVISION = state.tagCommit;
  // Ship the nightly updater in the installer (updater/update.ps1).
  const updaterOut = join(nodDir, 'dist', 'updater');
  await rm(updaterOut, { recursive: true, force: true });
  await mkdir(updaterOut, { recursive: true });
  for (const name of await readdir(join(appRoot, 'updater'))) {
    if (/\.(?:ps1|mjs)$/i.test(name)) await copyFile(join(appRoot, 'updater', name), join(updaterOut, name));
  }
  env.MYAGENT_UPDATER_DIR = '1';
  const result = spawnSync(process.execPath, ['desktop/scripts/build-windows.mjs'], {
    cwd: nodDir,
    stdio: 'inherit',
    env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`build-windows.mjs exited with status ${result.status}`);
  state.package = hash;
  await writeState(state);
  console.log('package: done');
}

async function checkStep(state) {
  const hash = createHash('sha256')
    .update(state.package || '')
    .update(await hashFiles([join('check.mjs'), join('rebrand', 'exceptions.txt'), join('rebrand', 'reviewed-addresses.txt')]))
    .digest('hex');
  if (state.check === hash) {
    console.log('check: up to date');
    return;
  }
  run(process.execPath, [join(appRoot, 'check.mjs'), '--work', workDir], { cwd: appRoot });
  state.check = hash;
  await writeState(state);
  console.log('check: done');
}

const readMeText =
  'Keep My-Agent-Setup.exe and My-Agent-Runtime-win32-x64.tar.gz together in one folder.\n' +
  'Run My-Agent-Setup.exe.\n' +
  'Windows may show "unknown publisher".\n' +
  'If you see "Error writing temporary file", copy both files to Downloads and start there.\n';

async function dist(state) {
  const hash = createHash('sha256').update(state.package || '').update(state.check || '').digest('hex');
  const built = join(nodDir, 'dist', 'windows');
  const installer = join(distDir, 'My-Agent-Setup.exe');
  const readMe = join(distDir, 'READ ME.txt');
  const readMeCurrent = await readFile(readMe, 'utf8').catch(() => '');
  if (state.dist === hash && (await exists(installer)) && readMeCurrent === readMeText) {
    console.log('dist: up to date');
    return;
  }
  await mkdir(distDir, { recursive: true });
  await writeFile(readMe, readMeText);
  const packageMode = JSON.parse(
    await readFile(join(built, 'package-mode.json'), 'utf8').catch(() => '{"mode":"two-file"}'),
  ).mode;
  const names =
    packageMode === 'one-file'
      ? ['My-Agent-Setup.exe', 'SHA256SUMS']
      : ['My-Agent-Setup.exe', 'My-Agent-Runtime-win32-x64.tar.gz', 'SHA256SUMS'];
  if (packageMode === 'one-file')
    await rm(join(distDir, 'My-Agent-Runtime-win32-x64.tar.gz'), { force: true });
  for (const name of names) {
    await cp(join(built, name), join(distDir, name));
  }
  await writeFile(readMe, readMeText);
  // Windows starts a program from a folder with a Low label badly ("Error
  // writing temporary file"), and the Desktop of the build PC is Low. Give
  // only the files in dist/ a Medium label, never the folder above.
  if (process.platform === 'win32') {
    for (const name of [...new Set([...names, 'READ ME.txt'])]) {
      run('icacls', [join(distDir, name), '/setintegritylevel', 'Medium']);
    }
  }
  state.dist = hash;
  await writeState(state);
  console.log('dist: done');
}

const state = await readState();
const optionNames = new Set(['--tag', '--work', '--dist']);
const rawArgs = process.argv.slice(2);
const positional = [];
for (let index = 0; index < rawArgs.length; index += 1) {
  const arg = rawArgs[index];
  if (optionNames.has(arg)) {
    index += 1;
    continue;
  }
  if (optionNames.has(arg.split('=')[0])) continue;
  positional.push(arg);
}
const requested = positional.filter((arg) => !arg.startsWith('-'));
if (requested.length && requested.some((step) => !steps.includes(step)))
  fail(`unknown step: ${requested.filter((step) => !steps.includes(step)).join(', ')}`);
const todo = requested.length ? steps.filter((step) => requested.includes(step)) : steps;
for (const step of steps) {
  if (!todo.includes(step)) continue;
  if (step !== 'prepare' && !state.prepare) fail('run the prepare step first');
  if (step === 'prepare') await prepare(state);
  else if (step === 'extension') await extensionStep(state);
  else if (step === 'install') await install(state);
  else if (step === 'web') {
    if (!state.install) fail('run the install step first');
    await web(state);
  } else if (step === 'clay') await clay(state);
  else if (step === 'runtime') await runtime(state);
  else if (step === 'package') await packageStep(state);
  else if (step === 'check') await checkStep(state);
  else if (step === 'dist') await dist(state);
}
console.log('build: finished ' + todo.join(', ') + ' for Nod ' + NOD_TAG);
